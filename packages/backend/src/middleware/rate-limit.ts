export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

export interface SlidingWindowOptions {
  maxRequests: number;
  windowMs: number;
  maxKeys?: number;
  nowFn?: () => number;
}

/**
 * Bounded in-memory sliding-window rate limiter keyed per verified tenantId.
 * Prunes expired timestamps lazily and caps tracked keys to prevent unbounded memory growth.
 */
export class SlidingWindowRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly nowFn: () => number;
  private readonly buckets = new Map<string, number[]>();
  private checkCounter = 0;

  constructor(options: SlidingWindowOptions) {
    this.maxRequests = Math.max(1, options.maxRequests);
    this.windowMs = Math.max(100, options.windowMs);
    this.maxKeys = Math.max(100, options.maxKeys ?? 10_000);
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public check(key: string): RateLimitResult {
    const now = this.nowFn();
    const cutoff = now - this.windowMs;

    this.checkCounter += 1;
    if (this.checkCounter % 256 === 0) {
      this.pruneExpired(cutoff);
    }

    const existing = this.buckets.get(key);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= this.maxRequests) {
      const oldestActive = active[0] ?? now;
      const retryMs = Math.max(1, oldestActive + this.windowMs - now);
      this.buckets.delete(key);
      this.buckets.set(key, active);
      return {
        allowed: false,
        limit: this.maxRequests,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil(retryMs / 1000))
      };
    }

    active.push(now);
    // Refresh insertion order for LRU-like eviction when maxKeys is reached
    this.buckets.delete(key);
    this.buckets.set(key, active);

    if (this.buckets.size > this.maxKeys) {
      this.pruneExpired(cutoff);
      while (this.buckets.size > this.maxKeys) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }

    return {
      allowed: true,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - active.length),
      retryAfterSeconds: 0
    };
  }

  public getTrackedKeyCount(): number {
    return this.buckets.size;
  }

  private pruneExpired(cutoff: number): void {
    for (const [key, timestamps] of this.buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else if (active.length !== timestamps.length) {
        this.buckets.set(key, active);
      }
    }
  }
}

export interface RateLimitPolicyOptions {
  enabled?: boolean;
  windowMs?: number;
  generalMaxRequests?: number;
  heavyMaxRequests?: number;
  maxKeys?: number;
  nowFn?: () => number;
}

export class TenantRateLimitGuard {
  public readonly enabled: boolean;
  private readonly generalLimiter: SlidingWindowRateLimiter;
  private readonly heavyLimiter: SlidingWindowRateLimiter;

  constructor(options: RateLimitPolicyOptions = {}) {
    this.enabled = options.enabled ?? true;
    const windowMs = options.windowMs ?? 60_000;
    this.generalLimiter = new SlidingWindowRateLimiter({
      maxRequests: options.generalMaxRequests ?? 120,
      windowMs,
      maxKeys: options.maxKeys,
      nowFn: options.nowFn
    });
    this.heavyLimiter = new SlidingWindowRateLimiter({
      maxRequests: options.heavyMaxRequests ?? 20,
      windowMs,
      maxKeys: options.maxKeys,
      nowFn: options.nowFn
    });
  }

  public check(tenantId: string, isHeavyMutation: boolean): RateLimitResult {
    if (!this.enabled) {
      return {
        allowed: true,
        limit: Number.MAX_SAFE_INTEGER,
        remaining: Number.MAX_SAFE_INTEGER,
        retryAfterSeconds: 0
      };
    }

    const generalResult = this.generalLimiter.check(tenantId);
    if (!generalResult.allowed || !isHeavyMutation) {
      return generalResult;
    }
    return this.heavyLimiter.check(tenantId);
  }
}

export function isHeavyMutationRoute(method: string, urlPath: string): boolean {
  const pathOnly = urlPath.split('?')[0] ?? urlPath;
  const upperMethod = method.toUpperCase();
  if (upperMethod === 'POST' && pathOnly === '/api/v1/runs/trigger') return true;
  if (upperMethod === 'POST' && /^\/api\/v1\/restores\/[^/]+\/execute$/.test(pathOnly)) return true;
  if (upperMethod === 'GET' && pathOnly === '/api/v1/compliance/soc2-pdf') return true;
  if (upperMethod === 'POST' && /^\/api\/v1\/snapshots\/[^/]+\/verify-integrity$/.test(pathOnly)) return true;
  if (upperMethod === 'GET' && pathOnly === '/api/v1/snapshots/compare') return true;
  if (upperMethod === 'GET' && /^\/api\/v1\/snapshots\/[^/]+\/export-bundle$/.test(pathOnly)) return true;
  return false;
}
