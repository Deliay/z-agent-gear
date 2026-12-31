import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Bot } from '../../models/bot.js';
import { Controller } from '../../models/controller.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { Session } from '../../models/session.js';
import { WorkspaceBotMemory } from '../../models/workspace-bot-memory.js';
import { WorkspaceBotMemoryEvent } from '../../models/workspace-bot-memory-event.js';
import { Model } from '../../models/model.js';
import { Provider } from '../../models/provider.js';
import { BotImChannelBinding } from '../../models/bot-im-channel-binding.js';
import { ImConversationMapping } from '../../models/im-conversation-mapping.js';
import { billingClient } from '../billing-client.js';
import { hostedRunner } from './hosted-runner.js';
import { botService } from './bot-service.js';
import { workspaceService } from '../workspace-service.js';
import { runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';

let server: MongoMemoryServer;
const tenantId = new mongoose.Types.ObjectId();
const wsId = new mongoose.Types.ObjectId();
const userId = new mongoose.Types.ObjectId();

const adminCtx: WorkspaceContext = {
  id: String(wsId),
  tenantId: String(tenantId),
  type: 'normal',
  role: 'admin',
  readOnly: false,
  globalWorkspaceId: String(wsId),
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-bot-service-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  botService.setProjectFilePort(null);
  const cols = await mongoose.connection.db!.collections();
  await Promise.all(cols.map((c) => c.deleteMany({})));
});

describe('BotService', () => {
  it('creates WORKSPACE HOSTED bot with default 7+1 tool groups and initial memory, validates slug uniqueness, and deletes cleanly', async () => {
    vi.spyOn(workspaceService, 'systemWorkspaceContext').mockResolvedValue(adminCtx);

    await runWithWorkspace(adminCtx, async () => {
      const bot = await botService.create(String(userId), 'Alice', {
        scope: 'WORKSPACE',
        slug: 'ops-bot',
        name: '运维助手',
      });
      expect(bot.runtimeMode).toBe('HOSTED');
      expect(bot.enabledToolGroups).toContain('bot_memory');
      expect(bot.enabledToolGroups).toHaveLength(8);

      await expect(
        botService.create(String(userId), 'Alice', {
          scope: 'WORKSPACE',
          slug: 'ops-bot',
          name: '重复',
        }),
      ).rejects.toThrow('Bot slug already exists');

      await expect(
        botService.create(String(userId), 'Alice', {
          scope: 'WORKSPACE',
          slug: 'Bad_Slug',
          name: '非法',
        }),
      ).rejects.toThrow('invalid bot slug');

      const sessDoc = await Session.create({
        userId,
        tenantId,
        workspaceId: wsId,
        runtimeKind: 'HOSTED_TOOL_LOOP',
        botId: new mongoose.Types.ObjectId(bot.id),
        status: 'idling',
      });
      const cancelSpy = vi.spyOn(hostedRunner, 'publishCancel').mockResolvedValue(undefined);
      const revokeSpy = vi.spyOn(billingClient, 'revokeApiKeysBySession').mockResolvedValue(undefined);

      const deleted = await botService.delete(String(userId), bot.id);
      expect(deleted).toBe(true);
      expect(await WorkspaceBotMemory.countDocuments({ botId: bot.id })).toBe(0);
      expect(await WorkspaceBotMemoryEvent.countDocuments({ botId: bot.id })).toBe(0);
      const sess = await Session.findOne({ botId: bot.id }).lean();
      expect(sess?.status).toBe('ended');
      expect(cancelSpy).toHaveBeenCalledWith(String(sessDoc._id));
      expect(revokeSpy).toHaveBeenCalledWith(String(sessDoc._id));
    });
  });

  it('enforces PROJECT bot confirmation, online precondition, file write before save, and bot_memory rejection', async () => {
    await runWithWorkspace(adminCtx, async () => {
      const ctrl = await Controller.create({
        userId,
        tenantId,
        workspaceId: wsId,
        keyId: new mongoose.Types.ObjectId(),
        name: 'local-1',
        hostname: 'host-1',
        version: '1.0.0',
        type: 'local',
        status: 'online',
      });
      const wd = await WorkingDirectory.create({
        userId,
        tenantId,
        controllerId: ctrl._id,
        name: 'repo-a',
        path: '/tmp/repo-a',
      });

      await expect(
        botService.create(String(userId), 'Alice', {
          scope: 'PROJECT',
          slug: 'proj-bot',
          name: '项目 Bot',
          controllerId: String(ctrl._id),
          workingDirectoryId: String(wd._id),
          repoWriteAcknowledged: false,
        }),
      ).rejects.toThrow('REPO_WRITE_CONFIRMATION_REQUIRED');

      await expect(
        botService.create(String(userId), 'Alice', {
          scope: 'PROJECT',
          slug: 'proj-bot',
          name: '项目 Bot',
          controllerId: String(ctrl._id),
          workingDirectoryId: String(wd._id),
          enabledToolGroups: ['bot_memory'],
          repoWriteAcknowledged: true,
        }),
      ).rejects.toThrow('invalid tool group: bot_memory');

      const writeInitialFiles = vi.fn().mockRejectedValueOnce(new Error('permission denied'));
      botService.setProjectFilePort({
        writeInitialFiles,
        writeSoulFile: vi.fn().mockResolvedValue({}),
      });

      await expect(
        botService.create(String(userId), 'Alice', {
          scope: 'PROJECT',
          slug: 'proj-bot',
          name: '项目 Bot',
          controllerId: String(ctrl._id),
          workingDirectoryId: String(wd._id),
          soulMarkdown: '# role',
          repoWriteAcknowledged: true,
        }),
      ).rejects.toThrow('permission denied');
      expect(await botService.list(String(userId))).toHaveLength(0);

      writeInitialFiles.mockResolvedValueOnce({ soulSha256: 'abc', memorySha256: 'def' });
      const created = await botService.create(String(userId), 'Alice', {
        scope: 'PROJECT',
        slug: 'proj-bot',
        name: '项目 Bot',
        controllerId: String(ctrl._id),
        workingDirectoryId: String(wd._id),
        soulMarkdown: '# role',
        repoWriteAcknowledged: true,
      });
      expect(created.scope).toBe('PROJECT');
      expect(created.soulMarkdown).toBe('# role');
      expect(created.controllerName).toBe('local-1');
      expect(created.workingDirectoryName).toBe('repo-a');
      expect(created.controllerOnline).toBe(true);
    });
  });

  it('auto-merges bot_memory for WORKSPACE+HOSTED even when explicit tool groups omit it', async () => {
    await runWithWorkspace(adminCtx, async () => {
      const bot = await botService.create(String(userId), 'Alice', {
        scope: 'WORKSPACE',
        slug: 'minimal-bot',
        name: 'Minimal',
        enabledToolGroups: ['valut'],
      });
      expect(bot.enabledToolGroups).toEqual(['valut', 'bot_memory']);
    });
  });

  it('clears controllerId/workingDirectoryId/defaultHarnessKey when switching WORKSPACE bot CONTROLLER -> HOSTED', async () => {
    await runWithWorkspace(adminCtx, async () => {
      const ctrl = await Controller.create({
        userId,
        tenantId,
        workspaceId: wsId,
        keyId: new mongoose.Types.ObjectId(),
        name: 'c-switch',
        hostname: 'h-switch',
        version: '1.0.0',
        type: 'local',
        status: 'online',
      });
      const wd = await WorkingDirectory.create({
        userId,
        tenantId,
        controllerId: ctrl._id,
        name: 'wd-switch',
        path: '/tmp/switch',
      });

      const created = await botService.create(String(userId), 'Alice', {
        scope: 'WORKSPACE',
        slug: 'switch-bot',
        name: 'Switch',
        runtimeMode: 'CONTROLLER',
        controllerId: String(ctrl._id),
        workingDirectoryId: String(wd._id),
      });
      expect(created.runtimeMode).toBe('CONTROLLER');
      expect(created.controllerId).toBe(String(ctrl._id));

      const updated = await botService.update(String(userId), created.id, {
        runtimeMode: 'HOSTED',
      });
      expect(updated.runtimeMode).toBe('HOSTED');
      expect(updated.controllerId).toBeNull();
      expect(updated.workingDirectoryId).toBeNull();
      expect(updated.defaultHarnessKey).toBeNull();
      expect(updated.enabledToolGroups).toContain('bot_memory');
    });
  });

  it('deletes IM channel bindings hard and closes conversation mappings on bot delete cascade', async () => {
    await runWithWorkspace(adminCtx, async () => {
      const created = await botService.create(String(userId), 'Alice', {
        scope: 'WORKSPACE', slug: 'cascade-bot', name: 'Cascade', runtimeMode: 'HOSTED',
      });
      const binding = await BotImChannelBinding.create({
        userId, tenantId, workspaceId: wsId, botId: created.id, appConnectionId: new mongoose.Types.ObjectId(),
        platform: 'SLACK', routeType: 'DM', channelId: 'dm-cascade', enabled: true, redactSensitiveContent: true,
      });
      const mapping = await ImConversationMapping.create({
        userId, tenantId, workspaceId: wsId, appConnectionId: binding.appConnectionId,
        platform: 'SLACK', channelBindingId: binding._id, botId: created.id, routeType: 'DM',
        channelId: 'dm-cascade', threadKey: null, conversationKey: 'dm-cascade:u1',
        botSessionId: new mongoose.Types.ObjectId(), status: 'ACTIVE',
      });
      const deleted = await botService.delete(String(userId), created.id);
      expect(deleted).toBe(true);
      expect(await BotImChannelBinding.countDocuments({ botId: created.id })).toBe(0);
      const afterMapping = await ImConversationMapping.findById(mapping._id).lean();
      expect(afterMapping?.status).toBe('CLOSED');
    });
  });
});


describe('BotService.listForQuickJump（QuickJump 轻量投影）', () => {
  it('需要 WorkspaceContext；仅 select 元信息字段，不加载人设/记忆/绑定 join', async () => {
    await runWithWorkspace(adminCtx, async () => {
      const created = await botService.create(String(userId), 'Alice', {
        scope: 'WORKSPACE',
        slug: 'quick-bot',
        name: 'Quick Bot',
        description: 'searchable',
      });
      await Bot.updateOne(
        { _id: created.id },
        { $set: { soulMarkdown: 'soul-secret-token', memoryMarkdownCache: 'memory-secret-token' } },
      );
      const captured: string[] = [];
      const originalFind = Bot.find.bind(Bot);
      const findSpy = vi.spyOn(Bot, 'find').mockImplementation(((...args: unknown[]) => {
        const query = (originalFind as (...a: unknown[]) => any)(...args);
        const originalSelect = query.select.bind(query);
        query.select = (fields: string) => {
          captured.push(String(fields));
          return originalSelect(fields);
        };
        return query;
      }) as never);
      const bindSpy = vi.spyOn(botService, 'deriveBindingsMap');

      const rows = await botService.listForQuickJump(String(userId));

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: created.id,
        name: 'Quick Bot',
        slug: 'quick-bot',
        description: 'searchable',
        scope: 'WORKSPACE',
        runtimeMode: 'HOSTED',
      });
      expect(rows[0]).not.toHaveProperty('soulMarkdown');
      expect(rows[0]).not.toHaveProperty('memoryMarkdownCache');
      expect(captured).toEqual(['_id name slug description scope runtimeMode updatedAt']);
      expect(bindSpy).not.toHaveBeenCalled();
      findSpy.mockRestore();
      bindSpy.mockRestore();
    });
  });

  it('无上下文时 requireContext 拒绝（由 QuickJump 服务跳过）', async () => {
    await expect(botService.listForQuickJump(String(userId))).rejects.toThrow();
  });
});


describe('BotService defaultModelId 保存校验（网关可调用口径）', () => {
  it('rejects invisible ids as model not found and visible unavailable as MODEL_UNAVAILABLE with zero writes', async () => {
    vi.spyOn(workspaceService, 'systemWorkspaceContext').mockResolvedValue(adminCtx);
    const provider = await Provider.create({
      name: `p-bot-${Date.now()}`,
      type: 'OpenAI',
      endpoint: 'http://127.0.0.1:1/v1',
      encryptedCredential: { iv: 'iv', ciphertext: 'c', tag: 't' },
      isEnabled: true,
      scope: 'user',
      tenantId,
      workspaceId: wsId,
    });
    const disabledProvider = await Provider.create({
      name: `p-off-${Date.now()}`,
      type: 'OpenAI',
      endpoint: 'http://127.0.0.1:1/v1',
      encryptedCredential: { iv: 'iv', ciphertext: 'c', tag: 't' },
      isEnabled: false,
      scope: 'user',
      tenantId,
      workspaceId: wsId,
    });
    const globalProvider = await Provider.create({
      name: `p-global-${Date.now()}`,
      type: 'OpenAI',
      endpoint: 'http://127.0.0.1:1/v1',
      encryptedCredential: { iv: 'iv', ciphertext: 'c', tag: 't' },
      isEnabled: true,
      scope: 'global',
      tenantId: null,
      workspaceId: null,
    });
    const callable = await Model.create({
      providerId: provider._id,
      name: 'callable',
      scope: 'user',
      isEnabled: true,
      tenantId,
      workspaceId: wsId,
      pricing: null,
    });
    const disabled = await Model.create({
      providerId: provider._id,
      name: 'disabled',
      scope: 'user',
      isEnabled: false,
      tenantId,
      workspaceId: wsId,
    });
    const badProvider = await Model.create({
      providerId: disabledProvider._id,
      name: 'bad-provider',
      scope: 'user',
      isEnabled: true,
      tenantId,
      workspaceId: wsId,
    });
    const unpricedGlobal = await Model.create({
      providerId: globalProvider._id,
      name: 'unpriced-global',
      scope: 'global',
      isEnabled: true,
      tenantId: null,
      workspaceId: null,
      pricing: null,
    });
    const otherWs = new mongoose.Types.ObjectId();
    const otherWorkspaceModel = await Model.create({
      providerId: provider._id,
      name: 'other-ws',
      scope: 'user',
      isEnabled: true,
      tenantId,
      workspaceId: otherWs,
    });

    const snapshotBots = await Bot.countDocuments({});
    const snapshotMem = await WorkspaceBotMemory.countDocuments({});

    await runWithWorkspace(adminCtx, async () => {
      const existing = await botService.create(String(userId), 'Alice', {
        scope: 'WORKSPACE',
        slug: 'valid-bot',
        name: 'Valid',
        defaultModelId: String(callable._id),
      });
      expect(existing.defaultModelId).toBe(String(callable._id));

      for (const id of ['bad-id', String(new mongoose.Types.ObjectId()), String(otherWorkspaceModel._id)]) {
        await expect(
          botService.create(String(userId), 'Alice', {
            scope: 'WORKSPACE',
            slug: 'invalid-visible-bot',
            name: 'Invalid',
            defaultModelId: id,
          }),
        ).rejects.toThrow('model not found');
      }
      for (const id of [String(disabled._id), String(badProvider._id), String(unpricedGlobal._id)]) {
        await expect(
          botService.create(String(userId), 'Alice', {
            scope: 'WORKSPACE',
            slug: 'unavailable-bot',
            name: 'Unavailable',
            defaultModelId: id,
          }),
        ).rejects.toMatchObject({ message: 'MODEL_UNAVAILABLE', extensions: { code: 'MODEL_UNAVAILABLE' } });
      }
      const nullBot = await botService.create(String(userId), 'Alice', {
        scope: 'WORKSPACE',
        slug: 'null-bot',
        name: 'Null',
        defaultModelId: null,
      });
      expect(nullBot.defaultModelId).toBeNull();

      await expect(
        botService.update(String(userId), existing.id, { defaultModelId: String(disabled._id) }),
      ).rejects.toMatchObject({ message: 'MODEL_UNAVAILABLE', extensions: { code: 'MODEL_UNAVAILABLE' } });
      const cleared = await botService.update(String(userId), existing.id, { defaultModelId: null });
      expect(cleared.defaultModelId).toBeNull();
    });

    expect(await Bot.countDocuments({})).toBe(snapshotBots + 2);
    expect(await WorkspaceBotMemory.countDocuments({})).toBe(snapshotMem + 2);
  });
});
