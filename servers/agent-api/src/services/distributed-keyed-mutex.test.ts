import { describe, it, expect, vi } from 'vitest';
import { DistributedKeyedMutex } from './distributed-keyed-mutex.js';
import { LockAcquireTimeoutError } from './distributed-lock.js';
import { FakeRedis } from './fake-redis.js';

function createLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

describe('DistributedKeyedMutex', () => {
  it('serializes same key locally and across two instances sharing Redis; different keys run concurrently', async () => {
    const redis = new FakeRedis();
    const a = new DistributedKeyedMutex({ redis, logger: createLogger(), renewIntervalMs: 100_000 });
    const b = new DistributedKeyedMutex({ redis, logger: createLogger(), renewIntervalMs: 100_000 });
    const events: string[] = [];

    const first = a.runExclusive('cloud-host:host:h1', async () => {
      events.push('a:start');
      await new Promise((resolve) => setTimeout(resolve, 25));
      events.push('a:end');
    });
    const second = b.runExclusive('cloud-host:host:h1', async () => {
      events.push('b:start');
      events.push('b:end');
    });
    const other = b.runExclusive('cloud-host:host:h2', async () => {
      events.push('other');
    });

    await Promise.all([first, second, other]);
    expect(events.indexOf('a:start')).toBeLessThan(events.indexOf('a:end'));
    expect(events.indexOf('a:end')).toBeLessThan(events.indexOf('b:start'));
    expect(events.indexOf('other')).toBeLessThan(events.indexOf('a:end') + 1);
    // 锁键已释放
    expect(redis.exists('agent-api:lock:cloud-host:host:h1')).toBe(false);
    expect(redis.setLog.some((entry) => entry.key === 'agent-api:lock:cloud-host:host:h1')).toBe(true);
  });

  it('preserves non-reentrant error semantics', async () => {
    const mutex = new DistributedKeyedMutex({ redis: new FakeRedis(), logger: createLogger() });
    await expect(
      mutex.runExclusive('k', () => mutex.runExclusive('k', async () => 'nested')),
    ).rejects.toThrow('KeyedMutex re-entrant lock detected for key: k');
  });

  it('throws LockAcquireTimeoutError when waiting exceeds waitMs', async () => {
    const redis = new FakeRedis();
    redis.seed('agent-api:lock:cloud-host:host:h1', 'other', 30_000);
    const mutex = new DistributedKeyedMutex({
      redis,
      logger: createLogger(),
      renewIntervalMs: 100_000,
    });
    await expect(
      mutex.runExclusive('cloud-host:host:h1', async () => 'never', { waitMs: 30 }),
    ).rejects.toBeInstanceOf(LockAcquireTimeoutError);
  });

  it('falls back to local mutex and logs when Redis is unavailable', async () => {
    const redis = new FakeRedis();
    redis.unavailable = true;
    const logger = createLogger();
    const mutex = new DistributedKeyedMutex({ redis, logger });
    await expect(mutex.runExclusive('cloud-host:host:h1', async () => 'ok')).resolves.toBe('ok');
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'backend-unavailable' }),
      expect.any(String),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'fallback-local' }),
      expect.any(String),
    );
  });

  it('uses keyBuilder and default/override waitMs', async () => {
    const redis = new FakeRedis();
    redis.seed('agent-api:lock:custom:key', 'other', 30_000);
    const mutex = new DistributedKeyedMutex({
      redis,
      logger: createLogger(),
      keyBuilder: (key) => `custom:${key}`,
      waitMs: 25,
      renewIntervalMs: 100_000,
    });
    await expect(mutex.runExclusive('key', async () => 'x')).rejects.toBeInstanceOf(
      LockAcquireTimeoutError,
    );
  });
});
