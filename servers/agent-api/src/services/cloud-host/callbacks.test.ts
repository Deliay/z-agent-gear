import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  findRawHost: vi.fn(),
  countActive: vi.fn().mockResolvedValue(0),
  findOneAndUpdate: vi.fn(),
  updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
  createSession: vi.fn().mockResolvedValue({ id: 'sess-1' }),
}));

vi.mock('../../models/cloud-host.js', () => ({
  CloudHost: {
    findOneAndUpdate: h.findOneAndUpdate,
    updateOne: h.updateOne,
  },
  normalizeCloudHostEverReady: (host: { everReady?: boolean; readyAt?: Date | null }) =>
    typeof host.everReady === 'boolean' ? host.everReady : host.readyAt != null,
}));

vi.mock('../session.js', () => ({
  sessionService: {
    create: h.createSession,
    endByController: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../billing-client.js', () => ({
  billingClient: {
    refundCharge: vi.fn().mockResolvedValue(undefined),
    revokeApiKeysByHost: vi.fn().mockResolvedValue(undefined),
  },
}));

import { CallbacksManager } from './callbacks.js';

describe('CallbacksManager (wake idempotency)', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const rt = {
    findRawHost: h.findRawHost,
    countActive: h.countActive,
    logger,
    storageService: {
      markAttached: vi.fn().mockResolvedValue(undefined),
    },
  } as never;

  const manager = new CallbacksManager(rt);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips default session creation on STARTING -> RUNNING when wakeCount > 0', async () => {
    const host = {
      _id: '507f1f77bcf86cd799439011',
      userId: 'u1',
      controllerId: 'c1',
      workingDirectoryId: 'wd1',
      status: 'STARTING',
      harnessKeys: ['opencode'],
      createDefaultSession: true,
      defaultSessionId: null,
      wakeCount: 1,
    };
    h.findRawHost.mockResolvedValue(host);
    h.findOneAndUpdate.mockReturnValue({
      lean: async () => ({ ...host, status: 'RUNNING', everReady: true }),
    });

    await manager.handleReadyLocked(host._id);

    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: host._id, deletedAt: null, status: 'STARTING' },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: 'RUNNING',
          everReady: true,
          wakeStartedAt: null,
          wakeStorageFrom: null,
        }),
      }),
      { returnDocument: 'after' },
    );
  });

  it('skips default session creation on RUNNING idempotent ready when wakeCount > 0', async () => {
    const host = {
      _id: '507f1f77bcf86cd799439012',
      userId: 'u1',
      controllerId: 'c1',
      workingDirectoryId: 'wd1',
      status: 'RUNNING',
      harnessKeys: ['opencode'],
      createDefaultSession: true,
      defaultSessionId: null,
      wakeCount: 2,
    };
    h.findRawHost.mockResolvedValue(host);

    await manager.handleReadyLocked(host._id);

    expect(h.createSession).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'wake.skip_default_session', reason: 'wakeCount>0' }),
      'wake skip default session',
    );
  });
});
