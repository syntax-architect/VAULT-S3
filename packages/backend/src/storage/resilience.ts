import { createHash, timingSafeEqual } from 'node:crypto';

export interface StorageRetryOptions {
  /** Maximum number of retry attempts after the initial attempt (default: 3) */
  maxRetries?: number;
  /** Initial backoff delay in milliseconds (default: 50) */
  baseDelayMs?: number;
  /** Maximum backoff delay in milliseconds (default: 2000) */
  maxDelayMs?: number;
  /** Optional AbortSignal to cancel retries immediately */
  signal?: AbortSignal;
  /** Injectable sleep helper for deterministic tests */
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Injectable RNG returning [0, 1) for deterministic jitter tests */
  randomFn?: () => number;
}

const TRANSIENT_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
const PERMANENT_STATUS_CODES = new Set([400, 401, 403, 404, 409, 412]);

const TRANSIENT_ERROR_CODES = new Set([
  'SlowDown',
  'RequestTimeout',
  'RequestTimeoutException',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'TimeoutError',
  'Throttling',
  'ThrottlingException',
  'TooManyRequestsException',
  'InternalError',
  'ServiceUnavailable',
  'ServerBusy',
  'RequestTimeTooSkewed',
]);

const PERMANENT_ERROR_CODES = new Set([
  'AccessDenied',
  'NoSuchKey',
  'InvalidAccessKeyId',
  'SignatureDoesNotMatch',
  'NoSuchBucket',
  'NotFound',
  'BlobNotFound',
  'ContainerNotFound',
  'AuthorizationPermissionMismatch',
  'AuthenticationFailed',
  'AbortError',
  'ERR_ABORTED',
]);

function makeAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason;
  }
  const err = new Error('Storage operation aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Classifies whether a storage SDK or network error is transient and safe to retry.
 * Permanent authorization, not-found, and abort errors always fail fast.
 */
export function isTransientStorageError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }

  const e = err as {
    name?: string;
    code?: string;
    statusCode?: number;
    $metadata?: { httpStatusCode?: number };
    cause?: unknown;
  };

  if (e.name && PERMANENT_ERROR_CODES.has(e.name)) {
    return false;
  }
  if (e.code && PERMANENT_ERROR_CODES.has(e.code)) {
    return false;
  }

  const status = e.$metadata?.httpStatusCode ?? e.statusCode;
  if (typeof status === 'number') {
    if (PERMANENT_STATUS_CODES.has(status)) {
      return false;
    }
    if (TRANSIENT_STATUS_CODES.has(status)) {
      return true;
    }
  }

  if (e.name && TRANSIENT_ERROR_CODES.has(e.name)) {
    return true;
  }
  if (e.code && TRANSIENT_ERROR_CODES.has(e.code)) {
    return true;
  }

  if (e.cause && e.cause !== err) {
    return isTransientStorageError(e.cause);
  }

  return false;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(makeAbortError(signal));
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    const onAbort = (): void => {
      clearTimeout(timer);
      cleanup();
      reject(makeAbortError(signal));
    };

    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort);
    };

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Retries transient storage/network failures with exponential backoff and full jitter.
 * Permanent errors (403, AccessDenied, NoSuchKey, InvalidAccessKeyId, NoSuchBucket, AbortError)
 * fail fast on the first attempt.
 */
export async function withStorageRetry<T>(
  fn: () => Promise<T>,
  opts: StorageRetryOptions = {},
): Promise<T> {
  const maxRetries = opts.maxRetries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 50;
  const maxDelayMs = opts.maxDelayMs ?? 2000;
  const sleepFn = opts.sleepFn ?? defaultSleep;
  const randomFn = opts.randomFn ?? Math.random;
  const signal = opts.signal;

  let attempt = 0;
  while (true) {
    if (signal?.aborted) {
      throw makeAbortError(signal);
    }

    try {
      return await fn();
    } catch (err) {
      if (signal?.aborted) {
        throw makeAbortError(signal);
      }
      if (attempt >= maxRetries || !isTransientStorageError(err)) {
        throw err;
      }

      const expDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      // Bounded jitter in [0.5 * expDelay, expDelay] to avoid thundering herds
      const delayMs = Math.max(0, Math.round(expDelay * (0.5 + randomFn() * 0.5)));
      attempt += 1;
      await sleepFn(delayMs, signal);
    }
  }
}

export interface BoundedLruCacheOptions {
  /** Maximum number of entries retained in memory (default: 10_000) */
  maxEntries?: number;
  /** Optional entry TTL in milliseconds */
  ttlMs?: number;
  /** Injectable clock for deterministic TTL testing */
  nowFn?: () => number;
}

interface CacheEntry<V> {
  value: V;
  expiresAt?: number;
}

/**
 * Memory-bounded LRU cache with optional per-entry TTL.
 * Used to cache immutable positive headObject existence checks for
 * content-addressed blobs (`blobs/sha256/<ab>/<sha256>`).
 */
export class BoundedLruCache<K, V> {
  private readonly maxEntries: number;
  private readonly ttlMs?: number;
  private readonly nowFn: () => number;
  private readonly entries = new Map<K, CacheEntry<V>>();

  constructor(options: BoundedLruCacheOptions = {}) {
    const maxEntries = options.maxEntries ?? 10_000;
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error('BoundedLruCache maxEntries must be a positive integer');
    }
    this.maxEntries = maxEntries;
    this.ttlMs = options.ttlMs;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public get size(): number {
    return this.entries.size;
  }

  public get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }

    if (entry.expiresAt !== undefined && this.nowFn() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }

    // Refresh recency by moving entry to the end of Map insertion order
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  public has(key: K): boolean {
    const entry = this.entries.get(key);
    if (!entry) {
      return false;
    }
    if (entry.expiresAt !== undefined && this.nowFn() >= entry.expiresAt) {
      this.entries.delete(key);
      return false;
    }
    return true;
  }

  public set(key: K, value: V): void {
    const expiresAt = this.ttlMs !== undefined ? this.nowFn() + this.ttlMs : undefined;

    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }

    this.entries.set(key, { value, expiresAt });
  }

  public delete(key: K): boolean {
    return this.entries.delete(key);
  }

  public clear(): void {
    this.entries.clear();
  }
}

/**
 * Coalesces concurrent async operations sharing the same key so only one
 * underlying request is executed while all callers await the same result.
 */
export class SingleFlight {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  public run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing as Promise<T>;
    }

    const promise = fn().finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  public get activeCount(): number {
    return this.inFlight.size;
  }
}

/**
 * Verifies a Buffer's SHA-256 hex digest using constant-time comparison.
 */
export function verifyBufferSha256(buffer: Buffer, expectedHex: string): boolean {
  const normalizedExpected = expectedHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedExpected)) {
    return false;
  }
  const actualHex = createHash('sha256').update(buffer).digest('hex');
  const expectedBuf = Buffer.from(normalizedExpected, 'hex');
  const actualBuf = Buffer.from(actualHex, 'hex');
  return expectedBuf.length === actualBuf.length && timingSafeEqual(expectedBuf, actualBuf);
}

/**
 * Creates a standardized error for SHA-256 payload integrity mismatches.
 */
export function sha256MismatchError(
  key: string,
  expectedHex: string,
  actualHex: string,
): Error {
  const err = new Error(
    `SHA-256 integrity mismatch for object "${key}": expected ${expectedHex.toLowerCase()}, got ${actualHex.toLowerCase()}`,
  ) as Error & { code: string };
  err.name = 'Sha256MismatchError';
  err.code = 'SHA256_MISMATCH';
  return err;
}
