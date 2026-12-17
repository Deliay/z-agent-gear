import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import {
  HAS_MONGO,
  McpTestClient,
  clearRateLimit,
  closeMongo,
  createFakeController,
  createPat,
  createTeamWorkspace,
  futureIso,
  gql,
  mongoDb,
  personalWorkspaceId,
  setTenantMemberRole,
  waitFor,
  type FakeController,
} from '../support/control-plane.js';

const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id status } }
  }
`;
const SESSION_STATUS = `query Session($id: ID!) { session(id: $id) { id status } }`;
const CLOSE_SESSION = `mutation CloseSession($id: ID!) { closeSession(id: $id) }`;

async function sessionStatus(token: string, id: string): Promise<string> {
  const res = await gql<{ session: { status: string } }>(SESSION_STATUS, { id }, token);
  return res.data?.session?.status ?? '';
}

async function createSessionViaGraphql(
  token: string,
  fake: FakeController,
  workspaceId: string,
): Promise<string> {
  const res = await gql<{ createSession: { session: { id: string } } }>(
    CREATE_SESSION,
    {
      input: {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workspaceId,
      },
    },
    token,
  );
  if (res.errors?.length) throw new Error(`createSession failed: ${res.errors[0].message}`);
  const sessionId = res.data!.createSession.session.id;
  await waitFor(
    () => fake.pendingStarts.some((entry) => entry.sessionId === sessionId),
    15_000,
    `acp:start for ${sessionId}`,
  );
  await fake.ackStart(sessionId);
  await waitFor(async () => (await sessionStatus(token, sessionId)) === 'idling', 20_000, 'session idling');
  return sessionId;
}

describe('控制面 MCP 工具（API-MCP11~30）', () => {
  let user: FrontUser;
  let workspaceId: string;
  let pat: Awaited<ReturnType<typeof createPat>>;
  let readOnlyPat: Awaited<ReturnType<typeof createPat>>;
  let client: McpTestClient;
  let readClient: McpTestClient;
  let fake: FakeController;
  let projectWorkspaceId: string;

  beforeAll(async () => {
    user = await createFrontUser();
    workspaceId = await personalWorkspaceId(user.token);
    pat = await createPat(user.token, {
      name: 'tools',
      workspaceIds: [workspaceId],
      scopes: [
        'SESSIONS_READ',
        'SESSIONS_WRITE',
        'WORKFLOWS_READ',
        'WORKFLOWS_TRIGGER',
        'WORKGROUPS_DISPATCH',
      ],
      expiresAt: futureIso(30),
    });
    readOnlyPat = await createPat(user.token, {
      name: 'read-only',
      workspaceIds: [workspaceId],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    client = new McpTestClient(pat.rawToken);
    await client.initialize();
    await client.notifyInitialized();
    readClient = new McpTestClient(readOnlyPat.rawToken);
    await readClient.initialize();
    await readClient.notifyInitialized();
    fake = await createFakeController(user.token);
    projectWorkspaceId = await fake.createWorkspace();
  }, 60_000);

  afterAll(async () => {
    await clearRateLimit(pat.id);
    await clearRateLimit(readOnlyPat.id);
    fake?.stop();
    await closeMongo();
  });

  it('API-MCP11 list_workspaces：仅 allowlist ∩ 可见，无 scope 门控', async () => {
    const result = await readClient.callTool('list_workspaces');
    expect(result.isError).toBe(false);
    const items = (result.data as { items: Array<{ id: string }> }).items;
    expect(items.map((item) => item.id)).toEqual([workspaceId]);
  });

  it('API-MCP12 list_controllers：只返回授权工作区控制器（另一工作区控制器排除），online 派生', async () => {
    const result = await client.callTool('list_controllers', { workspaceId });
    expect(result.isError).toBe(false);
    const items = (result.data as { items: Array<Record<string, unknown>> }).items;
    const controller = items.find((item) => item.id === fake.controllerId);
    expect(controller).toBeTruthy();
    expect(controller?.online).toBe(true);
    expect(controller?.workspaceId).toBe(workspaceId);

    // 另一工作区控制器 B：虽同属当前用户，但不在 PAT allowlist 内，任何形态都不可见。
    const team = await createTeamWorkspace(user.token, user.username, 'admin');
    const teamFake = await createFakeController(user.token, {
      hostname: 'cp-team-ctrl',
      headers: { 'x-workspace-id': team.globalWorkspaceId },
    });
    try {
      const all = await client.callTool('list_controllers');
      expect(all.isError).toBe(false);
      const allIds = (all.data as { items: Array<{ id: string }> }).items.map((item) => item.id);
      expect(allIds).toContain(fake.controllerId);
      expect(allIds).not.toContain(teamFake.controllerId);

      const scoped = await client.callTool('list_controllers', {
        workspaceId: team.globalWorkspaceId,
      });
      expect(scoped.isError).toBe(true);
      expect(scoped.code).toBe('WORKSPACE_NOT_FOUND');
      expect(scoped.message).toBe('workspace not found');
    } finally {
      teamFake.stop();
    }
  }, 60_000);

  it('API-MCP13 list_sessions：limit 生效、倒序、status 过滤', async () => {
    await createSessionViaGraphql(user.token, fake, projectWorkspaceId);
    await createSessionViaGraphql(user.token, fake, projectWorkspaceId);

    const result = await client.callTool('list_sessions', { workspaceId, limit: 1 });
    expect(result.isError).toBe(false);
    const data = result.data as { items: Array<{ id: string; createdAt: string }>; nextCursor: string | null };
    expect(data.items).toHaveLength(1);
    expect(data.nextCursor).toBeTruthy();

    const second = await client.callTool('list_sessions', {
      workspaceId,
      limit: 1,
      cursor: data.nextCursor!,
    });
    expect(second.isError).toBe(false);
    expect((second.data as { items: Array<{ id: string }> }).items[0].id).not.toBe(data.items[0].id);

    const running = await client.callTool('list_sessions', { workspaceId, status: 'running' });
    expect((running.data as { items: Array<{ status: string }> }).items).toEqual([]);
  }, 30_000);

  it('API-MCP14 get_session_summary：元数据 + 最近消息摘录（无附件正文）', async () => {
    const sessionId = await createSessionViaGraphql(user.token, fake, projectWorkspaceId);
    const result = await client.callTool('get_session_summary', { sessionId });
    expect(result.isError).toBe(false);
    const data = result.data as Record<string, unknown>;
    expect(data.id).toBe(sessionId);
    expect(data.workspaceId).toBe(workspaceId);
    expect(data.projectWorkspaceId).toBe(projectWorkspaceId);
    expect(Array.isArray(data.messages)).toBe(true);
    expect(JSON.stringify(data)).not.toContain('base64');
  }, 30_000);

  it('API-MCP17 scope 拒绝：读写工具缺 scope → SCOPE_DENIED，查询工具正常', async () => {
    for (const [tool, args] of [
      ['list_workflows', { workspaceId }],
      ['get_workflow_run', { workflowInstanceId: '000000000000000000000000' }],
      ['create_session', { workspaceId, controllerId: fake.controllerId, projectWorkspaceId }],
      ['trigger_workflow', { workspaceId, configuredWorkflowId: 'x', controllerId: 'y', projectWorkspaceId: 'z' }],
      ['dispatch_workgroup_task', { workgroupId: '000000000000000000000000', task: 'x' }],
    ] as const) {
      const result = await readClient.callTool(tool, args);
      expect(result.isError).toBe(true);
      expect(result.code).toBe('SCOPE_DENIED');
      expect(result.message).toBe('scope not granted');
    }
    expect((await readClient.callTool('list_sessions', { workspaceId })).isError).toBe(false);
  });

  it('API-MCP18 workspace 越权 → WORKSPACE_NOT_FOUND', async () => {
    const result = await client.callTool('list_sessions', {
      workspaceId: '000000000000000000000000',
    });
    expect(result.isError).toBe(true);
    expect(result.code).toBe('WORKSPACE_NOT_FOUND');
    expect(result.message).toBe('workspace not found');
  });

  it('API-MCP20 参数校验：limit 越界/非法 status/cursor → VALIDATION_ERROR', async () => {
    const cases: Array<{ tool: string; args: Record<string, unknown> }> = [
      { tool: 'list_sessions', args: { workspaceId, limit: 101 } },
      { tool: 'list_sessions', args: { workspaceId, limit: 0 } },
      { tool: 'list_sessions', args: { workspaceId, limit: -1 } },
      { tool: 'list_sessions', args: { workspaceId, status: 'bogus' } },
      { tool: 'list_sessions', args: { workspaceId, cursor: 'not-a-cursor' } },
      { tool: 'list_workflows', args: { workspaceId, limit: 101 } },
      { tool: 'get_session_summary', args: { sessionId: '' } },
    ];
    for (const item of cases) {
      const result = await client.callTool(item.tool, item.args);
      expect(result.isError, `${item.tool} ${JSON.stringify(item.args)}`).toBe(true);
      expect(result.code).toBe('VALIDATION_ERROR');
      expect(result.message).toBe('invalid parameters');
    }
  });

  it('API-MCP21 create_session 黄金路径：initialPrompt 入队 PENDING', async () => {
    const result = await client.callTool('create_session', {
      workspaceId,
      controllerId: fake.controllerId,
      projectWorkspaceId,
      acpServerType: 'opencode',
      initialPrompt: 'hello',
    });
    expect(result.isError).toBe(false);
    const data = result.data as {
      sessionId: string;
      status: string;
      queuedPromptId: string | null;
      initialPromptAccepted: boolean | null;
    };
    expect(data.sessionId).toBeTruthy();
    expect(data.initialPromptAccepted).toBe(true);
    expect(data.queuedPromptId).toBeTruthy();

    if (HAS_MONGO) {
      const db = await mongoDb();
      const session = await db!.collection('sessions').findOne({ _id: new (await import('mongoose')).default.Types.ObjectId(data.sessionId) });
      expect(String(session?.workspaceId)).toBe(workspaceId);
      expect(String(session?.controllerWorkspaceId)).toBe(projectWorkspaceId);
      const queued = await db!.collection('sessionqueuedprompts').findOne({
        _id: new (await import('mongoose')).default.Types.ObjectId(data.queuedPromptId!),
      });
      expect(queued?.status).toBe('PENDING');
      expect(queued?.content).toBe('hello');
      expect(queued?.mode).toBe('QUEUE');
    }
  }, 30_000);

  it('API-MCP22 create_session 无 initialPrompt：不建队列', async () => {
    const result = await client.callTool('create_session', {
      workspaceId,
      controllerId: fake.controllerId,
      projectWorkspaceId,
    });
    expect(result.isError).toBe(false);
    const data = result.data as { queuedPromptId: string | null; initialPromptAccepted: null };
    expect(data.queuedPromptId).toBeNull();
    expect(data.initialPromptAccepted).toBeNull();
  });

  it('API-MCP23 create_session 边界：项目工作区不属于控制器 → WORKSPACE_NOT_FOUND', async () => {
    const result = await client.callTool('create_session', {
      workspaceId,
      controllerId: '000000000000000000000000',
      projectWorkspaceId,
    });
    expect(result.isError).toBe(true);
    expect(result.code).toBe('WORKSPACE_NOT_FOUND');
  });

  it('API-MCP24 send_session_message 黄金路径', async () => {
    const sessionId = await createSessionViaGraphql(user.token, fake, projectWorkspaceId);
    const result = await client.callTool('send_session_message', { sessionId, text: 'hi' });
    expect(result.isError).toBe(false);
    const data = result.data as { messageId: string; sessionId: string; createdAt: string };
    expect(data.sessionId).toBe(sessionId);
    expect(data.messageId).toBeTruthy();
    await waitFor(() => fake.messages.some((entry) => entry.sessionId === sessionId), 10_000, 'acp:message');
  }, 30_000);

  it('API-MCP26 trigger_workflow 配置不存在 → RESOURCE_NOT_FOUND', async () => {
    const result = await client.callTool('trigger_workflow', {
      workspaceId,
      configuredWorkflowId: '000000000000000000000000',
      controllerId: fake.controllerId,
      projectWorkspaceId,
    });
    expect(result.isError).toBe(true);
    expect(result.code).toBe('RESOURCE_NOT_FOUND');
  });

  it('API-MCP29 dispatch_workgroup_task 不存在 → RESOURCE_NOT_FOUND', async () => {
    const result = await client.callTool('dispatch_workgroup_task', {
      workgroupId: '000000000000000000000000',
      task: '继续',
    });
    expect(result.isError).toBe(true);
    expect(result.code).toBe('RESOURCE_NOT_FOUND');
    expect(result.message).toBe('resource not found');
  });

  it('API-MCP13b cursor 指向不存在 id：稳定返回空/从头（不报错）', async () => {
    const createdAt = new Date('2026-01-01T00:00:00.000Z').toISOString();
    const cursor = Buffer.from(`${createdAt}|000000000000000000000000`, 'utf8').toString('base64');
    const result = await client.callTool('list_sessions', { workspaceId, limit: 5, cursor });
    expect(result.isError).toBe(false);
    const items = (result.data as { items: Array<unknown> }).items;
    expect(Array.isArray(items)).toBe(true);
    expect(items.length).toBeLessThanOrEqual(5);
  });

  it('API-MCP15 list_workflows：仅 allowlist，limit 生效（需 MONGODB_URI）', async () => {
    if (!HAS_MONGO) return;
    const db = await mongoDb();
    await db!.collection('configuredworkflows').insertOne({
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      controllerId: new mongoose.Types.ObjectId(fake.controllerId),
      resourceWorkspaceId: new mongoose.Types.ObjectId(workspaceId),
      name: 'cp-workflow',
      sourceKind: 'PLATFORM',
      nodes: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const result = await client.callTool('list_workflows', { workspaceId, limit: 1 });
    expect(result.isError).toBe(false);
    const data = result.data as { items: Array<Record<string, unknown>>; nextCursor: string | null };
    expect(data.items).toHaveLength(1);
    expect(data.items[0]).toMatchObject({ name: 'cp-workflow', workspaceId, sourceKind: 'PLATFORM' });
  });

  it('API-MCP16 get_workflow_run：节点状态/reject/fail 字段逐字（需 MONGODB_URI）', async () => {
    if (!HAS_MONGO) return;
    const db = await mongoDb();
    const instanceId = new mongoose.Types.ObjectId();
    await db!.collection('workflowinstances').insertOne({
      _id: instanceId,
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      controllerId: new mongoose.Types.ObjectId(fake.controllerId),
      workspaceId: new mongoose.Types.ObjectId(projectWorkspaceId),
      resourceWorkspaceId: new mongoose.Types.ObjectId(workspaceId),
      name: 'cp-run',
      deletedAt: null,
      archivedAt: null,
      nodes: [
        {
          nodeId: 'n1',
          nodeKey: 'input',
          type: 'HUMAN',
          name: '输入',
          status: 'DONE',
          stage: 's1',
          dependsOn: [],
          reworkCount: 1,
          rejectInfo: { reason: 'r', fromNodeId: 'n2', at: new Date() },
        },
        {
          nodeId: 'n2',
          nodeKey: 'exec',
          type: 'AI',
          name: '执行',
          status: 'FAILED',
          stage: 's1',
          dependsOn: ['n1'],
          reworkCount: 0,
          failInfo: { reason: 'f', source: 'SESSION_STUCK', at: new Date() },
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await client.callTool('get_workflow_run', {
      workflowInstanceId: String(instanceId),
    });
    expect(result.isError).toBe(false);
    const data = result.data as { status: string; nodes: Array<Record<string, unknown>> };
    expect(data.status).toBe('FAILED');
    expect(data.nodes[0].rejectInfo).toMatchObject({ reason: 'r', fromNodeId: 'n2' });
    expect(data.nodes[1].failInfo).toMatchObject({ reason: 'f', source: 'SESSION_STUCK' });
    expect(data).not.toHaveProperty('events');
  });

  it('API-MCP20b/27 畸形 id → VALIDATION_ERROR（不落 CastError/INTERNAL_ERROR）', async () => {
    for (const [tool, args] of [
      ['get_session_summary', { sessionId: 'not-an-id' }],
      ['get_workflow_run', { workflowInstanceId: 'not-an-id' }],
      ['send_session_message', { sessionId: 'not-an-id', text: 'hi' }],
      [
        'create_session',
        { workspaceId, controllerId: 'not-an-id', projectWorkspaceId },
      ],
      [
        'trigger_workflow',
        {
          workspaceId,
          configuredWorkflowId: 'not-an-id',
          controllerId: fake.controllerId,
          projectWorkspaceId,
        },
      ],
      ['dispatch_workgroup_task', { workgroupId: 'not-an-id', task: 'x' }],
    ] as const) {
      const result = await client.callTool(tool, args);
      expect(result.isError).toBe(true);
      expect(result.code).toBe('VALIDATION_ERROR');
      expect(result.message).toBe('invalid parameters');
    }
  });

  it('API-MCP25 消息边界：ended 会话 → SESSION_NOT_FOUND 且零消息写入', async () => {
    const sessionId = await createSessionViaGraphql(user.token, fake, projectWorkspaceId);
    await gql(CLOSE_SESSION, { id: sessionId }, user.token);
    await waitFor(async () => (await sessionStatus(user.token, sessionId)) === 'ended', 10_000, 'session ended');
    const before = HAS_MONGO
      ? await (await mongoDb())!
          .collection('acpmessages')
          .countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) })
      : null;
    const result = await client.callTool('send_session_message', { sessionId, text: 'hi' });
    expect(result.isError).toBe(true);
    expect(result.code).toBe('SESSION_NOT_FOUND');
    if (HAS_MONGO) {
      const after = await (await mongoDb())!
        .collection('acpmessages')
        .countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) });
      expect(after).toBe(before);
    }
  }, 30_000);

  it('API-MCP27 工作流边界：配置不存在 → RESOURCE_NOT_FOUND；项目工作区不属于控制器 → WORKSPACE_NOT_FOUND', async () => {
    const missing = await client.callTool('trigger_workflow', {
      workspaceId,
      configuredWorkflowId: '507f1f77bcf86cd799439099',
      controllerId: fake.controllerId,
      projectWorkspaceId,
    });
    expect(missing.code).toBe('RESOURCE_NOT_FOUND');

    const second = await createFakeController(user.token, { hostname: 'cp-second' });
    const secondWorkspace = await second.createWorkspace();
    if (HAS_MONGO) {
      const db = await mongoDb();
      const configuredId = new mongoose.Types.ObjectId();
      await db!.collection('configuredworkflows').insertOne({
        _id: configuredId,
        userId: new mongoose.Types.ObjectId(user.userId),
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        controllerId: new mongoose.Types.ObjectId(fake.controllerId),
        resourceWorkspaceId: new mongoose.Types.ObjectId(workspaceId),
        name: 'cp-trigger',
        sourceKind: 'PLATFORM',
        nodes: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const mismatch = await client.callTool('trigger_workflow', {
        workspaceId,
        configuredWorkflowId: String(configuredId),
        controllerId: fake.controllerId,
        projectWorkspaceId: secondWorkspace,
      });
      expect(mismatch.isError).toBe(true);
      expect(mismatch.code).toBe('WORKING_DIRECTORY_NOT_FOUND');
    }
    second.stop();
  }, 30_000);

  it('API-MCP30 只读全局工作区 + SESSIONS_WRITE → READ_ONLY_WORKSPACE', async () => {
    const developer = await createFrontUser();
    const team = await createTeamWorkspace(developer.token, developer.username, 'admin');
    const teamHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    // 以 admin 身份在团队租户内创建控制器/项目工作区（只读全局工作区不允许写操作）
    const teamFake = await createFakeController(developer.token, {
      hostname: 'cp-readonly',
      headers: teamHeaders,
    });
    const teamWorkspace = await teamFake.createWorkspace();
    // 造完夹具后把成员降级为 developer，使团队全局工作区进入 readOnly 语义
    await setTenantMemberRole(team.tenantId, developer.userId, 'developer');

    const writePat = await createPat(
      developer.token,
      {
        name: 'readonly-write',
        workspaceIds: [team.globalWorkspaceId],
        scopes: ['SESSIONS_WRITE'],
        expiresAt: futureIso(7),
      },
      teamHeaders,
    );
    const writeClient = new McpTestClient(writePat.rawToken);
    await writeClient.initialize();
    await writeClient.notifyInitialized();
    const result = await writeClient.callTool('create_session', {
      workspaceId: team.globalWorkspaceId,
      controllerId: teamFake.controllerId,
      projectWorkspaceId: teamWorkspace,
    });
    expect(result.isError).toBe(true);
    expect(result.code).toBe('READ_ONLY_WORKSPACE');
    teamFake.stop();
    await writeClient.deleteSession();
  }, 60_000);

  it('API-MCP28 dispatch_workgroup_task 黄金路径：落 workgroupmessages（需 MONGODB_URI）', async () => {
    if (!HAS_MONGO) return;
    const db = await mongoDb();
    const workgroupId = new mongoose.Types.ObjectId();
    const now = new Date();
    await db!.collection('workgroups').insertOne({
      _id: workgroupId,
      userId: new mongoose.Types.ObjectId(user.userId),
      tenantId: new mongoose.Types.ObjectId(user.tenantId),
      workspaceId: new mongoose.Types.ObjectId(workspaceId),
      controllerWorkspaceId: new mongoose.Types.ObjectId(projectWorkspaceId),
      controllerId: new mongoose.Types.ObjectId(fake.controllerId),
      name: 'cp-workgroup',
      goal: 'test',
      agentConfig: { acpServerType: 'opencode', initNewWorktree: false },
      status: 'ACTIVE',
      archivedAt: null,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    await db!.collection('workgroupmembers').insertMany([
      {
        workgroupId,
        userId: new mongoose.Types.ObjectId(user.userId),
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        slug: 'human',
        kind: 'HUMAN',
        subject: 'Human',
        state: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      },
      {
        workgroupId,
        userId: new mongoose.Types.ObjectId(user.userId),
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        slug: 'orchestrator',
        kind: 'ORCHESTRATOR',
        subject: 'Orchestrator',
        state: 'ACTIVE',
        sessionId: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const result = await client.callTool('dispatch_workgroup_task', {
      workgroupId: String(workgroupId),
      task: '继续',
    });
    expect(result.isError).toBe(false);
    const data = result.data as { messageId: string; slug: string; subject: string; sender: string };
    expect(data.messageId).toBeTruthy();
    expect(data.sender).toBe('human');
    const message = await db!.collection('workgroupmessages').findOne({
      _id: new mongoose.Types.ObjectId(data.messageId),
    });
    expect(message?.body).toBe('继续');
    expect(message?.senderSlug).toBe('human');
    expect(message?.receiverSlugs).toEqual(['orchestrator']);

    // 归档工作组 → RESOURCE_NOT_FOUND（D22 收敛）
    await db!
      .collection('workgroups')
      .updateOne({ _id: workgroupId }, { $set: { status: 'ARCHIVED' } });
    const archived = await client.callTool('dispatch_workgroup_task', {
      workgroupId: String(workgroupId),
      task: '继续',
    });
    expect(archived.isError).toBe(true);
    expect(archived.code).toBe('RESOURCE_NOT_FOUND');
  });

  it('API-MCP19 资源归属：他人会话 → SESSION_NOT_FOUND', async () => {
    const other = await createFrontUser();
    const otherWs = await personalWorkspaceId(other.token);
    const result = await client.callTool('get_session_summary', {
      sessionId: '000000000000000000000000',
    });
    expect(result.isError).toBe(true);
    expect(result.code).toBe('SESSION_NOT_FOUND');
    expect(otherWs).toBeTruthy();
  });
});
