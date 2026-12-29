import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Redis from 'ioredis';
import mongoose from 'mongoose';
import {
  HAS_WORKBENCH_ENV,
  QUICK_JUMP_SEARCH,
  assertNoSideEffect,
  assertWorkbenchEnv,
  createFrontUser,
  createFreshController,
  createOfflineController,
  createPlatformKnowledgeBases,
  createSessionOn,
  createWorkbenchTeamFixture,
  createWorkingDirectory,
  createWorkgroup,
  createWorkflowHumanInstance,
  gql,
  gqlError,
  getDb,
  measureP95,
  oid,
  setControllerStatus,
  type FakeController,
  type WorkbenchTeamFixture,
} from './workbench-support.js';

describe.skipIf(!HAS_WORKBENCH_ENV)('quickJumpSearch（API-WB-01 ~ API-WB-10）', () => {
  let team: WorkbenchTeamFixture;
  let fake: FakeController;
  let offlineControllerId = '';
  let workingDirectoryId = '';
  let wdToken = '';
  let controllerToken = '';
  let sessionToken = '';
  let cwdToken = '';
  let worktreeToken = '';
  let branchToken = '';
  let botToken = '';
  let botSoulToken = '';
  let botId = '';
  let otherBotToken = '';
  let workflowNameToken = '';
  let workflowNodeToken = '';
  let groupNameToken = '';
  let groupGoalToken = '';
  let kbDocPath = '';
  let kbDocTitle = '';
  let hiddenDocTitle = '';
  let globalDocTitle = '';
  let bulkToken = '';
  let offlineDirectoryId = '';
  let activeGroupId = '';
  let otherUser: Awaited<ReturnType<typeof createFrontUser>>;
  let sessionId = '';
  let otherWorkspaceControllerId = '';
  let otherWorkspaceSessionId = '';

  const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  beforeAll(async () => {
    assertWorkbenchEnv();
    team = await createWorkbenchTeamFixture();
    const s = suffix();
    controllerToken = `ctrl${s}`;
    wdToken = `wdir${s}`;
    sessionToken = `sess${s}`;
    cwdToken = `cwd${s}`;
    worktreeToken = `wtp${s}`;
    branchToken = `wbr${s}`;
    botToken = `bot${s}`;
    botSoulToken = `soulsecret${s}`;
    otherBotToken = `otherbot${s}`;
    workflowNameToken = `wfname${s}`;
    workflowNodeToken = `wfnode${s}`;
    groupNameToken = `wgname${s}`;
    groupGoalToken = `wggoal${s}`;
    bulkToken = `bulk${s}`;
    otherUser = await createFrontUser();

    // 在线控制器（名称/hostname 含唯一 token）与离线控制器（W1）
    fake = await createFreshController(team.admin, {
      workspaceId: team.workspaceId,
      tag: controllerToken,
    });
    offlineControllerId = await createOfflineController(team.admin, {
      workspaceId: team.workspaceId,
      tag: `off-${controllerToken}`,
    });

    workingDirectoryId = await createWorkingDirectory(team.admin, fake.controllerId, {
      workspaceId: team.workspaceId,
      path: `/tmp/wb-${wdToken}`,
    });
    // 离线控制器下的工作目录（直写控制器文档，查询应被 online 过滤排除）
    const db = await getDb();
    const offlineDir = new mongoose.Types.ObjectId();
    offlineDirectoryId = offlineDir.toString();
    await db.collection('workingdirectories').insertOne({
      _id: offlineDir,
      userId: oid(team.admin.userId),
      tenantId: oid(team.tenantId),
      controllerId: oid(offlineControllerId),
      name: `offline-${wdToken}`,
      path: `/tmp/offline-${wdToken}`,
      isEnabled: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);

    // 会话（普通/归档/节点/Bot 个人归属）
    sessionId = await createSessionOn(team.admin, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      title: `Session ${sessionToken}`,
      cwd: `/tmp/${cwdToken}`,
      worktreePath: `/tmp/${worktreeToken}`,
      worktreeBranch: `branch-${branchToken}`,
    });
    const adminBotDoc = {
      _id: new mongoose.Types.ObjectId(),
      userId: oid(team.admin.userId),
      tenantId: oid(team.tenantId),
      workspaceId: oid(team.workspaceId),
      scope: 'WORKSPACE',
      slug: `bot-${botToken}`,
      name: `Bot ${botToken}`,
      description: `desc ${botToken}`,
      soulMarkdown: botSoulToken,
      memoryMarkdownCache: botSoulToken,
      runtimeMode: 'HOSTED',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    botId = adminBotDoc._id.toString();
    await db.collection('bots').insertOne(adminBotDoc as never);
    // 同工作区另一成员 Bot 会话（不可见）与管理员 Bot 会话（可见）
    await createSessionOn(team.admin, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      title: `Own Bot Session ${sessionToken}`,
      botId,
    });
    const otherBotId = new mongoose.Types.ObjectId().toString();
    await db.collection('bots').insertOne({
      _id: oid(otherBotId),
      userId: oid(team.developer.userId),
      tenantId: oid(team.tenantId),
      workspaceId: oid(team.workspaceId),
      scope: 'WORKSPACE',
      slug: `other-bot-${stop(otherBotToken)}`,
      name: `Other Bot ${otherBotToken}`,
      description: '',
      runtimeMode: 'HOSTED',
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    await createSessionOn(team.developer, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      title: `Other Member Bot Session ${sessionToken}`,
      botId: otherBotId,
    });
    await createSessionOn(team.admin, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      title: `Archived ${sessionToken}`,
      archivedAt: new Date(),
    });
    await createSessionOn(team.admin, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      title: `Workflow Node ${sessionToken}`,
      workflowInstanceId: new mongoose.Types.ObjectId().toString(),
    });
    await createSessionOn(team.admin, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      title: `Workgroup Node ${sessionToken}`,
      workgroupInstanceId: new mongoose.Types.ObjectId().toString(),
    });
    // 其他工作区（W2）会话上下文隔离
    const fakeW2 = await createFreshController(team.admin, {
      workspaceId: team.workspace2Id,
      tag: 'ju-w2',
    });
    otherWorkspaceControllerId = fakeW2.controllerId;
    otherWorkspaceSessionId = await createSessionOn(team.admin, fakeW2.controllerId, null, {
      workspaceId: team.workspace2Id,
      title: `W2 only ${sessionToken}`,
    });
    void otherWorkspaceSessionId;

    // 工作流实例（运行中 / 已完成 / 归档 / 软删）
    const wfRunning = await createWorkflowHumanInstance(team.admin, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      name: `Workflow ${workflowNameToken}`,
      nodes: [
        {
          nodeKey: 'input',
          type: 'HUMAN',
          name: `Node ${workflowNodeToken}`,
          stage: '阶段一',
          dependsOn: [],
          requiresWorktree: false,
        },
        {
          nodeKey: 'exec',
          type: 'AI',
          name: 'AI执行',
          stage: '阶段一',
          prompts: ['执行'],
          artifactTitles: ['结果'],
          dependsOn: ['input'],
          requiresWorktree: false,
          agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
        },
      ],
    });
    await createWorkflowHumanInstance(team.admin, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      name: `Workflow Done ${workflowNameToken}`,
      instancePatch: { finishedAt: new Date() },
    });
    await createWorkflowHumanInstance(team.admin, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      name: `Workflow Archived ${workflowNameToken}`,
      instancePatch: { archivedAt: new Date() },
    });
    await createWorkflowHumanInstance(team.admin, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      name: `Workflow Deleted ${workflowNameToken}`,
      instancePatch: { deletedAt: new Date() },
    });
    void wfRunning;

    // 工作组（活跃 / 归档 / 软删）
    const hdr = { 'x-workspace-id': team.workspaceId };
    const activeGroup = await createWorkgroup(
      team.admin.token,
      {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workingDirectoryId,
        name: `Group ${groupNameToken}`,
        goal: `Goal ${groupGoalToken}`,
        worktreeMode: 'NONE',
      },
      hdr,
    );
    activeGroupId = activeGroup.id;
    const archivedGroup = await createWorkgroup(
      team.admin.token,
      {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workingDirectoryId,
        name: `Group Archived ${groupNameToken}`,
        goal: 'x',
        worktreeMode: 'NONE',
      },
      hdr,
    );
    await gql(
      `mutation Archive($id: ID!) { archiveWorkgroup(id: $id, destroyWorktrees: false) { id status } }`,
      { id: archivedGroup.id },
      team.admin.token,
      hdr,
    );
    const deletedGroup = await createWorkgroup(
      team.admin.token,
      {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workingDirectoryId,
        name: `Group Deleted ${groupNameToken}`,
        goal: 'x',
        worktreeMode: 'NONE',
      },
      hdr,
    );
    await setWorkgroupDeleted(deletedGroup.id);
    void activeGroup;

    // 知识库（可见平台库 / NONE 不可见 / 全局库）
    const kb = await createPlatformKnowledgeBases(team.admin, team.workspaceId, {
      permissionMode: 'READ_ONLY',
      globalWorkspaceId: team.globalWorkspaceId,
    });
    kbDocPath = kb.visibleDocPath;
    kbDocTitle = kb.visibleDocTitle;
    hiddenDocTitle = kb.hiddenDocTitle!;
    globalDocTitle = kb.globalDocTitle!;
    void s;

    // 批量同 token 会话（截断与性能）
    await db.collection('sessions').insertMany(
      Array.from({ length: 35 }, (_, index) => {
        const id = new mongoose.Types.ObjectId();
        return {
          _id: id,
          userId: oid(team.admin.userId),
          tenantId: oid(team.tenantId),
          workspaceId: oid(team.workspaceId),
          runtimeKind: 'ACP_CONTROLLER',
          controllerId: oid(fake.controllerId),
          controllerName: 'wb-fake-controller',
          acpServerType: 'opencode',
          status: 'idling',
          title: `Bulk ${bulkToken} ${index}`,
          cwd: '/tmp/wb-bulk',
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      }) as never,
    );
  }, 120_000);

  afterAll(() => {
    fake?.disconnect();
  });

  async function search(token: string | undefined, query: string, limit?: number, workspaceId?: string): Promise<any> {
    const headers = workspaceId ? { 'x-workspace-id': workspaceId } : undefined;
    if (!token) {
      const res = await fetch(process.env.API_URL ?? 'http://localhost:10001/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: QUICK_JUMP_SEARCH, variables: { query, limit } }),
      });
      return res.json() as Promise<Record<string, any>>;
    }
    return (await token)
      ? (await import('./workbench-support.js')).gqlRaw(QUICK_JUMP_SEARCH, { query, limit }, token, headers)
      : Promise.resolve({});
  }

  it('API-WB-01 鉴权与入参边界', async () => {
    const anon = await search(undefined, 'x');
    expect(anon.errors?.[0]?.message).toBe('Not authenticated');
    expect(anon.data).toBeFalsy();

    for (const query of ['', '   ']) {
      const empty = await gql<{ quickJumpSearch: any }>(
        QUICK_JUMP_SEARCH,
        { query },
        team.admin.token,
        { 'x-workspace-id': team.workspaceId },
      );
      expect(empty.quickJumpSearch).toEqual({ items: [], truncated: false, partial: false });
    }

    const tooLong = await gqlError(
      QUICK_JUMP_SEARCH,
      { query: 'a'.repeat(101) },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(tooLong.code).toBe('BAD_USER_INPUT');
    for (const limit of [0, 51]) {
      const invalid = await gqlError(
        QUICK_JUMP_SEARCH,
        { query: 'x', limit },
        team.admin.token,
        { 'x-workspace-id': team.workspaceId },
      );
      expect(invalid.code).toBe('BAD_USER_INPUT');
    }
    for (const limit of [undefined, 1, 50]) {
      const res = await gql<{ quickJumpSearch: any }>(
        QUICK_JUMP_SEARCH,
        limit === undefined ? { query: sessionToken } : { query: sessionToken, limit },
        team.admin.token,
        { 'x-workspace-id': team.workspaceId },
      );
      expect(res.quickJumpSearch.items.length).toBeLessThanOrEqual(limit ?? 20);
      expect(res.quickJumpSearch.partial).toBe(false);
    }
    const invalidJwt = await gqlError(QUICK_JUMP_SEARCH, { query: 'x' }, 'invalid.jwt.token', {
      'x-workspace-id': team.workspaceId,
    });
    expect(invalidJwt.message).toBe('Not authenticated');
  });

  it('API-WB-02 SESSION 可见性、排除、Bot 个人归属与字段匹配', async () => {
    const query = async (token: string, q: string, workspaceId: string | null = team.workspaceId) =>
      (await gql<{ quickJumpSearch: any }>(
        QUICK_JUMP_SEARCH,
        { query: q, limit: 50 },
        token,
        workspaceId ? { 'x-workspace-id': workspaceId } : undefined,
      )).quickJumpSearch;

    const res = await query(team.admin.token, sessionToken);
    const sessions = res.items.filter((item: any) => item.kind === 'SESSION');
    expect(sessions.some((item: any) => item.id === sessionId)).toBe(true);
    expect(sessions.some((item: any) => item.title.includes('Archived'))).toBe(false);
    expect(sessions.some((item: any) => item.title.includes('Workflow Node'))).toBe(false);
    expect(sessions.some((item: any) => item.title.includes('Workgroup Node'))).toBe(false);
    expect(sessions.some((item: any) => item.title.includes('Other Member Bot Session'))).toBe(false);
    expect(sessions.some((item: any) => item.title.includes('Own Bot Session'))).toBe(true);

    const normal = sessions.find((item: any) => item.id === sessionId)!;
    expect(normal).toMatchObject({
      kind: 'SESSION',
      title: `Session ${sessionToken}`,
      route: `/sessions/${sessionId}`,
      workspaceId: team.workspaceId,
    });
    expect(typeof normal.updatedAt).toBe('string');

    for (const token of [cwdToken, worktreeToken, branchToken]) {
      const matched = await query(team.admin.token, token);
      expect(matched.items.some((item: any) => item.id === sessionId && item.kind === 'SESSION')).toBe(
        true,
      );
    }

    // 另一租户用户（无团队工作区头，走个人默认工作区）零泄露
    const other = await query(otherUser.token, sessionToken, null);
    expect(other.items).toHaveLength(0);
    expect(JSON.stringify(other)).not.toContain(sessionToken);
  });

  it('API-WB-03 BOT 可见性、匹配范围（不搜人设/记忆）与硬删除', async () => {
    const ok = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: botToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const botItem = ok.quickJumpSearch.items.find((item: any) => item.kind === 'BOT');
    expect(botItem).toMatchObject({
      id: botId,
      kind: 'BOT',
      title: `Bot ${botToken}`,
      route: `/bots/${botId}`,
      workspaceId: team.workspaceId,
    });
    expect(botItem.subtitle).toContain('WORKSPACE');

    const soul = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: botSoulToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(soul.quickJumpSearch.items).toHaveLength(0);

    const other = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: otherBotToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    // 同工作区他人 Bot 可见于 BOT 来源（BOT 是工作区资源；与 SESSION Bot 个人归属不同）
    expect(other.quickJumpSearch.items.every((item: any) => item.kind !== 'SESSION')).toBe(true);

    // 其他工作区 Bot 零出现；切到对应工作区后才可见（workspace-scope 隔离）
    const db = await getDb();
    const crossWsToken = `w2bot${Date.now().toString(36)}`;
    const crossWsBotId = new mongoose.Types.ObjectId();
    await db.collection('bots').insertOne({
      _id: crossWsBotId,
      userId: oid(team.admin.userId),
      tenantId: oid(team.tenantId),
      workspaceId: oid(team.workspace2Id),
      scope: 'WORKSPACE',
      slug: `w2-bot-${crossWsToken}`,
      name: `W2 Bot ${crossWsToken}`,
      description: crossWsToken,
      runtimeMode: 'HOSTED',
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);
    const crossInW1 = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: crossWsToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(crossInW1.quickJumpSearch.items).toHaveLength(0);
    const crossInW2 = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: crossWsToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspace2Id },
    );
    expect(crossInW2.quickJumpSearch.items.some((item: any) => item.id === crossWsBotId.toString())).toBe(
      true,
    );

    await db.collection('bots').deleteOne({ _id: oid(botId) });
    const after = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: botToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(after.quickJumpSearch.items.some((item: any) => item.id === botId)).toBe(false);
  });

  it('API-WB-04 CONTROLLER 与 WORKING_DIRECTORY 在线可见性', async () => {
    const ctrl = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: controllerToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const controller = ctrl.quickJumpSearch.items.find((item: any) => item.kind === 'CONTROLLER');
    expect(controller).toMatchObject({
      id: fake.controllerId,
      kind: 'CONTROLLER',
      route: `/settings?controllerId=${fake.controllerId}`,
      workspaceId: team.workspaceId,
    });
    expect(controller.subtitle).toContain('在线');
    // 离线控制器同样带 controllerToken（名称/hostname），验证 status==='online' 过滤真实生效
    expect(ctrl.quickJumpSearch.items.some((item: any) => item.id === offlineControllerId)).toBe(false);

    const wd = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: wdToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const directory = wd.quickJumpSearch.items.find((item: any) => item.kind === 'WORKING_DIRECTORY');
    expect(directory).toMatchObject({
      id: workingDirectoryId,
      kind: 'WORKING_DIRECTORY',
      route: `/sessions?workingDirectoryId=${workingDirectoryId}`,
      workspaceId: team.workspaceId,
    });
    expect(directory.subtitle).toContain(controllerToken);
    expect(directory.subtitle).toContain(`/tmp/wb-${wdToken}`);
    // 离线控制器下同名 token 目录被过滤（非空转断言）
    expect(wd.quickJumpSearch.items.some((item: any) => item.id === offlineDirectoryId)).toBe(false);
  });

  it('API-WB-05 WORKFLOW_INSTANCE 与 WORKGROUP 活跃筛选', async () => {
    const wf = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: workflowNameToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const instances = wf.quickJumpSearch.items.filter((item: any) => item.kind === 'WORKFLOW_INSTANCE');
    expect(instances).toHaveLength(1);
    expect(instances[0]).toMatchObject({
      kind: 'WORKFLOW_INSTANCE',
      title: `Workflow ${workflowNameToken}`,
      route: `/workflows/${instances[0].id}`,
      workspaceId: team.workspaceId,
    });
    expect(instances[0].subtitle).toContain(workflowNodeToken);

    const wfNode = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: workflowNodeToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(wfNode.quickJumpSearch.items.some((item: any) => item.kind === 'WORKFLOW_INSTANCE')).toBe(
      true,
    );

    // 三个组名称均含 groupNameToken：验证归档/软删组被过滤，仅活跃组返回
    const groupByName = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: groupNameToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const groupsByName = groupByName.quickJumpSearch.items.filter((item: any) => item.kind === 'WORKGROUP');
    expect(groupsByName).toHaveLength(1);
    expect(groupsByName[0]).toMatchObject({
      id: activeGroupId,
      kind: 'WORKGROUP',
      title: `Group ${groupNameToken}`,
      route: `/workgroups/${activeGroupId}`,
      workspaceId: team.workspaceId,
    });
    expect(groupsByName[0].subtitle).toContain('名成员');

    // goal 字段匹配断言
    const groupByGoal = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: groupGoalToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const groupsByGoal = groupByGoal.quickJumpSearch.items.filter((item: any) => item.kind === 'WORKGROUP');
    expect(groupsByGoal).toHaveLength(1);
    expect(groupsByGoal[0].id).toBe(activeGroupId);
  });

  it('API-WB-06 KNOWLEDGE_BASE_DOCUMENT 可见集、隐藏库与路由编码', async () => {
    const docSuffix = kbDocTitle.replace(/^WB-LOGIN-/, '');
    const adminRes = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: kbDocTitle, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const doc = adminRes.quickJumpSearch.items.find(
      (item: any) => item.kind === 'KNOWLEDGE_BASE_DOCUMENT',
    );
    expect(doc).toBeTruthy();
    expect(doc).toMatchObject({
      kind: 'KNOWLEDGE_BASE_DOCUMENT',
      title: kbDocTitle,
      route: `/knowledge-bases/${doc.id.split(':')[0]}/docs/${encodeURIComponent('中文 文档')}/wb-login.md`,
      workspaceId: team.workspaceId,
    });
    expect(doc.id).toContain(kbDocPath);
    expect(doc.subtitle).toContain(kbDocPath);
    expect(JSON.stringify(adminRes)).not.toContain('WB_DOC_BODY_');

    // 可检索字段覆盖：path / description / tags 中的文档 token 均命中（仅 title 之外的字段）
    for (const query of [
      'wb-login.md',
      `WB-DESC-${docSuffix}`,
      `wb-tag-${docSuffix}`,
    ]) {
      const res = await gql<{ quickJumpSearch: any }>(
        QUICK_JUMP_SEARCH,
        { query, limit: 50 },
        team.admin.token,
        { 'x-workspace-id': team.workspaceId },
      );
      expect(
        res.quickJumpSearch.items.some(
          (item: any) => item.kind === 'KNOWLEDGE_BASE_DOCUMENT' && item.title === kbDocTitle,
        ),
        `query ${query} should match platform doc`,
      ).toBe(true);
    }

    // developer 在普通工作区（READ_ONLY）：可见 platform doc，但 NONE 隐藏库文档不可见
    const devRes = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: kbDocTitle, limit: 50 },
      team.developer.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(devRes.quickJumpSearch.items.some((item: any) => item.kind === 'KNOWLEDGE_BASE_DOCUMENT')).toBe(
      true,
    );
    // hidden 正反向均查询文档 title token（hiddenDocTitle），不依赖 KB 名称
    const devHidden = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: hiddenDocTitle, limit: 50 },
      team.developer.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(devHidden.quickJumpSearch.items).toHaveLength(0);
    const adminHidden = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: hiddenDocTitle, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(
      adminHidden.quickJumpSearch.items.some(
        (item: any) => item.kind === 'KNOWLEDGE_BASE_DOCUMENT' && item.title === hiddenDocTitle,
      ),
    ).toBe(true);
    // 全局工作区可见库对普通工作区 developer 可见（查询全局文档 title token）
    const devGlobal = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: globalDocTitle, limit: 50 },
      team.developer.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(
      devGlobal.quickJumpSearch.items.some(
        (item: any) => item.kind === 'KNOWLEDGE_BASE_DOCUMENT' && item.title === globalDocTitle,
      ),
    ).toBe(true);
    // 仓库只读知识库对照：写入真实 repoKnowledgeBases Redis 缓存夹具并确认列表可见，
    // 但 quickJumpSearch 不触发仓库扫描、不返回仓库文档
    const redis = new Redis(process.env.REDIS_URL!, {
      ...(process.env.REDIS_URL!.startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
      retryStrategy: () => null,
    });
    const repoCacheKey = `repo-knowledge-bases:wd:${workingDirectoryId}`;
    try {
      const repoKbId = `repo:${workingDirectoryId}:docs:${encodeURIComponent('docs/knowledges')}`;
      await redis.set(
        repoCacheKey,
        JSON.stringify({
          workspaceId: workingDirectoryId,
          controllerId: fake.controllerId,
          controllerName: controllerToken,
          cloudHostId: fake.controllerId,
          cloudHostName: controllerToken,
          knowledgeBases: [
            {
              id: repoKbId,
              name: 'repo-only-token',
              description: 'repo-only-token',
              source: 'DOCS',
              folder: 'docs/knowledges',
              workingDirectoryId,
              workspaceId: workingDirectoryId,
              controllerId: fake.controllerId,
              controllerName: controllerToken,
              cloudHostId: fake.controllerId,
              cloudHostName: controllerToken,
              valid: true,
              errors: [],
              documentCount: 1,
              truncated: false,
              documents: [
                {
                  path: '/repo-only.md',
                  title: 'repo-only-token',
                  tags: [],
                  description: 'repo-only-token',
                  content: 'repo-only-token',
                },
              ],
              errorDocuments: [],
            },
          ],
        }),
        'EX',
        300,
      );
      const repoList = await gql<{ repoKnowledgeBases: Array<Record<string, any>> }>(
        `query RepoKbs($wd: ID!) { repoKnowledgeBases(workingDirectoryId: $wd) { id name source documentCount } }`,
        { wd: workingDirectoryId },
        team.admin.token,
        { 'x-workspace-id': team.workspaceId },
      );
      expect(repoList.repoKnowledgeBases.some((item) => item.name === 'repo-only-token')).toBe(true);
      const repo = await gql<{ quickJumpSearch: any }>(
        QUICK_JUMP_SEARCH,
        { query: 'repo-only-token', limit: 50 },
        team.admin.token,
        { 'x-workspace-id': team.workspaceId },
      );
      expect(repo.quickJumpSearch.items).toHaveLength(0);
    } finally {
      await redis.del(repoCacheKey).catch(() => undefined);
      await redis.quit().catch(() => undefined);
    }

    // 其他普通工作区的平台知识库文档零出现
    const otherWsToken = `wb-other-ws-${docSuffix}`;
    const otherKb = await gql<{ createKnowledgeBase: any }>(
      `mutation CreateKb($name: String!) { createKnowledgeBase(name: $name) { id } }`,
      { name: `WB-KB-OTHER-WS-${docSuffix}` },
      team.admin.token,
      { 'x-workspace-id': team.workspace2Id },
    );
    await gql(
      `mutation CreateDoc($kb: ID!, $path: String!, $input: KnowledgeBaseDocumentInput!) {
        createKnowledgeBaseDocument(knowledgeBaseId: $kb, path: $path, input: $input) { path }
      }`,
      {
        kb: otherKb.createKnowledgeBase.id,
        path: `/docs/other-${docSuffix}.md`,
        input: { title: otherWsToken, tags: [], description: otherWsToken, content: `WB_DOC_BODY_${docSuffix}` },
      },
      team.admin.token,
      { 'x-workspace-id': team.workspace2Id },
    );
    const otherWsRes = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: otherWsToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(otherWsRes.quickJumpSearch.items).toHaveLength(0);
    expect(JSON.stringify(otherWsRes)).not.toContain(otherWsToken);

    // 已删除文档（硬删除）与已删除知识库零出现（删除前先做正命中确认非空转）
    const deletedDocToken = `wb-deleted-doc-${docSuffix}`;
    const delDocKb = await gql<{ createKnowledgeBase: any }>(
      `mutation CreateKb($name: String!) { createKnowledgeBase(name: $name) { id } }`,
      { name: `WB-KB-DEL-DOC-${docSuffix}` },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const delDocPath = `/docs/deleted-${docSuffix}.md`;
    await gql(
      `mutation CreateDoc($kb: ID!, $path: String!, $input: KnowledgeBaseDocumentInput!) {
        createKnowledgeBaseDocument(knowledgeBaseId: $kb, path: $path, input: $input) { path }
      }`,
      {
        kb: delDocKb.createKnowledgeBase.id,
        path: delDocPath,
        input: { title: deletedDocToken, tags: [], description: deletedDocToken, content: `WB_DOC_BODY_${docSuffix}` },
      },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const beforeDelDoc = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: deletedDocToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(
      beforeDelDoc.quickJumpSearch.items.some((item: any) => item.title === deletedDocToken),
    ).toBe(true);
    await gql(
      `mutation DelDoc($kb: ID!, $path: String!) { deleteKnowledgeBaseDocument(knowledgeBaseId: $kb, path: $path) }`,
      { kb: delDocKb.createKnowledgeBase.id, path: delDocPath },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const afterDelDoc = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: deletedDocToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(afterDelDoc.quickJumpSearch.items).toHaveLength(0);

    const deletedKbToken = `wb-deleted-kb-${docSuffix}`;
    const delKb = await gql<{ createKnowledgeBase: any }>(
      `mutation CreateKb($name: String!) { createKnowledgeBase(name: $name) { id } }`,
      { name: `WB-KB-DEL-${docSuffix}` },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    await gql(
      `mutation CreateDoc($kb: ID!, $path: String!, $input: KnowledgeBaseDocumentInput!) {
        createKnowledgeBaseDocument(knowledgeBaseId: $kb, path: $path, input: $input) { path }
      }`,
      {
        kb: delKb.createKnowledgeBase.id,
        path: `/docs/deleted-kb-${docSuffix}.md`,
        input: { title: deletedKbToken, tags: [], description: deletedKbToken, content: `WB_DOC_BODY_${docSuffix}` },
      },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const beforeDelKb = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: deletedKbToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(beforeDelKb.quickJumpSearch.items.some((item: any) => item.title === deletedKbToken)).toBe(
      true,
    );
    await gql(
      `mutation DelKb($id: ID!) { deleteKnowledgeBase(id: $id) }`,
      { id: delKb.createKnowledgeBase.id },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const afterDelKb = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: deletedKbToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(afterDelKb.quickJumpSearch.items).toHaveLength(0);
  });

  it('API-WB-07 归一化/多 token/特殊字符与稳定排序', async () => {
    const upper = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: sessionToken.toUpperCase(), limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(upper.quickJumpSearch.items.some((item: any) => item.id === sessionId)).toBe(true);

    const fullwidth = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: 'ＢＵＬＫ', limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(fullwidth.quickJumpSearch.items.length).toBeGreaterThan(0);

    const multi = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: `Session ${sessionToken}`, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(multi.quickJumpSearch.items.some((item: any) => item.id === sessionId)).toBe(true);
    const missing = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: `Session ${sessionToken} nonexistenttoken`, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(missing.quickJumpSearch.items).toHaveLength(0);

    const special = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: '.*', limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(special.quickJumpSearch.items).toHaveLength(0);

    const first = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: bulkToken, limit: 20 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    const second = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: bulkToken, limit: 20 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(first.quickJumpSearch.items.map((i: any) => `${i.kind}:${i.id}`)).toEqual(
      second.quickJumpSearch.items.map((i: any) => `${i.kind}:${i.id}`),
    );
  });

  it('API-WB-08 候选上限、limit 与 truncated', async () => {
    const limited = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: bulkToken, limit: 2 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(limited.quickJumpSearch.items).toHaveLength(2);
    expect(limited.quickJumpSearch.truncated).toBe(true);
    expect(limited.quickJumpSearch.partial).toBe(false);

    const capped = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: bulkToken, limit: 10 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(capped.quickJumpSearch.items).toHaveLength(10);
    expect(capped.quickJumpSearch.truncated).toBe(true);

    const all = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: bulkToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(all.quickJumpSearch.items).toHaveLength(35);
    expect(all.quickJumpSearch.truncated).toBe(false);

    const none = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: 'no-such-entity-xyz', limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(none.quickJumpSearch).toEqual({ items: [], truncated: false, partial: false });
  });

  it('API-WB-09 跨工作区/跨租户零泄露与 route/workspaceId', async () => {
    const inW2 = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: sessionToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspace2Id },
    );
    expect(inW2.quickJumpSearch.items.every((item: any) => item.id !== sessionId)).toBe(true);
    const otherTenant = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: sessionToken, limit: 50 },
      otherUser.token,
    );
    expect(otherTenant.quickJumpSearch.items).toHaveLength(0);

    const back = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: sessionToken, limit: 50 },
      team.admin.token,
      { 'x-workspace-id': team.workspaceId },
    );
    for (const item of back.quickJumpSearch.items) {
      expect(item.workspaceId).toBe(team.workspaceId);
      expect(item.route.startsWith('/')).toBe(true);
      expect(item.route).not.toMatch(/https?:|javascript:|^\/\//);
    }

    const devGlobal = await gql<{ quickJumpSearch: any }>(
      QUICK_JUMP_SEARCH,
      { query: sessionToken, limit: 50 },
      team.developer.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(devGlobal.quickJumpSearch.items.some((item: any) => item.id === sessionId)).toBe(false);
    expect(devGlobal.quickJumpSearch.items.every((item: any) => item.workspaceId === team.globalWorkspaceId)).toBe(
      true,
    );

    // 跨工作区（W2）/跨租户对全部 W1 实体来源零泄露
    for (const token of [
      controllerToken,
      wdToken,
      workflowNameToken,
      groupNameToken,
      kbDocTitle,
      botSoulToken,
    ]) {
      const w2 = await gql<{ quickJumpSearch: any }>(
        QUICK_JUMP_SEARCH,
        { query: token, limit: 50 },
        team.admin.token,
        { 'x-workspace-id': team.workspace2Id },
      );
      expect(w2.quickJumpSearch.items, `W2 不应返回 W1 token ${token}`).toHaveLength(0);
      const otherTenant = await gql<{ quickJumpSearch: any }>(
        QUICK_JUMP_SEARCH,
        { query: token, limit: 50 },
        otherUser.token,
      );
      expect(otherTenant.quickJumpSearch.items, `其他租户不应返回 token ${token}`).toHaveLength(0);
      expect(JSON.stringify(otherTenant)).not.toContain(token);
    }
  });

  it('API-WB-10 端到端检索性能预算与 p95 ≤ 200ms（只读零副作用）', async () => {
    const db = await getDb();
    const counters = async () => ({
      sessions: await db.collection('sessions').countDocuments({ workspaceId: oid(team.workspaceId) }),
      outbox: await db.collection('notificationoutbox').countDocuments({}),
    });
    const metrics = await assertNoSideEffect(async () => {
      let calls = 0;
      const measured = await measureP95(async () => {
        const res = await gql<{ quickJumpSearch: any }>(
          QUICK_JUMP_SEARCH,
          { query: bulkToken, limit: 20 },
          team.admin.token,
          { 'x-workspace-id': team.workspaceId },
        );
        expect(res.quickJumpSearch.partial).toBe(false);
        expect(res.quickJumpSearch.items.length).toBeGreaterThan(0);
        calls += 1;
        return 0;
      }, 20);
      return { measured, calls };
    }, counters);
    expect(metrics.after).toEqual(metrics.before);
    expect(metrics.result.measured.p95).toBeLessThanOrEqual(200);
  });
});

function stop(value: string): string {
  return value.replace(/[^a-z0-9-]/gi, '-').toLowerCase();
}

async function setWorkgroupDeleted(groupId: string): Promise<void> {
  const db = await getDb();
  await db.collection('workgroups').updateOne(
    { _id: oid(groupId) },
    { $set: { deletedAt: new Date() } },
  );
}
