import crypto from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import type { StorageConnection } from '@vaults3/shared';
import { loadConfig, type AppConfig } from './config.js';
import {
  InMemoryRepository,
  PostgresRepository,
  type TenantRepository
} from './db/repository.js';
import { FitVerifier } from './auth/fit-verifier.js';
import { ClerkVerifier } from './auth/clerk-verifier.js';
import { AlertDispatcher, type EmailSender } from './services/alerts.js';
import { SnapshotBrowserService } from './services/snapshot-browser.js';
import { SnapshotIntegrityVerifier } from './services/snapshot-integrity.js';
import {
  TenantRateLimitGuard,
  type RateLimitPolicyOptions
} from './middleware/rate-limit.js';
import { createJobQueue, type VaultS3JobQueue } from './queue/worker.js';
import { registerApiRoutes } from './routes/api.js';
import type { StorageAdapter } from './storage/index.js';
import type { JiraV3Client } from './jira/index.js';

export const DEFAULT_BODY_LIMIT_BYTES = 1_048_576; // 1 MB

export interface BuildServerDeps {
  config?: AppConfig;
  repository?: TenantRepository;
  fitVerifier?: FitVerifier;
  clerkVerifier?: ClerkVerifier | null;
  jobQueue?: VaultS3JobQueue;
  alertDispatcher?: AlertDispatcher;
  snapshotBrowser?: SnapshotBrowserService;
  snapshotIntegrityVerifier?: SnapshotIntegrityVerifier;
  rateLimit?: RateLimitPolicyOptions;
  resolveStorageAdapter?: (connection: StorageConnection) => StorageAdapter;
  resolveJiraClient?: (tenant: { tenantId: string; cloudId: string; siteUrl: string }) => JiraV3Client;
  fetchImpl?: typeof fetch;
  emailSender?: EmailSender;
}

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

function resolveRequestId(rawHeader: string | string[] | undefined): string {
  const candidate = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (candidate && REQUEST_ID_RE.test(candidate.trim())) {
    return candidate.trim();
  }
  return crypto.randomUUID();
}

export async function buildServer(deps: BuildServerDeps = {}): Promise<FastifyInstance> {
  const config = deps.config ?? loadConfig();

  const repository: TenantRepository =
    deps.repository ??
    (config.databaseUrl ? new PostgresRepository(config.databaseUrl) : new InMemoryRepository());

  const storageMode = config.databaseUrl ? 'postgres' : 'memory';

  const fitVerifier =
    deps.fitVerifier ??
    new FitVerifier({
      jwksUrl: config.forgeJwksUrl,
      expectedAppId: config.forgeAppId,
      ...(config.forgeIssuer ? { expectedIssuer: config.forgeIssuer } : {})
    });

  const clerkVerifier: ClerkVerifier | null =
    deps.clerkVerifier !== undefined
      ? deps.clerkVerifier
      : config.clerkJwksUrl
        ? new ClerkVerifier({
            jwksUrl: config.clerkJwksUrl,
            ...(config.clerkIssuer ? { expectedIssuer: config.clerkIssuer } : {}),
            ...(config.clerkAuthorizedParties.length > 0
              ? { authorizedParties: config.clerkAuthorizedParties }
              : {})
          })
        : null;

  const alertDispatcher =
    deps.alertDispatcher ??
    new AlertDispatcher({
      masterEncryptionKey: config.masterEncryptionKey,
      fetchImpl: deps.fetchImpl,
      emailSender: deps.emailSender,
      allowPrivateUrls: config.allowPrivateWebhookUrls
    });

  const jobQueue =
    deps.jobQueue ??
    createJobQueue({
      repository,
      masterEncryptionKey: config.masterEncryptionKey,
      alertDispatcher,
      resolveStorageAdapter: deps.resolveStorageAdapter,
      resolveJiraClient: deps.resolveJiraClient,
      redisUrl: config.redisUrl
    });

  const snapshotBrowser = deps.snapshotBrowser ?? new SnapshotBrowserService();
  const snapshotIntegrityVerifier = deps.snapshotIntegrityVerifier ?? new SnapshotIntegrityVerifier();
  const rateLimiter = new TenantRateLimitGuard(
    deps.rateLimit ?? { enabled: config.nodeEnv !== 'test' }
  );

  const app = Fastify({
    bodyLimit: DEFAULT_BODY_LIMIT_BYTES,
    trustProxy: config.trustProxy,
    connectionTimeout: 15_000,
    requestTimeout: 30_000,
    keepAliveTimeout: 5_000,
    genReqId: (req) => resolveRequestId(req.headers['x-request-id']),
    logger:
      config.logLevel === 'silent'
        ? false
        : {
            level: config.logLevel,
            // Strict PII & secret redaction rule: never log Authorization headers or tokens
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.headers["x-api-key"]',
              '*.target',
              '*.secretAccessKey',
              '*.accessKeyId',
              '*.sasToken',
              '*.connectionString',
              '*.accountKey',
              '*.awsExternalId',
              '*.password',
              '*.token'
            ]
          }
  });

  // Security headers + X-Request-Id propagation on every response
  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('x-request-id', req.id);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('cross-origin-resource-policy', 'same-origin');
    reply.header('cross-origin-opener-policy', 'same-origin');
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    reply.header('x-dns-prefetch-control', 'off');
    reply.header('x-download-options', 'noopen');
    reply.header('x-permitted-cross-domain-policies', 'none');
    if (req.url.startsWith('/api/')) {
      reply.header('cache-control', 'no-store');
    }
    if (config.nodeEnv === 'production') {
      reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains; preload');
    }
    return payload;
  });

  // Global error handler — never leak stack traces, SQL, or credentials to callers
  app.setErrorHandler((err, req, reply) => {
    const fastifyErr = err as { statusCode?: number; code?: string; validation?: unknown; message?: string };
    const statusCode =
      typeof fastifyErr.statusCode === 'number' && fastifyErr.statusCode >= 400 && fastifyErr.statusCode < 600
        ? fastifyErr.statusCode
        : 500;

    req.log.error(
      {
        errCode: fastifyErr.code ?? 'INTERNAL_ERROR',
        statusCode,
        method: req.method,
        url: req.url.split('?')[0]
      },
      'Request failed'
    );

    if (statusCode === 413) {
      return reply.code(413).send({
        error: 'payload_too_large',
        message: 'Request payload exceeds the 1 MB limit',
        requestId: req.id
      });
    }

    if (statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({
        error: fastifyErr.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE' ? 'unsupported_media_type' : 'bad_request',
        message: statusCode === 400 && fastifyErr.validation ? 'Invalid request format' : 'Request could not be processed',
        requestId: req.id
      });
    }

    return reply.code(500).send({
      error: 'internal_error',
      message: 'An unexpected internal error occurred',
      requestId: req.id
    });
  });

  // Clean JSON 404 handler (never reflects raw request paths/HTML)
  app.setNotFoundHandler((req, reply) => {
    return reply.code(404).send({
      error: 'not_found',
      message: 'Resource not found',
      requestId: req.id
    });
  });

  // Fail-closed CORS in production: only explicitly allowlisted origins may use credentials
  const corsOrigin =
    config.corsOrigins.length > 0
      ? config.corsOrigins
      : config.nodeEnv === 'production'
        ? false
        : true;

  await app.register(cors, {
    origin: corsOrigin,
    credentials: corsOrigin !== false,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'authorization',
      'content-type',
      'x-request-id',
      'x-auth-provider',
      'x-forge-cloud-id',
      'x-forge-account-id',
      'x-forge-site-url',
      'x-vaults3-trigger',
      'svix-id',
      'svix-timestamp',
      'svix-signature'
    ],
    exposedHeaders: ['x-request-id', 'retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining']
  });

  registerApiRoutes(app, {
    config,
    repository,
    fitVerifier,
    clerkVerifier,
    jobQueue,
    alertDispatcher,
    snapshotBrowser,
    snapshotIntegrityVerifier,
    rateLimiter,
    storageMode,
    resolveStorageAdapter: deps.resolveStorageAdapter,
    resolveJiraClient: deps.resolveJiraClient
  });

  app.addHook('onClose', async () => {
    await jobQueue.close();
    if (repository.close) {
      await repository.close();
    }
  });

  return app;
}
