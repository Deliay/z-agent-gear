import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/push-subscription.js', () => ({
  PushSubscription: {
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    deleteOne: vi.fn(),
    find: vi.fn(),
    countDocuments: vi.fn(),
    updateOne: vi.fn(),
  },
}));

vi.mock('./web-push-adapter.js', () => ({
  webPushChannelAdapter: { send: vi.fn() },
}));

vi.mock('../workspace-context.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workspace-context.js')>();
  return { ...actual, getWorkspaceContext: vi.fn(() => undefined), userOwnedFilter: actual.userOwnedFilter };
});

import { PushSubscription } from '../../models/push-subscription.js';
import { PushSubscriptionService } from './push-service.js';

const ENDPOINT = 'https://push.example/abc';

function doc(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'sub-1',
    userId: 'user-1',
    tenantId: 'tenant-1',
    endpoint: ENDPOINT,
    keys: { p256dh: 'p', auth: 'a' },
    createdAt: new Date('2026-01-01T00:00:00Z'),
    lastUsedAt: null,
    ...overrides,
  };
}

describe('PushSubscriptionService（T-NTP3 / API-NT10~11）', () => {
  const service = new PushSubscriptionService();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('注册：按 endpoint upsert（跨账号归属迁移，不撞 E11000）', async () => {
    vi.mocked(PushSubscription.findOne).mockReturnValue({
      lean: async () => doc({ userId: 'user-old' }),
    } as never);
    vi.mocked(PushSubscription.findOneAndUpdate).mockReturnValue({
      lean: async () => doc({ userId: 'user-1' }),
    } as never);

    const result = await service.register('user-1', {
      endpoint: ENDPOINT,
      keys: { p256dh: 'p', auth: 'a' },
    });
    expect(result.id).toBe('sub-1');
    expect(PushSubscription.findOneAndUpdate).toHaveBeenCalledWith(
      { endpoint: ENDPOINT },
      expect.objectContaining({
        $set: expect.objectContaining({ userId: 'user-1', tenantId: 'user-1' }),
      }),
      expect.objectContaining({ upsert: true }),
    );
  });

  it('endpoint 非 http(s) / keys 缺失 → PUSH_SUBSCRIPTION_INVALID', async () => {
    await expect(
      service.register('user-1', { endpoint: 'ftp://x', keys: { p256dh: 'p', auth: 'a' } }),
    ).rejects.toMatchObject({ code: 'PUSH_SUBSCRIPTION_INVALID' });
    await expect(
      service.register('user-1', { endpoint: ENDPOINT, keys: { p256dh: '', auth: '' } }),
    ).rejects.toMatchObject({ code: 'PUSH_SUBSCRIPTION_INVALID' });
  });

  it('注销：归属不匹配 no-op（A 无法注销 B 的 endpoint）', async () => {
    vi.mocked(PushSubscription.deleteOne).mockResolvedValueOnce({ deletedCount: 0 } as never);
    vi.mocked(PushSubscription.countDocuments).mockResolvedValueOnce(1 as never);
    await expect(service.unregister('user-1', ENDPOINT)).resolves.toBe(true);

    vi.mocked(PushSubscription.deleteOne).mockResolvedValueOnce({ deletedCount: 1 } as never);
    await expect(service.unregister('user-1', ENDPOINT)).resolves.toBe(true);

    vi.mocked(PushSubscription.deleteOne).mockResolvedValueOnce({ deletedCount: 0 } as never);
    vi.mocked(PushSubscription.countDocuments).mockResolvedValueOnce(0 as never);
    await expect(service.unregister('user-1', 'https://unknown')).resolves.toBe(false);
  });

  it('status：无订阅 enabled=false；未配置 VAPID 时 vapidPublicKey=null', async () => {
    vi.mocked(PushSubscription.find).mockReturnValue({
      sort: () => ({ lean: async () => [] }),
    } as never);
    const status = await service.status('user-1');
    expect(status).toMatchObject({ enabled: false, vapidPublicKey: null, subscriptions: [] });
  });
});
