import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ prepare: vi.fn(), sendMessage: vi.fn() }));
vi.mock('./im-adapter-support.js', () => ({ prepareImAdapterMessage: (...a: unknown[]) => mocks.prepare(...a) }));
vi.mock('../im/im-app-connection-service.js', () => ({ decryptConnectionCredentials: () => ({ appSecret: 's' }) }));
vi.mock('../im/im-platform-registry.js', () => ({
  getImPlatformClient: () => ({ sendMessage: (...a: unknown[]) => mocks.sendMessage(...a) }),
}));

import { FeishuNotificationAdapter } from './feishu-notification-adapter.js';

function prep(actions: any[] = []) {
  return {
    ok: true,
    prepared: {
      connection: { _id: 'c1' }, binding: { _id: 'b1' }, actions,
      rendered: { title: '标题', summary: '摘要', deepLink: 'http://x/sessions/s1', actions: [], shortCommands: [] },
      shortCode: null, shortCommandsText: '', textMessage: '标题\n摘要\nhttp://x/sessions/s1',
      workspaceId: 'w1', interactiveButtons: true,
    },
  };
}

describe('FeishuNotificationAdapter', () => {
  beforeEach(() => vi.clearAllMocks());

  it('无动作时文本保留标题/摘要/深链；仅传 externalUserId（客户端走 open_id）', async () => {
    mocks.prepare.mockResolvedValue(prep([]));
    mocks.sendMessage.mockResolvedValue({ ok: true });
    const adapter = new FeishuNotificationAdapter();
    await adapter.send({} as never, { _id: 'b1', externalUserId: 'ou_1' });
    const input = mocks.sendMessage.mock.calls[0][2];
    expect(input.channelId).toBeUndefined();
    expect(input.externalUserId).toBe('ou_1');
    expect(input.card).toBeNull();
    expect(input.text).toContain('标题');
    expect(input.text).toContain('http://x/sessions/s1');
  });

  it('动作卡片按钮 value 携带 Action Token；超长 token 降级文本', async () => {
    mocks.prepare.mockResolvedValue(prep([{ id: 'approve', label: '批准', tokenAction: 'approve', token: 'tok-feishu' }]));
    mocks.sendMessage.mockResolvedValue({ ok: true });
    const adapter = new FeishuNotificationAdapter();
    await adapter.send({} as never, { _id: 'b1', externalUserId: 'ou_1' });
    const input = mocks.sendMessage.mock.calls[0][2];
    expect(JSON.stringify(input.card.elements)).toContain('tok-feishu');
    expect(input.channelId).toBeUndefined();

    mocks.sendMessage.mockClear();
    mocks.prepare.mockResolvedValue(prep([{ id: 'approve', label: '批准', tokenAction: 'approve', token: 'x'.repeat(1200) }]));
    await adapter.send({} as never, { _id: 'b1', externalUserId: 'ou_1' });
    expect(mocks.sendMessage.mock.calls[0][2].card).toBeNull();
  });
});
