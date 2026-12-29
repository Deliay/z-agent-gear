import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendProgressSnapshot: vi.fn(),
  touchMappingOutbound: vi.fn(),
  findOneLean: vi.fn(),
  redisEval: vi.fn(),
}));

vi.mock('../../models/im-conversation-mapping.js', () => ({
  ImConversationMapping: { findOne: () => ({ lean: () => mocks.findOneLean() }) },
}));
vi.mock('./im-reply-service.js', () => ({
  imReplyService: {
    resolveTargetForMapping: async () => ({
      connection: { _id: 'c1' }, platform: 'SLACK', channelId: 'D-1', externalUserId: 'U1', redactSensitiveContent: false,
    }),
    sendProgressSnapshot: (...a: unknown[]) => mocks.sendProgressSnapshot(...a),
    touchMappingOutbound: (...a: unknown[]) => mocks.touchMappingOutbound(...a),
  },
}));
vi.mock('../../models/bot-im-channel-binding.js', () => ({
  BotImChannelBinding: { findById: () => ({ select: () => ({ lean: async () => ({ redactSensitiveContent: false }) }) }) },
}));

import { ImConversationProjector } from './im-conversation-projector.js';

const mapping = {
  _id: 'm1', userId: 'u1', tenantId: 't1', workspaceId: 'w1', appConnectionId: 'c1', platform: 'SLACK',
  channelBindingId: 'cb1', botId: 'bot1', routeType: 'DM', channelId: 'D-1', threadKey: null,
  botSessionId: '507f1f77bcf86cd799439011', status: 'ACTIVE', channelBinding: undefined,
};

describe('ImConversationProjector 阶段摘要与终态必达', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findOneLean.mockResolvedValue(mapping);
    mocks.redisEval.mockResolvedValue(1);
  });

  it('不下发工具/文本正文（即使 DM redactSensitiveContent=false），仅阶段摘要 + 深链', async () => {
    const projector = new ImConversationProjector(() => ({
      duplicate: () => ({ subscribe: vi.fn(), on: vi.fn(), disconnect: vi.fn(), unsubscribe: vi.fn() }),
      eval: (...a: unknown[]) => mocks.redisEval(...a),
      get: async () => null,
      set: async () => 'OK',
    }) as never);
    await projector.handleMessage('session:message', JSON.stringify({
      sessionId: mapping.botSessionId,
      message: { direction: 'output', type: 'tool_call', content: { text: 'secret-body-tool-args' } },
    }));
    expect(mocks.sendProgressSnapshot).toHaveBeenCalledTimes(1);
    const sentText = mocks.sendProgressSnapshot.mock.calls[0][1] as string;
    expect(sentText).toContain('正在执行工具');
    expect(sentText).toContain('/sessions/');
    expect(sentText).not.toContain('secret-body-tool-args');

    // 文本 chunk 不逐条推送（忽略）
    mocks.sendProgressSnapshot.mockClear();
    await projector.handleMessage('session:message', JSON.stringify({
      sessionId: mapping.botSessionId,
      message: { direction: 'output', type: 'text', content: { text: 'token-chunk' } },
    }));
    expect(mocks.sendProgressSnapshot).not.toHaveBeenCalled();
  });

  it('终态消息在计数达上限后仍必达；非终态超上限跳过', async () => {
    const projector = new ImConversationProjector(() => ({
      eval: (...a: unknown[]) => mocks.redisEval(...a),
    }) as never);
    // Lua 返回 0：非终态不允许，终态仍发送（终态调用带 isFinal=true）
    mocks.redisEval.mockResolvedValue(0);
    const nonFinal = await (projector as unknown as { reserveProgress: (...a: unknown[]) => Promise<{ allowed: boolean }> })
      .reserveProgress(mapping.botSessionId, 'm1', false);
    expect(nonFinal.allowed).toBe(false);
    mocks.sendProgressSnapshot.mockClear();
    await projector.handleMessage('session:status', JSON.stringify({
      sessionId: mapping.botSessionId, status: 'idling', promptCompleted: true,
    }));
    // handleSessionStatus 调用 reserveProgress(true)；在真实 Lua 中 final 不受 count 上限限制
    expect(mocks.redisEval).toHaveBeenCalledWith(
      expect.any(String), 1, expect.stringContaining('im:progress:'),
      '1', expect.any(String), expect.any(String), expect.any(String), '3600',
    );
  });

  it('Redis 异常时非终态 fail-closed 跳过，终态仍放行', async () => {
    const projector = new ImConversationProjector(() => ({
      eval: async () => { throw new Error('redis down'); },
    }) as never);
    const nonFinal = await (projector as unknown as { reserveProgress: (...a: unknown[]) => Promise<{ allowed: boolean }> })
      .reserveProgress('s1', 'm1', false);
    expect(nonFinal.allowed).toBe(false);
    const final = await (projector as unknown as { reserveProgress: (...a: unknown[]) => Promise<{ allowed: boolean }> })
      .reserveProgress('s1', 'm1', true);
    expect(final.allowed).toBe(true);
  });
});
