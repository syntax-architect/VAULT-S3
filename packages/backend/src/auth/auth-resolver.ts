import crypto from 'node:crypto';
import type { AuthProvider, OrgRole } from '@vaults3/shared';
import { FitAuthError, type FitVerifier } from './fit-verifier.js';
import { ClerkAuthError, type ClerkVerifier } from './clerk-verifier.js';

export interface UnifiedVerifiedAuth {
  authProvider: AuthProvider;
  cloudId: string;
  siteUrl: string;
  accountId: string;
  role: OrgRole;
  externalSessionId: string;
  clerkOrgId?: string;
  clerkUserId?: string;
  email?: string;
  displayName?: string;
  appId?: string;
  tokenIssuedAt?: number;
  tokenExpiresAt?: number;
}

export class AuthResolutionError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 401) {
    super(message);
    this.name = 'AuthResolutionError';
    this.statusCode = statusCode;
  }
}

/**
 * Keyed HMAC-SHA256 hash of a client IP so raw IP addresses are never stored in Supabase
 * and IPv4 space cannot be rainbow-table reversed without the master key.
 */
export function hashClientIp(rawIp: string | undefined, masterKey: string): string | null {
  if (!rawIp || typeof rawIp !== 'string') return null;
  const trimmed = rawIp.trim();
  if (!trimmed) return null;
  return crypto
    .createHmac('sha256', masterKey)
    .update(`vaults3:ip:${trimmed}`, 'utf8')
    .digest('hex');
}

/**
 * Truncates and strips control characters from User-Agent before persisting session metadata.
 */
export function summarizeUserAgent(rawUa: string | string[] | undefined): string | null {
  const candidate = Array.isArray(rawUa) ? rawUa[0] : rawUa;
  if (!candidate || typeof candidate !== 'string') return null;
  const cleaned = candidate.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 180);
}

/**
 * Peeks at the unverified JWT payload ONLY to select which cryptographic verifier to run.
 * Never trusts any claim before full signature, issuer, audience, and exp verification.
 */
function peekUnverifiedIssuer(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const decoded = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { iss?: unknown };
    return typeof decoded.iss === 'string' ? decoded.iss.replace(/\/+$/, '') : null;
  } catch {
    return null;
  }
}

function extractBearer(authHeader: string | undefined): string {
  if (!authHeader || typeof authHeader !== 'string' || /[\r\n\x00]/.test(authHeader)) {
    throw new AuthResolutionError('Missing or malformed Authorization header', 401);
  }
  const parts = authHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0]?.toLowerCase() !== 'bearer' || !parts[1]) {
    throw new AuthResolutionError('Invalid Authorization header format', 401);
  }
  return parts[1];
}

export class UnifiedAuthResolver {
  private readonly fitVerifier: FitVerifier;
  private readonly clerkVerifier: ClerkVerifier | null;

  constructor(params: { fitVerifier: FitVerifier; clerkVerifier?: ClerkVerifier | null }) {
    this.fitVerifier = params.fitVerifier;
    this.clerkVerifier = params.clerkVerifier ?? null;
  }

  public async verifyRequestHeaders(headers: {
    authorization?: string | string[];
    'x-auth-provider'?: string | string[];
  }): Promise<UnifiedVerifiedAuth> {
    const authHeader = Array.isArray(headers.authorization) ? headers.authorization[0] : headers.authorization;
    const hintRaw = Array.isArray(headers['x-auth-provider'])
      ? headers['x-auth-provider'][0]
      : headers['x-auth-provider'];
    const hint = hintRaw?.trim().toLowerCase();

    const token = extractBearer(authHeader);

    const shouldUseClerk = (): boolean => {
      if (!this.clerkVerifier) return false;
      if (hint === 'clerk') return true;
      if (hint === 'forge_fit' || hint === 'fit') return false;
      const iss = peekUnverifiedIssuer(token);
      if (iss && this.clerkVerifier.expectedIssuer && iss === this.clerkVerifier.expectedIssuer) {
        return true;
      }
      if (iss && /\.clerk\.accounts\.dev\b|^https:\/\/clerk\./i.test(iss)) {
        return true;
      }
      return false;
    };

    if (hint === 'clerk' && !this.clerkVerifier) {
      throw new AuthResolutionError('Clerk authentication is not enabled on this server', 401);
    }

    if (shouldUseClerk() && this.clerkVerifier) {
      try {
        const clerk = await this.clerkVerifier.verifyToken(token);
        return {
          authProvider: 'clerk',
          cloudId: clerk.clerkOrgId,
          siteUrl: clerk.siteUrl,
          accountId: clerk.clerkUserId,
          role: clerk.role,
          externalSessionId: `clerk:${clerk.clerkSessionId}`,
          clerkOrgId: clerk.clerkOrgId,
          clerkUserId: clerk.clerkUserId,
          email: clerk.email,
          displayName: clerk.displayName,
          tokenIssuedAt: clerk.tokenIssuedAt,
          tokenExpiresAt: clerk.tokenExpiresAt
        };
      } catch (err) {
        if (err instanceof ClerkAuthError) {
          throw new AuthResolutionError(err.message, err.statusCode);
        }
        throw new AuthResolutionError('Unauthorized', 401);
      }
    }

    try {
      const fit = await this.fitVerifier.verifyToken(token);
      const stableFitSession = crypto
        .createHash('sha256')
        .update(`fit:${fit.cloudId}:${fit.accountId}:${fit.tokenIssuedAt ?? 0}`)
        .digest('hex')
        .slice(0, 32);
      return {
        authProvider: 'forge_fit',
        cloudId: fit.cloudId,
        siteUrl: fit.siteUrl,
        accountId: fit.accountId,
        // Atlassian Forge Admin UI requests are verified as Jira site admins
        role: 'admin',
        externalSessionId: `fit:${stableFitSession}`,
        appId: fit.appId,
        tokenIssuedAt: fit.tokenIssuedAt,
        tokenExpiresAt: fit.tokenExpiresAt
      };
    } catch (err) {
      if (err instanceof FitAuthError) {
        throw new AuthResolutionError(err.message, err.statusCode);
      }
      throw new AuthResolutionError('Unauthorized', 401);
    }
  }
}
