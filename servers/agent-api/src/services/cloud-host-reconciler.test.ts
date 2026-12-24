import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import mongoose from 'mongoose';

const mocks = vi.hoisted(() => ({
  cloudHostFind: vi.fn(),
  cloudContainerFind: vi.fn(),
  handleReady: vi.fn(),
  handleTerminal: vi.fn(),
  tryAcquire: vi.fn(),
  contexts: [] as unknown[],
}));

vi.mock('../config/index.js', () => ({
  config: {
    cloudHostReconcileAfterMs: 120_000,
    cloudHostReconcileBatchSize: 50,
    distributedLockTtlMs: 30_000,
    distributedLockRenewIntervalMs: 10_000,
  },
}));

vi.mock('../models/cloud-host.js', () => ({
  CloudHost: { find: mocks.cloudHostFind },
}));

vi.mock('../models/cloud-container.js', () => ({
  CloudContainer: { find: mocks.cloudContainerFind },
}));

vi.mock('./cloud-host-service.js', () => ({
  cloudHostService: {
    handleReady: mocks.handleReady,
    handleTerminal: mocks.handleTerminal,
  },
}));

vi.mock('./workspace-context.js', () => ({
  runWithWorkspace: (ctx: unknown, fn: () => unknown) => {
    mocks.contexts.push(ctx);
    return fn();
  },
}));

import {
  CloudHostReconciler,
  CLOUD_HOST_RECONCILE_LOCK_KEY,
  buildReconcilerTerminalStorage,
  resolveReconcileAction,
  startCloudHostReconciler,
} from './cloud-host-reconciler.js';

const OID_RE = /^[0-9a-f]{24}$/;
const cid = (n: number) => n.toString(16).padStart(24, '0');

function createLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function hostFindChain(hosts: unknown[], calls: Record<string, unknown[]> = {}) {
  const chain: Record<string, unknown> = {};
  chain.sort = vi.fn((arg: unknown) => {
    (calls.sort ??= []).push(arg);
    return chain;
  });
  chain.limit = vi.fn((arg: unknown) => {
    (calls.limit ??= []).push(arg);
    return chain;
  });
  chain.select = vi.fn((arg: unknown) => {
    (calls.select ??= []).push(arg);
    return chain;
  });
  chain.lean = vi.fn().mockResolvedValue(hosts);
  return chain;
}

function containerFindChain(containers: unknown[], calls: Record<string, unknown[]> = {}) {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn((arg: unknown) => {
    (calls.select ??= []).push(arg);
    return chain;
  });
  chain.lean = vi.fn().mockResolvedValue(containers);
  return chain;
}

const NOW = new Date('2026-01-01T00:10:00.000Z');

function setup(hosts: unknown[], containers: unknown[], overrides: Record<string, unknown> = {}) {
  const hostCalls: Record<string, unknown[]> = {};
  const containerCalls: Record<string, unknown[]> = {};
  mocks.cloudHostFind.mockReturnValue(hostFindChain(hosts, hostCalls));
  mocks.cloudContainerFind.mockReturnValue(containerFindChain(containers, containerCalls));
  const handle = { release: vi.fn().mockResolvedValue(true), stopRenewal: vi.fn(), lost: false };
  mocks.tryAcquire.mockResolvedValue(handle);
  const logger = createLogger();
  const reconciler = new CloudHostReconciler({
    cloudHostService: { handleReady: mocks.handleReady, handleTerminal: mocks.handleTerminal },
    lock: { tryAcquire: mocks.tryAcquire },
    now: () => NOW,
    logger,
    ...overrides,
  });
  return { reconciler, hostCalls, containerCalls, handle, logger };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.contexts = [];
  mocks.handleReady.mockResolvedValue(null);
  mocks.handleTerminal.mockResolvedValue(null);
});

describe('resolveReconcileAction / buildReconcilerTerminalStorage', () => {
  it('maps STARTING+online to ready; exited/failed/mustFailure to terminal; destroying/intermediate skip', () => {
    expect(resolveReconcileAction('STARTING', { status: 'online' })).toEqual({
      kind: 'handleReady',
      evidence: 'online',
    });
    expect(resolveReconcileAction('STARTING', { status: 'exited', mustFailure: false })).toEqual({
      kind: 'handleTerminal',
      status: 'stopped',
      reason: undefined,
      storage: null,
      evidence: 'exited',
    });
    expect(
      resolveReconcileAction('STARTING', {
        status: 'exited',
        mustFailure: true,
        exitReason: 'required init failed',
      }),
    ).toMatchObject({
      kind: 'handleTerminal',
      status: 'failed',
      reason: 'required init failed',
    });
    expect(
      resolveReconcileAction('STOPPING', { status: 'failed', exitReason: 'boom' }),
    ).toMatchObject({ kind: 'handleTerminal', status: 'failed', reason: 'boom' });
    expect(resolveReconcileAction('STOPPING', { status: 'exited' })).toMatchObject({
      kind: 'handleTerminal',
      status: 'stopped',
    });
    expect(resolveReconcileAction('STOPPING', { status: 'destroying' })).toEqual({
      kind: 'skip',
      reason: 'destroying',
    });
    for (const status of ['creating', 'connecting', 'initializing']) {
      expect(resolveReconcileAction('STARTING', { status })).toEqual({
        kind: 'skip',
        reason: 'no-evidence',
      });
    }
    expect(resolveReconcileAction('STOPPING', { status: 'online' })).toEqual({
      kind: 'skip',
      reason: 'no-evidence',
    });
    expect(resolveReconcileAction('STARTING', null)).toEqual({
      kind: 'skip',
      reason: 'no-evidence',
    });
  });

  it('builds storage snapshot with archiveSkipped only when true', () => {
    expect(buildReconcilerTerminalStorage(null)).toBeNull();
    expect(buildReconcilerTerminalStorage({ storageId: null })).toBeNull();
    expect(
      buildReconcilerTerminalStorage({
        storageId: 's1',
        storageArchiveStatus: 'pending',
        storageArchiveId: 'a1',
        storageArchiveSkipped: false,
      }),
    ).toEqual({ id: 's1', archiveStatus: 'pending', archiveId: 'a1' });
    expect(
      buildReconcilerTerminalStorage({
        storageId: 's1',
        storageArchiveStatus: 'running',
        storageArchiveId: 'a2',
        storageArchiveSkipped: true,
      }),
    ).toEqual({
      id: 's1',
      archiveStatus: 'running',
      archiveId: 'a2',
      archiveSkipped: true,
    });
    expect(
      buildReconcilerTerminalStorage({
        storageId: 's1',
        storageArchiveStatus: 'unknown',
        storageArchiveId: null,
      }),
    ).toEqual({ id: 's1', archiveStatus: null, archiveId: null });
  });
});

describe('CloudHostReconciler', () => {
  it('queries candidates with filters/batch/order and processes under cleared workspace context', async () => {
    const hosts = [{ _id: cid(1), status: 'STARTING', containerId: cid(101) }];
    const containers = [{ _id: cid(101), status: 'online' }];
    const { reconciler, hostCalls, containerCalls, handle } = setup(hosts, containers);

    const stats = await reconciler.reconcileOnce();
    expect(stats).toEqual({ candidates: 1, ready: 1, terminal: 0, skipped: 0, failed: 0 });

    expect(mocks.tryAcquire).toHaveBeenCalledWith(CLOUD_HOST_RECONCILE_LOCK_KEY, {
      ttlMs: 60_000,
      renewIntervalMs: 20_000,
    });
    expect(mocks.cloudHostFind).toHaveBeenCalledWith({
      status: { $in: ['STARTING', 'STOPPING'] },
      deletedAt: null,
      containerId: { $nin: [null, ''] },
      updatedAt: { $lte: new Date(NOW.getTime() - 120_000) },
    });
    expect(hostCalls.sort).toEqual([{ updatedAt: 1 }]);
    expect(hostCalls.limit).toEqual([50]);
    expect(mocks.cloudContainerFind).toHaveBeenCalledWith({
      _id: { $in: [new mongoose.Types.ObjectId(cid(101))] },
    });
    expect(containerCalls.select?.[0]).toContain('mustFailure');
    expect(mocks.handleReady).toHaveBeenCalledWith(cid(1));
    expect(mocks.handleTerminal).not.toHaveBeenCalled();
    expect(mocks.contexts.every((ctx) => ctx === undefined)).toBe(true);
    expect(mocks.contexts.length).toBeGreaterThanOrEqual(2);
    expect(handle.release).toHaveBeenCalled();
  });

  it('skips null/invalid containerId, missing mirror, destroying and intermediate statuses without writing', async () => {
    const hosts = [
      { _id: cid(1), status: 'STARTING', containerId: null },
      { _id: cid(2), status: 'STARTING', containerId: 'bad-id' },
      { _id: cid(3), status: 'STARTING', containerId: cid(103) },
      { _id: cid(4), status: 'STOPPING', containerId: cid(104) },
      { _id: cid(5), status: 'STARTING', containerId: cid(105) },
      { _id: cid(6), status: 'STOPPING', containerId: cid(106) },
    ];
    const containers = [
      // cid(103) missing mirror
      { _id: cid(104), status: 'destroying' },
      { _id: cid(105), status: 'connecting' },
      { _id: cid(106), status: 'online' },
    ];
    const { reconciler, logger, containerCalls } = setup(hosts, containers);
    const stats = await reconciler.reconcileOnce();
    expect(stats).toMatchObject({ candidates: 4, ready: 0, terminal: 0, skipped: 4, failed: 0 });
    expect(containerCalls.select).toHaveLength(1); // 单次批量查镜像
    expect(mocks.handleReady).not.toHaveBeenCalled();
    expect(mocks.handleTerminal).not.toHaveBeenCalled();
    expect(
      logger.warn.mock.calls.some(
        ([fields]) => fields.event === 'skipped-no-evidence' && fields.containerStatus === 'destroying',
      ),
    ).toBe(true);
  });

  it('maps exited/failed/mustFailure with reason and storage snapshot to handleTerminal', async () => {
    const hosts = [
      { _id: cid(1), status: 'STARTING', containerId: cid(101) },
      { _id: cid(2), status: 'STARTING', containerId: cid(102) },
      { _id: cid(3), status: 'STOPPING', containerId: cid(103) },
    ];
    const containers = [
      {
        _id: cid(101),
        status: 'exited',
        mustFailure: false,
        exitReason: null,
        storageId: 's1',
        storageArchiveStatus: 'pending',
        storageArchiveId: 'a1',
        storageArchiveSkipped: false,
      },
      {
        _id: cid(102),
        status: 'exited',
        mustFailure: true,
        exitReason: 'required workload failed',
      },
      { _id: cid(103), status: 'failed', exitReason: 'boom' },
    ];
    const { reconciler } = setup(hosts, containers);
    const stats = await reconciler.reconcileOnce();
    expect(stats).toMatchObject({ terminal: 3, failed: 0 });
    expect(mocks.handleTerminal).toHaveBeenNthCalledWith(1, cid(1), {
      status: 'stopped',
      reason: undefined,
      storage: {
        id: 's1',
        archiveStatus: 'pending',
        archiveId: 'a1',
      },
    });
    expect(mocks.handleTerminal).toHaveBeenNthCalledWith(2, cid(2), {
      status: 'failed',
      reason: 'required workload failed',
      storage: null,
    });
    expect(mocks.handleTerminal).toHaveBeenNthCalledWith(3, cid(3), {
      status: 'failed',
      reason: 'boom',
      storage: null,
    });
  });

  it('caps concurrency at 5 and isolates single-host failures', async () => {
    const hosts = Array.from({ length: 12 }, (_, index) => ({
      _id: cid(index + 1),
      status: 'STARTING',
      containerId: cid(index + 101),
    }));
    const containers = hosts.map((host, index) => ({
      _id: host.containerId,
      status: 'online',
      index,
    }));
    let inFlight = 0;
    let maxInFlight = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mocks.handleReady.mockImplementation(async (id: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (id === cid(2)) {
        inFlight -= 1;
        throw new Error('single host failed');
      }
      if (inFlight === 5) release();
      await gate;
      inFlight -= 1;
      return null;
    });
    const { reconciler, logger } = setup(hosts, containers);
    const stats = await reconciler.reconcileOnce();
    expect(maxInFlight).toBeLessThanOrEqual(5);
    expect(stats.failed).toBe(1);
    expect(stats.ready).toBe(11);
    expect(
      logger.warn.mock.calls.some(
        ([fields]) => fields.event === 'host-reconcile-failed' && fields.hostId === cid(2),
      ),
    ).toBe(true);
  });

  it('skips when lock not acquired; skips with warn when Redis unavailable; releases lock on error', async () => {
    const { reconciler, logger } = setup([], []);
    mocks.tryAcquire.mockResolvedValueOnce(null);
    let stats = await reconciler.reconcileOnce();
    expect(stats.candidates).toBe(0);
    expect(mocks.cloudHostFind).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'tick-skipped-lock-held' }),
      expect.any(String),
    );

    // Redis unavailable
    const { LockBackendUnavailableError } = await import('./distributed-lock.js');
    mocks.tryAcquire.mockRejectedValueOnce(new LockBackendUnavailableError());
    stats = await reconciler.reconcileOnce();
    expect(stats.candidates).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'backend-unavailable' }),
      expect.any(String),
    );

    // query throws → lock still released
    const handle = { release: vi.fn().mockResolvedValue(true), stopRenewal: vi.fn(), lost: false };
    mocks.tryAcquire.mockResolvedValueOnce(handle);
    mocks.cloudHostFind.mockImplementationOnce(() => {
      throw new Error('mongo down');
    });
    await expect(reconciler.reconcileOnce()).rejects.toThrow('mongo down');
    expect(handle.release).toHaveBeenCalled();
  });

  it('startCloudHostReconciler(0) does not start; positive interval registers unref timer', async () => {
    vi.useFakeTimers();
    expect(startCloudHostReconciler(0)).toBeNull();
    const timer = startCloudHostReconciler(1000, {
      cloudHostService: { handleReady: vi.fn(), handleTerminal: vi.fn() },
      lock: { tryAcquire: vi.fn().mockResolvedValue(null) },
      logger: createLogger(),
    });
    expect(timer).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    clearInterval(timer!);
    vi.useRealTimers();
  });
});
