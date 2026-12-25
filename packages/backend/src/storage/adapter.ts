import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import type { StorageProvider, StorageVerificationResult } from '@vaults3/shared';
import { healthcheckKey, normalizePrefix } from './layout.js';
import { BoundedLruCache, sha256MismatchError, verifyBufferSha256 } from './resilience.js';

export type PutObjectBody = Buffer | Uint8Array | string | Readable;

export interface HeadObjectResult {
  exists: boolean;
  contentLength?: number;
  etag?: string;
}

export interface PutObjectResult {
  etag?: string;
  bytesWritten: number;
}

export interface StorageAdapter {
  readonly provider: StorageProvider;
  readonly bucketName: string;
  readonly prefix: string;

  headObject(key: string): Promise<HeadObjectResult>;
  putObject(
    key: string,
    body: PutObjectBody,
    contentType: string,
    contentLength?: number,
  ): Promise<PutObjectResult>;
  getObject(key: string): Promise<Buffer>;
  getObjectStream(key: string): Promise<Readable>;
  listKeys(prefix: string): Promise<string[]>;
  verifyConnection(): Promise<StorageVerificationResult>;
}

export const HEALTHCHECK_CONTENT_TYPE = 'application/json';
export const DEFAULT_HEAD_CACHE_MAX_ENTRIES = 10_000;
export const DEFAULT_HEAD_CACHE_TTL_MS = 30 * 60 * 1000;

const IMMUTABLE_BLOB_KEY_RE = /(?:^|\/)blobs\/sha256\/[0-9a-f]{2}\/[0-9a-f]{64}$/i;

export interface PositiveHeadCacheOptions {
  /** Maximum number of cached positive headObject entries (default: 10_000) */
  maxEntries?: number;
  /** TTL in milliseconds for cached positive headObject entries (default: 30m) */
  ttlMs?: number;
  /** Cache only immutable `blobs/sha256/...` keys unless set true (default: false) */
  cacheAllKeys?: boolean;
  /** Injectable clock for deterministic TTL testing */
  nowFn?: () => number;
}

export function isImmutableBlobKey(key: string): boolean {
  return IMMUTABLE_BLOB_KEY_RE.test(key);
}

export function createPositiveHeadCache(
  option?: false | PositiveHeadCacheOptions,
): { cache: BoundedLruCache<string, HeadObjectResult>; cacheAllKeys: boolean } | null {
  if (option === false) {
    return null;
  }
  return {
    cache: new BoundedLruCache<string, HeadObjectResult>({
      maxEntries: option?.maxEntries ?? DEFAULT_HEAD_CACHE_MAX_ENTRIES,
      ttlMs: option?.ttlMs ?? DEFAULT_HEAD_CACHE_TTL_MS,
      nowFn: option?.nowFn,
    }),
    cacheAllKeys: option?.cacheAllKeys ?? false,
  };
}

/**
 * Downloads an object via any StorageAdapter and verifies its SHA-256 digest
 * before returning bytes to the caller. Throws Sha256MismatchError on corruption
 * or tampering.
 */
export async function getObjectVerified(
  adapter: StorageAdapter,
  key: string,
  expectedSha256: string,
): Promise<Buffer> {
  const buf = await adapter.getObject(key);
  if (!verifyBufferSha256(buf, expectedSha256)) {
    const actualHex = createHash('sha256').update(buf).digest('hex');
    throw sha256MismatchError(key, expectedSha256, actualHex);
  }
  return buf;
}

export function buildHealthcheckPayload(provider: StorageProvider, bucketName: string): string {
  return JSON.stringify({
    service: 'vaults3',
    probe: 'connection_verification',
    provider,
    bucketName,
    checkedAt: new Date().toISOString(),
  });
}

/**
 * Removes potentially sensitive substrings (tokens, signatures, keys, ExternalIds)
 * before returning or logging storage error messages.
 */
export function sanitizeStorageError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/([?&](?:sig|sv|se|sp|sr|st|spr|X-Amz-Signature|X-Amz-Security-Token|X-Amz-Credential)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(AccountKey=)[^;\s]+/gi, '$1[REDACTED]')
    .replace(/(SharedAccessSignature=)[^;\s]+/gi, '$1[REDACTED]')
    .replace(/(AKIA|ASIA)[A-Z0-9]{16}/g, '[REDACTED_AWS_KEY]')
    .replace(/vs3_[A-Za-z0-9_-]{16,}/g, '[REDACTED_EXTERNAL_ID]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .slice(0, 500);
}

export async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks);
}

export async function bodyToBuffer(body: PutObjectBody): Promise<Buffer> {
  if (Buffer.isBuffer(body)) {
    return body;
  }
  if (typeof body === 'string') {
    return Buffer.from(body, 'utf8');
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  return streamToBuffer(body);
}

export function createByteCounterStream(): {
  stream: Transform;
  getByteCount: () => number;
} {
  let count = 0;
  const stream = new Transform({
    transform(chunk: Buffer | Uint8Array | string, _encoding, callback) {
      count += Buffer.isBuffer(chunk)
        ? chunk.length
        : typeof chunk === 'string'
          ? Buffer.byteLength(chunk)
          : chunk.byteLength;
      callback(null, chunk);
    },
  });
  return {
    stream,
    getByteCount: () => count,
  };
}

export function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const e = err as {
    name?: string;
    code?: string;
    statusCode?: number;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    e.$metadata?.httpStatusCode === 404 ||
    e.statusCode === 404 ||
    e.name === 'NotFound' ||
    e.name === 'NoSuchKey' ||
    e.code === 'NotFound' ||
    e.code === 'NoSuchKey' ||
    e.code === 'BlobNotFound'
  );
}

interface StoredObject {
  data: Buffer;
  contentType: string;
  etag: string;
}

export interface MemoryStorageAdapterOptions {
  provider?: StorageProvider;
  bucketName?: string;
  prefix?: string;
  encryptionEnabled?: boolean;
  versioningEnabled?: boolean;
  allowWrite?: boolean;
  failVerificationMessage?: string;
}

/**
 * Deterministic in-memory StorageAdapter for unit/integration tests and local preview.
 * Enforces the same non-destructive contract as cloud adapters.
 */
export class MemoryStorageAdapter implements StorageAdapter {
  public readonly provider: StorageProvider;
  public readonly bucketName: string;
  public readonly prefix: string;

  private readonly objects = new Map<string, StoredObject>();
  private readonly encryptionEnabled: boolean;
  private readonly versioningEnabled: boolean;
  private readonly allowWrite: boolean;
  private readonly failVerificationMessage?: string;
  private bytesWrittenTotal = 0;

  constructor(options: MemoryStorageAdapterOptions = {}) {
    this.provider = options.provider ?? 'aws_s3';
    this.bucketName = options.bucketName ?? 'memory-test-bucket';
    this.prefix = normalizePrefix(options.prefix ?? 'vaults3-jira/');
    this.encryptionEnabled = options.encryptionEnabled ?? true;
    this.versioningEnabled = options.versioningEnabled ?? true;
    this.allowWrite = options.allowWrite ?? true;
    this.failVerificationMessage = options.failVerificationMessage;
  }

  public get totalBytesWritten(): number {
    return this.bytesWrittenTotal;
  }

  public getStoredCount(): number {
    return this.objects.size;
  }

  public hasKey(key: string): boolean {
    return this.objects.has(key);
  }

  public async headObject(key: string): Promise<HeadObjectResult> {
    const entry = this.objects.get(key);
    if (!entry) {
      return { exists: false };
    }
    return {
      exists: true,
      contentLength: entry.data.length,
      etag: entry.etag,
    };
  }

  public async putObject(
    key: string,
    body: PutObjectBody,
    contentType: string,
    _contentLength?: number,
  ): Promise<PutObjectResult> {
    if (!this.allowWrite) {
      throw new Error('AccessDenied: write permission disabled on MemoryStorageAdapter');
    }

    const buf = await bodyToBuffer(body);
    const etag = `"${createHash('sha256').update(buf).digest('hex').slice(0, 32)}"`;

    this.objects.set(key, {
      data: Buffer.from(buf),
      contentType,
      etag,
    });
    this.bytesWrittenTotal += buf.length;

    return {
      etag,
      bytesWritten: buf.length,
    };
  }

  public async getObject(key: string): Promise<Buffer> {
    const entry = this.objects.get(key);
    if (!entry) {
      const err = new Error(`NoSuchKey: object not found for key "${key}"`) as Error & {
        name: string;
        code: string;
        statusCode: number;
      };
      err.name = 'NoSuchKey';
      err.code = 'NoSuchKey';
      err.statusCode = 404;
      throw err;
    }
    return Buffer.from(entry.data);
  }

  public async getObjectStream(key: string): Promise<Readable> {
    const buf = await this.getObject(key);
    return Readable.from(buf);
  }

  public async listKeys(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    for (const key of this.objects.keys()) {
      if (key.startsWith(prefix)) {
        keys.push(key);
      }
    }
    return keys.sort();
  }

  public async verifyConnection(): Promise<StorageVerificationResult> {
    if (this.failVerificationMessage) {
      return {
        encryptionVerified: false,
        versioningVerified: false,
        writeVerified: false,
        noDeleteConfirmed: true,
        error: sanitizeStorageError(this.failVerificationMessage),
      };
    }

    const encryptionVerified = this.encryptionEnabled;
    const versioningVerified = this.versioningEnabled;
    let writeVerified = false;
    let error: string | undefined;

    try {
      const probeKey = healthcheckKey(this.prefix);
      const payload = buildHealthcheckPayload(this.provider, this.bucketName);
      await this.putObject(probeKey, payload, HEALTHCHECK_CONTENT_TYPE);
      const head = await this.headObject(probeKey);
      writeVerified = head.exists;
      if (!writeVerified) {
        error = 'Healthcheck write succeeded but head check could not locate probe object';
      }
    } catch (err) {
      error = sanitizeStorageError(err);
    }

    return {
      encryptionVerified,
      versioningVerified,
      writeVerified,
      noDeleteConfirmed: true,
      ...(error ? { error } : {}),
    };
  }
}
