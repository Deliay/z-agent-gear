import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  findOneAndUpdate: vi.fn(),
  updateOne: vi.fn(),
  findOne: vi.fn(),
}));

vi.mock('../../models/im-inbound-event.js', () => ({
  ImInboundEvent: {
    findOneAndUpdate: (...args: unknown[]) => ({ lean: () => mocks.findOneAndUpdate(...args) }),
    updateOne: (...args: unknown[]) => mocks.updateOne(...args),
    findOne: (...args: unknown[]) => mocks.findOne(...args),
  },
}));
vi.mock('../../models/im-app-connection.js', () => ({
  ImAppConnection: {
    findOne: () => ({ lean: async () => ({ _id: 'c1', enabled: true, deletedAt: null, platform: 'SLACK', tenantId: 't1', userId: 'u1' }) }),
  },
}));
vi.mock('./im-inbound-service.js', () => ({
  IM_INBOUND_STREAM: 'im:inbound',
  IM_INBOUND_CONSUMER_GROUP: 'im-inbound-workers',
  readImInboundSensitive: async () => ({ text: '/help' }),
  deleteImInboundSensitive: async () => undefined,
}));

import { ImInboundWorker } from './im-inbound-worker.js';

describe('ImInboundWorker claim fencing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('认领写入唯一 claim token，终态更新带 claimedBy/claimedAt 条件（丢失认领不覆盖）', async () => {
    const claimedAt = new Date('2026-01-01T00:00:00Z');
    mocks.findOneAndUpdate.mockResolvedValueOnce({
      _id: 'e1', status: 'PROCESSING', claimedAt, claimedBy: 'worker-1:token-a', attempts: 0,
      payload: { platform: 'SLACK', eventKind: 'MESSAGE' }, appConnectionId: 'c1',
    }).mockResolvedValueOnce(null);
    mocks.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const worker = new ImInboundWorker({
      redis: () => ({ get: async () => null, set: async () => 'OK', eval: async () => 1 } as never),
      router: { routeEvent: async () => ({ status: 'DONE' }) },
    });
    const processed = await worker.processDue(new Date('2026-01-01T00:01:00Z'));
    expect(processed).toBe(1);
    const claimUpdate = mocks.findOneAndUpdate.mock.calls[0][1];
    expect(claimUpdate.$set.claimedBy).toMatch(/^im-inbound-/);
    const updateFilter = mocks.updateOne.mock.calls[0][0];
    expect(updateFilter).toMatchObject({
      _id: 'e1', status: 'PROCESSING', claimedBy: 'worker-1:token-a', claimedAt,
    });
  });

  it('旧 Worker 失锁更新 modifiedCount=0 不误记终态', async () => {
    const claimedAt = new Date('2026-01-01T00:00:00Z');
    mocks.findOneAndUpdate.mockResolvedValueOnce({
      _id: 'e2', status: 'PROCESSING', claimedAt, claimedBy: 'old-worker:token-x', attempts: 0,
      payload: { platform: 'SLACK', eventKind: 'MESSAGE' }, appConnectionId: 'c1',
    }).mockResolvedValueOnce(null);
    mocks.updateOne.mockResolvedValue({ modifiedCount: 0 });
    const worker = new ImInboundWorker({
      redis: () => ({ get: async () => null, set: async () => 'OK', eval: async () => 1 } as never),
      router: { routeEvent: async () => ({ status: 'DONE' }) },
    });
    await worker.processDue(new Date('2026-01-01T00:01:00Z'));
    expect(mocks.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ claimedBy: 'old-worker:token-x' }),
      expect.objectContaining({ $set: expect.objectContaining({ status: 'DONE' }) }),
    );
  });
});
