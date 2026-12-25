import { timingSafeEqual } from 'node:crypto';
import { createSha256Stream, type SnapshotManifest } from '@vaults3/shared';
import { isNotFoundError, type StorageAdapter } from '../storage/index.js';

const MAX_MANIFEST_BYTES = 10 * 1024 * 1024; // 10 MB manifest size guard

function hashesEqualConstantTime(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (normA.length !== normB.length || !/^[0-9a-f]+$/.test(normA) || !/^[0-9a-f]+$/.test(normB)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(normA, 'hex'), Buffer.from(normB, 'hex'));
}

function isSafeArtifactKey(key: string, allowedPrefix: string): boolean {
  if (!key || key.includes('..') || key.includes('\\') || /[\x00-\x1F\x7F]/.test(key) || key.startsWith('/')) {
    return false;
  }
  return allowedPrefix.length === 0 || key.startsWith(allowedPrefix);
}

export interface IntegrityMismatchEntry {
  key: string;
  expectedSha256: string;
  actualSha256: string;
}

export interface SnapshotIntegrityResult {
  runId: string;
  verified: boolean;
  checkedFiles: number;
  mismatchedFiles: IntegrityMismatchEntry[];
  missingFiles: string[];
  manifestHashMatches: boolean;
  checkedAt: string;
}

async function computeStreamSha256(
  storage: StorageAdapter,
  key: string,
  collectText = false
): Promise<{ exists: boolean; sha256?: string; text?: string }> {
  try {
    const stream = await storage.getObjectStream(key);
    const hasher = createSha256Stream();
    const chunks: Buffer[] = [];
    let collectedBytes = 0;

    await new Promise<void>((resolve, reject) => {
      stream.on('error', reject);
      hasher.stream.on('error', reject);
      hasher.stream.on('data', (chunk: Buffer | Uint8Array) => {
        if (collectText) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          collectedBytes += buf.byteLength;
          if (collectedBytes > MAX_MANIFEST_BYTES) {
            stream.destroy(new Error('Manifest exceeds maximum allowed size'));
            return;
          }
          chunks.push(buf);
        }
      });
      hasher.stream.on('end', resolve);
      stream.pipe(hasher.stream);
    });

    return {
      exists: true,
      sha256: hasher.getDigest(),
      ...(collectText ? { text: Buffer.concat(chunks).toString('utf8') } : {})
    };
  } catch (err) {
    if (isNotFoundError(err)) {
      return { exists: false };
    }
    throw err;
  }
}

/**
 * Verifies snapshot integrity by streaming manifest.json and every referenced
 * artifact directly from the tenant's BYO storage through an in-memory SHA-256
 * transform stream. Zero customer data is written to PostgreSQL or disk.
 */
export class SnapshotIntegrityVerifier {
  public async verifySnapshot(
    storage: StorageAdapter,
    params: {
      runId: string;
      manifestKey: string;
      expectedManifestSha256?: string | null;
    }
  ): Promise<SnapshotIntegrityResult> {
    const checkedAt = new Date().toISOString();
    const mismatchedFiles: IntegrityMismatchEntry[] = [];
    const missingFiles: string[] = [];
    let checkedFiles = 0;

    const manifestRead = await computeStreamSha256(storage, params.manifestKey, true);
    if (!manifestRead.exists || !manifestRead.text || !manifestRead.sha256) {
      return {
        runId: params.runId,
        verified: false,
        checkedFiles: 0,
        mismatchedFiles,
        missingFiles: [params.manifestKey],
        manifestHashMatches: false,
        checkedAt
      };
    }

    checkedFiles += 1;
    const manifestHashMatches = params.expectedManifestSha256
      ? hashesEqualConstantTime(manifestRead.sha256, params.expectedManifestSha256)
      : true;

    if (!manifestHashMatches && params.expectedManifestSha256) {
      mismatchedFiles.push({
        key: params.manifestKey,
        expectedSha256: params.expectedManifestSha256.trim().toLowerCase(),
        actualSha256: manifestRead.sha256
      });
    }

    let manifest: SnapshotManifest;
    try {
      manifest = JSON.parse(manifestRead.text) as SnapshotManifest;
    } catch {
      return {
        runId: params.runId,
        verified: false,
        checkedFiles,
        mismatchedFiles: [
          ...mismatchedFiles,
          {
            key: params.manifestKey,
            expectedSha256: params.expectedManifestSha256 ?? 'valid-json',
            actualSha256: 'invalid-json'
          }
        ],
        missingFiles,
        manifestHashMatches: false,
        checkedAt
      };
    }

    // Collect every artifact checksum recorded inside manifest.json
    const snapDirIdx = params.manifestKey.lastIndexOf('/');
    const allowedPrefix = snapDirIdx >= 0 ? params.manifestKey.slice(0, snapDirIdx + 1) : '';
    const checksumEntries = new Map<string, string>();
    if (manifest.metadataChecksums) {
      for (const [key, expected] of Object.entries(manifest.metadataChecksums)) {
        if (!isSafeArtifactKey(key, allowedPrefix)) {
          missingFiles.push(key);
          continue;
        }
        checksumEntries.set(key, expected.toLowerCase());
      }
    }
    if (Array.isArray(manifest.projects)) {
      for (const project of manifest.projects) {
        if (project.checksums) {
          for (const [key, expected] of Object.entries(project.checksums)) {
            if (!isSafeArtifactKey(key, allowedPrefix)) {
              missingFiles.push(key);
              continue;
            }
            checksumEntries.set(key, expected.toLowerCase());
          }
        }
      }
    }

    const entries = Array.from(checksumEntries.entries());
    const concurrency = Math.min(6, Math.max(1, entries.length));
    let cursor = 0;

    const verifyWorkers = Array.from({ length: concurrency }, async () => {
      while (true) {
        const idx = cursor++;
        if (idx >= entries.length) return;
        const [artifactKey, expectedSha] = entries[idx]!;
        const result = await computeStreamSha256(storage, artifactKey, false);
        if (!result.exists || !result.sha256) {
          missingFiles.push(artifactKey);
          continue;
        }
        checkedFiles += 1;
        if (!hashesEqualConstantTime(result.sha256, expectedSha)) {
          mismatchedFiles.push({
            key: artifactKey,
            expectedSha256: expectedSha,
            actualSha256: result.sha256
          });
        }
      }
    });
    await Promise.all(verifyWorkers);

    return {
      runId: params.runId,
      verified: manifestHashMatches && mismatchedFiles.length === 0 && missingFiles.length === 0,
      checkedFiles,
      mismatchedFiles,
      missingFiles,
      manifestHashMatches,
      checkedAt
    };
  }
}
