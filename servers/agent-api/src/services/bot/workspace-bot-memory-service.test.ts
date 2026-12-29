import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Bot } from '../../models/bot.js';
import { WorkspaceBotMemory } from '../../models/workspace-bot-memory.js';
import { WorkspaceBotMemoryEvent } from '../../models/workspace-bot-memory-event.js';
import { workspaceBotMemoryService } from './workspace-bot-memory-service.js';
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
  await mongoose.connect(server.getUri('agent-api-workspace-bot-memory-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  const cols = await mongoose.connection.db!.collections();
  await Promise.all(cols.map((c) => c.deleteMany({})));
});

async function seedBot(scope: 'WORKSPACE' | 'PROJECT' = 'WORKSPACE') {
  return Bot.create({
    userId,
    tenantId,
    workspaceId: wsId,
    scope,
    slug: `bot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: 'Test Bot',
    runtimeMode: scope === 'PROJECT' ? 'CONTROLLER' : 'HOSTED',
  });
}

describe('WorkspaceBotMemoryService', () => {
  it('initializes v1 empty memory + CREATE event, updates with CAS, reverts as new version, paginates', async () => {
    await runWithWorkspace(adminCtx, async () => {
      const bot = await seedBot('WORKSPACE');
      const init = await workspaceBotMemoryService.ensureInitialMemory(bot, { id: String(userId), name: 'Alice' });
      expect(init.version).toBe(1);
      expect(init.contentMarkdown).toBe('');

      const v2 = await workspaceBotMemoryService.update({
        botId: String(bot._id),
        contentMarkdown: 'v2-content',
        summary: 'init',
        expectedVersion: 1,
        actor: { id: String(userId), name: 'Alice' },
      });
      expect(v2.version).toBe(2);

      await expect(
        workspaceBotMemoryService.update({
          botId: String(bot._id),
          contentMarkdown: 'stale',
          expectedVersion: 1,
          actor: { id: String(userId), name: 'Alice' },
        }),
      ).rejects.toThrow('MEMORY_VERSION_CONFLICT');

      const v3 = await workspaceBotMemoryService.append({
        botId: String(bot._id),
        addition: 'appended-line',
        actor: { id: String(userId), name: 'Alice' },
      });
      expect(v3.version).toBe(3);
      expect(v3.contentMarkdown).toContain('v2-content');
      expect(v3.contentMarkdown).toContain('appended-line');

      const v4 = await workspaceBotMemoryService.revert({
        botId: String(bot._id),
        targetVersion: 2,
        actor: { id: String(userId), name: 'Alice' },
      });
      expect(v4.version).toBe(4);
      expect(v4.contentMarkdown).toBe('v2-content');

      const page1 = await workspaceBotMemoryService.getEvents(String(bot._id), 2);
      expect(page1.map((e) => [e.version, e.action])).toEqual([
        [4, 'REVERT'],
        [3, 'APPEND'],
      ]);

      const page2 = await workspaceBotMemoryService.getEvents(String(bot._id), 2, page1[1].id);
      expect(page2.map((e) => [e.version, e.action])).toEqual([
        [2, 'UPDATE'],
        [1, 'CREATE'],
      ]);

      await expect(
        workspaceBotMemoryService.revert({
          botId: String(bot._id),
          targetVersion: 99,
          actor: { id: String(userId), name: 'Alice' },
        }),
      ).rejects.toThrow('memory version not found');
    });
  });

  it('rolls back business row when event append fails', async () => {
    await runWithWorkspace(adminCtx, async () => {
      const bot = await seedBot('WORKSPACE');
      await workspaceBotMemoryService.ensureInitialMemory(bot, { id: String(userId), name: 'Alice' });
      await workspaceBotMemoryService.update({
        botId: String(bot._id),
        contentMarkdown: 'original',
        expectedVersion: 1,
        actor: { id: String(userId), name: 'Alice' },
      });

      vi.spyOn(WorkspaceBotMemoryEvent, 'create').mockRejectedValueOnce(new Error('disk full'));

      await expect(
        workspaceBotMemoryService.update({
          botId: String(bot._id),
          contentMarkdown: 'should-rollback',
          expectedVersion: 2,
          actor: { id: String(userId), name: 'Alice' },
        }),
      ).rejects.toThrow('disk full');

      const doc = await WorkspaceBotMemory.findOne({ botId: bot._id }).lean();
      expect(doc?.version).toBe(2);
      expect(doc?.contentMarkdown).toBe('original');
    });
  });

  it('enforces read-only workspace, size limit, and project bot rejection', async () => {
    const projectBot = await runWithWorkspace(adminCtx, () => seedBot('PROJECT'));
    await runWithWorkspace(adminCtx, async () => {
      await expect(workspaceBotMemoryService.getMemory(String(projectBot._id))).rejects.toThrow(
        'workspace bot memory not supported for project bot',
      );
    });

    const wsBot = await runWithWorkspace(adminCtx, async () => {
      const b = await seedBot('WORKSPACE');
      await workspaceBotMemoryService.ensureInitialMemory(b, { id: String(userId), name: 'Alice' });
      return b;
    });

    await runWithWorkspace(adminCtx, async () => {
      await expect(
        workspaceBotMemoryService.update({
          botId: String(wsBot._id),
          contentMarkdown: 'x'.repeat(200_001),
          actor: { id: String(userId), name: 'Alice' },
        }),
      ).rejects.toThrow('memory content too large');
    });

    await runWithWorkspace(readOnlyCtx, async () => {
      await expect(
        workspaceBotMemoryService.update({
          botId: String(wsBot._id),
          contentMarkdown: 'blocked',
          actor: { id: String(userId), name: 'Dev' },
        }),
      ).rejects.toThrow('global workspace is read-only');
    });

    await expect(workspaceBotMemoryService.getMemory(String(wsBot._id))).rejects.toThrow(
      'workspace not found',
    );
    await expect(workspaceBotMemoryService.getEvents(String(wsBot._id))).rejects.toThrow(
      'workspace not found',
    );
  });
});
