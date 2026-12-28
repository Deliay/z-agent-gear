import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  findConnection: vi.fn(),
  findBinding: vi.fn(),
  sendMessage: vi.fn(),
}));

vi.mock('../../models/im-app-connection.js', () => ({
  ImAppConnection: { findById: () => ({ lean: () => mocks.findConnection() }) },
}));
vi.mock('../../models/im-user-binding.js', () => ({
  ImUserBinding: { findOne: () => ({ lean: () => mocks.findBinding() }) },
}));
vi.mock('./im-platform-registry.js', () => ({
  getImPlatformClient: () => ({
    sendMessage: (...a: unknown[]) => mocks.sendMessage(...a),
    editMessage: vi.fn(),
  }),
}));
vi.mock('./im-app-connection-service.js', () => ({
  decryptConnectionCredentials: () => ({}),
}));
vi.mock('./im-wechat-context.js', () => ({
  wechatContextService: { get: async () => null, delete: async () => undefined },
}));

import { ImReplyService } from './im-reply-service.js';

const mapping = {
  _id: 'm1', platform: 'QQ', tenantId: 't1', userId: 'u1', appConnectionId: 'c1',
  routeType: 'DM', channelId: 'openid-qq', threadKey: null, botSessionId: 's1',
};

describe('ImReplyService QQ DM mapping 目标恢复', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findConnection.mockResolvedValue({
      _id: 'c1', platform: 'QQ', enabled: true, deletedAt: null, tenantId: 't1', credentialsEncrypted: null,
    });
    mocks.findBinding.mockResolvedValue({ _id: 'b1', externalUserId: 'openid-qq' });
    mocks.sendMessage.mockResolvedValue({ ok: true, messageId: 'qq-msg-1' });
  });

  it('QQ DM 从 ACTIVE 绑定恢复 externalUserId，阶段/终态进度走 USER 路径（不把 channelId 当群）', async () => {
    const service = new ImReplyService(() => ({
      get: async () => null,
      set: async () => 'OK',
    }) as never);
    const target = await service.resolveTargetForMapping(mapping);
    expect(target).toMatchObject({
      platform: 'QQ', routeType: 'DM', channelId: 'openid-qq', externalUserId: 'openid-qq',
    });
    await service.sendProgressSnapshot(
      { ...target!, mappingId: 'm1' },
      '正在执行工具…\n查看详情：http://localhost:5173/sessions/s1',
    );
    const input = mocks.sendMessage.mock.calls[0][2] as Record<string, unknown>;
    expect(input).toMatchObject({
      targetKind: 'USER', externalUserId: 'openid-qq', channelId: undefined,
    });
    expect(input.text).toContain('/sessions/s1');
  });

  it('QQ DM 绑定缺失时可由 mapping.channelId 安全回填 externalUserId，仍只走 USER 目标', async () => {
    mocks.findBinding.mockResolvedValue(null);
    const service = new ImReplyService(() => ({}) as never);
    const target = await service.resolveTargetForMapping({ ...mapping, channelId: 'fallback-openid' });
    expect(target?.externalUserId).toBe('fallback-openid');
    expect(target?.routeType).toBe('DM');
  });
});
