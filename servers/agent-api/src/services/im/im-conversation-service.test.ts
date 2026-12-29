import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  openBotSession: vi.fn(),
  sendUserMessage: vi.fn(),
  mappingUpdateMany: vi.fn(),
  mappingUpdateOne: vi.fn(),
  mappingCreate: vi.fn(),
  mappingFindOneLean: vi.fn(),
  channelUpdateOne: vi.fn(),
  bindingUpdateOne: vi.fn(),
  sendText: vi.fn(),
}));

vi.mock('../../models/session.js', () => ({
  Session: { findById: () => ({ lean: async () => null }) },
}));
vi.mock('../../models/bot.js', () => ({ Bot: { findById: () => ({ lean: async () => null }) } }));
vi.mock('../../models/im-conversation-mapping.js', () => ({
  ImConversationMapping: {
    findOne: () => ({ sort: () => ({ lean: () => mocks.mappingFindOneLean() }), lean: () => mocks.mappingFindOneLean() }),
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
  imReplyService: { sendText: (...a: unknown[]) => mocks.sendText(...a) },
}));
vi.mock('./im-user-binding-service.js', () => ({
  imUserBindingService: {},
}));

import { ImConversationService, forceNewKey } from './im-conversation-service.js';

function createRedis() {
  const map = new Map<string, string>();
  return {
    map,
    failSet: false,
    async set(key: string, value: string, _ex?: string, _ttl?: number, nx?: string) {
      if (this.failSet) throw new Error('redis set down');
      if (nx === 'NX' && map.has(key)) return null;
      map.set(key, value);
      return 'OK';
    },
    async getdel(key: string) {
      const value = map.get(key) ?? null;
      map.delete(key);
      return value;
    },
    async get(key: string) { return map.get(key) ?? null; },
    async eval(script: string, _n: number, key: string, token: string) {
      if (script.includes('get') && map.get(key) === token) {
        map.delete(key);
        return 1;
      }
      return 0;
    },
  };
}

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

let redis: ReturnType<typeof createRedis>;
let service: ImConversationService;
const NEW_KEY = forceNewKey('cb1', 'u1', 'D-1', null);

describe('ImConversationService force-new 隔离、失败恢复与映射并发', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    redis = createRedis();
    service = new ImConversationService(() => redis as never);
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
    mocks.sendText.mockResolvedValue({ ok: true });
  });

  it('force-new 标记键按 channelId + threadKey 隔离：A 会话 /new 不影响 B 会话', () => {
    const a = forceNewKey('cb1', 'u1', 'D-A', null);
    const b = forceNewKey('cb1', 'u1', 'D-B', null);
    const thread = forceNewKey('cb1', 'u1', 'D-A', '1700.1');
    expect(a).not.toBe(b);
    expect(a).not.toBe(thread);
    expect(a).toContain('im:conv:force-new:cb1:u1:');
  });

  it('/new 先写 marker 再关闭 ACTIVE 映射；下一条消息 force-new 关闭同会话旧映射并新建', async () => {
    await service.handleNew(baseInput);
    expect(redis.map.get(NEW_KEY)).toBe('1');
    expect(mocks.mappingUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', channelId: 'D-1', threadKey: null, status: 'ACTIVE' }),
      { $set: { status: 'CLOSED' } },
    );

    mocks.mappingUpdateMany.mockClear();
    const resultA = await service.drive({ ...baseInput, channelId: 'D-1' });
    expect(resultA.status).toBe('DONE');
    expect(redis.map.has(NEW_KEY)).toBe(false);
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
    expect(forceNewKey('cb1', 'u1', 'D-B', null)).not.toBe(NEW_KEY);
  });

  it('handleNew marker 写失败不关闭映射、不回复成功确认', async () => {
    redis.failSet = true;
    const result = await service.handleNew(baseInput);
    expect(result).toEqual({ status: 'SKIPPED', errorCode: 'IM_NEW_SESSION_MARKER_FAILED' });
    expect(mocks.mappingUpdateMany).not.toHaveBeenCalled();
    expect(mocks.sendText).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('暂时无法开始新会话'));
    expect(mocks.sendText).not.toHaveBeenCalledWith(expect.anything(), expect.stringContaining('已关闭当前会话'));
    expect(redis.map.has(NEW_KEY)).toBe(false);
  });

  it('/new 后打开新会话失败恢复 marker，下一条重试仍 forceNew=true 新建会话', async () => {
    await service.handleNew(baseInput);
    expect(redis.map.get(NEW_KEY)).toBe('1');
    mocks.openBotSession.mockResolvedValueOnce({
      session: null, reused: false, errorCode: 'CONTROLLER_OFFLINE', errorMessage: 'offline',
    });
    const failed = await service.drive({ ...baseInput, channelId: 'D-1' });
    expect(failed).toEqual({ status: 'SKIPPED', errorCode: 'IM_BOT_UNAVAILABLE' });
    // 失败后 marker 仍保留，旧映射未被提前关闭
    expect(redis.map.get(NEW_KEY)).toBe('1');

    mocks.openBotSession.mockClear();
    const retried = await service.drive({ ...baseInput, channelId: 'D-1' });
    expect(retried.status).toBe('DONE');
    expect(mocks.openBotSession).toHaveBeenCalledWith('u1', 'bot1', true);
    expect(redis.map.has(NEW_KEY)).toBe(false);
    expect(mocks.mappingCreate).toHaveBeenCalledTimes(1);
  });

  it('并发建映射遇唯一局部索引 E11000 时复取已有 ACTIVE 映射，不产生两份 ACTIVE', async () => {
    // 模拟并发建档命中 uniq_im_conversation_mapping_active
    mocks.mappingCreate.mockRejectedValueOnce(Object.assign(new Error('dup active'), { code: 11000 }));
    mocks.mappingFindOneLean
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ _id: 'other-active', botSessionId: '507f1f77bcf86cd799439099', status: 'ACTIVE' });
    const result = await service.drive({ ...baseInput, channelId: 'D-1' });
    expect(result.status).toBe('DONE');
    expect(mocks.mappingCreate).toHaveBeenCalledTimes(1);
    expect(mocks.mappingUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'ACTIVE' }),
      { $set: { status: 'CLOSED' } },
    );
  });

  it('会话锁竞争超时抛可重试错误（不返回静默 SKIPPED），前条释放后重试成功', async () => {
    const quickService = new ImConversationService(() => redis as never, 40);
    let resolveOpen!: (value: unknown) => void;
    mocks.openBotSession.mockImplementationOnce(
      () => new Promise((resolve) => { resolveOpen = resolve; }),
    );
    const first = quickService.drive({ ...baseInput, channelId: 'D-LOCK' });
    await vi.waitFor(() => expect(mocks.openBotSession).toHaveBeenCalledTimes(1));
    await expect(quickService.drive({ ...baseInput, channelId: 'D-LOCK' }))
      .rejects.toThrow('IM_CONVERSATION_LOCK_BUSY');
    resolveOpen({
      session: { id: '507f1f77bcf86cd799439011', userId: 'u1', botId: 'bot1', status: 'idling' },
      reused: false, errorCode: null, errorMessage: null,
    });
    await expect(first).resolves.toMatchObject({ status: 'DONE' });
    // Worker 收到可重试失败后会重试；锁释放后重试应正常处理，不静默丢弃
    const retried = await quickService.drive({ ...baseInput, channelId: 'D-LOCK' });
    expect(retried.status).toBe('DONE');
  });

});
