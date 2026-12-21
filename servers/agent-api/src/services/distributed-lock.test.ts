import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  DistributedLock,
  LockAcquireTimeoutError,
  LockBackendUnavailableError,
  RENEW_SCRIPT,
  TRY_ACQUIRE_OR_MARK_PENDING_SCRIPT,
  RELEASE_OR_CONTINUE_SCRIPT,
} from './distributed-lock.js';
import { FakeRedis } from './fake-redis.js';

function createLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

describe('DistributedLock', () => {
  let redis: FakeRedis;
  beforeEach(() => {
    redis = new FakeRedis();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('acquires with SET NX PX, waits on contention and releases only own token', async () => {
    const logger = createLogger();
    const lock = new DistributedLock({ redis, logger });
    const handle = await lock.acquire('cloud-host:host:h1', {
      ttlMs: 500,
      waitMs: 100,
      renewIntervalMs: 100_000,
    });
    expect(handle.key).toBe('agent-api:lock:cloud-host:host:h1');
    expect(redis.get(handle.key)).toBe(handle.token);
    expect(redis.pttl(handle.key)).toBeGreaterThan(0);
    expect(redis.pttl(handle.key)).toBeLessThanOrEqual(500);

    // 另一实例争用同一 key 超时
    const lock2 = new DistributedLock({ redis, logger });
    await expect(
      lock2.acquire('cloud-host:host:h1', { ttlMs: 500, waitMs: 30, renewIntervalMs: 100_000 }),
    ).rejects.toBeInstanceOf(LockAcquireTimeoutError);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'acquire-timeout', key: handle.key }),
      expect.any(String),
    );

    // 非阻塞 tryAcquire 返回 null
    expect(
      await lock2.tryAcquire('cloud-host:host:h1', { ttlMs: 500, renewIntervalMs: 100_000 }),
    ).toBeNull();

    // 安全释放只删自身 token
    redis.seed(handle.key, 'other-token', 500);
    expect(await handle.release()).toBe(false);
    expect(redis.get(handle.key)).toBe('other-token');
    handle.stopRenewal();

    // 恢复自有 token 后释放成功，等待者随后可获取
    redis.seed(handle.key, handle.token, 500);
    const waiting = lock2.acquire('cloud-host:host:h1', {
      ttlMs: 500,
      waitMs: 300,
      renewIntervalMs: 100_000,
    });
    setTimeout(() => void handle.release(), 30);
    const second = await waiting;
    expect(redis.get(second.key)).toBe(second.token);
    await second.release();
    expect(redis.exists(second.key)).toBe(false);
  });

  it('renews lease during hold and marks lost + warns when lease disappears', async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const fake = new FakeRedis(() => Date.now());
    const logger = createLogger();
    const lock = new DistributedLock({ redis: fake, logger });
    const handle = await lock.acquire('cloud-storage-reconcile', {
      ttlMs: 100,
      waitMs: 100,
      renewIntervalMs: 30,
    });
    const firstExpiry = fake.pttl(handle.key);
    await vi.advanceTimersByTimeAsync(35);
    expect(fake.evalLog.some((entry) => entry.script === RENEW_SCRIPT)).toBe(true);
    expect(fake.pttl(handle.key)).toBeGreaterThan(90);
    expect(handle.lost).toBe(false);

    // 锁被外部删除 → 续租检测到丢锁并告警（不抛业务）
    fake.del(handle.key);
    await vi.advanceTimersByTimeAsync(35);
    expect(handle.lost).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'lease-lost', key: handle.key }),
      expect.any(String),
    );
    void now;
  });

  it('tryAcquireOrMarkPending / releaseOrContinue implements bilateral single-flight protocol with PX pending TTL', async () => {
    const redis2 = new FakeRedis();
    const lockA = new DistributedLock({ redis: redis2, logger: createLogger() });
    const lockB = new DistributedLock({ redis: redis2, logger: createLogger() });
    const lockKey = 'model-refresh:tenant:t1';
    const pendingKey = 'agent-api:model-refresh:pending:tenant:t1';

    // 旧 pending 在获取成功时被清理
    redis2.seed(pendingKey, '1', 1000);
    const first = await lockA.tryAcquireOrMarkPending(lockKey, pendingKey, {
      ttlMs: 30_000,
      pendingTtlMs: 300_000,
      renewIntervalMs: 100_000,
    });
    expect(first.status).toBe('ACQUIRED');
    if (first.status !== 'ACQUIRED') throw new Error('expected acquired');
    expect(redis2.exists(pendingKey)).toBe(false);
    expect(redis2.evalLog.at(-1)?.script).toBe(TRY_ACQUIRE_OR_MARK_PENDING_SCRIPT);
    expect(redis2.evalLog.at(-1)?.argv).toEqual([
      first.handle.token,
      30_000,
      300_000,
    ]);

    // 持有者存在 → 并发触发写 pending 标记（PX 毫秒，TTL ≤ pendingTtlMs）
    const second = await lockB.tryAcquireOrMarkPending(lockKey, pendingKey, {
      ttlMs: 30_000,
      pendingTtlMs: 300_000,
      renewIntervalMs: 100_000,
    });
    expect(second).toEqual({ status: 'MARKED_PENDING' });
    expect(redis2.get(pendingKey)).toBe('1');
    const ttl = redis2.pttl(pendingKey);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(300_000);

    // 释放侧 CONTINUE：删 pending 保持锁；下一轮再 RELEASED 删锁
    const continueResult = await lockA.releaseOrContinue(first.handle, pendingKey);
    expect(continueResult).toBe('CONTINUE');
    expect(redis2.exists(pendingKey)).toBe(false);
    expect(redis2.exists(first.handle.key)).toBe(true);
    expect(redis2.evalLog.at(-1)?.script).toBe(RELEASE_OR_CONTINUE_SCRIPT);

    // 伪造 token → LOST 不删锁
    const forged = {
      key: first.handle.key,
      token: 'forged',
      lost: false,
      stopRenewal: vi.fn(),
      release: vi.fn(),
    };
    expect(await lockB.releaseOrContinue(forged, pendingKey)).toBe('LOST');
    expect(redis2.exists(first.handle.key)).toBe(true);

    const released = await lockA.releaseOrContinue(first.handle, pendingKey);
    expect(released).toBe('RELEASED');
    expect(redis2.exists(first.handle.key)).toBe(false);

    // 先写 pending 后释放（获取/释放竞态）→ 释放返回 CONTINUE 不丢唤醒
    const again = await lockA.tryAcquireOrMarkPending(lockKey, pendingKey, {
      ttlMs: 30_000,
      pendingTtlMs: 300_000,
      renewIntervalMs: 100_000,
    });
    if (again.status !== 'ACQUIRED') throw new Error('expected acquired');
    expect(
      (
        await lockB.tryAcquireOrMarkPending(lockKey, pendingKey, {
          ttlMs: 30_000,
          pendingTtlMs: 300_000,
          renewIntervalMs: 100_000,
        })
      ).status,
    ).toBe('MARKED_PENDING');
    expect(await lockA.releaseOrContinue(again.handle, pendingKey)).toBe('CONTINUE');
    expect(redis2.exists(pendingKey)).toBe(false);
    // 清理
    expect(await lockA.releaseOrContinue(again.handle, pendingKey)).toBe('RELEASED');
  });

  it('classifies redis backend failures as LockBackendUnavailableError', async () => {
    const fake = new FakeRedis();
    fake.unavailable = true;
    const logger = createLogger();
    const lock = new DistributedLock({ redis: fake, logger });
    await expect(
      lock.acquire('cloud-host:host:h1', { waitMs: 50, ttlMs: 100, renewIntervalMs: 100_000 }),
    ).rejects.toBeInstanceOf(LockBackendUnavailableError);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'backend-unavailable' }),
      expect.any(String),
    );
  });
});
