import { describe, it, expect } from 'vitest';
import {
  HAS_MONGO,
  gql,
  gqlRaw,
  gqlError,
  createFrontUser,
  GET_BOTS,
  GET_BOT,
  GET_BOT_TOOL_GROUPS,
  CREATE_BOT,
  UPDATE_BOT,
  DELETE_BOT,
  OPEN_BOT_SESSION,
  GET_WORKSPACE_BOT_MEMORY,
  GET_WORKSPACE_BOT_MEMORY_EVENTS,
  UPDATE_WORKSPACE_BOT_MEMORY,
  REVERT_WORKSPACE_BOT_MEMORY,
  assertExactError,
  readIndexes,
  cleanupBotById,
} from './workspace-project-bot-support.js';

describe('workspace-project-bot API (API-BOT)', () => {
  it('API-BOT1: 工作区 Bot CRUD、默认工具组、校验与删除级联', async () => {
    const user = await createFrontUser();
    const slug = `ops-${Date.now().toString(36)}`;
    let botId = '';
    try {
      const created = await gql<{ createBot: Record<string, any> }>(
        CREATE_BOT,
        {
          input: {
            scope: 'WORKSPACE',
            slug,
            name: '运维助手',
          },
        },
        user.token,
      );
      botId = created.createBot.id;
      expect(created.createBot.runtimeMode).toBe('HOSTED');
      expect(created.createBot.enabledToolGroups).toContain('bot_memory');
      expect(created.createBot.enabledToolGroups).toHaveLength(8);

      const list = await gql<{ bots: Array<{ id: string }> }>(
        GET_BOTS,
        { scope: 'WORKSPACE' },
        user.token,
      );
      expect(list.bots.some((b) => b.id === botId)).toBe(true);

      const dup = await gqlRaw(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug, name: '重复' } },
        user.token,
      );
      assertExactError(dup.errors, 'Bot slug already exists');

      const badSlug = await gqlRaw(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: 'Bad_Slug', name: '非法' } },
        user.token,
      );
      assertExactError(badSlug.errors, 'invalid bot slug');

      const updated = await gql<{ updateBot: { name: string; slug: string } }>(
        UPDATE_BOT,
        { id: botId, input: { name: '新名称' } },
        user.token,
      );
      expect(updated.updateBot.name).toBe('新名称');
      expect(updated.updateBot.slug).toBe(slug);

      const deleted = await gql<{ deleteBot: boolean }>(DELETE_BOT, { id: botId }, user.token);
      expect(deleted.deleteBot).toBe(true);
      botId = '';
    } finally {
      if (botId) await cleanupBotById(botId);
    }
  });

  it('API-BOT5: 跨租户隔离、不可见不泄露与未认证拒绝', async () => {
    const userA = await createFrontUser();
    const userB = await createFrontUser();
    const slug = `iso-${Date.now().toString(36)}`;
    let botId = '';
    try {
      const created = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug, name: '隔离测试' } },
        userA.token,
      );
      botId = created.createBot.id;

      const bRead = await gql<{ bot: unknown }>(GET_BOT, { id: botId }, userB.token);
      expect(bRead.bot).toBeNull();

      const bOpen = await gqlRaw(OPEN_BOT_SESSION, { botId }, userB.token);
      assertExactError(bOpen.errors, 'Bot not found');

      const unauth = await gqlRaw(GET_BOTS, {});
      assertExactError(unauth.errors, 'Not authenticated');
    } finally {
      if (botId) await cleanupBotById(botId);
    }
  });

  it('API-BOT6/7: 工作区 Bot 记忆初始 v1、CAS 冲突、回滚新版本与分页', async () => {
    const user = await createFrontUser();
    const slug = `mem-${Date.now().toString(36)}`;
    let botId = '';
    try {
      const created = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug, name: '记忆测试' } },
        user.token,
      );
      botId = created.createBot.id;

      const mem1 = await gql<{ workspaceBotMemory: { version: number; contentMarkdown: string } }>(
        GET_WORKSPACE_BOT_MEMORY,
        { botId },
        user.token,
      );
      expect(mem1.workspaceBotMemory.version).toBe(1);
      expect(mem1.workspaceBotMemory.contentMarkdown).toBe('');

      const mem2 = await gql<{ updateWorkspaceBotMemory: { version: number } }>(
        UPDATE_WORKSPACE_BOT_MEMORY,
        { botId, contentMarkdown: 'v2-content', summary: '手工编辑', expectedVersion: 1 },
        user.token,
      );
      expect(mem2.updateWorkspaceBotMemory.version).toBe(2);

      const conflict = await gqlError(
        UPDATE_WORKSPACE_BOT_MEMORY,
        { botId, contentMarkdown: 'stale', expectedVersion: 1 },
        user.token,
      );
      expect(conflict).toBe('MEMORY_VERSION_CONFLICT');

      const mem3 = await gql<{ revertWorkspaceBotMemory: { version: number; contentMarkdown: string } }>(
        REVERT_WORKSPACE_BOT_MEMORY,
        { botId, targetVersion: 1 },
        user.token,
      );
      expect(mem3.revertWorkspaceBotMemory.version).toBe(3);
      expect(mem3.revertWorkspaceBotMemory.contentMarkdown).toBe('');

      const events = await gql<{ workspaceBotMemoryEvents: Array<{ version: number; action: string }> }>(
        GET_WORKSPACE_BOT_MEMORY_EVENTS,
        { botId, limit: 10 },
        user.token,
      );
      expect(events.workspaceBotMemoryEvents.map((e) => [e.version, e.action])).toEqual([
        [3, 'REVERT'],
        [2, 'UPDATE'],
        [1, 'CREATE'],
      ]);
    } finally {
      if (botId) await cleanupBotById(botId);
    }
  });

  it('API-BOT11: 托管会话无控制器打开与复用', async () => {
    const user = await createFrontUser();
    const slug = `host-${Date.now().toString(36)}`;
    let botId = '';
    try {
      const created = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug, name: '托管 Bot' } },
        user.token,
      );
      botId = created.createBot.id;

      const open1 = await gql<{ openBotSession: { reused: boolean; session: Record<string, any> } }>(
        OPEN_BOT_SESSION,
        { botId, forceNew: false },
        user.token,
      );
      expect(open1.openBotSession.reused).toBe(false);
      expect(open1.openBotSession.session.runtimeKind).toBe('HOSTED_TOOL_LOOP');
      expect(open1.openBotSession.session.botId).toBe(botId);
      expect(open1.openBotSession.session.controllerId).toBeNull();
      expect(open1.openBotSession.session.acpServerType).toBeNull();

      const open2 = await gql<{ openBotSession: { reused: boolean; session: { id: string } } }>(
        OPEN_BOT_SESSION,
        { botId, forceNew: false },
        user.token,
      );
      expect(open2.openBotSession.reused).toBe(true);
      expect(open2.openBotSession.session.id).toBe(open1.openBotSession.session.id);

      const open3 = await gql<{ openBotSession: { reused: boolean; session: { id: string } } }>(
        OPEN_BOT_SESSION,
        { botId, forceNew: true },
        user.token,
      );
      expect(open3.openBotSession.reused).toBe(false);
      expect(open3.openBotSession.session.id).not.toBe(open1.openBotSession.session.id);
    } finally {
      if (botId) await cleanupBotById(botId);
    }
  });

  it.skipIf(!HAS_MONGO)('API-BOT22: 迁移 052 索引与 botToolGroups 元数据 (需 MONGODB_URI)', async () => {
    const user = await createFrontUser();
    const groups = await gql<{ botToolGroups: Array<{ key: string; defaultEnabled: boolean; reserved: boolean }> }>(
      GET_BOT_TOOL_GROUPS,
      {},
      user.token,
    );
    expect(groups.botToolGroups.filter((g) => g.defaultEnabled)).toHaveLength(7);
    expect(groups.botToolGroups.some((g) => g.key === 'bot_memory')).toBe(true);
    expect(groups.botToolGroups.find((g) => g.key === 'browser')?.reserved).toBe(true);

    const botIdxs = await readIndexes('bots');
    expect(botIdxs.some((i) => i.name === 'uniq_bot_workspace_slug' && i.unique)).toBe(true);
    expect(botIdxs.some((i) => i.key?.tenantId === 1)).toBe(true);

    const memIdxs = await readIndexes('workspacebotmemories');
    expect(memIdxs.some((i) => i.name === 'uniq_workspace_bot_memory_bot' && i.unique)).toBe(true);

    const evtIdxs = await readIndexes('workspacebotmemoryevents');
    expect(evtIdxs.some((i) => i.name === 'uniq_workspace_bot_memory_event_version' && i.unique)).toBe(true);

    const sessIdxs = await readIndexes('sessions');
    expect(sessIdxs.some((i) => i.name === 'session_bot_status')).toBe(true);
    expect(sessIdxs.some((i) => i.name === 'session_user_workspace_bot_created')).toBe(true);
  });
});
