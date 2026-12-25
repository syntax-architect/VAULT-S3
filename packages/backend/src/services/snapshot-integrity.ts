import { createSha256Stream, type SnapshotManifest } from '@vaults3/shared';
import { isNotFoundError, type StorageAdapter } from '../storage/index.js';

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

    await new Promise<void>((resolve, reject) => {
      stream.on('error', reject);
      hasher.stream.on('error', reject);
      hasher.stream.on('data', (chunk: Buffer | Uint8Array) => {
        if (collectText) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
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
      ? manifestRead.sha256.toLowerCase() === params.expectedManifestSha256.trim().toLowerCase()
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
    const checksumEntries = new Map<string, string>();
    if (manifest.metadataChecksums) {
      for (const [key, expected] of Object.entries(manifest.metadataChecksums)) {
        checksumEntries.set(key, expected.toLowerCase());
      }
    }
    if (Array.isArray(manifest.projects)) {
      for (const project of manifest.projects) {
        if (project.checksums) {
          for (const [key, expected] of Object.entries(project.checksums)) {
            checksumEntries.set(key, expected.toLowerCase());
          }
        }
      }
    }

    for (const [artifactKey, expectedSha] of checksumEntries.entries()) {
      const result = await computeStreamSha256(storage, artifactKey, false);
      if (!result.exists || !result.sha256) {
        missingFiles.push(artifactKey);
        continue;
      }
      checkedFiles += 1;
      if (result.sha256.toLowerCase() !== expectedSha) {
        mismatchedFiles.push({
          key: artifactKey,
          expectedSha256: expectedSha,
          actualSha256: result.sha256
        });
      }
    }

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
