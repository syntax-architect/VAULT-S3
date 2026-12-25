import crypto from 'node:crypto';
import { isWeakMasterKey } from '@vaults3/shared';

export interface AppConfig {
  nodeEnv: string;
  port: number;
  host: string;
  logLevel: string;
  databaseUrl: string | null;
  redisUrl: string | null;
  masterEncryptionKey: string;
  forgeAppId: string;
  forgeJwksUrl: string;
  forgeIssuer: string | null;
  clerkIssuer: string | null;
  clerkJwksUrl: string | null;
  clerkAuthorizedParties: string[];
  clerkWebhookSecret: string | null;
  vaultS3AwsAccountId: string;
  cfTemplateUrl: string;
  corsOrigins: string[];
  trustProxy: boolean;
  allowPrivateWebhookUrls: boolean;
  jiraApiBaseUrlOverride: string | null;
}

const DEFAULT_FORGE_JWKS_URL = 'https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json';
const DEFAULT_CF_TEMPLATE_URL =
  'https://vaults3-public-templates.s3.amazonaws.com/vaults3-byos-s3.yaml';

let ephemeralDevKey: string | null = null;

function assertHttpsUrl(raw: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${label} must be a valid HTTPS URL`);
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error(`${label} must use HTTPS without embedded credentials`);
  }
  return parsed.toString();
}

function resolveMasterKey(envKey: string | undefined, nodeEnv: string): string {
  if (envKey && envKey.trim().length > 0) {
    const trimmed = envKey.trim();
    if (nodeEnv === 'production' && isWeakMasterKey(trimmed)) {
      throw new Error('MASTER_ENCRYPTION_KEY must not be a weak/all-zero placeholder in production');
    }
    return trimmed;
  }
  if (nodeEnv === 'production') {
    throw new Error('MASTER_ENCRYPTION_KEY is required in production');
  }
  if (!ephemeralDevKey) {
    ephemeralDevKey = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralDevKey;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';
  const parsedPort = Number.parseInt(env.PORT ?? '3001', 10);
  const port = Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 3001;
  const host = env.HOST ?? '0.0.0.0';
  const corsRaw = env.CORS_ORIGINS ?? '';
  const corsOrigins = corsRaw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (isProd && corsOrigins.includes('*')) {
    throw new Error('CORS_ORIGINS must not contain wildcard "*" in production');
  }

  const allowPrivateWebhookUrls = env.ALLOW_PRIVATE_WEBHOOK_URLS === 'true';
  if (isProd && allowPrivateWebhookUrls) {
    throw new Error('ALLOW_PRIVATE_WEBHOOK_URLS=true is forbidden in production');
  }

  const jiraApiBaseUrlOverride = env.JIRA_API_BASE_URL_OVERRIDE?.trim() || null;
  if (isProd && jiraApiBaseUrlOverride) {
    throw new Error('JIRA_API_BASE_URL_OVERRIDE is forbidden in production');
  }

  const forgeJwksUrl = assertHttpsUrl(
    env.FORGE_JWKS_URL?.trim() || DEFAULT_FORGE_JWKS_URL,
    'FORGE_JWKS_URL'
  );
  const cfTemplateUrl = assertHttpsUrl(
    env.CF_TEMPLATE_URL?.trim() || DEFAULT_CF_TEMPLATE_URL,
    'CF_TEMPLATE_URL'
  );

  const clerkIssuerRaw = env.CLERK_ISSUER?.trim() || null;
  const clerkIssuer = clerkIssuerRaw
    ? assertHttpsUrl(clerkIssuerRaw, 'CLERK_ISSUER').replace(/\/+$/, '')
    : null;
  const clerkJwksRaw = env.CLERK_JWKS_URL?.trim() || null;
  const clerkJwksUrl = clerkJwksRaw
    ? assertHttpsUrl(clerkJwksRaw, 'CLERK_JWKS_URL')
    : clerkIssuer
      ? `${clerkIssuer}/.well-known/jwks.json`
      : null;

  const clerkAuthorizedParties = (env.CLERK_AUTHORIZED_PARTIES ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (isProd && clerkAuthorizedParties.includes('*')) {
    throw new Error('CLERK_AUTHORIZED_PARTIES must not contain wildcard "*" in production');
  }

  const clerkWebhookSecret = env.CLERK_WEBHOOK_SECRET?.trim() || null;
  if (clerkWebhookSecret && !clerkWebhookSecret.startsWith('whsec_')) {
    throw new Error('CLERK_WEBHOOK_SECRET must start with "whsec_"');
  }

  const trustProxyRaw = env.TRUST_PROXY?.trim().toLowerCase();
  const trustProxy = trustProxyRaw === 'true' ? true : trustProxyRaw === 'false' ? false : isProd;

  return {
    nodeEnv,
    port,
    host,
    logLevel: env.LOG_LEVEL ?? (nodeEnv === 'test' ? 'silent' : 'info'),
    databaseUrl: env.DATABASE_URL?.trim() || null,
    redisUrl: env.REDIS_URL?.trim() || null,
    masterEncryptionKey: resolveMasterKey(env.MASTER_ENCRYPTION_KEY, nodeEnv),
    forgeAppId: env.FORGE_APP_ID?.trim() || 'ari:cloud:ecosystem::app/local-dev-vaults3',
    forgeJwksUrl,
    forgeIssuer: env.FORGE_ISSUER?.trim() || null,
    clerkIssuer,
    clerkJwksUrl,
    clerkAuthorizedParties,
    clerkWebhookSecret,
    vaultS3AwsAccountId: env.VAULTS3_AWS_ACCOUNT_ID?.trim() || '000000000000',
    cfTemplateUrl,
    corsOrigins,
    trustProxy,
    allowPrivateWebhookUrls,
    jiraApiBaseUrlOverride
  };
}
