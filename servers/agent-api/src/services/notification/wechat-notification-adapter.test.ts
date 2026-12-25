import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(), sendMessage: vi.fn(), getContext: vi.fn(), deleteContext: vi.fn(),
}));
vi.mock('./im-adapter-support.js', () => ({ prepareImAdapterMessage: (...a: unknown[]) => mocks.prepare(...a) }));
vi.mock('../im/im-platform-registry.js', () => ({
  getImPlatformClient: () => ({ sendMessage: (...a: unknown[]) => mocks.sendMessage(...a) }),
}));
vi.mock('../im/im-wechat-context.js', () => ({
  wechatContextService: {
    get: (...a: unknown[]) => mocks.getContext(...a),
    delete: (...a: unknown[]) => mocks.deleteContext(...a),
  },
}));
vi.mock('../crypto.js', () => ({ decrypt: () => JSON.stringify({ bot_token: 'bt' }) }));

import { WechatNotificationAdapter } from './wechat-notification-adapter.js';

function prep() {
  return {
    ok: true,
    prepared: {
      connection: { _id: 'c1' }, binding: { _id: 'b1' }, actions: [],
      rendered: { title: '标题', summary: '摘要', deepLink: 'http://x', actions: [], shortCommands: [] },
      shortCode: null, shortCommandsText: '', textMessage: '标题\n摘要\nhttp://x',
      workspaceId: 'w1', interactiveButtons: false,
    },
  };
}

describe('WechatNotificationAdapter context_token 语义', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prepare.mockResolvedValue(prep());
  });

  it('缺失 context_token → SKIPPED(wechat-context-token-missing) 不调用平台', async () => {
    mocks.getContext.mockResolvedValue(null);
    const outcome = await new WechatNotificationAdapter().send({} as never, { _id: 'b1', externalUserId: 'wx1' });
    expect(outcome).toEqual({ status: 'SKIPPED', reason: 'wechat-context-token-missing' });
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('平台返回 context 过期 → 删除缓存并 SKIPPED(expired)；只传 externalUserId', async () => {
    mocks.getContext.mockResolvedValue('ctx');
    mocks.sendMessage.mockResolvedValue({ ok: false, errorKind: 'context_expired', retryable: false });
    const outcome = await new WechatNotificationAdapter().send({} as never, { _id: 'b1', externalUserId: 'wx1' });
    expect(outcome).toEqual({ status: 'SKIPPED', reason: 'wechat-context-token-expired' });
    expect(mocks.deleteContext).toHaveBeenCalledWith('b1');
    expect(mocks.sendMessage.mock.calls[0][2].channelId).toBeUndefined();
    expect(mocks.sendMessage.mock.calls[0][2].externalUserId).toBe('wx1');
  });
});
