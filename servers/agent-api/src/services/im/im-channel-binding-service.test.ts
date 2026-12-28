import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  botLean: vi.fn(),
  connectionLean: vi.fn(),
  bindingCreate: vi.fn(),
  bindingFindByIdLean: vi.fn(),
  bindingDeleteOne: vi.fn(),
  bindingDeleteMany: vi.fn(),
  mappingUpdateMany: vi.fn(),
}));

vi.mock('../../models/bot.js', () => ({
  Bot: { findOne: () => ({ select: () => ({ lean: async () => ({ _id: 'bot1' }) }), lean: () => mocks.botLean() }) },
}));
vi.mock('../../models/im-app-connection.js', () => ({
  ImAppConnection: { findOne: () => ({ lean: () => mocks.connectionLean() }) },
}));
vi.mock('../../models/bot-im-channel-binding.js', () => ({
  BotImChannelBinding: {
    create: (...a: unknown[]) => mocks.bindingCreate(...a),
    findById: () => ({ lean: () => mocks.bindingFindByIdLean() }),
    deleteOne: (...a: unknown[]) => mocks.bindingDeleteOne(...a),
    deleteMany: (...a: unknown[]) => mocks.bindingDeleteMany(...a),
  },
}));
vi.mock('../../models/im-conversation-mapping.js', () => ({
  ImConversationMapping: { updateMany: (...a: unknown[]) => mocks.mappingUpdateMany(...a) },
}));
vi.mock('../../models/im-user-binding.js', () => ({ ImUserBinding: {} }));

import { ImChannelBindingService } from './im-channel-binding-service.js';
import { runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';

const WS = '507f1f77bcf86cd7994390b1';
const BOT_ID = '507f1f77bcf86cd7994390c1';
const CB_ID = '507f1f77bcf86cd7994390c2';
const C1 = '507f1f77bcf86cd7994390c3';
const C2 = '507f1f77bcf86cd7994390c4';
const TENANT = '507f1f77bcf86cd7994390a1';
const admin: WorkspaceContext = { id: WS, tenantId: TENANT, type: 'normal', role: 'admin', readOnly: false, globalWorkspaceId: WS };
const readonly: WorkspaceContext = { id: WS, tenantId: TENANT, type: 'global', role: 'developer', readOnly: true, globalWorkspaceId: WS };

const slackConn = { _id: C1, name: 'Slack App', platform: 'SLACK', enabled: true, deletedAt: null };
const wechatConn = { _id: C2, name: 'WeChat App', platform: 'WECHAT', enabled: true, deletedAt: null };

describe('ImChannelBindingService 规则与只读门禁', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.botLean.mockResolvedValue({ _id: BOT_ID, workspaceId: WS });
    mocks.connectionLean.mockImplementation(async () => slackConn);
    mocks.bindingCreate.mockImplementation(async (doc: Record<string, unknown>) => ({
      toObject: () => ({ _id: CB_ID, ...doc }),
    }));
    mocks.bindingFindByIdLean.mockResolvedValue({
      _id: CB_ID, tenantId: TENANT, workspaceId: WS, botId: BOT_ID, appConnectionId: C1,
      platform: 'SLACK', routeType: 'GROUP', channelId: 'g1', enabled: true, redactSensitiveContent: true,
    });
    mocks.bindingDeleteOne.mockResolvedValue({ deletedCount: 1 });
    mocks.bindingDeleteMany.mockResolvedValue({ deletedCount: 2 });
    mocks.mappingUpdateMany.mockResolvedValue({ modifiedCount: 3 });
  });

  it('WECHAT 仅 DM / "*" 仅 DM / 公开频道强制脱敏', async () => {
    const service = new ImChannelBindingService();
    mocks.connectionLean.mockResolvedValueOnce(wechatConn);
    await expect(runWithWorkspace(admin, () => service.create('u1', TENANT, BOT_ID, {
      appConnectionId: C2, routeType: 'GROUP', channelId: 'g1',
    }))).rejects.toThrow('IM_WECHAT_DM_ONLY');

    await expect(runWithWorkspace(admin, () => service.create('u1', TENANT, BOT_ID, {
      appConnectionId: C1, routeType: 'GROUP', channelId: '*',
    }))).rejects.toThrow('IM_CHANNEL_ID_INVALID');

    await expect(runWithWorkspace(admin, () => service.create('u1', TENANT, BOT_ID, {
      appConnectionId: C1, routeType: 'GROUP', channelId: 'g1', redactSensitiveContent: false,
    }))).rejects.toThrow('IM_PUBLIC_CHANNEL_REDACTION_REQUIRED');
  });

  it('合法创建默认 DM "*" 与唯一冲突（E11000 → BOT_IM_CHANNEL_CONFLICT）', async () => {
    const service = new ImChannelBindingService();
    const created = await runWithWorkspace(admin, () => service.create('u1', TENANT, BOT_ID, {
      appConnectionId: C1, routeType: 'DM', channelId: '*',
    }));
    expect(created).toMatchObject({ routeType: 'DM', channelId: '*', redactSensitiveContent: true, platform: 'SLACK' });
    mocks.bindingCreate.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }));
    await expect(runWithWorkspace(admin, () => service.create('u1', TENANT, BOT_ID, {
      appConnectionId: C1, routeType: 'DM', channelId: '*',
    }))).rejects.toThrow('BOT_IM_CHANNEL_CONFLICT');
  });

  it('更新公开频道不可关闭脱敏；全局只读拦截全部写操作；删除级联硬删并关闭映射', async () => {
    const service = new ImChannelBindingService();
    await expect(runWithWorkspace(admin, () => service.update('u1', TENANT, CB_ID, {
      redactSensitiveContent: false,
    }))).rejects.toThrow('IM_PUBLIC_CHANNEL_REDACTION_REQUIRED');
    await expect(runWithWorkspace(readonly, () => service.update('u1', TENANT, CB_ID, {
      enabled: false,
    }))).rejects.toThrow('global workspace is read-only');
    await expect(runWithWorkspace(readonly, () => service.delete('u1', TENANT, CB_ID))).rejects.toThrow(
      'global workspace is read-only',
    );
    const cascade = await runWithWorkspace(admin, () => service.deleteByBotCascade(BOT_ID));
    expect(cascade).toEqual({ bindings: 2, mappings: 3 });
    expect(mocks.bindingDeleteMany).toHaveBeenCalledWith({ botId: BOT_ID });
    expect(mocks.mappingUpdateMany).toHaveBeenCalledWith(
      { botId: BOT_ID, status: { $ne: 'CLOSED' } },
      { $set: { status: 'CLOSED' } },
    );
  });
});
