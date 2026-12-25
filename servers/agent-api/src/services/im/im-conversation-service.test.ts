import crypto from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  redisGetdel: vi.fn(),
  redisSet: vi.fn(),
  openBotSession: vi.fn(),
  sendUserMessage: vi.fn(),
  mappingUpdateMany: vi.fn(),
  mappingUpdateOne: vi.fn(),
  mappingCreate: vi.fn(),
  mappingFindOneLean: vi.fn(),
  channelUpdateOne: vi.fn(),
  bindingUpdateOne: vi.fn(),
}));

vi.mock('../../models/session.js', () => ({
  Session: { findById: () => ({ lean: async () => null }) },
}));
vi.mock('../../models/bot.js', () => ({ Bot: { findById: () => ({ lean: async () => null }) } }));
vi.mock('../../models/im-conversation-mapping.js', () => ({
  ImConversationMapping: {
    findOne: () => ({ sort: () => ({ lean: () => mocks.mappingFindOneLean() }) }),
    updateMany: (...a: unknown[]) => mocks.mappingUpdateMany(...a),
    updateOne: (...a: unknown[]) => mocks.mappingUpdateOne(...a),
    create: (...a: unknown[]) => mocks.mappingCreate(...a),
  },
}));
vi.mock('../../models/bot-im-channel-binding.js', () => ({
  BotImChannelBinding: { updateOne: (...a: unknown[]) => mocks.channelUpdateOne(...a) },
}));
vi.mock('../../models/im-user-binding.js', () => ({
  ImUserBinding: { updateOne: (...a: unknown[]) => mocks.bindingUpdateOne(...a) },
}));
vi.mock('../session-message-service.js', () => ({
  sessionMessageService: { sendUserMessage: (...a: unknown[]) => mocks.sendUserMessage(...a) },
}));
vi.mock('../bot/project-bot-runtime.js', () => ({
  projectBotRuntime: { openBotSession: (...a: unknown[]) => mocks.openBotSession(...a) },
}));
vi.mock('../bot/session-store-context.js', () => ({
  runWithSessionStoreContext: async (_ws: string, fn: () => Promise<unknown>) => await fn(),
}));
vi.mock('./im-reply-service.js', () => ({
  imReplyService: { sendText: vi.fn(async () => ({ ok: true })) },
}));
vi.mock('./im-user-binding-service.js', () => ({
  imUserBindingService: {},
}));

import { ImConversationService, forceNewKey } from './im-conversation-service.js';

const baseInput = {
  connection: { _id: 'c1', platform: 'SLACK', tenantId: 't1' },
  channelBinding: { _id: 'cb1', botId: 'bot1', workspaceId: 'w1' },
  binding: { _id: 'b1', userId: 'u1', tenantId: 't1', externalUserId: 'U1' },
  userId: 'u1',
  tenantId: 't1',
  workspaceId: 'w1',
  platform: 'SLACK',
  routeType: 'DM' as const,
  channelId: 'D-1',
  threadKey: null as string | null,
  text: 'hello',
};

describe('ImConversationService force-new 隔离与映射原子关闭', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.openBotSession.mockResolvedValue({
      session: { id: '507f1f77bcf86cd799439011', userId: 'u1', botId: 'bot1', status: 'idling' },
      reused: false, errorCode: null, errorMessage: null,
    });
    mocks.sendUserMessage.mockResolvedValue({});
    mocks.mappingCreate.mockResolvedValue({});
    mocks.mappingUpdateMany.mockResolvedValue({ modifiedCount: 1 });
    mocks.mappingUpdateOne.mockResolvedValue({ modifiedCount: 1 });
    mocks.mappingFindOneLean.mockResolvedValue(null);
    mocks.channelUpdateOne.mockResolvedValue({});
    mocks.bindingUpdateOne.mockResolvedValue({});
  });

  it('force-new 标记键按 channelId + threadKey 隔离：A 会话 /new 不影响 B 会话', () => {
    const a = forceNewKey('cb1', 'u1', 'D-A', null);
    const b = forceNewKey('cb1', 'u1', 'D-B', null);
    const thread = forceNewKey('cb1', 'u1', 'D-A', '1700.1');
    expect(a).not.toBe(b);
    expect(a).not.toBe(thread);
    expect(a).toContain('im:conv:force-new:cb1:u1:');
  });

  it('/new 只关闭当前会话 ACTIVE 映射；下一条消息按 force-new 关闭同会话旧映射后再新建', async () => {
    mocks.redisSet.mockResolvedValue('OK');
    const service = new ImConversationService(() => ({
      set: (...a: unknown[]) => mocks.redisSet(...a),
      getdel: (...a: unknown[]) => mocks.redisGetdel(...a),
    }) as never);

    await service.handleNew(baseInput);
    const newKey = forceNewKey('cb1', 'u1', 'D-1', null);
    expect(mocks.redisSet).toHaveBeenCalledWith(newKey, '1', 'EX', 600);
    expect(mocks.mappingUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', channelId: 'D-1', threadKey: null, status: 'ACTIVE' }),
      { $set: { status: 'CLOSED' } },
    );

    // A 会话消费 force-new；B 会话的 key 不同因此不受影响
    mocks.redisGetdel.mockImplementation(async (key: string) => (key === newKey ? '1' : null));
    const resultA = await service.drive({ ...baseInput, channelId: 'D-1' });
    expect(resultA.status).toBe('DONE');
    expect(mocks.openBotSession).toHaveBeenCalledWith('u1', 'bot1', true);
    expect(mocks.mappingUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ channelId: 'D-1', threadKey: null, status: 'ACTIVE' }),
      { $set: { status: 'CLOSED' } },
    );
    const createdA = mocks.mappingCreate.mock.calls[0][0];
    expect(createdA).toMatchObject({ channelId: 'D-1', threadKey: null, status: 'ACTIVE' });

    mocks.openBotSession.mockClear();
    mocks.mappingCreate.mockClear();
    const resultB = await service.drive({ ...baseInput, channelId: 'D-B' });
    expect(resultB.status).toBe('DONE');
    expect(mocks.openBotSession).toHaveBeenCalledWith('u1', 'bot1', false);
    expect(forceNewKey('cb1', 'u1', 'D-B', null)).not.toBe(newKey);
  });
});
