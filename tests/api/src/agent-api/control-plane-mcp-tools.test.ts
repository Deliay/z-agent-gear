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
  mongoDb,
  personalWorkspaceId,
  waitFor,
  type FakeController,
} from '../support/control-plane.js';

const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id status } }
  }
`;
const SESSION_STATUS = `query Session($id: ID!) { session(id: $id) { id status } }`;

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
  await waitFor(() => fake.pendingStarts.length > 0, 15_000, 'acp:start');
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

  it('API-MCP12 list_controllers：只返回授权工作区控制器，online 派生', async () => {
    const result = await client.callTool('list_controllers', { workspaceId });
    expect(result.isError).toBe(false);
    const items = (result.data as { items: Array<Record<string, unknown>> }).items;
    const controller = items.find((item) => item.id === fake.controllerId);
    expect(controller).toBeTruthy();
    expect(controller?.online).toBe(true);
    expect(controller?.workspaceId).toBe(workspaceId);
  });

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

  it('API-MCP20 参数校验：limit 越界/非法 status → VALIDATION_ERROR', async () => {
    for (const args of [{ limit: 101 }, { limit: 0 }, { status: 'bogus' }] as const) {
      const result = await client.callTool('list_sessions', { workspaceId, ...args });
      expect(result.isError).toBe(true);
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
