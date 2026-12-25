import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  sendMessage: vi.fn(),
}));
vi.mock('./im-adapter-support.js', () => ({ prepareImAdapterMessage: (...a: unknown[]) => mocks.prepare(...a) }));
vi.mock('../im/im-app-connection-service.js', () => ({ decryptConnectionCredentials: () => ({ botToken: 't' }) }));
vi.mock('../im/im-platform-registry.js', () => ({
  getImPlatformClient: () => ({ sendMessage: (...a: unknown[]) => mocks.sendMessage(...a) }),
}));

import { SlackNotificationAdapter } from './slack-notification-adapter.js';

function prepared(actions: Array<{ id: string; label: string; tokenAction: string; token: string }>, shortCommandsText = '') {
  return {
    ok: true,
    prepared: {
      connection: { _id: 'c1' }, binding: { _id: 'b1' }, actions,
      rendered: { title: '标题', summary: '摘要', deepLink: 'http://x/sessions/s1', actions: [], shortCommands: [] },
      shortCode: null, shortCommandsText, textMessage: `标题\n摘要\nhttp://x/sessions/s1\n${shortCommandsText}`.trim(),
      workspaceId: 'w1', interactiveButtons: true,
    },
  };
}

describe('SlackNotificationAdapter', () => {
  beforeEach(() => vi.clearAllMocks());

  it('DM 只传 externalUserId（不传 channelId）；卡片含按钮与 /reject 文本指令；含短码', async () => {
    mocks.sendMessage.mockResolvedValue({ ok: true });
    mocks.prepare.mockResolvedValue(prepared([
      { id: 'approve', label: '批准', tokenAction: 'approve', token: 'tok-1' },
    ], '/reject CODE123456 <原因>'));
    const adapter = new SlackNotificationAdapter();
    const outcome = await adapter.send({} as never, { _id: 'b1', externalUserId: 'U1' });
    expect(outcome).toEqual({ status: 'DELIVERED', statusCode: undefined, durationMs: 0 });
    const input = mocks.sendMessage.mock.calls[0][2];
    expect(input.channelId).toBeUndefined();
    expect(input.externalUserId).toBe('U1');
    expect(JSON.stringify(input.card.blocks)).toContain('/reject CODE123456 <原因>');
    const actions = input.card.blocks.find((b: any) => b.type === 'actions');
    expect(actions.elements[0].value).toBe(JSON.stringify({ at: 'tok-1' }));
  });

  it('Action Token 超平台长度上限自动降级为文本短码（不发卡片）', async () => {
    mocks.sendMessage.mockResolvedValue({ ok: true });
    mocks.prepare.mockResolvedValue(prepared([
      { id: 'approve', label: '批准', tokenAction: 'approve', token: 'x'.repeat(2000) },
    ], '/approve CODE123456'));
    const adapter = new SlackNotificationAdapter();
    await adapter.send({} as never, { _id: 'b1', externalUserId: 'U1' });
    const input = mocks.sendMessage.mock.calls[0][2];
    expect(input.card).toBeUndefined();
    expect(input.text).toContain('/approve CODE123456');
  });
});
