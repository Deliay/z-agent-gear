import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ prepare: vi.fn(), sendMessage: vi.fn() }));
vi.mock('./im-adapter-support.js', () => ({ prepareImAdapterMessage: (...a: unknown[]) => mocks.prepare(...a) }));
vi.mock('../im/im-app-connection-service.js', () => ({ decryptConnectionCredentials: () => ({ corpSecret: 's' }) }));
vi.mock('../im/im-platform-registry.js', () => ({
  getImPlatformClient: () => ({ sendMessage: (...a: unknown[]) => mocks.sendMessage(...a) }),
}));

import { WecomNotificationAdapter } from './wecom-notification-adapter.js';

function prep(actions: any[] = []) {
  return {
    ok: true,
    prepared: {
      connection: { _id: 'c1' }, binding: { _id: 'b1' }, actions,
      rendered: { title: '标题', summary: '摘要', deepLink: 'http://x/sessions/s1', actions: [], shortCommands: [] },
      shortCode: null, shortCommandsText: '/reject CODE123456 <原因>', textMessage: '标题\n摘要\nhttp://x/sessions/s1\n/reject CODE123456 <原因>',
      workspaceId: 'w1', interactiveButtons: true,
    },
  };
}

describe('WecomNotificationAdapter', () => {
  beforeEach(() => vi.clearAllMocks());

  it('template_card button_list.key 携带 Action Token；DM 只传 externalUserId；文本保留深链/短码', async () => {
    mocks.prepare.mockResolvedValue(prep([{ id: 'approve', label: '批准', tokenAction: 'approve', token: 'tok-wecom' }]));
    mocks.sendMessage.mockResolvedValue({ ok: true });
    const adapter = new WecomNotificationAdapter();
    await adapter.send({} as never, { _id: 'b1', externalUserId: 'userid-1' });
    const input = mocks.sendMessage.mock.calls[0][2];
    expect(input.channelId).toBeUndefined();
    expect(input.externalUserId).toBe('userid-1');
    expect(JSON.stringify(input.card.button_list)).toContain('tok-wecom');
    expect(input.text).toContain('/reject CODE123456');
    expect(JSON.stringify(input.card.sub_title_text)).toContain('/reject CODE123456');
  });

  it('超长按钮 token 降级为纯文本（无 template_card）', async () => {
    mocks.prepare.mockResolvedValue(prep([{ id: 'approve', label: '批准', tokenAction: 'approve', token: 'x'.repeat(1200) }]));
    mocks.sendMessage.mockResolvedValue({ ok: true });
    await new WecomNotificationAdapter().send({} as never, { _id: 'b1', externalUserId: 'u1' });
    expect(mocks.sendMessage.mock.calls[0][2].card).toBeNull();
  });
});
