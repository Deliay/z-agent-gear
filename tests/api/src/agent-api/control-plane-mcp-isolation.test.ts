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
  deleteTenantWorkspace,
  futureIso,
  gql,
  listPats,
  mongoDb,
  personalWorkspaceId,
  revokePat,
  waitFor,
  type FakeController,
} from '../support/control-plane.js';

const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id status } }
  }
`;
const SESSION_STATUS = `query Session($id: ID!) { session(id: $id) { id status } }`;
const CREATE_TENANT_WORKSPACE = `
  mutation CreateTenantWorkspace($name: String!) { createTenantWorkspace(name: $name) { id } }
`;

async function createSessionViaGraphql(
  token: string,
  fake: FakeController,
  workspaceId: string,
): Promise<string> {
  const res = await gql<{ createSession: { session: { id: string } } }>(
    CREATE_SESSION,
    { input: { controllerId: fake.controllerId, acpServerType: 'opencode', workspaceId } },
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
  await waitFor(
    async () => (await gql<{ session: { status: string } }>(SESSION_STATUS, { id: sessionId }, token))
      .data?.session?.status === 'idling',
    20_000,
    'session idling',
  );
  return sessionId;
}

const OID = '507f1f77bcf86cd799439099';
const TOOL_SCOPE: Record<string, string | null> = {
  list_workspaces: null,
  list_controllers: 'SESSIONS_READ',
  list_sessions: 'SESSIONS_READ',
  get_session_summary: 'SESSIONS_READ',
  list_workflows: 'WORKFLOWS_READ',
  get_workflow_run: 'WORKFLOWS_READ',
  create_session: 'SESSIONS_WRITE',
  send_session_message: 'SESSIONS_WRITE',
  trigger_workflow: 'WORKFLOWS_TRIGGER',
  dispatch_workgroup_task: 'WORKGROUPS_DISPATCH',
};

describe('控制面 MCP 隔离/撤销/脱敏（API-MCP31~36）', () => {
  let userA: FrontUser;
  let userB: FrontUser;
  let wsA: string;
  let wsB: string;
  let fakeA: FakeController;
  let fakeB: FakeController;
  let pwA: string;
  let pwB: string;
  let patAll: Awaited<ReturnType<typeof createPat>>;
  let client: McpTestClient;
  let sessionB: string;

  beforeAll(async () => {
    userA = await createFrontUser();
    userB = await createFrontUser();
    wsA = await personalWorkspaceId(userA.token);
    wsB = await personalWorkspaceId(userB.token);
    patAll = await createPat(userA.token, {
      name: 'isolation',
      workspaceIds: [wsA],
      scopes: [
        'SESSIONS_READ',
        'SESSIONS_WRITE',
        'WORKFLOWS_READ',
        'WORKFLOWS_TRIGGER',
        'WORKGROUPS_DISPATCH',
      ],
      expiresAt: futureIso(30),
    });
    client = new McpTestClient(patAll.rawToken);
    await client.initialize();
    await client.notifyInitialized();

    fakeA = await createFakeController(userA.token, { hostname: 'iso-a' });
    pwA = await fakeA.createWorkspace();
    fakeB = await createFakeController(userB.token, { hostname: 'iso-b' });
    pwB = await fakeB.createWorkspace();
    sessionB = await createSessionViaGraphql(userB.token, fakeB, pwB);
  }, 90_000);

  afterAll(async () => {
    await clearRateLimit(patAll.id);
    fakeA?.stop();
    fakeB?.stop();
    await closeMongo();
  });

  it('API-MCP31 跨租户隔离：A 的 PAT 读取 B 的真实会话/工作流实例 → not found', async () => {
    const summary = await client.callTool('get_session_summary', { sessionId: sessionB });
    expect(summary.isError).toBe(true);
    expect(summary.code).toBe('SESSION_NOT_FOUND');

    if (HAS_MONGO) {
      const db = await mongoDb();
      const instanceId = new mongoose.Types.ObjectId();
      await db!.collection('workflowinstances').insertOne({
        _id: instanceId,
        userId: new mongoose.Types.ObjectId(userB.userId),
        tenantId: new mongoose.Types.ObjectId(userB.tenantId),
        controllerId: new mongoose.Types.ObjectId(fakeB.controllerId),
        workspaceId: new mongoose.Types.ObjectId(pwB),
        resourceWorkspaceId: new mongoose.Types.ObjectId(wsB),
        name: 'b-run',
        nodes: [],
        deletedAt: null,
        archivedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const run = await client.callTool('get_workflow_run', {
        workflowInstanceId: String(instanceId),
      });
      expect(run.isError).toBe(true);
      expect(run.code).toBe('RESOURCE_NOT_FOUND');
      expect(JSON.stringify(run)).not.toContain('b-run');
    }
  });

  it('API-MCP32 allowlist 反例：workspaceId 指向他人工作区 → WORKSPACE_NOT_FOUND', async () => {
    const result = await client.callTool('list_sessions', { workspaceId: wsB });
    expect(result.isError).toBe(true);
    expect(result.code).toBe('WORKSPACE_NOT_FOUND');
    const workspaces = await client.callTool('list_workspaces');
    const ids = (workspaces.data as { items: Array<{ id: string }> }).items.map((w) => w.id);
    expect(ids).toEqual([wsA]);
  });

  it('API-MCP33 scope 全矩阵：5 scope × 10 工具逐项校验', async () => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [
      { tool: 'list_workspaces', args: {} },
      { tool: 'list_controllers', args: { workspaceId: wsA } },
      { tool: 'list_sessions', args: { workspaceId: wsA, limit: 1 } },
      { tool: 'get_session_summary', args: { sessionId: OID } },
      { tool: 'list_workflows', args: { workspaceId: wsA, limit: 1 } },
      { tool: 'get_workflow_run', args: { workflowInstanceId: OID } },
      {
        tool: 'create_session',
        args: { workspaceId: wsA, controllerId: fakeA.controllerId, projectWorkspaceId: pwA },
      },
      { tool: 'send_session_message', args: { sessionId: OID, text: 'x' } },
      {
        tool: 'trigger_workflow',
        args: {
          workspaceId: wsA,
          configuredWorkflowId: OID,
          controllerId: fakeA.controllerId,
          projectWorkspaceId: pwA,
        },
      },
      { tool: 'dispatch_workgroup_task', args: { workgroupId: OID, task: 'x' } },
    ];

    for (const [scope, tools] of Object.entries({
      SESSIONS_READ: ['list_controllers', 'list_sessions', 'get_session_summary'],
      SESSIONS_WRITE: ['create_session', 'send_session_message'],
      WORKFLOWS_READ: ['list_workflows', 'get_workflow_run'],
      WORKFLOWS_TRIGGER: ['trigger_workflow'],
      WORKGROUPS_DISPATCH: ['dispatch_workgroup_task'],
    })) {
      const pat = await createPat(userA.token, {
        name: `matrix-${scope}`,
        workspaceIds: [wsA],
        scopes: [scope],
        expiresAt: futureIso(7),
      });
      const scoped = new McpTestClient(pat.rawToken);
      await scoped.initialize();
      await scoped.notifyInitialized();
      try {
        for (const call of calls) {
          const result = await scoped.callTool(call.tool, call.args);
          const expectedScope = TOOL_SCOPE[call.tool];
          if (expectedScope === null || tools.includes(call.tool)) {
            expect(result.code, `${scope} → ${call.tool}`).not.toBe('SCOPE_DENIED');
          } else {
            expect(result.code, `${scope} → ${call.tool}`).toBe('SCOPE_DENIED');
            expect(result.message).toBe('scope not granted');
          }
        }
      } finally {
        await scoped.deleteSession();
        await clearRateLimit(pat.id);
      }
    }
  }, 120_000);

  it('API-MCP34 撤销即时失效：同一 PAT 下一请求 401 PAT_REVOKED', async () => {
    const temp = await createPat(userA.token, {
      name: 'revoke-immediate',
      workspaceIds: [wsA],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    const tempClient = new McpTestClient(temp.rawToken);
    await tempClient.initialize();
    expect((await tempClient.request('tools/list')).body?.error).toBeUndefined();

    await revokePat(userA.token, temp.id);

    const after = await tempClient.request('tools/list');
    expect(after.response.status).toBe(401);
    const body = after.body as unknown as { code?: string } | null;
    expect(body?.code).toBe('PAT_REVOKED');
  });

  it('API-MCP35 工作区真实删除/重建：allowlist 惰性失效（需 MONGODB_URI + INTERNAL_API_TOKEN）', async () => {
    const team = await createTeamWorkspace(userA.token, userA.username, 'admin');
    const teamHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const pat = await createPat(
      userA.token,
      {
        name: 'workspace-delete',
        workspaceIds: [team.workspaceId],
        scopes: ['SESSIONS_READ', 'SESSIONS_WRITE'],
        expiresAt: futureIso(7),
      },
      teamHeaders,
    );
    const scoped = new McpTestClient(pat.rawToken);
    await scoped.initialize();
    await scoped.notifyInitialized();

    const before = await scoped.callTool('list_workspaces');
    expect(
      (before.data as { items: Array<{ id: string }> }).items.map((item) => item.id).sort(),
    ).toContain(team.workspaceId);

    await deleteTenantWorkspace(userA.token, team.workspaceId, team.globalWorkspaceId);

    const after = await scoped.callTool('list_workspaces');
    expect(
      (after.data as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).not.toContain(team.workspaceId);
    const create = await scoped.callTool('create_session', {
      workspaceId: team.workspaceId,
      controllerId: fakeA.controllerId,
      projectWorkspaceId: pwA,
    });
    expect(create.code).toBe('WORKSPACE_NOT_FOUND');
    const pats = await listPats(userA.token, teamHeaders);
    expect(pats.find((item) => item.id === pat.id)?.status).toBe('ACTIVE');

    // API-MCP35b：重建同名工作区，旧 allowlist id 不复活
    const recreated = await gql<{ createTenantWorkspace: { id: string } }>(
      CREATE_TENANT_WORKSPACE,
      { name: `cp-ws-re-${Date.now().toString(36)}` },
      userA.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    if (!recreated.errors?.length) {
      const stillGone = await scoped.callTool('list_workspaces');
      expect(
        (stillGone.data as { items: Array<{ id: string }> }).items.map((item) => item.id),
      ).not.toContain(team.workspaceId);
      expect(recreated.data!.createTenantWorkspace.id).not.toBe(team.workspaceId);
    }
    await scoped.deleteSession();
  }, 60_000);

  it('API-MCP36 响应脱敏：工具/列表结果不含令牌原文/哈希/凭据字段', async () => {
    const workspaces = await client.callTool('list_workspaces');
    const serialized = JSON.stringify(workspaces.data);
    expect(serialized).not.toContain('rawToken');
    expect(serialized).not.toContain('tokenHash');
    expect(serialized).not.toContain('zag_pat_1_');

    const pats = await listPats(userA.token);
    expect(JSON.stringify(pats)).not.toContain(patAll.rawToken);
    expect(JSON.stringify(pats)).not.toContain('tokenHash');

    if (HAS_MONGO) {
      const summary = await client.callTool('get_session_summary', { sessionId: OID });
      expect(summary.isError).toBe(true);
      expect(summary.code).toBe('SESSION_NOT_FOUND');
    }
  });
});
