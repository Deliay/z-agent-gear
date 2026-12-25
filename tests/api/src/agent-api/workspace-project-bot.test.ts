import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  HAS_MONGO,
  LOCAL_MODEL_BASE,
  gql,
  gqlRaw,
  gqlError,
  getDb,
  oid,
  waitFor,
  createFrontUser,
  createTeamWorkspaceFixture,
  addTeamMember,
  createWorkspace,
  createFakeBotController,
  startBotModelMock,
  type BotModelMock,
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
  GET_PROJECT_BOT_MEMORY,
  UPDATE_PROJECT_BOT_MEMORY,
  DISTILL_BOT_MEMORY,
  SEND_SESSION_MESSAGE,
  CANCEL_GENERATION,
  GET_SESSION,
  GET_SESSIONS,
  GET_SESSION_MESSAGES,
  CLOSE_SESSION,
  ARCHIVE_SESSION,
  UPDATE_SESSION_TITLE,
  FORK_SESSION,
  ENQUEUE_SESSION_PROMPT,
  STEER_SESSION,
  REPO_KNOWLEDGE_BASES,
  REPO_KB_CHILDREN,
  REPO_KB_DOCUMENT,
  assertExactError,
  readIndexes,
  cleanupBotById,
  sha256Hex,
  createBotMockModelProvider,
} from './workspace-project-bot-support.js';

let modelMock: BotModelMock | null = null;

beforeAll(async () => {
  if (LOCAL_MODEL_BASE) {
    modelMock = await startBotModelMock();
  }
});

afterAll(async () => {
  if (modelMock) {
    await modelMock.close();
  }
});

describe('workspace-project-bot API (API-BOT1~22)', () => {
  it('API-BOT1: 工作区 Bot CRUD、默认工具组、校验与删除级联', async () => {
    const user = await createFrontUser();
    const slug = `ops-${Date.now().toString(36)}`;
    let botId = '';
    try {
      const created = await gql<{ createBot: Record<string, any> }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug, name: '运维助手' } },
        user.token,
      );
      botId = created.createBot.id;
      expect(created.createBot.runtimeMode).toBe('HOSTED');
      expect(created.createBot.enabledToolGroups).toContain('bot_memory');
      expect(created.createBot.enabledToolGroups).toHaveLength(8);

      const list = await gql<{ bots: Array<{ id: string }> }>(GET_BOTS, { scope: 'WORKSPACE' }, user.token);
      expect(list.bots.some((b) => b.id === botId)).toBe(true);

      const dup = await gqlRaw(CREATE_BOT, { input: { scope: 'WORKSPACE', slug, name: '重复' } }, user.token);
      assertExactError(dup.errors, 'Bot slug already exists');

      const badSlug = await gqlRaw(CREATE_BOT, { input: { scope: 'WORKSPACE', slug: 'Bad_Slug', name: '非法' } }, user.token);
      assertExactError(badSlug.errors, 'invalid bot slug');

      const badGroup = await gqlRaw(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: `${slug}-g`, name: '组错', enabledToolGroups: ['nope'] } },
        user.token,
      );
      assertExactError(badGroup.errors, 'invalid tool group: nope');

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

  it('API-BOT2: 项目 Bot 创建强确认、在线前置、仓库文件写入与缓存投影', async () => {
    const user = await createFrontUser();
    const fake = await createFakeBotController(user.token, `bot2-${Date.now()}`);
    let botId = '';
    try {
      const wdId = await createWorkspace(user.token, fake.base.controllerId, { path: `/tmp/bot2-${Date.now()}` });
      const slug = `proj-${Date.now().toString(36)}`;

      const noAck = await gqlRaw(
        CREATE_BOT,
        { input: { scope: 'PROJECT', slug, name: '项目助手', controllerId: fake.base.controllerId, workingDirectoryId: wdId } },
        user.token,
      );
      assertExactError(noAck.errors, 'REPO_WRITE_CONFIRMATION_REQUIRED');

      const badMemGroup = await gqlRaw(
        CREATE_BOT,
        {
          input: {
            scope: 'PROJECT',
            slug,
            name: '项目助手',
            controllerId: fake.base.controllerId,
            workingDirectoryId: wdId,
            enabledToolGroups: ['bot_memory'],
            repoWriteAcknowledged: true,
          },
        },
        user.token,
      );
      assertExactError(badMemGroup.errors, 'invalid tool group: bot_memory');

      fake.flags.failWriteError = 'permission denied';
      const writeFail = await gqlRaw(
        CREATE_BOT,
        {
          input: {
            scope: 'PROJECT',
            slug,
            name: '项目助手',
            controllerId: fake.base.controllerId,
            workingDirectoryId: wdId,
            soulMarkdown: '# 角色',
            repoWriteAcknowledged: true,
          },
        },
        user.token,
      );
      assertExactError(writeFail.errors, 'permission denied');
      fake.flags.failWriteError = null;

      const created = await gql<{ createBot: Record<string, any> }>(
        CREATE_BOT,
        {
          input: {
            scope: 'PROJECT',
            slug,
            name: '项目助手',
            controllerId: fake.base.controllerId,
            workingDirectoryId: wdId,
            soulMarkdown: '# 角色',
            repoWriteAcknowledged: true,
          },
        },
        user.token,
      );
      botId = created.createBot.id;
      expect(created.createBot.runtimeMode).toBe('CONTROLLER');
      expect(created.createBot.controllerOnline).toBe(true);
      expect(fake.files.get(`.zag/bots/${slug}/SOUL.md`)).toBe('# 角色');
      expect(fake.files.get(`.zag/bots/${slug}/MEMORY.md`)).toBe('');
    } finally {
      if (botId) await cleanupBotById(botId);
      fake.disconnect();
    }
  });

  it('API-BOT3: 运行方式与工具组绑定校验、CONTROLLER->HOSTED 自动清绑定', async () => {
    const user = await createFrontUser();
    const fake = await createFakeBotController(user.token, `bot3-${Date.now()}`);
    let botId = '';
    try {
      const wdId = await createWorkspace(user.token, fake.base.controllerId, { path: `/tmp/bot3-${Date.now()}` });
      const slug = `mode-${Date.now().toString(36)}`;

      const hostedWithCtrl = await gqlRaw(
        CREATE_BOT,
        {
          input: {
            scope: 'WORKSPACE',
            slug,
            name: '冲突',
            runtimeMode: 'HOSTED',
            controllerId: fake.base.controllerId,
            workingDirectoryId: wdId,
          },
        },
        user.token,
      );
      assertExactError(hostedWithCtrl.errors, 'workspace bot hosted runtime must not bind controller');

      const minimal = await gql<{ createBot: Record<string, any> }>(
        CREATE_BOT,
        {
          input: {
            scope: 'WORKSPACE',
            slug,
            name: '控制器工作区 Bot',
            runtimeMode: 'CONTROLLER',
            controllerId: fake.base.controllerId,
            workingDirectoryId: wdId,
            enabledToolGroups: ['valut'],
          },
        },
        user.token,
      );
      botId = minimal.createBot.id;
      expect(minimal.createBot.enabledToolGroups).toEqual(['valut']);

      const switched = await gql<{ updateBot: Record<string, any> }>(
        UPDATE_BOT,
        { id: botId, input: { runtimeMode: 'HOSTED' } },
        user.token,
      );
      expect(switched.updateBot.runtimeMode).toBe('HOSTED');
      expect(switched.updateBot.controllerId).toBeNull();
      expect(switched.updateBot.workingDirectoryId).toBeNull();
      expect(switched.updateBot.enabledToolGroups).toContain('bot_memory');
    } finally {
      if (botId) await cleanupBotById(botId);
      fake.disconnect();
    }
  });

  it('API-BOT4: 全局工作区 developer 只读边界', async () => {
    const admin = await createFrontUser();
    const dev = await createFrontUser();
    const fixture = await createTeamWorkspaceFixture(admin.token, `bot4-${Date.now()}`);
    await addTeamMember(fixture.tenantId, dev.username, 'developer');
    const globalHdr = { 'x-workspace-id': fixture.globalWorkspaceId };
    let botId = '';
    try {
      const created = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: `ro-${Date.now().toString(36)}`, name: '只读测试' } },
        admin.token,
        globalHdr,
      );
      botId = created.createBot.id;

      const list = await gql<{ bots: Array<{ id: string }> }>(GET_BOTS, {}, dev.token, globalHdr);
      expect(list.bots.some((b) => b.id === botId)).toBe(true);

      const denyCreate = await gqlRaw(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: `dev-${Date.now().toString(36)}`, name: '越权' } },
        dev.token,
        globalHdr,
      );
      assertExactError(denyCreate.errors, 'global workspace is read-only');

      const denyMem = await gqlRaw(
        UPDATE_WORKSPACE_BOT_MEMORY,
        { botId, contentMarkdown: 'bad', expectedVersion: 1 },
        dev.token,
        globalHdr,
      );
      assertExactError(denyMem.errors, 'global workspace is read-only');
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
      expect(conflict.message).toBe('MEMORY_VERSION_CONFLICT');

      const mem3 = await gql<{ revertWorkspaceBotMemory: { version: number; contentMarkdown: string } }>(
        REVERT_WORKSPACE_BOT_MEMORY,
        { botId, targetVersion: 1 },
        user.token,
      );
      expect(mem3.revertWorkspaceBotMemory.version).toBe(3);
      expect(mem3.revertWorkspaceBotMemory.contentMarkdown).toBe('');

      const tooLarge = await gqlError(
        UPDATE_WORKSPACE_BOT_MEMORY,
        { botId, contentMarkdown: 'x'.repeat(200_001), expectedVersion: 3 },
        user.token,
      );
      expect(tooLarge.message).toBe('memory content too large');

      const wrongScope = await gqlError(GET_PROJECT_BOT_MEMORY, { botId }, user.token);
      expect(wrongScope.message).toBe('project bot memory not supported for workspace bot');

      const events = await gql<{ workspaceBotMemoryEvents: Array<{ id: string; version: number; action: string }> }>(
        GET_WORKSPACE_BOT_MEMORY_EVENTS,
        { botId, limit: 10 },
        user.token,
      );
      expect(events.workspaceBotMemoryEvents.map((e) => [e.version, e.action])).toEqual([
        [3, 'REVERT'],
        [2, 'UPDATE'],
        [1, 'CREATE'],
      ]);

      const page1 = await gql<{ workspaceBotMemoryEvents: Array<{ id: string; version: number }> }>(
        GET_WORKSPACE_BOT_MEMORY_EVENTS,
        { botId, limit: 2 },
        user.token,
      );
      expect(page1.workspaceBotMemoryEvents.map((e) => e.version)).toEqual([3, 2]);
      const page2 = await gql<{ workspaceBotMemoryEvents: Array<{ version: number }> }>(
        GET_WORKSPACE_BOT_MEMORY_EVENTS,
        { botId, limit: 2, before: page1.workspaceBotMemoryEvents[1].id },
        user.token,
      );
      expect(page2.workspaceBotMemoryEvents.map((e) => e.version)).toEqual([1]);
    } finally {
      if (botId) await cleanupBotById(botId);
    }
  });

  it.skipIf(!LOCAL_MODEL_BASE)('API-BOT8/9/10: 提炼预览与应用、自动沉淀与记忆工具 (需 CLOUD_HOST_MODEL_BASE_URL)', async () => {
    const user = await createFrontUser();
    await createBotMockModelProvider(user.token);
    const slug = `distill-${Date.now().toString(36)}`;
    let botId = '';
    let toolBotId = '';
    try {
      modelMock?.reset();
      modelMock?.setReply('沉淀后的长期记忆');
      const created = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug, name: '提炼测试', autoDistillMemory: false } },
        user.token,
      );
      botId = created.createBot.id;

      const opened = await gql<{ openBotSession: { session: { id: string } } }>(OPEN_BOT_SESSION, { botId }, user.token);
      const sessionId = opened.openBotSession.session.id;

      await gql(SEND_SESSION_MESSAGE, { sessionId, content: '记住我们统一使用 pnpm' }, user.token);
      await waitFor(
        async () => {
          const s = await gql<{ session: { status: string } }>(GET_SESSION, { id: sessionId }, user.token);
          return s.session.status === 'idling';
        },
        25_000,
        'hosted turn idling',
      );

      const preview = await gql<{ distillBotMemory: Record<string, any> }>(
        DISTILL_BOT_MEMORY,
        { sessionId, botId, previewOnly: true },
        user.token,
      );
      expect(preview.distillBotMemory.previewOnly).toBe(true);
      expect(preview.distillBotMemory.applied).toBe(false);
      expect(preview.distillBotMemory.target).toBe('WORKSPACE');
      expect(preview.distillBotMemory.baseVersion).toBe(1);
      expect(preview.distillBotMemory.diff).toBeTruthy();
      expect(preview.distillBotMemory.proposalId).toBeTruthy();

      const applied = await gql<{ distillBotMemory: Record<string, any> }>(
        DISTILL_BOT_MEMORY,
        { sessionId, botId, previewOnly: false, proposalId: preview.distillBotMemory.proposalId, summary: '提炼经验' },
        user.token,
      );
      expect(applied.distillBotMemory.applied).toBe(true);

      const afterApply = await gql<{ workspaceBotMemoryEvents: Array<Record<string, any>> }>(
        GET_WORKSPACE_BOT_MEMORY_EVENTS,
        { botId, limit: 5 },
        user.token,
      );
      const distillEvent = afterApply.workspaceBotMemoryEvents.find((e) => e.action === 'DISTILL');
      expect(distillEvent).toMatchObject({ sourceSessionId: sessionId, summary: '提炼经验' });

      const replay = await gqlError(
        DISTILL_BOT_MEMORY,
        { sessionId, botId, previewOnly: false, proposalId: preview.distillBotMemory.proposalId },
        user.token,
      );
      expect(replay.message).toBe('distill proposal expired');

      // API-BOT9 自动沉淀：actorName='系统自动提炼'、sourceSessionId=来源会话
      await gql(
        UPDATE_BOT,
        { id: botId, input: { autoDistillMemory: true } },
        user.token,
      );
      await gql(SEND_SESSION_MESSAGE, { sessionId, content: '以后都用 pnpm' }, user.token);
      await waitFor(
        async () => {
          const evts = await gql<{ workspaceBotMemoryEvents: Array<Record<string, any>> }>(
            GET_WORKSPACE_BOT_MEMORY_EVENTS,
            { botId, limit: 5 },
            user.token,
          );
          return evts.workspaceBotMemoryEvents.find(
            (e) => e.actorName === '系统自动提炼' && e.action === 'DISTILL',
          );
        },
        30_000,
        'auto distill event',
      );

      // API-BOT10 记忆工具与工具组收敛：显式 ['valut'] 仍自动并入 bot_memory，不暴露其它默认组
      modelMock?.reset();
      modelMock?.setMode('scripted');
      modelMock?.setToolScript([
        { name: 'bot_memory_append', args: { content: '偏好：统一使用 pnpm', summary: '工具追加' } },
      ]);
      const toolBot = await gql<{ createBot: { id: string; enabledToolGroups: string[] } }>(
        CREATE_BOT,
        {
          input: {
            scope: 'WORKSPACE',
            slug: `tool-${Date.now().toString(36)}`,
            name: '工具测试',
            enabledToolGroups: ['valut'],
          },
        },
        user.token,
      );
      toolBotId = toolBot.createBot.id;
      expect(toolBot.createBot.enabledToolGroups).toContain('bot_memory');
      const toolOpened = await gql<{ openBotSession: { session: { id: string } } }>(
        OPEN_BOT_SESSION,
        { botId: toolBotId },
        user.token,
      );
      const toolSessionId = toolOpened.openBotSession.session.id;
      await gql(SEND_SESSION_MESSAGE, { sessionId: toolSessionId, content: '记住偏好' }, user.token);
      await waitFor(
        async () => {
          const mem = await gql<{ workspaceBotMemory: { version: number } }>(
            GET_WORKSPACE_BOT_MEMORY,
            { botId: toolBotId },
            user.token,
          );
          return mem.workspaceBotMemory.version >= 2;
        },
        25_000,
        'bot memory tool append',
      );
      const toolNames = ((modelMock?.requests[0]?.tools as Array<{ function?: { name?: string } }>) ?? [])
        .map((t) => t.function?.name)
        .filter(Boolean);
      expect(toolNames).toContain('bot_memory_read');
      expect(toolNames).toContain('bot_memory_append');
      expect(toolNames).not.toContain('list_workspaces');
      expect(toolNames).not.toContain('knowledge_base_list');
    } finally {
      if (botId) await cleanupBotById(botId);
      if (toolBotId) await cleanupBotById(toolBotId);
    }
  });

  it('API-BOT11/16: 托管会话打开、复用、个人归属隔离与操作边界', async () => {
    const admin = await createFrontUser();
    const member = await createFrontUser();
    const fixture = await createTeamWorkspaceFixture(admin.token, `bot11-${Date.now()}`);
    await addTeamMember(fixture.tenantId, member.username, 'admin');
    const hdr = { 'x-workspace-id': fixture.workspaceId };
    let botId = '';
    try {
      const created = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: `host-${Date.now().toString(36)}`, name: '托管 Bot' } },
        admin.token,
        hdr,
      );
      botId = created.createBot.id;

      const open1 = await gql<{ openBotSession: { reused: boolean; session: Record<string, any> } }>(
        OPEN_BOT_SESSION,
        { botId, forceNew: false },
        admin.token,
        hdr,
      );
      const s1 = open1.openBotSession.session.id;
      expect(open1.openBotSession.reused).toBe(false);
      expect(open1.openBotSession.session.runtimeKind).toBe('HOSTED_TOOL_LOOP');
      expect(open1.openBotSession.session.controllerId).toBeNull();

      const open2 = await gql<{ openBotSession: { reused: boolean; session: { id: string } } }>(
        OPEN_BOT_SESSION,
        { botId, forceNew: false },
        admin.token,
        hdr,
      );
      expect(open2.openBotSession.reused).toBe(true);
      expect(open2.openBotSession.session.id).toBe(s1);

      // 同工作区成员 B 隔离
      const bOpen = await gql<{ openBotSession: { reused: boolean; session: { id: string } } }>(
        OPEN_BOT_SESSION,
        { botId, forceNew: false },
        member.token,
        hdr,
      );
      expect(bOpen.openBotSession.reused).toBe(false);
      expect(bOpen.openBotSession.session.id).not.toBe(s1);

      const bReadA = await gql<{ session: unknown }>(GET_SESSION, { id: s1 }, member.token, hdr);
      expect(bReadA.session).toBeNull();

      const bMessagesA = await gqlError(GET_SESSION_MESSAGES, { sessionId: s1 }, member.token, hdr);
      expect(bMessagesA.message).toBe('Session not found');

      const bList = await gql<{ sessions: Array<{ id: string }> }>(GET_SESSIONS, {}, member.token, hdr);
      expect(bList.sessions.some((s) => s.id === s1)).toBe(false);

      const forced = await gql<{ openBotSession: { reused: boolean; session: { id: string } } }>(
        OPEN_BOT_SESSION,
        { botId, forceNew: true },
        admin.token,
        hdr,
      );
      expect(forced.openBotSession.reused).toBe(false);
      expect(forced.openBotSession.session.id).not.toBe(s1);

      const forkErr = await gqlRaw(FORK_SESSION, { sessionId: s1 }, admin.token, hdr);
      expect(forkErr.errors?.length).toBeGreaterThan(0);

      await gql(UPDATE_SESSION_TITLE, { id: s1, title: '新标题' }, admin.token, hdr);
      await gql(ARCHIVE_SESSION, { id: s1, archived: true }, admin.token, hdr);
      await gql(CLOSE_SESSION, { id: s1 }, admin.token, hdr);
    } finally {
      if (botId) await cleanupBotById(botId);
    }
  });

  it.skipIf(!LOCAL_MODEL_BASE)('API-BOT12/13/14/15: 托管流式回复、16步上限、错误、取消与队列 (需 CLOUD_HOST_MODEL_BASE_URL)', async () => {
    const user = await createFrontUser();
    await createBotMockModelProvider(user.token);
    let botId = '';
    const waitIdle = (sessionId: string, label: string) =>
      waitFor(
        async () => {
          const s = await gql<{ session: { status: string } }>(GET_SESSION, { id: sessionId }, user.token);
          return s.session.status === 'idling';
        },
        25_000,
        label,
      );
    try {
      modelMock?.reset();
      const created = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: `loop-${Date.now().toString(36)}`, name: '循环测试' } },
        user.token,
      );
      botId = created.createBot.id;
      const open = await gql<{ openBotSession: { session: { id: string } } }>(OPEN_BOT_SESSION, { botId }, user.token);
      const sessionId = open.openBotSession.session.id;

      modelMock?.setMode('text');
      modelMock?.setReply('hello hosted');
      await gql(SEND_SESSION_MESSAGE, { sessionId, content: 'hi' }, user.token);
      await waitFor(
        async () => {
          const msgs = await gql<{ sessionMessages: Array<{ type: string; content: unknown }> }>(
            GET_SESSION_MESSAGES,
            { sessionId },
            user.token,
          );
          return msgs.sessionMessages.some((m) => JSON.stringify(m.content).includes('hello hosted'));
        },
        25_000,
        'hosted text reply',
      );
      await waitIdle(sessionId, 'hosted text idling');

      modelMock?.setMode('alwaysToolCall');
      await gql(SEND_SESSION_MESSAGE, { sessionId, content: 'loop forever' }, user.token);
      await waitFor(
        async () => {
          const msgs = await gql<{ sessionMessages: Array<{ type: string; content: unknown }> }>(
            GET_SESSION_MESSAGES,
            { sessionId },
            user.token,
          );
          const hasNotice = msgs.sessionMessages.some((m) =>
            JSON.stringify(m.content).includes('最大工具调用步数上限'),
          );
          const hasTool = msgs.sessionMessages.some((m) => m.type === 'tool_call');
          return hasNotice && hasTool;
        },
        30_000,
        '16-step cap notice and tool card',
      );
      await waitIdle(sessionId, '16-step cap idling');

      modelMock?.setMode('402');
      await gql(SEND_SESSION_MESSAGE, { sessionId, content: 'payment required' }, user.token);
      await waitFor(
        async () => {
          const msgs = await gql<{ sessionMessages: Array<{ content: unknown }> }>(
            GET_SESSION_MESSAGES,
            { sessionId },
            user.token,
          );
          return msgs.sessionMessages.some((m) => JSON.stringify(m.content).includes('INSUFFICIENT_BALANCE'));
        },
        25_000,
        '402 error notice',
      );
      await waitIdle(sessionId, '402 idling');

      modelMock?.setMode('500');
      await gql(SEND_SESSION_MESSAGE, { sessionId, content: 'gateway down' }, user.token);
      await waitFor(
        async () => {
          const msgs = await gql<{ sessionMessages: Array<{ content: unknown }> }>(
            GET_SESSION_MESSAGES,
            { sessionId },
            user.token,
          );
          return msgs.sessionMessages.some((m) => JSON.stringify(m.content).includes('MODEL_UNAVAILABLE'));
        },
        25_000,
        '500 error notice',
      );
      await waitIdle(sessionId, '500 idling');

      modelMock?.setMode('slow');
      await gql(SEND_SESSION_MESSAGE, { sessionId, content: 'slow turn' }, user.token);
      await gql(ENQUEUE_SESSION_PROMPT, { sessionId, content: 'queued msg' }, user.token);
      await gql(STEER_SESSION, { sessionId, content: 'steer msg' }, user.token);
      modelMock?.setMode('text');
      await gql(CANCEL_GENERATION, { sessionId }, user.token);
      await waitIdle(sessionId, 'cancelled idling');
    } finally {
      modelMock?.reset();
      if (botId) await cleanupBotById(botId);
    }
  });

  it('API-BOT17/18/19/20: 项目 Bot 会话装配、botContext 单通道、记忆读写 sha 冲突、离线快照与错误语义', async () => {
    const user = await createFrontUser();
    const fake = await createFakeBotController(user.token, `bot17-${Date.now()}`);
    let botId = '';
    try {
      const wdId = await createWorkspace(user.token, fake.base.controllerId, { path: `/tmp/bot17-${Date.now()}` });
      const slug = `pbot-${Date.now().toString(36)}`;
      const created = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        {
          input: {
            scope: 'PROJECT',
            slug,
            name: '项目 Bot',
            controllerId: fake.base.controllerId,
            workingDirectoryId: wdId,
            soulMarkdown: '# 项目助手',
            enabledToolGroups: ['workflow_admin', 'valut', 'control_plane'],
            repoWriteAcknowledged: true,
          },
        },
        user.token,
      );
      botId = created.createBot.id;

      const mem1 = await gql<{ projectBotMemory: { contentMarkdown: string; sha256: string; isOfflineSnapshot: boolean } }>(
        GET_PROJECT_BOT_MEMORY,
        { botId },
        user.token,
      );
      expect(mem1.projectBotMemory.isOfflineSnapshot).toBe(false);

      const mem2 = await gql<{ updateProjectBotMemory: { sha256: string; notice: string } }>(
        UPDATE_PROJECT_BOT_MEMORY,
        { botId, contentMarkdown: '项目约定', expectedSha256: mem1.projectBotMemory.sha256 },
        user.token,
      );
      expect(mem2.updateProjectBotMemory.sha256).toBe(sha256Hex('项目约定'));
      expect(mem2.updateProjectBotMemory.notice).toContain(`.zag/bots/${slug}/MEMORY.md`);

      const conflict = await gqlError(
        UPDATE_PROJECT_BOT_MEMORY,
        { botId, contentMarkdown: 'stale', expectedSha256: 'deadbeef' },
        user.token,
      );
      expect(conflict.message).toBe('MEMORY_VERSION_CONFLICT');

      const opened = await gql<{ openBotSession: { session: Record<string, any> } }>(
        OPEN_BOT_SESSION,
        { botId, forceNew: true },
        user.token,
      );
      expect(opened.openBotSession.session.runtimeKind).toBe('ACP_CONTROLLER');
      expect(opened.openBotSession.session.systemPrompt).toContain('# 项目助手');
      expect(opened.openBotSession.session.systemPrompt.length).toBeLessThanOrEqual(32_000);
      expect(fake.startPayloads.length).toBeGreaterThanOrEqual(1);
      const startPayload = fake.startPayloads[fake.startPayloads.length - 1];
      expect(startPayload.context?.botContext).toContain('# 项目助手');
      expect(startPayload.context?.systemPrompt).toBeUndefined();
      expect(startPayload.mcpEndpoint?.serverNames).toContain('agent-workflow-admin-tools');
      expect(startPayload.mcpEndpoint?.serverNames).toContain('agent-valut-tools');
      expect(startPayload.mcpEndpoint?.serverNames).toContain('agent-bot-control-plane-tools');
      expect(startPayload.mcpEndpoint?.serverNames).not.toContain('agent-bot-memory-tools');

      const noAckUpdate = await gqlRaw(
        UPDATE_BOT,
        { id: botId, input: { soulMarkdown: '# 新人设' } },
        user.token,
      );
      assertExactError(noAckUpdate.errors, 'REPO_WRITE_CONFIRMATION_REQUIRED');
      const updatedSoul = await gql<{ updateBot: Record<string, any> }>(
        UPDATE_BOT,
        { id: botId, input: { soulMarkdown: '# 新人设', repoWriteAcknowledged: true } },
        user.token,
      );
      expect(updatedSoul.updateBot.soulMarkdown).toBe('# 新人设');
      expect(fake.files.get(`.zag/bots/${slug}/SOUL.md`)).toBe('# 新人设');

      fake.flags.startSuccess = false;
      const failedStart = await gql<{ openBotSession: Record<string, any> }>(
        OPEN_BOT_SESSION,
        { botId, forceNew: true },
        user.token,
      );
      expect(failedStart.openBotSession.errorCode).toBe('HARNESS_NOT_AVAILABLE');
      expect(failedStart.openBotSession.session).toBeNull();
      fake.flags.startSuccess = true;

      // 离线快照与 CONTROLLER_OFFLINE 拒绝
      fake.disconnect();
      if (HAS_MONGO) {
        const db = await getDb();
        await db.collection('controllers').updateOne({ _id: oid(fake.base.controllerId) }, { $set: { status: 'offline' } });
        const snap = await gql<{ projectBotMemory: { isOfflineSnapshot: boolean; contentMarkdown: string } }>(
          GET_PROJECT_BOT_MEMORY,
          { botId },
          user.token,
        );
        expect(snap.projectBotMemory.isOfflineSnapshot).toBe(true);
        expect(snap.projectBotMemory.contentMarkdown).toBe('项目约定');

        const sendErr = await gqlError(
          SEND_SESSION_MESSAGE,
          { sessionId: opened.openBotSession.session.id, content: 'hi offline' },
          user.token,
        );
        expect(sendErr.message).toBe('CONTROLLER_OFFLINE');
      }

      const deleted = await gql<{ deleteBot: boolean }>(DELETE_BOT, { id: botId }, user.token);
      expect(deleted.deleteBot).toBe(true);
      // 删除项目 Bot 不删除仓库文件
      expect(fake.files.get(`.zag/bots/${slug}/SOUL.md`)).toBe('# 新人设');
      expect(fake.files.has(`.zag/bots/${slug}/MEMORY.md`)).toBe(true);
      botId = '';
    } finally {
      if (botId) await cleanupBotById(botId);
      fake.disconnect();
    }
  });

  it('API-BOT21: 仓库知识库 ZAG_BOTS 只读发现与文档浏览', async () => {
    const user = await createFrontUser();
    const fake = await createFakeBotController(user.token, `bot21-${Date.now()}`);
    try {
      const wdId = await createWorkspace(user.token, fake.base.controllerId, { path: `/tmp/bot21-${Date.now()}` });
      fake.flags.scanBots = [
        {
          folder: 'ops-bot',
          schema: '{"name":"运维助手","description":"项目 Bot 人设与长期记忆（仓库 `.zag/bots/` 只读来源）"}',
          documents: [
            { path: 'SOUL.md', content: '# 运维助手\n人设' },
            { path: 'MEMORY.md', content: '# 约定\n- 先查日志' },
          ],
        },
      ];

      const kbs = await gql<{ repoKnowledgeBases: Array<Record<string, any>> }>(
        REPO_KNOWLEDGE_BASES,
        { workingDirectoryId: wdId, refresh: true },
        user.token,
      );
      const expectedId = `repo:${wdId}:zag-bots:ops-bot`;
      const found = kbs.repoKnowledgeBases.find((k) => k.id === expectedId);
      expect(found).toBeDefined();
      expect(found?.source).toBe('ZAG_BOTS');
      expect(found?.folder).toBe('ops-bot');

      const children = await gql<{ repoKnowledgeBaseDocumentChildren: Array<{ path: string }> }>(
        REPO_KB_CHILDREN,
        { id: expectedId },
        user.token,
      );
      expect(children.repoKnowledgeBaseDocumentChildren.map((c) => c.path)).toEqual(['MEMORY.md', 'SOUL.md']);

      const doc = await gql<{ repoKnowledgeBaseDocument: { content: string } }>(
        REPO_KB_DOCUMENT,
        { id: expectedId, path: 'SOUL.md' },
        user.token,
      );
      expect(doc.repoKnowledgeBaseDocument.content).toContain('# 运维助手');

      expect(kbs.repoKnowledgeBases.map((k) => k.source)).toEqual(['ZAG_BOTS']);

      fake.flags.failScanError = 'permission denied';
      const failed = await gqlError(
        REPO_KNOWLEDGE_BASES,
        { workingDirectoryId: wdId, refresh: true },
        user.token,
      );
      expect(failed.message).toBe('repo knowledge base scan failed');
    } finally {
      fake.disconnect();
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
