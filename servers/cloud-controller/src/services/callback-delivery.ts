import type { CallbackEventType, CallbackTarget } from '../models/callback-outbox.js';

export type { CallbackEventType, CallbackTarget };

export type CallbackDeliveryResult =
  | { ok: true }
  | { ok: false; retryable: boolean; status?: number; error: string };

/**
 * HTTP 状态码分类：
 * - 2xx 成功；
 * - 408/429/5xx 可重试；
 * - 其余 4xx 不可重试（目标端明确拒绝，死信隔离）。
 */
export function classifyHttpStatus(status: number): { ok: boolean; retryable: boolean } {
  if (status >= 200 && status < 300) return { ok: true, retryable: false };
  if (status === 408 || status === 429 || status >= 500) {
    return { ok: false, retryable: true };
  }
  return { ok: false, retryable: false };
}

/** 事件 ID 规则（唯一索引幂等基础；包含 hostId 与 containerId）。 */
export function buildEventId(
  eventType: CallbackEventType,
  hostId: string,
  containerId: string,
): string {
  return `${eventType}:${hostId}:${containerId}`;
}

/** 截断并脱敏错误摘要：仅保留可读摘要（≤ max 字符），绝不含 Bearer/token。 */
export function truncateLastError(input: unknown, max = 500): string {
  const raw =
    input instanceof Error
      ? input.message
      : typeof input === 'string'
        ? input
        : input === null || input === undefined
          ? ''
          : String(input);
  const sanitized = raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(authorization|token|password|secret|api[-_]?key)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  const limit = Math.max(0, max);
  return sanitized.length > limit ? sanitized.slice(0, limit) : sanitized;
}

/** 同主机事件排序优先级：ready 先于 terminal（revoke 只属于 admin-api）。 */
export function eventPriority(eventType: CallbackEventType): number {
  if (eventType === 'cloud-host.ready') return 0;
  if (eventType === 'cloud-host.terminal') return 1;
  return 2;
}

/**
 * 指数退避（base 1s 指数增长、受 backoffMax 上限约束、±20% 抖动）。
 * `attempts` 为本次失败后的累计尝试次数（≥1）。
 */
export function computeBackoffMs(
  attempts: number,
  maxMs: number,
  random: () => number = Math.random,
): number {
  const exponent = Math.max(0, Math.min(30, attempts - 1));
  const base = Math.min(maxMs, 1000 * 2 ** exponent);
  const jitter = 0.8 + Math.min(1, Math.max(0, random())) * 0.4;
  return Math.round(base * jitter);
}
