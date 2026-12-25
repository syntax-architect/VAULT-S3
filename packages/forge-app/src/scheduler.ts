/**
 * VaultS3 Hourly Scheduled Backup Dispatcher
 *
 * Triggered by Forge `scheduledTrigger` (`interval: hour`) declared in
 * `manifest.yml`. Calls the `vaults3-worker-backend` Forge Remote so the
 * backend evaluates this tenant's cron schedule and enqueues a streaming
 * backup job in BullMQ if due.
 *
 * Zero customer data is fetched or buffered inside the Forge hosted runtime.
 */

import { invokeRemote, type ForgeContext } from './forge-runtime.js';

const REMOTE_KEY = 'vaults3-worker-backend';

interface ScheduleEvaluationResult {
  cronExpression?: string;
  enabled?: boolean;
  timezone?: string;
  lastRunAt?: string | null;
}

interface SchedulerEvent {
  context?: ForgeContext;
  cloudId?: string;
}

/**
 * Checks whether the current UTC hour matches a tenant's simple cron preset
 * before enqueuing. Full cron + timezone evaluation is performed authoritatively
 * by the remote backend; this pre-check avoids unnecessary duplicate triggers.
 */
function shouldRequestRun(schedule: ScheduleEvaluationResult | null, nowUtc: Date): boolean {
  if (!schedule || schedule.enabled === false) {
    return false;
  }
  const lastRunMs = schedule.lastRunAt ? Date.parse(schedule.lastRunAt) : 0;
  const elapsedMinutes = lastRunMs ? (nowUtc.getTime() - lastRunMs) / 60_000 : Infinity;

  // Prevent double-triggering within the same hourly window.
  if (elapsedMinutes < 50) {
    return false;
  }

  const expr = (schedule.cronExpression ?? '0 2 * * *').trim();
  const parts = expr.split(/\s+/);
  if (parts.length !== 5) {
    return true; // Delegate non-standard expressions to backend scheduler.
  }

  const [, hourField, , , dowField] = parts;
  const hourUtc = nowUtc.getUTCHours();
  const dayUtc = nowUtc.getUTCDay();

  if (dowField && dowField !== '*') {
    const dow = Number.parseInt(dowField, 10);
    if (!Number.isInteger(dow) || dow < 0 || dow > 7 || (dow % 7) !== dayUtc) {
      return false;
    }
  }

  if (hourField === '*') {
    return true;
  }

  if (hourField?.startsWith('*/')) {
    const step = Number.parseInt(hourField.slice(2), 10);
    return Number.isInteger(step) && step > 0 ? hourUtc % step === 0 : true;
  }

  const targetHour = hourField ? Number.parseInt(hourField, 10) : Number.NaN;
  return Number.isInteger(targetHour) && targetHour >= 0 && targetHour <= 23 && targetHour === hourUtc;
}

export async function run(event: SchedulerEvent, contextArg?: ForgeContext): Promise<{
  status: 'enqueued' | 'skipped';
  reason?: string;
  runId?: string;
}> {
  const cloudId = contextArg?.cloudId ?? event?.context?.cloudId ?? event?.cloudId;
  if (!cloudId) {
    return { status: 'skipped', reason: 'missing_cloud_id' };
  }

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-forge-cloud-id': cloudId,
    'x-vaults3-trigger': 'scheduled-hourly',
  };

  const now = new Date();
  let schedule: ScheduleEvaluationResult | null = null;

  const schedRes = await invokeRemote(REMOTE_KEY, {
    method: 'GET',
    path: '/api/v1/schedules',
    headers,
  });

  if (schedRes.ok) {
    const rawSched = await schedRes.json<
      ScheduleEvaluationResult | { schedule?: ScheduleEvaluationResult | null }
    >();
    schedule =
      rawSched && typeof rawSched === 'object' && 'schedule' in rawSched
        ? (rawSched.schedule ?? null)
        : (rawSched as ScheduleEvaluationResult | null);
    if (!shouldRequestRun(schedule, now)) {
      return { status: 'skipped', reason: 'not_due' };
    }
  } else if (schedRes.status === 404) {
    return { status: 'skipped', reason: 'tenant_not_configured' };
  }

  const triggerRes = await invokeRemote(REMOTE_KEY, {
    method: 'POST',
    path: '/api/v1/runs/trigger',
    headers,
    body: JSON.stringify({
      triggerType: 'scheduled',
      scheduledAt: now.toISOString(),
    }),
  });

  if (!triggerRes.ok) {
    throw new Error(`Scheduled backup dispatch failed (${triggerRes.status})`);
  }

  const data = await triggerRes.json<{
    run?: { id?: string };
    id?: string;
    runId?: string;
  }>();
  return {
    status: 'enqueued',
    runId: data.run?.id ?? data.runId ?? data.id,
  };
}
