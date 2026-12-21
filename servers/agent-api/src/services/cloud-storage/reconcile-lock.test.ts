import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  runCloudStorageReconcileTick,
  scheduleCloudStorageReconcile,
} from '../cloud-storage-service.js';
import { LockBackendUnavailableError } from '../distributed-lock.js';

function createLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function createHandle() {
  return { release: vi.fn().mockResolvedValue(true), stopRenewal: vi.fn(), lost: false };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('scheduleCloudStorageReconcile 分布式巡检单飞（T-CCRL-RECON-LOCK）', () => {
  it('only lock holder executes reconcileARCHIVING then reconcileRESTORING and releases lock', async () => {
    const calls: string[] = [];
    const handle = createHandle();
    const lock = { tryAcquire: vi.fn().mockResolvedValue(handle) };
    const reconciler = {
      reconcileARCHIVING: vi.fn(async () => {
        calls.push('ARCHIVING');
        return 1;
      }),
      reconcileRESTORING: vi.fn(async () => {
        calls.push('RESTORING');
        return 2;
      }),
    };
    const logger = createLogger();
    const result = await runCloudStorageReconcileTick({ lock, reconciler, logger });
    expect(result).toEqual({ executed: true });
    expect(lock.tryAcquire).toHaveBeenCalledWith('cloud-storage-reconcile', {
      ttlMs: 60_000,
      renewIntervalMs: 20_000,
    });
    expect(calls).toEqual(['ARCHIVING', 'RESTORING']);
    expect(handle.release).toHaveBeenCalledTimes(1);
  });

  it('skips tick with debug log when lock is held by another replica', async () => {
    const lock = { tryAcquire: vi.fn().mockResolvedValue(null) };
    const reconciler = {
      reconcileARCHIVING: vi.fn(),
      reconcileRESTORING: vi.fn(),
    };
    const logger = createLogger();
    const result = await runCloudStorageReconcileTick({ lock, reconciler, logger });
    expect(result).toEqual({ executed: false });
    expect(reconciler.reconcileARCHIVING).not.toHaveBeenCalled();
    expect(reconciler.reconcileRESTORING).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'tick-skipped-lock-held' }),
      expect.any(String),
    );
  });

  it('skips tick with warn log when Redis backend is unavailable', async () => {
    const lock = {
      tryAcquire: vi.fn().mockRejectedValue(new LockBackendUnavailableError()),
    };
    const reconciler = {
      reconcileARCHIVING: vi.fn(),
      reconcileRESTORING: vi.fn(),
    };
    const logger = createLogger();
    const result = await runCloudStorageReconcileTick({ lock, reconciler, logger });
    expect(result).toEqual({ executed: false });
    expect(reconciler.reconcileARCHIVING).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'backend-unavailable' }),
      expect.any(String),
    );
  });

  it('releases lock even when reconcile throws', async () => {
    const handle = createHandle();
    const lock = { tryAcquire: vi.fn().mockResolvedValue(handle) };
    const reconciler = {
      reconcileARCHIVING: vi.fn().mockRejectedValue(new Error('boom')),
      reconcileRESTORING: vi.fn(),
    };
    await expect(
      runCloudStorageReconcileTick({ lock, reconciler, logger: createLogger() }),
    ).rejects.toThrow('boom');
    expect(handle.release).toHaveBeenCalledTimes(1);
  });

  it('schedules immediate first tick and minimum 60s interval', async () => {
    vi.useFakeTimers();
    const lock = { tryAcquire: vi.fn().mockResolvedValue(null) };
    const reconciler = {
      reconcileARCHIVING: vi.fn(),
      reconcileRESTORING: vi.fn(),
    };
    const logger = createLogger();
    const timer = scheduleCloudStorageReconcile(1_000, { lock, reconciler, logger });
    await vi.advanceTimersByTimeAsync(0);
    expect(lock.tryAcquire).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(lock.tryAcquire).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(lock.tryAcquire).toHaveBeenCalledTimes(2);
    clearInterval(timer);
  });
});
