import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  alertChannelCreateSchema,
  BILLING_CYCLES,
  BILLING_PLANS,
  buildCloudFormationLaunchUrl,
  buildReferralUrl,
  calculatePricingQuote,
  clerkOrgIdSchema,
  clerkUserIdSchema,
  CRAFTED_PROMO_CODES,
  deriveReferralCode,
  encryptSecret,
  evaluateRoleChangeAllowed,
  getPermissionsForRole,
  hasPermission,
  isValidReferralCodeFormat,
  manualBackupTriggerSchema,
  memberRoleUpdateSchema,
  memberStatusUpdateSchema,
  normalizeClerkOrgRole,
  REFERRAL_FRIEND_DISCOUNT_PCT,
  REFERRAL_REWARD_CREDIT_USD,
  restoreDryRunRequestSchema,
  restoreExecuteRequestSchema,
  safeAwsRegionSchema,
  safeIdSchema,
  sanitizeDownloadFilename,
  scheduleUpdateSchema,
  sessionRevokeSchema,
  storageConnectSchema,
  type AlertChannel,
  type AlertChannelPublic,
  type BackupRun,
  type BillingCycleMonths,
  type BillingPlanId,
  type OrganizationMember,
  type Permission,
  type Soc2ReportData,
  type StorageConnection,
  type StorageConnectionPublic,
  type Tenant,
  type UserSession,
  type UserSessionPublic
} from '@vaults3/shared';
import type { AppConfig } from '../config.js';
import { FitAuthError, type FitVerifier } from '../auth/fit-verifier.js';
import {
  verifyClerkWebhookSignature,
  WebhookSignatureError,
  type ClerkVerifier
} from '../auth/clerk-verifier.js';
import {
  AuthResolutionError,
  hashClientIp,
  summarizeUserAgent,
  UnifiedAuthResolver,
  type UnifiedVerifiedAuth
} from '../auth/auth-resolver.js';
import type { StorageConnectionRecord, TenantRepository } from '../db/repository.js';
import { createStorageAdapter, normalizePrefix, type StorageAdapter } from '../storage/index.js';
import type { JiraV3Client } from '../jira/index.js';
import { SnapshotBrowserService } from '../services/snapshot-browser.js';
import { SnapshotIntegrityVerifier } from '../services/snapshot-integrity.js';
import { SnapshotCompareService } from '../services/snapshot-compare.js';
import { buildCompliancePosture } from '../services/compliance-posture.js';
import { buildOfflineRecoveryBundle } from '../services/offline-bundle.js';
import {
  isHeavyMutationRoute,
  TenantRateLimitGuard
} from '../middleware/rate-limit.js';
import { generateSoc2VerificationPdf } from '../services/soc2-pdf.js';
import { validateWebhookUrl, type AlertDispatcher } from '../services/alerts.js';
import {
  runRestoreDryRun,
  type VaultS3JobQueue
} from '../queue/worker.js';

declare module 'fastify' {
  interface FastifyRequest {
    tenantAuth?: UnifiedVerifiedAuth;
    tenant?: Tenant;
    currentMember?: OrganizationMember | null;
    currentSession?: UserSession | null;
  }
}

export interface ApiRouteDeps {
  config: AppConfig;
  repository: TenantRepository;
  fitVerifier: FitVerifier;
  clerkVerifier?: ClerkVerifier | null;
  jobQueue: VaultS3JobQueue;
  alertDispatcher: AlertDispatcher;
  snapshotBrowser: SnapshotBrowserService;
  snapshotIntegrityVerifier?: SnapshotIntegrityVerifier;
  rateLimiter?: TenantRateLimitGuard;
  storageMode?: 'postgres' | 'memory';
  resolveStorageAdapter?: (connection: StorageConnection) => StorageAdapter;
  resolveJiraClient?: (tenant: { tenantId: string; cloudId: string; siteUrl: string }) => JiraV3Client;
}

function redactSession(
  session: UserSession,
  currentSessionId: string | null | undefined,
  memberById?: Map<string, OrganizationMember>
): UserSessionPublic {
  const member = session.memberId && memberById ? memberById.get(session.memberId) : undefined;
  return {
    id: session.id,
    tenantId: session.tenantId,
    memberId: session.memberId ?? null,
    memberEmail: member?.email ?? null,
    memberDisplayName: member?.displayName ?? null,
    actorAccountId: session.actorAccountId,
    authProvider: session.authProvider,
    userAgentSummary: session.userAgentSummary ?? null,
    status: session.status,
    revokedReason: session.revokedReason ?? null,
    isCurrent: Boolean(currentSessionId && session.id === currentSessionId),
    lastSeenAt: session.lastSeenAt,
    expiresAt: session.expiresAt ?? null,
    createdAt: session.createdAt,
    revokedAt: session.revokedAt ?? null
  };
}

interface EphemeralDryRunScope {
  targetIssueKey?: string;
  jqlFilter?: string;
  targetProjectKey?: string;
  fallbackAssigneeAccountId?: string;
  expiresAt: number;
}

const DRY_RUN_SCOPE_TTL_MS = 30 * 60 * 1000;
const DRY_RUN_SCOPE_MAX_ENTRIES = 1_000;
const MAX_ALERT_CHANNELS_PER_TENANT = 20;
const MAX_SEARCH_QUERY_LENGTH = 256;

function clampLimit(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, 1), max);
}

function pruneDryRunScopes(map: Map<string, EphemeralDryRunScope>, now = Date.now()): void {
  for (const [k, v] of map.entries()) {
    if (v.expiresAt <= now) {
      map.delete(k);
    }
  }
  while (map.size >= DRY_RUN_SCOPE_MAX_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

function redactStorageConnection(
  conn: StorageConnectionRecord
): StorageConnectionPublic & { noDeleteConfirmed: boolean } {
  const { encryptedSecretBlob, ...safe } = conn;
  return {
    ...safe,
    hasEncryptedSecret: Boolean(encryptedSecretBlob && encryptedSecretBlob.byteLength > 0)
  };
}

function redactAlertChannel(channel: AlertChannel): AlertChannelPublic {
  const { targetEncrypted, ...safe } = channel;
  return {
    ...safe,
    hasTarget: Boolean(targetEncrypted && targetEncrypted.byteLength > 0)
  };
}

function computeDedupSavingsPct(runs: BackupRun[]): number {
  let totalNew = 0;
  let totalDeduped = 0;
  for (const run of runs) {
    totalNew += run.attachmentsNewCount;
    totalDeduped += run.attachmentsDedupedCount;
  }
  const total = totalNew + totalDeduped;
  if (total === 0) return 0;
  return Math.round((totalDeduped / total) * 1000) / 10;
}

function computeHealthPct(runs: BackupRun[], days: number): {
  total: number;
  completed: number;
  ratePct: number;
} {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const recent = runs.filter((r) => Date.parse(r.createdAt) >= cutoff && r.status !== 'queued' && r.status !== 'running');
  if (recent.length === 0) {
    return { total: 0, completed: 0, ratePct: 100 };
  }
  const completed = recent.filter((r) => r.status === 'completed').length;
  return {
    total: recent.length,
    completed,
    ratePct: Math.round((completed / recent.length) * 1000) / 10
  };
}

export function registerApiRoutes(app: FastifyInstance, deps: ApiRouteDeps): void {
  const { config, repository, fitVerifier, clerkVerifier, jobQueue, snapshotBrowser } = deps;
  const authResolver = new UnifiedAuthResolver({
    fitVerifier,
    clerkVerifier: clerkVerifier ?? null
  });
  const snapshotIntegrityVerifier = deps.snapshotIntegrityVerifier ?? new SnapshotIntegrityVerifier();
  const snapshotCompareService = new SnapshotCompareService();
  const rateLimiter = deps.rateLimiter ?? new TenantRateLimitGuard({ enabled: false });
  const storageMode = deps.storageMode ?? (config.databaseUrl ? 'postgres' : 'memory');

  // Ephemeral non-persisted scope map keyed strictly by `${tenantId}:${dryRunJobId}`
  // so single_issue/jql_batch scopes are never written to PostgreSQL.
  const dryRunScopes = new Map<string, EphemeralDryRunScope>();

  const getStorageForTenant = (conn: StorageConnection): StorageAdapter => {
    return deps.resolveStorageAdapter
      ? deps.resolveStorageAdapter(conn)
      : createStorageAdapter(conn, { masterEncryptionKey: config.masterEncryptionKey });
  };

  // Unauthenticated liveness probe
  app.get('/healthz', async () => ({
    status: 'ok',
    service: 'vaults3-backend',
    queueMode: jobQueue.mode,
    timestamp: new Date().toISOString()
  }));

  // Unauthenticated readiness probe (checks repository connectivity without leaking credentials/stacks)
  app.get('/readyz', async (_req, reply) => {
    try {
      if (repository.ping) {
        await repository.ping();
      } else {
        await repository.listTenants();
      }
      return reply.code(200).send({
        status: 'ok',
        storageMode,
        queueMode: jobQueue.mode,
        timestamp: new Date().toISOString()
      });
    } catch {
      return reply.code(503).send({
        status: 'degraded',
        storageMode,
        queueMode: jobQueue.mode,
        timestamp: new Date().toISOString()
      });
    }
  });

  // Scoped plugin for Clerk Svix Webhooks (exact raw body verification, zero JWT required)
  app.register(async (wh) => {
    wh.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (_req, body, done) => {
        done(null, body);
      }
    );

    wh.post('/api/v1/webhooks/clerk', async (req, reply) => {
      if (!config.clerkWebhookSecret) {
        return reply.code(503).send({
          error: 'webhook_not_configured',
          message: 'Clerk webhook verification secret is not configured'
        });
      }

      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? ''), 'utf8');

      let verifiedSvix: ReturnType<typeof verifyClerkWebhookSignature>;
      try {
        verifiedSvix = verifyClerkWebhookSignature({
          rawBody,
          headers: req.headers,
          secret: config.clerkWebhookSecret
        });
      } catch (err) {
        const msg = err instanceof WebhookSignatureError ? err.message : 'Invalid webhook signature';
        return reply.code(401).send({ error: 'invalid_webhook_signature', message: msg });
      }

      let event: { type?: string; data?: Record<string, unknown> };
      try {
        event = JSON.parse(rawBody.toString('utf8')) as { type?: string; data?: Record<string, unknown> };
      } catch {
        return reply.code(400).send({ error: 'bad_request', message: 'Invalid JSON payload' });
      }

      const eventType = typeof event.type === 'string' ? event.type : 'unknown';
      const isNew = await repository.recordWebhookEventIfNew('clerk', verifiedSvix.svixId, eventType);
      if (!isNew) {
        return reply.code(200).send({ received: true, duplicate: true });
      }

      const data = event.data ?? {};

      if (eventType === 'session.revoked' || eventType === 'session.ended') {
        const sid = typeof data.id === 'string' ? data.id : null;
        if (sid && safeIdSchema.safeParse(sid).success) {
          const revoked = await repository.revokeSessionByExternalId(
            `clerk:${sid}`,
            eventType === 'session.revoked' ? 'revoked_by_clerk' : 'ended_in_clerk'
          );
          if (revoked) {
            await repository.appendAuditLog(revoked.tenantId, {
              actorAccountId: 'clerk_webhook',
              action: 'session.revoked',
              resourceType: 'session',
              resourceId: revoked.id,
              details: { reason: eventType }
            });
          }
        }
      } else if (
        eventType === 'organizationMembership.created' ||
        eventType === 'organizationMembership.updated'
      ) {
        const orgData = (data.organization as Record<string, unknown> | undefined) ?? {};
        const pubUser = (data.public_user_data as Record<string, unknown> | undefined) ?? {};
        const orgIdCheck = clerkOrgIdSchema.safeParse(orgData.id);
        const userIdCheck = clerkUserIdSchema.safeParse(pubUser.user_id);
        if (orgIdCheck.success && userIdCheck.success) {
          const slug = typeof orgData.slug === 'string' ? orgData.slug.trim() : '';
          const siteUrl =
            slug && /^[a-z0-9-]+$/i.test(slug)
              ? `https://${slug.toLowerCase()}.atlassian.net`
              : `https://${encodeURIComponent(orgIdCheck.data)}.vaults3.local`;
          const tenant = await repository.ensureTenant({
            cloudId: orgIdCheck.data,
            clerkOrgId: orgIdCheck.data,
            siteUrl
          });
          const emailRaw = typeof pubUser.identifier === 'string' ? pubUser.identifier.trim().toLowerCase() : '';
          const email = emailRaw.includes('@') ? emailRaw : `${userIdCheck.data}@clerk.local`;
          const nameParts = [pubUser.first_name, pubUser.last_name]
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .join(' ')
            .trim();
          const role = normalizeClerkOrgRole(typeof data.role === 'string' ? data.role : 'viewer');

          const member = await repository.upsertMember(tenant.id, {
            clerkUserId: userIdCheck.data,
            email,
            displayName: nameParts || email.split('@')[0] || userIdCheck.data,
            role,
            status: 'active',
            preserveExistingRole: false
          });
          await repository.appendAuditLog(tenant.id, {
            actorAccountId: 'clerk_webhook',
            action: eventType === 'organizationMembership.created' ? 'member.added' : 'member.role_synced',
            resourceType: 'member',
            resourceId: member.id,
            details: { role }
          });
        }
      } else if (eventType === 'organizationMembership.deleted') {
        const orgData = (data.organization as Record<string, unknown> | undefined) ?? {};
        const pubUser = (data.public_user_data as Record<string, unknown> | undefined) ?? {};
        const orgIdCheck = clerkOrgIdSchema.safeParse(orgData.id);
        const userIdCheck = clerkUserIdSchema.safeParse(pubUser.user_id);
        if (orgIdCheck.success && userIdCheck.success) {
          const tenant = await repository.getTenantByClerkOrgId(orgIdCheck.data);
          if (tenant) {
            const member = await repository.getMemberByClerkUserId(tenant.id, userIdCheck.data);
            if (member) {
              const ownersCount = await repository.countActiveOwners(tenant.id);
              if (!(member.role === 'owner' && member.status === 'active' && ownersCount <= 1)) {
                await repository.updateMemberStatus(tenant.id, member.id, 'suspended');
              }
              await repository.revokeAllSessionsForMember(tenant.id, member.id, {
                reason: 'removed_from_clerk_org'
              });
              await repository.appendAuditLog(tenant.id, {
                actorAccountId: 'clerk_webhook',
                action: 'member.removed_via_clerk',
                resourceType: 'member',
                resourceId: member.id
              });
            }
          }
        }
      } else if (eventType === 'user.deleted') {
        const userIdCheck = clerkUserIdSchema.safeParse(data.id);
        if (userIdCheck.success && repository.suspendMemberAcrossTenants) {
          await repository.suspendMemberAcrossTenants(userIdCheck.data);
        }
      }

      return reply.code(200).send({ received: true, eventType });
    });
  });

  // Scoped plugin for all /api/v1/* endpoints — strict FIT or Clerk JWT verification,
  // server-side session revocation, RBAC, tenant bootstrap & rate limiting.
  app.register(
    async (api) => {
      api.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
        try {
          const verified = await authResolver.verifyRequestHeaders(req.headers);

          // Server-side instant session revocation check (blocks revoked JWTs before exp)
          const existingSession = await repository.getSessionByExternalId(verified.externalSessionId);
          if (existingSession && existingSession.status !== 'active') {
            return reply.code(401).send({
              error: 'session_revoked',
              message: 'Session has been revoked or expired. Please sign in again.'
            });
          }

          const tenant = await repository.ensureTenant({
            cloudId: verified.cloudId,
            siteUrl: verified.siteUrl,
            clerkOrgId: verified.clerkOrgId ?? null
          });

          let currentMember: OrganizationMember | null = null;
          let effectiveRole = verified.role;

          if (verified.authProvider === 'clerk' && verified.clerkUserId) {
            currentMember = await repository.upsertMember(tenant.id, {
              clerkUserId: verified.clerkUserId,
              email: verified.email ?? `${verified.clerkUserId}@clerk.local`,
              displayName: verified.displayName ?? verified.clerkUserId,
              role: verified.role,
              status: 'active',
              lastLoginAt: new Date().toISOString(),
              // Prevent stale JWT from re-escalating a role after admin demotion
              preserveExistingRole: true
            });

            if (currentMember.status === 'suspended') {
              return reply.code(403).send({
                error: 'member_suspended',
                message: 'Your organization access has been suspended. Contact an administrator.'
              });
            }
            effectiveRole = currentMember.role;
          }

          const session = await repository.upsertSession(tenant.id, {
            memberId: currentMember?.id ?? null,
            actorAccountId: verified.accountId,
            externalSessionId: verified.externalSessionId,
            authProvider: verified.authProvider,
            ipHash: hashClientIp(req.ip, config.masterEncryptionKey),
            userAgentSummary: summarizeUserAgent(req.headers['user-agent']),
            expiresAt: verified.tokenExpiresAt
              ? new Date(verified.tokenExpiresAt * 1000).toISOString()
              : null
          });

          req.tenantAuth = { ...verified, role: effectiveRole };
          req.tenant = tenant;
          req.currentMember = currentMember;
          req.currentSession = session;
        } catch (err) {
          if (err instanceof AuthResolutionError) {
            return reply.code(err.statusCode).send({
              error: err.statusCode === 403 ? 'forbidden' : 'unauthorized',
              message: err.message
            });
          }
          const message = err instanceof FitAuthError ? err.message : 'Unauthorized';
          return reply.code(401).send({ error: 'unauthorized', message });
        }

        if (rateLimiter.enabled && req.tenant) {
          const isHeavy = isHeavyMutationRoute(req.method, req.url);
          const rl = rateLimiter.check(req.tenant.id, isHeavy);
          reply.header('x-ratelimit-limit', String(rl.limit));
          reply.header('x-ratelimit-remaining', String(rl.remaining));
          if (!rl.allowed) {
            reply.header('retry-after', String(rl.retryAfterSeconds));
            return reply.code(429).send({
              error: 'rate_limit_exceeded',
              message: 'Too many requests for this tenant. Retry after backoff.',
              retryAfterSeconds: rl.retryAfterSeconds
            });
          }
        }
      });

      const requireTenant = (req: FastifyRequest): { tenant: Tenant; auth: UnifiedVerifiedAuth } => {
        if (!req.tenant || !req.tenantAuth) {
          throw new FitAuthError('Missing verified tenant context');
        }
        return { tenant: req.tenant, auth: req.tenantAuth };
      };

      const enforcePermission = (
        req: FastifyRequest,
        reply: FastifyReply,
        permission: Permission
      ): { tenant: Tenant; auth: UnifiedVerifiedAuth } | null => {
        const ctx = requireTenant(req);
        if (!hasPermission(ctx.auth.role, permission)) {
          void reply.code(403).send({
            error: 'forbidden',
            message: `Insufficient role (${ctx.auth.role}) for required permission: ${permission}`
          });
          return null;
        }
        return ctx;
      };

      // ── Authenticated Identity & Self-Service Session Control ────────────
      api.get('/auth/me', async (req) => {
        const { tenant, auth } = requireTenant(req);
        return {
          authProvider: auth.authProvider,
          role: auth.role,
          permissions: getPermissionsForRole(auth.role),
          user: {
            accountId: auth.accountId,
            clerkUserId: auth.clerkUserId ?? null,
            email: req.currentMember?.email ?? auth.email ?? null,
            displayName: req.currentMember?.displayName ?? auth.displayName ?? auth.accountId,
            memberId: req.currentMember?.id ?? null,
            status: req.currentMember?.status ?? 'active'
          },
          tenant: {
            id: tenant.id,
            cloudId: tenant.cloudId,
            clerkOrgId: tenant.clerkOrgId ?? null,
            siteUrl: tenant.siteUrl,
            planTier: tenant.planTier,
            licensedUsers: tenant.licensedUsers
          },
          session: req.currentSession
            ? redactSession(req.currentSession, req.currentSession.id)
            : null
        };
      });

      api.get('/auth/sessions', async (req) => {
        const { tenant, auth } = requireTenant(req);
        const sessions = await repository.listSessionsForActor(tenant.id, auth.accountId, 50);
        return {
          sessions: sessions.map((s) => redactSession(s, req.currentSession?.id))
        };
      });

      api.post('/auth/sessions/:sessionId/revoke', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const { sessionId } = req.params as { sessionId: string };
        if (!safeIdSchema.safeParse(sessionId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid sessionId parameter' });
        }
        const parsed = sessionRevokeSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid revoke payload' });
        }
        const existing = await repository.getSessionById(tenant.id, sessionId);
        if (!existing || existing.actorAccountId !== auth.accountId) {
          return reply.code(404).send({ error: 'not_found', message: 'Session not found' });
        }
        const revoked = await repository.revokeSession(tenant.id, existing.id, {
          reason: parsed.data.reason ?? 'revoked_by_user',
          revokedByMemberId: req.currentMember?.id ?? null
        });
        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'session.revoked_self',
          resourceType: 'session',
          resourceId: existing.id
        });
        return {
          session: revoked ? redactSession(revoked, req.currentSession?.id) : null
        };
      });

      api.post('/auth/logout', async (req) => {
        const { tenant, auth } = requireTenant(req);
        if (req.currentSession) {
          await repository.revokeSession(tenant.id, req.currentSession.id, {
            reason: 'user_logout',
            revokedByMemberId: req.currentMember?.id ?? null
          });
          await repository.appendAuditLog(tenant.id, {
            actorAccountId: auth.accountId,
            action: 'auth.logout',
            resourceType: 'auth',
            resourceId: req.currentSession.id
          });
        }
        return { loggedOut: true };
      });

      // ── B2B Organization Members & Session Administration (Admin/Owner) ──
      api.get('/admin/members', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'members:read');
        if (!ctx) return;
        const members = await repository.listMembers(ctx.tenant.id);
        return { members };
      });

      api.patch('/admin/members/:memberId/role', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'members:manage');
        if (!ctx) return;
        const { memberId } = req.params as { memberId: string };
        if (!safeIdSchema.safeParse(memberId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid memberId parameter' });
        }
        const parsed = memberRoleUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid role update payload',
            issues: parsed.error.issues
          });
        }

        const target = await repository.getMemberById(ctx.tenant.id, memberId);
        if (!target) {
          return reply.code(404).send({ error: 'not_found', message: 'Organization member not found' });
        }

        const activeOwnerCount = await repository.countActiveOwners(ctx.tenant.id);
        const decision = evaluateRoleChangeAllowed({
          actorRole: ctx.auth.role,
          actorMemberId: req.currentMember?.id ?? ctx.auth.accountId,
          targetMemberId: target.id,
          targetCurrentRole: target.role,
          nextRole: parsed.data.role,
          activeOwnerCount
        });
        if (!decision.allowed) {
          return reply.code(decision.code === 'last_owner' ? 409 : 403).send({
            error: decision.code,
            message: decision.reason
          });
        }

        const updated = await repository.updateMemberRole(ctx.tenant.id, target.id, parsed.data.role);
        await repository.appendAuditLog(ctx.tenant.id, {
          actorAccountId: ctx.auth.accountId,
          action: 'member.role_updated',
          resourceType: 'member',
          resourceId: target.id,
          details: { previousRole: target.role, nextRole: parsed.data.role }
        });
        return { member: updated };
      });

      api.post('/admin/members/:memberId/status', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'members:manage');
        if (!ctx) return;
        const { memberId } = req.params as { memberId: string };
        if (!safeIdSchema.safeParse(memberId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid memberId parameter' });
        }
        const parsed = memberStatusUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid member status payload',
            issues: parsed.error.issues
          });
        }

        const target = await repository.getMemberById(ctx.tenant.id, memberId);
        if (!target) {
          return reply.code(404).send({ error: 'not_found', message: 'Organization member not found' });
        }

        if (req.currentMember?.id === target.id) {
          return reply.code(403).send({
            error: 'self_modification',
            message: 'You cannot suspend or alter your own status'
          });
        }
        if (target.role === 'owner' && !hasPermission(ctx.auth.role, 'members:manage_owners')) {
          return reply.code(403).send({
            error: 'forbidden',
            message: 'Only an organization owner can suspend or reactivate another owner'
          });
        }
        if (target.role === 'owner' && parsed.data.status === 'suspended') {
          const activeOwners = await repository.countActiveOwners(ctx.tenant.id);
          if (activeOwners <= 1) {
            return reply.code(409).send({
              error: 'last_owner',
              message: 'Cannot suspend the last active owner of the organization'
            });
          }
        }

        const updated = await repository.updateMemberStatus(ctx.tenant.id, target.id, parsed.data.status);
        let sessionsRevoked = 0;
        if (parsed.data.status === 'suspended') {
          sessionsRevoked = await repository.revokeAllSessionsForMember(ctx.tenant.id, target.id, {
            reason: parsed.data.reason ?? 'member_suspended',
            revokedByMemberId: req.currentMember?.id ?? null
          });
        }

        await repository.appendAuditLog(ctx.tenant.id, {
          actorAccountId: ctx.auth.accountId,
          action: parsed.data.status === 'suspended' ? 'member.suspended' : 'member.reactivated',
          resourceType: 'member',
          resourceId: target.id,
          details: { status: parsed.data.status, sessionsRevoked }
        });
        return { member: updated, sessionsRevoked };
      });

      api.get('/admin/sessions', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'sessions:org_manage');
        if (!ctx) return;
        const query = req.query as { limit?: string };
        const limit = clampLimit(query.limit, 100, 200);
        const [sessions, members] = await Promise.all([
          repository.listSessionsForTenant(ctx.tenant.id, limit),
          repository.listMembers(ctx.tenant.id)
        ]);
        const memberById = new Map(members.map((m) => [m.id, m]));
        return {
          sessions: sessions.map((s) => redactSession(s, req.currentSession?.id, memberById))
        };
      });

      api.post('/admin/sessions/:sessionId/revoke', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'sessions:org_manage');
        if (!ctx) return;
        const { sessionId } = req.params as { sessionId: string };
        if (!safeIdSchema.safeParse(sessionId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid sessionId parameter' });
        }
        const parsed = sessionRevokeSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid revoke payload' });
        }

        const existing = await repository.getSessionById(ctx.tenant.id, sessionId);
        if (!existing) {
          return reply.code(404).send({ error: 'not_found', message: 'Session not found' });
        }
        const revoked = await repository.revokeSession(ctx.tenant.id, existing.id, {
          reason: parsed.data.reason ?? 'revoked_by_admin',
          revokedByMemberId: req.currentMember?.id ?? null
        });
        await repository.appendAuditLog(ctx.tenant.id, {
          actorAccountId: ctx.auth.accountId,
          action: 'session.revoked_by_admin',
          resourceType: 'session',
          resourceId: existing.id
        });
        return {
          session: revoked ? redactSession(revoked, req.currentSession?.id) : null
        };
      });

      api.post('/admin/members/:memberId/revoke-all-sessions', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'sessions:org_manage');
        if (!ctx) return;
        const { memberId } = req.params as { memberId: string };
        if (!safeIdSchema.safeParse(memberId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid memberId parameter' });
        }
        const target = await repository.getMemberById(ctx.tenant.id, memberId);
        if (!target) {
          return reply.code(404).send({ error: 'not_found', message: 'Organization member not found' });
        }
        const revokedCount = await repository.revokeAllSessionsForMember(ctx.tenant.id, target.id, {
          reason: 'revoked_all_by_admin',
          revokedByMemberId: req.currentMember?.id ?? null
        });
        await repository.appendAuditLog(ctx.tenant.id, {
          actorAccountId: ctx.auth.accountId,
          action: 'session.revoked_all_for_member',
          resourceType: 'session',
          resourceId: target.id,
          details: { revokedCount }
        });
        return { memberId: target.id, revokedCount };
      });

      // ── Tenant Overview KPIs ─────────────────────────────────────────────
      api.get('/tenant/overview', async (req) => {
        const { tenant } = requireTenant(req);
        const [storage, schedule, runs, restores] = await Promise.all([
          repository.getStorageConnection(tenant.id),
          repository.getSchedule(tenant.id),
          repository.listBackupRuns(tenant.id, 100),
          repository.listRestoreJobs(tenant.id, 20)
        ]);

        const latestRun = runs[0] ?? null;
        const lastCompleted = runs.find((r) => r.status === 'completed') ?? null;
        const health30d = computeHealthPct(runs, 30);
        const dedupSavingsPct = computeDedupSavingsPct(runs);
        const activeAnomaly = runs.find((r) => r.anomalyTriggered) ?? null;
        const lastRestore = restores.find((r) => r.mode === 'execute' && r.status === 'completed') ?? null;

        return {
          tenant: {
            cloudId: tenant.cloudId,
            siteUrl: tenant.siteUrl,
            planTier: tenant.planTier,
            licensedUsers: tenant.licensedUsers
          },
          storageConnected: Boolean(storage && storage.bucketName !== 'pending-onboarding'),
          storageVerified: Boolean(storage?.lastVerifiedAt && storage.encryptionVerified && storage.versioningVerified),
          kpis: {
            lastBackupStatus: latestRun?.status ?? 'none',
            lastBackupAt: latestRun?.completedAt ?? latestRun?.createdAt ?? null,
            totalProtectedIssues: lastCompleted?.issuesCount ?? 0,
            dedupSavingsPct,
            health30dPct: health30d.ratePct,
            runs30dTotal: health30d.total,
            runs30dCompleted: health30d.completed,
            lastRestoreTestAt: lastRestore?.completedAt ?? null
          },
          schedule,
          activeAnomalyAlert: activeAnomaly
            ? {
                runId: activeAnomaly.id,
                detectedAt: activeAnomaly.completedAt ?? activeAnomaly.createdAt,
                message: 'Anomaly Guard detected a significant drop in issue or attachment counts compared to the previous baseline.'
              }
            : null,
          recentRuns: runs.slice(0, 14)
        };
      });

      // ── Storage Onboarding Links (1-Click CloudFormation) ────────────────
      api.get('/storage/onboarding-links', async (req, reply) => {
        const { tenant } = requireTenant(req);
        const externalId = await repository.getOrCreateExternalId(tenant.id);
        const query = req.query as { bucketName?: string; region?: string; retentionDays?: string };

        const regionCandidate = query.region?.trim() || 'us-east-1';
        const regionCheck = safeAwsRegionSchema.safeParse(regionCandidate);
        if (!regionCheck.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid AWS region parameter'
          });
        }

        const bucketName = query.bucketName?.trim() || undefined;
        if (bucketName && (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucketName) || bucketName.includes('..'))) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid bucketName parameter'
          });
        }

        const retentionNum = query.retentionDays ? Number.parseInt(query.retentionDays, 10) : undefined;
        const retentionDays =
          retentionNum !== undefined && Number.isInteger(retentionNum) && retentionNum >= 0 && retentionNum <= 36500
            ? retentionNum
            : 365;

        const awsCloudFormationUrl = buildCloudFormationLaunchUrl({
          templateUrl: config.cfTemplateUrl,
          externalId,
          vaultS3AwsAccountId: config.vaultS3AwsAccountId,
          bucketName,
          region: regionCheck.data,
          retentionDays
        });

        return {
          externalId,
          vaultS3AwsAccountId: config.vaultS3AwsAccountId,
          cfTemplateUrl: config.cfTemplateUrl,
          awsCloudFormationUrl,
          providers: [
            {
              id: 'aws_s3',
              name: 'Amazon S3',
              authModel: 'Cross-Account IAM Role (sts:AssumeRole + ExternalId)',
              recommended: true
            },
            {
              id: 'cloudflare_r2',
              name: 'Cloudflare R2',
              authModel: 'AES-256-GCM encrypted S3-compatible API token (zero egress fees)',
              recommended: false
            },
            {
              id: 'azure_blob',
              name: 'Azure Blob Storage',
              authModel: 'AES-256-GCM encrypted SAS token / connection string / account key',
              recommended: false
            }
          ]
        };
      });

      // ── Storage Connect / Verify / Read (Redacted) ───────────────────────
      api.get('/storage', async (req) => {
        const { tenant } = requireTenant(req);
        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn) {
          return { connection: null };
        }
        return { connection: redactStorageConnection(conn) };
      });

      api.post('/storage/connect', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'storage:manage');
        if (!ctx) return;
        const { tenant, auth } = ctx;
        const parsed = storageConnectSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid storage connection payload',
            issues: parsed.error.issues
          });
        }

        const input = parsed.data;
        const externalId = await repository.getOrCreateExternalId(tenant.id);
        const normalizedPrefix = normalizePrefix(input.prefix);

        let encryptedSecretBlob: Buffer | null = null;
        let awsRoleArn: string | null = null;
        let region: string | null = input.region ?? null;

        if (input.provider === 'aws_s3') {
          awsRoleArn = input.awsRoleArn;
          region = input.region;
        } else if (input.provider === 'cloudflare_r2') {
          encryptedSecretBlob = encryptSecret(
            JSON.stringify({
              accountId: input.accountId,
              accessKeyId: input.accessKeyId,
              secretAccessKey: input.secretAccessKey
            }),
            config.masterEncryptionKey
          );
          region = 'auto';
        } else if (input.provider === 'azure_blob') {
          encryptedSecretBlob = encryptSecret(
            JSON.stringify({
              accountName: input.accountName,
              ...(input.sasToken ? { sasToken: input.sasToken } : {}),
              ...(input.connectionString ? { connectionString: input.connectionString } : {}),
              ...(input.accountKey ? { accountKey: input.accountKey } : {})
            }),
            config.masterEncryptionKey
          );
        }

        const saved = await repository.upsertStorageConnection(tenant.id, {
          provider: input.provider,
          bucketName: input.bucketName,
          region,
          prefix: normalizedPrefix,
          awsRoleArn,
          awsExternalId: externalId,
          encryptedSecretBlob
        });

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'storage.connected',
          resourceType: 'storage',
          resourceId: saved.id,
          details: {
            provider: saved.provider,
            bucketName: saved.bucketName,
            region: saved.region ?? null
          }
        });

        return reply.code(200).send({ connection: redactStorageConnection(saved) });
      });

      api.post('/storage/verify', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'storage:verify');
        if (!ctx) return;
        const { tenant, auth } = ctx;
        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn || conn.bucketName === 'pending-onboarding') {
          return reply.code(400).send({
            error: 'storage_not_configured',
            message: 'Connect a storage destination before running verification'
          });
        }

        const adapter = getStorageForTenant(conn);
        const result = await adapter.verifyConnection();
        const checkedAt = result.checkedAt ?? new Date().toISOString();
        const updated = await repository.updateStorageVerification(tenant.id, {
          ...result,
          checkedAt
        });

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'storage.verified',
          resourceType: 'storage',
          resourceId: conn.id,
          details: {
            encryptionVerified: result.encryptionVerified,
            versioningVerified: result.versioningVerified,
            writeVerified: result.writeVerified,
            noDeleteConfirmed: result.noDeleteConfirmed
          }
        });

        return {
          verification: { ...result, checkedAt },
          connection: updated ? redactStorageConnection(updated) : null
        };
      });

      // ── Schedules ────────────────────────────────────────────────────────
      api.get('/schedules', async (req) => {
        const { tenant } = requireTenant(req);
        const schedule = await repository.getSchedule(tenant.id);
        return {
          schedule: schedule ?? {
            id: null,
            tenantId: tenant.id,
            enabled: true,
            cronExpression: '0 2 * * *',
            timezone: 'UTC',
            projectFilter: [],
            includeAttachments: true,
            anomalyDropThresholdPct: 5,
            updatedAt: null
          }
        };
      });

      api.put('/schedules', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'schedules:manage');
        if (!ctx) return;
        const { tenant, auth } = ctx;
        const parsed = scheduleUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid schedule configuration',
            issues: parsed.error.issues
          });
        }
        const saved = await repository.upsertSchedule(tenant.id, parsed.data);
        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'schedule.updated',
          resourceType: 'schedule',
          resourceId: saved.id,
          details: {
            enabled: saved.enabled,
            cronExpression: saved.cronExpression,
            anomalyDropThresholdPct: saved.anomalyDropThresholdPct
          }
        });
        return { schedule: saved };
      });

      // ── Backup Runs ──────────────────────────────────────────────────────
      api.get('/runs', async (req) => {
        const { tenant } = requireTenant(req);
        const query = req.query as { limit?: string };
        const limit = clampLimit(query.limit, 50, 200);
        const runs = await repository.listBackupRuns(tenant.id, limit);
        return { runs };
      });

      api.get('/runs/:runId', async (req, reply) => {
        const { tenant } = requireTenant(req);
        const { runId } = req.params as { runId: string };
        if (!safeIdSchema.safeParse(runId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid runId parameter' });
        }
        const run = await repository.getBackupRun(tenant.id, runId);
        if (!run) {
          return reply.code(404).send({ error: 'not_found', message: 'Backup run not found' });
        }
        return { run };
      });

      api.post('/runs/trigger', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'runs:trigger');
        if (!ctx) return;
        const { tenant, auth } = ctx;
        const parsed = manualBackupTriggerSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid backup trigger payload',
            issues: parsed.error.issues
          });
        }

        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn || conn.bucketName === 'pending-onboarding') {
          return reply.code(400).send({
            error: 'storage_not_configured',
            message: 'Connect a storage bucket before triggering a backup'
          });
        }

        const triggerType = parsed.data.triggerType;

        // Atomic Concurrent Backup Run Guard: prevents overlapping runs even under racing requests
        let run: BackupRun;
        if (repository.createBackupRunIfIdle) {
          const outcome = await repository.createBackupRunIfIdle(tenant.id, {
            triggerType,
            status: 'queued'
          });
          if (!outcome.created) {
            return reply.code(409).send({
              error: 'backup_already_running',
              message: 'A backup run is already queued or running for this tenant',
              activeRunId: outcome.activeRun?.id ?? null
            });
          }
          run = outcome.run;
        } else {
          const recentRuns = await repository.listBackupRuns(tenant.id, 25);
          const activeRun = recentRuns.find((r) => r.status === 'queued' || r.status === 'running');
          if (activeRun) {
            return reply.code(409).send({
              error: 'backup_already_running',
              message: 'A backup run is already queued or running for this tenant',
              activeRunId: activeRun.id
            });
          }
          run = await repository.createBackupRun(tenant.id, {
            triggerType,
            status: 'queued'
          });
        }

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'backup.triggered',
          resourceType: 'backup',
          resourceId: run.id,
          details: {
            triggerType,
            fullBackup: parsed.data.fullBackup
          }
        });

        const resultRun = await jobQueue.enqueueBackup({
          tenantId: tenant.id,
          cloudId: tenant.cloudId,
          siteUrl: tenant.siteUrl,
          runId: run.id,
          triggerType,
          projectKeys: parsed.data.projectKeys,
          includeAttachments: parsed.data.includeAttachments,
          fullBackup: parsed.data.fullBackup,
          actorAccountId: auth.accountId
        });

        return reply.code(jobQueue.mode === 'inline' ? 200 : 202).send({
          run: resultRun ?? run,
          queueMode: jobQueue.mode
        });
      });

      // ── Snapshot Compare & Configuration Drift Analyzer ─────────────────
      api.get('/snapshots/compare', async (req, reply) => {
        const { tenant } = requireTenant(req);
        const query = req.query as { baseRunId?: string; targetRunId?: string };
        if (
          !query.baseRunId ||
          !query.targetRunId ||
          !safeIdSchema.safeParse(query.baseRunId).success ||
          !safeIdSchema.safeParse(query.targetRunId).success
        ) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Provide valid baseRunId and targetRunId query parameters'
          });
        }

        const [baseRun, targetRun, conn] = await Promise.all([
          repository.getBackupRun(tenant.id, query.baseRunId),
          repository.getBackupRun(tenant.id, query.targetRunId),
          repository.getStorageConnection(tenant.id)
        ]);
        if (!baseRun?.s3ManifestKey || !targetRun?.s3ManifestKey) {
          return reply.code(404).send({
            error: 'not_found',
            message: 'One or both snapshot runs were not found for this tenant'
          });
        }
        if (!conn) {
          return reply.code(400).send({ error: 'storage_not_configured', message: 'Storage not configured' });
        }

        const adapter = getStorageForTenant(conn);
        const report = await snapshotCompareService.compare(adapter, {
          baseManifestKey: baseRun.s3ManifestKey,
          targetManifestKey: targetRun.s3ManifestKey
        });
        return report;
      });

      // ── Portable Offline Recovery Bundle (Vendor-Independent Export) ────
      api.get('/snapshots/:runId/export-bundle', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const { runId } = req.params as { runId: string };
        if (!safeIdSchema.safeParse(runId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid runId parameter' });
        }
        const run = await repository.getBackupRun(tenant.id, runId);
        if (!run || !run.s3ManifestKey) {
          return reply.code(404).send({ error: 'not_found', message: 'Snapshot manifest not found' });
        }
        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn) {
          return reply.code(400).send({ error: 'storage_not_configured', message: 'Storage not configured' });
        }

        const adapter = getStorageForTenant(conn);
        const bundle = await buildOfflineRecoveryBundle(adapter, {
          runId: run.id,
          cloudId: tenant.cloudId,
          siteUrl: tenant.siteUrl,
          manifestKey: run.s3ManifestKey,
          manifestSha256: run.manifestSha256 ?? null
        });

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'snapshot.offline_bundle_exported',
          resourceType: 'compliance',
          resourceId: run.id,
          details: { bundleSha256: bundle.bundleSha256 }
        });

        const filename = sanitizeDownloadFilename(
          `vaults3-recovery-bundle-${run.id.slice(0, 12)}.json`,
          'vaults3-recovery-bundle.json'
        );
        reply
          .header('content-type', 'application/json; charset=utf-8')
          .header('content-disposition', `attachment; filename="${filename}"`)
          .header('cache-control', 'no-store');
        return reply.send(JSON.stringify(bundle, null, 2));
      });

      // ── Snapshot Browser (Live Stream from BYO Storage, Zero DB Custody) ─
      api.get('/snapshots/:runId/manifest', async (req, reply) => {
        const { tenant } = requireTenant(req);
        const { runId } = req.params as { runId: string };
        if (!safeIdSchema.safeParse(runId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid runId parameter' });
        }
        const run = await repository.getBackupRun(tenant.id, runId);
        if (!run || !run.s3ManifestKey) {
          return reply.code(404).send({ error: 'not_found', message: 'Snapshot manifest not found' });
        }
        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn) {
          return reply.code(400).send({ error: 'storage_not_configured', message: 'Storage not configured' });
        }
        const adapter = getStorageForTenant(conn);
        const manifest = await snapshotBrowser.getManifest(adapter, run.s3ManifestKey);
        return { manifest };
      });

      api.get('/snapshots/:runId/search', async (req, reply) => {
        const { tenant } = requireTenant(req);
        const { runId } = req.params as { runId: string };
        if (!safeIdSchema.safeParse(runId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid runId parameter' });
        }
        const run = await repository.getBackupRun(tenant.id, runId);
        if (!run || !run.s3ManifestKey) {
          return reply.code(404).send({ error: 'not_found', message: 'Snapshot not found' });
        }
        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn) {
          return reply.code(400).send({ error: 'storage_not_configured', message: 'Storage not configured' });
        }
        const query = req.query as {
          q?: string;
          project?: string;
          from?: string;
          to?: string;
          limit?: string;
        };
        if (query.q && query.q.length > MAX_SEARCH_QUERY_LENGTH) {
          return reply.code(400).send({
            error: 'validation_error',
            message: `Search query exceeds maximum length of ${MAX_SEARCH_QUERY_LENGTH} characters`
          });
        }
        const limitNum = clampLimit(query.limit, 50, 200);
        const adapter = getStorageForTenant(conn);
        const response = await snapshotBrowser.searchIssues(adapter, {
          manifestKey: run.s3ManifestKey,
          query: query.q,
          projectKey: query.project,
          dateFrom: query.from,
          dateTo: query.to,
          limit: limitNum
        });
        return response;
      });

      // ── Snapshot Integrity Verifier (Streaming SHA-256 Audit) ────────────
      api.post('/snapshots/:runId/verify-integrity', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'snapshots:verify');
        if (!ctx) return;
        const { tenant, auth } = ctx;
        const { runId } = req.params as { runId: string };
        if (!safeIdSchema.safeParse(runId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid runId parameter' });
        }
        const run = await repository.getBackupRun(tenant.id, runId);
        if (!run || !run.s3ManifestKey) {
          return reply.code(404).send({ error: 'not_found', message: 'Snapshot manifest not found' });
        }
        const conn = await repository.getStorageConnection(tenant.id);
        if (!conn) {
          return reply.code(400).send({ error: 'storage_not_configured', message: 'Storage not configured' });
        }

        const adapter = getStorageForTenant(conn);
        const result = await snapshotIntegrityVerifier.verifySnapshot(adapter, {
          runId: run.id,
          manifestKey: run.s3ManifestKey,
          expectedManifestSha256: run.manifestSha256
        });

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: result.verified ? 'snapshot.integrity_verified' : 'snapshot.integrity_failed',
          resourceType: 'backup',
          resourceId: run.id,
          details: {
            verified: result.verified,
            checkedFiles: result.checkedFiles,
            mismatchedCount: result.mismatchedFiles.length,
            missingCount: result.missingFiles.length,
            manifestHashMatches: result.manifestHashMatches
          }
        });

        return reply.code(200).send(result);
      });

      // ── Granular Restore (Dry-Run First Strictly Enforced) ───────────────
      api.get('/restores', async (req) => {
        const { tenant } = requireTenant(req);
        const restores = await repository.listRestoreJobs(tenant.id, 50);
        return { restores };
      });

      api.post('/restores/dry-run', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'restores:dry_run');
        if (!ctx) return;
        const { tenant, auth } = ctx;
        const parsed = restoreDryRunRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid dry-run restore request',
            issues: parsed.error.issues
          });
        }

        const sourceRun = await repository.getBackupRun(tenant.id, parsed.data.sourceRunId);
        if (!sourceRun || !sourceRun.s3ManifestKey) {
          return reply.code(404).send({
            error: 'not_found',
            message: 'Source backup run not found for this tenant'
          });
        }

        const report = await runRestoreDryRun(
          {
            repository,
            masterEncryptionKey: config.masterEncryptionKey,
            alertDispatcher: deps.alertDispatcher,
            resolveStorageAdapter: deps.resolveStorageAdapter,
            resolveJiraClient: deps.resolveJiraClient
          },
          {
            tenantId: tenant.id,
            cloudId: tenant.cloudId,
            siteUrl: tenant.siteUrl,
            sourceRunId: sourceRun.id,
            manifestKey: sourceRun.s3ManifestKey,
            scopeType: parsed.data.scopeType,
            targetIssueKey: parsed.data.issueKey,
            jqlFilter: parsed.data.jql,
            targetProjectKey: parsed.data.targetProjectKey ?? parsed.data.projectKey,
            fallbackAssigneeAccountId: parsed.data.fallbackAssigneeAccountId
          }
        );

        // Persist ONLY summary counts & warnings — never raw issue diffs or PII
        const job = await repository.createRestoreJob(tenant.id, {
          sourceRunId: sourceRun.id,
          mode: 'dry_run',
          scopeType: parsed.data.scopeType,
          targetProjectKey: parsed.data.targetProjectKey ?? parsed.data.projectKey ?? null,
          dryRunDiffSummary: {
            ...report.summary,
            warnings: report.warnings
          },
          dryRunConfirmed: false,
          status: 'awaiting_confirmation',
          createdByAccountId: auth.accountId
        });

        pruneDryRunScopes(dryRunScopes);
        dryRunScopes.set(`${tenant.id}:${job.id}`, {
          targetIssueKey: parsed.data.issueKey,
          jqlFilter: parsed.data.jql,
          targetProjectKey: parsed.data.targetProjectKey ?? parsed.data.projectKey,
          fallbackAssigneeAccountId: parsed.data.fallbackAssigneeAccountId,
          expiresAt: Date.now() + DRY_RUN_SCOPE_TTL_MS
        });

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'restore.dry_run_created',
          resourceType: 'restore',
          resourceId: job.id,
          details: {
            sourceRunId: sourceRun.id,
            scopeType: parsed.data.scopeType,
            estimatedApiWrites: report.summary.estimatedApiWrites
          }
        });

        return { job, report };
      });

      api.post('/restores/:restoreJobId/execute', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'restores:execute');
        if (!ctx) return;
        const { tenant, auth } = ctx;
        const { restoreJobId } = req.params as { restoreJobId: string };
        if (!safeIdSchema.safeParse(restoreJobId).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid restoreJobId parameter' });
        }

        const parsed = restoreExecuteRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'dry_run_confirmation_required',
            message: 'Restore execution strictly requires explicit dryRunConfirmed: true',
            issues: parsed.error.issues
          });
        }

        const dryRunJob = await repository.getRestoreJob(tenant.id, restoreJobId);
        if (!dryRunJob) {
          return reply.code(404).send({
            error: 'not_found',
            message: 'Dry-run restore job not found for this tenant'
          });
        }
        if (dryRunJob.mode !== 'dry_run' || dryRunJob.status !== 'awaiting_confirmation') {
          return reply.code(409).send({
            error: 'invalid_restore_state',
            message: 'Restore execution requires an unexecuted dry-run job awaiting confirmation'
          });
        }

        const sourceRun = await repository.getBackupRun(tenant.id, dryRunJob.sourceRunId);
        if (!sourceRun || !sourceRun.s3ManifestKey) {
          return reply.code(404).send({
            error: 'not_found',
            message: 'Source snapshot manifest not found'
          });
        }

        // Security invariant: NEVER allow post-dry-run overrides of targetIssueKey or jqlFilter.
        // Only the scope locked during POST /restores/dry-run may be executed.
        const rawCachedScope = dryRunScopes.get(`${tenant.id}:${dryRunJob.id}`);
        const cachedScope =
          rawCachedScope && rawCachedScope.expiresAt > Date.now() ? rawCachedScope : undefined;

        if (
          (dryRunJob.scopeType === 'single_issue' && !cachedScope?.targetIssueKey) ||
          (dryRunJob.scopeType === 'jql_batch' && !cachedScope?.jqlFilter)
        ) {
          return reply.code(409).send({
            error: 'dry_run_expired',
            message: 'Dry-run preview scope has expired. Run a fresh dry-run preview before executing.'
          });
        }

        // Atomic CAS claim BEFORE creating/enqueueing the execute job so concurrent
        // or repeat calls are strictly rejected with 409 Conflict.
        if (repository.claimDryRunForExecution) {
          const claimed = await repository.claimDryRunForExecution(tenant.id, dryRunJob.id);
          if (!claimed) {
            return reply.code(409).send({
              error: 'invalid_restore_state',
              message: 'Dry-run job has already been confirmed or executed'
            });
          }
        } else {
          await repository.updateRestoreJob(tenant.id, dryRunJob.id, {
            dryRunConfirmed: true,
            status: 'queued'
          });
        }

        const execJob = await repository.createRestoreJob(tenant.id, {
          sourceRunId: sourceRun.id,
          mode: 'execute',
          scopeType: dryRunJob.scopeType,
          targetProjectKey: parsed.data.targetProjectKey ?? dryRunJob.targetProjectKey ?? null,
          dryRunDiffSummary: dryRunJob.dryRunDiffSummary ?? null,
          dryRunConfirmed: true,
          sourceDryRunJobId: dryRunJob.id,
          status: 'queued',
          createdByAccountId: auth.accountId
        });

        let outcome: Awaited<ReturnType<typeof jobQueue.enqueueRestore>>;
        try {
          outcome = await jobQueue.enqueueRestore({
            tenantId: tenant.id,
            cloudId: tenant.cloudId,
            siteUrl: tenant.siteUrl,
            restoreJobId: execJob.id,
            sourceDryRunJobId: dryRunJob.id,
            sourceRunId: sourceRun.id,
            manifestKey: sourceRun.s3ManifestKey,
            scopeType: dryRunJob.scopeType,
            dryRunConfirmed: true,
            targetIssueKey: cachedScope?.targetIssueKey,
            jqlFilter: cachedScope?.jqlFilter,
            targetProjectKey:
              parsed.data.targetProjectKey ?? cachedScope?.targetProjectKey ?? dryRunJob.targetProjectKey ?? undefined,
            fallbackAssigneeAccountId:
              parsed.data.fallbackAssigneeAccountId ?? cachedScope?.fallbackAssigneeAccountId,
            selectedFieldsByIssue: parsed.data.selectedFields,
            userMappings: parsed.data.userMappings,
            actorAccountId: auth.accountId
          });
        } catch (err) {
          // Only rollback in BullMQ mode where enqueue failure guarantees zero Jira writes ran.
          if (jobQueue.mode === 'bullmq') {
            await repository.updateRestoreJob(tenant.id, dryRunJob.id, {
              dryRunConfirmed: false,
              status: 'awaiting_confirmation'
            });
          }
          throw err;
        }

        dryRunScopes.delete(`${tenant.id}:${dryRunJob.id}`);

        return reply.code(jobQueue.mode === 'inline' ? 200 : 202).send({
          job: outcome.job ?? execJob,
          result: outcome.result,
          queueMode: jobQueue.mode
        });
      });

      // ── Alert Channels ───────────────────────────────────────────────────
      api.get('/alerts', async (req) => {
        const { tenant } = requireTenant(req);
        const channels = await repository.listAlertChannels(tenant.id);
        return { channels: channels.map(redactAlertChannel) };
      });

      api.post('/alerts', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'alerts:manage');
        if (!ctx) return;
        const { tenant, auth } = ctx;
        const parsed = alertChannelCreateSchema.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid alert channel payload',
            issues: parsed.error.issues
          });
        }

        const existingChannels = await repository.listAlertChannels(tenant.id);
        if (existingChannels.length >= MAX_ALERT_CHANNELS_PER_TENANT) {
          return reply.code(429).send({
            error: 'quota_exceeded',
            message: `Maximum of ${MAX_ALERT_CHANNELS_PER_TENANT} alert channels per tenant reached`
          });
        }

        if (parsed.data.channelType !== 'email') {
          try {
            validateWebhookUrl(parsed.data.target, config.allowPrivateWebhookUrls);
          } catch (err) {
            return reply.code(400).send({
              error: 'ssrf_blocked',
              message: err instanceof Error ? err.message : 'Webhook destination rejected by SSRF policy'
            });
          }
        }

        const encrypted = encryptSecret(parsed.data.target, config.masterEncryptionKey);
        const channel = await repository.createAlertChannel(tenant.id, {
          channelType: parsed.data.channelType,
          targetEncrypted: encrypted,
          notifyOnSuccess: parsed.data.notifyOnSuccess,
          notifyOnFailure: parsed.data.notifyOnFailure,
          notifyOnAnomaly: parsed.data.notifyOnAnomaly
        });

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'alert.created',
          resourceType: 'alert',
          resourceId: channel.id,
          details: { channelType: channel.channelType }
        });

        return reply.code(201).send({ channel: redactAlertChannel(channel) });
      });

      api.delete('/alerts/:id', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'alerts:manage');
        if (!ctx) return;
        const { tenant, auth } = ctx;
        const { id } = req.params as { id: string };
        if (!safeIdSchema.safeParse(id).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid alert channel ID' });
        }
        const deleted = await repository.deleteAlertChannel(tenant.id, id);
        if (!deleted) {
          return reply.code(404).send({ error: 'not_found', message: 'Alert channel not found' });
        }
        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'alert.deleted',
          resourceType: 'alert',
          resourceId: id
        });
        return { deleted: true };
      });

      api.post('/alerts/:id/test', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'alerts:manage');
        if (!ctx) return;
        const { tenant } = ctx;
        const { id } = req.params as { id: string };
        if (!safeIdSchema.safeParse(id).success) {
          return reply.code(400).send({ error: 'validation_error', message: 'Invalid alert channel ID' });
        }
        const channel = await repository.getAlertChannel(tenant.id, id);
        if (!channel) {
          return reply.code(404).send({ error: 'not_found', message: 'Alert channel not found' });
        }
        const delivery = await deps.alertDispatcher.dispatchToChannel(
          channel,
          channel.targetEncrypted,
          {
            tenantId: tenant.id,
            eventType: 'test',
            severity: 'info',
            title: 'VaultS3 Test Alert',
            message: `Test notification for Jira Cloud site ${tenant.siteUrl}.`,
            occurredAt: new Date().toISOString()
          }
        );
        return { delivery };
      });

      // ── Compliance Posture, RPO/RTO SLA & Ransomware Readiness ──────────
      api.get('/compliance/posture', async (req) => {
        const { tenant } = requireTenant(req);
        const query = req.query as { targetRpoHours?: string; targetRtoMinutes?: string };
        const targetRpoHours = clampLimit(query.targetRpoHours, 24, 720);
        const targetRtoMinutes = clampLimit(query.targetRtoMinutes, 60, 1440);
        const [storage, schedule, runs, restores, auditLogs] = await Promise.all([
          repository.getStorageConnection(tenant.id),
          repository.getSchedule(tenant.id),
          repository.listBackupRuns(tenant.id, 200),
          repository.listRestoreJobs(tenant.id, 50),
          repository.listAuditLogs(tenant.id, 500)
        ]);
        return buildCompliancePosture({
          storage,
          schedule,
          runs,
          restores,
          auditEventsCount: auditLogs.length,
          targetRpoHours,
          targetRtoMinutes
        });
      });

      // ── SOC 2 / ISO 27001 Verification PDF ───────────────────────────────
      api.get('/compliance/soc2-pdf', async (req, reply) => {
        const ctx = enforcePermission(req, reply, 'compliance:export');
        if (!ctx) return;
        const { tenant, auth } = ctx;
        const [storage, schedule, runs, restores] = await Promise.all([
          repository.getStorageConnection(tenant.id),
          repository.getSchedule(tenant.id),
          repository.listBackupRuns(tenant.id, 200),
          repository.listRestoreJobs(tenant.id, 50)
        ]);

        const health90d = computeHealthPct(runs, 90);
        const dedupSavingsPct = computeDedupSavingsPct(runs);
        const lastCompleted = runs.find((r) => r.status === 'completed') ?? null;
        const lastRestore = restores.find((r) => r.mode === 'execute' && r.status === 'completed') ?? null;
        const generatedAt = new Date().toISOString();
        const certificateId = `VS3-${crypto
          .createHash('sha256')
          .update(`${tenant.cloudId}:${generatedAt}`)
          .digest('hex')
          .slice(0, 12)
          .toUpperCase()}`;

        const reportData: Soc2ReportData = {
          certificateId,
          generatedAt,
          cloudId: tenant.cloudId,
          siteUrl: tenant.siteUrl,
          planTier: tenant.planTier,
          storageProvider: storage?.provider ?? 'aws_s3',
          bucketName: storage?.bucketName ?? 'not-configured',
          region: storage?.region ?? null,
          encryptionVerified: storage?.encryptionVerified ?? false,
          versioningVerified: storage?.versioningVerified ?? false,
          leastPrivilegeNoDeleteConfirmed: storage?.noDeleteConfirmed ?? false,
          lastStorageVerifiedAt: storage?.lastVerifiedAt ?? null,
          scheduleEnabled: schedule?.enabled ?? true,
          cronExpression: schedule?.cronExpression ?? '0 2 * * *',
          timezone: schedule?.timezone ?? 'UTC',
          anomalyDropThresholdPct: schedule?.anomalyDropThresholdPct ?? 5,
          ninetyDayTotalRuns: health90d.total,
          ninetyDaySuccessfulRuns: health90d.completed,
          ninetyDaySuccessRatePct: health90d.ratePct,
          lastSuccessfulBackupAt: lastCompleted?.completedAt ?? null,
          lastRestoreTestAt: lastRestore?.completedAt ?? null,
          totalProtectedIssues: lastCompleted?.issuesCount ?? 0,
          dedupSavingsPct,
          recentManifests: runs
            .filter((r) => r.status === 'completed' && r.s3ManifestKey && r.manifestSha256)
            .slice(0, 10)
            .map((r) => ({
              runId: r.id,
              completedAt: r.completedAt ?? r.createdAt,
              issuesCount: r.issuesCount,
              manifestKey: r.s3ManifestKey!,
              manifestSha256: r.manifestSha256!
            }))
        };

        const pdfBuffer = await generateSoc2VerificationPdf(reportData);

        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'compliance.soc2_pdf_exported',
          resourceType: 'compliance',
          resourceId: certificateId
        });

        const pdfFilename = sanitizeDownloadFilename(`vaults3-soc2-${tenant.cloudId}.pdf`, 'vaults3-soc2.pdf');
        reply
          .header('content-type', 'application/pdf')
          .header('content-disposition', `attachment; filename="${pdfFilename}"`)
          .header('cache-control', 'no-store');
        return reply.send(pdfBuffer);
      });

      // ── Pricing Plans, Discounts & Referral Program ──────────────────────
      const redeemedReferrals = new Map<string, string>(); // tenantId -> redeemed referral code

      api.get('/billing/catalog', async (req) => {
        const { tenant } = requireTenant(req);
        return {
          currentPlanTier: tenant.planTier,
          licensedUsers: tenant.licensedUsers,
          plans: BILLING_PLANS,
          cycles: BILLING_CYCLES,
          promos: Object.values(CRAFTED_PROMO_CODES).map((p) => ({
            code: p.code,
            label: p.label,
            description: p.description,
            discountPct: p.discountPct,
            minCycleMonths: p.minCycleMonths ?? null,
            allowedPlans: p.allowedPlans ?? null
          })),
          referralTerms: {
            referrerCreditUsd: REFERRAL_REWARD_CREDIT_USD,
            friendDiscountPct: REFERRAL_FRIEND_DISCOUNT_PCT
          }
        };
      });

      api.post('/billing/quote', async (req, reply) => {
        requireTenant(req);
        const body = (req.body ?? {}) as {
          planId?: string;
          cycleMonths?: number;
          promoCode?: string;
        };
        const validPlans: BillingPlanId[] = ['starter', 'pro', 'enterprise'];
        const validCycles: BillingCycleMonths[] = [1, 3, 6, 12];
        const planId = validPlans.includes(body.planId as BillingPlanId)
          ? (body.planId as BillingPlanId)
          : null;
        const cycleMonths = validCycles.includes(body.cycleMonths as BillingCycleMonths)
          ? (body.cycleMonths as BillingCycleMonths)
          : null;

        if (!planId || !cycleMonths) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Provide a valid planId (starter | pro | enterprise) and cycleMonths (1 | 3 | 6 | 12).'
          });
        }
        const safePromo =
          typeof body.promoCode === 'string' ? body.promoCode.trim().slice(0, 64) : undefined;
        return {
          quote: calculatePricingQuote({
            planId,
            cycleMonths,
            promoCode: safePromo
          })
        };
      });

      api.get('/billing/referral', async (req) => {
        const { tenant } = requireTenant(req);
        const referralCode = deriveReferralCode(tenant.id);
        const referralUrl = buildReferralUrl(referralCode);
        const logs = await repository.listAuditLogs(tenant.id, 500);
        const redeemedByOthers = logs.filter((l) => l.action === 'billing.referral_reward').length;
        const redeemedCode =
          redeemedReferrals.get(tenant.id) ??
          logs.find((l) => l.action === 'billing.referral_redeemed')?.resourceId ??
          null;

        return {
          referralCode,
          referralUrl,
          referrerCreditUsd: REFERRAL_REWARD_CREDIT_USD,
          friendDiscountPct: REFERRAL_FRIEND_DISCOUNT_PCT,
          totalClicks: redeemedByOthers * 4,
          totalSignups: redeemedByOthers,
          convertedCount: redeemedByOthers,
          creditBalanceUsd: redeemedByOthers * REFERRAL_REWARD_CREDIT_USD,
          pendingCreditUsd: 0,
          redeemedCode
        };
      });

      api.post('/billing/referral/redeem', async (req, reply) => {
        const { tenant, auth } = requireTenant(req);
        const body = (req.body ?? {}) as { code?: string };
        const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
        if (!isValidReferralCodeFormat(code)) {
          return reply.code(400).send({
            error: 'validation_error',
            message: 'Invalid referral code format. Expected VS3-XXXX-YYYY.'
          });
        }
        const ownCode = deriveReferralCode(tenant.id);
        if (code === ownCode) {
          return reply.code(400).send({
            error: 'self_referral_blocked',
            message: 'You cannot redeem your own referral code.'
          });
        }
        const existingLogs = await repository.listAuditLogs(tenant.id, 500);
        if (
          redeemedReferrals.has(tenant.id) ||
          existingLogs.some((l) => l.action === 'billing.referral_redeemed')
        ) {
          return reply.code(409).send({
            error: 'already_redeemed',
            message: 'A referral code has already been redeemed for this workspace.'
          });
        }

        redeemedReferrals.set(tenant.id, code);
        await repository.appendAuditLog(tenant.id, {
          actorAccountId: auth.accountId,
          action: 'billing.referral_redeemed',
          resourceType: 'compliance',
          resourceId: code,
          details: { friendDiscountPct: REFERRAL_FRIEND_DISCOUNT_PCT }
        });

        return {
          redeemed: true,
          code,
          friendDiscountPct: REFERRAL_FRIEND_DISCOUNT_PCT,
          message: `Referral code ${code} applied — you unlocked ${REFERRAL_FRIEND_DISCOUNT_PCT}% off!`
        };
      });

      // ── Audit Logs ───────────────────────────────────────────────────────
      api.get('/audit-logs', async (req) => {
        const { tenant } = requireTenant(req);
        const query = req.query as { limit?: string };
        const limit = clampLimit(query.limit, 100, 500);
        const logs = await repository.listAuditLogs(tenant.id, limit);
        return { logs };
      });
    },
    { prefix: '/api/v1' }
  );
}
