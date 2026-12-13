import { expect } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';

/**
 * Workgroup Worktree 三态 API 集成测试底座（spec §2.3）。
 *
 * 复用 `workgroup-optimization.test.ts` 的 fake controller 协议（Socket.IO 直连 controller-api，
 * `acp:*` / `git:worktree:*` / `fs:remove-dir` 即时应答）与 Redis MCP relay；不另写协议 mock。
 */

export const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
export const MONGODB_URI = process.env.MONGODB_URI;
export const HOME_DIR = '/home/fake';

export const WORKGROUP_TOOLS = 'agent-workgroup-tools';
export const ORCHESTRATOR_TOOLS = 'agent-workgroup-orchestrator-tools';

export const WORKGROUP_FIELDS = `
  id name status controllerId workspaceId worktreeMode initNewWorktree
  worktreePath worktreeBranch worktreeCleanupState worktreeCleanupError
  worktreeCleanupAttemptedAt worktreeRemovedAt createdAt unreadForHuman
  members {
    id slug kind subject state sessionId failReason createdAt destroyedAt
    worktreeMode worktreeScope worktreePath worktreeBranch
    agentConfig { acpServerType modeId modelId }
  }
  messages { id slug subject description sender receivers unreadForHuman createdAt }
`;

export const CREATE_WORKGROUP = `
  mutation CreateWorkgroup($input: CreateWorkgroupInput!) {
    createWorkgroup(input: $input) { ${WORKGROUP_FIELDS} }
  }
`;

export const WORKGROUP = `
  query Workgroup($id: ID!) { workgroup(id: $id) { ${WORKGROUP_FIELDS} } }
`;

export const WORKTREE_FIELDS = `
  id memberSlug subject kind memberState sessionId sessionStatus acpServerType
  worktreeBranch worktreePath activeSessionCount cleanupState cleanupError
  cleanupAttemptedAt removedAt
`;

export const WORKTREES = `
  query WorkgroupWorktrees($id: ID!) { workgroupWorktrees(id: $id) { ${WORKTREE_FIELDS} } }
`;

export const SHARED_FIELDS = `
  worktreePath worktreeBranch activeSessionCount cleanupState cleanupError
  cleanupAttemptedAt removedAt
`;

export const SHARED = `
  query WorkgroupSharedWorktree($id: ID!) {
    workgroupSharedWorktree(id: $id) { ${SHARED_FIELDS} }
  }
`;

export const SHARED_DESTROY = `
  mutation DestroySharedWorktree($id: ID!) {
    destroyWorkgroupSharedWorktree(id: $id) { success skipped rejected error }
  }
`;

export const DESTROY_RESULT = `
  destroyed failed skipped rejected
  results { id memberSlug success skipped rejected error }
  shared { success skipped rejected error }
`;

export const DESTROY_ALL = `
  mutation DestroyWorktrees($id: ID!) {
    destroyWorkgroupWorktrees(id: $id) { ${DESTROY_RESULT} }
  }
`;

export const DESTROY_ONE = `
  mutation DestroyWorktree($id: ID!, $memberId: ID!) {
    destroyWorkgroupWorktree(id: $id, memberId: $memberId) { ${DESTROY_RESULT} }
  }
`;

export const ARCHIVE_WORKGROUP = `
  mutation ArchiveWorkgroup($id: ID!, $destroyWorktrees: Boolean) {
    archiveWorkgroup(id: $id, destroyWorktrees: $destroyWorktrees) { id status }
  }
`;

export const WORKGROUPS = `
  query Workgroups { workgroups { id } }
`;

export const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { key { id name } rawKey }
  }
`;

export const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id controllerId path name }
  }
`;

export const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id } }
  }
`;

export function gqlRequest(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  workspaceId?: string,
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  // 工作区上下文：全局只读工作区（团队 developer）用例需要显式 x-workspace-id
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  return fetch(API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });
}

export async function gql<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  workspaceId?: string,
): Promise<T> {
  const res = await gqlRequest(query, variables, token, workspaceId);
  const body = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
  expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
  return body.data as T;
}

export async function gqlError(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  workspaceId?: string,
): Promise<string> {
  const res = await gqlRequest(query, variables, token, workspaceId);
  const body = (await res.json()) as { errors?: Array<{ message: string }> };
  return body.errors?.[0]?.message ?? '';
}

/** agent-api 内部端点 origin（`API_URL` 去掉 `/graphql`），用于造团队租户/成员夹具 */
export const AGENT_API_BASE = API_URL.replace(/\/graphql\/?$/, '');

export async function internalApi(
  path: string,
  method: 'POST' | 'DELETE',
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const token = process.env.INTERNAL_API_TOKEN;
  if (!token) throw new Error('internalApi requires INTERNAL_API_TOKEN');
  const res = await fetch(`${AGENT_API_BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 保留原始文本便于排查
  }
  return { status: res.status, body: parsed };
}

export function createClient(): ClientSocket {
  return SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
}

export function waitForEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  timeoutMs = 15_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor<T>(
  fn: () => T | undefined,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value !== undefined) return value;
    await sleep(200);
  }
  throw new Error(`Timeout waiting for ${label}`);
}

export interface StartEvent {
  requestId: string;
  sessionId: string;
  serverType?: string;
  modeId?: string;
  modelId?: string;
  mcpEndpoint?: { token: string; serverNames: string[] };
}

export interface FakeController {
  client: ClientSocket;
  controllerId: string;
  rawKey: string;
  tag: string;
  starts: StartEvent[];
  /** controller 收到的命令时序（acp:stop / git:worktree:add|remove / fs:remove-dir） */
  events: string[];
  /** 已下发 remove 的 worktreePath（按时间顺序，用于「组优先」断言） */
  removedPaths: string[];
  /** 已下发 add 的 worktreePath（按时间顺序） */
  addedPaths: string[];
  flags: {
    respondAcpCheck: boolean;
    /** git:worktree:add 失败 */
    failAdd: boolean;
    gitRemoveSuccess: boolean;
    fsRemoveSuccess: boolean;
    /** 置 true 后所有 worktree 命令不应答（模拟离线） */
    silent: boolean;
  };
}

function expandTilde(worktreePath: string): string {
  if (worktreePath.startsWith('~/')) return `${HOME_DIR}/${worktreePath.slice(2)}`;
  return worktreePath;
}

function attachFakeHandlers(fake: FakeController, client: ClientSocket): void {
  client.on('acp:check', (data: { requestId: string }) => {
    if (!fake.flags.respondAcpCheck) return;
    client.emit('acp:check:result', {
      requestId: data.requestId,
      servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
    });
  });
  client.on('git:check', (data: { requestId: string }) => {
    client.emit('git:check:result', { requestId: data.requestId, isGitRepo: true });
  });
  client.on('git:worktree:add', (data: { requestId: string; worktreePath: string; branch: string }) => {
    fake.events.push('git:worktree:add');
    fake.addedPaths.push(data.worktreePath);
    if (fake.flags.silent) return;
    if (fake.flags.failAdd) {
      client.emit('git:worktree:add:result', {
        requestId: data.requestId,
        success: false,
        error: 'git worktree add failed',
      });
      return;
    }
    client.emit('git:worktree:add:result', {
      requestId: data.requestId,
      success: true,
      worktreePath: expandTilde(data.worktreePath),
      branch: data.branch,
    });
  });
  client.on('git:worktree:remove', (data: { requestId: string; worktreePath?: string }) => {
    fake.events.push('git:worktree:remove');
    if (data.worktreePath) fake.removedPaths.push(data.worktreePath);
    if (fake.flags.silent) return;
    client.emit('git:worktree:remove:result', {
      requestId: data.requestId,
      success: fake.flags.gitRemoveSuccess,
      ...(fake.flags.gitRemoveSuccess ? {} : { error: 'git worktree remove failed' }),
    });
  });
  client.on('fs:remove-dir', (data: { requestId: string }) => {
    fake.events.push('fs:remove-dir');
    if (fake.flags.silent) return;
    client.emit('fs:remove-dir:result', {
      requestId: data.requestId,
      success: fake.flags.fsRemoveSuccess,
      ...(fake.flags.fsRemoveSuccess ? {} : { error: 'permission denied' }),
    });
  });
  client.on('acp:start', (data: StartEvent) => {
    fake.starts.push(data);
    if (fake.flags.silent) return;
    client.emit('acp:start:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: true,
      externalSessionId: `ext_${fake.tag}_${data.sessionId}`,
    });
  });
  client.on('acp:stop', (data: { sessionId: string }) => {
    fake.events.push('acp:stop');
    if (fake.flags.silent) return;
    client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_close' });
  });

  const heartbeat = setInterval(() => {
    if (client.connected) client.emit('heartbeat');
  }, 30_000);
  client.on('disconnect', () => clearInterval(heartbeat));
}

async function connectFake(fake: FakeController): Promise<void> {
  const client = createClient();
  fake.client = client;
  attachFakeHandlers(fake, client);
  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', {
    key: fake.rawKey,
    hostname: `wgwtm-${fake.tag}-host`,
    version: '2.20.0',
    homeDir: HOME_DIR,
    platform: 'linux',
  });
  fake.controllerId = (await registered).controllerId;
}

export async function registerFakeController(
  token: string,
  tag: string,
  overrides: Partial<FakeController['flags']> = {},
): Promise<FakeController> {
  const key = await gql<{ createControllerKey: { rawKey: string } }>(
    CREATE_KEY,
    { input: { name: `wgwtm-${tag}-${Date.now()}`, type: 'local' } },
    token,
  );
  const fake: FakeController = {
    client: undefined as unknown as ClientSocket,
    controllerId: '',
    rawKey: key.createControllerKey.rawKey,
    tag,
    starts: [],
    events: [],
    removedPaths: [],
    addedPaths: [],
    flags: {
      respondAcpCheck: true,
      failAdd: false,
      gitRemoveSuccess: true,
      fsRemoveSuccess: true,
      silent: false,
      ...overrides,
    },
  };
  await connectFake(fake);
  return fake;
}

let callSeq = 0;

export async function relayMcpTool(
  fake: FakeController,
  token: string,
  sessionId: string,
  serverName: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ status: number; body: any }> {
  const requestId = `wgwtm_${++callSeq}`;
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`MCP relay timeout: ${requestId}`)), 60_000);
    const onResponse = (payload: { requestId: string; status: number; body: any }) => {
      if (payload.requestId !== requestId) return;
      clearTimeout(timer);
      fake.client.off('mcp:response', onResponse);
      resolve(payload);
    };
    fake.client.on('mcp:response', onResponse);
    fake.client.emit('mcp:request', {
      requestId,
      sessionId,
      serverName,
      token,
      body: {
        jsonrpc: '2.0',
        id: ++callSeq,
        method: 'tools/call',
        params: { name, arguments: args },
      },
    });
  });
}

export async function mcpCall(
  fake: FakeController,
  token: string,
  sessionId: string,
  serverName: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any }> {
  const response = await relayMcpTool(fake, token, sessionId, serverName, name, args);
  expect(response.status).toBe(200);
  const result = response.body?.result;
  if (!result) throw new Error(`MCP tool ${name} failed: ${JSON.stringify(response.body)}`);
  const text = result.content?.[0]?.text;
  return { isError: result.isError === true, data: text ? JSON.parse(text) : null };
}

export function memberBySlug(view: any, slug: string) {
  const member = (view.members as any[]).find((entry) => entry.slug === slug);
  expect(member, `member ${slug} not found`).toBeDefined();
  return member;
}

export function sessionToken(fake: FakeController, sessionId: string): string {
  const start = fake.starts.find((entry) => entry.sessionId === sessionId);
  expect(start?.mcpEndpoint?.token, `no mcp token for session ${sessionId}`).toBeTruthy();
  return start!.mcpEndpoint!.token;
}

export interface WorkgroupFixture {
  id: string;
  name: string;
  workspaceId: string;
  view: any;
  orchestratorSessionId: string;
  orchestratorToken: string;
  fake: FakeController;
}

const workspaceIdByController = new Map<string, string>();

export async function ensureWorkspace(
  token: string,
  fake: FakeController,
): Promise<string> {
  const cached = workspaceIdByController.get(fake.controllerId);
  if (cached) return cached;
  const name = `ws-${fake.controllerId.slice(-6)}-${Date.now().toString(36)}`;
  const workspace = await gql<{ createWorkspace: { id: string } }>(
    CREATE_WORKSPACE,
    { input: { controllerId: fake.controllerId, path: `${HOME_DIR}/${name}` } },
    token,
  );
  workspaceIdByController.set(fake.controllerId, workspace.createWorkspace.id);
  return workspace.createWorkspace.id;
}

export async function createWorkgroup(
  token: string,
  fake: FakeController,
  input: Record<string, unknown> = {},
): Promise<WorkgroupFixture> {
  const name = `wg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const workspaceId = await ensureWorkspace(token, fake);
  const data = await gql<any>(
    CREATE_WORKGROUP,
    {
      input: {
        name,
        goal: 'ship it',
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        controllerWorkspaceId: workspaceId,
        ...input,
      },
    },
    token,
  );
  const view = data.createWorkgroup;
  const orchestrator = memberBySlug(view, 'orchestrator');
  let start = fake.starts.find((entry) => entry.sessionId === orchestrator.sessionId);
  if (!start) {
    start = await waitFor(
      () => fake.starts.find((entry) => entry.sessionId === orchestrator.sessionId),
      10_000,
      'orchestrator acp:start',
    );
  }
  return {
    id: view.id,
    name,
    workspaceId,
    view,
    orchestratorSessionId: orchestrator.sessionId,
    orchestratorToken: start.mcpEndpoint?.token as string,
    fake,
  };
}

export async function queryWorkgroup(token: string, id: string): Promise<any> {
  return (await gql<any>(WORKGROUP, { id }, token)).workgroup;
}

export async function queryWorktrees(token: string, id: string): Promise<any[]> {
  return (await gql<any>(WORKTREES, { id }, token)).workgroupWorktrees;
}

export async function queryShared(token: string, id: string): Promise<any | null> {
  return (await gql<any>(SHARED, { id }, token)).workgroupSharedWorktree;
}

export async function destroyShared(token: string, id: string): Promise<any> {
  return (await gql<any>(SHARED_DESTROY, { id }, token)).destroyWorkgroupSharedWorktree;
}

export async function destroyWorktrees(token: string, id: string): Promise<any> {
  return (await gql<any>(DESTROY_ALL, { id }, token)).destroyWorkgroupWorktrees;
}

export async function destroyMember(
  token: string,
  groupId: string,
  memberId: string,
): Promise<any> {
  return (await gql<any>(DESTROY_ONE, { id: groupId, memberId }, token))
    .destroyWorkgroupWorktree;
}

export async function archiveWorkgroup(
  token: string,
  id: string,
  destroy: boolean,
): Promise<any> {
  return (await gql<any>(ARCHIVE_WORKGROUP, { id, destroyWorktrees: destroy }, token))
    .archiveWorkgroup;
}

export async function createSession(
  token: string,
  fake: FakeController,
  workspaceId: string,
): Promise<string> {
  const data = await gql<any>(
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
  const sessionId = data.createSession.session.id;
  await waitFor(
    () => fake.starts.find((entry) => entry.sessionId === sessionId),
    10_000,
    'caller acp:start',
  );
  return sessionId;
}

export async function createMemberViaMcp(
  token: string,
  wg: WorkgroupFixture,
  slug: string,
  worktreeMode?: string,
) {
  const result = await mcpCall(
    wg.fake,
    wg.orchestratorToken,
    wg.orchestratorSessionId,
    ORCHESTRATOR_TOOLS,
    'role_create',
    {
      slug,
      subject: slug,
      initial_prompt: '实现',
      ...(worktreeMode ? { worktree_mode: worktreeMode } : {}),
    },
  );
  if (worktreeMode) {
    const view = await queryWorkgroup(token, wg.id);
    const member = memberBySlug(view, slug);
    if (member.sessionId) {
      await waitFor(
        () => wg.fake.starts.find((entry) => entry.sessionId === member.sessionId),
        10_000,
        `${slug} acp:start`,
      );
    }
  }
  return result;
}
