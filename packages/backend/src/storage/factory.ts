import type { ContainerClient } from '@azure/storage-blob';
import type { StorageConnection } from '@vaults3/shared';
import type { PositiveHeadCacheOptions, StorageAdapter } from './adapter.js';
import type { StorageRetryOptions } from './resilience.js';
import {
  AwsS3Adapter,
  type AssumeRoleCredentials,
  type AssumeRoleFn,
  type S3ClientLike,
  type S3UploadFactory,
} from './aws-s3.js';
import { AzureBlobAdapter } from './azure-blob.js';
import { CloudflareR2Adapter } from './cloudflare-r2.js';

export interface StorageAdapterFactoryDeps {
  masterEncryptionKey: string;
  /** Optional override for AWS STS AssumeRole (testing / custom credential brokering) */
  stsAssumeRole?: AssumeRoleFn;
  /** Optional override for AWS S3 client construction (testing) */
  s3ClientFactory?: (creds: AssumeRoleCredentials, region: string) => S3ClientLike;
  /** Optional override for R2 S3-compatible client (testing) */
  r2Client?: S3ClientLike;
  /** Optional override for Azure ContainerClient (testing) */
  azureContainerClient?: ContainerClient;
  /** Optional override for multipart streaming uploads (testing) */
  uploadFactory?: S3UploadFactory;
  /** Optional clock override (testing) */
  nowFn?: () => number;
  /** Optional transient-error retry policy */
  retryOptions?: StorageRetryOptions;
  /** Optional bounded LRU cache config for immutable blob headObject checks */
  headCache?: false | PositiveHeadCacheOptions;
}

/**
 * Instantiates the appropriate BYOS StorageAdapter for a tenant's StorageConnection.
 *
 * - aws_s3: Short-lived STS AssumeRole with ExternalId (no static AWS keys stored).
 * - cloudflare_r2: AES-256-GCM credentials decrypted in memory only.
 * - azure_blob: AES-256-GCM credentials decrypted in memory only.
 */
export function createStorageAdapter(
  connection: StorageConnection,
  deps: StorageAdapterFactoryDeps,
): StorageAdapter {
  switch (connection.provider) {
    case 'aws_s3': {
      if (!connection.awsRoleArn) {
        throw new Error('AWS S3 connection is missing required awsRoleArn');
      }
      if (!connection.awsExternalId) {
        throw new Error('AWS S3 connection is missing required awsExternalId');
      }
      return new AwsS3Adapter({
        bucketName: connection.bucketName,
        region: connection.region ?? 'us-east-1',
        prefix: connection.prefix,
        roleArn: connection.awsRoleArn,
        externalId: connection.awsExternalId,
        stsAssumeRole: deps.stsAssumeRole,
        s3ClientFactory: deps.s3ClientFactory,
        uploadFactory: deps.uploadFactory,
        nowFn: deps.nowFn,
        retryOptions: deps.retryOptions,
        headCache: deps.headCache,
      });
    }

    case 'cloudflare_r2': {
      if (!connection.encryptedSecretBlob) {
        throw new Error('Cloudflare R2 connection is missing required encryptedSecretBlob');
      }
      return CloudflareR2Adapter.fromEncryptedSecret({
        bucketName: connection.bucketName,
        prefix: connection.prefix,
        encryptedSecretBlob: connection.encryptedSecretBlob,
        masterEncryptionKey: deps.masterEncryptionKey,
        s3Client: deps.r2Client,
        uploadFactory: deps.uploadFactory,
        retryOptions: deps.retryOptions,
        headCache: deps.headCache,
      });
    }

    case 'azure_blob': {
      if (!connection.encryptedSecretBlob) {
        throw new Error('Azure Blob connection is missing required encryptedSecretBlob');
      }
      return AzureBlobAdapter.fromEncryptedSecret({
        bucketName: connection.bucketName,
        prefix: connection.prefix,
        encryptedSecretBlob: connection.encryptedSecretBlob,
        masterEncryptionKey: deps.masterEncryptionKey,
        containerClient: deps.azureContainerClient,
        retryOptions: deps.retryOptions,
        headCache: deps.headCache,
      });
    }

    default: {
      const exhaustive: never = connection.provider;
      throw new Error(`Unsupported storage provider: ${String(exhaustive)}`);
    }
  }
}
