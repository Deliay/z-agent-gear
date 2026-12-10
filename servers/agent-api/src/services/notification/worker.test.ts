import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/notification-outbox.js', () => ({
  NotificationOutbox: { updateOne: vi.fn().mockResolvedValue({}) },
}));

vi.mock('./outbox-service.js', () => ({
  notificationOutboxService: {
    claimDue: vi.fn(),
    processOutbox: vi.fn(),
  },
}));

import { NotificationOutbox } from '../../models/notification-outbox.js';
import { notificationOutboxService } from './outbox-service.js';
import { NotificationWorker } from './worker.js';
import type { NotificationDispatchDeps } from './outbox-service.js';

function createRedis() {
  const state = { reads: 0 };
  return {
    xgroup: vi.fn().mockResolvedValue('OK'),
    xreadgroup: vi.fn(async () => {
      state.reads += 1;
      if (state.reads === 1) {
        return [['notification:dispatch', [['1-0', ['outboxId', 'o1', 'eventId', 'e1']]]]];
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
      return null;
    }),
    xack: vi.fn().mockResolvedValue(1),
    xautoclaim: vi.fn().mockResolvedValue(['0-0', [], []]),
    disconnect: vi.fn(),
    _state: state,
  };
}

const deps: NotificationDispatchDeps = {
  preferences: {
    categories: [],
    quietHours: { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'UTC' },
    webActiveSuppression: { mode: 'OFF', delaySeconds: 60 },
  },
  subscriptions: [],
  webhooks: [],
  webActive: false,
  sendPush: vi.fn(),
  sendWebhook: vi.fn(),
};

describe('NotificationWorker（T-NTW1~3）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(notificationOutboxService.claimDue).mockResolvedValue([]);
  });

  it('XGROUP CREATE 幂等：BUSYGROUP 被忽略', async () => {
    const redis = createRedis();
    redis.xgroup.mockRejectedValueOnce(new Error('BUSYGROUP Consumer Group name already exists'));
    const worker = new NotificationWorker({ redis: () => redis as never, buildDispatchDeps: async () => deps });
    await expect(worker.start()).resolves.toBeUndefined();
    await worker.stop();
  });

  it('消费消息后处理到期事件单并 XACK', async () => {
    const redis = createRedis();
    vi.mocked(notificationOutboxService.claimDue).mockResolvedValue([]);
    const worker = new NotificationWorker({ redis: () => redis as never, buildDispatchDeps: async () => deps });
    await worker.start();
    await vi.waitFor(() => expect(redis.xack).toHaveBeenCalledWith('notification:dispatch', 'notification-workers', '1-0'));
    await worker.stop();
  });

  it('processDue：认领后逐条处理，异常释放租约且不阻断其它', async () => {
    const outbox = {
      _id: 'o1',
      payload: { eventId: 'e1' },
    } as never;
    vi.mocked(notificationOutboxService.claimDue).mockResolvedValue([outbox]);
    vi.mocked(notificationOutboxService.processOutbox).mockRejectedValueOnce(new Error('boom'));
    const redis = createRedis();
    const worker = new NotificationWorker({ redis: () => redis as never, buildDispatchDeps: async () => deps });

    await expect(worker.processDue()).resolves.toBe(0);
    expect(NotificationOutbox.updateOne).toHaveBeenCalledWith(
      { _id: 'o1' },
      { $set: { claimedAt: null, claimedBy: null } },
    );
  });

  it('processDue：成功处理计数并传入 now', async () => {
    const outbox = { _id: 'o1', payload: { eventId: 'e1' } } as never;
    vi.mocked(notificationOutboxService.claimDue).mockResolvedValue([outbox]);
    vi.mocked(notificationOutboxService.processOutbox).mockResolvedValueOnce(undefined);
    const worker = new NotificationWorker({
      redis: () => createRedis() as never,
      buildDispatchDeps: async () => deps,
    });
    const now = new Date('2026-01-01T00:00:00Z');
    await expect(worker.processDue(now)).resolves.toBe(1);
    expect(notificationOutboxService.processOutbox).toHaveBeenCalledWith(outbox, expect.objectContaining({ now }));
  });
});
