import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ prepare: vi.fn(), sendMessage: vi.fn(), redis: null as any }));
vi.mock('./im-adapter-support.js', () => ({ prepareImAdapterMessage: (...a: unknown[]) => mocks.prepare(...a) }));
vi.mock('../im/im-app-connection-service.js', () => ({ decryptConnectionCredentials: () => ({ appSecret: 's' }) }));
vi.mock('../im/im-platform-registry.js', () => ({
  getImPlatformClient: () => ({ sendMessage: (...a: unknown[]) => mocks.sendMessage(...a) }),
}));

import { QqNotificationAdapter, qqQuotaDateKey, QQ_ACTIVE_DAILY_QUOTA, nextQqQuotaResetSeconds } from './qq-notification-adapter.js';

function createRedis() {
  const map = new Map<string, string>();
  return {
    map,
    async get(key: string) { return map.get(key) ?? null; },
    async set(key: string, value: string) { map.set(key, value); return 'OK'; },
    async eval(script: string, _n: number, key: string, ...args: string[]) {
      if (script.includes('INCR')) {
        const current = Number(map.get(key) ?? 0);
        if (current >= Number(args[0])) return -1;
        const next = current + 1;
        map.set(key, String(next));
        return next;
      }
      if (script.includes('DECR')) {
        const current = Number(map.get(key) ?? 0);
        if (current <= 0) return 0;
        map.set(key, String(current - 1));
        return current - 1;
      }
      return 0;
    },
  };
}

function prep(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    prepared: {
      connection: { _id: 'c1' }, binding: { _id: 'b1' },
      actions: [{ id: 'approve', label: '批准', tokenAction: 'approve', token: 'tok-qq' }],
      rendered: { title: '标题', summary: '摘要', deepLink: 'http://x/sessions/s1', actions: [], shortCommands: [] },
      shortCode: 'CODE123456', shortCommandsText: '/approve CODE123456', textMessage: '标题\n摘要\nhttp://x/sessions/s1\n/approve CODE123456',
      workspaceId: 'w1', interactiveButtons: true,
      ...overrides,
    },
  };
}

describe('QqNotificationAdapter 配额与降级', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.redis = createRedis();
    mocks.prepare.mockResolvedValue(prep());
  });

  it('启用按钮时文本仍保留摘要/深链/短码；只传 externalUserId；原子预占配额', async () => {
    mocks.sendMessage.mockResolvedValue({ ok: true });
    const adapter = new QqNotificationAdapter(() => mocks.redis);
    const outcome = await adapter.send({} as never, { _id: 'b1', externalUserId: 'openid-1' });
    expect(outcome.status).toBe('DELIVERED');
    const input = mocks.sendMessage.mock.calls[0][2];
    expect(input.channelId).toBeUndefined();
    expect(input.externalUserId).toBe('openid-1');
    expect(input.text).toContain('http://x/sessions/s1');
    expect(input.text).toContain('/approve CODE123456');
    expect(input.card.buttons[0]).toMatchObject({ label: '批准', data: JSON.stringify({ at: 'tok-qq' }) });
    const quotaKey = `im:qq:quota:c1:${qqQuotaDateKey()}`;
    expect(mocks.redis.map.get(quotaKey)).toBe('1');
    expect(QQ_ACTIVE_DAILY_QUOTA).toBeGreaterThan(0);
    expect(nextQqQuotaResetSeconds()).toBeGreaterThan(0);
  });

  it('被动窗口失效尝试主动消息；配额耗尽 SKIPPED 不发送', async () => {
    const passiveKey = 'im:qq:passive:c1:openid-1';
    mocks.redis.map.set(passiveKey, JSON.stringify({ msgId: 'm-old', seq: 0 }));
    mocks.sendMessage
      .mockResolvedValueOnce({ ok: false, errorKind: 'passive_window_expired', retryable: false })
      .mockResolvedValueOnce({ ok: true });
    const adapter = new QqNotificationAdapter(() => mocks.redis);
    const outcome = await adapter.send({} as never, { _id: 'b1', externalUserId: 'openid-1' });
    expect(outcome.status).toBe('DELIVERED');
    expect(mocks.sendMessage).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessage.mock.calls[1][2]).toMatchObject({ active: true, externalUserId: 'openid-1' });

    mocks.redis.map.set(`im:qq:quota:c1:${qqQuotaDateKey()}`, String(QQ_ACTIVE_DAILY_QUOTA));
    mocks.sendMessage.mockClear();
    mocks.redis.map.delete(passiveKey);
    const skipped = await adapter.send({} as never, { _id: 'b1', externalUserId: 'openid-1' });
    expect(skipped).toEqual({ status: 'SKIPPED', reason: 'qq-active-quota-exhausted' });
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('瞬时失败回滚配额（不因失败消耗配额）', async () => {
    const adapter = new QqNotificationAdapter(() => mocks.redis);
    mocks.sendMessage.mockResolvedValue({ ok: false, errorKind: 'transient', retryable: true, errorCode: 'IM_PLATFORM_REJECTED' });
    const outcome = await adapter.send({} as never, { _id: 'b1', externalUserId: 'openid-1' });
    expect(outcome.status).toBe('FAILED');
    expect(mocks.redis.map.get(`im:qq:quota:c1:${qqQuotaDateKey()}`) ?? '0').toBe('0');
  });
});
