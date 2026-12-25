import { lookup } from 'node:dns/promises';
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
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // Current network, RFC1918, loopback
  if (a === 169 && b === 254) return true; // Cloud metadata / link-local
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true; // Carrier-grade NAT
  if (a !== undefined && a >= 224) return true; // Multicast & reserved
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA (fc00::/7)
  if (/^fe[89ab][0-9a-f]:/.test(normalized)) return true; // Link-local (fe80::/10)
  if (normalized.startsWith('ff')) return true; // Multicast (ff00::/8)
  if (normalized.startsWith('2001:db8:')) return true; // Documentation
  if (normalized.startsWith('64:ff9b:')) return true; // NAT64
  const mappedPrefix = '::ffff:';
  if (normalized.startsWith(mappedPrefix)) {
    const rest = normalized.slice(mappedPrefix.length);
    if (net.isIPv4(rest)) {
      return isPrivateIpv4(rest);
    }
    const hexMatch = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1]!, 16);
      const lo = Number.parseInt(hexMatch[2]!, 16);
      const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateIpv4(v4);
    }
    return true;
  }
  return false;
}

function isBlockedIpAddress(ip: string): boolean {
  const ver = net.isIP(ip);
  if (ver === 4) return isPrivateIpv4(ip);
  if (ver === 6) return isPrivateIpv6(ip);
  return true;
}

/**
 * Resolves a webhook hostname via DNS and verifies every returned IP address is public.
 * Mitigates DNS-based SSRF attacks where an attacker domain points to 169.254.169.254 or 127.0.0.1.
 */
export async function assertWebhookTargetPublicDns(hostname: string): Promise<void> {
  const cleaned = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(cleaned) !== 0) {
    if (isBlockedIpAddress(cleaned)) {
      throw new Error('Webhook target IP address is blocked by SSRF policy');
    }
    return;
  }
  const records = await lookup(cleaned, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error('Webhook target hostname could not be resolved');
  }
  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      throw new Error('Webhook target resolves to a private or reserved IP address');
    }
  }
}

/**
 * Validates outbound webhook URLs against common SSRF vectors.
 * Blocks non-HTTP(S) schemes, embedded credentials, localhost, link-local metadata endpoints
 * (169.254.169.254), and RFC1918/ULA/reserved ranges unless explicitly allowed for local testing.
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

  if (parsed.username || parsed.password) {
    throw new Error('Webhook URLs must not contain embedded credentials');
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
    hostname === 'metadata' ||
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

function escapeSlackMrkdwn(input: string): string {
  return input.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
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
          text: `${escapeSlackMrkdwn(event.message)}\n*Tenant:* ${escapeSlackMrkdwn(event.tenantId)}\n*Time:* ${escapeSlackMrkdwn(event.occurredAt)}`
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
      // Perform DNS-level SSRF verification when executing live outbound HTTP requests
      if (!this.allowPrivateUrls && this.fetchImpl === globalThis.fetch) {
        await assertWebhookTargetPublicDns(safeUrl.hostname);
      }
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
