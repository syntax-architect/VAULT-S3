import { Readable } from 'node:stream';
import {
  GetBucketEncryptionCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  GetObjectLockConfigurationCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts';
import { Upload } from '@aws-sdk/lib-storage';
import type { StorageVerificationResult } from '@vaults3/shared';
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
import { healthcheckKey, normalizePrefix } from './layout.js';
import { SingleFlight, withStorageRetry, type StorageRetryOptions } from './resilience.js';

export const STS_SESSION_DURATION_SECONDS = 3600;
export const STS_REFRESH_BUFFER_MS = 5 * 60 * 1000;
const MULTIPART_THRESHOLD_BYTES = 5 * 1024 * 1024;

export interface AssumeRoleCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  expiration: Date;
}

export type AssumeRoleFn = (params: {
  roleArn: string;
  externalId: string;
  region: string;
  durationSeconds: number;
  sessionName: string;
}) => Promise<AssumeRoleCredentials>;

export interface S3ClientLike {
  send(command: unknown): Promise<unknown>;
}

export type S3UploadFactory = (params: {
  client: S3ClientLike;
  bucket: string;
  key: string;
  body: Buffer | Readable;
  contentType: string;
}) => Promise<{ ETag?: string }>;

export interface AwsS3AdapterOptions {
  bucketName: string;
  region: string;
  prefix?: string;
  roleArn: string;
  externalId: string;
  sessionName?: string;
  /** Optional override for STS AssumeRole (used in unit tests) */
  stsAssumeRole?: AssumeRoleFn;
  /** Optional override for S3 client construction (used in unit tests) */
  s3ClientFactory?: (credentials: AssumeRoleCredentials, region: string) => S3ClientLike;
  /** Optional override for multipart streaming uploads (used in unit tests) */
  uploadFactory?: S3UploadFactory;
  /** Optional clock override (used in unit tests) */
  nowFn?: () => number;
  /** Optional transient-error retry configuration */
  retryOptions?: StorageRetryOptions;
  /** Bounded LRU cache for positive immutable blob headObject checks (set false to disable) */
  headCache?: false | PositiveHeadCacheOptions;
}

const IAM_ROLE_ARN_RE = /^arn:aws(?:-[a-z0-9-]+)?:iam::\d{12}:role\/.+$/;

function defaultStsAssumeRole(region: string): AssumeRoleFn {
  const sts = new STSClient({ region });
  return async ({ roleArn, externalId, durationSeconds, sessionName }) => {
    const res = await sts.send(
      new AssumeRoleCommand({
        RoleArn: roleArn,
        ExternalId: externalId,
        RoleSessionName: sessionName,
        DurationSeconds: durationSeconds,
      }),
    );

    const creds = res.Credentials;
    if (!creds?.AccessKeyId || !creds.SecretAccessKey || !creds.SessionToken || !creds.Expiration) {
      throw new Error('STS AssumeRole returned incomplete temporary credentials');
    }

    return {
      accessKeyId: creds.AccessKeyId,
      secretAccessKey: creds.SecretAccessKey,
      sessionToken: creds.SessionToken,
      expiration: creds.Expiration,
    };
  };
}

function defaultS3ClientFactory(credentials: AssumeRoleCredentials, region: string): S3ClientLike {
  return new S3Client({
    region,
    credentials: {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      sessionToken: credentials.sessionToken,
      expiration: credentials.expiration,
    },
  });
}

async function defaultUploadFactory(params: {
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
 * AWS S3 BYOS adapter using short-lived STS AssumeRole credentials with ExternalId.
 *
 * Security invariants:
 * - Never accepts or logs root/long-lived AWS keys.
 * - Caches temporary session credentials in memory with a 5-minute refresh buffer.
 * - Strictly non-destructive: performs only read, list, head, put, and bucket-policy probes.
 */
export class AwsS3Adapter implements StorageAdapter {
  public readonly provider = 'aws_s3' as const;
  public readonly bucketName: string;
  public readonly region: string;
  public readonly prefix: string;

  private readonly roleArn: string;
  private readonly externalId: string;
  private readonly sessionName: string;
  private readonly stsAssumeRole: AssumeRoleFn;
  private readonly s3ClientFactory: (creds: AssumeRoleCredentials, region: string) => S3ClientLike;
  private readonly uploadFactory: S3UploadFactory;
  private readonly nowFn: () => number;
  private readonly retryOptions?: StorageRetryOptions;
  private readonly headCache: ReturnType<typeof createPositiveHeadCache>;
  private readonly headSingleFlight = new SingleFlight();

  private cachedCreds: AssumeRoleCredentials | null = null;
  private cachedClient: S3ClientLike | null = null;
  private inFlightRefresh: Promise<S3ClientLike> | null = null;

  constructor(options: AwsS3AdapterOptions) {
    if (!options.bucketName?.trim()) {
      throw new Error('AWS S3 bucketName is required');
    }
    if (!options.region?.trim()) {
      throw new Error('AWS S3 region is required');
    }
    if (!options.roleArn || !IAM_ROLE_ARN_RE.test(options.roleArn)) {
      throw new Error('Invalid AWS IAM Role ARN for cross-account AssumeRole');
    }
    if (!options.externalId?.trim()) {
      throw new Error('ExternalId is required for cross-account STS AssumeRole');
    }

    this.bucketName = options.bucketName.trim();
    this.region = options.region.trim();
    this.prefix = normalizePrefix(options.prefix ?? 'vaults3-jira/');
    this.roleArn = options.roleArn.trim();
    this.externalId = options.externalId.trim();
    this.sessionName = (options.sessionName ?? 'vaults3-backup-worker').slice(0, 64);
    this.stsAssumeRole = options.stsAssumeRole ?? defaultStsAssumeRole(this.region);
    this.s3ClientFactory = options.s3ClientFactory ?? defaultS3ClientFactory;
    this.uploadFactory = options.uploadFactory ?? defaultUploadFactory;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.retryOptions = options.retryOptions;
    this.headCache = createPositiveHeadCache(options.headCache);
  }

  private async getClient(): Promise<S3ClientLike> {
    if (
      this.cachedCreds &&
      this.cachedClient &&
      this.cachedCreds.expiration.getTime() - this.nowFn() > STS_REFRESH_BUFFER_MS
    ) {
      return this.cachedClient;
    }

    if (this.inFlightRefresh) {
      return this.inFlightRefresh;
    }

    this.inFlightRefresh = (async () => {
      try {
        const creds = await withStorageRetry(
          () =>
            this.stsAssumeRole({
              roleArn: this.roleArn,
              externalId: this.externalId,
              region: this.region,
              durationSeconds: STS_SESSION_DURATION_SECONDS,
              sessionName: this.sessionName,
            }),
          this.retryOptions,
        );
        const client = this.s3ClientFactory(creds, this.region);
        this.cachedCreds = creds;
        this.cachedClient = client;
        return client;
      } catch (err) {
        throw new Error(`STS AssumeRole failed: ${sanitizeStorageError(err)}`);
      } finally {
        this.inFlightRefresh = null;
      }
    })();

    return this.inFlightRefresh;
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

      const client = await this.getClient();
      try {
        const res = (await withStorageRetry(
          () =>
            client.send(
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
        throw new Error(`S3 headObject failed: ${sanitizeStorageError(err)}`);
      }
    });
  }

  public async putObject(
    key: string,
    body: PutObjectBody,
    contentType: string,
    contentLength?: number,
  ): Promise<PutObjectResult> {
    const client = await this.getClient();

    try {
      if (body instanceof Readable) {
        const counter = createByteCounterStream();
        body.on('error', (err) => counter.stream.destroy(err));
        body.pipe(counter.stream);
        const res = await this.uploadFactory({
          client,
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
              client,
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
          client.send(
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
      throw new Error(`S3 putObject failed: ${sanitizeStorageError(err)}`);
    }
  }

  public async getObject(key: string): Promise<Buffer> {
    const client = await this.getClient();
    try {
      const res = (await withStorageRetry(
        () =>
          client.send(
            new GetObjectCommand({
              Bucket: this.bucketName,
              Key: key,
            }),
          ),
        this.retryOptions,
      )) as { Body?: unknown };

      if (!res.Body) {
        throw new Error('S3 GetObject returned empty response body');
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
      throw new Error(`S3 getObject failed: ${sanitizeStorageError(err)}`);
    }
  }

  public async getObjectStream(key: string): Promise<Readable> {
    const client = await this.getClient();
    try {
      const res = (await withStorageRetry(
        () =>
          client.send(
            new GetObjectCommand({
              Bucket: this.bucketName,
              Key: key,
            }),
          ),
        this.retryOptions,
      )) as { Body?: unknown };

      if (!res.Body) {
        throw new Error('S3 GetObject returned empty response body');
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
      throw new Error(`S3 getObjectStream failed: ${sanitizeStorageError(err)}`);
    }
  }

  public async listKeys(prefix: string): Promise<string[]> {
    const client = await this.getClient();
    const keys: string[] = [];
    const seenTokens = new Set<string>();
    let continuationToken: string | undefined;

    try {
      do {
        const pageToken = continuationToken;
        const res = (await withStorageRetry(
          () =>
            client.send(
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
            throw new Error('S3 ListObjectsV2 returned repeated ContinuationToken');
          }
          seenTokens.add(res.NextContinuationToken);
          continuationToken = res.NextContinuationToken;
        } else {
          continuationToken = undefined;
        }
      } while (continuationToken);

      return keys;
    } catch (err) {
      throw new Error(`S3 listKeys failed: ${sanitizeStorageError(err)}`);
    }
  }

  /**
   * Verifies cross-account bucket posture using strictly non-destructive calls:
   * - STS AssumeRole with ExternalId
   * - GetBucketEncryption
   * - GetBucketVersioning
   * - PutObject + HeadObject on `_vaults3_healthcheck.json`
   */
  public async verifyConnection(): Promise<StorageVerificationResult> {
    let client: S3ClientLike;
    try {
      client = await this.getClient();
    } catch (err) {
      return {
        encryptionVerified: false,
        versioningVerified: false,
        writeVerified: false,
        noDeleteConfirmed: true,
        error: sanitizeStorageError(err),
      };
    }

    let encryptionVerified = false;
    let encryptionAlgorithm: string | null = null;
    let versioningVerified = false;
    let objectLockVerified = false;
    let objectLockMode: 'GOVERNANCE' | 'COMPLIANCE' | null = null;
    let objectLockRetentionDays: number | null = null;
    let writeVerified = false;
    const errors: string[] = [];

    try {
      const enc = (await withStorageRetry(
        () => client.send(new GetBucketEncryptionCommand({ Bucket: this.bucketName })),
        this.retryOptions,
      )) as {
        ServerSideEncryptionConfiguration?: {
          Rules?: Array<{ ApplyServerSideEncryptionByDefault?: { SSEAlgorithm?: string } }>;
        };
      };
      const rules = enc.ServerSideEncryptionConfiguration?.Rules ?? [];
      const firstAlgo = rules.find((r) => Boolean(r.ApplyServerSideEncryptionByDefault?.SSEAlgorithm))
        ?.ApplyServerSideEncryptionByDefault?.SSEAlgorithm;
      encryptionVerified = Boolean(firstAlgo);
      encryptionAlgorithm = firstAlgo ?? null;
    } catch (err) {
      errors.push(`Encryption check: ${sanitizeStorageError(err)}`);
    }

    try {
      const ver = (await withStorageRetry(
        () => client.send(new GetBucketVersioningCommand({ Bucket: this.bucketName })),
        this.retryOptions,
      )) as { Status?: string };
      versioningVerified = ver.Status === 'Enabled';
    } catch (err) {
      errors.push(`Versioning check: ${sanitizeStorageError(err)}`);
    }

    // Optional WORM / S3 Object Lock check (never fails verification if bucket doesn't enable Object Lock)
    try {
      const lock = (await withStorageRetry(
        () => client.send(new GetObjectLockConfigurationCommand({ Bucket: this.bucketName })),
        this.retryOptions,
      )) as {
        ObjectLockConfiguration?: {
          ObjectLockEnabled?: string;
          Rule?: { DefaultRetention?: { Mode?: string; Days?: number; Years?: number } };
        };
      };
      const cfg = lock.ObjectLockConfiguration;
      if (cfg?.ObjectLockEnabled === 'Enabled') {
        objectLockVerified = true;
        const mode = cfg.Rule?.DefaultRetention?.Mode;
        objectLockMode = mode === 'COMPLIANCE' || mode === 'GOVERNANCE' ? mode : null;
        if (typeof cfg.Rule?.DefaultRetention?.Days === 'number') {
          objectLockRetentionDays = cfg.Rule.DefaultRetention.Days;
        } else if (typeof cfg.Rule?.DefaultRetention?.Years === 'number') {
          objectLockRetentionDays = cfg.Rule.DefaultRetention.Years * 365;
        }
      }
    } catch {
      // Bucket may not have Object Lock enabled or role may not yet include GetBucketObjectLockConfiguration
    }

    try {
      const probeKey = healthcheckKey(this.prefix);
      const payload = buildHealthcheckPayload(this.provider, this.bucketName);
      await this.putObject(probeKey, payload, HEALTHCHECK_CONTENT_TYPE);
      const head = await this.headObject(probeKey);
      writeVerified = head.exists;
      if (!writeVerified) {
        errors.push('Write check: healthcheck object not visible after upload');
      }
    } catch (err) {
      errors.push(`Write check: ${sanitizeStorageError(err)}`);
    }

    return {
      encryptionVerified,
      encryptionAlgorithm,
      versioningVerified,
      objectLockVerified,
      objectLockMode,
      objectLockRetentionDays,
      writeVerified,
      noDeleteConfirmed: true,
      ...(errors.length > 0 ? { error: errors.join('; ') } : {}),
    };
  }
}
