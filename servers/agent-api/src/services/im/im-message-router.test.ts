import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  channelFindOne: vi.fn(),
  resolveBinding: vi.fn(),
  sendBindingGuide: vi.fn(),
  sendHelp: vi.fn(),
  sendText: vi.fn(),
  sendActionResult: vi.fn(),
  sendWorkspaceDenied: vi.fn(),
  executeFromText: vi.fn(),
  handleNew: vi.fn(),
  drive: vi.fn(),
  actorWorkspace: { user: { id: 'u1', tenantId: 't1', name: 'A' }, workspace: { id: 'w1', tenantId: 't1', type: 'normal', role: 'admin', readOnly: false, globalWorkspaceId: 'w1' } },
}));

vi.mock('../../models/bot-im-channel-binding.js', () => ({
  BotImChannelBinding: { findOne: () => ({ lean: () => mocks.channelFindOne() }) },
}));
vi.mock('./im-user-binding-service.js', () => ({
  imUserBindingService: { resolveActiveByExternal: (...a: unknown[]) => mocks.resolveBinding(...a) },
}));
vi.mock('./im-reply-service.js', () => ({
  imReplyService: {
    sendBindingGuide: (...a: unknown[]) => mocks.sendBindingGuide(...a),
    sendHelp: (...a: unknown[]) => mocks.sendHelp(...a),
    sendText: (...a: unknown[]) => mocks.sendText(...a),
    sendActionResult: (...a: unknown[]) => mocks.sendActionResult(...a),
    sendWorkspaceDenied: (...a: unknown[]) => mocks.sendWorkspaceDenied(...a),
  },
}));
vi.mock('./im-action-service.js', () => ({
  imActionService: { executeFromText: (...a: unknown[]) => mocks.executeFromText(...a) },
}));
vi.mock('./im-conversation-service.js', () => ({
  imConversationService: {
    handleNew: (...a: unknown[]) => mocks.handleNew(...a),
    drive: (...a: unknown[]) => mocks.drive(...a),
  },
}));
vi.mock('./im-workspace-context.js', () => ({
  resolveImActorWorkspace: async () => mocks.actorWorkspace,
  runWithImUserWorkspace: async (_a: unknown, fn: () => Promise<unknown>) => await fn(),
}));

import { ImMessageRouter } from './im-message-router.js';

const connection = { _id: 'c1', tenantId: 't1', userId: 'u1', platform: 'SLACK', enabled: true, deletedAt: null };
const binding = { _id: 'b1', userId: 'u1', tenantId: 't1', appConnectionId: 'c1', platform: 'SLACK', status: 'ACTIVE', externalUserId: 'U1' };
const channelBinding = { _id: 'cb1', botId: 'bot1', workspaceId: 'w1', appConnectionId: 'c1', platform: 'SLACK', channelId: '*', enabled: true };

describe('ImMessageRouter 顺序与未绑定边界', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveBinding.mockResolvedValue(binding);
    mocks.channelFindOne.mockResolvedValue(null);
    mocks.executeFromText.mockResolvedValue({ result: 'handled', message: '已处理', deepLink: null });
  });

  it('已绑定用户审批指令/帮助/未知斜杠在频道绑定匹配前处理（通知卡片 DM 可直接审批）', async () => {
    const router = new ImMessageRouter();
    const approve = await router.routeEvent(
      { eventKind: 'MESSAGE', externalUserId: 'U1', channelId: 'D-1', routeTypeHint: 'DM', text: '/approve CODE123456', mentionBot: false },
      connection,
    );
    expect(approve.status).toBe('DONE');
    expect(mocks.executeFromText).toHaveBeenCalledWith(expect.objectContaining({ command: '/approve', code: 'CODE123456' }));
    expect(mocks.channelFindOne).not.toHaveBeenCalled();

    const help = await router.routeEvent(
      { eventKind: 'MESSAGE', externalUserId: 'U1', channelId: 'D-1', routeTypeHint: 'DM', text: '/help', mentionBot: false },
      connection,
    );
    expect(help.status).toBe('DONE');
    expect(mocks.sendHelp).toHaveBeenCalledTimes(1);
    expect(mocks.channelFindOne).not.toHaveBeenCalled();

    const unknown = await router.routeEvent(
      { eventKind: 'MESSAGE', externalUserId: 'U1', channelId: 'D-1', routeTypeHint: 'DM', text: '/xyz', mentionBot: false },
      connection,
    );
    expect(unknown.status).toBe('DONE');
    expect(mocks.sendText).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('未知指令'));
  });

  it('未绑定用户普通 DM 未命中频道绑定静默忽略，不发绑定引导/不泄露 Bot 存在', async () => {
    mocks.resolveBinding.mockResolvedValue(null);
    const router = new ImMessageRouter();
    const outcome = await router.routeEvent(
      { eventKind: 'MESSAGE', externalUserId: 'U-UNBOUND', channelId: 'D-9', routeTypeHint: 'DM', text: '你好', mentionBot: false },
      connection,
    );
    expect(outcome).toEqual({ status: 'SKIPPED', errorCode: 'IM_CHANNEL_NOT_BOUND' });
    expect(mocks.sendBindingGuide).not.toHaveBeenCalled();
    expect(mocks.drive).not.toHaveBeenCalled();
  });

  it('命中频道绑定后才对未绑定发送者回一次性绑定引导', async () => {
    mocks.resolveBinding.mockResolvedValue(null);
    mocks.channelFindOne.mockResolvedValueOnce(null).mockResolvedValueOnce(channelBinding);
    const router = new ImMessageRouter();
    const outcome = await router.routeEvent(
      { eventKind: 'MESSAGE', externalUserId: 'U-UNBOUND', channelId: 'D-9', routeTypeHint: 'DM', text: '你好', mentionBot: false },
      connection,
    );
    expect(outcome).toEqual({ status: 'SKIPPED', errorCode: 'IM_UNBOUND_USER' });
    expect(mocks.sendBindingGuide).toHaveBeenCalledTimes(1);
  });

  it('/new 与普通消息需频道匹配；停用精确不回落默认', async () => {
    const router = new ImMessageRouter();
    mocks.channelFindOne.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    const noChannel = await router.routeEvent(
      { eventKind: 'MESSAGE', externalUserId: 'U1', channelId: 'D-1', routeTypeHint: 'DM', text: '/new', mentionBot: false },
      connection,
    );
    expect(noChannel).toEqual({ status: 'SKIPPED', errorCode: 'IM_CHANNEL_NOT_BOUND' });
    expect(mocks.handleNew).not.toHaveBeenCalled();

    mocks.channelFindOne.mockResolvedValueOnce(channelBinding);
    mocks.handleNew.mockResolvedValue({ status: 'DONE' });
    const withChannel = await router.routeEvent(
      { eventKind: 'MESSAGE', externalUserId: 'U1', channelId: 'D-1', routeTypeHint: 'DM', threadKey: null, text: '/new', mentionBot: false },
      connection,
    );
    expect(withChannel.status).toBe('DONE');
    expect(mocks.handleNew).toHaveBeenCalledTimes(1);

    // 精确停用 → 不回落默认 *
    mocks.channelFindOne.mockResolvedValueOnce({ ...channelBinding, channelId: 'D-1', enabled: false });
    const disabledExact = await router.routeEvent(
      { eventKind: 'MESSAGE', externalUserId: 'U1', channelId: 'D-1', routeTypeHint: 'DM', text: 'hi', mentionBot: false },
      connection,
    );
    expect(disabledExact).toEqual({ status: 'SKIPPED', errorCode: 'IM_CHANNEL_NOT_BOUND' });
    expect(mocks.drive).not.toHaveBeenCalled();
  });
});
