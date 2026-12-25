import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

const EXTERNAL_ID_PREFIX = 'vs3_';
const GCM_IV_LENGTH = 12;
const GCM_TAG_LENGTH = 16;
const AES_256_KEY_LENGTH = 32;
const AWS_REGION_RE = /^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/;
const SAFE_EXTERNAL_ID_RE = /^[A-Za-z0-9._=-]{16,256}$/;
const SAFE_BUCKET_NAME_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/**
 * Checks whether a 32-byte master key is obviously weak (e.g. all zeros or single repeated byte).
 */
export function isWeakMasterKey(masterKeyHexOrBase64: string): boolean {
  const key = parseMasterKey(masterKeyHexOrBase64);
  const first = key[0];
  let allSame = true;
  for (let i = 1; i < key.byteLength; i += 1) {
    if (key[i] !== first) {
      allSame = false;
      break;
    }
  }
  return allSame;
}

/**
 * Generates a cryptographically random URL-safe ExternalId for AWS STS AssumeRole,
 * prefixed with "vs3_" (32 random bytes encoded as base64url).
 */
export function generateExternalId(): string {
  return `${EXTERNAL_ID_PREFIX}${randomBytes(32).toString('base64url')}`;
}

/**
 * Computes the lowercase hexadecimal SHA-256 digest of a UTF-8 string or Buffer.
 */
export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export interface Sha256TransformResult {
  stream: Transform;
  readonly digest: string;
  getDigest: () => string;
  getBytesHashed: () => number;
}

/**
 * Creates a pass-through Transform stream that computes a SHA-256 hex digest
 * as bytes flow through it (zero buffering of full attachment payloads).
 */
export function createSha256Stream(): Sha256TransformResult {
  const hash = createHash('sha256');
  let finalizedDigest: string | null = null;
  let bytesHashed = 0;

  const stream = new Transform({
    transform(chunk: Buffer | Uint8Array | string, encoding: BufferEncoding, callback: TransformCallback) {
      let buf: Buffer;
      if (Buffer.isBuffer(chunk)) {
        buf = chunk;
      } else if (typeof chunk === 'string') {
        buf = Buffer.from(chunk, encoding);
      } else {
        buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      }
      hash.update(buf);
      bytesHashed += buf.byteLength;
      callback(null, buf);
    },
    flush(callback: TransformCallback) {
      if (finalizedDigest === null) {
        finalizedDigest = hash.digest('hex');
      }
      callback();
    },
  });

  const getDigest = (): string => {
    if (finalizedDigest === null) {
      finalizedDigest = hash.digest('hex');
    }
    return finalizedDigest;
  };

  return {
    stream,
    get digest() {
      return getDigest();
    },
    getDigest,
    getBytesHashed: () => bytesHashed,
  };
}

/**
 * Parses a 32-byte AES-256 master key supplied as either a 64-character hex string
 * or a base64-encoded 32-byte key.
 */
function parseMasterKey(masterKeyHexOrBase64: string): Buffer {
  const trimmed = masterKeyHexOrBase64.trim();
  if (!trimmed) {
    throw new Error('Master encryption key must not be empty');
  }

  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    key = Buffer.from(trimmed, 'hex');
  } else {
    key = Buffer.from(trimmed, 'base64');
  }

  if (key.byteLength !== AES_256_KEY_LENGTH) {
    throw new Error(
      `Master encryption key must decode to exactly ${AES_256_KEY_LENGTH} bytes (got ${key.byteLength})`
    );
  }
  return key;
}

/**
 * Encrypts a UTF-8 plaintext secret with AES-256-GCM.
 * Output binary format: [12-byte IV][16-byte Auth Tag][Ciphertext].
 * Optional `aad` (e.g., tenantId) binds ciphertext to a specific context.
 */
export function encryptSecret(plaintext: string, masterKeyHexOrBase64: string, aad?: string): Buffer {
  const key = parseMasterKey(masterKeyHexOrBase64);
  const iv = randomBytes(GCM_IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_LENGTH });
  if (aad !== undefined && aad.length > 0) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]);
}

/**
 * Decrypts a secret produced by encryptSecret().
 * Validates the 16-byte GCM authentication tag (and optional AAD) to detect tampering.
 */
export function decryptSecret(blob: Buffer, masterKeyHexOrBase64: string, aad?: string): string {
  if (!Buffer.isBuffer(blob) || blob.byteLength < GCM_IV_LENGTH + GCM_TAG_LENGTH) {
    throw new Error('Invalid encrypted secret blob: buffer is too short');
  }
  const key = parseMasterKey(masterKeyHexOrBase64);
  const iv = blob.subarray(0, GCM_IV_LENGTH);
  const authTag = blob.subarray(GCM_IV_LENGTH, GCM_IV_LENGTH + GCM_TAG_LENGTH);
  const ciphertext = blob.subarray(GCM_IV_LENGTH + GCM_TAG_LENGTH);

  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_LENGTH });
  if (aad !== undefined && aad.length > 0) {
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}

export interface CloudFormationLaunchUrlParams {
  templateUrl: string;
  externalId: string;
  vaultS3AwsAccountId: string;
  bucketName?: string;
  region?: string;
  retentionDays?: number;
}

/**
 * Builds a pre-filled 1-click AWS CloudFormation Quick-Create Console URL
 * for provisioning the VaultS3 Zero-Trust BYO-S3 bucket and IAM Role.
 */
export function buildCloudFormationLaunchUrl(params: CloudFormationLaunchUrlParams): string {
  const { templateUrl, externalId, vaultS3AwsAccountId, bucketName, region, retentionDays } = params;

  let parsedTemplateUrl: URL;
  try {
    parsedTemplateUrl = new URL(templateUrl);
  } catch {
    throw new Error('CloudFormation templateUrl must be a valid HTTPS URL');
  }
  if (parsedTemplateUrl.protocol !== 'https:' || parsedTemplateUrl.username || parsedTemplateUrl.password) {
    throw new Error('CloudFormation templateUrl must use HTTPS');
  }
  if (!externalId || !SAFE_EXTERNAL_ID_RE.test(externalId)) {
    throw new Error('externalId must be a URL-safe string of at least 16 characters');
  }
  if (!/^\d{12}$/.test(vaultS3AwsAccountId)) {
    throw new Error('vaultS3AwsAccountId must be a 12-digit AWS account ID');
  }

  const targetRegion = region?.trim() || 'us-east-1';
  if (!AWS_REGION_RE.test(targetRegion)) {
    throw new Error('Invalid AWS region format');
  }

  const query = new URLSearchParams();
  query.set('templateURL', parsedTemplateUrl.toString());
  query.set('stackName', 'VaultS3-JiraBackup');
  query.set('param_VaultS3AwsAccountId', vaultS3AwsAccountId);
  query.set('param_ExternalId', externalId);

  if (bucketName?.trim()) {
    const cleanedBucket = bucketName.trim();
    if (!SAFE_BUCKET_NAME_RE.test(cleanedBucket) || cleanedBucket.includes('..')) {
      throw new Error('Invalid S3 bucket name format');
    }
    query.set('param_BucketName', cleanedBucket);
  }
  if (retentionDays !== undefined) {
    if (!Number.isInteger(retentionDays) || retentionDays < 0 || retentionDays > 36500) {
      throw new Error('retentionDays must be an integer between 0 and 36500');
    }
    query.set('param_RetentionDays', String(retentionDays));
  }

  return `https://console.aws.amazon.com/cloudformation/home?region=${encodeURIComponent(targetRegion)}#/stacks/create/review?${query.toString()}`;
}
