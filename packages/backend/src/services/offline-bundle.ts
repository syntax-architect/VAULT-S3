import { sha256Hex, type OfflineRecoveryBundle, type SnapshotManifest } from '@vaults3/shared';
import type { StorageAdapter } from '../storage/index.js';

function getSnapDir(manifestKey: string): string {
  const idx = manifestKey.lastIndexOf('/');
  return idx >= 0 ? manifestKey.slice(0, idx + 1) : '';
}

function isSafeKey(key: string | undefined, allowedPrefix: string): key is string {
  if (!key || key.includes('..') || key.includes('\\') || /[\x00-\x1F\x7F]/.test(key) || key.startsWith('/')) {
    return false;
  }
  return allowedPrefix.length === 0 || key.startsWith(allowedPrefix);
}

/**
 * Generates a vendor-independent Offline Recovery Bundle containing manifest.json,
 * checksums, and all captured Jira configuration artifacts so admins can audit or
 * recover completely offline even during a full Atlassian Cloud outage.
 */
export async function buildOfflineRecoveryBundle(
  storage: StorageAdapter,
  params: {
    runId: string;
    cloudId: string;
    siteUrl: string;
    manifestKey: string;
    manifestSha256: string | null;
  }
): Promise<OfflineRecoveryBundle> {
  const manifestRaw = await storage.getObject(params.manifestKey);
  const manifest = JSON.parse(manifestRaw.toString('utf8')) as SnapshotManifest;
  const snapDir = getSnapDir(params.manifestKey);

  const configurations: Record<string, unknown> = {};
  const metaEntries = Object.entries(manifest.metadataFiles ?? {});
  await Promise.all(
    metaEntries.map(async ([name, key]) => {
      if (!isSafeKey(key, snapDir)) return;
      try {
        const head = await storage.headObject(key);
        if (!head.exists) return;
        const buf = await storage.getObject(key);
        configurations[name] = JSON.parse(buf.toString('utf8'));
      } catch {
        // Omit unreadable optional metadata file safely
      }
    })
  );

  const payloadWithoutHash = {
    format: 'vaults3-offline-recovery-bundle' as const,
    schemaVersion: '1.1' as const,
    exportedAt: new Date().toISOString(),
    runId: params.runId,
    cloudId: params.cloudId,
    siteUrl: params.siteUrl,
    manifestSha256: params.manifestSha256,
    manifest,
    configurations,
    recoveryInstructions: [
      '1. Verify manifest integrity using: sha256sum manifest.json (compare to manifestSha256).',
      '2. All project issues, comments, worklogs & changelogs are stored in your own bucket under snapshotDir/projects/<KEY>/*.jsonl.gz.',
      '3. Inspect issues offline with: gunzip -c issues.jsonl.gz | jq .',
      '4. Locate raw attachment bytes via attachments_index.json -> sha256 -> <prefix>blobs/sha256/<first-2>/<sha256>.',
      '5. Zero vendor lock-in: 100% of your Jira backup and configuration schemas are open JSON/JSONL.gz.'
    ]
  };

  const bundleSha256 = sha256Hex(JSON.stringify(payloadWithoutHash));

  return {
    ...payloadWithoutHash,
    bundleSha256
  };
}
