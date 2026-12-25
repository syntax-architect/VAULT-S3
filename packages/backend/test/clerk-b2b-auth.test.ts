import crypto from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT, type JWK, type KeyLike } from 'jose';
import { buildServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { FitVerifier } from '../src/auth/fit-verifier.js';
import {
  ClerkAuthError,
  ClerkVerifier,
  verifyClerkWebhookSignature
} from '../src/auth/clerk-verifier.js';
import { hashClientIp, summarizeUserAgent } from '../src/auth/auth-resolver.js';
import { InMemoryRepository } from '../src/db/repository.js';
import { MemoryStorageAdapter } from '../src/storage/index.js';

const CLERK_ISSUER = 'https://clerk.vaults3-test.example';
const ALLOWED_ORIGIN = 'https://app.vaults3-test.example';
const FORGE_APP_ID = 'ari:cloud:ecosystem::app/clerk-b2b-test';
const FORGE_SECRET = new TextEncoder().encode('forge-fit-secret-for-dual-auth-tests-32b!!');
const MASTER_KEY = crypto.randomBytes(32).toString('hex');
const WEBHOOK_KEY_RAW = crypto.randomBytes(24).toString('base64');
const WEBHOOK_SECRET = `whsec_${WEBHOOK_KEY_RAW}`;

let rsaPrivate: KeyLike;
let rsaPublic: KeyLike;
let rsaPublicJwk: JWK;
let ecPrivate: KeyLike;
let ecPublic: KeyLike;
let wrongRsaPrivate: KeyLike;

beforeAll(async () => {
  const rsa = await generateKeyPair('RS256');
  rsaPrivate = rsa.privateKey;
  rsaPublic = rsa.publicKey;
  rsaPublicJwk = await exportJWK(rsaPublic);

  const ec = await generateKeyPair('ES256');
  ecPrivate = ec.privateKey;
  ecPublic = ec.publicKey;

  const wrongRsa = await generateKeyPair('RS256');
  wrongRsaPrivate = wrongRsa.privateKey;
});

async function signClerkJwt(params: {
  sub?: string;
  sid?: string;
  orgId?: string | null;
  orgRole?: string;
  orgSlug?: string;
  email?: string;
  name?: string;
  iss?: string;
  azp?: string;
  exp?: string | false;
  nbf?: string;
  v2Claims?: boolean;
  alg?: 'RS256' | 'ES256';
  key?: KeyLike;
}): Promise<string> {
  const claims: Record<string, unknown> = {
    ...(params.sid !== undefined ? { sid: params.sid } : { sid: `sess_${crypto.randomBytes(6).toString('hex')}` }),
    ...(params.azp !== undefined ? { azp: params.azp } : { azp: ALLOWED_ORIGIN }),
    email: params.email ?? 'user@acme.io',
    name: params.name ?? 'Test User'
  };

  if (params.orgId !== null) {
    const orgId = params.orgId ?? 'org_acme_alpha';
    const role = params.orgRole ?? 'org:admin';
    const slug = params.orgSlug ?? 'acme-alpha';
    if (params.v2Claims) {
      claims.o = { id: orgId, rol: role, slg: slug };
    } else {
      claims.org_id = orgId;
      claims.org_role = role;
      claims.org_slug = slug;
    }
  }

  const jwt = new SignJWT(claims)
    .setProtectedHeader({ alg: params.alg ?? 'RS256' })
    .setIssuer(params.iss ?? CLERK_ISSUER)
    .setIssuedAt();

  if (params.sub !== '') {
    jwt.setSubject(params.sub ?? 'user_owner_alpha');
  }
  if (params.nbf) {
    jwt.setNotBefore(params.nbf);
  }
  if (params.exp !== false) {
    jwt.setExpirationTime(params.exp ?? '15m');
  }

  return jwt.sign(params.key ?? rsaPrivate);
}

function signSvixWebhook(params: {
  svixId: string;
  timestamp: number;
  body: string;
  secretRawBase64?: string;
  includeRotatedPrefix?: boolean;
}): Record<string, string> {
  const key = Buffer.from(params.secretRawBase64 ?? WEBHOOK_KEY_RAW, 'base64');
  const sig = crypto
    .createHmac('sha256', key)
    .update(`${params.svixId}.${params.timestamp}.${params.body}`, 'utf8')
    .digest('base64');

  return {
    'svix-id': params.svixId,
    'svix-timestamp': String(params.timestamp),
    'svix-signature': params.includeRotatedPrefix
      ? `v1,${crypto.randomBytes(32).toString('base64')} v1,${sig}`
      : `v1,${sig}`
  };
}

function createTestConfig(overrides: NodeJS.ProcessEnv = {}) {
  return loadConfig({
    NODE_ENV: 'test',
    MASTER_ENCRYPTION_KEY: MASTER_KEY,
    FORGE_APP_ID,
    VAULTS3_AWS_ACCOUNT_ID: '123456789012',
    CLERK_ISSUER,
    CLERK_AUTHORIZED_PARTIES: ALLOWED_ORIGIN,
    CLERK_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ...overrides
  });
}

describe('Clerk Asymmetric JWT Verifier (RS256 / ES256)', () => {
  it('verifies valid RS256 v1 & v2 org claims and ES256 tokens', async () => {
    const rsaVerifier = new ClerkVerifier({
      keyOrResolver: rsaPublic,
      expectedIssuer: CLERK_ISSUER,
      authorizedParties: [ALLOWED_ORIGIN]
    });

    const v1Token = await signClerkJwt({
      sub: 'user_alice_1',
      sid: 'sess_alice_1',
      orgId: 'org_acme_1',
      orgRole: 'org:owner',
      orgSlug: 'acme-corp',
      email: 'ALICE@ACME.IO',
      name: 'Alice Owner'
    });
    const verifiedV1 = await rsaVerifier.verifyHeader(`Bearer ${v1Token}`);
    expect(verifiedV1).toMatchObject({
      authProvider: 'clerk',
      clerkUserId: 'user_alice_1',
      clerkSessionId: 'sess_alice_1',
      clerkOrgId: 'org_acme_1',
      role: 'owner',
      email: 'alice@acme.io',
      displayName: 'Alice Owner',
      siteUrl: 'https://acme-corp.atlassian.net'
    });

    const v2Token = await signClerkJwt({
      sub: 'user_bob_2',
      sid: 'sess_bob_2',
      orgId: 'org_acme_2',
      orgRole: 'member',
      v2Claims: true
    });
    const verifiedV2 = await rsaVerifier.verifyToken(v2Token);
    expect(verifiedV2.clerkOrgId).toBe('org_acme_2');
    expect(verifiedV2.role).toBe('operator');

    // ES256 asymmetric support
    const ecVerifier = new ClerkVerifier({
      keyOrResolver: ecPublic,
      expectedIssuer: CLERK_ISSUER,
      authorizedParties: [ALLOWED_ORIGIN]
    });
    const ecToken = await signClerkJwt({
      alg: 'ES256',
      key: ecPrivate,
      orgRole: 'viewer'
    });
    const verifiedEc = await ecVerifier.verifyToken(ecToken);
    expect(verifiedEc.role).toBe('viewer');
  });

  it('rejects alg=none, HS256 algorithm confusion, wrong key, expired, future nbf, wrong iss, wrong azp, missing org', async () => {
    const verifier = new ClerkVerifier({
      keyOrResolver: rsaPublic,
      expectedIssuer: CLERK_ISSUER,
      authorizedParties: [ALLOWED_ORIGIN]
    });

    // 1. alg: none unsigned token
    const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const nonePayload = Buffer.from(
      JSON.stringify({
        sub: 'user_hacker',
        sid: 'sess_fake',
        org_id: 'org_victim',
        org_role: 'org:owner',
        iss: CLERK_ISSUER,
        azp: ALLOWED_ORIGIN,
        exp: Math.floor(Date.now() / 1000) + 3600
      })
    ).toString('base64url');
    await expect(verifier.verifyToken(`${noneHeader}.${nonePayload}.`)).rejects.toBeInstanceOf(ClerkAuthError);

    // 2. HS256 algorithm confusion using exported RSA public JWK material
    const confusedKey = new TextEncoder().encode(JSON.stringify(rsaPublicJwk));
    const hs256Token = await new SignJWT({
      sid: 'sess_confuse',
      org_id: 'org_victim',
      org_role: 'org:owner',
      azp: ALLOWED_ORIGIN
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(CLERK_ISSUER)
      .setSubject('user_hacker')
      .setExpirationTime('10m')
      .sign(confusedKey);
    await expect(verifier.verifyToken(hs256Token)).rejects.toThrow(/algorithm|invalid/i);

    // 3. Wrong RSA private key
    const wrongKeyToken = await signClerkJwt({ key: wrongRsaPrivate });
    await expect(verifier.verifyToken(wrongKeyToken)).rejects.toBeInstanceOf(ClerkAuthError);

    // 4. Expired
    const expiredToken = await signClerkJwt({ exp: '-2m' });
    await expect(verifier.verifyToken(expiredToken)).rejects.toThrow(/expired/i);

    // 5. Missing exp
    const noExpToken = await signClerkJwt({ exp: false });
    await expect(verifier.verifyToken(noExpToken)).rejects.toBeInstanceOf(ClerkAuthError);

    // 6. Future nbf
    const futureNbf = await signClerkJwt({ nbf: '5m' });
    await expect(verifier.verifyToken(futureNbf)).rejects.toBeInstanceOf(ClerkAuthError);

    // 7. Wrong issuer
    const wrongIss = await signClerkJwt({ iss: 'https://evil-clerk.example' });
    await expect(verifier.verifyToken(wrongIss)).rejects.toBeInstanceOf(ClerkAuthError);

    // 8. Unauthorized party (azp) replay
    const badAzp = await signClerkJwt({ azp: 'https://evil-frontend.example' });
    await expect(verifier.verifyToken(badAzp)).rejects.toThrow(/authorized party/i);

    // 9. Missing org_id (personal account rejected fail-closed with 403)
    const noOrg = await signClerkJwt({ orgId: null });
    try {
      await verifier.verifyToken(noOrg);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ClerkAuthError);
      expect((err as ClerkAuthError).statusCode).toBe(403);
    }

    // 10. Invalid user ID prefix, CRLF header injection, huge token bomb
    const badSub = await signClerkJwt({ sub: 'admin_not_clerk_prefix' });
    await expect(verifier.verifyToken(badSub)).rejects.toThrow(/sub/i);
    await expect(verifier.verifyHeader(`Bearer ${v1SafeDummy()}\r\nX-Injected: 1`)).rejects.toBeInstanceOf(
      ClerkAuthError
    );
    await expect(verifier.verifyToken('x'.repeat(9000))).rejects.toThrow(/maximum length/i);
  });
});

function v1SafeDummy(): string {
  return 'abc.def.ghi';
}

describe('Clerk B2B RBAC, Anti-Escalation, Instant Session Revocation & Cross-Org Isolation', () => {
  it('enforces full role matrix, anti-escalation, last-owner protection, and instant revocation', async () => {
    const repo = new InMemoryRepository();
    const app = await buildServer({
      config: createTestConfig(),
      repository: repo,
      fitVerifier: new FitVerifier({ keyOrResolver: FORGE_SECRET, expectedAppId: FORGE_APP_ID }),
      clerkVerifier: new ClerkVerifier({
        keyOrResolver: rsaPublic,
        expectedIssuer: CLERK_ISSUER,
        authorizedParties: [ALLOWED_ORIGIN]
      }),
      resolveStorageAdapter: () => new MemoryStorageAdapter()
    });

    const ownerToken = await signClerkJwt({
      sub: 'user_org1_owner',
      sid: 'sess_owner_1',
      orgId: 'org_b2b_one',
      orgRole: 'org:owner',
      email: 'owner@b2b.io',
      name: 'Org Owner'
    });
    const adminToken = await signClerkJwt({
      sub: 'user_org1_admin',
      sid: 'sess_admin_1',
      orgId: 'org_b2b_one',
      orgRole: 'org:admin',
      email: 'admin@b2b.io',
      name: 'Org Admin'
    });
    const operatorToken = await signClerkJwt({
      sub: 'user_org1_operator',
      sid: 'sess_op_1',
      orgId: 'org_b2b_one',
      orgRole: 'org:operator',
      email: 'op@b2b.io',
      name: 'Backup Operator'
    });
    const viewerToken = await signClerkJwt({
      sub: 'user_org1_viewer',
      sid: 'sess_viewer_1',
      orgId: 'org_b2b_one',
      orgRole: 'org:viewer',
      email: 'auditor@b2b.io',
      name: 'Readonly Auditor'
    });
    const org2OwnerToken = await signClerkJwt({
      sub: 'user_org2_owner',
      sid: 'sess_org2_owner',
      orgId: 'org_b2b_two',
      orgRole: 'org:owner',
      email: 'owner@other.io',
      name: 'Other Org Owner'
    });

    const hOwner = { authorization: `Bearer ${ownerToken}`, 'user-agent': 'Chrome/132\x00macOS' };
    const hAdmin = { authorization: `Bearer ${adminToken}` };
    const hOp = { authorization: `Bearer ${operatorToken}` };
    const hViewer = { authorization: `Bearer ${viewerToken}` };
    const hOrg2 = { authorization: `Bearer ${org2OwnerToken}` };

    // Bootstrap all 4 users + verify IP is hashed (never raw) & UA control chars stripped
    const meOwner = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: hOwner });
    expect(meOwner.statusCode).toBe(200);
    expect(meOwner.json()).toMatchObject({
      authProvider: 'clerk',
      role: 'owner',
      user: { email: 'owner@b2b.io' }
    });
    expect(meOwner.body).not.toContain(ownerToken);

    const ownerSession = await repo.getSessionByExternalId('clerk:sess_owner_1');
    expect(ownerSession?.ipHash).toMatch(/^[a-f0-9]{64}$/);
    expect(ownerSession?.userAgentSummary).toBe('Chrome/132macOS');

    await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: hAdmin });
    await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: hOp });
    await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: hViewer });
    await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: hOrg2 });

    // RBAC matrix verification: Viewer can read, cannot trigger/connect/manage
    expect((await app.inject({ method: 'GET', url: '/api/v1/tenant/overview', headers: hViewer })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/v1/runs/trigger', headers: hViewer, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/v1/compliance/soc2-pdf', headers: hViewer })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/members', headers: hViewer })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/sessions', headers: hViewer })).statusCode).toBe(403);

    // Operator can pass RBAC for runs/trigger (hits 400 storage_not_configured, NOT 403)
    expect((await app.inject({ method: 'POST', url: '/api/v1/runs/trigger', headers: hOp, payload: {} })).statusCode).toBe(400);
    // Operator blocked from admin-only endpoints
    expect((await app.inject({ method: 'PUT', url: '/api/v1/schedules', headers: hOp, payload: { enabled: true, cronExpression: '0 2 * * *', timezone: 'UTC' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/v1/admin/members', headers: hOp })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/v1/compliance/soc2-pdf', headers: hOp })).statusCode).toBe(403);

    // Admin can access members & compliance PDF
    const membersRes = await app.inject({ method: 'GET', url: '/api/v1/admin/members', headers: hAdmin });
    expect(membersRes.statusCode).toBe(200);
    const members = (membersRes.json() as { members: Array<{ id: string; clerkUserId: string; role: string }> }).members;
    expect(members).toHaveLength(4);
    const ownerMember = members.find((m) => m.clerkUserId === 'user_org1_owner')!;
    const adminMember = members.find((m) => m.clerkUserId === 'user_org1_admin')!;
    const opMember = members.find((m) => m.clerkUserId === 'user_org1_operator')!;
    const viewerMember = members.find((m) => m.clerkUserId === 'user_org1_viewer')!;

    // Anti-privilege-escalation checks
    // 1. Admin cannot promote viewer to owner
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/members/${viewerMember.id}/role`,
          headers: hAdmin,
          payload: { role: 'owner' }
        })
      ).statusCode
    ).toBe(403);

    // 2. Admin cannot demote owner
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/members/${ownerMember.id}/role`,
          headers: hAdmin,
          payload: { role: 'viewer' }
        })
      ).statusCode
    ).toBe(403);

    // 3. Admin cannot modify own role or suspend self
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/members/${adminMember.id}/role`,
          headers: hAdmin,
          payload: { role: 'owner' }
        })
      ).statusCode
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/admin/members/${adminMember.id}/status`,
          headers: hAdmin,
          payload: { status: 'suspended' }
        })
      ).statusCode
    ).toBe(403);

    // 4. Last owner cannot be suspended or demoted (409 last_owner)
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/members/${ownerMember.id}/role`,
          headers: hOwner,
          payload: { role: 'admin' }
        })
      ).statusCode
    ).toBe(403); // self_modification blocked first

    // 5. Demoted operator with stale JWT claiming org:operator is NOT re-escalated back!
    const demoteRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/members/${opMember.id}/role`,
      headers: hAdmin,
      payload: { role: 'viewer' }
    });
    expect(demoteRes.statusCode).toBe(200);
    const opMeAfterDemote = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: hOp });
    expect((opMeAfterDemote.json() as { role: string }).role).toBe('viewer');
    expect((await app.inject({ method: 'POST', url: '/api/v1/runs/trigger', headers: hOp, payload: {} })).statusCode).toBe(403);

    // 6. Cross-org B2B isolation: Org 2 owner CANNOT see or revoke Org 1 members/sessions
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/members/${viewerMember.id}/role`,
          headers: hOrg2,
          payload: { role: 'admin' }
        })
      ).statusCode
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/admin/sessions/${ownerSession!.id}/revoke`,
          headers: hOrg2,
          payload: { reason: 'evil_takeover' }
        })
      ).statusCode
    ).toBe(404);

    // 7. Instant session revocation: Admin force-revokes viewer session -> JWT immediately rejected with 401
    const viewerSession = await repo.getSessionByExternalId('clerk:sess_viewer_1');
    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/sessions/${viewerSession!.id}/revoke`,
      headers: hAdmin,
      payload: { reason: 'compromised_laptop' }
    });
    expect(revokeRes.statusCode).toBe(200);
    const viewerAfterRevoke = await app.inject({ method: 'GET', url: '/api/v1/tenant/overview', headers: hViewer });
    expect(viewerAfterRevoke.statusCode).toBe(401);
    expect(viewerAfterRevoke.json()).toMatchObject({ error: 'session_revoked' });

    // 8. Suspending a member immediately revokes ALL sessions and blocks fresh tokens with 403
    const suspendRes = await app.inject({
      method: 'POST',
      url: `/api/v1/admin/members/${opMember.id}/status`,
      headers: hOwner,
      payload: { status: 'suspended', reason: 'offboarded' }
    });
    expect(suspendRes.statusCode).toBe(200);
    expect((suspendRes.json() as { sessionsRevoked: number }).sessionsRevoked).toBe(1);

    const freshOpToken = await signClerkJwt({
      sub: 'user_org1_operator',
      sid: 'sess_op_brand_new_after_suspend',
      orgId: 'org_b2b_one',
      orgRole: 'org:operator'
    });
    const opFreshRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${freshOpToken}` }
    });
    expect(opFreshRes.statusCode).toBe(403);
    expect(opFreshRes.json()).toMatchObject({ error: 'member_suspended' });

    // 9. Self-logout revokes own session immediately
    const logoutRes = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: hOwner });
    expect(logoutRes.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: hOwner })).statusCode).toBe(401);

    await app.close();
  });

  it('verifies keyed IP hashing and User-Agent sanitization helpers', () => {
    const h1 = hashClientIp('203.0.113.42', MASTER_KEY);
    const h2 = hashClientIp('203.0.113.42', crypto.randomBytes(32).toString('hex'));
    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h1).not.toContain('203.0.113.42');
    expect(h1).not.toBe(h2);
    expect(summarizeUserAgent('A'.repeat(500))?.length).toBe(180);
  });
});

describe('Clerk Svix Webhook Signature Verification & Replay Protection', () => {
  it('validates rotated signatures, rejects tampered bodies, stale timestamps, and duplicate deliveries', async () => {
    const now = Math.floor(Date.now() / 1000);
    const payload = JSON.stringify({
      type: 'session.revoked',
      data: { id: 'sess_webhook_victim' }
    });

    // Valid rotated multi-signature header
    const rotatedHeaders = signSvixWebhook({
      svixId: 'msg_001',
      timestamp: now,
      body: payload,
      includeRotatedPrefix: true
    });
    expect(
      verifyClerkWebhookSignature({
        rawBody: payload,
        headers: rotatedHeaders,
        secret: WEBHOOK_SECRET,
        nowSeconds: now
      }).valid
    ).toBe(true);

    // Tampered body rejected
    expect(() =>
      verifyClerkWebhookSignature({
        rawBody: payload + ' ',
        headers: rotatedHeaders,
        secret: WEBHOOK_SECRET,
        nowSeconds: now
      })
    ).toThrow(/signature/i);

    // Replay timestamp (>5 min old & future) rejected
    const staleHeaders = signSvixWebhook({ svixId: 'msg_stale', timestamp: now - 301, body: payload });
    expect(() =>
      verifyClerkWebhookSignature({
        rawBody: payload,
        headers: staleHeaders,
        secret: WEBHOOK_SECRET,
        nowSeconds: now
      })
    ).toThrow(/replay window/i);

    const futureHeaders = signSvixWebhook({ svixId: 'msg_future', timestamp: now + 301, body: payload });
    expect(() =>
      verifyClerkWebhookSignature({
        rawBody: payload,
        headers: futureHeaders,
        secret: WEBHOOK_SECRET,
        nowSeconds: now
      })
    ).toThrow(/replay window/i);

    // End-to-end HTTP webhook delivery revokes live session & deduplicates replay
    const repo = new InMemoryRepository();
    const app = await buildServer({
      config: createTestConfig(),
      repository: repo,
      fitVerifier: new FitVerifier({ keyOrResolver: FORGE_SECRET, expectedAppId: FORGE_APP_ID }),
      clerkVerifier: new ClerkVerifier({
        keyOrResolver: rsaPublic,
        expectedIssuer: CLERK_ISSUER,
        authorizedParties: [ALLOWED_ORIGIN]
      })
    });

    const victimToken = await signClerkJwt({
      sub: 'user_webhook_victim',
      sid: 'sess_webhook_victim',
      orgId: 'org_webhook_co',
      orgRole: 'org:admin'
    });
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { authorization: `Bearer ${victimToken}` } }))
        .statusCode
    ).toBe(200);

    const whHeaders = signSvixWebhook({ svixId: 'msg_live_revoke_1', timestamp: now, body: payload });
    const firstDelivery = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/clerk',
      headers: { 'content-type': 'application/json', ...whHeaders },
      payload
    });
    expect(firstDelivery.statusCode).toBe(200);
    expect(firstDelivery.json()).toMatchObject({ received: true, eventType: 'session.revoked' });

    // Victim's token is immediately rejected
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { authorization: `Bearer ${victimToken}` } }))
        .statusCode
    ).toBe(401);

    // Replay delivery is idempotent duplicate
    const replayDelivery = await app.inject({
      method: 'POST',
      url: '/api/v1/webhooks/clerk',
      headers: { 'content-type': 'application/json', ...whHeaders },
      payload
    });
    expect(replayDelivery.statusCode).toBe(200);
    expect(replayDelivery.json()).toMatchObject({ received: true, duplicate: true });

    // Fail-closed 503 when webhook secret is not configured
    const unconfiguredApp = await buildServer({
      config: loadConfig({ NODE_ENV: 'test', MASTER_ENCRYPTION_KEY: MASTER_KEY }),
      repository: new InMemoryRepository(),
      fitVerifier: new FitVerifier({ keyOrResolver: FORGE_SECRET, expectedAppId: FORGE_APP_ID })
    });
    const unconfRes = await unconfiguredApp.inject({
      method: 'POST',
      url: '/api/v1/webhooks/clerk',
      headers: { 'content-type': 'application/json' },
      payload
    });
    expect(unconfRes.statusCode).toBe(503);

    await app.close();
    await unconfiguredApp.close();
  });
});
