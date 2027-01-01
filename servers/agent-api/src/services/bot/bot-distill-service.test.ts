import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Bot } from '../../models/bot.js';
import { Session } from '../../models/session.js';
import { AcpMessage } from '../../models/acp-message.js';
import { WorkspaceBotMemoryEvent } from '../../models/workspace-bot-memory-event.js';
import { workspaceBotMemoryService } from './workspace-bot-memory-service.js';
import { botDistillService } from './bot-distill-service.js';
import { modelSummaryClient } from '../model-summary-client.js';
import * as authMiddleware from '../../middleware/auth.js';
import { Model } from '../../models/model.js';
import { Provider } from '../../models/provider.js';
import { runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';

const mockRedis = new Map<string, string>();
vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: () => ({
    get: async (k: string) => mockRedis.get(k) ?? null,
    set: async (k: string, v: string) => {
      mockRedis.set(k, v);
      return 'OK';
    },
    del: async (k: string) => {
      mockRedis.delete(k);
      return 1;
    },
  }),
}));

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

const readOnlyCtx: WorkspaceContext = {
  id: String(wsId),
  tenantId: String(tenantId),
  type: 'global',
  role: 'developer',
  readOnly: true,
  globalWorkspaceId: String(wsId),
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-bot-distill-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  mockRedis.clear();
  vi.restoreAllMocks();
  const cols = await mongoose.connection.db!.collections();
  await Promise.all(cols.map((c) => c.deleteMany({})));
});

describe('BotDistillService', () => {
  it('previews and applies a proposal, rejects replay and version conflict, and skips autoDistill for readOnly user', async () => {
    const provider = await Provider.create({
      name: `distill-provider-${Date.now()}`,
      type: 'OpenAI',
      endpoint: 'http://127.0.0.1:9999/v1',
      encryptedCredential: { iv: 'iv', ciphertext: 'ciphertext', tag: 'tag' },
      isEnabled: true,
      scope: 'global',
    });
    await Model.create({
      providerId: provider._id,
      name: 'mock-model',
      scope: 'global',
      isEnabled: true,
      sortOrder: 0,
      pricing: {
        inputPerMillion: 100,
        cachedInputPerMillion: 0,
        outputPerMillion: 100,
        isBillable: true,
      },
    });

    vi.spyOn(modelSummaryClient, 'generateText').mockResolvedValue({
      content: '# 记忆\n- 偏好简洁中文',
      model: 'mock-model',
    });

    const { bot, session } = await runWithWorkspace(adminCtx, async () => {
      const b = await Bot.create({
        userId,
        tenantId,
        workspaceId: wsId,
        scope: 'WORKSPACE',
        slug: 'distill-bot',
        name: 'Distill Bot',
        runtimeMode: 'HOSTED',
        autoDistillMemory: true,
      });
      await workspaceBotMemoryService.ensureInitialMemory(b, { id: String(userId), name: 'Alice' });
      const s = await Session.create({
        userId,
        tenantId,
        workspaceId: wsId,
        runtimeKind: 'HOSTED_TOOL_LOOP',
        botId: b._id,
        status: 'idling',
      });
      await AcpMessage.create({
        sessionId: s._id,
        direction: 'input',
        type: 'text',
        content: '请用简洁中文回答',
      });
      return { bot: b, session: s };
    });

    await runWithWorkspace(adminCtx, async () => {
      const preview = await botDistillService.distill({
        userId: String(userId),
        sessionId: String(session._id),
        botId: String(bot._id),
        previewOnly: true,
      });
      expect(preview.previewOnly).toBe(true);
      expect(preview.applied).toBe(false);
      expect(preview.proposalId).toBeTruthy();
      expect(preview.diff).toContain('+ - 偏好简洁中文');

      const applied = await botDistillService.distill({
        userId: String(userId),
        sessionId: String(session._id),
        botId: String(bot._id),
        previewOnly: false,
        proposalId: preview.proposalId,
        summary: '提炼确认',
      });
      expect(applied.applied).toBe(true);

      const evts = await WorkspaceBotMemoryEvent.find({ botId: bot._id }).sort({ version: -1 }).lean();
      expect(evts[0].action).toBe('DISTILL');
      expect(evts[0].summary).toBe('提炼确认');

      await expect(
        botDistillService.distill({
          userId: String(userId),
          sessionId: String(session._id),
          botId: String(bot._id),
          previewOnly: false,
          proposalId: preview.proposalId,
        }),
      ).rejects.toThrow('distill proposal expired');
    });

    // autoDistill skipped for readOnly user
    vi.spyOn(authMiddleware, 'resolveWorkspaceContext').mockResolvedValueOnce(readOnlyCtx);
    const callCountBefore = vi.mocked(modelSummaryClient.generateText).mock.calls.length;
    const ran = await botDistillService.autoDistill({
      userId: String(userId),
      sessionId: String(session._id),
      botId: String(bot._id),
    });
    expect(ran).toBe(false);
    expect(vi.mocked(modelSummaryClient.generateText).mock.calls.length).toBe(callCountBefore);
  });

  it('passes through MODEL_* resolution errors without writing memory or events', async () => {
    const provider = await Provider.create({
      name: `distill-unpriced-${Date.now()}`,
      type: 'OpenAI',
      endpoint: 'http://127.0.0.1:9999/v1',
      encryptedCredential: { iv: 'iv', ciphertext: 'ciphertext', tag: 'tag' },
      isEnabled: true,
      scope: 'global',
    });
    const unpriced = await Model.create({
      providerId: provider._id,
      name: 'unpriced-model',
      scope: 'global',
      isEnabled: true,
      pricing: null,
    });
    const { bot, session } = await runWithWorkspace(adminCtx, async () => {
      const b = await Bot.create({
        userId,
        tenantId,
        workspaceId: wsId,
        scope: 'WORKSPACE',
        slug: 'distill-unpriced-bot',
        name: 'Unpriced Bot',
        runtimeMode: 'HOSTED',
        defaultModelId: unpriced._id,
      });
      await workspaceBotMemoryService.ensureInitialMemory(b, { id: String(userId), name: 'Alice' });
      const s = await Session.create({
        userId,
        tenantId,
        workspaceId: wsId,
        runtimeKind: 'HOSTED_TOOL_LOOP',
        botId: b._id,
        status: 'idling',
      });
      await AcpMessage.create({ sessionId: s._id, direction: 'input', type: 'text', content: 'hi' });
      return { bot: b, session: s };
    });

    const eventsBefore = await WorkspaceBotMemoryEvent.countDocuments({ botId: bot._id });
    await runWithWorkspace(adminCtx, async () => {
      await expect(
        botDistillService.distill({
          userId: String(userId),
          sessionId: String(session._id),
          botId: String(bot._id),
          previewOnly: true,
        }),
      ).rejects.toMatchObject({ message: 'MODEL_NOT_PRICED', extensions: { code: 'MODEL_NOT_PRICED' } });
    });
    expect(await WorkspaceBotMemoryEvent.countDocuments({ botId: bot._id })).toBe(eventsBefore);
  });
});
