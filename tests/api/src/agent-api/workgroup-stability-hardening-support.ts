import { expect } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import Redis from 'ioredis';

/**
 * 工作组稳定性加固 API 集成测试底座（Issue #763 / API-WGSTB*）。
 *
 * 复用既有 workgroup-optimization / session-queue 的 fake controller 协议：
 * Socket.IO 直连 controller-api，即时应答 `acp:*` / `git:worktree:*` / `fs:remove-dir`，
 * 并额外支持 `runPrompt` / `completePrompt` / `ignoreCancel` 变体用于投递矩阵。
 */

export const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
export const MONGODB_URI = process.env.MONGODB_URI;
export const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
export const HOME_DIR = '/home/fake';

export const WORKGROUP_TOOLS = 'agent-workgroup-tools';
export const ORCHESTRATOR_TOOLS = 'agent-workgroup-orchestrator-tools';
export const MEMBER_TOOLS = 'agent-workgroup-member-tools';

export const MESSAGE_FIELDS = `id slug subject description sender receivers unreadForHuman delivery createdAt`;

export const WORKGROUP_FIELDS = `
  id name status controllerId workspaceId worktreeMode initNewWorktree
  worktreePath worktreeBranch worktreeCleanupState worktreeCleanupError
  worktreeCleanupAttemptedAt worktreeRemovedAt createdAt unreadForHuman
  members {
    id slug kind subject state sessionId failReason createdAt destroyedAt
    worktreeMode worktreeScope worktreePath worktreeBranch
    agentConfig { acpServerType modeId modelId }
  }
  messages { ${MESSAGE_FIELDS} }
`;

export const SUMMARIES = `
  query WorkgroupSummaries($archived: Boolean) {
    workgroupSummaries(archived: $archived) {
      id name status createdAt unreadForHuman memberCount
    }
  }
`;

export const CREATE_WORKGROUP = `
  mutation CreateWorkgroup($input: CreateWorkgroupInput!) {
    createWorkgroup(input: $input) { ${WORKGROUP_FIELDS} }
  }
`;

export const WORKGROUP = `
  query Workgroup($id: ID!) { workgroup(id: $id) { ${WORKGROUP_FIELDS} } }
`;

export const SEND_MESSAGE = `
  mutation SendWorkgroupMessage($id: ID!, $input: WorkgroupMessageInput!) {
    sendWorkgroupMessage(id: $id, input: $input) { ${MESSAGE_FIELDS} }
  }
`;

export const SESSION = `
  query Session($id: ID!) {
    session(id: $id) {
      id status readOnlyReason
      queuedPrompts { id mode status content }
    }
  }
`;

export const WORKTREE_FIELDS = `
  id memberSlug subject kind memberState sessionId sessionStatus acpServerType
  worktreeBranch worktreePath activeSessionCount cleanupState cleanupError
  cleanupAttemptedAt removedAt cleanupRetryable
`;

export const WORKTREES = `
  query WorkgroupWorktrees($id: ID!) { workgroupWorktrees(id: $id) { ${WORKTREE_FIELDS} } }
`;

export const SHARED = `
  query WorkgroupSharedWorktree($id: ID!) {
    workgroupSharedWorktree(id: $id) {
      worktreePath worktreeBranch activeSessionCount cleanupState cleanupError
      cleanupAttemptedAt removedAt cleanupRetryable
    }
  }
`;

export const DESTROY_RESULT = `
  destroyed failed skipped rejected
  results { id memberSlug success skipped rejected error }
  shared { success skipped rejected error }
`;

export const DESTROY_ONE = `
  mutation DestroyWorktree($id: ID!, $memberId: ID!) {
    destroyWorkgroupWorktree(id: $id, memberId: $memberId) { ${DESTROY_RESULT} }
  }
`;

export const DESTROY_ALL = `
  mutation DestroyWorktrees($id: ID!) {
    destroyWorkgroupWorktrees(id: $id) { ${DESTROY_RESULT} }
  }
`;

export const ARCHIVE_WORKGROUP = `
  mutation ArchiveWorkgroup($id: ID!, $destroyWorktrees: Boolean) {
    archiveWorkgroup(id: $id, destroyWorktrees: $destroyWorktrees) {
      id status members { slug state }
    }
  }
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

export function gqlRequest(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  workspaceId?: string,
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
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

export const AGENT_API_BASE = API_URL.replace(/\/graphql\/?$/, '');

/** 内部端点（开户/团队租户）；缺 INTERNAL_API_TOKEN 时显式失败 */
export async function internalApi(
  path: string,
  method: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; body: any }> {
  const token = process.env.INTERNAL_API_TOKEN;
  expect(token, 'INTERNAL_API_TOKEN 缺失').toBeTruthy();
  const res = await fetch(`${AGENT_API_BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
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
    const value = await Promise.resolve(fn());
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
  /** controller 收到的命令时序（acp:cancel / acp:stop / git:worktree:* / fs:remove-dir） */
  events: string[];
  /** controller 收到的注入消息（acp:message），at 用于与 cancel 判先后 */
  messages: Array<{
    sessionId: string;
    message: { content?: unknown; parts?: unknown };
    at: number;
  }>;
  /** 命令/消息时序（at 为到达 controller 的时间） */
  timeline: Array<{ event: string; at: number }>;
  flags: {
    respondAcpCheck: boolean;
    gitRemoveSuccess: boolean;
    fsRemoveSuccess: boolean;
    failWorktreeAdd: boolean;
    /** true = 不响应 acp:cancel（打断超时用例） */
    ignoreCancel: boolean;
    startDelayMs: number;
  };
}

function expandTilde(value: string): string {
  return value.startsWith('~/') ? `${HOME_DIR}/${value.slice(2)}` : value;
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
  client.on('git:worktree:add', async (data: { requestId: string; worktreePath: string; branch?: string }) => {
    fake.events.push('git:worktree:add');
    if (fake.flags.startDelayMs) await sleep(fake.flags.startDelayMs);
    if (fake.flags.failWorktreeAdd) {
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
  client.on('git:worktree:remove', (data: { requestId: string }) => {
    fake.events.push('git:worktree:remove');
    client.emit('git:worktree:remove:result', {
      requestId: data.requestId,
      success: fake.flags.gitRemoveSuccess,
      ...(fake.flags.gitRemoveSuccess ? {} : { error: 'git worktree remove failed' }),
    });
  });
  client.on('fs:remove-dir', (data: { requestId: string }) => {
    fake.events.push('fs:remove-dir');
    client.emit('fs:remove-dir:result', {
      requestId: data.requestId,
      success: fake.flags.fsRemoveSuccess,
      ...(fake.flags.fsRemoveSuccess ? {} : { error: 'permission denied' }),
    });
  });
  client.on('acp:message', (payload: { sessionId: string; message: { content?: unknown } }) => {
    fake.messages.push({ ...payload, at: Date.now() });
    fake.timeline.push({ event: 'acp:message', at: Date.now() });
  });
  client.on('acp:cancel', (payload: { sessionId: string }) => {
    fake.events.push('acp:cancel');
    fake.timeline.push({ event: 'acp:cancel', at: Date.now() });
    if (fake.flags.ignoreCancel) return;
    // 模拟安全中断：当前回合结束（触发 idle 边沿）
    client.emit('acp:prompt:complete', { sessionId: payload.sessionId, stopReason: 'cancelled' });
  });
  client.on('acp:start', async (data: StartEvent) => {
    fake.starts.push(data);
    if (fake.flags.startDelayMs) await sleep(fake.flags.startDelayMs);
    client.emit('acp:start:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: true,
      externalSessionId: `ext_${fake.tag}_${data.sessionId}`,
    });
  });
  client.on('acp:stop', (data: { sessionId: string }) => {
    fake.events.push('acp:stop');
    client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_close' });
  });

  const heartbeat = setInterval(() => {
    if (client.connected) client.emit('heartbeat');
  }, 30_000);
  client.on('disconnect', () => clearInterval(heartbeat));
}

/** 在指定工作区上下文创建控制器 key（团队工作区夹具） */
export async function createControllerKeyRaw(
  token: string,
  workspaceId?: string,
): Promise<string> {
  const key = await gql<{ createControllerKey: { rawKey: string } }>(
    CREATE_KEY,
    { input: { name: `wgstb-key-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type: 'local' } },
    token,
    workspaceId,
  );
  return key.createControllerKey.rawKey;
}

export async function registerFakeController(
  token: string,
  tag: string,
  overrides: Partial<FakeController['flags']> = {},
  opts: { rawKey?: string } = {},
): Promise<FakeController> {
  const rawKey = opts.rawKey ?? (await createControllerKeyRaw(token));
  const fake: FakeController = {
    client: undefined as unknown as ClientSocket,
    controllerId: '',
    rawKey,
    tag,
    starts: [],
    events: [],
    messages: [],
    timeline: [],
    flags: {
      respondAcpCheck: true,
      gitRemoveSuccess: true,
      fsRemoveSuccess: true,
      failWorktreeAdd: false,
      ignoreCancel: false,
      startDelayMs: 0,
      ...overrides,
    },
  };
  const client = createClient();
  fake.client = client;
  attachFakeHandlers(fake, client);
  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', {
    key: fake.rawKey,
    hostname: `wgstb-${tag}-host`,
    version: '2.20.0',
    homeDir: HOME_DIR,
    platform: 'linux',
  });
  fake.controllerId = (await registered).controllerId;
  return fake;
}

let callSeq = 0;

export async function mcpCall(
  fake: FakeController,
  token: string,
  sessionId: string,
  serverName: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any }> {
  const requestId = `wgstb_${++callSeq}`;
  const response = await new Promise<{ status: number; body: any }>((resolve, reject) => {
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

const workspaceIdByController = new Map<string, string>();

export async function ensureWorkspace(
  token: string,
  fake: FakeController,
  workspaceHeaderId?: string,
): Promise<string> {
  const cacheKey = `${fake.controllerId}:${workspaceHeaderId ?? 'personal'}`;
  const cached = workspaceIdByController.get(cacheKey);
  if (cached) return cached;
  const name = `ws-${fake.controllerId.slice(-6)}-${Date.now().toString(36)}`;
  const created = await gql<{ createWorkspace: { id: string } }>(
    CREATE_WORKSPACE,
    { input: { controllerId: fake.controllerId, path: `${HOME_DIR}/${name}` } },
    token,
    workspaceHeaderId,
  );
  workspaceIdByController.set(cacheKey, created.createWorkspace.id);
  return created.createWorkspace.id;
}

export interface WorkgroupFixture {
  id: string;
  name: string;
  workspaceId: string;
  view: any;
  orchestratorSessionId: string;
  orchestratorToken: string;
  fake: FakeController;
  token: string;
}

export async function createWorkgroup(
  token: string,
  fake: FakeController,
  input: Record<string, unknown> = {},
  workspaceHeaderId?: string,
): Promise<WorkgroupFixture> {
  const name = `wg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const workspaceId = await ensureWorkspace(token, fake, workspaceHeaderId);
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
    workspaceHeaderId,
  );
  const view = data.createWorkgroup;
  const orchestrator = memberBySlug(view, 'orchestrator');
  const start = await waitFor(
    () => fake.starts.find((entry) => entry.sessionId === orchestrator.sessionId),
    15_000,
    'orchestrator acp:start',
  );
  return {
    id: view.id,
    name,
    workspaceId,
    view,
    orchestratorSessionId: orchestrator.sessionId,
    orchestratorToken: start.mcpEndpoint?.token as string,
    fake,
    token,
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

export async function querySummaries(
  token: string,
  archived?: boolean,
): Promise<any[]> {
  return (
    await gql<any>(
      SUMMARIES,
      archived === undefined ? {} : { archived },
      token,
    )
  ).workgroupSummaries;
}

export async function querySession(token: string, id: string): Promise<any | null> {
  return (await gql<any>(SESSION, { id }, token)).session;
}

export async function sendMessage(
  token: string,
  id: string,
  input: Record<string, unknown>,
  workspaceId?: string,
): Promise<any> {
  return (await gql<any>(SEND_MESSAGE, { id, input }, token, workspaceId)).sendWorkgroupMessage;
}

/** MCP tools/list（读工具参数面断言） */
export async function mcpToolsList(
  fake: FakeController,
  token: string,
  sessionId: string,
  serverName: string,
): Promise<Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }>> {
  const requestId = `wgstb_tools_${++callSeq}`;
  const response = await new Promise<{ status: number; body: any }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`MCP tools/list timeout: ${requestId}`)), 30_000);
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
      body: { jsonrpc: '2.0', id: ++callSeq, method: 'tools/list' },
    });
  });
  expect(response.status).toBe(200);
  return response.body?.result?.tools ?? [];
}

/**
 * 逐轮驱动队列消费：idle 边沿每次至多派发一条，因此按「运行 → 结束」循环推进，
 * 直到目标条数送达（禁止固定 sleep 断言）。
 */
export async function drainQueuedMessages(
  fake: FakeController,
  token: string,
  sessionId: string,
  expectedTotal: number,
  timeoutMs = 45_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (injectedMessages(fake, sessionId).length >= expectedTotal) return;
    const status = (await querySession(token, sessionId))?.status;
    if (status !== 'running') {
      await runPrompt(fake, sessionId);
      await waitFor(
        async () => ((await querySession(token, sessionId))?.status === 'running' ? true : undefined),
        10_000,
        'session running while draining queue',
      );
    }
    const before = injectedMessages(fake, sessionId).length;
    await completePrompt(fake, sessionId);
    try {
      await waitFor(
        () => (injectedMessages(fake, sessionId).length > before ? true : undefined),
        6_000,
        'queue dispatch progress',
      );
    } catch {
      // 该轮未消费（门控/在途）：继续下一轮
    }
  }
  if (injectedMessages(fake, sessionId).length < expectedTotal) {
    throw new Error(
      `queue drain timeout: expected ${expectedTotal}, got ${injectedMessages(fake, sessionId).length}`,
    );
  }
}

export async function createMemberViaMcp(
  wg: WorkgroupFixture,
  slug: string,
  worktreeMode?: string,
): Promise<{ isError: boolean; data: any }> {
  return mcpCall(wg.fake, wg.orchestratorToken, wg.orchestratorSessionId, ORCHESTRATOR_TOOLS, 'role_create', {
    slug,
    subject: slug,
    initial_prompt: '实现',
    ...(worktreeMode ? { worktree_mode: worktreeMode } : {}),
  });
}

export async function destroyMember(token: string, groupId: string, memberId: string): Promise<any> {
  return (await gql<any>(DESTROY_ONE, { id: groupId, memberId }, token)).destroyWorkgroupWorktree;
}

export async function destroyWorktrees(token: string, id: string): Promise<any> {
  return (await gql<any>(DESTROY_ALL, { id }, token)).destroyWorkgroupWorktrees;
}

export async function archiveWorkgroup(
  token: string,
  id: string,
  destroyWorktrees: boolean,
): Promise<any> {
  return (
    await gql<any>(ARCHIVE_WORKGROUP, { id, destroyWorktrees }, token)
  ).archiveWorkgroup;
}

export async function runPrompt(fake: FakeController, sessionId: string): Promise<void> {
  fake.client.emit('acp:prompt:start', { sessionId });
}

export async function completePrompt(fake: FakeController, sessionId: string): Promise<void> {
  fake.client.emit('acp:prompt:complete', { sessionId, stopReason: 'end_turn' });
}

export function injectedMessages(fake: FakeController, sessionId: string): string[] {
  return fake.messages
    .filter((entry) => entry.sessionId === sessionId)
    .map((entry) => String(entry.message?.content ?? ''));
}

export function commandCount(fake: FakeController, event: string): number {
  return fake.events.filter((entry) => entry === event).length;
}

/* ------------------------------------------------------------------ */
/* DB 直读/直写（仅用于历史行、清理状态、会话终态与回滚锁等无法走正常入口的变体） */
/* ------------------------------------------------------------------ */

export function dbCollection(name: string) {
  if (!mongoose.connection.db) {
    throw new Error('MONGODB_URI 未配置，DB 夹具不可用');
  }
  return mongoose.connection.db.collection(name);
}

export async function readGroupDoc(id: string) {
  return dbCollection('workgroups').findOne({ _id: new mongoose.Types.ObjectId(id) });
}

export async function readMemberDoc(id: string) {
  return dbCollection('workgroupmembers').findOne({ _id: new mongoose.Types.ObjectId(id) });
}

export async function readMessageDoc(slug: string) {
  return dbCollection('workgroupmessages').findOne({ slug });
}

export async function readSessionDoc(id: string) {
  return dbCollection('sessions').findOne({ _id: new mongoose.Types.ObjectId(id) });
}

export async function readQueueDocs(sessionId: string) {
  return dbCollection('sessionqueuedprompts')
    .find({ sessionId: new mongoose.Types.ObjectId(sessionId) })
    .sort({ createdAt: 1 })
    .toArray();
}

export async function setMemberState(
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await dbCollection('workgroupmembers').updateOne(
    { _id: new mongoose.Types.ObjectId(id) },
    { $set: patch },
  );
}

export async function setCleanupState(
  id: string,
  patch: { state: string; attemptedAt?: Date | null; error?: string | null },
): Promise<void> {
  await dbCollection('workgroupmembers').updateOne(
    { _id: new mongoose.Types.ObjectId(id) },
    {
      $set: {
        worktreeCleanupState: patch.state,
        worktreeCleanupAttemptedAt: patch.attemptedAt ?? null,
        worktreeCleanupError: patch.error ?? null,
      },
    },
  );
}

export async function setSharedCleanupState(
  id: string,
  patch: { state: string; attemptedAt?: Date | null; error?: string | null },
): Promise<void> {
  await dbCollection('workgroups').updateOne(
    { _id: new mongoose.Types.ObjectId(id) },
    {
      $set: {
        worktreeCleanupState: patch.state,
        worktreeCleanupAttemptedAt: patch.attemptedAt ?? null,
        worktreeCleanupError: patch.error ?? null,
      },
    },
  );
}

export async function setSessionStatus(id: string, status: string, statusSeq = 1): Promise<void> {
  await dbCollection('sessions').updateOne(
    { _id: new mongoose.Types.ObjectId(id) },
    { $set: { status, statusSeq } },
  );
}

export async function publishStatus(event: {
  sessionId: string;
  status: string;
  statusSeq?: number;
  promptCompleted?: boolean;
  error?: string;
}): Promise<void> {
  const redis = new Redis(REDIS_URL);
  try {
    await redis.publish(
      'session:status',
      JSON.stringify({
        sessionId: event.sessionId,
        status: event.status,
        statusSeq: event.statusSeq ?? 1,
        promptCompleted: event.promptCompleted ?? false,
        ...(event.error ? { error: event.error } : {}),
      }),
    );
  } finally {
    redis.disconnect();
  }
}

export async function acquireRevertLock(sessionId: string): Promise<void> {
  const redis = new Redis(REDIS_URL);
  try {
    await redis.set(`session:revert-lock:${sessionId}`, '1', 'EX', 120);
  } finally {
    redis.disconnect();
  }
}

export async function releaseRevertLock(sessionId: string): Promise<void> {
  const redis = new Redis(REDIS_URL);
  try {
    await redis.del(`session:revert-lock:${sessionId}`);
  } finally {
    redis.disconnect();
  }
}

export async function seedLegacyMessage(input: {
  userId: string;
  tenantId: string;
  workgroupId: string;
  slug: string;
  subject?: string;
  description?: string;
  body?: string;
  senderSlug?: string;
  receiverSlugs?: string[];
}) {
  return dbCollection('workgroupmessages').insertOne({
    userId: new mongoose.Types.ObjectId(input.userId),
    tenantId: new mongoose.Types.ObjectId(input.tenantId),
    workgroupId: new mongoose.Types.ObjectId(input.workgroupId),
    slug: input.slug,
    subject: input.subject ?? '历史消息',
    description: input.description ?? '无 delivery 字段',
    body: input.body ?? 'body',
    senderSlug: input.senderSlug ?? 'orchestrator',
    receiverSlugs: input.receiverSlugs ?? [],
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

export async function waitMemberState(
  token: string,
  groupId: string,
  slug: string,
  state: string,
  timeoutMs = 20_000,
): Promise<any> {
  return waitFor(
    async () => {
      const view = await queryWorkgroup(token, groupId);
      const member = view?.members?.find((entry: any) => entry.slug === slug);
      return member?.state === state ? member : undefined;
    },
    timeoutMs,
    `member ${slug} state=${state}`,
  );
}

/** 等待下一次 acp:start 并返回 agent-api 侧 sessionId（role_create 返回前拿不到新会话 id 时使用） */
export function nextAcpStartSession(
  fake: FakeController,
  predicate?: (start: StartEvent) => boolean,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timeout waiting for acp:start')), 20_000);
    const handler = (data: StartEvent) => {
      if (predicate && !predicate(data)) return;
      clearTimeout(timer);
      fake.client.off('acp:start', handler);
      resolve(data.sessionId);
    };
    fake.client.on('acp:start', handler);
  });
}
