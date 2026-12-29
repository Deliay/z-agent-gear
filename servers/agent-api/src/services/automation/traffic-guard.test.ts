import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  AutomationTrafficGuard,
  cooldownRedisKey,
  dedupeRedisKey,
  rateLimitRedisKey,
  type RedisGuardClient,
} from './traffic-guard.js';

class FakeGuardRedis implements RedisGuardClient {
  unavailable = false;
  private zsets = new Map<string, Array<{ member: string; score: number }>>();
  private kv = new Map<string, { value: string; expiresAt: number }>();
  now = () => Date.now();

  async eval(_script: string, _numkeys: number, ...args: Array<string | number>): Promise<unknown> {
    if (this.unavailable) throw new Error('redis down');
    const key = String(args[0]);
    const now = Number(args[1]);
    const window = Number(args[2]);
    const limit = Number(args[3]);
    const member = String(args[4]);
    const entries = (this.zsets.get(key) ?? []).filter((entry) => entry.score > now - window);
    if (entries.length >= limit) {
      const oldest = entries[0]!.score;
      this.zsets.set(key, entries);
      return [0, Math.max(1, Math.ceil((oldest + window - now) / 1000))];
    }
    entries.push({ member, score: now });
    this.zsets.set(key, entries);
    return [1, 0];
  }

  async set(key: string, value: string, ...args: Array<string | number>): Promise<unknown> {
    if (this.unavailable) throw new Error('redis down');
    const upper = args.map((arg) => String(arg).toUpperCase());
    const nx = upper.includes('NX');
    const exIndex = upper.indexOf('EX');
    const ttl = exIndex >= 0 ? Number(args[exIndex + 1]) : 0;
    const existing = this.kv.get(key);
    if (existing && existing.expiresAt <= this.now()) this.kv.delete(key);
    if (nx && this.kv.has(key)) return null;
    this.kv.set(key, { value, expiresAt: this.now() + ttl * 1000 });
    return 'OK';
  }

  async del(key: string): Promise<unknown> {
    if (this.unavailable) throw new Error('redis down');
    return this.kv.delete(key) ? 1 : 0;
  }
}

describe('AutomationTrafficGuard 限流/去重/冷却', () => {
  let redis: FakeGuardRedis;
  let nowMs: number;
  let guard: AutomationTrafficGuard;

  beforeEach(() => {
    redis = new FakeGuardRedis();
    nowMs = 1_000_000;
    redis.now = () => nowMs;
    guard = new AutomationTrafficGuard({ redis: () => redis, now: () => nowMs });
  });

  it('滑动窗口限流：2 次放行后第 3 次拒绝并返回正整数 retryAfterSec', async () => {
    expect((await guard.checkRateLimit('t1', 2)).allowed).toBe(true);
    nowMs += 1000;
    expect((await guard.checkRateLimit('t1', 2)).allowed).toBe(true);
    nowMs += 1000;
    const denied = await guard.checkRateLimit('t1', 2);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(rateLimitRedisKey('t1')).toBe('automation:webhook:rl:t1');
    nowMs += 60_000;
    expect((await guard.checkRateLimit('t1', 2)).allowed).toBe(true);
  });

  it('Redis 故障降级进程内滑动窗口（安全护栏不完全失效）', async () => {
    redis.unavailable = true;
    expect((await guard.checkRateLimit('t2', 2)).allowed).toBe(true);
    expect((await guard.checkRateLimit('t2', 2)).degraded).toBe(true);
    const denied = await guard.checkRateLimit('t2', 2);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterSec).toBeGreaterThanOrEqual(1);
  });

  it('60s 审计节流阀：窗口内仅首次 true', async () => {
    expect(await guard.shouldWriteRateLimitedAudit('t1')).toBe(true);
    expect(await guard.shouldWriteRateLimitedAudit('t1')).toBe(false);
    nowMs += 61_000;
    expect(await guard.shouldWriteRateLimitedAudit('t1')).toBe(true);
  });

  it('去重占位 NX、重复命中、失败可释放；冷却占位保留', async () => {
    const first = await guard.acquireDedupe('t1', 'key-1', 300, 'run1');
    expect(first.state).toBe('ACQUIRED');
    expect(first.redisKey).toBe(dedupeRedisKey('t1', 'key-1'));
    expect((await guard.acquireDedupe('t1', 'key-1', 300, 'run2')).state).toBe('DUPLICATE');
    await guard.releaseDedupe('t1', 'key-1');
    expect((await guard.acquireDedupe('t1', 'key-1', 300, 'run3')).state).toBe('ACQUIRED');

    expect((await guard.acquireCooldown('t1', 60)).state).toBe('ACQUIRED');
    expect((await guard.acquireCooldown('t1', 60)).state).toBe('ACTIVE');
    expect(cooldownRedisKey('t1')).toBe('automation:cooldown:t1');
  });

  it('Redis 故障时去重/冷却返回 REDIS_ERROR 由执行器回退数据库/旧快照', async () => {
    redis.unavailable = true;
    expect((await guard.acquireDedupe('t1', 'k', 60, 'r')).state).toBe('REDIS_ERROR');
    expect((await guard.acquireCooldown('t1', 60)).state).toBe('REDIS_ERROR');
  });
});
