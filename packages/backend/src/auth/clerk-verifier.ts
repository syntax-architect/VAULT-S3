import crypto from 'node:crypto';
import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
  type KeyLike
} from 'jose';
import {
  clerkOrgIdSchema,
  clerkUserIdSchema,
  normalizeClerkOrgRole,
  safeIdSchema,
  type OrgRole
} from '@vaults3/shared';

export interface VerifiedClerkAuth {
  authProvider: 'clerk';
  clerkUserId: string;
  clerkSessionId: string;
  clerkOrgId: string;
  orgSlug?: string;
  role: OrgRole;
  email: string;
  displayName: string;
  siteUrl: string;
  tokenIssuedAt?: number;
  tokenExpiresAt?: number;
}

export class ClerkAuthError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 401) {
    super(message);
    this.name = 'ClerkAuthError';
    this.statusCode = statusCode;
  }
}

export interface ClerkVerifierOptions {
  jwksUrl?: string;
  expectedIssuer?: string;
  authorizedParties?: string[];
  /** Injectable key/JWKS resolver for deterministic unit and integration tests. */
  keyOrResolver?: JWTVerifyGetKey | KeyLike | Uint8Array;
  clockToleranceSeconds?: number;
  allowedAlgorithms?: string[];
}

const MAX_JWT_LENGTH = 8192;
const ASYMMETRIC_JWKS_ALGORITHMS = ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'ES512'];
const SAFE_HEADER_CONTROL_RE = /[\r\n\x00]/;

interface ClerkJwtPayload extends JWTPayload {
  sid?: string;
  azp?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  first_name?: string;
  last_name?: string;
  org_id?: string;
  org_slug?: string;
  org_role?: string;
  o?: {
    id?: string;
    slg?: string;
    rol?: string;
  };
}

function assertHttpsIssuer(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Clerk expectedIssuer must be a valid HTTPS URL');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Clerk expectedIssuer must use HTTPS without embedded credentials');
  }
  return raw.replace(/\/+$/, '');
}

function resolveDisplayName(payload: ClerkJwtPayload, email: string, userId: string): string {
  if (typeof payload.name === 'string' && payload.name.trim().length > 0) {
    return payload.name.trim().slice(0, 128);
  }
  const combined = [payload.first_name, payload.last_name]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ')
    .trim();
  if (combined.length > 0) {
    return combined.slice(0, 128);
  }
  const localPart = email.split('@')[0]?.trim();
  if (localPart && localPart.length > 0) {
    return localPart.slice(0, 128);
  }
  return userId.slice(0, 128);
}

function sanitizeEmail(raw: unknown, userId: string): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed.length >= 3 && trimmed.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      return trimmed;
    }
  }
  return `${userId}@clerk.local`;
}

export class ClerkVerifier {
  public readonly expectedIssuer?: string;
  private readonly keyOrResolver: JWTVerifyGetKey | KeyLike | Uint8Array;
  private readonly authorizedParties: ReadonlySet<string> | null;
  private readonly clockToleranceSeconds: number;
  private readonly allowedAlgorithms: string[];

  constructor(options: ClerkVerifierOptions) {
    this.expectedIssuer = options.expectedIssuer ? assertHttpsIssuer(options.expectedIssuer) : undefined;
    this.clockToleranceSeconds = options.clockToleranceSeconds ?? 5;

    if (options.authorizedParties && options.authorizedParties.length > 0) {
      this.authorizedParties = new Set(options.authorizedParties.map((p) => p.trim()).filter(Boolean));
    } else {
      this.authorizedParties = null;
    }

    if (options.keyOrResolver) {
      this.keyOrResolver = options.keyOrResolver;
      this.allowedAlgorithms =
        options.allowedAlgorithms ??
        (options.keyOrResolver instanceof Uint8Array
          ? ['HS256', 'HS384', 'HS512']
          : ASYMMETRIC_JWKS_ALGORITHMS);
    } else if (options.jwksUrl) {
      const parsedJwks = new URL(options.jwksUrl);
      if (parsedJwks.protocol !== 'https:' || parsedJwks.username || parsedJwks.password) {
        throw new Error('ClerkVerifier jwksUrl must use HTTPS without embedded credentials');
      }
      this.keyOrResolver = createRemoteJWKSet(parsedJwks);
      this.allowedAlgorithms = options.allowedAlgorithms ?? ASYMMETRIC_JWKS_ALGORITHMS;
    } else {
      throw new Error('ClerkVerifier requires either jwksUrl or keyOrResolver');
    }
  }

  public extractBearerToken(authHeader: string | undefined): string {
    if (!authHeader || typeof authHeader !== 'string' || SAFE_HEADER_CONTROL_RE.test(authHeader)) {
      throw new ClerkAuthError('Missing or malformed Authorization header');
    }
    const parts = authHeader.trim().split(/\s+/);
    if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
      throw new ClerkAuthError('Invalid Authorization header format');
    }
    return parts[1];
  }

  public async verifyHeader(authHeader: string | undefined): Promise<VerifiedClerkAuth> {
    const token = this.extractBearerToken(authHeader);
    return this.verifyToken(token);
  }

  public async verifyToken(token: string): Promise<VerifiedClerkAuth> {
    if (!token || token.trim().length === 0) {
      throw new ClerkAuthError('Missing Clerk session token');
    }
    if (token.length > MAX_JWT_LENGTH) {
      throw new ClerkAuthError('Clerk session token exceeds maximum length');
    }

    let payload: ClerkJwtPayload;
    try {
      const verifyOptions = {
        algorithms: this.allowedAlgorithms,
        requiredClaims: ['exp', 'sub'],
        clockTolerance: this.clockToleranceSeconds,
        ...(this.expectedIssuer ? { issuer: this.expectedIssuer } : {})
      };

      const result =
        typeof this.keyOrResolver === 'function'
          ? await jwtVerify(token, this.keyOrResolver, verifyOptions)
          : await jwtVerify(token, this.keyOrResolver, verifyOptions);

      payload = result.payload as ClerkJwtPayload;
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'ERR_JWT_EXPIRED') {
        throw new ClerkAuthError('Clerk session token has expired');
      }
      if (code === 'ERR_JWT_CLAIM_VALIDATION_FAILED') {
        throw new ClerkAuthError('Clerk session token claim validation failed');
      }
      if (code === 'ERR_JOSE_ALG_NOT_ALLOWED') {
        throw new ClerkAuthError('Clerk session token algorithm is not allowed');
      }
      throw new ClerkAuthError('Invalid Clerk session token signature');
    }

    // Strict authorized party (azp) verification when allowlist is configured (prevents CSRF / cross-origin replay)
    if (this.authorizedParties) {
      if (typeof payload.azp !== 'string' || !this.authorizedParties.has(payload.azp.trim())) {
        throw new ClerkAuthError('Clerk token authorized party (azp) is not allowed');
      }
    }

    const userIdCheck = clerkUserIdSchema.safeParse(payload.sub);
    if (!userIdCheck.success) {
      throw new ClerkAuthError('Clerk token missing or invalid sub claim');
    }

    const sessionIdCheck = safeIdSchema.safeParse(payload.sid);
    if (!sessionIdCheck.success) {
      throw new ClerkAuthError('Clerk token missing or invalid session ID (sid) claim');
    }

    // Support both Clerk JWT v1 (org_id / org_role / org_slug) and v2 (o.id / o.rol / o.slg)
    const rawOrgId = payload.org_id ?? payload.o?.id;
    const orgIdCheck = clerkOrgIdSchema.safeParse(rawOrgId);
    if (!orgIdCheck.success) {
      throw new ClerkAuthError('Clerk B2B organization context (org_id) is required', 403);
    }

    const rawRole = payload.org_role ?? payload.o?.rol;
    const role = normalizeClerkOrgRole(rawRole);
    const orgSlug = typeof (payload.org_slug ?? payload.o?.slg) === 'string'
      ? (payload.org_slug ?? payload.o?.slg)?.trim().slice(0, 80)
      : undefined;

    const email = sanitizeEmail(payload.email, userIdCheck.data);
    const displayName = resolveDisplayName(payload, email, userIdCheck.data);
    const siteUrl = orgSlug && /^[a-z0-9-]+$/i.test(orgSlug)
      ? `https://${orgSlug.toLowerCase()}.atlassian.net`
      : `https://${encodeURIComponent(orgIdCheck.data)}.vaults3.local`;

    return {
      authProvider: 'clerk',
      clerkUserId: userIdCheck.data,
      clerkSessionId: sessionIdCheck.data,
      clerkOrgId: orgIdCheck.data,
      orgSlug,
      role,
      email,
      displayName,
      siteUrl,
      tokenIssuedAt: payload.iat,
      tokenExpiresAt: payload.exp
    };
  }
}

export interface SvixVerificationResult {
  valid: boolean;
  svixId: string;
  timestampSeconds: number;
}

export class WebhookSignatureError extends Error {
  public readonly statusCode = 401;

  constructor(message: string) {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}

/**
 * Verifies a Clerk/Svix webhook request using exact raw bytes, constant-time HMAC-SHA256
 * comparison, rotated signature list support, and a strict 5-minute replay window.
 */
export function verifyClerkWebhookSignature(params: {
  rawBody: string | Buffer;
  headers: Record<string, string | string[] | undefined>;
  secret: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}): SvixVerificationResult {
  const { rawBody, headers, secret } = params;
  const toleranceSeconds = params.toleranceSeconds ?? 300;
  const nowSeconds = params.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (!secret || secret.trim().length === 0) {
    throw new WebhookSignatureError('Clerk webhook signing secret is not configured');
  }

  const pickHeader = (name: string): string | undefined => {
    const val = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(val) ? val[0] : val;
  };

  const svixId = pickHeader('svix-id')?.trim();
  const svixTimestamp = pickHeader('svix-timestamp')?.trim();
  const svixSignature = pickHeader('svix-signature')?.trim();

  if (!svixId || !svixTimestamp || !svixSignature) {
    throw new WebhookSignatureError('Missing required Svix webhook signature headers');
  }
  if (!safeIdSchema.safeParse(svixId).success) {
    throw new WebhookSignatureError('Invalid svix-id header');
  }
  if (!/^\d{9,12}$/.test(svixTimestamp)) {
    throw new WebhookSignatureError('Invalid svix-timestamp header');
  }

  const timestampSeconds = Number.parseInt(svixTimestamp, 10);
  if (Math.abs(nowSeconds - timestampSeconds) > toleranceSeconds) {
    throw new WebhookSignatureError('Webhook timestamp is outside the allowed replay window');
  }

  const keyRaw = secret.trim().startsWith('whsec_') ? secret.trim().slice(6) : secret.trim();
  const keyBytes = Buffer.from(keyRaw, 'base64');
  if (keyBytes.byteLength < 16) {
    throw new WebhookSignatureError('Invalid Clerk webhook signing key format');
  }

  const bodyText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  const signedContent = `${svixId}.${svixTimestamp}.${bodyText}`;
  const expectedBase64 = crypto
    .createHmac('sha256', keyBytes)
    .update(signedContent, 'utf8')
    .digest('base64');
  const expectedBuf = Buffer.from(expectedBase64, 'utf8');

  const candidates = svixSignature
    .split(/\s+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  let matched = false;
  for (const entry of candidates) {
    const commaIdx = entry.indexOf(',');
    if (commaIdx <= 0) continue;
    const version = entry.slice(0, commaIdx);
    const sig = entry.slice(commaIdx + 1);
    if (version !== 'v1' || !sig) continue;
    const sigBuf = Buffer.from(sig, 'utf8');
    if (sigBuf.byteLength === expectedBuf.byteLength && crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      matched = true;
    }
  }

  if (!matched) {
    throw new WebhookSignatureError('Invalid Clerk webhook signature');
  }

  return { valid: true, svixId, timestampSeconds };
}
