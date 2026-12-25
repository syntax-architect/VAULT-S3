import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  GetBucketEncryptionCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import type { ContainerClient } from '@azure/storage-blob';
import { encryptSecret, sha256Hex, type StorageConnection } from '@vaults3/shared';
import {
  AwsS3Adapter,
  AzureBlobAdapter,
  blobKey,
  BoundedLruCache,
  buildR2Endpoint,
  CloudflareR2Adapter,
  createStorageAdapter,
  generateRecoveryReadme,
  getObjectVerified,
  healthcheckKey,
  isImmutableBlobKey,
  manifestKey,
  MemoryStorageAdapter,
  metadataKey,
  normalizePrefix,
  projectFileKey,
  readmeKey,
  sanitizeStorageError,
  SingleFlight,
  snapshotDir,
  streamToBuffer,
  STS_REFRESH_BUFFER_MS,
  STS_SESSION_DURATION_SECONDS,
  verifyBufferSha256,
  withStorageRetry,
  type AssumeRoleCredentials,
  type S3ClientLike,
} from '../src/storage/index.js';

const TEST_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_ROLE_ARN = 'arn:aws:iam::123456789012:role/VaultS3-JiraBackupRole';
const TEST_EXTERNAL_ID = 'vs3_abcdefghijklmnopqrstuvwxyz0123456789ABCDEF';
const TEST_SHA256 = sha256Hex('vaults3-sample-attachment');

describe('storage/layout', () => {
  it('normalizes prefixes safely', () => {
    expect(normalizePrefix('')).toBe('');
    expect(normalizePrefix('/')).toBe('');
    expect(normalizePrefix('vaults3-jira')).toBe('vaults3-jira/');
    expect(normalizePrefix('/vaults3-jira/')).toBe('vaults3-jira/');
    expect(normalizePrefix('///org//jira-backups//')).toBe('org/jira-backups/');
    expect(() => normalizePrefix('vaults3/../evil')).toThrow(/Invalid storage prefix segment/);
    expect(() => normalizePrefix('./local')).toThrow(/Invalid storage prefix segment/);
  });

  it('builds portable keys matching project.md section 7.2', () => {
    expect(readmeKey('/vaults3-jira')).toBe('vaults3-jira/README.txt');
    expect(readmeKey('')).toBe('README.txt');
    expect(healthcheckKey('vaults3-jira')).toBe('vaults3-jira/_vaults3_healthcheck.json');

    expect(blobKey('vaults3-jira', TEST_SHA256)).toBe(
      `vaults3-jira/blobs/sha256/${TEST_SHA256.slice(0, 2)}/${TEST_SHA256}`,
    );
    expect(blobKey('vaults3-jira/', TEST_SHA256.toUpperCase())).toBe(
      `vaults3-jira/blobs/sha256/${TEST_SHA256.slice(0, 2)}/${TEST_SHA256}`,
    );
    expect(() => blobKey('vaults3-jira/', 'not-a-sha256')).toThrow(/Invalid SHA-256/);

    const dir = snapshotDir('vaults3-jira', '2027-04-01T02:00:00.000Z', 'run-abc123');
    expect(dir).toBe('vaults3-jira/snapshots/2027-04-01T02-00-00Z_run-abc123/');
    expect(manifestKey(dir)).toBe(`${dir}manifest.json`);
    expect(metadataKey(dir, 'projects.json')).toBe(`${dir}metadata/projects.json`);
    expect(metadataKey(dir, 'boards_sprints.json')).toBe(`${dir}metadata/boards_sprints.json`);
    expect(projectFileKey(dir, 'PROJ', 'issues.jsonl.gz')).toBe(
      `${dir}projects/PROJ/issues.jsonl.gz`,
    );
    expect(projectFileKey(dir, 'PROJ', 'attachments_index.json')).toBe(
      `${dir}projects/PROJ/attachments_index.json`,
    );
  });

  it('generates human-readable recovery README', () => {
    const readme = generateRecoveryReadme({
      cloudId: 'cloud-1234',
      siteUrl: 'https://acme.atlassian.net',
      generatedAt: '2027-04-01T02:00:00Z',
      prefix: 'vaults3-jira',
    });

    expect(readme).toContain('https://acme.atlassian.net');
    expect(readme).toContain('cloud-1234');
    expect(readme).toContain('vaults3-jira/');
    expect(readme).toContain('blobs/');
    expect(readme).toContain('issues.jsonl.gz');
    expect(readme).toContain('attachments_index.json');
    expect(readme).toContain('gunzip -c issues.jsonl.gz');
    expect(readme).toContain('Zero Vendor Lock-In');
  });
});

describe('MemoryStorageAdapter', () => {
  it('supports put/head/get/stream/list and tracks bytesWritten', async () => {
    const adapter = new MemoryStorageAdapter({ prefix: 'backups/' });

    const missing = await adapter.headObject('backups/missing.txt');
    expect(missing).toEqual({ exists: false });

    const put1 = await adapter.putObject('backups/a.txt', 'hello world', 'text/plain');
    expect(put1.bytesWritten).toBe(11);
    expect(put1.etag).toBeTruthy();

    const streamBody = Readable.from([Buffer.from('stream '), Buffer.from('payload')]);
    const put2 = await adapter.putObject('backups/sub/b.bin', streamBody, 'application/octet-stream');
    expect(put2.bytesWritten).toBe(14);
    expect(adapter.totalBytesWritten).toBe(25);
    expect(adapter.getStoredCount()).toBe(2);

    const head = await adapter.headObject('backups/a.txt');
    expect(head.exists).toBe(true);
    expect(head.contentLength).toBe(11);

    const buf = await adapter.getObject('backups/a.txt');
    expect(buf.toString('utf8')).toBe('hello world');

    const readStream = await adapter.getObjectStream('backups/sub/b.bin');
    const streamed = await streamToBuffer(readStream);
    expect(streamed.toString('utf8')).toBe('stream payload');

    expect(await adapter.listKeys('backups/')).toEqual(['backups/a.txt', 'backups/sub/b.bin']);
    expect(await adapter.listKeys('backups/sub/')).toEqual(['backups/sub/b.bin']);
    await expect(adapter.getObject('backups/nope.txt')).rejects.toThrow(/NoSuchKey/);
  });

  it('verifies connection posture accurately', async () => {
    const ok = new MemoryStorageAdapter({ encryptionEnabled: true, versioningEnabled: true });
    const okRes = await ok.verifyConnection();
    expect(okRes).toEqual({
      encryptionVerified: true,
      versioningVerified: true,
      writeVerified: true,
      noDeleteConfirmed: true,
    });
    expect(ok.hasKey('vaults3-jira/_vaults3_healthcheck.json')).toBe(true);

    const degraded = new MemoryStorageAdapter({
      encryptionEnabled: false,
      versioningEnabled: false,
      allowWrite: false,
    });
    const degradedRes = await degraded.verifyConnection();
    expect(degradedRes.encryptionVerified).toBe(false);
    expect(degradedRes.versioningVerified).toBe(false);
    expect(degradedRes.writeVerified).toBe(false);
    expect(degradedRes.noDeleteConfirmed).toBe(true);
    expect(degradedRes.error).toContain('AccessDenied');
  });
});

describe('AwsS3Adapter', () => {
  it('validates role ARN and ExternalId requirements', () => {
    expect(
      () =>
        new AwsS3Adapter({
          bucketName: 'my-bucket',
          region: 'us-east-1',
          roleArn: 'arn:aws:iam::123456789012:user/root-user',
          externalId: TEST_EXTERNAL_ID,
        }),
    ).toThrow(/Invalid AWS IAM Role ARN/);

    expect(
      () =>
        new AwsS3Adapter({
          bucketName: 'my-bucket',
          region: 'us-east-1',
          roleArn: TEST_ROLE_ARN,
          externalId: '   ',
        }),
    ).toThrow(/ExternalId is required/);
  });

  it('caches STS AssumeRole credentials with 5-minute refresh buffer and deduplicates concurrent refreshes', async () => {
    let now = Date.UTC(2027, 3, 1, 2, 0, 0);
    let assumeCalls = 0;

    const stsAssumeRole = vi.fn(async ({ durationSeconds, roleArn, externalId }) => {
      assumeCalls += 1;
      expect(durationSeconds).toBe(STS_SESSION_DURATION_SECONDS);
      expect(roleArn).toBe(TEST_ROLE_ARN);
      expect(externalId).toBe(TEST_EXTERNAL_ID);
      await new Promise((r) => setTimeout(r, 15));
      return {
        accessKeyId: `ASIA_TEST_${assumeCalls}`,
        secretAccessKey: `secret_${assumeCalls}`,
        sessionToken: `token_${assumeCalls}`,
        expiration: new Date(now + STS_SESSION_DURATION_SECONDS * 1000),
      } satisfies AssumeRoleCredentials;
    });

    const mockS3: S3ClientLike = {
      send: vi.fn(async (cmd) => {
        if (cmd instanceof HeadObjectCommand) {
          return { ContentLength: 42, ETag: '"abc"' };
        }
        return {};
      }),
    };

    const adapter = new AwsS3Adapter({
      bucketName: 'acme-jira-backups',
      region: 'us-east-1',
      roleArn: TEST_ROLE_ARN,
      externalId: TEST_EXTERNAL_ID,
      stsAssumeRole,
      s3ClientFactory: () => mockS3,
      nowFn: () => now,
    });

    // Concurrent calls should share a single AssumeRole request
    await Promise.all([
      adapter.headObject('a'),
      adapter.headObject('b'),
      adapter.headObject('c'),
    ]);
    expect(assumeCalls).toBe(1);

    // Still outside 5-minute refresh buffer -> cached credentials reused
    now += STS_SESSION_DURATION_SECONDS * 1000 - STS_REFRESH_BUFFER_MS - 10_000;
    await adapter.headObject('d');
    expect(assumeCalls).toBe(1);

    // Inside 5-minute refresh buffer -> triggers refresh
    now += 20_000;
    await adapter.headObject('e');
    expect(assumeCalls).toBe(2);
  });

  it('verifies encryption, versioning, write+head probe, and no-delete posture', async () => {
    const sentCommands: unknown[] = [];
    const mockS3: S3ClientLike = {
      send: vi.fn(async (cmd) => {
        sentCommands.push(cmd);
        if (cmd instanceof GetBucketEncryptionCommand) {
          return {
            ServerSideEncryptionConfiguration: {
              Rules: [{ ApplyServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }],
            },
          };
        }
        if (cmd instanceof GetBucketVersioningCommand) {
          return { Status: 'Enabled' };
        }
        if (cmd instanceof PutObjectCommand) {
          return { ETag: '"probe-etag"' };
        }
        if (cmd instanceof HeadObjectCommand) {
          return { ContentLength: 100, ETag: '"probe-etag"' };
        }
        throw new Error(`Unexpected command: ${String(cmd)}`);
      }),
    };

    const adapter = new AwsS3Adapter({
      bucketName: 'acme-jira-backups',
      region: 'eu-west-1',
      prefix: 'jira/',
      roleArn: TEST_ROLE_ARN,
      externalId: TEST_EXTERNAL_ID,
      stsAssumeRole: async () => ({
        accessKeyId: 'ASIA1234567890EXAMPLE',
        secretAccessKey: 'dummy',
        sessionToken: 'dummy',
        expiration: new Date(Date.now() + 3600_000),
      }),
      s3ClientFactory: () => mockS3,
    });

    const result = await adapter.verifyConnection();
    expect(result).toMatchObject({
      encryptionVerified: true,
      encryptionAlgorithm: 'AES256',
      versioningVerified: true,
      writeVerified: true,
      noDeleteConfirmed: true,
    });

    const putCmd = sentCommands.find((c) => c instanceof PutObjectCommand) as PutObjectCommand;
    expect(putCmd.input.Key).toBe('jira/_vaults3_healthcheck.json');
    expect(putCmd.input.Bucket).toBe('acme-jira-backups');
  });

  it('streams uploads via uploadFactory, reads streams, paginates listKeys, and sanitizes errors', async () => {
    let uploadCalled = false;
    let listCallCount = 0;

    const mockS3: S3ClientLike = {
      send: vi.fn(async (cmd) => {
        if (cmd instanceof ListObjectsV2Command) {
          listCallCount += 1;
          if (listCallCount === 1) {
            return {
              Contents: [{ Key: 'jira/a.json' }],
              IsTruncated: true,
              NextContinuationToken: 'tok-1',
            };
          }
          return {
            Contents: [{ Key: 'jira/b.json' }],
            IsTruncated: false,
          };
        }
        if (cmd instanceof GetObjectCommand) {
          return { Body: Readable.from([Buffer.from('ok')]) };
        }
        if (cmd instanceof HeadObjectCommand) {
          const err = new Error('NotFound') as Error & { $metadata: { httpStatusCode: number } };
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return {};
      }),
    };

    const adapter = new AwsS3Adapter({
      bucketName: 'acme-jira-backups',
      region: 'us-east-1',
      roleArn: TEST_ROLE_ARN,
      externalId: TEST_EXTERNAL_ID,
      stsAssumeRole: async () => ({
        accessKeyId: 'ASIA1234567890EXAMPLE',
        secretAccessKey: 'dummy',
        sessionToken: 'dummy',
        expiration: new Date(Date.now() + 3600_000),
      }),
      s3ClientFactory: () => mockS3,
      uploadFactory: async ({ body }) => {
        uploadCalled = true;
        const consumed = await streamToBuffer(body as Readable);
        expect(consumed.toString('utf8')).toBe('chunk1chunk2');
        return { ETag: '"mp-etag"' };
      },
    });

    const uploadRes = await adapter.putObject(
      'jira/blobs/sha256/ab/test',
      Readable.from(['chunk1', 'chunk2']),
      'application/octet-stream',
    );
    expect(uploadCalled).toBe(true);
    expect(uploadRes).toEqual({ etag: '"mp-etag"', bytesWritten: 12 });

    expect(await adapter.headObject('jira/missing')).toEqual({ exists: false });
    expect((await adapter.getObject('jira/a.json')).toString('utf8')).toBe('ok');
    expect(await adapter.listKeys('jira/')).toEqual(['jira/a.json', 'jira/b.json']);

    expect(
      sanitizeStorageError(
        `Access denied for AKIAIOSFODNN7EXAMPLE with ${TEST_EXTERNAL_ID} and ?sig=supersecret&foo=bar`,
      ),
    ).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(sanitizeStorageError(TEST_EXTERNAL_ID)).toBe('[REDACTED_EXTERNAL_ID]');
  });

  it('aborts listKeys when S3 repeats a ContinuationToken', async () => {
    const mockS3: S3ClientLike = {
      send: vi.fn(async () => ({
        Contents: [{ Key: 'jira/a.json' }],
        IsTruncated: true,
        NextContinuationToken: 'stuck-token',
      })),
    };

    const adapter = new AwsS3Adapter({
      bucketName: 'acme-jira-backups',
      region: 'us-east-1',
      roleArn: TEST_ROLE_ARN,
      externalId: TEST_EXTERNAL_ID,
      stsAssumeRole: async () => ({
        accessKeyId: 'ASIA1234567890EXAMPLE',
        secretAccessKey: 'dummy',
        sessionToken: 'dummy',
        expiration: new Date(Date.now() + 3600_000),
      }),
      s3ClientFactory: () => mockS3,
    });

    await expect(adapter.listKeys('jira/')).rejects.toThrow(/repeated ContinuationToken/);
  });
});

describe('CloudflareR2Adapter', () => {
  it('builds the R2 S3-compatible endpoint and sets region to auto', () => {
    expect(buildR2Endpoint('abc123def456')).toBe('https://abc123def456.r2.cloudflarestorage.com');
    expect(() => buildR2Endpoint('bad/id')).toThrow(/Invalid Cloudflare R2 accountId/);

    const encrypted = encryptSecret(
      JSON.stringify({
        accountId: 'cfaccount123456',
        accessKeyId: 'r2-access-key',
        secretAccessKey: 'r2-secret-key',
      }),
      TEST_MASTER_KEY,
    );

    const mockS3: S3ClientLike = {
      send: vi.fn(async (cmd) => {
        if (cmd instanceof PutObjectCommand) {
          return { ETag: '"r2-etag"' };
        }
        if (cmd instanceof HeadObjectCommand) {
          return { ContentLength: 10, ETag: '"r2-etag"' };
        }
        return {};
      }),
    };

    const adapter = CloudflareR2Adapter.fromEncryptedSecret({
      bucketName: 'r2-jira-bucket',
      prefix: 'vaults3/',
      encryptedSecretBlob: encrypted,
      masterEncryptionKey: TEST_MASTER_KEY,
      s3Client: mockS3,
    });

    expect(adapter.provider).toBe('cloudflare_r2');
    expect(adapter.region).toBe('auto');
    expect(adapter.endpoint).toBe('https://cfaccount123456.r2.cloudflarestorage.com');
  });

  it('verifies R2 connectivity with non-destructive probe', async () => {
    const mockS3: S3ClientLike = {
      send: vi.fn(async (cmd) => {
        if (cmd instanceof PutObjectCommand) {
          return { ETag: '"r2-probe"' };
        }
        if (cmd instanceof HeadObjectCommand) {
          return { ContentLength: 88, ETag: '"r2-probe"' };
        }
        return {};
      }),
    };

    const adapter = new CloudflareR2Adapter({
      bucketName: 'r2-jira-bucket',
      accountId: 'cfaccount123456',
      accessKeyId: 'r2-key',
      secretAccessKey: 'r2-secret',
      s3Client: mockS3,
    });

    const result = await adapter.verifyConnection();
    expect(result).toEqual({
      encryptionVerified: true,
      versioningVerified: false,
      writeVerified: true,
      noDeleteConfirmed: true,
    });
  });
});

describe('AzureBlobAdapter', () => {
  it('supports connection string, SAS token, and account key auth modes', () => {
    const connEncrypted = encryptSecret(
      JSON.stringify({
        connectionString:
          'DefaultEndpointsProtocol=https;AccountName=devstoreaccount1;AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;EndpointSuffix=core.windows.net',
      }),
      TEST_MASTER_KEY,
    );
    const connAdapter = AzureBlobAdapter.fromEncryptedSecret({
      bucketName: 'jira-backups',
      encryptedSecretBlob: connEncrypted,
      masterEncryptionKey: TEST_MASTER_KEY,
    });
    expect(connAdapter.authMode).toBe('connection_string');

    const sasAdapter = new AzureBlobAdapter({
      bucketName: 'jira-backups',
      credentials: {
        accountName: 'acmejira',
        sasToken: 'sv=2024-05-04&ss=b&srt=sco&sp=rwl',
      },
    });
    expect(sasAdapter.authMode).toBe('sas');

    const keyAdapter = new AzureBlobAdapter({
      bucketName: 'jira-backups',
      credentials: {
        accountName: 'acmejira',
        accountKey: Buffer.from('test-account-key').toString('base64'),
      },
    });
    expect(keyAdapter.authMode).toBe('account_key');
  });

  it('performs CRUD and verifyConnection via ContainerClient', async () => {
    const store = new Map<string, Buffer>();
    const fakeContainer = {
      getBlockBlobClient: (key: string) => ({
        getProperties: async () => {
          const data = store.get(key);
          if (!data) {
            const err = new Error('BlobNotFound') as Error & { code: string; statusCode: number };
            err.code = 'BlobNotFound';
            err.statusCode = 404;
            throw err;
          }
          return { contentLength: data.length, etag: '"az-etag"' };
        },
        upload: async (buf: Buffer) => {
          store.set(key, Buffer.from(buf));
          return { etag: '"az-etag"' };
        },
        uploadStream: async (stream: Readable) => {
          const data = await streamToBuffer(stream);
          store.set(key, data);
          return { etag: '"az-stream-etag"' };
        },
        downloadToBuffer: async () => Buffer.from(store.get(key) ?? Buffer.alloc(0)),
        download: async () => ({
          readableStreamBody: Readable.from(store.get(key) ?? Buffer.alloc(0)),
        }),
      }),
      listBlobsFlat: async function* ({ prefix }: { prefix: string }) {
        for (const name of store.keys()) {
          if (name.startsWith(prefix)) {
            yield { name };
          }
        }
      },
    } as unknown as ContainerClient;

    const adapter = new AzureBlobAdapter({
      bucketName: 'jira-backups',
      prefix: 'vaults3/',
      credentials: { accountName: 'acmejira', sasToken: 'sv=2024-05-04' },
      containerClient: fakeContainer,
    });

    const verify = await adapter.verifyConnection();
    expect(verify).toEqual({
      encryptionVerified: true,
      versioningVerified: false,
      writeVerified: true,
      noDeleteConfirmed: true,
    });

    const putStream = await adapter.putObject(
      'vaults3/stream.txt',
      Readable.from([Buffer.from('azure-stream')]),
      'text/plain',
    );
    expect(putStream.bytesWritten).toBe(12);
    expect((await adapter.getObject('vaults3/stream.txt')).toString('utf8')).toBe('azure-stream');
    expect(await adapter.listKeys('vaults3/')).toContain('vaults3/stream.txt');
  });
});

describe('createStorageAdapter factory', () => {
  const baseConn: StorageConnection = {
    id: 'conn-1',
    tenantId: 'tenant-1',
    provider: 'aws_s3',
    bucketName: 'acme-bucket',
    region: 'us-west-2',
    prefix: 'vaults3-jira/',
    awsRoleArn: TEST_ROLE_ARN,
    awsExternalId: TEST_EXTERNAL_ID,
    encryptedSecretBlob: null,
    encryptionVerified: true,
    versioningVerified: true,
    lastVerifiedAt: null,
    createdAt: '2027-04-01T00:00:00Z',
  };

  it('constructs AWS S3, Cloudflare R2, and Azure Blob adapters', () => {
    const s3 = createStorageAdapter(baseConn, { masterEncryptionKey: TEST_MASTER_KEY });
    expect(s3).toBeInstanceOf(AwsS3Adapter);

    const r2 = createStorageAdapter(
      {
        ...baseConn,
        provider: 'cloudflare_r2',
        awsRoleArn: null,
        encryptedSecretBlob: encryptSecret(
          JSON.stringify({
            accountId: 'cfaccount123456',
            accessKeyId: 'k',
            secretAccessKey: 's',
          }),
          TEST_MASTER_KEY,
        ),
      },
      { masterEncryptionKey: TEST_MASTER_KEY },
    );
    expect(r2).toBeInstanceOf(CloudflareR2Adapter);

    const azure = createStorageAdapter(
      {
        ...baseConn,
        provider: 'azure_blob',
        awsRoleArn: null,
        encryptedSecretBlob: encryptSecret(
          JSON.stringify({ accountName: 'acmejira', sasToken: 'sv=2024-05-04' }),
          TEST_MASTER_KEY,
        ),
      },
      { masterEncryptionKey: TEST_MASTER_KEY },
    );
    expect(azure).toBeInstanceOf(AzureBlobAdapter);
  });
});

describe('storage/resilience (v3)', () => {
  it('retries transient 503, SlowDown, and ECONNRESET failures with backoff and succeeds', async () => {
    const delays: number[] = [];
    const errors = [
      Object.assign(new Error('Service Unavailable'), { $metadata: { httpStatusCode: 503 } }),
      Object.assign(new Error('Please reduce request rate'), { name: 'SlowDown' }),
      Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' }),
    ];

    let attempts = 0;
    const result = await withStorageRetry(
      async () => {
        attempts += 1;
        if (attempts <= errors.length) {
          throw errors[attempts - 1];
        }
        return 'ok';
      },
      {
        maxRetries: 3,
        baseDelayMs: 10,
        maxDelayMs: 100,
        randomFn: () => 0.5,
        sleepFn: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(result).toBe('ok');
    expect(attempts).toBe(4);
    expect(delays).toEqual([8, 15, 30]);
  });

  it('fails fast on permanent errors (403/AccessDenied/NoSuchKey) and AbortSignal', async () => {
    let accessAttempts = 0;
    await expect(
      withStorageRetry(
        async () => {
          accessAttempts += 1;
          throw Object.assign(new Error('Access denied'), {
            name: 'AccessDenied',
            $metadata: { httpStatusCode: 403 },
          });
        },
        { maxRetries: 4, sleepFn: async () => {} },
      ),
    ).rejects.toThrow(/Access denied/);
    expect(accessAttempts).toBe(1);

    const controller = new AbortController();
    controller.abort();
    let abortedAttempts = 0;
    await expect(
      withStorageRetry(
        async () => {
          abortedAttempts += 1;
          return 'never';
        },
        { maxRetries: 3, signal: controller.signal },
      ),
    ).rejects.toThrow(/abort/i);
    expect(abortedAttempts).toBe(0);
  });

  it('evicts oldest LRU entry at capacity and expires entries by TTL', () => {
    let now = 1000;
    const cache = new BoundedLruCache<string, boolean>({
      maxEntries: 2,
      ttlMs: 500,
      nowFn: () => now,
    });

    cache.set('a', true);
    cache.set('b', true);
    expect(cache.size).toBe(2);

    // Touch 'a' so 'b' becomes the least recently used
    expect(cache.get('a')).toBe(true);
    cache.set('c', true);
    expect(cache.has('b')).toBe(false);
    expect(cache.has('a')).toBe(true);
    expect(cache.has('c')).toBe(true);

    // Advance past TTL -> entries expire
    now += 600;
    expect(cache.get('a')).toBeUndefined();
    expect(cache.has('c')).toBe(false);
    expect(cache.size).toBe(0);
  });

  it('verifies buffer SHA-256 and throws Sha256MismatchError on tampering', async () => {
    const adapter = new MemoryStorageAdapter();
    const key = blobKey('vaults3-jira/', TEST_SHA256);
    const cleanPayload = Buffer.from('vaults3-sample-attachment');
    expect(verifyBufferSha256(cleanPayload, TEST_SHA256)).toBe(true);
    expect(verifyBufferSha256(Buffer.from('tampered'), TEST_SHA256)).toBe(false);

    await adapter.putObject(key, cleanPayload, 'application/octet-stream');
    const verified = await getObjectVerified(adapter, key, TEST_SHA256);
    expect(verified.equals(cleanPayload)).toBe(true);

    // Overwrite with tampered bytes -> integrity check must reject
    await adapter.putObject(key, Buffer.from('corrupted-bytes'), 'application/octet-stream');
    await expect(getObjectVerified(adapter, key, TEST_SHA256)).rejects.toThrow(
      /SHA-256 integrity mismatch/,
    );
  });

  it('caches positive immutable blob headObject checks and coalesces concurrent requests', async () => {
    const immutableKey = blobKey('vaults3-jira/', TEST_SHA256);
    expect(isImmutableBlobKey(immutableKey)).toBe(true);
    expect(isImmutableBlobKey('vaults3-jira/snapshots/x/manifest.json')).toBe(false);

    const sf = new SingleFlight();
    let sfRuns = 0;
    const sfRes = await Promise.all([
      sf.run('k', async () => {
        sfRuns += 1;
        await new Promise((r) => setTimeout(r, 10));
        return 'shared';
      }),
      sf.run('k', async () => {
        sfRuns += 1;
        return 'other';
      }),
    ]);
    expect(sfRuns).toBe(1);
    expect(sfRes).toEqual(['shared', 'shared']);

    let headCalls = 0;
    const mockS3: S3ClientLike = {
      send: vi.fn(async (cmd) => {
        if (cmd instanceof HeadObjectCommand) {
          headCalls += 1;
          await new Promise((r) => setTimeout(r, 10));
          return { ContentLength: 25, ETag: '"blob-etag"' };
        }
        return {};
      }),
    };

    const adapter = new AwsS3Adapter({
      bucketName: 'acme-jira-backups',
      region: 'us-east-1',
      roleArn: TEST_ROLE_ARN,
      externalId: TEST_EXTERNAL_ID,
      stsAssumeRole: async () => ({
        accessKeyId: 'ASIA1234567890EXAMPLE',
        secretAccessKey: 'dummy',
        sessionToken: 'dummy',
        expiration: new Date(Date.now() + 3600_000),
      }),
      s3ClientFactory: () => mockS3,
    });

    // Two concurrent HEAD calls coalesce into 1 S3 HEAD request
    const [h1, h2] = await Promise.all([
      adapter.headObject(immutableKey),
      adapter.headObject(immutableKey),
    ]);
    expect(h1).toEqual({ exists: true, contentLength: 25, etag: '"blob-etag"' });
    expect(h2).toEqual(h1);
    expect(headCalls).toBe(1);

    // Subsequent HEAD call hits bounded LRU cache -> still 1 S3 HEAD request
    const h3 = await adapter.headObject(immutableKey);
    expect(h3.exists).toBe(true);
    expect(headCalls).toBe(1);

    // Mutable metadata keys are NOT cached across calls
    await adapter.headObject('vaults3-jira/snapshots/x/manifest.json');
    await adapter.headObject('vaults3-jira/snapshots/x/manifest.json');
    expect(headCalls).toBe(3);
  });
});

describe('Zero DeleteObject compliance invariant', () => {
  it('contains zero DeleteObject imports, commands, or calls in src/storage/', () => {
    const currentDir = dirname(fileURLToPath(import.meta.url));
    const storageDir = join(currentDir, '..', 'src', 'storage');
    const files = readdirSync(storageDir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(8);

    const forbidden = new RegExp(`Delete${'Object'}|delete${'Object'}|delete${'Blob'}`, 'g');
    for (const file of files) {
      const content = readFileSync(join(storageDir, file), 'utf8');
      expect(content, `Forbidden delete reference found in ${file}`).not.toMatch(forbidden);
    }
  });
});
