import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  calls: [] as Array<{ key: string; options?: { waitMs?: number; lockKey?: string } }>,
  createLocked: vi.fn(),
  prepareCreate: vi.fn(),
  stopLocked: vi.fn(),
  deleteLocked: vi.fn(),
  handleReadyLocked: vi.fn(),
  handleTerminalLocked: vi.fn(),
  timeoutError: null as Error | null,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('./lifecycle.js', () => ({
  LifecycleManager: class {
    prepareCreate(...args: unknown[]) {
      return h.prepareCreate(...args);
    }
    createLocked(...args: unknown[]) {
      return h.createLocked(...args);
    }
    stopLocked(...args: unknown[]) {
      return h.stopLocked(...args);
    }
    deleteLocked(...args: unknown[]) {
      return h.deleteLocked(...args);
    }
    getCapabilities = vi.fn();
    list = vi.fn();
    countActiveSessionsByControllerIds = vi.fn();
    stopImpact = vi.fn();
    findRawHost = vi.fn();
    findRawHostByController = vi.fn();
    findOwnedRawHostByController = vi.fn();
    defaultWorkingDirectory = vi.fn();
    defaultWorkspace = vi.fn();
    getAgentGearVersionInfo = vi.fn();
    upgradeCloudHostAgentGear = vi.fn();
    rollback = vi.fn();
  },
}));

vi.mock('./callbacks.js', () => ({
  CallbacksManager: class {
    handleReadyLocked(...args: unknown[]) {
      return h.handleReadyLocked(...args);
    }
    handleTerminalLocked(...args: unknown[]) {
      return h.handleTerminalLocked(...args);
    }
  },
}));

import { CloudHostService } from '../cloud-host-service.js';
import { LockAcquireTimeoutError } from '../distributed-lock.js';
import type { KeyedMutexLike } from './shared.js';

function createMutex(): KeyedMutexLike {
  return {
    runExclusive: async <T,>(
      key: string,
      task: () => Promise<T>,
      options?: { waitMs?: number; lockKey?: string },
    ): Promise<T> => {
      h.calls.push({ key, options });
      if (h.timeoutError) throw h.timeoutError;
      return task();
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.calls = [];
  h.timeoutError = null;
  h.prepareCreate.mockResolvedValue({
    name: 'h1',
    harnessKeys: [],
    legacyHarnessTypes: [],
    workloadIds: [],
    createDefaultSession: true,
    githubAccountId: null,
    storageId: null,
    specId: '507f1f77bcf86cd799439011',
  });
  h.createLocked.mockResolvedValue({ id: 'h1' });
  h.stopLocked.mockResolvedValue({ id: 'h1' });
  h.deleteLocked.mockResolvedValue(true);
  h.handleReadyLocked.mockResolvedValue({ id: 'h1' });
  h.handleTerminalLocked.mockResolvedValue({ id: 'h1' });
});

describe('CloudHostService mutex wiring (T-CCRL-LOCK)', () => {
  it('uses cloud-host keys and wait budgets for create/stop/delete/ready/terminal', async () => {
    const hostMutex = createMutex();
    const userMutex = createMutex();
    const service = new CloudHostService({ hostMutex, userMutex });

    await service.create('user-1', { name: 'h1', specId: '507f1f77bcf86cd799439011' });
    await service.stop('host-1', 'user-1');
    await service.delete('host-2', 'user-1');
    await service.handleReady('host-3');
    await service.handleTerminal('host-4', { status: 'stopped' });

    expect(h.calls).toEqual([
      { key: 'cloud-host:user:user-1', options: { waitMs: 30_000 } },
      { key: 'cloud-host:host:host-1', options: { waitMs: 30_000 } },
      { key: 'cloud-host:host:host-2', options: { waitMs: 30_000 } },
      { key: 'cloud-host:host:host-3', options: { waitMs: 4_000 } },
      { key: 'cloud-host:host:host-4', options: { waitMs: 4_000 } },
    ]);
    expect(h.prepareCreate).toHaveBeenCalledWith('user-1', {
      name: 'h1',
      specId: '507f1f77bcf86cd799439011',
    });
    expect(h.createLocked).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ name: 'h1', specId: '507f1f77bcf86cd799439011' }),
    );
  });

  it('maps user/stop/delete lock wait timeout to control plane unavailable; propagates callback timeout', async () => {
    const hostMutex = createMutex();
    const userMutex = createMutex();
    const service = new CloudHostService({ hostMutex, userMutex });
    h.timeoutError = new LockAcquireTimeoutError('agent-api:lock:cloud-host:host:h1', 30_000);

    await expect(
      service.create('user-1', { name: 'h1', specId: '507f1f77bcf86cd799439011' }),
    ).rejects.toThrow('control plane unavailable');
    await expect(service.stop('host-1', 'user-1')).rejects.toThrow('control plane unavailable');
    await expect(service.delete('host-1', 'user-1')).rejects.toThrow('control plane unavailable');
    await expect(service.handleReady('host-1')).rejects.toBeInstanceOf(LockAcquireTimeoutError);
    await expect(
      service.handleTerminal('host-1', { status: 'stopped' }),
    ).rejects.toBeInstanceOf(LockAcquireTimeoutError);
  });

  it('defaults to DistributedKeyedMutex with fallback to local when Redis is unavailable', async () => {
    h.logger.warn.mockClear();
    const fakeRedis = {
      set: vi.fn().mockRejectedValue(new Error('redis down')),
      eval: vi.fn().mockRejectedValue(new Error('redis down')),
    };
    const service = new CloudHostService({
      hostMutex: undefined,
      userMutex: undefined,
      lockDeps: { redis: fakeRedis, logger: h.logger as never, waitMs: 100 },
    });
    await expect(service.handleReady('host-1')).resolves.toEqual({ id: 'h1' });
    expect(fakeRedis.set).toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'fallback-local' }),
      expect.any(String),
    );
  });
});
