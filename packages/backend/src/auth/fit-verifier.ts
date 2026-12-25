import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
  type KeyLike
} from 'jose';

export interface VerifiedTenantAuth {
  cloudId: string;
  siteUrl: string;
  accountId: string;
  appId: string;
  tokenIssuedAt?: number;
  tokenExpiresAt?: number;
}

export class FitAuthError extends Error {
  public readonly statusCode = 401;

  constructor(message: string) {
    super(message);
    this.name = 'FitAuthError';
  }
}

export interface FitVerifierOptions {
  jwksUrl?: string;
  expectedAppId?: string;
  expectedIssuer?: string;
  /** Injectable key/JWKS resolver for deterministic unit and integration tests. */
  keyOrResolver?: JWTVerifyGetKey | KeyLike | Uint8Array;
  /** Injectable clock tolerance in seconds (default 5s). */
  clockToleranceSeconds?: number;
  /** Optional override for allowed JWT algorithms (defaults to asymmetric-only for JWKS). */
  allowedAlgorithms?: string[];
}

const MAX_JWT_LENGTH = 8192;
const ASYMMETRIC_JWKS_ALGORITHMS = ['RS256', 'RS384', 'RS512', 'ES256', 'ES384', 'ES512'];
const SAFE_CLOUD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

interface ForgeFitPayload extends JWTPayload {
  app?: {
    id?: string;
    apiBaseUrl?: string;
    installationId?: string;
    ownerAccountId?: string;
  };
  context?: {
    cloudId?: string;
    siteUrl?: string;
    accountId?: string;
    moduleKey?: string;
    localId?: string;
  };
  principal?: string;
  cloudId?: string;
  siteUrl?: string;
  accountId?: string;
}

function normalizeSiteUrl(rawUrl: string | undefined, cloudId: string): string {
  if (rawUrl && rawUrl.trim().length > 0) {
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && parsed.host) {
        return `https://${parsed.host}`;
      }
    } catch {
      // Fallback below
    }
  }
  return `https://${encodeURIComponent(cloudId)}.atlassian.net`;
}

function extractCloudId(payload: ForgeFitPayload): string | null {
  if (typeof payload.context?.cloudId === 'string' && payload.context.cloudId.trim().length > 0) {
    return payload.context.cloudId.trim();
  }
  if (typeof payload.cloudId === 'string' && payload.cloudId.trim().length > 0) {
    return payload.cloudId.trim();
  }
  const installId = payload.app?.installationId;
  if (typeof installId === 'string' && installId.trim().length > 0) {
    const match = installId.match(/cloudId:([^/:]+)/i);
    if (match?.[1]) {
      return match[1];
    }
  }
  if (typeof payload.iss === 'string' && payload.iss.includes('atlassian')) {
    if (typeof payload.sub === 'string' && payload.sub.trim().length > 0) {
      const subParts = payload.sub.trim().split(':');
      if (subParts.length > 0 && payload.app?.id) {
        return payload.sub.trim();
      }
    }
  }
  return null;
}

function extractAccountId(payload: ForgeFitPayload): string {
  if (typeof payload.context?.accountId === 'string' && payload.context.accountId.trim().length > 0) {
    return payload.context.accountId.trim();
  }
  if (typeof payload.accountId === 'string' && payload.accountId.trim().length > 0) {
    return payload.accountId.trim();
  }
  if (typeof payload.principal === 'string' && payload.principal.trim().length > 0) {
    return payload.principal.trim();
  }
  if (typeof payload.app?.ownerAccountId === 'string' && payload.app.ownerAccountId.trim().length > 0) {
    return payload.app.ownerAccountId.trim();
  }
  if (typeof payload.sub === 'string' && payload.sub.trim().length > 0) {
    return payload.sub.trim();
  }
  return 'system';
}

export class FitVerifier {
  private readonly keyOrResolver: JWTVerifyGetKey | KeyLike | Uint8Array;
  private readonly expectedAppId?: string;
  private readonly expectedIssuer?: string;
  private readonly clockToleranceSeconds: number;
  private readonly allowedAlgorithms: string[];

  constructor(options: FitVerifierOptions) {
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
        throw new Error('FitVerifier jwksUrl must use HTTPS without embedded credentials');
      }
      this.keyOrResolver = createRemoteJWKSet(parsedJwks);
      this.allowedAlgorithms = options.allowedAlgorithms ?? ASYMMETRIC_JWKS_ALGORITHMS;
    } else {
      throw new Error('FitVerifier requires either jwksUrl or keyOrResolver');
    }
    this.expectedAppId = options.expectedAppId;
    this.expectedIssuer = options.expectedIssuer;
    this.clockToleranceSeconds = options.clockToleranceSeconds ?? 5;
  }

  public extractBearerToken(authHeader: string | undefined): string {
    if (!authHeader || typeof authHeader !== 'string') {
      throw new FitAuthError('Missing Authorization header');
    }
    const parts = authHeader.trim().split(/\s+/);
    if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
      throw new FitAuthError('Invalid Authorization header format');
    }
    return parts[1];
  }

  public async verifyHeader(authHeader: string | undefined): Promise<VerifiedTenantAuth> {
    const token = this.extractBearerToken(authHeader);
    return this.verifyToken(token);
  }

  public async verifyToken(token: string): Promise<VerifiedTenantAuth> {
    if (!token || token.trim().length === 0) {
      throw new FitAuthError('Missing Forge Invocation Token');
    }
    if (token.length > MAX_JWT_LENGTH) {
      throw new FitAuthError('Forge Invocation Token exceeds maximum length');
    }

    let payload: ForgeFitPayload;
    try {
      const verifyOptions = {
        algorithms: this.allowedAlgorithms,
        requiredClaims: ['exp'],
        clockTolerance: this.clockToleranceSeconds,
        ...(this.expectedAppId ? { audience: this.expectedAppId } : {}),
        ...(this.expectedIssuer ? { issuer: this.expectedIssuer } : {})
      };

      const result =
        typeof this.keyOrResolver === 'function'
          ? await jwtVerify(token, this.keyOrResolver, verifyOptions)
          : await jwtVerify(token, this.keyOrResolver, verifyOptions);

      payload = result.payload as ForgeFitPayload;
    } catch (err) {
      // Never log raw token or detailed cryptographic material
      const code = (err as { code?: string })?.code;
      if (code === 'ERR_JWT_EXPIRED') {
        throw new FitAuthError('Forge Invocation Token has expired');
      }
      if (code === 'ERR_JWT_CLAIM_VALIDATION_FAILED') {
        throw new FitAuthError('Forge Invocation Token claim validation failed');
      }
      if (code === 'ERR_JOSE_ALG_NOT_ALLOWED') {
        throw new FitAuthError('Forge Invocation Token algorithm is not allowed');
      }
      throw new FitAuthError('Invalid Forge Invocation Token signature');
    }

    const appId = payload.app?.id ?? (typeof payload.aud === 'string' ? payload.aud : '');
    if (this.expectedAppId && appId && appId !== this.expectedAppId) {
      throw new FitAuthError('Forge Invocation Token app ID mismatch');
    }

    const cloudId = extractCloudId(payload);
    if (!cloudId || !SAFE_CLOUD_ID_RE.test(cloudId)) {
      throw new FitAuthError('Forge Invocation Token missing or invalid cloudId claim');
    }

    const siteUrl = normalizeSiteUrl(
      payload.context?.siteUrl ?? payload.siteUrl ?? payload.app?.apiBaseUrl,
      cloudId
    );
    const accountId = extractAccountId(payload);

    return {
      cloudId,
      siteUrl,
      accountId,
      appId: appId || this.expectedAppId || '',
      tokenIssuedAt: payload.iat,
      tokenExpiresAt: payload.exp
    };
  }
}
