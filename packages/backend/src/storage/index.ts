export {
  DEFAULT_BACKUP_PREFIX,
  normalizePrefix,
  readmeKey,
  healthcheckKey,
  blobKey,
  snapshotDir,
  manifestKey,
  metadataKey,
  projectFileKey,
  generateRecoveryReadme,
  type MetadataFileName,
  type ProjectArtifactName,
  type RecoveryReadmeInfo,
} from './layout.js';

export {
  HEALTHCHECK_CONTENT_TYPE,
  DEFAULT_HEAD_CACHE_MAX_ENTRIES,
  DEFAULT_HEAD_CACHE_TTL_MS,
  buildHealthcheckPayload,
  sanitizeStorageError,
  streamToBuffer,
  bodyToBuffer,
  createByteCounterStream,
  isNotFoundError,
  isImmutableBlobKey,
  createPositiveHeadCache,
  getObjectVerified,
  MemoryStorageAdapter,
  type PutObjectBody,
  type HeadObjectResult,
  type PutObjectResult,
  type PositiveHeadCacheOptions,
  type StorageAdapter,
  type MemoryStorageAdapterOptions,
} from './adapter.js';

export {
  isTransientStorageError,
  withStorageRetry,
  BoundedLruCache,
  SingleFlight,
  verifyBufferSha256,
  sha256MismatchError,
  type StorageRetryOptions,
  type BoundedLruCacheOptions,
} from './resilience.js';

export {
  STS_SESSION_DURATION_SECONDS,
  STS_REFRESH_BUFFER_MS,
  AwsS3Adapter,
  type AssumeRoleCredentials,
  type AssumeRoleFn,
  type S3ClientLike,
  type S3UploadFactory,
  type AwsS3AdapterOptions,
} from './aws-s3.js';

export {
  CloudflareR2Adapter,
  buildR2Endpoint,
  parseR2Credentials,
  type CloudflareR2Credentials,
  type CloudflareR2AdapterOptions,
} from './cloudflare-r2.js';

export {
  AzureBlobAdapter,
  parseAzureCredentials,
  resolveAzureAuthMode,
  type AzureBlobAuthMode,
  type AzureBlobCredentials,
  type AzureBlobAdapterOptions,
} from './azure-blob.js';

export {
  createStorageAdapter,
  type StorageAdapterFactoryDeps,
} from './factory.js';
