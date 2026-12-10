import { ServiceError } from '../errors.js';
import type { ParsedTarget } from '../types.js';

/** 用户名字符集：首字符 `[A-Za-z0-9]`，其余 `[A-Za-z0-9._-]`。 */
export const TARGET_USER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** 主机字符集：`[A-Za-z0-9._:-]`。 */
export const TARGET_HOST_PATTERN = /^[A-Za-z0-9._:-]+$/;
/** IPv6 方括号形态：`[0-9A-Fa-f:]`。 */
export const TARGET_IPV6_PATTERN = /^\[[0-9A-Fa-f:]+\]$/;
/** 任一 shell 元字符/空白（目标白名单直接拒绝）。 */
export const TARGET_FORBIDDEN_PATTERN = /[\s;|&$`'"\\<>(){}*?!#~]/;

function invalid(raw: string, reason: string): ServiceError {
  return new ServiceError(
    'SSH_TARGET_INVALID',
    `Invalid SSH target "${raw}": ${reason}.`,
    'Use "[user@]host" (SSH config alias or IPv6 "[...]" form); shell metacharacters and leading "-" are rejected.',
  );
}

/**
 * `[user@]host` 解析与白名单（契约 §3.1）。
 *
 * - 支持无 `@` 的 SSH Config 别名；
 * - 支持 `user@[2001:db8::1]` IPv6；
 * - 拒绝一切 shell 元字符、空白与首字符 `-`（`-oProxyCommand=...` 注入）。
 */
export function parseTarget(raw: string): ParsedTarget {
  if (typeof raw !== 'string' || raw.length === 0) throw invalid(String(raw), 'empty target');
  if (raw !== raw.trim()) throw invalid(raw, 'leading/trailing whitespace');
  if (raw.startsWith('-')) throw invalid(raw, 'target must not start with "-"');
  if (TARGET_FORBIDDEN_PATTERN.test(raw)) throw invalid(raw, 'forbidden shell metacharacter');

  const atIndex = raw.indexOf('@');
  if (atIndex === -1) {
    validateHost(raw, raw);
    return { target: raw, display: raw, host: raw };
  }

  if (raw.indexOf('@', atIndex + 1) !== -1) throw invalid(raw, 'multiple "@"');
  const user = raw.slice(0, atIndex);
  const host = raw.slice(atIndex + 1);
  if (!user) throw invalid(raw, 'missing user');
  if (!host) throw invalid(raw, 'missing host');
  if (!TARGET_USER_PATTERN.test(user)) throw invalid(raw, 'invalid user (must start [A-Za-z0-9], charset [A-Za-z0-9._-])');
  validateHost(host, raw);
  return { target: raw, display: raw, user, host };
}

function validateHost(host: string, raw: string): void {
  if (host.startsWith('-')) throw invalid(raw, 'host must not start with "-"');
  if (TARGET_IPV6_PATTERN.test(host)) return;
  if (host.includes('[') || host.includes(']')) throw invalid(raw, 'malformed IPv6 bracket host');
  if (!TARGET_HOST_PATTERN.test(host)) throw invalid(raw, 'invalid host (charset [A-Za-z0-9._:-])');
}
