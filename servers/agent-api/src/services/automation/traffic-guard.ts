import { createHash, randomBytes } from 'node:crypto';
import { getRedisClient } from '../../middleware/redis.js';
import { logger as rootLogger } from '../../observability/logger.js';

const log = rootLogger.child({ component: 'automation-traffic-guard' });

export const RATE_LIMIT_WINDOW_MS = 60_000;
export const RATE_LIMIT_AUDIT_TTL_SEC = 60;

export const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestScore = tonumber(oldest[2])
  local retry = math.ceil((oldestScore + window - now) / 1000)
  if retry < 1 then retry = 1 end
  return {0, retry}
end
redis.call('ZADD', key, now, ARGV[4])
redis.call('PEXPIRE', key, window + 5000)
return {1, 0}
`;

export interface RedisGuardClient {
  eval(script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown>;
  set(key: string, value: string, ...args: Array<string | number>): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

export interface TrafficGuardDeps {
  redis?: () => RedisGuardClient;
  now?: () => number;
}

export type DedupeAcquireState = 'ACQUIRED' | 'DUPLICATE' | 'REDIS_ERROR';
export type CooldownAcquireState = 'ACQUIRED' | 'ACTIVE' | 'REDIS_ERROR';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
  degraded?: boolean;
}

export function rateLimitRedisKey(triggerId: string): string {
  return `automation:webhook:rl:${triggerId}`;
}

export function rateLimitAuditRedisKey(triggerId: string): string {
  return `automation:webhook:rl-audit:${triggerId}`;
}

export function dedupeRedisKey(triggerId: string, dedupeKey: string): string {
  const hash = createHash('sha256').update(dedupeKey, 'utf8').digest('hex');
  return `automation:dedupe:${triggerId}:${hash}`;
}

export function cooldownRedisKey(triggerId: string): string {
  return `automation:cooldown:${triggerId}`;
}

/** Redis 原子 Lua 滑动窗口限流 + 限流审计节流 + 幂等去重/冷却占位（含进程内降级）。 */
export class AutomationTrafficGuard {
  private readonly redis: () => RedisGuardClient;
  private readonly now: () => number;
  private readonly fallbackWindows = new Map<string, number[]>();
  private readonly fallbackAudit = new Map<string, number>();

  constructor(deps: TrafficGuardDeps = {}) {
    this.redis = deps.redis ?? (() => getRedisClient() as unknown as RedisGuardClient);
    this.now = deps.now ?? (() => Date.now());
  }

  private fallbackRateLimit(key: string, limit: number, nowMs: number): RateLimitResult {
    const window = (this.fallbackWindows.get(key) ?? []).filter((ts) => ts > nowMs - RATE_LIMIT_WINDOW_MS);
    if (window.length >= limit) {
      const oldest = window[0] ?? nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - nowMs) / 1000));
      this.fallbackWindows.set(key, window);
      return { allowed: false, retryAfterSec, degraded: true };
    }
    window.push(nowMs);
    if (window.length > 1000) window.splice(0, window.length - 1000);
    this.fallbackWindows.set(key, window);
    return { allowed: true, retryAfterSec: 0, degraded: true };
  }

  async checkRateLimit(
    triggerId: string,
    limit: number,
    windowMs: number = RATE_LIMIT_WINDOW_MS,
  ): Promise<RateLimitResult> {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 30;
    const nowMs = this.now();
    const key = rateLimitRedisKey(triggerId);
    try {
      const raw = await this.redis().eval(
        SLIDING_WINDOW_LUA,
        1,
        key,
        nowMs,
        windowMs,
        safeLimit,
        `${nowMs}:${randomBytes(6).toString('hex')}`,
      );
      const tuple = Array.isArray(raw) ? (raw as unknown[]) : [];
      const allowed = Number(tuple[0]) === 1;
      const retryAfterSec = Math.max(1, Number(tuple[1] ?? 1));
      return { allowed, retryAfterSec: allowed ? 0 : retryAfterSec };
    } catch (err) {
      log.warn({ triggerId, guard: 'rate_limit', err }, 'automation rate limit degraded to in-memory window');
      return this.fallbackRateLimit(key, safeLimit, nowMs);
    }
  }

  /** 60s 限流审计节流：返回 true 表示本窗口首次命中，允许落库 1 条 SKIPPED_RATE_LIMITED。 */
  async shouldWriteRateLimitedAudit(triggerId: string): Promise<boolean> {
    const key = rateLimitAuditRedisKey(triggerId);
    const nowMs = this.now();
    try {
      const result = await this.redis().set(key, '1', 'EX', RATE_LIMIT_AUDIT_TTL_SEC, 'NX');
      return result === 'OK';
    } catch (err) {
      log.warn({ triggerId, guard: 'rate_limit_audit', err }, 'automation rate limit audit degraded to in-memory');
      const last = this.fallbackAudit.get(key);
      if (last !== undefined && last + RATE_LIMIT_AUDIT_TTL_SEC * 1000 > nowMs) return false;
      this.fallbackAudit.set(key, nowMs);
      return true;
    }
  }

  async acquireDedupe(
    triggerId: string,
    dedupeKey: string,
    windowSec: number,
    runId: string,
  ): Promise<{ state: DedupeAcquireState; redisKey: string }> {
    if (!dedupeKey || windowSec <= 0) return { state: 'ACQUIRED', redisKey: '' };
    const redisKey = dedupeRedisKey(triggerId, dedupeKey);
    try {
      const result = await this.redis().set(
        redisKey,
        runId,
        'EX',
        Math.max(1, Math.ceil(windowSec)),
        'NX',
      );
      return { state: result === 'OK' ? 'ACQUIRED' : 'DUPLICATE', redisKey };
    } catch (err) {
      log.warn({ triggerId, guard: 'dedupe', err }, 'automation dedupe degraded to database fallback');
      return { state: 'REDIS_ERROR', redisKey };
    }
  }

  /** 释放去重占位（派发失败或未实际执行时调用）。 */
  async releaseDedupe(triggerId: string, dedupeKey: string): Promise<void> {
    if (!dedupeKey) return;
    try {
      await this.redis().del(dedupeRedisKey(triggerId, dedupeKey));
    } catch (err) {
      log.warn({ triggerId, guard: 'dedupe_release', err }, 'automation dedupe release failed');
    }
  }

  async acquireCooldown(triggerId: string, cooldownSec: number): Promise<{ state: CooldownAcquireState }> {
    if (!Number.isFinite(cooldownSec) || cooldownSec <= 0) return { state: 'ACQUIRED' };
    try {
      const result = await this.redis().set(
        cooldownRedisKey(triggerId),
        '1',
        'EX',
        Math.max(1, Math.ceil(cooldownSec)),
        'NX',
      );
      return { state: result === 'OK' ? 'ACQUIRED' : 'ACTIVE' };
    } catch (err) {
      log.warn({ triggerId, guard: 'cooldown', err }, 'automation cooldown degraded to lastTriggeredAt snapshot');
      return { state: 'REDIS_ERROR' };
    }
  }

  /** 仅测试用：清理进程内降级状态。 */
  resetInMemoryState(): void {
    this.fallbackWindows.clear();
    this.fallbackAudit.clear();
  }
}

export const automationTrafficGuard = new AutomationTrafficGuard();
