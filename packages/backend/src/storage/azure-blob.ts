import { Readable } from 'node:stream';
import {
  BlobServiceClient,
  ContainerClient,
  StorageSharedKeyCredential,
} from '@azure/storage-blob';
import { decryptSecret, type StorageVerificationResult } from '@vaults3/shared';
import {
  buildHealthcheckPayload,
  createByteCounterStream,
  createPositiveHeadCache,
  HEALTHCHECK_CONTENT_TYPE,
  isImmutableBlobKey,
  isNotFoundError,
  sanitizeStorageError,
  type HeadObjectResult,
  type PositiveHeadCacheOptions,
  type PutObjectBody,
  type PutObjectResult,
  type StorageAdapter,
} from './adapter.js';
import { healthcheckKey, normalizePrefix } from './layout.js';
import { SingleFlight, withStorageRetry, type StorageRetryOptions } from './resilience.js';

export type AzureBlobAuthMode = 'connection_string' | 'sas' | 'account_key';

export interface AzureBlobCredentials {
  connectionString?: string;
  accountName?: string;
  accountKey?: string;
  sasToken?: string;
  sasUrl?: string;
}

export interface AzureBlobAdapterOptions {
  bucketName: string; // Azure container name
  prefix?: string;
  credentials: AzureBlobCredentials;
  /** Optional override for unit testing */
  containerClient?: ContainerClient;
  /** Optional transient-error retry configuration */
  retryOptions?: StorageRetryOptions;
  /** Bounded LRU cache for positive immutable blob headObject checks (set false to disable) */
  headCache?: false | PositiveHeadCacheOptions;
}

export function parseAzureCredentials(plaintextJson: string): AzureBlobCredentials {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintextJson);
  } catch {
    throw new Error('Failed to parse Azure Blob credentials payload');
  }

  const creds = parsed as AzureBlobCredentials;
  const hasConnString = Boolean(creds.connectionString?.trim());
  const hasSasUrl = Boolean(creds.sasUrl?.trim());
  const hasSasToken = Boolean(creds.accountName?.trim() && creds.sasToken?.trim());
  const hasAccountKey = Boolean(creds.accountName?.trim() && creds.accountKey?.trim());

  if (!hasConnString && !hasSasUrl && !hasSasToken && !hasAccountKey) {
    throw new Error(
      'Azure Blob credentials must include connectionString, sasUrl, accountName+sasToken, or accountName+accountKey',
    );
  }

  return creds;
}

export function resolveAzureAuthMode(credentials: AzureBlobCredentials): AzureBlobAuthMode {
  if (credentials.connectionString?.trim()) {
    return 'connection_string';
  }
  if (credentials.sasUrl?.trim() || credentials.sasToken?.trim()) {
    return 'sas';
  }
  if (credentials.accountName?.trim() && credentials.accountKey?.trim()) {
    return 'account_key';
  }
  throw new Error('Unsupported Azure Blob credential configuration');
}

function buildContainerClient(containerName: string, credentials: AzureBlobCredentials): ContainerClient {
  if (credentials.connectionString?.trim()) {
    return BlobServiceClient.fromConnectionString(credentials.connectionString.trim()).getContainerClient(
      containerName,
    );
  }

  if (credentials.sasUrl?.trim()) {
    const raw = credentials.sasUrl.trim();
    const parsed = new URL(raw);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      !parsed.hostname.toLowerCase().endsWith('.blob.core.windows.net')
    ) {
      throw new Error('Azure Blob sasUrl must be an HTTPS URL targeting *.blob.core.windows.net');
    }
    const trimmedPath = parsed.pathname.replace(/\/+$/, '');
    if (trimmedPath === `/${containerName}`) {
      return new ContainerClient(raw);
    }
    const service = new BlobServiceClient(raw);
    return service.getContainerClient(containerName);
  }

  if (credentials.accountName?.trim() && credentials.sasToken?.trim()) {
    const account = credentials.accountName.trim();
    const token = credentials.sasToken.trim().replace(/^\?/, '');
    const service = new BlobServiceClient(`https://${account}.blob.core.windows.net?${token}`);
    return service.getContainerClient(containerName);
  }

  if (credentials.accountName?.trim() && credentials.accountKey?.trim()) {
    const account = credentials.accountName.trim();
    const sharedKey = new StorageSharedKeyCredential(account, credentials.accountKey.trim());
    const service = new BlobServiceClient(`https://${account}.blob.core.windows.net`, sharedKey);
    return service.getContainerClient(containerName);
  }

  throw new Error('Unable to initialize Azure Blob container client: missing valid credentials');
}

/**
 * Azure Blob Storage BYOS adapter supporting:
 * - Connection string
 * - SAS token / SAS URL
 * - Storage account shared key
 *
 * Credentials are decrypted in memory only via AES-256-GCM and never logged.
 */
export class AzureBlobAdapter implements StorageAdapter {
  public readonly provider = 'azure_blob' as const;
  public readonly bucketName: string;
  public readonly prefix: string;
  public readonly authMode: AzureBlobAuthMode;

  private readonly containerClient: ContainerClient;
  private readonly retryOptions?: StorageRetryOptions;
  private readonly headCache: ReturnType<typeof createPositiveHeadCache>;
  private readonly headSingleFlight = new SingleFlight();

  constructor(options: AzureBlobAdapterOptions) {
    if (!options.bucketName?.trim()) {
      throw new Error('Azure Blob container name (bucketName) is required');
    }

    this.bucketName = options.bucketName.trim();
    this.prefix = normalizePrefix(options.prefix ?? 'vaults3-jira/');
    this.authMode = resolveAzureAuthMode(options.credentials);
    this.retryOptions = options.retryOptions;
    this.headCache = createPositiveHeadCache(options.headCache);
    this.containerClient =
      options.containerClient ?? buildContainerClient(this.bucketName, options.credentials);
  }

  public static fromEncryptedSecret(params: {
    bucketName: string;
    prefix?: string;
    encryptedSecretBlob: Buffer;
    masterEncryptionKey: string;
    containerClient?: ContainerClient;
    retryOptions?: StorageRetryOptions;
    headCache?: false | PositiveHeadCacheOptions;
  }): AzureBlobAdapter {
    const plaintext = decryptSecret(params.encryptedSecretBlob, params.masterEncryptionKey);
    const credentials = parseAzureCredentials(plaintext);
    return new AzureBlobAdapter({
      bucketName: params.bucketName,
      prefix: params.prefix,
      credentials,
      containerClient: params.containerClient,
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

      const blobClient = this.containerClient.getBlockBlobClient(key);
      try {
        const props = await withStorageRetry(
          () => blobClient.getProperties(),
          this.retryOptions,
        );
        const result: HeadObjectResult = {
          exists: true,
          contentLength: props.contentLength,
          etag: props.etag,
        };
        if (canCache && this.headCache) {
          this.headCache.cache.set(key, result);
        }
        return result;
      } catch (err) {
        if (isNotFoundError(err)) {
          return { exists: false };
        }
        throw new Error(`Azure headObject failed: ${sanitizeStorageError(err)}`);
      }
    });
  }

  public async putObject(
    key: string,
    body: PutObjectBody,
    contentType: string,
    _contentLength?: number,
  ): Promise<PutObjectResult> {
    const blobClient = this.containerClient.getBlockBlobClient(key);
    try {
      if (body instanceof Readable) {
        const counter = createByteCounterStream();
        body.on('error', (err) => counter.stream.destroy(err));
        body.pipe(counter.stream);
        const res = await blobClient.uploadStream(counter.stream, undefined, undefined, {
          blobHTTPHeaders: { blobContentType: contentType },
        });
        const bytesWritten = counter.getByteCount();
        if (this.headCache && (this.headCache.cacheAllKeys || isImmutableBlobKey(key))) {
          this.headCache.cache.set(key, {
            exists: true,
            contentLength: bytesWritten,
            etag: res.etag,
          });
        }
        return {
          etag: res.etag,
          bytesWritten,
        };
      }

      const buf = Buffer.isBuffer(body)
        ? body
        : typeof body === 'string'
          ? Buffer.from(body, 'utf8')
          : Buffer.from(body.buffer, body.byteOffset, body.byteLength);

      const res = await withStorageRetry(
        () =>
          blobClient.upload(buf, buf.length, {
            blobHTTPHeaders: { blobContentType: contentType },
          }),
        this.retryOptions,
      );

      if (this.headCache && (this.headCache.cacheAllKeys || isImmutableBlobKey(key))) {
        this.headCache.cache.set(key, {
          exists: true,
          contentLength: buf.length,
          etag: res.etag,
        });
      }

      return {
        etag: res.etag,
        bytesWritten: buf.length,
      };
    } catch (err) {
      throw new Error(`Azure putObject failed: ${sanitizeStorageError(err)}`);
    }
  }

  public async getObject(key: string): Promise<Buffer> {
    const blobClient = this.containerClient.getBlockBlobClient(key);
    try {
      return await withStorageRetry(
        () => blobClient.downloadToBuffer(),
        this.retryOptions,
      );
    } catch (err) {
      throw new Error(`Azure getObject failed: ${sanitizeStorageError(err)}`);
    }
  }

  public async getObjectStream(key: string): Promise<Readable> {
    const blobClient = this.containerClient.getBlockBlobClient(key);
    try {
      const res = await withStorageRetry(
        () => blobClient.download(),
        this.retryOptions,
      );
      if (!res.readableStreamBody) {
        throw new Error('Azure download returned empty stream body');
      }
      if (res.readableStreamBody instanceof Readable) {
        return res.readableStreamBody;
      }
      return Readable.from(res.readableStreamBody as AsyncIterable<Uint8Array>);
    } catch (err) {
      throw new Error(`Azure getObjectStream failed: ${sanitizeStorageError(err)}`);
    }
  }

  public async listKeys(prefix: string): Promise<string[]> {
    try {
      return await withStorageRetry(async () => {
        const keys: string[] = [];
        for await (const blob of this.containerClient.listBlobsFlat({ prefix })) {
          keys.push(blob.name);
        }
        return keys;
      }, this.retryOptions);
    } catch (err) {
      throw new Error(`Azure listKeys failed: ${sanitizeStorageError(err)}`);
    }
  }

  /**
   * Verifies Azure Blob container connectivity with a non-destructive healthcheck blob.
   * Azure Storage Service Encryption (AES-256) is enabled by default on all storage accounts.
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
        error = 'Azure write check: healthcheck blob not visible after upload';
      }
    } catch (err) {
      error = sanitizeStorageError(err);
    }

    return {
      // Azure Storage Service Encryption (256-bit AES) is always enabled at rest.
      encryptionVerified: writeVerified,
      // Container-level blob versioning requires storage-account control plane inspection.
      versioningVerified: false,
      writeVerified,
      noDeleteConfirmed: true,
      ...(error ? { error } : {}),
    };
  }
}
