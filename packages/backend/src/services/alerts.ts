import net from 'node:net';
import { decryptSecret, type AlertChannel, type AlertEvent } from '@vaults3/shared';

export interface EmailSender {
  send(message: { to: string; subject: string; text: string }): Promise<void>;
}

export interface AlertDispatchResult {
  channelId: string;
  channelType: AlertChannel['channelType'];
  delivered: boolean;
  error?: string;
}

export interface AlertDispatcherDeps {
  masterEncryptionKey: string;
  fetchImpl?: typeof fetch;
  emailSender?: EmailSender;
  allowPrivateUrls?: boolean;
  timeoutMs?: number;
}

const PRIVATE_HOSTNAME_SUFFIXES = ['.local', '.internal', '.localhost', '.home.arpa'];

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // Cloud metadata / link-local
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true; // Carrier-grade NAT
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA
  if (normalized.startsWith('fe80:')) return true; // Link-local
  const mappedPrefix = '::ffff:';
  if (normalized.startsWith(mappedPrefix)) {
    const v4 = normalized.slice(mappedPrefix.length);
    if (net.isIPv4(v4)) {
      return isPrivateIpv4(v4);
    }
  }
  return false;
}

/**
 * Validates outbound webhook URLs against common SSRF vectors.
 * Blocks non-HTTP(S) schemes, localhost, link-local metadata endpoints (169.254.169.254),
 * and RFC1918/ULA private ranges unless explicitly allowed for local testing.
 */
export function validateWebhookUrl(rawUrl: string, allowPrivateUrls = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid webhook URL');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Blocked disallowed webhook protocol: ${parsed.protocol}`);
  }

  if (allowPrivateUrls) {
    return parsed;
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Webhook URLs must use HTTPS in production mode');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new Error('Webhook URL missing hostname');
  }

  if (
    hostname === 'localhost' ||
    hostname === 'metadata.google.internal' ||
    PRIVATE_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new Error('Webhook target hostname is blocked by SSRF policy');
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion === 4 && isPrivateIpv4(hostname)) {
    throw new Error('Webhook target IPv4 address is blocked by SSRF policy');
  }
  if (ipVersion === 6 && isPrivateIpv6(hostname)) {
    throw new Error('Webhook target IPv6 address is blocked by SSRF policy');
  }

  return parsed;
}

function shouldNotify(channel: AlertChannel, event: AlertEvent): boolean {
  if (event.eventType === 'test') return true;
  if (event.eventType === 'backup_success') {
    return channel.notifyOnSuccess;
  }
  if (event.eventType === 'anomaly_detected') {
    return channel.notifyOnAnomaly;
  }
  return channel.notifyOnFailure;
}

function formatSlackPayload(event: AlertEvent): Record<string, unknown> {
  const severityLabel =
    event.severity === 'high'
      ? 'HIGH'
      : event.severity === 'warning'
        ? 'WARNING'
        : 'INFO';
  return {
    text: `[VaultS3 ${severityLabel}] ${event.title}`,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: `[${severityLabel}] ${event.title}`
        }
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `${event.message}\n*Tenant:* ${event.tenantId}\n*Time:* ${event.occurredAt}`
        }
      }
    ]
  };
}

function formatTeamsPayload(event: AlertEvent): Record<string, unknown> {
  const themeColor =
    event.severity === 'high'
      ? 'BF2600'
      : event.severity === 'warning'
        ? 'FF8B00'
        : '0052CC';
  return {
    '@type': 'MessageCard',
    '@context': 'https://schema.org/extensions',
    themeColor,
    summary: `VaultS3: ${event.title}`,
    title: `VaultS3 — ${event.title}`,
    text: event.message,
    sections: [
      {
        facts: [
          { name: 'Severity', value: event.severity.toUpperCase() },
          { name: 'Tenant', value: event.tenantId },
          ...(event.runId ? [{ name: 'Run ID', value: event.runId }] : []),
          { name: 'Timestamp', value: event.occurredAt }
        ]
      }
    ]
  };
}

function formatGenericWebhookPayload(event: AlertEvent): Record<string, unknown> {
  return {
    source: 'vaults3',
    eventType: event.eventType,
    severity: event.severity,
    tenantId: event.tenantId,
    runId: event.runId,
    title: event.title,
    message: event.message,
    metadata: event.metadata ?? {},
    occurredAt: event.occurredAt
  };
}

export class AlertDispatcher {
  private readonly masterEncryptionKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly emailSender?: EmailSender;
  private readonly allowPrivateUrls: boolean;
  private readonly timeoutMs: number;

  constructor(deps: AlertDispatcherDeps) {
    this.masterEncryptionKey = deps.masterEncryptionKey;
    this.fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    this.emailSender = deps.emailSender;
    this.allowPrivateUrls = deps.allowPrivateUrls ?? false;
    this.timeoutMs = deps.timeoutMs ?? 8000;
  }

  public async dispatchToChannel(
    channel: AlertChannel,
    encryptedTarget: Buffer,
    event: AlertEvent
  ): Promise<AlertDispatchResult> {
    let target: string;
    try {
      target = decryptSecret(encryptedTarget, this.masterEncryptionKey).trim();
    } catch {
      return {
        channelId: channel.id,
        channelType: channel.channelType,
        delivered: false,
        error: 'Failed to decrypt alert channel destination'
      };
    }

    if (channel.channelType === 'email') {
      if (!target.includes('@')) {
        return {
          channelId: channel.id,
          channelType: channel.channelType,
          delivered: false,
          error: 'Invalid email recipient format'
        };
      }
      if (!this.emailSender) {
        return {
          channelId: channel.id,
          channelType: channel.channelType,
          delivered: false,
          error: 'Email sender is not configured'
        };
      }
      try {
        await this.emailSender.send({
          to: target,
          subject: `[VaultS3 ${event.severity.toUpperCase()}] ${event.title}`,
          text: `${event.message}\n\nTenant: ${event.tenantId}\nTime: ${event.occurredAt}`
        });
        return {
          channelId: channel.id,
          channelType: channel.channelType,
          delivered: true
        };
      } catch (err) {
        return {
          channelId: channel.id,
          channelType: channel.channelType,
          delivered: false,
          error: err instanceof Error ? err.message : 'Email delivery failed'
        };
      }
    }

    let safeUrl: URL;
    try {
      safeUrl = validateWebhookUrl(target, this.allowPrivateUrls);
    } catch (err) {
      return {
        channelId: channel.id,
        channelType: channel.channelType,
        delivered: false,
        error: err instanceof Error ? err.message : 'Webhook URL rejected by SSRF guard'
      };
    }

    const body =
      channel.channelType === 'slack'
        ? formatSlackPayload(event)
        : channel.channelType === 'teams'
          ? formatTeamsPayload(event)
          : formatGenericWebhookPayload(event);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(safeUrl.toString(), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'VaultS3-AlertDispatcher/1.0'
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: controller.signal
      });

      if (!response.ok) {
        return {
          channelId: channel.id,
          channelType: channel.channelType,
          delivered: false,
          error: `Webhook returned HTTP ${response.status}`
        };
      }

      return {
        channelId: channel.id,
        channelType: channel.channelType,
        delivered: true
      };
    } catch (err) {
      return {
        channelId: channel.id,
        channelType: channel.channelType,
        delivered: false,
        error: err instanceof Error ? err.message : 'Webhook dispatch failed'
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async dispatchEvent(
    channels: Array<{ channel: AlertChannel; encryptedTarget: Buffer }>,
    event: AlertEvent
  ): Promise<AlertDispatchResult[]> {
    const results: AlertDispatchResult[] = [];
    for (const entry of channels) {
      if (!shouldNotify(entry.channel, event)) {
        continue;
      }
      const res = await this.dispatchToChannel(entry.channel, entry.encryptedTarget, event);
      results.push(res);
    }
    return results;
  }
}
