export const DEFAULT_BACKUP_PREFIX = 'vaults3-jira/';

export type MetadataFileName =
  | 'projects.json'
  | 'fields.json'
  | 'issuetypes.json'
  | 'boards_sprints.json'
  | 'workflows.json'
  | 'screens.json'
  | 'screen_schemes.json'
  | 'permission_schemes.json'
  | 'notification_schemes.json'
  | 'filters.json'
  | 'dashboards.json'
  | 'issue_security_schemes.json';

export type ProjectArtifactName =
  | 'issues.jsonl.gz'
  | 'comments.jsonl.gz'
  | 'worklogs.jsonl.gz'
  | 'changelogs.jsonl.gz'
  | 'attachments_index.json';

export interface RecoveryReadmeInfo {
  cloudId: string;
  siteUrl: string;
  generatedAt: string;
  prefix: string;
}

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/**
 * Normalizes a bucket/container prefix:
 * - Strips leading slashes
 * - Collapses duplicate slashes
 * - Ensures a single trailing slash when non-empty
 */
export function normalizePrefix(prefix: string): string {
  const trimmed = prefix.trim().replace(/\\/g, '/');
  if (!trimmed) {
    return '';
  }

  const collapsed = trimmed.replace(/\/+/g, '/').replace(/^\/+/, '');
  if (!collapsed) {
    return '';
  }

  // Reject path traversal segments
  const segments = collapsed.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      throw new Error(`Invalid storage prefix segment: "${seg}"`);
    }
  }

  return `${segments.join('/')}/`;
}

function sanitizeSegment(value: string, label: string): string {
  const cleaned = value.trim().replace(/[^a-zA-Z0-9._-]/g, '-');
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) {
    throw new Error(`Invalid ${label} for storage key`);
  }
  return cleaned;
}

/**
 * Returns `${prefix}README.txt`
 */
export function readmeKey(prefix: string): string {
  return `${normalizePrefix(prefix)}README.txt`;
}

/**
 * Returns `${prefix}_vaults3_healthcheck.json`
 * Used by verifyConnection() for a non-destructive write+head probe.
 */
export function healthcheckKey(prefix: string): string {
  return `${normalizePrefix(prefix)}_vaults3_healthcheck.json`;
}

/**
 * Returns `${prefix}blobs/sha256/${sha256.slice(0, 2)}/${sha256}`
 */
export function blobKey(prefix: string, sha256: string): string {
  const normalized = sha256.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(normalized)) {
    throw new Error('Invalid SHA-256 digest: expected 64 lowercase hexadecimal characters');
  }
  return `${normalizePrefix(prefix)}blobs/sha256/${normalized.slice(0, 2)}/${normalized}`;
}

/**
 * Returns `${prefix}snapshots/${safeTs}_${runId}/`
 */
export function snapshotDir(prefix: string, timestampIso: string, runId: string): string {
  const safeTs = timestampIso
    .trim()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/[:.]/g, '-')
    .replace(/[^a-zA-Z0-9_-]/g, '-');
  if (!safeTs) {
    throw new Error('Invalid snapshot timestamp');
  }
  const safeRunId = sanitizeSegment(runId, 'runId');
  return `${normalizePrefix(prefix)}snapshots/${safeTs}_${safeRunId}/`;
}

/**
 * Returns `${snapshotDir}manifest.json`
 */
export function manifestKey(snapDir: string): string {
  return `${normalizePrefix(snapDir)}manifest.json`;
}

/**
 * Returns `${snapshotDir}metadata/${name}`
 * e.g. projects.json, fields.json, issuetypes.json, boards_sprints.json
 */
export function metadataKey(snapDir: string, name: MetadataFileName | (string & {})): string {
  const safeName = sanitizeSegment(name, 'metadata file name');
  return `${normalizePrefix(snapDir)}metadata/${safeName}`;
}

/**
 * Returns `${snapshotDir}projects/${projectKey}/${file}`
 * e.g. issues.jsonl.gz, comments.jsonl.gz, worklogs.jsonl.gz, changelogs.jsonl.gz, attachments_index.json
 */
export function projectFileKey(
  snapDir: string,
  projectKey: string,
  file: ProjectArtifactName | (string & {}),
): string {
  const safeProjectKey = sanitizeSegment(projectKey, 'projectKey');
  const safeFile = sanitizeSegment(file, 'project artifact file name');
  return `${normalizePrefix(snapDir)}projects/${safeProjectKey}/${safeFile}`;
}

/**
 * Generates a human-readable, vendor-independent recovery guide placed at
 * `${prefix}README.txt` inside the customer's own bucket.
 */
export function generateRecoveryReadme(info: RecoveryReadmeInfo): string {
  const prefix = normalizePrefix(info.prefix);
  const root = prefix || '<bucket-root>/';

  return [
    '==============================================================================',
    'VaultS3 — Portable Jira Cloud Backup Archive (Zero Vendor Lock-In)',
    '==============================================================================',
    '',
    `Site URL:     ${info.siteUrl}`,
    `Cloud ID:     ${info.cloudId}`,
    `Generated At: ${info.generatedAt}`,
    `Prefix:       ${root}`,
    '',
    'This bucket contains your Jira Cloud backups in open, human-readable formats.',
    'You own this storage and can read or restore 100% of your data without VaultS3.',
    '',
    '------------------------------------------------------------------------------',
    'Directory Layout',
    '------------------------------------------------------------------------------',
    `${root}`,
    '  README.txt                             This recovery guide',
    '  blobs/',
    '    sha256/<first-2-hex>/<sha256>        Deduplicated raw attachment bytes',
    '  snapshots/',
    '    <YYYY-MM-DDTHH-MM-SSZ>_<run_id>/',
    '      manifest.json                      Counts, timestamps, and SHA-256 checksums',
    '      metadata/',
    '        projects.json                    Jira project metadata',
    '        fields.json                      Standard & custom field schemas',
    '        issuetypes.json                  Issue type definitions',
    '        boards_sprints.json              Agile boards & sprints',
    '        workflows.json                   Workflow definitions & transitions',
    '        screens.json                     Screen definitions',
    '        screen_schemes.json              Screen schemes',
    '        permission_schemes.json          Permission schemes & grants',
    '        notification_schemes.json        Notification schemes',
    '        filters.json                     Saved JQL filters & shares',
    '        dashboards.json                  Dashboards & share metadata',
    '        issue_security_schemes.json      Issue security schemes',
    '      projects/',
    '        <PROJECT_KEY>/',
    '          issues.jsonl.gz                1 Jira issue JSON object per line (gzip)',
    '          comments.jsonl.gz              1 comment JSON object per line (gzip)',
    '          worklogs.jsonl.gz              1 worklog JSON object per line (gzip)',
    '          changelogs.jsonl.gz            1 changelog JSON object per line (gzip)',
    '          attachments_index.json         Maps issueKey + filename -> sha256 blob',
    '',
    '------------------------------------------------------------------------------',
    'Reading Your Data Locally',
    '------------------------------------------------------------------------------',
    '1. Verify archive integrity:',
    '   Compare each file\'s SHA-256 hash against the checksums recorded in manifest.json:',
    '     sha256sum issues.jsonl.gz',
    '',
    '2. Inspect issues with standard CLI tools:',
    '     gunzip -c issues.jsonl.gz | head -n 1 | jq .',
    '',
    '3. Find a specific issue by key:',
    '     gunzip -c issues.jsonl.gz | jq \'select(.key == "PROJ-123")\'',
    '',
    '4. Locate an attachment file:',
    '   Look up the issueKey and filename in attachments_index.json to get its `sha256`.',
    '   The raw attachment bytes live at:',
    `     ${root}blobs/sha256/<first-2-chars-of-sha256>/<sha256>`,
    '',
    '------------------------------------------------------------------------------',
    'Security Guarantee',
    '------------------------------------------------------------------------------',
    '- Zero Customer Data Custody: VaultS3 never stores Jira issues, comments,',
    '  attachments, or PII on vendor servers.',
    '- Non-Destructive Access: VaultS3 operates without object-deletion permissions.',
    '  Retention is controlled exclusively by your own bucket lifecycle policy.',
    '==============================================================================',
    '',
  ].join('\n');
}
