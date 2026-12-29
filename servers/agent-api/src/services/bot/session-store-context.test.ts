import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Bot } from '../../models/bot.js';
import { Session } from '../../models/session.js';
import { WorkspaceBotMemory } from '../../models/workspace-bot-memory.js';
import { workspaceService } from '../workspace-service.js';
import { runWithWorkspace, getWorkspaceContext, type WorkspaceContext } from '../workspace-context.js';
import { runWithSessionStoreContext } from './session-store-context.js';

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
  ...adminCtx,
  type: 'global',
  role: 'developer',
  readOnly: true,
  globalWorkspaceId: String(wsId),
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-session-store-context-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  const cols = await mongoose.connection.db!.collections();
  await Promise.all(cols.map((c) => c.deleteMany({})));
  vi.spyOn(workspaceService, 'systemWorkspaceContext').mockResolvedValue(adminCtx);
});

describe('runWithSessionStoreContext（真实 Mongoose + ALS）', () => {
  it('全局只读上下文下：普通 Session/Bot/记忆写被拒；SessionStoreContext 的惰性 Query 可写', async () => {
    const { bot, session, memory } = await runWithWorkspace(adminCtx, async () => {
      const b = await Bot.create({
        userId,
        tenantId,
        workspaceId: wsId,
        scope: 'WORKSPACE',
        slug: 'store-ctx-bot',
        name: 'Store Ctx Bot',
        runtimeMode: 'HOSTED',
      });
      const s = await Session.create({
        userId,
        tenantId,
        workspaceId: wsId,
        runtimeKind: 'HOSTED_TOOL_LOOP',
        botId: b._id,
        status: 'idling',
      });
      const m = await WorkspaceBotMemory.create({
        userId,
        tenantId,
        workspaceId: wsId,
        botId: b._id,
        contentMarkdown: 'v1',
        version: 1,
      });
      return { bot: b, session: s, memory: m };
    });

    await runWithWorkspace(readOnlyCtx, async () => {
      // 请求级只读上下文确实生效
      expect(getWorkspaceContext()?.readOnly).toBe(true);
      await expect(
        Session.updateOne({ _id: session._id }, { $set: { title: 'blocked' } }),
      ).rejects.toThrow('global workspace is read-only');
      await expect(
        Bot.updateOne({ _id: bot._id }, { $set: { name: 'blocked' } }),
      ).rejects.toThrow('global workspace is read-only');
      await expect(
        WorkspaceBotMemory.updateOne({ _id: memory._id }, { $set: { contentMarkdown: 'blocked' } }),
      ).rejects.toThrow('global workspace is read-only');

      // HostedRunner CAS：回调返回惰性 Query（不包 async），helper 仍须在 StoreContext 内 await 执行
      const cas = await runWithSessionStoreContext(String(wsId), () =>
        Session.findOneAndUpdate(
          { _id: session._id, runtimeKind: 'HOSTED_TOOL_LOOP', status: 'idling' },
          { $set: { status: 'running' } },
          { returnDocument: 'after', lean: true },
        ),
      );
      expect(cas?.status).toBe('running');

      // addMessage 标题 / archive / close 的 Query 形态（异步与惰性返回）均在 StoreContext 内执行
      await runWithSessionStoreContext(String(wsId), async () => {
        await Session.findByIdAndUpdate(session._id, { title: '会话标题' });
      });
      await runWithSessionStoreContext(String(wsId), async () => {
        await Session.updateOne({ _id: session._id }, { $set: { archivedAt: new Date() } });
      });
      const closed = await runWithSessionStoreContext(String(wsId), () =>
        Session.findOneAndUpdate(
          { _id: session._id },
          { $set: { status: 'ended' } },
          { returnDocument: 'after', lean: true },
        ),
      );
      expect(closed?.status).toBe('ended');
    });

    const final = await runWithWorkspace(adminCtx, () =>
      Session.findById(session._id).select('title archivedAt status').lean(),
    );
    expect(final?.title).toBe('会话标题');
    expect(final?.archivedAt).toBeInstanceOf(Date);
    expect(final?.status).toBe('ended');
    const botAfter = await runWithWorkspace(adminCtx, () =>
      Bot.findById(bot._id).select('name').lean(),
    );
    expect(botAfter?.name).toBe('Store Ctx Bot');
    const memoryAfter = await runWithWorkspace(adminCtx, () =>
      WorkspaceBotMemory.findById(memory._id).select('contentMarkdown').lean(),
    );
    expect(memoryAfter?.contentMarkdown).toBe('v1');
  });
});
