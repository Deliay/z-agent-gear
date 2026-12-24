import { config } from '../config/index.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import { KeyedMutex } from './keyed-mutex.js';
import {
  DistributedLock,
  LockBackendUnavailableError,
  type RedisLockClient,
} from './distributed-lock.js';

export interface DistributedKeyedMutexOptions {
  keyBuilder?: (key: string) => string;
  ttlMs?: number;
  renewIntervalMs?: number;
  waitMs?: number;
  fallbackToLocal?: boolean;
  redis?: RedisLockClient;
  logger?: ObservationLogger;
}

/**
 * 进程内排队 + 跨副本 Redis 分布式锁组合原语：
 * 1. 先经本地 `KeyedMutex` 按 key 排队（保留非可重入语义与本地串行）；
 * 2. 命中本地队列后经 `DistributedLock.acquire` 争用跨副本锁（有界等待）；
 * 3. Redis 不可用时按配置回退本地 `KeyedMutex` 执行并告警（协调精度降级）。
 */
export class DistributedKeyedMutex {
  private readonly local = new KeyedMutex();
  private readonly distributed: DistributedLock;
  private readonly logger: ObservationLogger;
  private readonly keyBuilder?: (key: string) => string;
  private readonly ttlMs: number;
  private readonly renewIntervalMs: number;
  private readonly waitMs: number;
  private readonly fallbackToLocal: boolean;

  constructor(options: DistributedKeyedMutexOptions = {}) {
    this.logger =
      options.logger ??
      (rootLogger.child({ component: 'distributed-keyed-mutex' }) as unknown as ObservationLogger);
    this.distributed = new DistributedLock({
      redis: options.redis,
      logger: this.logger,
    });
    this.keyBuilder = options.keyBuilder;
    this.ttlMs = options.ttlMs ?? config.distributedLockTtlMs ?? 30_000;
    this.renewIntervalMs =
      options.renewIntervalMs ?? config.distributedLockRenewIntervalMs ?? 10_000;
    this.waitMs = options.waitMs ?? config.distributedLockWaitMs ?? 30_000;
    this.fallbackToLocal = options.fallbackToLocal !== false;
  }

  async runExclusive<T>(
    key: string,
    task: () => Promise<T>,
    options: { waitMs?: number; lockKey?: string } = {},
  ): Promise<T> {
    return this.local.runExclusive(key, async () => {
      const lockKey = options.lockKey ?? this.keyBuilder?.(key) ?? key;
      const waitMs = options.waitMs ?? this.waitMs;
      let handle: Awaited<ReturnType<DistributedLock['acquire']>>;
      try {
        handle = await this.distributed.acquire(lockKey, {
          ttlMs: this.ttlMs,
          renewIntervalMs: this.renewIntervalMs,
          waitMs,
        });
      } catch (err) {
        if (err instanceof LockBackendUnavailableError && this.fallbackToLocal) {
          this.logger.warn(
            { event: 'backend-unavailable', key: lockKey, err },
            'distributed keyed mutex backend unavailable',
          );
          this.logger.warn(
            { event: 'fallback-local', key: lockKey },
            'falling back to local in-process mutex',
          );
          return task();
        }
        throw err;
      }
      try {
        return await task();
      } finally {
        await handle.release();
      }
    });
  }

  runDetached<T>(
    key: string,
    task: () => Promise<T>,
    opts?: { timeoutMs?: number },
  ): Promise<T> {
    return this.local.runDetached(key, task, opts);
  }
}
