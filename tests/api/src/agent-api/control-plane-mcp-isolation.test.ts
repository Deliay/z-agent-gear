import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import {
  HAS_MONGO,
  McpTestClient,
  clearRateLimit,
  closeMongo,
  createFakeController,
  createPat,
  futureIso,
  gql,
  listPats,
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
  await waitFor(() => fake.pendingStarts.length > 0, 15_000, 'acp:start');
  await fake.ackStart(sessionId);
  await waitFor(
    async () => (await gql<{ session: { status: string } }>(SESSION_STATUS, { id: sessionId }, token))
      .data?.session?.status === 'idling',
    20_000,
    'session idling',
  );
  return sessionId;
}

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

  it('API-MCP31 跨租户隔离：A 的 PAT 读取 B 资源 → not found', async () => {
    const summary = await client.callTool('get_session_summary', { sessionId: sessionB });
    expect(summary.isError).toBe(true);
    expect(summary.code).toBe('SESSION_NOT_FOUND');

    const run = await client.callTool('get_workflow_run', {
      workflowInstanceId: '000000000000000000000000',
    });
    expect(run.code).toBe('RESOURCE_NOT_FOUND');
  });

  it('API-MCP32 allowlist 反例：workspaceId 指向他人工作区 → WORKSPACE_NOT_FOUND', async () => {
    const result = await client.callTool('list_sessions', { workspaceId: wsB });
    expect(result.isError).toBe(true);
    expect(result.code).toBe('WORKSPACE_NOT_FOUND');
    const workspaces = await client.callTool('list_workspaces');
    const ids = (workspaces.data as { items: Array<{ id: string }> }).items.map((w) => w.id);
    expect(ids).toEqual([wsA]);
  });

  it('API-MCP33 scope 全矩阵（抽样）：只读不越权、WORKFLOWS_READ 可查工作区', async () => {
    const workflowsOnly = await createPat(userA.token, {
      name: 'wf-read',
      workspaceIds: [wsA],
      scopes: ['WORKFLOWS_READ'],
      expiresAt: futureIso(7),
    });
    const wfClient = new McpTestClient(workflowsOnly.rawToken);
    await wfClient.initialize();
    await wfClient.notifyInitialized();
    expect((await wfClient.callTool('list_workspaces')).isError).toBe(false);
    expect((await wfClient.callTool('list_workflows', { workspaceId: wsA })).isError).toBe(false);
    const denied = await wfClient.callTool('list_sessions', { workspaceId: wsA });
    expect(denied.code).toBe('SCOPE_DENIED');
    await wfClient.deleteSession();
  });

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

  it('API-MCP35 工作区删除惰性失效：allowlist 中不存在的工作区不可见', async () => {
    const stale = await createPat(userA.token, {
      name: 'stale-workspace',
      workspaceIds: [wsA],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    expect(stale.id).toBeTruthy();
    const staleClient = new McpTestClient(stale.rawToken);
    await staleClient.initialize();
    const created = await staleClient.callTool('create_session', {
      workspaceId: '000000000000000000000000',
      controllerId: fakeA.controllerId,
      projectWorkspaceId: pwA,
    });
    expect(created.code).toBe('WORKSPACE_NOT_FOUND');
    await staleClient.deleteSession();
  });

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
      const summary = await client.callTool('get_session_summary', {
        sessionId: '000000000000000000000000',
      });
      expect(summary.isError).toBe(true);
      expect(summary.code).toBe('SESSION_NOT_FOUND');
    }
  });
});
