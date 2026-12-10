import dns from 'node:dns';
import net from 'node:net';
import { config } from '../../config/index.js';
import { logger as rootLogger } from '../../observability/logger.js';

const log = rootLogger.child({ component: 'notification-webhook' });

export interface ResolvedWebhookTarget {
  url: URL;
  /** 已校验的目标 IP（供 undici 自定义 lookup 绑定，解析-校验-连接原子化） */
  addresses: Array<{ address: string; family: number }>;
}

const FORBIDDEN_CODE = 'WEBHOOK_URL_FORBIDDEN';

function forbidden(message = FORBIDDEN_CODE): Error {
  const error = new Error(message) as Error & { code: string };
  error.code = FORBIDDEN_CODE;
  return error;
}

let allowlistWarned = false;

/** 读取精确 `host:port` 白名单（逗号分隔；仅非生产生效） */
export function getSsrfAllowlist(): Set<string> {
  const raw = process.env.WEBHOOK_SSRF_ALLOWLIST ?? config.webhookSsrfAllowlist ?? '';
  if (!raw) return new Set();
  return new Set(
    raw
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
}

function effectivePort(url: URL): string {
  if (url.port) return url.port;
  return url.protocol === 'https:' ? '443' : '80';
}

function isAllowlisted(url: URL): boolean {
  // 生产环境恒不生效（D23）
  if (config.nodeEnv === 'production') return false;
  const hostPort = `${url.hostname.toLowerCase()}:${effectivePort(url)}`;
  const allowed = getSsrfAllowlist().has(hostPort);
  if (allowed && !allowlistWarned) {
    allowlistWarned = true;
    log.warn(
      { hostPort },
      'WEBHOOK_SSRF_ALLOWLIST active (non-production only); exact host:port exempt from IP range checks',
    );
  }
  return allowed;
}

function forbiddenHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === 'localhost') return true;
  if (host.endsWith('.localhost')) return true;
  if (host.endsWith('.internal')) return true;
  return false;
}

function ipv4ToInt(address: string): number | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    value = (value << 8) + octet;
  }
  return value >>> 0;
}

const BLOCKED_V4_RANGES: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  ['255.255.255.255', 32],
];

function cidrContains(base: string, prefix: number, address: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt === null) return false;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (address & mask) === (baseInt & mask);
}

function isBlockedIpv4(address: string): boolean {
  const value = ipv4ToInt(address);
  if (value === null) return true;
  return BLOCKED_V4_RANGES.some(([base, prefix]) => cidrContains(base, prefix, value));
}

function isBlockedIpv6(address: string): boolean {
  const value = address.toLowerCase().split('%')[0] as string;
  if (value === '::1' || value === '::') return true;
  // IPv4-mapped（::ffff:127.0.0.1）
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
  if (mapped) return isBlockedIpv4(mapped[1] as string);
  const firstGroup = value.split(':')[0] ?? '';
  const firstPart = parseInt(firstGroup || '0', 16);
  if ((firstPart & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((firstPart & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((firstPart & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

function isBlockedAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return isBlockedIpv4(address);
  if (family === 6) return isBlockedIpv6(address);
  return true;
}

/**
 * Webhook URL SSRF 校验（写入期 + 每次发送前双重校验）。
 *
 * 步骤：协议/凭据/主机名 → （非生产精确 `host:port` 白名单）→ DNS 解析逐 IP 校验 →
 * 返回已校验 IP 供连接绑定（防 DNS rebinding）。
 *
 * 抛出带 `.code='WEBHOOK_URL_FORBIDDEN'` 的错误。
 */
export async function assertSafeWebhookUrl(rawUrl: string): Promise<ResolvedWebhookTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw forbidden();
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw forbidden();
  if (url.username || url.password) throw forbidden();
  if (!url.hostname) throw forbidden();

  const hostname = url.hostname.toLowerCase();
  if (forbiddenHostname(hostname)) throw forbidden();

  const exempt = isAllowlisted(url);
  const lookupHost = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;

  let resolved: Array<{ address: string; family: number }>;
  if (net.isIP(lookupHost)) {
    resolved = [{ address: lookupHost, family: net.isIP(lookupHost) }];
  } else {
    try {
      resolved = await dns.promises.lookup(lookupHost, { all: true });
    } catch {
      throw forbidden();
    }
  }
  if (resolved.length === 0) throw forbidden();

  if (!exempt) {
    for (const entry of resolved) {
      if (isBlockedAddress(entry.address)) throw forbidden();
    }
  }

  return { url, addresses: resolved };
}

export function isWebhookUrlForbiddenError(error: unknown): boolean {
  return Boolean(error) && (error as { code?: string }).code === FORBIDDEN_CODE;
}

/** 供 undici Agent `connect.lookup` 绑定：只返回已校验地址 */
export function boundLookup(
  addresses: Array<{ address: string; family: number }>,
): (
  hostname: string,
  options: { all?: boolean },
  callback: (error: NodeJS.ErrnoException | null, address: string | Array<{ address: string; family: number }>, family?: number) => void,
) => void {
  return (_hostname, options, callback) => {
    const first = addresses[0];
    if (!first) {
      const error = new Error('WEBHOOK_URL_FORBIDDEN') as NodeJS.ErrnoException;
      error.code = 'ENOTFOUND';
      callback(error, '', 0);
      return;
    }
    if (options?.all) {
      callback(null, addresses);
      return;
    }
    callback(null, first.address, first.family);
  };
}
