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

/**
 * IPv6 → 16 字节（支持 `::` 压缩、尾部点分 IPv4、zone id）。
 * 解析失败返回 null（调用方按「不可信」拒绝）。
 */
function parseIpv6ToBytes(address: string): number[] | null {
  let value = address.trim().toLowerCase();
  const zoneIndex = value.indexOf('%');
  if (zoneIndex >= 0) value = value.slice(0, zoneIndex);
  if (!value || !value.includes(':')) return null;

  // 尾部点分 IPv4（::ffff:127.0.0.1 / ::127.0.0.1）→ 两个十六进制 group
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':');
    if (lastColon < 0) return null;
    const v4Int = ipv4ToInt(value.slice(lastColon + 1));
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    value = `${value.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = value.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2) {
    if (missing < 1) return null;
  } else if (missing !== 0) {
    return null;
  }
  const groups = [
    ...head,
    ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => '0'),
    ...tail,
  ];
  if (groups.length !== 8) return null;

  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    const parsed = Number.parseInt(group, 16);
    bytes.push((parsed >> 8) & 0xff, parsed & 0xff);
  }
  return bytes;
}

function bytesEqual(bytes: number[], start: number, expected: number[]): boolean {
  return expected.every((byte, index) => bytes[start + index] === byte);
}

function ipv4FromBytes(bytes: number[], offset: number): string {
  return `${bytes[offset]}.${bytes[offset + 1]}.${bytes[offset + 2]}.${bytes[offset + 3]}`;
}

function isBlockedIpv6(address: string): boolean {
  const bytes = parseIpv6ToBytes(address);
  if (!bytes) return true;

  // :: （未指定）与 ::1（环回）
  if (bytes.every((byte) => byte === 0)) return true;
  if (bytesEqual(bytes, 0, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])) return true;

  // IPv4-mapped ::ffff:0:0/96（URL 会规范化为十六进制组，如 ::ffff:7f00:1）
  if (bytesEqual(bytes, 0, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff])) {
    return isBlockedIpv4(ipv4FromBytes(bytes, 12));
  }
  // IPv4-compatible ::/96（::127.0.0.1 → ::7f00:1）；排除已处理的 :: / ::1
  if (bytesEqual(bytes, 0, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])) {
    return isBlockedIpv4(ipv4FromBytes(bytes, 12));
  }
  // NAT64 64:ff9b::/96 与其本地前缀 64:ff9b:1::/48
  if (bytesEqual(bytes, 0, [0x00, 0x64, 0xff, 0x9b])) {
    if (bytesEqual(bytes, 4, [0, 0, 0, 0, 0, 0, 0, 0])) {
      return isBlockedIpv4(ipv4FromBytes(bytes, 12));
    }
    if (bytes[4] === 0 && bytes[5] === 1) return true;
    return false;
  }
  // 6to4 2002::/16：内嵌 IPv4 位于第 2~5 字节
  if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    return isBlockedIpv4(ipv4FromBytes(bytes, 2));
  }
  // Teredo 2001::/32：内嵌 IPv4 语义复杂，整体拒绝
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0 && bytes[3] === 0) return true;

  // fc00::/7 unique local / fe80::/10 link-local / ff00::/8 multicast
  if ((bytes[0]! & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true;
  if (bytes[0] === 0xff) return true;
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
