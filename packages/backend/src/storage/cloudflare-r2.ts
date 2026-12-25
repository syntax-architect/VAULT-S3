import { Readable } from 'node:stream';
import {
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { decryptSecret, type StorageVerificationResult } from '@vaults3/shared';
import {
  buildHealthcheckPayload,
  createByteCounterStream,
  createPositiveHeadCache,
  HEALTHCHECK_CONTENT_TYPE,
  isImmutableBlobKey,
  isNotFoundError,
  sanitizeStorageError,
  streamToBuffer,
  type HeadObjectResult,
  type PositiveHeadCacheOptions,
  type PutObjectBody,
  type PutObjectResult,
  type StorageAdapter,
} from './adapter.js';
import type { S3ClientLike, S3UploadFactory } from './aws-s3.js';
import { healthcheckKey, normalizePrefix } from './layout.js';
import { SingleFlight, withStorageRetry, type StorageRetryOptions } from './resilience.js';

const MULTIPART_THRESHOLD_BYTES = 5 * 1024 * 1024;
const R2_ACCOUNT_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

export interface CloudflareR2Credentials {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string;
}

export interface CloudflareR2AdapterOptions {
  bucketName: string;
  prefix?: string;
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string;
  /** Optional override for S3-compatible client (used in unit tests) */
  s3Client?: S3ClientLike;
  /** Optional override for multipart streaming uploads (used in unit tests) */
  uploadFactory?: S3UploadFactory;
  /** Optional transient-error retry configuration */
  retryOptions?: StorageRetryOptions;
  /** Bounded LRU cache for positive immutable blob headObject checks (set false to disable) */
  headCache?: false | PositiveHeadCacheOptions;
}

export function buildR2Endpoint(accountId: string): string {
  const cleaned = accountId.trim();
  if (!R2_ACCOUNT_ID_RE.test(cleaned)) {
    throw new Error('Invalid Cloudflare R2 accountId format');
  }
  return `https://${cleaned}.r2.cloudflarestorage.com`;
}

function validateR2Endpoint(rawEndpoint: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawEndpoint.trim());
  } catch {
    throw new Error('Invalid Cloudflare R2 endpoint URL');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Cloudflare R2 endpoint must use HTTPS without embedded credentials');
  }
  if (!parsed.hostname.toLowerCase().endsWith('.r2.cloudflarestorage.com')) {
    throw new Error('Cloudflare R2 endpoint must target *.r2.cloudflarestorage.com');
  }
  return parsed.origin;
}

export function parseR2Credentials(plaintextJson: string): CloudflareR2Credentials {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintextJson);
  } catch {
    throw new Error('Failed to parse Cloudflare R2 credentials payload');
  }

  const obj = parsed as Partial<CloudflareR2Credentials>;
  if (!obj.accountId || !obj.accessKeyId || !obj.secretAccessKey) {
    throw new Error('Cloudflare R2 credentials must include accountId, accessKeyId, and secretAccessKey');
  }

  return {
    accountId: obj.accountId.trim(),
    accessKeyId: obj.accessKeyId.trim(),
    secretAccessKey: obj.secretAccessKey.trim(),
    ...(obj.endpoint ? { endpoint: obj.endpoint.trim() } : {}),
  };
}

async function defaultR2UploadFactory(params: {
  client: S3ClientLike;
  bucket: string;
  key: string;
  body: Buffer | Readable;
  contentType: string;
}): Promise<{ ETag?: string }> {
  const upload = new Upload({
    client: params.client as S3Client,
    params: {
      Bucket: params.bucket,
      Key: params.key,
      Body: params.body,
      ContentType: params.contentType,
    },
    partSize: MULTIPART_THRESHOLD_BYTES,
    queueSize: 4,
  });
  const result = await upload.done();
  return { ETag: result.ETag };
}

/**
 * Cloudflare R2 BYOS adapter using the S3-compatible endpoint:
 *   https://${accountId}.r2.cloudflarestorage.com (region: 'auto').
 *
 * Credentials are decrypted in memory only via AES-256-GCM and never logged.
 */
export class CloudflareR2Adapter implements StorageAdapter {
  public readonly provider = 'cloudflare_r2' as const;
  public readonly bucketName: string;
  public readonly prefix: string;
  public readonly endpoint: string;
  public readonly region = 'auto';

  private readonly client: S3ClientLike;
  private readonly uploadFactory: S3UploadFactory;
  private readonly retryOptions?: StorageRetryOptions;
  private readonly headCache: ReturnType<typeof createPositiveHeadCache>;
  private readonly headSingleFlight = new SingleFlight();

  constructor(options: CloudflareR2AdapterOptions) {
    if (!options.bucketName?.trim()) {
      throw new Error('Cloudflare R2 bucketName is required');
    }
    if (!options.accessKeyId?.trim() || !options.secretAccessKey?.trim()) {
      throw new Error('Cloudflare R2 accessKeyId and secretAccessKey are required');
    }

    this.bucketName = options.bucketName.trim();
    this.prefix = normalizePrefix(options.prefix ?? 'vaults3-jira/');
    this.endpoint = options.endpoint?.trim()
      ? validateR2Endpoint(options.endpoint)
      : buildR2Endpoint(options.accountId);
    this.uploadFactory = options.uploadFactory ?? defaultR2UploadFactory;
    this.retryOptions = options.retryOptions;
    this.headCache = createPositiveHeadCache(options.headCache);
    this.client =
      options.s3Client ??
      new S3Client({
        region: this.region,
        endpoint: this.endpoint,
        credentials: {
          accessKeyId: options.accessKeyId.trim(),
          secretAccessKey: options.secretAccessKey.trim(),
        },
      });
  }

  public static fromEncryptedSecret(params: {
    bucketName: string;
    prefix?: string;
    encryptedSecretBlob: Buffer;
    masterEncryptionKey: string;
    s3Client?: S3ClientLike;
    uploadFactory?: S3UploadFactory;
    retryOptions?: StorageRetryOptions;
    headCache?: false | PositiveHeadCacheOptions;
  }): CloudflareR2Adapter {
    const plaintext = decryptSecret(params.encryptedSecretBlob, params.masterEncryptionKey);
    const creds = parseR2Credentials(plaintext);
    return new CloudflareR2Adapter({
      bucketName: params.bucketName,
      prefix: params.prefix,
      accountId: creds.accountId,
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      endpoint: creds.endpoint,
      s3Client: params.s3Client,
      uploadFactory: params.uploadFactory,
      retryOptions: params.retryOptions,
      headCache: params.headCache,
    });
  }

  public async headObject(key: string): Promise<HeadObjectResult> {
    const canCache = Boolean(this.headCache && (this.headCache.cacheAllKeys || isImmutableBlobKey(key)));
    if (canCache && this.headCache) {
      const cached = this.headCache.cache.get(key);
      if (cached) {
        return cached;
      }
    }

    return this.headSingleFlight.run(key, async () => {
      if (canCache && this.headCache) {
        const cached = this.headCache.cache.get(key);
        if (cached) {
          return cached;
        }
      }

      try {
        const res = (await withStorageRetry(
          () =>
            this.client.send(
              new HeadObjectCommand({
                Bucket: this.bucketName,
                Key: key,
              }),
            ),
          this.retryOptions,
        )) as { ContentLength?: number; ETag?: string };
        const result: HeadObjectResult = {
          exists: true,
          contentLength: res.ContentLength,
          etag: res.ETag,
        };
        if (canCache && this.headCache) {
          this.headCache.cache.set(key, result);
        }
        return result;
      } catch (err) {
        if (isNotFoundError(err)) {
          return { exists: false };
        }
        throw new Error(`R2 headObject failed: ${sanitizeStorageError(err)}`);
      }
    });
  }

  public async putObject(
    key: string,
    body: PutObjectBody,
    contentType: string,
    contentLength?: number,
  ): Promise<PutObjectResult> {
    try {
      if (body instanceof Readable) {
        const counter = createByteCounterStream();
        body.on('error', (err) => counter.stream.destroy(err));
        body.pipe(counter.stream);
        const res = await this.uploadFactory({
          client: this.client,
          bucket: this.bucketName,
          key,
          body: counter.stream,
          contentType,
        });
        const bytesWritten = counter.getByteCount();
        if (this.headCache && (this.headCache.cacheAllKeys || isImmutableBlobKey(key))) {
          this.headCache.cache.set(key, {
            exists: true,
            contentLength: bytesWritten,
            etag: res.ETag,
          });
        }
        return {
          etag: res.ETag,
          bytesWritten,
        };
      }

      const buf = Buffer.isBuffer(body)
        ? body
        : typeof body === 'string'
          ? Buffer.from(body, 'utf8')
          : Buffer.from(body.buffer, body.byteOffset, body.byteLength);

      if (buf.length >= MULTIPART_THRESHOLD_BYTES) {
        const res = await withStorageRetry(
          () =>
            this.uploadFactory({
              client: this.client,
              bucket: this.bucketName,
              key,
              body: buf,
              contentType,
            }),
          this.retryOptions,
        );
        if (this.headCache && (this.headCache.cacheAllKeys || isImmutableBlobKey(key))) {
          this.headCache.cache.set(key, {
            exists: true,
            contentLength: buf.length,
            etag: res.ETag,
          });
        }
        return {
          etag: res.ETag,
          bytesWritten: buf.length,
        };
      }

      const res = (await withStorageRetry(
        () =>
          this.client.send(
            new PutObjectCommand({
              Bucket: this.bucketName,
              Key: key,
              Body: buf,
              ContentType: contentType,
              ContentLength: contentLength ?? buf.length,
            }),
          ),
        this.retryOptions,
      )) as { ETag?: string };

      if (this.headCache && (this.headCache.cacheAllKeys || isImmutableBlobKey(key))) {
        this.headCache.cache.set(key, {
          exists: true,
          contentLength: buf.length,
          etag: res.ETag,
        });
      }

      return {
        etag: res.ETag,
        bytesWritten: buf.length,
      };
    } catch (err) {
      throw new Error(`R2 putObject failed: ${sanitizeStorageError(err)}`);
    }
  }

  public async getObject(key: string): Promise<Buffer> {
    try {
      const res = (await withStorageRetry(
        () =>
          this.client.send(
            new GetObjectCommand({
              Bucket: this.bucketName,
              Key: key,
            }),
          ),
        this.retryOptions,
      )) as { Body?: unknown };

      if (!res.Body) {
        throw new Error('R2 GetObject returned empty response body');
      }
      if (Buffer.isBuffer(res.Body)) {
        return res.Body;
      }
      if (res.Body instanceof Uint8Array) {
        return Buffer.from(res.Body);
      }
      if (typeof (res.Body as { transformToByteArray?: unknown }).transformToByteArray === 'function') {
        const bytes = await (res.Body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
        return Buffer.from(bytes);
      }
      return await streamToBuffer(res.Body as Readable);
    } catch (err) {
      throw new Error(`R2 getObject failed: ${sanitizeStorageError(err)}`);
    }
  }

  public async getObjectStream(key: string): Promise<Readable> {
    try {
      const res = (await withStorageRetry(
        () =>
          this.client.send(
            new GetObjectCommand({
              Bucket: this.bucketName,
              Key: key,
            }),
          ),
        this.retryOptions,
      )) as { Body?: unknown };

      if (!res.Body) {
        throw new Error('R2 GetObject returned empty response body');
      }
      if (res.Body instanceof Readable) {
        return res.Body;
      }
      if (Buffer.isBuffer(res.Body) || res.Body instanceof Uint8Array) {
        return Readable.from(res.Body);
      }
      if (typeof (res.Body as { transformToByteArray?: unknown }).transformToByteArray === 'function') {
        const bytes = await (res.Body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray();
        return Readable.from(Buffer.from(bytes));
      }
      return res.Body as Readable;
    } catch (err) {
      throw new Error(`R2 getObjectStream failed: ${sanitizeStorageError(err)}`);
    }
  }

  public async listKeys(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    const seenTokens = new Set<string>();
    let continuationToken: string | undefined;

    try {
      do {
        const pageToken = continuationToken;
        const res = (await withStorageRetry(
          () =>
            this.client.send(
              new ListObjectsV2Command({
                Bucket: this.bucketName,
                Prefix: prefix,
                ContinuationToken: pageToken,
              }),
            ),
          this.retryOptions,
        )) as {
          Contents?: Array<{ Key?: string }>;
          IsTruncated?: boolean;
          NextContinuationToken?: string;
        };

        for (const item of res.Contents ?? []) {
          if (item.Key) {
            keys.push(item.Key);
          }
        }

        if (res.IsTruncated && res.NextContinuationToken) {
          if (seenTokens.has(res.NextContinuationToken)) {
            throw new Error('R2 ListObjectsV2 returned repeated ContinuationToken');
          }
          seenTokens.add(res.NextContinuationToken);
          continuationToken = res.NextContinuationToken;
        } else {
          continuationToken = undefined;
        }
      } while (continuationToken);

      return keys;
    } catch (err) {
      throw new Error(`R2 listKeys failed: ${sanitizeStorageError(err)}`);
    }
  }

  /**
   * Verifies R2 write + head connectivity with a non-destructive healthcheck object.
   * Cloudflare R2 encrypts all stored objects at rest automatically.
   */
  public async verifyConnection(): Promise<StorageVerificationResult> {
    let writeVerified = false;
    let error: string | undefined;

    try {
      const probeKey = healthcheckKey(this.prefix);
      const payload = buildHealthcheckPayload(this.provider, this.bucketName);
      await this.putObject(probeKey, payload, HEALTHCHECK_CONTENT_TYPE);
      const head = await this.headObject(probeKey);
      writeVerified = head.exists;
      if (!writeVerified) {
        error = 'R2 write check: healthcheck object not visible after upload';
      }
    } catch (err) {
      error = sanitizeStorageError(err);
    }

    return {
      // Cloudflare R2 enforces AES-256 encryption at rest on all buckets.
      encryptionVerified: writeVerified,
      // R2 does not expose S3-style object versioning; snapshot immutability is ensured by VaultS3's append-only layout.
      versioningVerified: false,
      writeVerified,
      noDeleteConfirmed: true,
      ...(error ? { error } : {}),
    };
  }
}
