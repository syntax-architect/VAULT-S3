/**
 * VaultS3 Forge UI Resolver
 *
 * Forwards authenticated Admin UI calls from Atlassian Jira Cloud to the
 * `vaults3-worker-backend` Forge Remote declared in `manifest.yml`.
 *
 * Security invariants:
 * - Atlassian Forge attaches the signed Forge Invocation Token (FIT) and
 *   `appSystemToken` automatically via `invokeRemote`.
 * - We never trust client-supplied `cloudId`; verified context is forwarded
 *   in headers for defense-in-depth alongside FIT JWT verification on the remote.
 * - No customer Jira payloads or secrets are persisted or logged here.
 */

import { ForgeResolver, invokeRemote, type ForgeContext } from './forge-runtime.js';

const REMOTE_KEY = 'vaults3-worker-backend';

interface ResolverErrorPayload {
  status: number;
  error: string;
  message?: string;
}

function buildContextHeaders(context: ForgeContext): Record<string, string> {
  if (!context?.cloudId) {
    throw new Error('Missing verified Atlassian cloudId in Forge context');
  }
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-forge-cloud-id': context.cloudId,
  };
  if (context.accountId) {
    headers['x-forge-account-id'] = context.accountId;
  }
  if (context.siteUrl) {
    headers['x-forge-site-url'] = context.siteUrl;
  }
  return headers;
}

async function forwardJson<T = unknown>(
  context: ForgeContext,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown
): Promise<T> {
  const response = await invokeRemote(REMOTE_KEY, {
    method,
    path,
    headers: buildContextHeaders(context),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    let detail = response.statusText || `HTTP ${response.status}`;
    try {
      const errBody = (await response.json()) as Partial<ResolverErrorPayload>;
      detail = errBody.message || errBody.error || detail;
    } catch {
      // Response body was not JSON; preserve status line.
    }
    throw new Error(`VaultS3 backend request failed (${response.status}): ${detail}`);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json<T>();
}

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function encodePathSegment(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Invalid or missing ${label}`);
  }
  const trimmed = value.trim();
  if (!trimmed || !SAFE_ID_RE.test(trimmed)) {
    throw new Error(`Invalid ${label} format`);
  }
  return encodeURIComponent(trimmed);
}

function sanitizePdfFilename(raw: string | undefined): string {
  const fallback = `vaults3-soc2-verification-${new Date().toISOString().slice(0, 10)}.pdf`;
  if (!raw) return fallback;
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '-').replace(/\.{2,}/g, '.').slice(0, 128);
  return cleaned.length > 0 ? cleaned : fallback;
}

const resolver = new ForgeResolver();

// Overview & Tenant KPIs
resolver.define('getOverview', async ({ context }) =>
  forwardJson(context, 'GET', '/api/v1/tenant/overview')
);

// BYO-S3 Storage Onboarding & Connection
resolver.define('getOnboardingLinks', async ({ context }) =>
  forwardJson(context, 'GET', '/api/v1/storage/onboarding-links')
);

resolver.define('getStorageConnection', async ({ context }) =>
  forwardJson(context, 'GET', '/api/v1/storage')
);

resolver.define('connectStorage', async ({ context, payload }) =>
  forwardJson(context, 'POST', '/api/v1/storage/connect', payload ?? {})
);

resolver.define('verifyStorage', async ({ context, payload }) =>
  forwardJson(context, 'POST', '/api/v1/storage/verify', payload ?? {})
);

// Schedules
resolver.define('getSchedule', async ({ context }) =>
  forwardJson(context, 'GET', '/api/v1/schedules')
);

resolver.define('updateSchedule', async ({ context, payload }) =>
  forwardJson(context, 'PUT', '/api/v1/schedules', payload ?? {})
);

// Backup Runs
resolver.define('listRuns', async ({ context }) =>
  forwardJson(context, 'GET', '/api/v1/runs')
);

resolver.define<{ runId: string }>('getRun', async ({ context, payload }) => {
  const runId = encodePathSegment(payload?.runId, 'runId');
  return forwardJson(context, 'GET', `/api/v1/runs/${runId}`);
});

resolver.define('triggerBackup', async ({ context, payload }) =>
  forwardJson(context, 'POST', '/api/v1/runs/trigger', {
    ...(payload ?? {}),
    triggerType: 'manual',
  })
);

// Snapshot Browser (Live stream from BYO storage via backend; zero DB custody)
resolver.define<{ runId: string }>('getSnapshotManifest', async ({ context, payload }) => {
  const runId = encodePathSegment(payload?.runId, 'runId');
  return forwardJson(context, 'GET', `/api/v1/snapshots/${runId}/manifest`);
});

resolver.define<{ runId: string; q?: string; project?: string }>(
  'searchSnapshot',
  async ({ context, payload }) => {
    const runId = encodePathSegment(payload?.runId, 'runId');
    const params = new URLSearchParams();
    if (payload?.q) params.set('q', payload.q);
    if (payload?.project) params.set('project', payload.project);
    const qs = params.toString();
    return forwardJson(context, 'GET', `/api/v1/snapshots/${runId}/search${qs ? `?${qs}` : ''}`);
  }
);

resolver.define<{ runId: string }>('verifySnapshotIntegrity', async ({ context, payload }) => {
  const runId = encodePathSegment(payload?.runId, 'runId');
  return forwardJson(context, 'POST', `/api/v1/snapshots/${runId}/verify-integrity`, {});
});

resolver.define<{ baseRunId: string; targetRunId: string }>(
  'compareSnapshots',
  async ({ context, payload }) => {
    const baseRunId = encodePathSegment(payload?.baseRunId, 'baseRunId');
    const targetRunId = encodePathSegment(payload?.targetRunId, 'targetRunId');
    return forwardJson(
      context,
      'GET',
      `/api/v1/snapshots/compare?baseRunId=${baseRunId}&targetRunId=${targetRunId}`
    );
  }
);

resolver.define<{ runId: string }>('exportOfflineBundle', async ({ context, payload }) => {
  const runId = encodePathSegment(payload?.runId, 'runId');
  return forwardJson(context, 'GET', `/api/v1/snapshots/${runId}/export-bundle`);
});

resolver.define('getCompliancePosture', async ({ context }) =>
  forwardJson(context, 'GET', '/api/v1/compliance/posture')
);

// Granular Restore (Dry-Run First)
resolver.define('listRestores', async ({ context }) =>
  forwardJson(context, 'GET', '/api/v1/restores')
);

resolver.define('createDryRunRestore', async ({ context, payload }) =>
  forwardJson(context, 'POST', '/api/v1/restores/dry-run', payload ?? {})
);

resolver.define<{
  restoreJobId: string;
  dryRunConfirmed: boolean;
  fallbackAssigneeAccountId?: string;
  targetProjectKey?: string;
  selectedFields?: Record<string, string[]>;
  restoreComments?: boolean;
  restoreWorklogs?: boolean;
  restoreAttachments?: boolean;
  restoreLinks?: boolean;
  restoreSprints?: boolean;
}>(
  'executeRestore',
  async ({ context, payload }) => {
    const restoreJobId = encodePathSegment(payload?.restoreJobId, 'restoreJobId');
    if (payload?.dryRunConfirmed !== true) {
      throw new Error('Restore execution requires explicit dryRunConfirmed: true confirmation');
    }
    const { restoreJobId: _omit, ...body } = payload;
    return forwardJson(context, 'POST', `/api/v1/restores/${restoreJobId}/execute`, body);
  }
);

// Alert Channels
resolver.define('listAlerts', async ({ context }) =>
  forwardJson(context, 'GET', '/api/v1/alerts')
);

resolver.define('createAlert', async ({ context, payload }) =>
  forwardJson(context, 'POST', '/api/v1/alerts', payload ?? {})
);

resolver.define<{ alertId: string }>('deleteAlert', async ({ context, payload }) => {
  const alertId = encodePathSegment(payload?.alertId, 'alertId');
  return forwardJson(context, 'DELETE', `/api/v1/alerts/${alertId}`);
});

resolver.define<{ alertId: string }>('testAlert', async ({ context, payload }) => {
  const alertId = encodePathSegment(payload?.alertId, 'alertId');
  return forwardJson(context, 'POST', `/api/v1/alerts/${alertId}/test`, {});
});

// Compliance SOC 2 / ISO 27001 PDF (returned base64-encoded for Forge Bridge transport)
resolver.define('downloadSoc2Pdf', async ({ context }) => {
  const response = await invokeRemote(REMOTE_KEY, {
    method: 'GET',
    path: '/api/v1/compliance/soc2-pdf',
    headers: {
      ...buildContextHeaders(context),
      accept: 'application/pdf',
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to generate SOC 2 verification PDF (${response.status})`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const rawFilename =
    response.headers.get('content-disposition')?.match(/filename="?([^"]+)"?/i)?.[1];
  const filename = sanitizePdfFilename(rawFilename);

  return {
    filename,
    contentType: 'application/pdf',
    base64: buffer.toString('base64'),
  };
});

// Audit Logs
resolver.define('listAuditLogs', async ({ context }) =>
  forwardJson(context, 'GET', '/api/v1/audit-logs')
);

export const handler = resolver.getDefinitions();
