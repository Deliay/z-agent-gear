import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  API_URL,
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
  seedCloudHost,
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
  DELETE_SESSION,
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
  cleanupBotMockModelProvider,
} from './workspace-project-bot-support.js';

const SSE_BASE = API_URL.replace(/\/graphql\/?$/, '');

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
    let cloudFake: Awaited<ReturnType<typeof createFakeBotController>> | null = null;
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
      expect(created.createBot.controllerName).toBeTruthy();
      expect(created.createBot.workingDirectoryName).toBeTruthy();
      expect(created.createBot.soulMarkdown).toBe('# 角色');
      expect(created.createBot.soulSyncedAt).toBeTruthy();
      expect(created.createBot.memorySyncedAt).toBeTruthy();
      expect(created.createBot.enabledToolGroups).not.toContain('bot_memory');
      expect(fake.files.get(`.zag/bots/${slug}/SOUL.md`)).toBe('# 角色');
      expect(fake.files.get(`.zag/bots/${slug}/MEMORY.md`)).toBe('');

      const byWd = await gql<{ bots: Array<Record<string, any>> }>(
        GET_BOTS,
        { scope: 'PROJECT', workingDirectoryId: wdId },
        user.token,
      );
      expect(byWd.bots.some((b) => b.id === botId && b.controllerOnline === true)).toBe(true);

      if (HAS_MONGO) {
        const db = await getDb();
        // 模拟控制器离线：项目 Bot 创建必须在线前置，且不写文件
        await db.collection('controllers').updateOne(
          { _id: oid(fake.base.controllerId) },
          { $set: { status: 'offline' } },
        );
        const offlineCreate = await gqlRaw(
          CREATE_BOT,
          {
            input: {
              scope: 'PROJECT',
              slug: `${slug}-off`,
              name: '离线拒绝',
              controllerId: fake.base.controllerId,
              workingDirectoryId: wdId,
              repoWriteAcknowledged: true,
            },
          },
          user.token,
        );
        assertExactError(offlineCreate.errors, 'CONTROLLER_OFFLINE');
        await db.collection('controllers').updateOne(
          { _id: oid(fake.base.controllerId) },
          { $set: { status: 'online' } },
        );
      }

      // 模拟休眠云电脑：创建期不触发唤醒，必须拒绝并零写入
      if (HAS_MONGO) {
        cloudFake = await createFakeBotController(user.token, `bot2-cloud-${Date.now()}`);
        const cloudWdId = await createWorkspace(user.token, cloudFake.base.controllerId, {
          path: `/tmp/bot2-cloud-${Date.now()}`,
        });
        const db = await getDb();
        await db.collection('controllers').updateOne(
          { _id: oid(cloudFake.base.controllerId) },
          { $set: { type: 'cloud', status: 'online' } },
        );
        const cloudHostId = await seedCloudHost(user, cloudFake.base.controllerId, cloudWdId);
        await db.collection('cloudhosts').updateOne(
          { _id: oid(cloudHostId) },
          {
            $set: {
              status: 'STOPPED',
              everReady: true,
              wakeCount: 0,
              specCpu: null,
              specMemoryGi: null,
              harnessKeys: [],
            },
          },
        );
        const sleepingCreate = await gqlRaw(
          CREATE_BOT,
          {
            input: {
              scope: 'PROJECT',
              slug: `${slug}-sleep`,
              name: '休眠拒绝',
              controllerId: cloudFake.base.controllerId,
              workingDirectoryId: cloudWdId,
              repoWriteAcknowledged: true,
            },
          },
          user.token,
        );
        assertExactError(sleepingCreate.errors, 'CONTROLLER_OFFLINE');
        const cloudBots = await gql<{ bots: Array<{ id: string }> }>(
          GET_BOTS,
          { scope: 'PROJECT', workingDirectoryId: cloudWdId },
          user.token,
        );
        expect(cloudBots.bots).toHaveLength(0);
      }
    } finally {
      if (botId) await cleanupBotById(botId);
      fake.disconnect();
      cloudFake?.disconnect();
      if (HAS_MONGO && cloudFake) {
        const db = await getDb();
        await db.collection('cloudhosts').deleteMany({ controllerId: oid(cloudFake.base.controllerId) });
      }
    }
  });

  it('API-BOT3: 运行方式与工具组绑定校验、CONTROLLER->HOSTED 自动清绑定', async () => {
    const user = await createFrontUser();
    const fake = await createFakeBotController(user.token, `bot3-${Date.now()}`);
    const other = await createFrontUser();
    const otherFake = await createFakeBotController(other.token, `bot3-other-${Date.now()}`);
    let botId = '';
    let hostedBotId = '';
    let minimalBotId = '';
    try {
      const wdId = await createWorkspace(user.token, fake.base.controllerId, { path: `/tmp/bot3-${Date.now()}` });
      const otherWdId = await createWorkspace(other.token, otherFake.base.controllerId, {
        path: `/tmp/bot3-other-${Date.now()}`,
      });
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

      const missingBinding = await gqlRaw(
        CREATE_BOT,
        {
          input: {
            scope: 'WORKSPACE',
            slug: `${slug}-nb`,
            name: '缺绑定',
            runtimeMode: 'CONTROLLER',
          },
        },
        user.token,
      );
      assertExactError(missingBinding.errors, 'workspace bot requires controller and working directory');

      const invisibleCtrl = await gqlRaw(
        CREATE_BOT,
        {
          input: {
            scope: 'WORKSPACE',
            slug: `${slug}-ic`,
            name: '不可见控制器',
            runtimeMode: 'CONTROLLER',
            controllerId: otherFake.base.controllerId,
            workingDirectoryId: otherWdId,
          },
        },
        user.token,
      );
      assertExactError(invisibleCtrl.errors, 'controller not found');

      const mismatchedWd = await gqlRaw(
        CREATE_BOT,
        {
          input: {
            scope: 'WORKSPACE',
            slug: `${slug}-iw`,
            name: '不匹配目录',
            runtimeMode: 'CONTROLLER',
            controllerId: fake.base.controllerId,
            workingDirectoryId: otherWdId,
          },
        },
        user.token,
      );
      assertExactError(mismatchedWd.errors, 'working directory not found');

      const badHarness = await gqlRaw(
        CREATE_BOT,
        {
          input: {
            scope: 'WORKSPACE',
            slug: `${slug}-h`,
            name: 'Harness 不存在',
            runtimeMode: 'CONTROLLER',
            controllerId: fake.base.controllerId,
            workingDirectoryId: wdId,
            defaultHarnessKey: 'missing_harness',
          },
        },
        user.token,
      );
      assertExactError(badHarness.errors, 'harness not available: missing_harness');

      const badModel = await gqlRaw(
        CREATE_BOT,
        {
          input: {
            scope: 'WORKSPACE',
            slug: `${slug}-m`,
            name: '模型不存在',
            defaultModelId: '507f1f77bcf86cd799439011',
          },
        },
        user.token,
      );
      assertExactError(badModel.errors, 'model not found');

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

      // 显式 ['valut'] 的 WORKSPACE+HOSTED 仅保留 valut + 自动并入 bot_memory
      const hostedMinimal = await gql<{ createBot: Record<string, any> }>(
        CREATE_BOT,
        {
          input: {
            scope: 'WORKSPACE',
            slug: `${slug}-min`,
            name: '最小工具组',
            enabledToolGroups: ['valut'],
          },
        },
        user.token,
      );
      hostedBotId = hostedMinimal.createBot.id;
      expect([...hostedMinimal.createBot.enabledToolGroups].sort()).toEqual(['bot_memory', 'valut']);

      // 无任何可见启用模型：托管轮次返回 MODEL_UNAVAILABLE 并收敛 idling
      const opened = await gql<{ openBotSession: { session: { id: string; runtimeKind: string } } }>(
        OPEN_BOT_SESSION,
        { botId },
        user.token,
      );
      expect(opened.openBotSession.session.runtimeKind).toBe('HOSTED_TOOL_LOOP');
      const sessionId = opened.openBotSession.session.id;
      await gql(SEND_SESSION_MESSAGE, { sessionId, content: '无模型调用' }, user.token);
      await waitFor(
        async () => {
          const msgs = await gql<{ sessionMessages: Array<{ content: unknown }> }>(
            GET_SESSION_MESSAGES,
            { sessionId },
            user.token,
          );
          return msgs.sessionMessages.some((m) => JSON.stringify(m.content).includes('MODEL_UNAVAILABLE'));
        },
        20_000,
        'MODEL_UNAVAILABLE message',
      );
      await waitFor(
        async () => {
          const s = await gql<{ session: { status: string } }>(GET_SESSION, { id: sessionId }, user.token);
          return s.session.status === 'idling';
        },
        20_000,
        'MODEL_UNAVAILABLE idling',
      );
      minimalBotId = botId;
      botId = '';
    } finally {
      if (botId) await cleanupBotById(botId);
      if (hostedBotId) await cleanupBotById(hostedBotId);
      if (minimalBotId) await cleanupBotById(minimalBotId);
      fake.disconnect();
      otherFake.disconnect();
    }
  });

  it.skipIf(!LOCAL_MODEL_BASE || !HAS_MONGO)('API-BOT3b: 默认模型确定性优先级 scope=global → sortOrder 升序 (需 CLOUD_HOST_MODEL_BASE_URL 与 MONGODB_URI)', async () => {
    const user = await createFrontUser();
    let provider: Awaited<ReturnType<typeof createBotMockModelProvider>> | null = null;
    let botId = '';
    const insertedModelIds: string[] = [];
    try {
      provider = await createBotMockModelProvider(user.token);
      const db = await getDb();
      const baseModel = await db.collection('models').findOne({ _id: oid(provider.modelId) });
      expect(baseModel).toBeTruthy();
      const now = new Date();
      // 本用例内随机 ObjectId，避免固定主键在多轮/重跑时 E11000；finally 按记录 ids 清理
      const highId = new mongoose.Types.ObjectId();
      const lowId = new mongoose.Types.ObjectId();
      const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const lowName = `model-global-sort-low-${suffix}`;
      insertedModelIds.push(String(highId), String(lowId));
      // 夹具：用户模型 sortOrder 更小，但 global 作用域优先；两个 global 中 sortOrder 更小者胜出
      await db.collection('models').updateOne(
        { _id: oid(provider.modelId) },
        { $set: { name: `model-user-low-${suffix}`, scope: 'user', sortOrder: 0, isEnabled: true } },
      );
      const completePricing = {
        inputPerMillion: 100,
        cachedInputPerMillion: 0,
        outputPerMillion: 100,
        isBillable: true,
      };
      // 夹具：global 模型须带完整计费定价且其供应商启用，才是网关可调用模型（Issue #942）
      const providerDoc = await db.collection('providers').findOne({
        _id: oid(provider.providerId),
      });
      expect(providerDoc).toBeTruthy();
      expect(providerDoc?.isEnabled).not.toBe(false);
      await db.collection('models').insertMany([
        {
          _id: highId,
          providerId: baseModel!.providerId,
          name: `model-global-sort-high-${suffix}`,
          scope: 'global',
          sortOrder: 50,
          isEnabled: true,
          pricing: completePricing,
          tenantId: null,
          workspaceId: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          _id: lowId,
          providerId: baseModel!.providerId,
          name: lowName,
          scope: 'global',
          sortOrder: 5,
          isEnabled: true,
          pricing: completePricing,
          tenantId: null,
          workspaceId: null,
          createdAt: now,
          updatedAt: now,
        },
      ]);
      const created = await gql<{ createBot: { id: string; defaultModelId: string | null } }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: `dmodel-${Date.now().toString(36)}`, name: '默认模型' } },
        user.token,
      );
      botId = created.createBot.id;
      expect(created.createBot.defaultModelId).toBeNull();
      const opened = await gql<{ openBotSession: { session: { id: string } } }>(
        OPEN_BOT_SESSION,
        { botId },
        user.token,
      );
      modelMock?.reset();
      modelMock?.setMode('text');
      modelMock?.setReply('default model ok');
      await gql(
        SEND_SESSION_MESSAGE,
        { sessionId: opened.openBotSession.session.id, content: 'hi' },
        user.token,
      );
      await waitFor(
        async () => (modelMock?.requests.length ?? 0) > 0,
        20_000,
        'mock model request captured',
      );
      expect(modelMock?.requests[0]?.model).toBe(lowName);
    } finally {
      modelMock?.reset();
      if (botId) await cleanupBotById(botId);
      await cleanupBotMockModelProvider(provider, {
        token: user.token,
        modelIds: insertedModelIds,
      });
    }
    if (HAS_MONGO) {
      const db = await getDb();
      expect(
        await db.collection('models').countDocuments({ _id: { $in: insertedModelIds.map((id) => oid(id)) } }),
      ).toBe(0);
      if (provider) {
        expect(
          await db.collection('providers').countDocuments({ _id: oid(provider.providerId) }),
        ).toBe(0);
        expect(
          await db.collection('models').countDocuments({ providerId: oid(provider.providerId) }),
        ).toBe(0);
      }
    }
  });

  it('API-BOT4: 全局工作区 developer 只读边界', async () => {
    const admin = await createFrontUser();
    const dev = await createFrontUser();
    const fixture = await createTeamWorkspaceFixture(admin.token, admin.username);
    await addTeamMember(fixture.tenantId, dev.username, 'developer');
    const globalHdr = { 'x-workspace-id': fixture.globalWorkspaceId };
    let botId = '';
    let projectBotId = '';
    let fake: Awaited<ReturnType<typeof createFakeBotController>> | null = null;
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
      const botRead = await gql<{ bot: { id: string } | null }>(GET_BOT, { id: botId }, dev.token, globalHdr);
      expect(botRead.bot?.id).toBe(botId);

      // admin 在全局工作区正常编辑记忆到 v2 并打开托管会话，供只读拒绝断言零副作用
      const memV2 = await gql<{ updateWorkspaceBotMemory: { version: number } }>(
        UPDATE_WORKSPACE_BOT_MEMORY,
        { botId, contentMarkdown: 'v2', expectedVersion: 1 },
        admin.token,
        globalHdr,
      );
      expect(memV2.updateWorkspaceBotMemory.version).toBe(2);
      const readMem = await gql<{ workspaceBotMemory: { version: number } }>(
        GET_WORKSPACE_BOT_MEMORY,
        { botId },
        dev.token,
        globalHdr,
      );
      expect(readMem.workspaceBotMemory.version).toBe(2);
      const opened = await gql<{ openBotSession: { session: { id: string } } }>(
        OPEN_BOT_SESSION,
        { botId },
        admin.token,
        globalHdr,
      );
      const sessionId = opened.openBotSession.session.id;

      const denyCreate = await gqlRaw(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: `dev-${Date.now().toString(36)}`, name: '越权' } },
        dev.token,
        globalHdr,
      );
      assertExactError(denyCreate.errors, 'global workspace is read-only');

      const denyUpdateBot = await gqlRaw(
        UPDATE_BOT,
        { id: botId, input: { name: '越权改名' } },
        dev.token,
        globalHdr,
      );
      assertExactError(denyUpdateBot.errors, 'global workspace is read-only');

      const denyDeleteBot = await gqlRaw(DELETE_BOT, { id: botId }, dev.token, globalHdr);
      assertExactError(denyDeleteBot.errors, 'global workspace is read-only');

      const denyMem = await gqlRaw(
        UPDATE_WORKSPACE_BOT_MEMORY,
        { botId, contentMarkdown: 'bad', expectedVersion: 2 },
        dev.token,
        globalHdr,
      );
      assertExactError(denyMem.errors, 'global workspace is read-only');

      const denyRevert = await gqlRaw(
        REVERT_WORKSPACE_BOT_MEMORY,
        { botId, targetVersion: 1 },
        dev.token,
        globalHdr,
      );
      assertExactError(denyRevert.errors, 'global workspace is read-only');

      for (const previewOnly of [true, false]) {
        const denyDistill = await gqlRaw(
          DISTILL_BOT_MEMORY,
          { sessionId, botId, previewOnly },
          dev.token,
          globalHdr,
        );
        assertExactError(denyDistill.errors, 'global workspace is read-only');
      }

      const afterDeny = await gql<{ workspaceBotMemory: { version: number; contentMarkdown: string } }>(
        GET_WORKSPACE_BOT_MEMORY,
        { botId },
        admin.token,
        globalHdr,
      );
      expect(afterDeny.workspaceBotMemory).toMatchObject({ version: 2, contentMarkdown: 'v2' });
      const botAfter = await gql<{ bot: { name: string } | null }>(GET_BOT, { id: botId }, admin.token, globalHdr);
      expect(botAfter.bot?.name).toBe('只读测试');

      // 全局工作区的项目 Bot：只读 developer 不得写仓库 MEMORY.md / SOUL.md
      fake = await createFakeBotController(admin.token, `bot4-proj-${Date.now()}`, {
        workspaceIdHeader: fixture.globalWorkspaceId,
      });
      const wdId = await createWorkspace(admin.token, fake.base.controllerId, {
        path: `/tmp/bot4-proj-${Date.now()}`,
        workspaceIdHeader: fixture.globalWorkspaceId,
      });
      const projectBot = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        {
          input: {
            scope: 'PROJECT',
            slug: `ro-proj-${Date.now().toString(36)}`,
            name: '只读项目 Bot',
            controllerId: fake.base.controllerId,
            workingDirectoryId: wdId,
            repoWriteAcknowledged: true,
          },
        },
        admin.token,
        globalHdr,
      );
      projectBotId = projectBot.createBot.id;
      const writesBefore = fake.memoryEvents.filter((e) => e.type === 'write').length;

      const denyProjectMem = await gqlRaw(
        UPDATE_PROJECT_BOT_MEMORY,
        { botId: projectBotId, contentMarkdown: '越权写入' },
        dev.token,
        globalHdr,
      );
      assertExactError(denyProjectMem.errors, 'global workspace is read-only');

      const denyProjectSoul = await gqlRaw(
        UPDATE_BOT,
        { id: projectBotId, input: { soulMarkdown: '# 越权人设', repoWriteAcknowledged: true } },
        dev.token,
        globalHdr,
      );
      assertExactError(denyProjectSoul.errors, 'global workspace is read-only');
      expect(fake.memoryEvents.filter((e) => e.type === 'write').length).toBe(writesBefore);
    } finally {
      if (botId) await cleanupBotById(botId);
      if (projectBotId) await cleanupBotById(projectBotId);
      fake?.disconnect();
    }
  });

  it('API-BOT5: 跨租户隔离、不可见不泄露与未认证拒绝', async () => {
    const userA = await createFrontUser();
    const userB = await createFrontUser();
    const slug = `iso-${Date.now().toString(36)}`;
    let botId = '';
    let teamBotId = '';
    try {
      const created = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug, name: '隔离测试' } },
        userA.token,
      );
      botId = created.createBot.id;

      const bList = await gql<{ bots: Array<{ id: string }> }>(GET_BOTS, {}, userB.token);
      expect(bList.bots.some((b) => b.id === botId)).toBe(false);
      const bRead = await gql<{ bot: unknown }>(GET_BOT, { id: botId }, userB.token);
      expect(bRead.bot).toBeNull();

      const bOpen = await gqlRaw(OPEN_BOT_SESSION, { botId }, userB.token);
      assertExactError(bOpen.errors, 'Bot not found');
      for (const [query, variables] of [
        [GET_WORKSPACE_BOT_MEMORY, { botId }],
        [GET_WORKSPACE_BOT_MEMORY_EVENTS, { botId }],
      ] as const) {
        const res = await gqlRaw(query, variables, userB.token);
        assertExactError(res.errors, 'Bot not found');
      }
      const bUpdate = await gqlRaw(UPDATE_BOT, { id: botId, input: { name: '越权' } }, userB.token);
      assertExactError(bUpdate.errors, 'Bot not found');
      const bDelete = await gqlRaw(DELETE_BOT, { id: botId }, userB.token);
      assertExactError(bDelete.errors, 'Bot not found');
      const bDistill = await gqlRaw(
        DISTILL_BOT_MEMORY,
        { sessionId: '507f1f77bcf86cd799439011', botId, previewOnly: true },
        userB.token,
      );
      assertExactError(bDistill.errors, 'Bot not found');

      const unauth = await gqlRaw(GET_BOTS, {});
      assertExactError(unauth.errors, 'Not authenticated');

      // 同租户跨工作区不可见 + 含 Bot 普通工作区删除保护与删除后恢复
      const fixture = await createTeamWorkspaceFixture(userA.token, userA.username);
      const w1Hdr = { 'x-workspace-id': fixture.workspaceId };
      const globalHdr = { 'x-workspace-id': fixture.globalWorkspaceId };
      const createdW2 = await gql<{ createTenantWorkspace: { id: string } }>(
        'mutation CreateTenantWorkspace($name: String!) { createTenantWorkspace(name: $name) { id } }',
        { name: `bot5-w2-${Date.now().toString(36)}` },
        userA.token,
        globalHdr,
      );
      const w2Hdr = { 'x-workspace-id': createdW2.createTenantWorkspace.id };
      const teamBot = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: `team-${Date.now().toString(36)}`, name: '工作区隔离 Bot' } },
        userA.token,
        w1Hdr,
      );
      teamBotId = teamBot.createBot.id;

      const w2Bots = await gql<{ bots: Array<{ id: string }> }>(GET_BOTS, {}, userA.token, w2Hdr);
      expect(w2Bots.bots.some((b) => b.id === teamBotId)).toBe(false);
      const w2Bot = await gql<{ bot: unknown }>(GET_BOT, { id: teamBotId }, userA.token, w2Hdr);
      expect(w2Bot.bot).toBeNull();
      const w2Mem = await gqlRaw(GET_WORKSPACE_BOT_MEMORY, { botId: teamBotId }, userA.token, w2Hdr);
      assertExactError(w2Mem.errors, 'Bot not found');
      const w2Delete = await gqlRaw(DELETE_BOT, { id: teamBotId }, userA.token, w2Hdr);
      assertExactError(w2Delete.errors, 'Bot not found');

      const DELETE_TENANT_WORKSPACE = `
        mutation DeleteTenantWorkspace($id: ID!) {
          deleteTenantWorkspace(id: $id)
        }
      `;
      const notEmpty = await gqlRaw(
        DELETE_TENANT_WORKSPACE,
        { id: fixture.workspaceId },
        userA.token,
        globalHdr,
      );
      assertExactError(notEmpty.errors, 'workspace is not empty');

      const deleted = await gql<{ deleteBot: boolean }>(DELETE_BOT, { id: teamBotId }, userA.token, w1Hdr);
      expect(deleted.deleteBot).toBe(true);
      teamBotId = '';
      const deletedWs = await gql<{ deleteTenantWorkspace: boolean }>(
        DELETE_TENANT_WORKSPACE,
        { id: fixture.workspaceId },
        userA.token,
        globalHdr,
      );
      expect(deletedWs.deleteTenantWorkspace).toBe(true);
    } finally {
      if (botId) await cleanupBotById(botId);
      if (teamBotId) await cleanupBotById(teamBotId);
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
    let provider: Awaited<ReturnType<typeof createBotMockModelProvider>> | null = null;
    let roProvider: Awaited<ReturnType<typeof createBotMockModelProvider>> | null = null;
    let globalAdmin: Awaited<ReturnType<typeof createFrontUser>> | null = null;
    let globalHdr: Record<string, string> | undefined;
    const slug = `distill-${Date.now().toString(36)}`;
    let botId = '';
    let toolBotId = '';
    let roBotId = '';
    try {
      provider = await createBotMockModelProvider(user.token);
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

      // API-BOT10 记忆工具与工具组收敛：read → append 工具卡片 + 显式 ['valut'] 仍自动并入 bot_memory
      modelMock?.reset();
      modelMock?.setMode('scripted');
      modelMock?.setToolScript([
        { name: 'bot_memory_read', args: {} },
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
      await waitFor(
        async () => {
          const msgs = await gql<{ sessionMessages: Array<{ type: string; content: any }> }>(
            GET_SESSION_MESSAGES,
            { sessionId: toolSessionId },
            user.token,
          );
          const cards = msgs.sessionMessages
            .filter((m) => m.type === 'tool_call')
            .map((m) => m.content)
            .filter((c) => c && typeof c === 'object');
          return (
            cards.some((c) => c.title === 'bot_memory_read' && c.status === 'completed') &&
            cards.some((c) => c.title === 'bot_memory_append' && c.status === 'completed')
          );
        },
        25_000,
        'bot memory tool cards completed',
      );
      const toolMsgs = await gql<{ sessionMessages: Array<{ type: string; content: any }> }>(
        GET_SESSION_MESSAGES,
        { sessionId: toolSessionId },
        user.token,
      );
      const cards = toolMsgs.sessionMessages
        .filter((m) => m.type === 'tool_call')
        .map((m) => m.content)
        .filter((c) => c && typeof c === 'object');
      const readCard = cards.find((c) => c.title === 'bot_memory_read');
      expect(readCard).toMatchObject({ sessionUpdate: 'tool_call_update', status: 'completed' });
      expect(JSON.stringify(readCard.rawOutput)).toContain('contentMarkdown');
      const appendCard = cards.find((c) => c.title === 'bot_memory_append');
      expect(appendCard).toMatchObject({ sessionUpdate: 'tool_call_update', status: 'completed' });
      expect(JSON.stringify(appendCard.rawOutput)).toContain('偏好：统一使用 pnpm');
      const events = await gql<{ workspaceBotMemoryEvents: Array<{ action: string }> }>(
        GET_WORKSPACE_BOT_MEMORY_EVENTS,
        { botId: toolBotId, limit: 10 },
        user.token,
      );
      expect(events.workspaceBotMemoryEvents.some((e) => e.action === 'APPEND')).toBe(true);
      const toolNames = ((modelMock?.requests[0]?.tools as Array<{ function?: { name?: string } }>) ?? [])
        .map((t) => t.function?.name)
        .filter(Boolean);
      expect(toolNames).toContain('bot_memory_read');
      expect(toolNames).toContain('bot_memory_append');
      expect(toolNames).not.toContain('list_workspaces');
      expect(toolNames).not.toContain('knowledge_base_list');

      // 全局只读 developer 调用 bot_memory_append 被 READ_ONLY_WORKSPACE 拦截且记忆零变化
      globalAdmin = await createFrontUser();
      const globalDev = await createFrontUser();
      const fixture = await createTeamWorkspaceFixture(globalAdmin.token, globalAdmin.username);
      await addTeamMember(fixture.tenantId, globalDev.username, 'developer');
      globalHdr = { 'x-workspace-id': fixture.globalWorkspaceId };
      roProvider = await createBotMockModelProvider(globalAdmin.token, globalHdr);
      const roBot = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: `ro-tool-${Date.now().toString(36)}`, name: '只读工具 Bot' } },
        globalAdmin.token,
        globalHdr,
      );
      roBotId = roBot.createBot.id;
      {
        const roOpen = await gql<{ openBotSession: { session: { id: string } } }>(
          OPEN_BOT_SESSION,
          { botId: roBotId },
          globalDev.token,
          globalHdr,
        );
        const roSessionId = roOpen.openBotSession.session.id;
        modelMock?.reset();
        modelMock?.setMode('scripted');
        modelMock?.setToolScript([
          { name: 'bot_memory_append', args: { content: '只读越权追加', summary: '越权' } },
        ]);
        await gql(
          SEND_SESSION_MESSAGE,
          { sessionId: roSessionId, content: '尝试写入记忆' },
          globalDev.token,
          globalHdr,
        );
        await waitFor(
          async () => {
            const msgs = await gql<{ sessionMessages: Array<{ type: string; content: any }> }>(
              GET_SESSION_MESSAGES,
              { sessionId: roSessionId },
              globalDev.token,
              globalHdr,
            );
            return msgs.sessionMessages.some(
              (m) =>
                m.type === 'tool_call' &&
                JSON.stringify(m.content).includes('READ_ONLY_WORKSPACE'),
            );
          },
          25_000,
          'read-only tool denial card',
        );
        const roMem = await gql<{ workspaceBotMemory: { version: number } }>(
          GET_WORKSPACE_BOT_MEMORY,
          { botId: roBotId },
          globalAdmin.token,
          globalHdr,
        );
        expect(roMem.workspaceBotMemory.version).toBe(1);
        const roEvents = await gql<{ workspaceBotMemoryEvents: Array<{ action: string }> }>(
          GET_WORKSPACE_BOT_MEMORY_EVENTS,
          { botId: roBotId, limit: 10 },
          globalAdmin.token,
          globalHdr,
        );
        expect(roEvents.workspaceBotMemoryEvents.map((e) => e.action)).toEqual(['CREATE']);
      }
    } finally {
      if (botId) await cleanupBotById(botId);
      if (toolBotId) await cleanupBotById(toolBotId);
      if (roBotId) await cleanupBotById(roBotId);
      await cleanupBotMockModelProvider(provider, { token: user.token });
      if (roProvider && globalAdmin) {
        await cleanupBotMockModelProvider(roProvider, {
          token: globalAdmin.token,
          extraHeaders: globalHdr,
        });
      }
    }
  });

  it('API-BOT11/16: 托管会话打开、复用、个人归属隔离与操作边界', async () => {
    const admin = await createFrontUser();
    const member = await createFrontUser();
    const fixture = await createTeamWorkspaceFixture(admin.token, admin.username);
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

      const sessionsBeforeFork = await gql<{ sessions: Array<{ id: string }> }>(
        GET_SESSIONS,
        {},
        admin.token,
        hdr,
      );
      const forkErr = await gqlRaw(FORK_SESSION, { input: { sessionId: s1 } }, admin.token, hdr);
      assertExactError(forkErr.errors, 'FORK_SOURCE_UNAVAILABLE');
      expect(forkErr.errors?.[0].extensions?.code).toBe('FORK_SOURCE_UNAVAILABLE');
      const sessionsAfterFork = await gql<{ sessions: Array<{ id: string }> }>(
        GET_SESSIONS,
        {},
        admin.token,
        hdr,
      );
      expect(sessionsAfterFork.sessions.map((s) => s.id)).toEqual(
        sessionsBeforeFork.sessions.map((s) => s.id),
      );

      const titled = await gql<{ updateSessionTitle: { session: { id: string; title: string }; syncedToAgent: boolean } }>(
        UPDATE_SESSION_TITLE,
        { input: { sessionId: s1, title: '新标题' } },
        admin.token,
        hdr,
      );
      expect(titled.updateSessionTitle.session.title).toBe('新标题');
      expect(titled.updateSessionTitle.syncedToAgent).toBe(false);
      const archived = await gql<{ archiveSession: boolean }>(
        ARCHIVE_SESSION,
        { id: s1, archived: true },
        admin.token,
        hdr,
      );
      expect(archived.archiveSession).toBe(true);
      await gql(CLOSE_SESSION, { id: s1 }, admin.token, hdr);
    } finally {
      if (botId) await cleanupBotById(botId);
    }
  });

  it.skipIf(!LOCAL_MODEL_BASE)('API-BOT12/13/14/15: 托管流式回复、16步上限、错误、取消与队列 (需 CLOUD_HOST_MODEL_BASE_URL)', async () => {
    const user = await createFrontUser();
    let provider: Awaited<ReturnType<typeof createBotMockModelProvider>> | null = null;
    let botId = '';
    const activeBillingKeys = async (sid: string) => {
      if (!HAS_MONGO) return 0;
      const db = await getDb();
      return db.collection('billingapikeys').countDocuments({
        sessionId: oid(sid),
        status: 'active',
      });
    };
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
      provider = await createBotMockModelProvider(user.token);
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
      const sent = await gql<{ sendSessionMessage: { direction: string; type: string; content: unknown } }>(
        SEND_SESSION_MESSAGE,
        { sessionId, content: 'hi' },
        user.token,
      );
      expect(sent.sendSessionMessage).toMatchObject({ direction: 'input', type: 'text' });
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
      expect(await activeBillingKeys(sessionId)).toBe(0);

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
      expect(await activeBillingKeys(sessionId)).toBe(0);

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
      expect(await activeBillingKeys(sessionId)).toBe(0);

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
      expect(await activeBillingKeys(sessionId)).toBe(0);

      modelMock?.setMode('slow');
      await gql(SEND_SESSION_MESSAGE, { sessionId, content: 'slow turn' }, user.token);
      await gql(ENQUEUE_SESSION_PROMPT, { sessionId, content: 'queued msg' }, user.token);
      await gql(STEER_SESSION, { sessionId, content: 'steer msg' }, user.token);
      modelMock?.setMode('text');
      await gql(CANCEL_GENERATION, { sessionId }, user.token);
      await waitFor(
        async () => {
          const s = await gql<{
            session: {
              status: string;
              queuedPrompts: Array<{ status: string }>;
            };
          }>(GET_SESSION, { id: sessionId }, user.token);
          if (s.session.status !== 'idling' || s.session.queuedPrompts.length > 0) return false;
          const msgs = await gql<{ sessionMessages: Array<{ content: unknown }> }>(
            GET_SESSION_MESSAGES,
            { sessionId },
            user.token,
          );
          const all = msgs.sessionMessages.map((m) => JSON.stringify(m.content));
          return (
            all.some((c) => c.includes('steer msg')) &&
            all.some((c) => c.includes('queued msg'))
          );
        },
        30_000,
        'queue second round consumed',
      );
      const finalMsgs = await gql<{ sessionMessages: Array<{ content: unknown }> }>(
        GET_SESSION_MESSAGES,
        { sessionId },
        user.token,
      );
      const ordered = finalMsgs.sessionMessages.map((m) => JSON.stringify(m.content));
      const steerIndex = ordered.findIndex((c) => c.includes('steer msg'));
      const queueIndex = ordered.findIndex((c) => c.includes('queued msg'));
      expect(steerIndex).toBeGreaterThanOrEqual(0);
      expect(queueIndex).toBeGreaterThanOrEqual(0);
      expect(steerIndex).toBeLessThan(queueIndex);
      expect(await activeBillingKeys(sessionId)).toBe(0);
    } finally {
      modelMock?.reset();
      if (botId) await cleanupBotById(botId);
      await cleanupBotMockModelProvider(provider, { token: user.token });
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

  it('API-BOT17b: 项目 Bot 同工作区成员 B 个人归属隔离（查询/消息/取消/关闭/删除/归档/改名/SSE）', async () => {
    const admin = await createFrontUser();
    const member = await createFrontUser();
    const fixture = await createTeamWorkspaceFixture(admin.token, admin.username);
    await addTeamMember(fixture.tenantId, member.username, 'admin');
    const hdr = { 'x-workspace-id': fixture.workspaceId };
    const fake = await createFakeBotController(admin.token, `bot17b-${Date.now()}`, {
      workspaceIdHeader: fixture.workspaceId,
    });
    let botId = '';
    try {
      const wdId = await createWorkspace(admin.token, fake.base.controllerId, {
        path: `/tmp/bot17b-${Date.now()}`,
        workspaceIdHeader: fixture.workspaceId,
      });
      const created = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        {
          input: {
            scope: 'PROJECT',
            slug: `pb-${Date.now().toString(36)}`,
            name: '隔离项目 Bot',
            controllerId: fake.base.controllerId,
            workingDirectoryId: wdId,
            soulMarkdown: '# 项目助手',
            repoWriteAcknowledged: true,
          },
        },
        admin.token,
        hdr,
      );
      botId = created.createBot.id;

      const aOpen = await gql<{ openBotSession: { reused: boolean; session: Record<string, any> } }>(
        OPEN_BOT_SESSION,
        { botId, forceNew: false },
        admin.token,
        hdr,
      );
      const aSessionId = aOpen.openBotSession.session.id;
      expect(aOpen.openBotSession.session.runtimeKind).toBe('ACP_CONTROLLER');
      expect(aOpen.openBotSession.session.userId).toBe(admin.userId);

      const bOpen = await gql<{ openBotSession: { reused: boolean; session: Record<string, any> } }>(
        OPEN_BOT_SESSION,
        { botId, forceNew: false },
        member.token,
        hdr,
      );
      expect(bOpen.openBotSession.reused).toBe(false);
      expect(bOpen.openBotSession.session.id).not.toBe(aSessionId);
      expect(bOpen.openBotSession.session.userId).toBe(member.userId);

      const bGet = await gql<{ session: unknown }>(GET_SESSION, { id: aSessionId }, member.token, hdr);
      expect(bGet.session).toBeNull();
      const bList = await gql<{ sessions: Array<{ id: string }> }>(GET_SESSIONS, {}, member.token, hdr);
      expect(bList.sessions.some((s) => s.id === aSessionId)).toBe(false);
      const bMsgs = await gqlError(GET_SESSION_MESSAGES, { sessionId: aSessionId }, member.token, hdr);
      expect(bMsgs.message).toBe('Session not found');
      const bCancel = await gql<{ cancelGeneration: boolean }>(
        CANCEL_GENERATION,
        { sessionId: aSessionId },
        member.token,
        hdr,
      );
      expect(bCancel.cancelGeneration).toBe(false);
      const bClose = await gqlRaw(CLOSE_SESSION, { id: aSessionId }, member.token, hdr);
      expect(bClose.errors?.length ? true : bClose.data?.closeSession === false).toBe(true);
      const bDelete = await gqlRaw(DELETE_SESSION, { id: aSessionId }, member.token, hdr);
      expect(bDelete.errors?.length ? true : bDelete.data?.deleteSession === false).toBe(true);
      const bArchive = await gqlError(ARCHIVE_SESSION, { id: aSessionId, archived: true }, member.token, hdr);
      expect(bArchive.message).toBe('Session not found');
      const bTitle = await gqlError(
        UPDATE_SESSION_TITLE,
        { input: { sessionId: aSessionId, title: '越权标题' } },
        member.token,
        hdr,
      );
      expect(bTitle.message).toBe('Session not found');
      const sseRes = await fetch(`${SSE_BASE}/api/session/${aSessionId}/stream`, {
        headers: { Authorization: `Bearer ${member.token}` },
      });
      expect(sseRes.status).toBe(404);

      // A 会话零变化且本人可正常读取
      const aGet = await gql<{ session: Record<string, any> | null }>(GET_SESSION, { id: aSessionId }, admin.token, hdr);
      expect(aGet.session).toMatchObject({ id: aSessionId, status: 'idling', archived: false });
      expect(aGet.session?.title).not.toBe('越权标题');
      const aMsgs = await gql<{ sessionMessages: unknown[] }>(
        GET_SESSION_MESSAGES,
        { sessionId: aSessionId },
        admin.token,
        hdr,
      );
      expect(Array.isArray(aMsgs.sessionMessages)).toBe(true);
    } finally {
      if (botId) await cleanupBotById(botId);
      fake.disconnect();
    }
  });

  it.skipIf(!HAS_MONGO)('API-BOT20: 项目 Bot 云电脑休眠/唤醒失败/全局只读与无悬挂会话 (需 MONGODB_URI)', async () => {
    const user = await createFrontUser();
    const fake = await createFakeBotController(user.token, `bot20-${Date.now()}`);
    const admin = await createFrontUser();
    const dev = await createFrontUser();
    const fixture = await createTeamWorkspaceFixture(admin.token, admin.username);
    await addTeamMember(fixture.tenantId, dev.username, 'developer');
    const globalHdr = { 'x-workspace-id': fixture.globalWorkspaceId };
    const fakeTeam = await createFakeBotController(admin.token, `bot20-team-${Date.now()}`, {
      workspaceIdHeader: fixture.globalWorkspaceId,
    });
    let botNoWake = '';
    let botWake = '';
    let teamBot = '';
    let sessionId = '';
    let hostId = '';
    try {
      const db = await getDb();
      const wdId = await createWorkspace(user.token, fake.base.controllerId, { path: `/tmp/bot20-${Date.now()}` });
      await db.collection('controllers').updateOne(
        { _id: oid(fake.base.controllerId) },
        { $set: { type: 'cloud', status: 'online' } },
      );
      hostId = await seedCloudHost(user, fake.base.controllerId, wdId);
      const slug = `p20-${Date.now().toString(36)}`;
      const createdNoWake = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        {
          input: {
            scope: 'PROJECT',
            slug: `${slug}-nw`,
            name: '休眠不唤醒',
            controllerId: fake.base.controllerId,
            workingDirectoryId: wdId,
            autoWakeCloudHost: false,
            repoWriteAcknowledged: true,
          },
        },
        user.token,
      );
      botNoWake = createdNoWake.createBot.id;
      const createdWake = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        {
          input: {
            scope: 'PROJECT',
            slug: `${slug}-w`,
            name: '唤醒失败',
            controllerId: fake.base.controllerId,
            workingDirectoryId: wdId,
            autoWakeCloudHost: true,
            repoWriteAcknowledged: true,
          },
        },
        user.token,
      );
      botWake = createdWake.createBot.id;

      const opened = await gql<{ openBotSession: { session: Record<string, any> } }>(
        OPEN_BOT_SESSION,
        { botId: botNoWake, forceNew: true },
        user.token,
      );
      sessionId = opened.openBotSession.session.id;

      // 模拟云电脑休眠（夹具白名单）：STOPPED + 规格快照缺失使唤醒确定性快速失败
      await db.collection('controllers').updateOne(
        { _id: oid(fake.base.controllerId) },
        { $set: { status: 'offline' } },
      );
      await db.collection('cloudhosts').updateOne(
        { _id: oid(hostId) },
        {
          $set: {
            status: 'STOPPED',
            everReady: true,
            wakeCount: 0,
            wakeStartedAt: null,
            wakeStorageFrom: null,
            failureReason: null,
            specCpu: null,
            specMemoryGi: null,
            harnessKeys: [],
          },
        },
      );
      const msgsBefore = await db.collection('acpmessages').countDocuments({ sessionId: oid(sessionId) });
      const sendOffline = await gqlError(
        SEND_SESSION_MESSAGE,
        { sessionId, content: 'offline' },
        user.token,
      );
      expect(sendOffline.message).toBe('CONTROLLER_OFFLINE');
      expect(sendOffline.code).toBe('CONTROLLER_OFFLINE');
      expect(await db.collection('acpmessages').countDocuments({ sessionId: oid(sessionId) })).toBe(msgsBefore);

      const sessionsNoWakeBefore = await db.collection('sessions').countDocuments({ botId: oid(botNoWake) });
      const openNoWake = await gql<{ openBotSession: Record<string, any> }>(
        OPEN_BOT_SESSION,
        { botId: botNoWake, forceNew: true },
        user.token,
      );
      expect(openNoWake.openBotSession.errorCode).toBe('CONTROLLER_OFFLINE');
      expect(openNoWake.openBotSession.errorMessage).toBeTruthy();
      expect(openNoWake.openBotSession.session).toBeNull();
      expect(await db.collection('sessions').countDocuments({ botId: oid(botNoWake) })).toBe(sessionsNoWakeBefore);

      const openWakeFail = await gql<{ openBotSession: Record<string, any> }>(
        OPEN_BOT_SESSION,
        { botId: botWake, forceNew: true },
        user.token,
      );
      expect(openWakeFail.openBotSession.errorCode).toBe('CLOUD_HOST_WAKE_FAILED');
      expect(openWakeFail.openBotSession.errorMessage).toBeTruthy();
      expect(openWakeFail.openBotSession.session).toBeNull();
      expect(await db.collection('sessions').countDocuments({ botId: oid(botWake) })).toBe(0);
      expect(await db.collection('cloudhosts').countDocuments({ controllerId: oid(fake.base.controllerId) })).toBe(1);
      const hostAfter = await db.collection('cloudhosts').findOne({ _id: oid(hostId) });
      expect(hostAfter).toMatchObject({
        status: 'FAILED',
        wakeStartedAt: null,
        everReady: true,
      });
      expect(Number(hostAfter?.wakeCount ?? 0)).toBeGreaterThanOrEqual(1);
      expect(String(hostAfter?.failureReason ?? '').length).toBeGreaterThan(0);

      // 恢复 RUNNING/online 后关闭会话 → sendSessionMessage 返回 session is ended
      await db.collection('cloudhosts').updateOne(
        { _id: oid(hostId) },
        { $set: { status: 'RUNNING', failureReason: null } },
      );
      await db.collection('controllers').updateOne(
        { _id: oid(fake.base.controllerId) },
        { $set: { status: 'online' } },
      );
      await gql(CLOSE_SESSION, { id: sessionId }, user.token);
      const endedErr = await gqlError(
        SEND_SESSION_MESSAGE,
        { sessionId, content: 'after ended' },
        user.token,
      );
      expect(endedErr.message).toBe('session is ended');

      // 全局工作区 developer 打开项目 Bot → WORKSPACE_READ_ONLY 且不创建会话
      const teamWdId = await createWorkspace(admin.token, fakeTeam.base.controllerId, {
        path: `/tmp/bot20-team-${Date.now()}`,
        workspaceIdHeader: fixture.globalWorkspaceId,
      });
      const createdTeam = await gql<{ createBot: { id: string } }>(
        CREATE_BOT,
        {
          input: {
            scope: 'PROJECT',
            slug: `p20-team-${Date.now().toString(36)}`,
            name: '全局只读项目 Bot',
            controllerId: fakeTeam.base.controllerId,
            workingDirectoryId: teamWdId,
            repoWriteAcknowledged: true,
          },
        },
        admin.token,
        globalHdr,
      );
      teamBot = createdTeam.createBot.id;
      const teamBefore = await db.collection('sessions').countDocuments({ botId: oid(teamBot) });
      const devOpen = await gql<{ openBotSession: Record<string, any> }>(
        OPEN_BOT_SESSION,
        { botId: teamBot, forceNew: false },
        dev.token,
        globalHdr,
      );
      expect(devOpen.openBotSession.errorCode).toBe('WORKSPACE_READ_ONLY');
      expect(devOpen.openBotSession.session).toBeNull();
      expect(await db.collection('sessions').countDocuments({ botId: oid(teamBot) })).toBe(teamBefore);
    } finally {
      if (botNoWake) await cleanupBotById(botNoWake);
      if (botWake) await cleanupBotById(botWake);
      if (teamBot) await cleanupBotById(teamBot);
      fake.disconnect();
      fakeTeam.disconnect();
      if (HAS_MONGO && hostId) {
        const db = await getDb();
        await db.collection('cloudhosts').deleteMany({ controllerId: oid(fake.base.controllerId) });
      }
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

      const children = await gql<{ repoKnowledgeBaseDocumentChildren: Array<{ kind: string; path: string }> }>(
        REPO_KB_CHILDREN,
        { id: expectedId },
        user.token,
      );
      // 仓库知识库沿用平台文档路径归一语义：去掉 .md 扩展名并以 `/` 开头（如 onboarding.md → /onboarding）
      expect(children.repoKnowledgeBaseDocumentChildren.map((c) => c.path)).toEqual(['/MEMORY', '/SOUL']);
      expect(children.repoKnowledgeBaseDocumentChildren.every((c) => c.kind === 'DOCUMENT')).toBe(true);

      const doc = await gql<{ repoKnowledgeBaseDocument: { content: string } }>(
        REPO_KB_DOCUMENT,
        { id: expectedId, path: '/SOUL' },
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
