import { randomBytes } from 'node:crypto';
import { config } from '../config/index.js';
import { getRedisClient } from '../middleware/redis.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';

export const DISTRIBUTED_LOCK_KEY_PREFIX = 'agent-api:lock:';

/** 安全释放：仅 token 匹配时删除锁。 */
export const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
else
  return 0
end
`.trim();

/** 续租：仅 token 匹配时 PEXPIRE。 */
export const RENEW_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
else
  return 0
end
`.trim();

/**
 * 获取侧原子操作（single-flight 双侧协议之一）：
 * - 锁不存在 → SET lockKey token PX ttlMs 并清理旧 pending，返回 ACQUIRED；
 * - 锁存在 → SET pendingKey "1" PX pendingTtlMs，返回 MARKED_PENDING。
 * pending TTL 统一毫秒 PX 口径（MODEL_REFRESH_PENDING_TTL_MS）。
 */
export const TRY_ACQUIRE_OR_MARK_PENDING_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 0 then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  redis.call('DEL', KEYS[2])
  return 'ACQUIRED'
else
  redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
  return 'MARKED_PENDING'
end
`.trim();

/**
 * 释放侧原子操作（single-flight 双侧协议之二）：
 * - token 不匹配 → LOST（不删锁、不删 pending）；
 * - 匹配且 pending 存在 → 删 pending 保持锁，返回 CONTINUE；
 * - 匹配且无 pending → 删锁返回 RELEASED。
 */
export const RELEASE_OR_CONTINUE_SCRIPT = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then
  return 'LOST'
end
if redis.call('EXISTS', KEYS[2]) == 1 then
  redis.call('DEL', KEYS[2])
  return 'CONTINUE'
end
redis.call('DEL', KEYS[1])
return 'RELEASED'
`.trim();

export class LockAcquireTimeoutError extends Error {
  constructor(
    public readonly key: string,
    public readonly waitMs: number,
  ) {
    super(`lock acquire timeout for key: ${key} after ${waitMs}ms`);
    this.name = 'LockAcquireTimeoutError';
  }
}

export class LockBackendUnavailableError extends Error {
  constructor(message = 'distributed lock backend unavailable', options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LockBackendUnavailableError';
  }
}

export interface RedisLockClient {
  set(key: string, value: string, ...args: Array<string | number>): Promise<string | null>;
  eval(script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown>;
}

export interface AcquireLockOptions {
  ttlMs?: number;
  waitMs?: number;
  renewIntervalMs?: number;
}

export interface TryAcquireLockOptions {
  ttlMs?: number;
  renewIntervalMs?: number;
}

export interface AcquireOrMarkPendingOptions {
  ttlMs?: number;
  pendingTtlMs?: number;
  renewIntervalMs?: number;
}

export type AcquireOrMarkPendingResult =
  | { status: 'ACQUIRED'; handle: DistributedLockHandle }
  | { status: 'MARKED_PENDING' };

export type ReleaseOrContinueResult = 'CONTINUE' | 'RELEASED' | 'LOST';

export interface DistributedLockHandle {
  readonly key: string;
  readonly token: string;
  readonly lost: boolean;
  /** 停止本 handle 的续租定时器（不删除锁）。 */
  stopRenewal(): void;
  /** 安全释放锁（仅删除自身 token）。 */
  release(): Promise<boolean>;
}

class DistributedLockHandleImpl implements DistributedLockHandle {
  public lost = false;
  private renewTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly lock: DistributedLock,
    public readonly key: string,
    public readonly token: string,
  ) {}

  startRenewal(ttlMs: number, renewIntervalMs: number): void {
    this.stopRenewal();
    const interval = Math.max(1, renewIntervalMs);
    this.renewTimer = setInterval(() => {
      if (this.lost) return;
      void this.lock.renewHandle(this, ttlMs).catch(() => undefined);
    }, interval);
    this.renewTimer.unref?.();
  }

  stopRenewal(): void {
    if (this.renewTimer) {
      clearInterval(this.renewTimer);
      this.renewTimer = null;
    }
  }

  async release(): Promise<boolean> {
    return this.lock.releaseHandle(this);
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class DistributedLock {
  private readonly redisOverride?: RedisLockClient;
  private readonly prefix: string;
  private readonly logger: ObservationLogger;

  constructor(options: {
    redis?: RedisLockClient;
    prefix?: string;
    logger?: ObservationLogger;
  } = {}) {
    this.redisOverride = options.redis;
    this.prefix = options.prefix ?? DISTRIBUTED_LOCK_KEY_PREFIX;
    const baseLogger =
      options.logger ??
      (rootLogger.child({ component: 'distributed-lock' }) as unknown as ObservationLogger);
    const childable = baseLogger as unknown as {
      child?: (bindings: Record<string, unknown>) => ObservationLogger;
    };
    this.logger =
      typeof childable.child === 'function'
        ? childable.child({ component: 'distributed-lock' })
        : baseLogger;
  }

  private fullKey(key: string): string {
    return key.startsWith('agent-api:') ? key : `${this.prefix}${key}`;
  }

  private client(): RedisLockClient {
    if (this.redisOverride) return this.redisOverride;
    try {
      return getRedisClient() as unknown as RedisLockClient;
    } catch (err) {
      this.logger.warn(
        { component: 'distributed-lock', event: 'backend-unavailable', err },
        'redis unavailable for distributed lock',
      );
      throw new LockBackendUnavailableError('distributed lock backend unavailable', {
        cause: err,
      });
    }
  }

  private async runRedis<T>(operation: (client: RedisLockClient) => Promise<T>): Promise<T> {
    try {
      return await operation(this.client());
    } catch (err) {
      if (err instanceof LockBackendUnavailableError) throw err;
      this.logger.warn(
        { component: 'distributed-lock', event: 'backend-unavailable', err },
        'redis command failed for distributed lock',
      );
      throw new LockBackendUnavailableError('distributed lock backend unavailable', {
        cause: err,
      });
    }
  }

  async acquire(key: string, options: AcquireLockOptions = {}): Promise<DistributedLockHandle> {
    const ttlMs = options.ttlMs ?? config.distributedLockTtlMs ?? 30_000;
    const waitMs = options.waitMs ?? config.distributedLockWaitMs ?? 30_000;
    const renewIntervalMs =
      options.renewIntervalMs ?? config.distributedLockRenewIntervalMs ?? 10_000;
    const lockKey = this.fullKey(key);
    const token = randomBytes(16).toString('hex');
    const deadline = Date.now() + waitMs;
    for (;;) {
      const result = await this.runRedis((client) =>
        client.set(lockKey, token, 'PX', ttlMs, 'NX'),
      );
      if (result === 'OK') {
        const handle = new DistributedLockHandleImpl(this, lockKey, token);
        handle.startRenewal(ttlMs, renewIntervalMs);
        return handle;
      }
      if (Date.now() >= deadline) {
        this.logger.warn(
          { component: 'distributed-lock', event: 'acquire-timeout', key: lockKey, waitMs },
          'distributed lock acquire timed out',
        );
        throw new LockAcquireTimeoutError(lockKey, waitMs);
      }
      const remaining = Math.max(1, deadline - Date.now());
      await defaultSleep(Math.min(remaining, 25 + Math.floor(Math.random() * 25)));
    }
  }

  async tryAcquire(
    key: string,
    options: TryAcquireLockOptions = {},
  ): Promise<DistributedLockHandle | null> {
    const ttlMs = options.ttlMs ?? config.distributedLockTtlMs ?? 30_000;
    const renewIntervalMs =
      options.renewIntervalMs ?? config.distributedLockRenewIntervalMs ?? 10_000;
    const lockKey = this.fullKey(key);
    const token = randomBytes(16).toString('hex');
    const result = await this.runRedis((client) =>
      client.set(lockKey, token, 'PX', ttlMs, 'NX'),
    );
    if (result !== 'OK') return null;
    const handle = new DistributedLockHandleImpl(this, lockKey, token);
    handle.startRenewal(ttlMs, renewIntervalMs);
    return handle;
  }

  async tryAcquireOrMarkPending(
    lockKeyInput: string,
    pendingKeyInput: string,
    options: AcquireOrMarkPendingOptions = {},
  ): Promise<AcquireOrMarkPendingResult> {
    const ttlMs = options.ttlMs ?? config.distributedLockTtlMs ?? 30_000;
    const pendingTtlMs = options.pendingTtlMs ?? config.modelRefreshPendingTtlMs ?? 300_000;
    const renewIntervalMs =
      options.renewIntervalMs ?? config.distributedLockRenewIntervalMs ?? 10_000;
    const lockKey = this.fullKey(lockKeyInput);
    const pendingKey = this.fullKey(pendingKeyInput);
    const token = randomBytes(16).toString('hex');
    const result = await this.runRedis((client) =>
      client.eval(TRY_ACQUIRE_OR_MARK_PENDING_SCRIPT, 2, lockKey, pendingKey, token, ttlMs, pendingTtlMs),
    );
    if (result === 'ACQUIRED') {
      const handle = new DistributedLockHandleImpl(this, lockKey, token);
      handle.startRenewal(ttlMs, renewIntervalMs);
      return { status: 'ACQUIRED', handle };
    }
    if (result === 'MARKED_PENDING') return { status: 'MARKED_PENDING' };
    throw new LockBackendUnavailableError('unexpected acquire-or-mark-pending result');
  }

  async releaseOrContinue(
    handle: DistributedLockHandle,
    pendingKeyInput: string,
  ): Promise<ReleaseOrContinueResult> {
    const pendingKey = this.fullKey(pendingKeyInput);
    let result: unknown;
    try {
      result = await this.client().eval(
        RELEASE_OR_CONTINUE_SCRIPT,
        2,
        handle.key,
        pendingKey,
        handle.token,
      );
    } catch (err) {
      this.logger.warn(
        { component: 'distributed-lock', event: 'release-failed', key: handle.key, err },
        'redis release-or-continue failed',
      );
      handle.stopRenewal();
      return 'LOST';
    }
    if (result === 'CONTINUE') return 'CONTINUE';
    if (result === 'RELEASED') {
      handle.stopRenewal();
      return 'RELEASED';
    }
    if (result === 'LOST') {
      handle.stopRenewal();
      if (!handle.lost) {
        (handle as { lost: boolean }).lost = true;
        this.logger.warn(
          { component: 'distributed-lock', event: 'lease-lost', key: handle.key },
          'distributed lock lease lost',
        );
      }
      return 'LOST';
    }
    handle.stopRenewal();
    return 'LOST';
  }

  async renewHandle(handle: DistributedLockHandle, ttlMs: number): Promise<boolean> {
    try {
      const result = await this.client().eval(RENEW_SCRIPT, 1, handle.key, handle.token, ttlMs);
      if (result === 1) return true;
      handle.stopRenewal();
      (handle as { lost: boolean }).lost = true;
      this.logger.warn(
        { component: 'distributed-lock', event: 'lease-lost', key: handle.key },
        'distributed lock lease lost',
      );
      return false;
    } catch (err) {
      this.logger.warn(
        { component: 'distributed-lock', event: 'lease-renew-failed', key: handle.key, err },
        'distributed lock lease renew failed',
      );
      return false;
    }
  }

  async releaseHandle(handle: DistributedLockHandle): Promise<boolean> {
    try {
      const result = await this.client().eval(RELEASE_SCRIPT, 1, handle.key, handle.token);
      handle.stopRenewal();
      return result === 1;
    } catch (err) {
      this.logger.warn(
        { component: 'distributed-lock', event: 'release-failed', key: handle.key, err },
        'distributed lock release failed',
      );
      handle.stopRenewal();
      return false;
    }
  }

  async withLock<T>(
    key: string,
    task: () => Promise<T>,
    options: AcquireLockOptions = {},
  ): Promise<T> {
    const handle = await this.acquire(key, options);
    try {
      return await task();
    } finally {
      await handle.release();
    }
  }
}
