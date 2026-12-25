import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  alertChannelCreateSchema,
  buildCloudFormationLaunchUrl,
  buildProjectScopedJql,
  clerkOrgIdSchema,
  clerkUserIdSchema,
  createSha256Stream,
  decryptSecret,
  encryptSecret,
  evaluateRoleChangeAllowed,
  generateExternalId,
  getPermissionsForRole,
  hasPermission,
  isSafeBoundedJql,
  memberRoleUpdateSchema,
  memberStatusUpdateSchema,
  normalizeClerkOrgRole,
  restoreDryRunRequestSchema,
  restoreExecuteRequestSchema,
  scheduleUpdateSchema,
  sha256Hex,
  storageConnectSchema,
  tenantOnboardingSchema,
  validateSafeJql,
} from '../src/index.js';

describe('@vaults3/shared crypto helpers', () => {
  const hexKey = randomBytes(32).toString('hex');
  const b64Key = Buffer.from(hexKey, 'hex').toString('base64');

  it('generates unique URL-safe ExternalIds prefixed with vs3_', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const id = generateExternalId();
      expect(id.startsWith('vs3_')).toBe(true);
      expect(id.length).toBeGreaterThanOrEqual(47);
      expect(/^[A-Za-z0-9_-]+$/.test(id)).toBe(true);
      ids.add(id);
    }
    expect(ids.size).toBe(100);
  });

  it('computes SHA-256 hex digests consistently for strings and buffers', () => {
    const expected = sha256Hex('vaults3-integrity-check');
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex(Buffer.from('vaults3-integrity-check', 'utf8'))).toBe(expected);
  });

  it('streams chunks through createSha256Stream without altering payload bytes', async () => {
    const payload = Buffer.from('chunk-1|chunk-2|chunk-3-binary-attachment-data');
    const hasher = createSha256Stream();
    const collected: Buffer[] = [];

    const source = Readable.from([payload.subarray(0, 10), payload.subarray(10, 24), payload.subarray(24)]);
    await new Promise<void>((resolve, reject) => {
      source
        .pipe(hasher.stream)
        .on('data', (chunk: Buffer) => collected.push(chunk))
        .on('end', () => resolve())
        .on('error', reject);
    });

    expect(Buffer.concat(collected).equals(payload)).toBe(true);
    expect(hasher.digest).toBe(sha256Hex(payload));
    expect(hasher.getDigest()).toBe(sha256Hex(payload));
    expect(hasher.getBytesHashed()).toBe(payload.byteLength);
  });

  it('round-trips AES-256-GCM secrets with both hex and base64 master keys', () => {
    const secret = JSON.stringify({ accessKeyId: 'r2-key', secretAccessKey: 'super-secret-value' });
    const blobHex = encryptSecret(secret, hexKey);
    expect(blobHex.byteLength).toBeGreaterThan(28);
    expect(decryptSecret(blobHex, hexKey)).toBe(secret);
    expect(decryptSecret(blobHex, b64Key)).toBe(secret);

    const blobB64 = encryptSecret(secret, b64Key);
    expect(decryptSecret(blobB64, hexKey)).toBe(secret);
  });

  it('detects tampered ciphertext, IV, auth tag, and wrong key', () => {
    const blob = encryptSecret('top-secret-webhook-url', hexKey);

    const tamperedCipher = Buffer.from(blob);
    tamperedCipher[tamperedCipher.byteLength - 1] ^= 0xff;
    expect(() => decryptSecret(tamperedCipher, hexKey)).toThrow();

    const tamperedTag = Buffer.from(blob);
    tamperedTag[15] ^= 0x01;
    expect(() => decryptSecret(tamperedTag, hexKey)).toThrow();

    const tamperedIv = Buffer.from(blob);
    tamperedIv[0] ^= 0x01;
    expect(() => decryptSecret(tamperedIv, hexKey)).toThrow();

    const wrongKey = randomBytes(32).toString('hex');
    expect(() => decryptSecret(blob, wrongKey)).toThrow();

    expect(() => decryptSecret(Buffer.alloc(10), hexKey)).toThrow(/too short/i);
  });

  it('builds valid pre-filled CloudFormation Launch URLs', () => {
    const externalId = generateExternalId();
    const url = buildCloudFormationLaunchUrl({
      templateUrl: 'https://vaults3-public.s3.amazonaws.com/vaults3-byos-s3.yaml',
      externalId,
      vaultS3AwsAccountId: '123456789012',
      bucketName: 'acme-jira-backups',
      region: 'eu-central-1',
      retentionDays: 365,
    });

    expect(url).toContain('https://console.aws.amazon.com/cloudformation/home?region=eu-central-1#/stacks/create/review?');
    expect(url).toContain(`param_ExternalId=${encodeURIComponent(externalId)}`);
    expect(url).toContain('param_VaultS3AwsAccountId=123456789012');
    expect(url).toContain('param_BucketName=acme-jira-backups');
    expect(url).toContain('param_RetentionDays=365');

    expect(() =>
      buildCloudFormationLaunchUrl({
        templateUrl: 'http://insecure.example.com/tpl.yaml',
        externalId,
        vaultS3AwsAccountId: '123456789012',
      })
    ).toThrow(/HTTPS/i);

    expect(() =>
      buildCloudFormationLaunchUrl({
        templateUrl: 'https://vaults3-public.s3.amazonaws.com/tpl.yaml',
        externalId,
        vaultS3AwsAccountId: 'not-an-account',
      })
    ).toThrow(/12-digit/i);
  });
});

describe('@vaults3/shared validation schemas', () => {
  it('validates tenant onboarding', () => {
    const parsed = tenantOnboardingSchema.parse({
      cloudId: 'cloud-123',
      siteUrl: 'https://acme.atlassian.net',
    });
    expect(parsed.planTier).toBe('free');
    expect(parsed.licensedUsers).toBe(10);

    expect(() =>
      tenantOnboardingSchema.parse({
        cloudId: 'cloud-123',
        siteUrl: 'http://insecure.atlassian.net',
      })
    ).toThrow();
  });

  it('validates storage connection and rejects root AWS keys on aws_s3', () => {
    const validAws = storageConnectSchema.parse({
      provider: 'aws_s3',
      bucketName: 'acme-jira-backups-01',
      region: 'us-west-2',
      awsRoleArn: 'arn:aws:iam::987654321098:role/VaultS3-JiraBackupRole',
    });
    expect(validAws.provider).toBe('aws_s3');

    const withRootKey = storageConnectSchema.safeParse({
      provider: 'aws_s3',
      bucketName: 'acme-jira-backups-01',
      awsRoleArn: 'arn:aws:iam::987654321098:role/VaultS3-JiraBackupRole',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    });
    expect(withRootKey.success).toBe(false);

    const validR2 = storageConnectSchema.parse({
      provider: 'cloudflare_r2',
      bucketName: 'acme-r2-backups',
      accountId: 'abcdef0123456789abcdef0123456789',
      accessKeyId: 'r2accesskey123',
      secretAccessKey: 'r2secretaccesskey123456',
    });
    expect(validR2.provider).toBe('cloudflare_r2');

    const invalidAzure = storageConnectSchema.safeParse({
      provider: 'azure_blob',
      bucketName: 'jira-backups',
      accountName: 'acmestorage',
    });
    expect(invalidAzure.success).toBe(false);
  });

  it('validates schedule update and JQL safety helpers', () => {
    const sched = scheduleUpdateSchema.parse({
      enabled: true,
      cronExpression: '0 2 * * *',
      timezone: 'UTC',
      projectFilter: ['ENG', 'OPS'],
      anomalyDropThresholdPct: 5,
    });
    expect(sched.includeAttachments).toBe(true);

    expect(isSafeBoundedJql('project = "ENG" ORDER BY id ASC')).toBe(true);
    expect(isSafeBoundedJql('ORDER BY created DESC')).toBe(false);
    expect(isSafeBoundedJql('project = "ENG"; DROP TABLE issues')).toBe(false);
    expect(() => validateSafeJql('')).toThrow();
    expect(buildProjectScopedJql('ENG')).toBe('project = "ENG" ORDER BY id ASC');
    expect(buildProjectScopedJql('ENG', '2026-12-25T10:30:00.000Z')).toBe(
      'project = "ENG" AND updated >= "2026-12-25 10:30" ORDER BY id ASC'
    );
  });

  it('enforces Dry-Run First on restore requests', () => {
    const validDryRun = restoreDryRunRequestSchema.safeParse({
      sourceRunId: 'run-1',
      scopeType: 'single_issue',
      issueKey: 'ENG-42',
    });
    expect(validDryRun.success).toBe(true);

    const missingIssueKey = restoreDryRunRequestSchema.safeParse({
      sourceRunId: 'run-1',
      scopeType: 'single_issue',
    });
    expect(missingIssueKey.success).toBe(false);

    const unconfirmedExec = restoreExecuteRequestSchema.safeParse({
      dryRunConfirmed: false,
    });
    expect(unconfirmedExec.success).toBe(false);

    const confirmedExec = restoreExecuteRequestSchema.safeParse({
      dryRunConfirmed: true,
      selectedFields: { 'ENG-42': ['summary', 'description'] },
    });
    expect(confirmedExec.success).toBe(true);
  });

  it('validates alert channel targets by type', () => {
    expect(
      alertChannelCreateSchema.safeParse({
        channelType: 'slack',
        target: 'https://hooks.slack.com/services/T000/B000/XXXX',
      }).success
    ).toBe(true);

    expect(
      alertChannelCreateSchema.safeParse({
        channelType: 'slack',
        target: 'http://insecure.example.com/hook',
      }).success
    ).toBe(false);

    expect(
      alertChannelCreateSchema.safeParse({
        channelType: 'email',
        target: 'ops@example.com',
      }).success
    ).toBe(true);

    expect(
      alertChannelCreateSchema.safeParse({
        channelType: 'email',
        target: 'not-an-email',
      }).success
    ).toBe(false);
  });
});

describe('@vaults3/shared Clerk B2B RBAC & schemas', () => {
  it('maps Clerk v1/v2 roles fail-closed to viewer on unknown strings', () => {
    expect(normalizeClerkOrgRole('org:owner')).toBe('owner');
    expect(normalizeClerkOrgRole('org:admin')).toBe('admin');
    expect(normalizeClerkOrgRole('org:member')).toBe('operator');
    expect(normalizeClerkOrgRole('basic_member')).toBe('operator');
    expect(normalizeClerkOrgRole('org:auditor')).toBe('viewer');
    expect(normalizeClerkOrgRole('mystery_super_role')).toBe('viewer');
    expect(normalizeClerkOrgRole(undefined)).toBe('viewer');
  });

  it('enforces least-privilege permission hierarchy and anti-escalation rules', () => {
    expect(hasPermission('viewer', 'overview:read')).toBe(true);
    expect(hasPermission('viewer', 'runs:trigger')).toBe(false);
    expect(hasPermission('operator', 'runs:trigger')).toBe(true);
    expect(hasPermission('operator', 'storage:manage')).toBe(false);
    expect(hasPermission('admin', 'storage:manage')).toBe(true);
    expect(hasPermission('admin', 'members:manage_owners')).toBe(false);
    expect(hasPermission('owner', 'members:manage_owners')).toBe(true);
    expect(getPermissionsForRole('owner').length).toBeGreaterThan(getPermissionsForRole('admin').length);

    expect(
      evaluateRoleChangeAllowed({
        actorRole: 'admin',
        actorMemberId: 'm1',
        targetMemberId: 'm1',
        targetCurrentRole: 'admin',
        nextRole: 'owner',
        activeOwnerCount: 1,
      })
    ).toMatchObject({ allowed: false, code: 'self_modification' });

    expect(
      evaluateRoleChangeAllowed({
        actorRole: 'admin',
        actorMemberId: 'm1',
        targetMemberId: 'm2',
        targetCurrentRole: 'viewer',
        nextRole: 'owner',
        activeOwnerCount: 1,
      })
    ).toMatchObject({ allowed: false, code: 'forbidden' });

    expect(
      evaluateRoleChangeAllowed({
        actorRole: 'owner',
        actorMemberId: 'm1',
        targetMemberId: 'm2',
        targetCurrentRole: 'owner',
        nextRole: 'admin',
        activeOwnerCount: 1,
      })
    ).toMatchObject({ allowed: false, code: 'last_owner' });

    expect(
      evaluateRoleChangeAllowed({
        actorRole: 'owner',
        actorMemberId: 'm1',
        targetMemberId: 'm2',
        targetCurrentRole: 'owner',
        nextRole: 'admin',
        activeOwnerCount: 2,
      })
    ).toEqual({ allowed: true });
  });

  it('validates Clerk IDs and strict member mutation schemas', () => {
    expect(clerkOrgIdSchema.safeParse('org_2AbCdEf123').success).toBe(true);
    expect(clerkOrgIdSchema.safeParse('tenant_123').success).toBe(false);
    expect(clerkUserIdSchema.safeParse('user_2XyZ789').success).toBe(true);
    expect(clerkUserIdSchema.safeParse('admin').success).toBe(false);
    expect(memberRoleUpdateSchema.safeParse({ role: 'admin', extra: true }).success).toBe(false);
    expect(memberStatusUpdateSchema.safeParse({ status: 'suspended', reason: 'left company' }).success).toBe(true);
    expect(memberStatusUpdateSchema.safeParse({ status: 'deleted' }).success).toBe(false);
  });
});
