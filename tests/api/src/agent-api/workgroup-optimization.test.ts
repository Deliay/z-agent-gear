import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import Redis from 'ioredis';
import mongoose from 'mongoose';
import { createFrontUser, type FrontUser } from '../support/front-users.js';

/**
 * Workgroup 优化（Issue #648）API 集成测试 —— API-WGH* / API-WGC* / API-WGWT* / API-WGAR*。
 *
 * 前置：`aspire start && aspire wait agent-api controller-api`，并注入 API_URL / CONTROLLER_API_URL /
 * INTERNAL_API_TOKEN（开户）与 MONGODB_URI（存量夹具、清理状态直写；Aspire 自签 TLS 需追加
 * `tlsAllowInvalidCertificates=true`）。缺 MONGODB_URI 时仅 DB 夹具用例显式跳过并标注。
 *
 * 与 spec `docs/engineering/proposals/20261130-feat-workgroup-optimization/spec-workgroup-optimization-api.md`
 * 一一对应；fake controller 经 Socket.IO 直连 controller-api，MCP 工具经 `mcp:request`/`mcp:response` 中继。
 */

const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const MONGODB_URI = process.env.MONGODB_URI;
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const HAS_IDLE_ENV = Boolean(MONGODB_URI && process.env.REDIS_URL);

const ORCHESTRATOR_TOOLS = 'agent-workgroup-orchestrator-tools';
const WORKGROUP_TOOLS = 'agent-workgroup-tools';
const WORKGROUP_MEMBER_TOOLS = 'agent-workgroup-member-tools';

function gqlRequest(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });
}

async function gql<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
): Promise<T> {
  const res = await gqlRequest(query, variables, token);
  const body = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
  expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
  return body.data as T;
}

async function gqlError(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
): Promise<string> {
  const res = await gqlRequest(query, variables, token);
  const body = (await res.json()) as { errors?: Array<{ message: string }> };
  return body.errors?.[0]?.message ?? '';
}

/** 原始 GraphQL 响应（错误矩阵用例需要 extensions.code / details） */
async function gqlRaw<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
): Promise<{
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string; details?: any } }>;
}> {
  const res = await gqlRequest(query, variables, token);
  return (await res.json()) as {
    data?: T;
    errors?: Array<{ message: string; extensions?: { code?: string; details?: any } }>;
  };
}

function createClient(): ClientSocket {
  return SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
}

function waitForEvent<T = unknown>(socket: ClientSocket, event: string, timeoutMs = 15_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(fn: () => T | undefined, timeoutMs: number, label: string): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = fn();
    if (value !== undefined) return value;
    await sleep(200);
  }
  throw new Error(`Timeout waiting for ${label}`);
}

interface StartEvent {
  requestId: string;
  sessionId: string;
  serverType?: string;
  modeId?: string;
  modelId?: string;
  mcpEndpoint?: { token: string; serverNames: string[] };
}

interface FakeController {
  client: ClientSocket;
  controllerId: string;
  /** 注册用 raw key（重连复用同一控制器） */
  rawKey: string;
  tag: string;
  starts: StartEvent[];
  /** controller 收到的命令时序（acp:stop / acp:cancel / acp:set-model / acp:message / ...） */
  events: string[];
  /** 带会话维度的事件日志（换模型命令顺序断言用，避免其他会话事件污染） */
  eventLog: Array<{ type: string; sessionId?: string }>;
  /** acp:set-mode 下发记录（含 sessionId） */
  setModes: Array<{ sessionId: string; modeId: string }>;
  /** acp:set-model 下发记录（含 sessionId） */
  setModels: Array<{ sessionId: string; modelId: string }>;
  /** acp:message 投递记录（续跑提示断言） */
  messages: Array<{ sessionId?: string; message?: { content?: unknown } }>;
  probes: Array<{ serverType: string }>;
  flags: {
    respondAcpCheck: boolean;
    respondProbe: boolean;
    /** 探测成功但清单为空（兼容探测不到清单的 harness，API-WGC6） */
    emptyProbeOptions: boolean;
    gitRemoveSuccess: boolean;
    fsRemoveSuccess: boolean;
    /** acp:resume 受理应答（false = 不应答，覆盖恢复失败变体） */
    respondResume: boolean;
    /** acp:resume 受理结果（false = 控制器受理失败变体） */
    resumeSuccess: boolean;
  };
  toolRequests: Array<{
    serverName: string;
    sessionId: string;
    token: string;
    body: Record<string, any>;
  }>;
}

const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { key { id name } rawKey }
  }
`;

const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id controllerId path name }
  }
`;

const WORKGROUP_FIELDS = `
  id name status controllerId workspaceId initNewWorktree createdAt unreadForHuman
  members {
    id slug kind subject state sessionId failReason createdAt destroyedAt
    agentConfig { acpServerType modeId modelId }
  }
  messages { id slug subject description sender receivers unreadForHuman createdAt }
`;

const CREATE_WORKGROUP = `
  mutation CreateWorkgroup($input: CreateWorkgroupInput!) {
    createWorkgroup(input: $input) { ${WORKGROUP_FIELDS} }
  }
`;

const WORKGROUP = `
  query Workgroup($id: ID!) { workgroup(id: $id) { ${WORKGROUP_FIELDS} } }
`;

const WORKGROUPS = `query Workgroups($archived: Boolean) { workgroups(archived: $archived) { ${WORKGROUP_FIELDS} } }`;

const MEMBER_RUNTIME_FIELDS = `
  statusUpdatedAt sessionStatus lastSessionActivityAt idleActionCount idleActionAt idleStalled
`;

const WORKGROUP_RUNTIME = `
  query WorkgroupRuntime($id: ID!) {
    workgroup(id: $id) {
      id name status
      members {
        id slug kind subject state sessionId failReason createdAt destroyedAt
        ${MEMBER_RUNTIME_FIELDS}
        agentConfig { acpServerType modeId modelId }
      }
      messages { id slug subject description sender receivers unreadForHuman createdAt }
    }
  }
`;

const NUDGE_MEMBER = `
  mutation NudgeMember($id: ID!, $memberId: ID!, $note: String) {
    nudgeWorkgroupMember(id: $id, memberId: $memberId, note: $note) {
      id slug subject description sender receivers unreadForHuman createdAt
    }
  }
`;

const WORKTREE_FIELDS = `
  id memberSlug subject kind memberState sessionId sessionStatus acpServerType
  worktreeBranch worktreePath cleanupState cleanupError cleanupAttemptedAt removedAt
`;

const WORKTREES = `
  query WorkgroupWorktrees($id: ID!) { workgroupWorktrees(id: $id) { ${WORKTREE_FIELDS} } }
`;

const DESTROY_RESULT = `
  destroyed failed skipped rejected
  results { id memberSlug success skipped rejected error }
`;

const DESTROY_ONE = `
  mutation DestroyWorktree($id: ID!, $memberId: ID!) {
    destroyWorkgroupWorktree(id: $id, memberId: $memberId) { ${DESTROY_RESULT} }
  }
`;

const DESTROY_ALL = `
  mutation DestroyWorktrees($id: ID!) {
    destroyWorkgroupWorktrees(id: $id) { ${DESTROY_RESULT} }
  }
`;

const ARCHIVE_WORKGROUP = `
  mutation ArchiveWorkgroup($id: ID!, $destroyWorktrees: Boolean) {
    archiveWorkgroup(id: $id, destroyWorktrees: $destroyWorktrees) {
      id status members { slug state }
    }
  }
`;

const DELETE_WORKGROUP = `
  mutation DeleteWorkgroup($id: ID!, $destroyWorktrees: Boolean) {
    deleteWorkgroup(id: $id, destroyWorktrees: $destroyWorktrees)
  }
`;

const SESSION = `
  query Session($id: ID!) {
    session(id: $id) { id status worktreePath worktreeBranch readOnlyReason }
  }
`;

const RESUME_SESSION = `
  mutation ResumeSession($id: ID!) {
    resumeSession(id: $id) { success status error }
  }
`;

const SEND_SESSION_MESSAGE = `
  mutation SendSessionMessage($sessionId: ID!, $content: String!) {
    sendSessionMessage(sessionId: $sessionId, content: $content) { id }
  }
`;

const CANCEL_GENERATION = `
  mutation CancelGeneration($sessionId: ID!) { cancelGeneration(sessionId: $sessionId) }
`;

function attachFakeHandlers(fake: FakeController, client: ClientSocket): void {
  client.on('acp:check', (data: { requestId: string }) => {
    if (!fake.flags.respondAcpCheck) return;
    client.emit('acp:check:result', {
      requestId: data.requestId,
      servers: [
        { type: 'opencode', available: true, version: '1.0.0' },
        { type: 'kimi_code', available: true, version: '1.0.0' },
        { type: 'gemini_cli', available: false, version: '1.0.0' },
      ],
    });
  });
  client.on('acp:probe-options', (data: { requestId: string; serverType: string }) => {
    fake.probes.push({ serverType: data.serverType });
    if (!fake.flags.respondProbe) return;
    client.emit('acp:probe-options:result', {
      requestId: data.requestId,
      serverType: data.serverType,
      success: true,
      modes: fake.flags.emptyProbeOptions
        ? []
        : [
            { id: 'build', name: 'Build' },
            { id: 'plan', name: 'Plan', description: '规划' },
          ],
      availableModels: fake.flags.emptyProbeOptions
        ? []
        : [
            { id: 'mimo', name: 'MiMo' },
            { id: 'gpt', name: 'GPT', provider: 'openai' },
          ],
      currentModeId: fake.flags.emptyProbeOptions ? null : 'build',
      currentModelId: fake.flags.emptyProbeOptions ? null : 'mimo',
    });
  });
  client.on('git:check', (data: { requestId: string }) => {
    client.emit('git:check:result', { requestId: data.requestId, isGitRepo: true });
  });
  client.on('git:worktree:add', (data: { requestId: string; worktreePath: string }) => {
    fake.events.push('git:worktree:add');
    client.emit('git:worktree:add:result', {
      requestId: data.requestId,
      success: true,
      worktreePath: data.worktreePath,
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
  client.on('acp:start', (data: StartEvent) => {
    fake.starts.push(data);
    client.emit('acp:start:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: true,
      externalSessionId: `ext_${fake.tag}_${data.sessionId}`,
    });
  });
  client.on('acp:cancel', (data: { sessionId: string }) => {
    // 人工催促/停滞告警不应下发 cancel（API-WGRI2）；记录但不回包。
    fake.events.push('acp:cancel');
    fake.eventLog.push({ type: 'acp:cancel', sessionId: data.sessionId });
  });
  client.on('acp:set-mode', (data: { sessionId: string; modeId: string }) => {
    fake.events.push('acp:set-mode');
    fake.eventLog.push({ type: 'acp:set-mode', sessionId: data.sessionId });
    fake.setModes.push({ sessionId: data.sessionId, modeId: data.modeId });
  });
  client.on('acp:set-model', (data: { sessionId: string; modelId: string }) => {
    fake.events.push('acp:set-model');
    fake.eventLog.push({ type: 'acp:set-model', sessionId: data.sessionId });
    fake.setModels.push({ sessionId: data.sessionId, modelId: data.modelId });
  });
  client.on('acp:message', (data: { sessionId?: string; message?: { content?: unknown } }) => {
    fake.events.push('acp:message');
    fake.eventLog.push({ type: 'acp:message', sessionId: data.sessionId });
    fake.messages.push(data);
  });
  client.on('acp:stop', (data: { sessionId: string }) => {
    fake.events.push('acp:stop');
    client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_close' });
  });
  client.on('acp:resume', (data: { requestId: string; sessionId: string }) => {
    fake.events.push('acp:resume');
    if (!fake.flags.respondResume) return;
    client.emit('acp:resume:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: fake.flags.resumeSuccess,
      ...(fake.flags.resumeSuccess
        ? { externalSessionId: `ext_${fake.tag}_${data.sessionId}` }
        : { error: 'ACP_RESUME_FAILED' }),
    });
  });
  client.on('mcp:request', (data: FakeController['toolRequests'][number]) => {
    fake.toolRequests.push(data);
  });

  const heartbeat = setInterval(() => {
    if (client.connected) client.emit('heartbeat');
  }, 30_000);
  client.on('disconnect', () => clearInterval(heartbeat));
}

/** 建连并注册（复用 `fake.rawKey`，支持断线后重连同一控制器） */
async function connectFake(fake: FakeController): Promise<void> {
  const client = createClient();
  fake.client = client;
  attachFakeHandlers(fake, client);
  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', {
    key: fake.rawKey,
    hostname: `wgo-${fake.tag}-host`,
    version: '2.20.0',
    homeDir: '/home/fake',
    platform: 'linux',
  });
  fake.controllerId = (await registered).controllerId;
}

async function registerFakeController(
  token: string,
  tag: string,
  overrides: Partial<FakeController['flags']> = {},
): Promise<FakeController> {
  const key = await gql<{ createControllerKey: { rawKey: string } }>(
    CREATE_KEY,
    { input: { name: `wgo-${tag}-${Date.now()}`, type: 'local' } },
    token,
  );
  const fake: FakeController = {
    client: undefined as unknown as ClientSocket,
    controllerId: '',
    rawKey: key.createControllerKey.rawKey,
    tag,
    starts: [],
    events: [],
    eventLog: [],
    setModes: [],
    setModels: [],
    messages: [],
    probes: [],
    flags: {
      respondAcpCheck: true,
      respondProbe: true,
      emptyProbeOptions: false,
      gitRemoveSuccess: true,
      fsRemoveSuccess: true,
      respondResume: true,
      resumeSuccess: true,
      ...overrides,
    },
    toolRequests: [],
  };
  await connectFake(fake);
  return fake;
}

let callSeq = 0;

async function relayMcpTool(
  fake: FakeController,
  token: string,
  sessionId: string,
  serverName: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ status: number; body: any }> {
  const requestId = `wg_${++callSeq}`;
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

async function relayOrchestratorTool(
  fake: FakeController,
  token: string,
  sessionId: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ status: number; body: any }> {
  return relayMcpTool(fake, token, sessionId, ORCHESTRATOR_TOOLS, name, args);
}

async function callWorkgroupTool(
  fake: FakeController,
  token: string,
  sessionId: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any }> {
  const response = await relayMcpTool(fake, token, sessionId, WORKGROUP_TOOLS, name, args);
  expect(response.status).toBe(200);
  const result = response.body?.result;
  if (!result) {
    throw new Error(`MCP tool ${name} failed: ${JSON.stringify(response.body)}`);
  }
  const text = result.content?.[0]?.text;
  return { isError: result.isError === true, data: text ? JSON.parse(text) : null };
}

async function callMemberTool(
  fake: FakeController,
  token: string,
  sessionId: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any }> {
  const response = await relayMcpTool(fake, token, sessionId, WORKGROUP_MEMBER_TOOLS, name, args);
  expect(response.status).toBe(200);
  const result = response.body?.result;
  if (!result) {
    throw new Error(`MCP tool ${name} failed: ${JSON.stringify(response.body)}`);
  }
  const text = result.content?.[0]?.text;
  return { isError: result.isError === true, data: text ? JSON.parse(text) : null };
}

async function callOrchestratorTool(
  fake: FakeController,
  token: string,
  sessionId: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any }> {
  const response = await relayOrchestratorTool(fake, token, sessionId, name, args);
  expect(response.status).toBe(200);
  const result = response.body?.result;
  if (!result) {
    throw new Error(`MCP tool ${name} failed: ${JSON.stringify(response.body)}`);
  }
  const text = result.content?.[0]?.text;
  return { isError: result.isError === true, data: text ? JSON.parse(text) : null };
}

function memberBySlug(view: any, slug: string) {
  const member = (view.members as any[]).find((entry) => entry.slug === slug);
  expect(member, `member ${slug} not found`).toBeDefined();
  return member;
}

function sessionToken(fake: FakeController, sessionId: string): string {
  const start = fake.starts.find((entry) => entry.sessionId === sessionId);
  expect(start?.mcpEndpoint?.token, `no mcp token for session ${sessionId}`).toBeTruthy();
  return start!.mcpEndpoint!.token;
}

describe.skipIf(!process.env.INTERNAL_API_TOKEN || !MONGODB_URI)(
  'Workgroup 优化 API（#648）',
  () => {
  let user: FrontUser;
  let fake: FakeController;
  let controllerWorkspaceId: string;
  let db: mongoose.Connection | null = null;
  /** 每个 fake 控制器复用同一个工作区（控制器工作区上限 10，逐用例新建会触顶） */
  const workspaceIdByController = new Map<string, string>();

  async function ensureWorkspace(fakeController: FakeController): Promise<string> {
    const cached = workspaceIdByController.get(fakeController.controllerId);
    if (cached) return cached;
    const name = `ws-${fakeController.controllerId.slice(-6)}-${Date.now().toString(36)}`;
    const workspace = await gql<{ createWorkspace: { id: string } }>(
      CREATE_WORKSPACE,
      { input: { controllerId: fakeController.controllerId, path: `/home/fake/${name}` } },
      user.token,
    );
    workspaceIdByController.set(fakeController.controllerId, workspace.createWorkspace.id);
    return workspace.createWorkspace.id;
  }

  async function memberRows(workgroupId: string) {
    return mongoose.connection
      .collection('workgroupmembers')
      .find({ workgroupId: new mongoose.Types.ObjectId(workgroupId) })
      .toArray();
  }

  async function newWorkgroup(
    fakeController: FakeController = fake,
    tag = 'wg',
    initNewWorktree?: boolean,
  ) {
    const name = `${tag}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const workspaceId = await ensureWorkspace(fakeController);
    const data = await gql<any>(
      CREATE_WORKGROUP,
      {
        input: {
          name,
          goal: 'ship it',
          controllerId: fakeController.controllerId,
          acpServerType: 'opencode',
          controllerWorkspaceId: workspaceId,
          ...(initNewWorktree === undefined ? {} : { initNewWorktree }),
        },
      },
      user.token,
    );
    const view = data.createWorkgroup;
    const orchestrator = memberBySlug(view, 'orchestrator');
    const start = await waitFor(
      () => fakeController.starts.find((entry) => entry.sessionId === orchestrator.sessionId),
      10_000,
      'orchestrator acp:start',
    );
    return {
      id: view.id as string,
      name,
      workspaceId,
      view,
      orchestratorSessionId: orchestrator.sessionId as string,
      orchestratorToken: start.mcpEndpoint?.token as string,
      fake: fakeController,
    };
  }

  beforeAll(async () => {
    user = await createFrontUser();
    fake = await registerFakeController(user.token, 'main');
    controllerWorkspaceId = await ensureWorkspace(fake);
    if (MONGODB_URI) {
      await mongoose.connect(MONGODB_URI);
      db = mongoose.connection;
    }
  }, 120_000);

  afterAll(async () => {
    fake?.client.disconnect();
    if (db) await mongoose.disconnect();
  }, 60_000);

  describe('4.1 编排检索（API-WGH*）', () => {
    it('API-WGH1: harness_list 仅返回 available=true 项且不新建会话', async () => {
      const wg = await newWorkgroup(fake, 'wgh1');
      const sessionCountBefore = await mongoose.connection
        .collection('sessions')
        .countDocuments({ workgroupInstanceId: new mongoose.Types.ObjectId(wg.id) });

      const result = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'harness_list',
      );
      expect(result.isError).toBe(false);
      expect((result.data.harnesses as any[]).map((entry) => entry.id).sort()).toEqual([
        'kimi_code',
        'opencode',
      ]);
      expect(result.data.harnesses.every((entry: any) => typeof entry.label === 'string')).toBe(
        true,
      );

      const sessionCountAfter = await mongoose.connection
        .collection('sessions')
        .countDocuments({ workgroupInstanceId: new mongoose.Types.ObjectId(wg.id) });
      expect(sessionCountAfter).toBe(sessionCountBefore);
    }, 60_000);

    it('API-WGH2: harness_options 返回模式/模型清单与默认值', async () => {
      const wg = await newWorkgroup(fake, 'wgh2');
      const result = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'harness_options',
        { harness: 'opencode' },
      );
      expect(result.isError).toBe(false);
      expect(result.data).toMatchObject({
        harness: 'opencode',
        defaultModeId: 'build',
        defaultModelId: 'mimo',
      });
      expect((result.data.modes as any[]).map((entry) => entry.id)).toEqual(['build', 'plan']);
      expect((result.data.models as any[]).map((entry) => entry.id)).toEqual(['mimo', 'gpt']);
    }, 60_000);

    it('API-WGH5: 未知 harness → HARNESS_NOT_AVAILABLE + availableHarnesses', async () => {
      const wg = await newWorkgroup(fake, 'wgh5');
      const result = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'harness_options',
        { harness: 'nope' },
      );
      expect(result.isError).toBe(true);
      expect(result.data.code).toBe('HARNESS_NOT_AVAILABLE');
      expect(Array.isArray(result.data.availableHarnesses)).toBe(true);
    }, 60_000);

    it('API-WGH4: 普通成员 / 无工作组作用域会话均无法执行编排工具（服务端未装配）', async () => {
      const wg = await newWorkgroup(fake, 'wgh4');
      const created = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        { slug: 'dev', subject: '开发', initial_prompt: '实现' },
      );
      expect(created.isError).toBe(false);
      const view = await gql<any>(WORKGROUP, { id: wg.id }, user.token);
      const dev = memberBySlug(view.workgroup, 'dev');
      const devToken = sessionToken(fake, dev.sessionId);

      // 契约 §3.2.1：orchestrator 工具仅 @orchestrator 会话签发。
      // 普通成员会话在 relay 层即因「未装配该服务」被拒绝；handler 内的
      // FORBIDDEN / SCOPE_REQUIRED 分支由 agent-api 单测锁定
      // （handler.test.ts T-WGMCP8 / orchestrator-tools.test.ts）。
      const forbidden = await relayOrchestratorTool(
        fake,
        devToken,
        dev.sessionId,
        'harness_list',
      );
      expect(forbidden.status).toBe(200);
      expect(forbidden.body.result).toBeUndefined();
      expect(forbidden.body.error).toMatchObject({
        code: 'SERVER_NOT_FOUND',
        message: 'Server not assembled in this session',
      });

      // 普通会话（无 workgroup scope）签发 token：直接创建普通会话
      const startPromise = waitForEvent<StartEvent>(fake.client, 'acp:start');
      const session = await gql<any>(
        'mutation CreateSession($input: CreateSessionInput!) { createSession(input: $input) { session { id } } }',
        {
          input: {
            controllerId: fake.controllerId,
            acpServerType: 'opencode',
            workspaceId: controllerWorkspaceId,
          },
        },
        user.token,
      );
      const plainSessionId = session.createSession.session.id;
      const start = await startPromise;
      expect(start.sessionId).toBe(plainSessionId);
      const noScope = await relayOrchestratorTool(
        fake,
        start.mcpEndpoint?.token as string,
        plainSessionId,
        'harness_list',
      );
      expect(noScope.body.error).toMatchObject({
        code: 'SERVER_NOT_FOUND',
        message: 'Server not assembled in this session',
      });
    }, 90_000);

    it('API-WGH3: 能力/选项探测失败 → HARNESS_OPTIONS_UNAVAILABLE（不返回空列表）', async () => {
      const offlineFake = await registerFakeController(user.token, 'offline-cap', {
        respondAcpCheck: false,
      });
      try {
        const wg = await newWorkgroup(offlineFake, 'wgh3');
        const result = await callOrchestratorTool(
          offlineFake,
          wg.orchestratorToken,
          wg.orchestratorSessionId,
          'harness_list',
        );
        expect(result.isError).toBe(true);
        expect(result.data).toMatchObject({ code: 'HARNESS_OPTIONS_UNAVAILABLE' });
        expect(String(result.data.message)).toMatch(/重试/);
        expect(result.data.harnesses).toBeUndefined();

        // ① 能力探测恢复但 ② 选项探测不应答 → harness_options 同样可重试报错
        offlineFake.flags.respondAcpCheck = true;
        offlineFake.flags.respondProbe = false;
        const options = await callOrchestratorTool(
          offlineFake,
          wg.orchestratorToken,
          wg.orchestratorSessionId,
          'harness_options',
          { harness: 'opencode' },
        );
        expect(options.isError).toBe(true);
        expect(options.data).toMatchObject({ code: 'HARNESS_OPTIONS_UNAVAILABLE' });
        expect(String(options.data.message)).toMatch(/重试/);
        expect(options.data.modes).toBeUndefined();
      } finally {
        offlineFake.client.disconnect();
      }
    }, 120_000);
  });

  describe('4.2 成员配置快照（API-WGC*）', () => {
    it('API-WGC1: 三项全有或全无；部分参数不落半成品', async () => {
      const wg = await newWorkgroup(fake, 'wgc1');
      const before = (await memberRows(wg.id)).length;

      const partial1 = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        { slug: 'p1', subject: 's', initial_prompt: 'x', acp_server_type: 'opencode' },
      );
      expect(partial1.isError).toBe(true);
      expect(partial1.data.code).toBe('INVALID_PARAMS');
      const partial2 = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        {
          slug: 'p2',
          subject: 's',
          initial_prompt: 'x',
          acp_server_type: 'opencode',
          mode_id: 'build',
        },
      );
      expect(partial2.isError).toBe(true);
      expect(partial2.data.code).toBe('INVALID_PARAMS');
      expect((await memberRows(wg.id)).length).toBe(before);

      const full = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        {
          slug: 'full',
          subject: 's',
          initial_prompt: 'x',
          acp_server_type: 'kimi_code',
          mode_id: 'build',
          model_id: 'mimo',
        },
      );
      expect(full.isError).toBe(false);
      // 契约 §3.2.3：role_create 回显 agent_config（MCP wire snake_case）；
      // #760 起追加 worktree_mode / worktree_scope 回执（缺省 INHERIT → 组 PER_MEMBER 派生 MEMBER_ISOLATED）
      expect(full.data).toEqual({
        slug: 'full',
        agent_config: { acpServerType: 'kimi_code', modeId: 'build', modelId: 'mimo' },
        worktree_mode: 'INHERIT',
        worktree_scope: 'MEMBER_ISOLATED',
      });
      const rows = await memberRows(wg.id);
      const fullRow = rows.find((row) => row.slug === 'full');
      expect(fullRow?.agentConfig).toMatchObject({
        acpServerType: 'kimi_code',
        modeId: 'build',
        modelId: 'mimo',
      });

      const inherit = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        { slug: 'inherit', subject: 's', initial_prompt: 'x' },
      );
      expect(inherit.isError).toBe(false);
      const inheritRow = (await memberRows(wg.id)).find((row) => row.slug === 'inherit');
      expect(inheritRow?.agentConfig ?? null).toBeNull();
    }, 120_000);

    it('API-WGC2/3: 覆盖 harness 实际生效；mode/model 留空取 harness 默认', async () => {
      const wg = await newWorkgroup(fake, 'wgc2');
      const createStart = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        {
          slug: 'kimi',
          subject: 'Kimi 角色',
          initial_prompt: '实现',
          acp_server_type: 'kimi_code',
          mode_id: '',
          model_id: '',
        },
      );
      expect(createStart.isError).toBe(false);
      expect(createStart.data).toEqual({
        slug: 'kimi',
        agent_config: { acpServerType: 'kimi_code', modeId: '', modelId: '' },
        // #760 起 role_create 追加 worktree_mode / worktree_scope 回执
        worktree_mode: 'INHERIT',
        worktree_scope: 'MEMBER_ISOLATED',
      });
      const view = await gql<any>(WORKGROUP, { id: wg.id }, user.token);
      const kimi = memberBySlug(view.workgroup, 'kimi');
      expect(kimi.agentConfig).toEqual({
        acpServerType: 'kimi_code',
        modeId: '',
        modelId: '',
      });
      const start = fake.starts.find((entry) => entry.sessionId === kimi.sessionId);
      expect(start?.serverType).toBe('kimi_code');
      expect(start).not.toHaveProperty('modeId');
      expect(start).not.toHaveProperty('modelId');
    }, 60_000);

    it('API-WGC4: 不可用 harness/mode/model 硬拒绝且无新成员行', async () => {
      const wg = await newWorkgroup(fake, 'wgc4');
      const before = (await memberRows(wg.id)).length;
      const cases: Array<[string, Record<string, unknown>, string]> = [
        [
          'bad-harness',
          { acp_server_type: 'nope', mode_id: '', model_id: '' },
          'HARNESS_NOT_AVAILABLE',
        ],
        [
          'bad-mode',
          { acp_server_type: 'opencode', mode_id: 'nope', model_id: '' },
          'MODE_NOT_AVAILABLE',
        ],
        [
          'bad-model',
          { acp_server_type: 'opencode', mode_id: '', model_id: 'nope' },
          'MODEL_NOT_AVAILABLE',
        ],
      ];
      for (const [slug, config, code] of cases) {
        const result = await callOrchestratorTool(
          fake,
          wg.orchestratorToken,
          wg.orchestratorSessionId,
          'role_create',
          { slug, subject: 's', initial_prompt: 'x', ...config },
        );
        expect(result.isError, slug).toBe(true);
        expect(result.data.code, slug).toBe(code);
      }
      expect((await memberRows(wg.id)).length).toBe(before);
    }, 90_000);

    it.skipIf(!MONGODB_URI)('API-WGC5: 存量成员无快照 → agentConfig=null（继承）', async () => {
      const wg = await newWorkgroup(fake, 'wgc5');
      await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        {
          slug: 'legacy',
          subject: 's',
          initial_prompt: 'x',
          acp_server_type: 'kimi_code',
          mode_id: '',
          model_id: '',
        },
      );
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { workgroupId: new mongoose.Types.ObjectId(wg.id), slug: 'legacy' },
          { $unset: { agentConfig: '' } },
        );
      const view = await gql<any>(WORKGROUP, { id: wg.id }, user.token);
      expect(memberBySlug(view.workgroup, 'legacy').agentConfig).toBeNull();
    }, 60_000);

    it('API-WGC6: 清单为空时跳过 mode/model 命中校验（acp_server_type 仍须可用）', async () => {
      const emptyFake = await registerFakeController(user.token, 'wgc6', {
        emptyProbeOptions: true,
      });
      try {
        const wg = await newWorkgroup(emptyFake, 'wgc6');
        // harness_options 对空清单仍成功（probedAt 非空），但 modes/models 为空数组
        const options = await callOrchestratorTool(
          emptyFake,
          wg.orchestratorToken,
          wg.orchestratorSessionId,
          'harness_options',
          { harness: 'opencode' },
        );
        expect(options.isError).toBe(false);
        expect(options.data.modes).toEqual([]);
        expect(options.data.models).toEqual([]);

        const created = await callOrchestratorTool(
          emptyFake,
          wg.orchestratorToken,
          wg.orchestratorSessionId,
          'role_create',
          {
            slug: 'empty-options',
            subject: '空清单',
            initial_prompt: '实现',
            acp_server_type: 'opencode',
            mode_id: 'not-in-empty-list',
            model_id: 'not-in-empty-list',
          },
        );
        expect(created.isError).toBe(false);
        expect(created.data.agent_config).toEqual({
          acpServerType: 'opencode',
          modeId: 'not-in-empty-list',
          modelId: 'not-in-empty-list',
        });
        const row = (await memberRows(wg.id)).find((entry) => entry.slug === 'empty-options');
        expect(row?.agentConfig).toMatchObject({
          acpServerType: 'opencode',
          modeId: 'not-in-empty-list',
          modelId: 'not-in-empty-list',
        });
      } finally {
        emptyFake.client.disconnect();
      }
    }, 90_000);
  });

  describe('4.3 Worktree 清理（API-WGWT*）', () => {
    async function workgroupWithRole(tag: string) {
      const wg = await newWorkgroup(fake, tag);
      const created = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        { slug: 'dev', subject: '开发', initial_prompt: '实现' },
      );
      expect(created.isError).toBe(false);
      const view = await gql<any>(WORKGROUP, { id: wg.id }, user.token);
      const dev = memberBySlug(view.workgroup, 'dev');
      return { ...wg, dev, devSessionId: dev.sessionId as string };
    }

    it('API-WGWT1: 列表含已销毁成员、sessionStatus/harness 装配，HUMAN 不出行', async () => {
      const wg = await workgroupWithRole('wgwt1');
      const rows = await gql<any>(WORKTREES, { id: wg.id }, user.token);
      const slugs = (rows.workgroupWorktrees as any[]).map((row) => row.memberSlug);
      expect(slugs).toContain('orchestrator');
      expect(slugs).toContain('dev');
      expect(slugs).not.toContain('human');
      const dev = (rows.workgroupWorktrees as any[]).find((row) => row.memberSlug === 'dev');
      expect(dev).toMatchObject({
        kind: 'MEMBER',
        memberState: 'ACTIVE',
        cleanupState: 'NONE',
      });
      expect(dev.worktreePath).toBeTruthy();
      expect(dev.acpServerType).toBe('opencode');
      expect(typeof dev.sessionStatus).toBe('string');
    }, 90_000);

    it('API-WGWT2: 单个销毁先停后删，会话保留只读、状态 REMOVED', async () => {
      const wg = await workgroupWithRole('wgwt2');
      fake.events.length = 0;
      const result = await gql<any>(
        DESTROY_ONE,
        { id: wg.id, memberId: wg.dev.id },
        user.token,
      );
      expect(result.destroyWorkgroupWorktree).toMatchObject({
        destroyed: 1,
        failed: 0,
        skipped: 0,
      });
      // 先停后删：服务层先 `await sessionService.close()`（会话行 ended + 下发 acp:stop）再下发
      // remove。跨服务 Redis 订阅回调并发派发，控制器侧收包顺序不受契约约束，故断言会话已结束
      // 且两类命令均已下发，不锁到达顺序（调用顺序由 worktree-cleanup 单测断言）。
      const devSessionDoc = await mongoose.connection
        .collection('sessions')
        .findOne({ _id: new mongoose.Types.ObjectId(wg.devSessionId) });
      expect(devSessionDoc?.status).toBe('ended');
      await waitFor(
        () => (fake.events.includes('acp:stop') ? true : undefined),
        5_000,
        'acp:stop delivered',
      );
      expect(fake.events).toContain('git:worktree:remove');

      const rows = await gql<any>(WORKTREES, { id: wg.id }, user.token);
      const dev = (rows.workgroupWorktrees as any[]).find((row) => row.memberSlug === 'dev');
      expect(dev.cleanupState).toBe('REMOVED');
      expect(dev.removedAt).toBeTruthy();

      const session = await gql<any>(SESSION, { id: wg.devSessionId }, user.token);
      expect(session.session).not.toBeNull();
      expect(session.session.status).toBe('ended');
    }, 90_000);

    it('API-WGWT5: REMOVED 终态幂等跳过（单次与批量）', async () => {
      const wg = await workgroupWithRole('wgwt5');
      await gql<any>(DESTROY_ONE, { id: wg.id, memberId: wg.dev.id }, user.token);
      fake.events.length = 0;
      const again = await gql<any>(DESTROY_ONE, { id: wg.id, memberId: wg.dev.id }, user.token);
      expect(again.destroyWorkgroupWorktree).toMatchObject({ skipped: 1, destroyed: 0 });
      expect(fake.events).toHaveLength(0);
      const batch = await gql<any>(DESTROY_ALL, { id: wg.id }, user.token);
      expect(batch.destroyWorkgroupWorktrees.skipped).toBeGreaterThanOrEqual(1);
    }, 90_000);

    it('API-WGWT6: 无 worktree 成员 → 幂等跳过；HUMAN → INVALID_PARAMS', async () => {
      const wg = await newWorkgroup(fake, 'wgwt6');
      const view = await gql<any>(WORKGROUP, { id: wg.id }, user.token);
      const human = memberBySlug(view.workgroup, 'human');
      const message = await gqlError(
        DESTROY_ONE,
        { id: wg.id, memberId: human.id },
        user.token,
      );
      expect(message).toContain('@人类');
      fake.events.length = 0;
      const batch = await gql<any>(DESTROY_ALL, { id: wg.id }, user.token);
      // orchestrator 有独立 worktree，但 ACTIVE 组批量中按编排者保护计 skipped；human 永不出现在候选
      expect(batch.destroyWorkgroupWorktrees.results.every((row: any) => row.memberSlug !== 'human'))
        .toBe(true);
    }, 90_000);

    it.skipIf(!MONGODB_URI)('API-WGWT4: 越界路径拒绝且 cleanupState 不变、零命令', async () => {
      const wg = await workgroupWithRole('wgwt4');
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { workgroupId: new mongoose.Types.ObjectId(wg.id), slug: 'dev' },
          { $set: { worktreePath: '/tmp/evil-worktree' } },
        );
      fake.events.length = 0;
      const message = await gqlError(DESTROY_ONE, { id: wg.id, memberId: wg.dev.id }, user.token);
      expect(message).toBe('worktree path is not managed by this working directory');
      const row = (await memberRows(wg.id)).find((entry) => entry.slug === 'dev');
      expect(row?.worktreeCleanupState ?? 'NONE').toBe('NONE');
      expect(fake.events).toHaveLength(0);

      // 批量越界：rejected 计数（不冒充可重试的 failed），状态不变、零命令
      await mongoose.connection
        .collection('workgroupmembers')
        .updateMany(
          { workgroupId: new mongoose.Types.ObjectId(wg.id), slug: { $ne: 'human' } },
          { $set: { worktreePath: '/tmp/evil-batch' } },
        );
      const batch = await gql<any>(DESTROY_ALL, { id: wg.id }, user.token);
      // ACTIVE 组：orchestrator 在 candidates 之后按编排者保护计 skipped；
      // dev 越界计 rejected（不冒充可重试的 failed）
      expect(batch.destroyWorkgroupWorktrees).toMatchObject({
        destroyed: 0,
        failed: 0,
        skipped: 1,
        rejected: 1,
      });
      const orchestratorEntry = batch.destroyWorkgroupWorktrees.results.find(
        (entry: any) => entry.memberSlug === 'orchestrator',
      );
      expect(orchestratorEntry).toMatchObject({ skipped: true, rejected: false, success: false });
      const rejectedEntries = batch.destroyWorkgroupWorktrees.results.filter(
        (entry: any) => entry.memberSlug !== 'orchestrator',
      );
      expect(rejectedEntries).toHaveLength(1);
      expect(rejectedEntries[0]).toMatchObject({
        rejected: true,
        success: false,
        skipped: false,
        error: 'worktree path is not managed by this working directory',
      });
      expect(fake.events).toHaveLength(0);
      const rowsAfter = await memberRows(wg.id);
      expect(
        rowsAfter
          .filter((entry) => entry.slug !== 'human')
          .every((entry) => (entry.worktreeCleanupState ?? 'NONE') === 'NONE'),
      ).toBe(true);
    }, 90_000);

    it('API-WGWT3: 批量逐项独立（一成功一失败）+ 重试恢复 REMOVED', async () => {
      const wg = await workgroupWithRole('wgwt3');
      // 让 git 与 fs 都失败 → 该成员 FAILED；随后切回成功重试
      fake.flags.gitRemoveSuccess = false;
      fake.flags.fsRemoveSuccess = false;
      const failed = await gql<any>(DESTROY_ALL, { id: wg.id }, user.token);
      expect(failed.destroyWorkgroupWorktrees.failed).toBeGreaterThanOrEqual(1);
      const failedRows = await gql<any>(WORKTREES, { id: wg.id }, user.token);
      const failedDev = (failedRows.workgroupWorktrees as any[]).find(
        (row) => row.memberSlug === 'dev',
      );
      expect(failedDev.cleanupState).toBe('FAILED');
      expect(failedDev.cleanupError).toBeTruthy();

      fake.flags.gitRemoveSuccess = true;
      fake.flags.fsRemoveSuccess = true;
      const retried = await gql<any>(DESTROY_ALL, { id: wg.id }, user.token);
      expect(retried.destroyWorkgroupWorktrees.destroyed).toBeGreaterThanOrEqual(1);
      const rows = await gql<any>(WORKTREES, { id: wg.id }, user.token);
      expect(
        (rows.workgroupWorktrees as any[]).every((row) => row.cleanupState !== 'FAILED'),
      ).toBe(true);
    }, 120_000);

    it('API-WGWT7: git 删除失败但 fs 回退成功 → 目录不存在亦视为已清理（REMOVED）', async () => {
      const wg = await workgroupWithRole('wgwt7');
      fake.flags.gitRemoveSuccess = false;
      fake.flags.fsRemoveSuccess = true;
      fake.events.length = 0;
      try {
        const result = await gql<any>(
          DESTROY_ONE,
          { id: wg.id, memberId: wg.dev.id },
          user.token,
        );
        expect(result.destroyWorkgroupWorktree).toMatchObject({
          destroyed: 1,
          failed: 0,
          skipped: 0,
          rejected: 0,
        });
        expect(fake.events).toContain('git:worktree:remove');
        const removeIndex = fake.events.indexOf('git:worktree:remove');
        const fsIndex = fake.events.indexOf('fs:remove-dir');
        expect(fsIndex).toBeGreaterThan(removeIndex);
        const rows = await gql<any>(WORKTREES, { id: wg.id }, user.token);
        const dev = (rows.workgroupWorktrees as any[]).find((row) => row.memberSlug === 'dev');
        expect(dev.cleanupState).toBe('REMOVED');
        expect(dev.cleanupError).toBeNull();
      } finally {
        fake.flags.gitRemoveSuccess = true;
        fake.flags.fsRemoveSuccess = true;
      }
    }, 90_000);

    it('API-WGWT8: 归档组允许继续清理；已软删组拒绝销毁', async () => {
      const archived = await workgroupWithRole('wgwt8a');
      await gql<any>(ARCHIVE_WORKGROUP, { id: archived.id, destroyWorktrees: false }, user.token);
      const cleaned = await gql<any>(DESTROY_ALL, { id: archived.id }, user.token);
      expect(cleaned.destroyWorkgroupWorktrees.destroyed).toBeGreaterThanOrEqual(1);
      const rows = await gql<any>(WORKTREES, { id: archived.id }, user.token);
      expect(
        (rows.workgroupWorktrees as any[]).every((row) => row.cleanupState === 'REMOVED'),
      ).toBe(true);

      const deleted = await workgroupWithRole('wgwt8b');
      await gql<any>(DELETE_WORKGROUP, { id: deleted.id, destroyWorktrees: false }, user.token);
      fake.events.length = 0;
      const single = await gqlError(
        DESTROY_ONE,
        { id: deleted.id, memberId: deleted.dev.id },
        user.token,
      );
      expect(single).toBe('工作组不存在或无权限');
      const batch = await gqlError(DESTROY_ALL, { id: deleted.id }, user.token);
      expect(batch).toBe('工作组不存在或无权限');
      // 已软删组不接受清理命令（会话关闭属于删除自身行为，不计入）
      expect(
        fake.events.filter(
          (event) => event === 'git:worktree:remove' || event === 'fs:remove-dir',
        ),
      ).toHaveLength(0);
    }, 120_000);

    it.skipIf(!MONGODB_URI)(
      'API-WGWT1（存量补登记）: worktreePath 为空时按 sessionId 自动回写',
      async () => {
        const wg = await workgroupWithRole('wgwt1b');
        await mongoose.connection
          .collection('workgroupmembers')
          .updateOne(
            { workgroupId: new mongoose.Types.ObjectId(wg.id), slug: 'dev' },
            { $set: { worktreePath: null, worktreeBranch: null } },
          );
        const rows = await gql<any>(WORKTREES, { id: wg.id }, user.token);
        const dev = (rows.workgroupWorktrees as any[]).find((row) => row.memberSlug === 'dev');
        expect(dev.worktreePath).toBeTruthy();
        const row = (await memberRows(wg.id)).find((entry) => entry.slug === 'dev');
        expect(row?.worktreePath).toBe(dev.worktreePath);
      },
      90_000,
    );
  });

  describe('4.4 归档过滤与联动（API-WGAR*）', () => {
    it('API-WGAR1: workgroups(archived) 三档（省略=全部）', async () => {
      const active = await newWorkgroup(fake, 'wgar1a');
      const archived = await newWorkgroup(fake, 'wgar1b');
      await gql<any>(ARCHIVE_WORKGROUP, { id: archived.id, destroyWorktrees: false }, user.token);

      const all = await gql<any>(WORKGROUPS, {}, user.token);
      const onlyActive = await gql<any>(WORKGROUPS, { archived: false }, user.token);
      const onlyArchived = await gql<any>(WORKGROUPS, { archived: true }, user.token);
      const allIds = (all.workgroups as any[]).map((row) => row.id);
      expect(allIds).toContain(active.id);
      expect(allIds).toContain(archived.id);
      expect((onlyActive.workgroups as any[]).map((row) => row.id)).toContain(active.id);
      expect((onlyActive.workgroups as any[]).map((row) => row.id)).not.toContain(archived.id);
      expect((onlyArchived.workgroups as any[]).map((row) => row.id)).toContain(archived.id);
      expect((onlyArchived.workgroups as any[]).map((row) => row.id)).not.toContain(active.id);
    }, 90_000);

    it('API-WGAR2: 已归档组只读——发消息拒绝、查询与消息仍可只读回看', async () => {
      const wg = await newWorkgroup(fake, 'wgar2');
      await gql<any>(ARCHIVE_WORKGROUP, { id: wg.id, destroyWorktrees: false }, user.token);
      const message = await gqlError(
        `mutation Send($id: ID!, $input: WorkgroupMessageInput!) {
          sendWorkgroupMessage(id: $id, input: $input) { id }
        }`,
        { id: wg.id, input: { body: '归档后不应发出' } },
        user.token,
      );
      expect(message).toBe('工作组已归档，不能继续操作');

      const view = await gql<any>(WORKGROUP, { id: wg.id }, user.token);
      expect(view.workgroup).toMatchObject({ id: wg.id, status: 'ARCHIVED' });
      expect(Array.isArray(view.workgroup.members)).toBe(true);
      expect(Array.isArray(view.workgroup.messages)).toBe(true);
    }, 60_000);

    it('API-WGAR3: destroyWorktrees=true 清理两行；false 保持 NONE 可后续补清理', async () => {
      const wg = await newWorkgroup(fake, 'wgar3');
      await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        { slug: 'dev', subject: '开发', initial_prompt: '实现' },
      );
      const archived = await gql<any>(
        ARCHIVE_WORKGROUP,
        { id: wg.id, destroyWorktrees: true },
        user.token,
      );
      expect(archived.archiveWorkgroup.status).toBe('ARCHIVED');
      const rows = await gql<any>(WORKTREES, { id: wg.id }, user.token);
      expect((rows.workgroupWorktrees as any[]).length).toBeGreaterThanOrEqual(2);
      expect(
        (rows.workgroupWorktrees as any[]).every((row) => row.cleanupState === 'REMOVED'),
      ).toBe(true);

      const kept = await newWorkgroup(fake, 'wgar3b');
      await gql<any>(ARCHIVE_WORKGROUP, { id: kept.id, destroyWorktrees: false }, user.token);
      const keptRows = await gql<any>(WORKTREES, { id: kept.id }, user.token);
      expect(
        (keptRows.workgroupWorktrees as any[]).every((row) => row.cleanupState === 'NONE'),
      ).toBe(true);
      const cleanup = await gql<any>(DESTROY_ALL, { id: kept.id }, user.token);
      expect(cleanup.destroyWorkgroupWorktrees.destroyed).toBeGreaterThanOrEqual(1);
    }, 120_000);

    it('API-WGAR5: deleteWorkgroup 缺省清理、显式 false 保留', async () => {
      const cleaned = await newWorkgroup(fake, 'wgar5a');
      fake.events.length = 0;
      await gql<any>(DELETE_WORKGROUP, { id: cleaned.id }, user.token);
      const cleanedRows = await gql<any>(WORKTREES, { id: cleaned.id }, user.token);
      // 已删除组对 read 返回空（不泄露存在性）
      expect(cleanedRows.workgroupWorktrees).toEqual([]);
      // 缺省 true：实际清理结果以 DB 为准（非仅「读不到」）
      const cleanedMembers = (await memberRows(cleaned.id)).filter(
        (entry) => entry.kind !== 'HUMAN',
      );
      expect(cleanedMembers.length).toBeGreaterThanOrEqual(1);
      expect(cleanedMembers.every((entry) => entry.worktreeCleanupState === 'REMOVED')).toBe(true);
      expect(fake.events).toContain('git:worktree:remove');

      const kept = await newWorkgroup(fake, 'wgar5b');
      fake.events.length = 0;
      await gql<any>(
        DELETE_WORKGROUP,
        { id: kept.id, destroyWorktrees: false },
        user.token,
      );
      const keptRows = await gql<any>(WORKTREES, { id: kept.id }, user.token);
      expect(keptRows.workgroupWorktrees).toEqual([]);
      const keptMembers = (await memberRows(kept.id)).filter((entry) => entry.kind !== 'HUMAN');
      expect(keptMembers.every((entry) => (entry.worktreeCleanupState ?? 'NONE') === 'NONE')).toBe(
        true,
      );
      // 显式 false：零清理命令（会话关闭属于删除自身行为，不计入）
      expect(
        fake.events.filter(
          (event) => event === 'git:worktree:remove' || event === 'fs:remove-dir',
        ),
      ).toHaveLength(0);
      const all = await gql<any>(WORKGROUPS, {}, user.token);
      const ids = (all.workgroups as any[]).map((row) => row.id);
      expect(ids).not.toContain(cleaned.id);
      expect(ids).not.toContain(kept.id);
    }, 120_000);

    it('API-WGAR6: 归档幂等（重复归档 + REMOVED 跳过）', async () => {
      const wg = await newWorkgroup(fake, 'wgar6');
      await gql<any>(ARCHIVE_WORKGROUP, { id: wg.id, destroyWorktrees: true }, user.token);
      fake.events.length = 0;
      const again = await gql<any>(
        ARCHIVE_WORKGROUP,
        { id: wg.id, destroyWorktrees: true },
        user.token,
      );
      expect(again.archiveWorkgroup.status).toBe('ARCHIVED');
      expect(fake.events).toHaveLength(0);
    }, 90_000);

    it.skipIf(!MONGODB_URI)(
      'API-WGAR4: 控制器离线归档照常成功，清理项 FAILED 可重试',
      async () => {
        const wg = await newWorkgroup(fake, 'wgar4');
        await mongoose.connection
          .collection('controllers')
          .updateOne(
            { _id: new mongoose.Types.ObjectId(fake.controllerId) },
            { $set: { status: 'offline' } },
          );
        const archived = await gql<any>(
          ARCHIVE_WORKGROUP,
          { id: wg.id, destroyWorktrees: true },
          user.token,
        );
        expect(archived.archiveWorkgroup.status).toBe('ARCHIVED');
        const rows = await gql<any>(WORKTREES, { id: wg.id }, user.token);
        const failed = (rows.workgroupWorktrees as any[]).filter(
          (row) => row.cleanupState === 'FAILED',
        );
        expect(failed.length).toBeGreaterThanOrEqual(1);
        expect(failed[0].cleanupError).toBeTruthy();

        await mongoose.connection
          .collection('controllers')
          .updateOne(
            { _id: new mongoose.Types.ObjectId(fake.controllerId) },
            { $set: { status: 'online' } },
          );
        const retried = await gql<any>(DESTROY_ALL, { id: wg.id }, user.token);
        expect(retried.destroyWorkgroupWorktrees.destroyed).toBeGreaterThanOrEqual(1);
        const after = await gql<any>(WORKTREES, { id: wg.id }, user.token);
        expect((after.workgroupWorktrees as any[]).every((row) => row.cleanupState === 'REMOVED'))
          .toBe(true);
      },
      120_000,
    );
  });

  describe('4.6 建组 Worktree 可选（API-WGT*）', () => {
    async function createPlainSession(): Promise<{ sessionId: string; token: string }> {
      const startPromise = waitForEvent<StartEvent>(fake.client, 'acp:start');
      const session = await gql<any>(
        'mutation CreateSession($input: CreateSessionInput!) { createSession(input: $input) { session { id } } }',
        {
          input: {
            controllerId: fake.controllerId,
            acpServerType: 'opencode',
            workspaceId: controllerWorkspaceId,
          },
        },
        user.token,
      );
      const sessionId = session.createSession.session.id as string;
      const start = await startPromise;
      expect(start.sessionId).toBe(sessionId);
      return { sessionId, token: start.mcpEndpoint?.token as string };
    }

    it('API-WGT1: 缺省 = 独立 Worktree（零回归）', async () => {
      fake.events.length = 0;
      const wg = await newWorkgroup(fake, 'wgt1');
      expect(wg.view.initNewWorktree).toBe(true);
      expect(fake.events).toContain('git:worktree:add');

      const row = (await memberRows(wg.id)).find((entry) => entry.slug === 'orchestrator');
      expect(row?.worktreePath).toBeTruthy();
      expect(row?.worktreeBranch).toBeTruthy();

      const session = await gql<any>(SESSION, { id: wg.orchestratorSessionId }, user.token);
      expect(session.session.worktreePath).toBeTruthy();
      const rows = await gql<any>(WORKTREES, { id: wg.id }, user.token);
      expect((rows.workgroupWorktrees as any[]).length).toBeGreaterThanOrEqual(1);
    }, 90_000);

    it('API-WGT2: 显式 false = 共享目录（零 git:worktree:add、worktreePath 恒 null）', async () => {
      fake.events.length = 0;
      const wg = await newWorkgroup(fake, 'wgt2', false);
      expect(wg.view.initNewWorktree).toBe(false);
      expect(fake.events).not.toContain('git:worktree:add');

      const row = (await memberRows(wg.id)).find((entry) => entry.slug === 'orchestrator');
      expect(row?.worktreePath ?? null).toBeNull();
      expect(row?.worktreeBranch ?? null).toBeNull();
      const session = await gql<any>(SESSION, { id: wg.orchestratorSessionId }, user.token);
      expect(session.session.worktreePath).toBeNull();
      expect(session.session.worktreeBranch).toBeNull();

      const trees = await gql<any>(WORKTREES, { id: wg.id }, user.token);
      expect(trees.workgroupWorktrees).toEqual([]);
    }, 90_000);

    it('API-WGT3: Worktrees 空态区分（false 组空集 vs true 组有行）', async () => {
      const shared = await newWorkgroup(fake, 'wgt3a', false);
      const sharedTrees = await gql<any>(WORKTREES, { id: shared.id }, user.token);
      expect(sharedTrees.workgroupWorktrees).toEqual([]);

      const isolated = await newWorkgroup(fake, 'wgt3b', true);
      const isolatedTrees = await gql<any>(WORKTREES, { id: isolated.id }, user.token);
      expect((isolatedTrees.workgroupWorktrees as any[]).length).toBeGreaterThanOrEqual(1);
    }, 120_000);

    it('API-WGT4: initNewWorktree 创建后冻结不可改（契约无修改入口，读回不变）', async () => {
      const wg = await newWorkgroup(fake, 'wgt4', false);
      await gql<any>(
        `mutation Archive($id: ID!) { archiveWorkgroup(id: $id, destroyWorktrees: false) { id status } }`,
        { id: wg.id },
        user.token,
      );
      const view = await gql<any>(WORKGROUP, { id: wg.id }, user.token);
      expect(view.workgroup.initNewWorktree).toBe(false);
    }, 90_000);

    it('API-WGT5: MCP workgroup_create 代建链路恒 initNewWorktree=true', async () => {
      const caller = await createPlainSession();
      const created = await callWorkgroupTool(
        fake,
        caller.token,
        caller.sessionId,
        'workgroup_create',
        { name: `mcp-${Date.now().toString(36)}`, goal: 'MCP 代建' },
      );
      expect(created.isError).toBe(false);
      const workgroupId = created.data.workgroupId as string;
      const view = await gql<any>(WORKGROUP, { id: workgroupId }, user.token);
      expect(view.workgroup.initNewWorktree).toBe(true);
      const group = await mongoose.connection
        .collection('workgroups')
        .findOne({ _id: new mongoose.Types.ObjectId(workgroupId) });
      expect(group?.agentConfig?.initNewWorktree).toBe(true);
    }, 120_000);
  });

  describe('4.7 失效保留与手动继续（API-WGR*）', () => {
    async function waitForMemberState(
      workgroupId: string,
      slug: string,
      state: string,
      timeoutMs = 20_000,
    ): Promise<any> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const row = (await memberRows(workgroupId)).find((entry) => entry.slug === slug);
        if (row?.state === state) return row;
        await sleep(200);
      }
      throw new Error(`Timeout waiting for member ${slug} state=${state}`);
    }

    async function waitForRecoveryMessages(
      sessionId: string,
      predicate: (messages: string[]) => boolean,
      timeoutMs = 15_000,
    ): Promise<string[]> {
      const deadline = Date.now() + timeoutMs;
      let latest: string[] = [];
      while (Date.now() < deadline) {
        latest = await recoveryMessages(sessionId);
        if (predicate(latest)) return latest;
        await sleep(200);
      }
      return latest;
    }

    async function failOrchestrator(
      workgroupId: string,
      sessionId: string,
      fakeController: FakeController = fake,
    ) {
      fakeController.client.emit('acp:stopped', { sessionId, reason: 'crash' });
      return waitForMemberState(workgroupId, 'orchestrator', 'FAILED');
    }

    async function recoveryMessages(sessionId: string): Promise<string[]> {
      const rows = await mongoose.connection
        .collection('acpmessages')
        .find({ sessionId: new mongoose.Types.ObjectId(sessionId) })
        .toArray();
      return rows
        .map((row) => JSON.stringify(row.content ?? ''))
        .filter((content) => content.includes('会话恢复'));
    }

    it('API-WGR1: 失效保留现场 + failReason（只读拆分 WORKGROUP_MEMBER_FAILED）', async () => {
      const wg = await newWorkgroup(fake, 'wgr1');
      const failed = await failOrchestrator(wg.id, wg.orchestratorSessionId);
      expect(failed.state).toBe('FAILED');
      expect(failed.failReason).toBeTruthy();
      expect(String(failed.sessionId)).toBe(wg.orchestratorSessionId);
      expect(failed.worktreePath).toBeTruthy();

      const session = await gql<any>(SESSION, { id: wg.orchestratorSessionId }, user.token);
      expect(session.session.status).toBe('ended');
      expect(session.session.readOnlyReason).toBe('WORKGROUP_MEMBER_FAILED');

      const view = await gql<any>(WORKGROUP, { id: wg.id }, user.token);
      expect(memberBySlug(view.workgroup, 'orchestrator').failReason).toBeTruthy();
    }, 90_000);

    it('API-WGR2: 恢复闭环（CAS + failReason 清空 + 恢复提示 + readOnlyReason 转 null）', async () => {
      const wg = await newWorkgroup(fake, 'wgr2');
      await failOrchestrator(wg.id, wg.orchestratorSessionId);

      fake.events.length = 0;
      const resumed = await gql<any>(
        RESUME_SESSION,
        { id: wg.orchestratorSessionId },
        user.token,
      );
      expect(resumed.resumeSession).toEqual({ success: true, status: 'connecting', error: null });
      await waitFor(
        () => (fake.events.includes('acp:resume') ? true : undefined),
        10_000,
        'acp:resume',
      );

      const row = await waitForMemberState(wg.id, 'orchestrator', 'ACTIVE');
      expect(row.failReason ?? null).toBeNull();
      expect(String(row.sessionId)).toBe(wg.orchestratorSessionId);

      const session = await gql<any>(SESSION, { id: wg.orchestratorSessionId }, user.token);
      expect(session.session.readOnlyReason).toBeNull();

      const messages = await waitForRecoveryMessages(
        wg.orchestratorSessionId,
        (found) => found.length > 0,
      );
      expect(messages.length).toBeGreaterThan(0);
      expect(messages[0]).toContain('会话曾中断');
      expect(messages[0]).toContain('messages_unread');
      expect(messages[0]).toContain('继续原任务');
    }, 120_000);

    it('API-WGR3: 恢复后再次失效 → 回写 FAILED + 新 failReason，可再次恢复（无自动重试）', async () => {
      const wg = await newWorkgroup(fake, 'wgr3');
      await failOrchestrator(wg.id, wg.orchestratorSessionId);
      await gql<any>(RESUME_SESSION, { id: wg.orchestratorSessionId }, user.token);
      await waitForMemberState(wg.id, 'orchestrator', 'ACTIVE');
      const resumeCount = fake.events.filter((event) => event === 'acp:resume').length;

      const refailed = await failOrchestrator(wg.id, wg.orchestratorSessionId);
      expect(refailed.failReason).toBeTruthy();
      // 无自动重试：未人工 resume 前 acp:resume 次数不变
      expect(fake.events.filter((event) => event === 'acp:resume').length).toBe(resumeCount);

      const resumedAgain = await gql<any>(
        RESUME_SESSION,
        { id: wg.orchestratorSessionId },
        user.token,
      );
      expect(resumedAgain.resumeSession.success).toBe(true);
      await waitForMemberState(wg.id, 'orchestrator', 'ACTIVE');
    }, 150_000);

    it('API-WGR4: FAILED 放行 resume，sendSessionMessage / cancelGeneration 仍拒', async () => {
      const wg = await newWorkgroup(fake, 'wgr4');
      await failOrchestrator(wg.id, wg.orchestratorSessionId);

      const sendError = await gqlError(
        SEND_SESSION_MESSAGE,
        { sessionId: wg.orchestratorSessionId, content: '越权写入' },
        user.token,
      );
      expect(sendError).toBe('session is ended');
      const cancelError = await gqlError(
        CANCEL_GENERATION,
        { sessionId: wg.orchestratorSessionId },
        user.token,
      );
      expect(cancelError).toBe('session is ended');

      const resumed = await gql<any>(
        RESUME_SESSION,
        { id: wg.orchestratorSessionId },
        user.token,
      );
      expect(resumed.resumeSession.success).toBe(true);
      await waitForMemberState(wg.id, 'orchestrator', 'ACTIVE');
    }, 120_000);

    it('API-WGR5: DESTROYED / ARCHIVED / 无 sessionId 一律拒绝恢复', async () => {
      // 已销毁成员
      const destroyed = await newWorkgroup(fake, 'wgr5a');
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { workgroupId: new mongoose.Types.ObjectId(destroyed.id), slug: 'orchestrator' },
          { $set: { state: 'DESTROYED', destroyedAt: new Date() } },
        );
      await mongoose.connection
        .collection('sessions')
        .updateOne(
          { _id: new mongoose.Types.ObjectId(destroyed.orchestratorSessionId) },
          { $set: { status: 'ended', endedAt: new Date() } },
        );
      const destroyedSession = await gql<any>(
        SESSION,
        { id: destroyed.orchestratorSessionId },
        user.token,
      );
      expect(destroyedSession.session.readOnlyReason).toBe('WORKGROUP_MEMBER_DESTROYED');
      const destroyedResume = await gql<any>(
        RESUME_SESSION,
        { id: destroyed.orchestratorSessionId },
        user.token,
      );
      expect(destroyedResume.resumeSession).toMatchObject({
        success: false,
        error: 'session is ended',
      });

      // 已归档工作组
      const archived = await newWorkgroup(fake, 'wgr5b');
      await gql<any>(
        `mutation Archive($id: ID!) { archiveWorkgroup(id: $id, destroyWorktrees: false) { id status } }`,
        { id: archived.id },
        user.token,
      );
      const archivedSession = await gql<any>(
        SESSION,
        { id: archived.orchestratorSessionId },
        user.token,
      );
      expect(archivedSession.session.readOnlyReason).toBe('WORKGROUP_ARCHIVED');
      const archivedResume = await gql<any>(
        RESUME_SESSION,
        { id: archived.orchestratorSessionId },
        user.token,
      );
      expect(archivedResume.resumeSession).toMatchObject({
        success: false,
        error: 'session is ended',
      });

      // FAILED 但无 sessionId（拉起即失败）→ 不提供恢复语义
      const noSession = await newWorkgroup(fake, 'wgr5c');
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { workgroupId: new mongoose.Types.ObjectId(noSession.id), slug: 'orchestrator' },
          { $set: { state: 'FAILED', failReason: '拉起失败', sessionId: null } },
        );
      await mongoose.connection
        .collection('sessions')
        .updateOne(
          { _id: new mongoose.Types.ObjectId(noSession.orchestratorSessionId) },
          { $set: { status: 'ended', endedAt: new Date() } },
        );
      const noSessionRead = await gql<any>(
        SESSION,
        { id: noSession.orchestratorSessionId },
        user.token,
      );
      expect(noSessionRead.session.readOnlyReason).toBe('WORKGROUP_MEMBER_DESTROYED');
      const noSessionResume = await gql<any>(
        RESUME_SESSION,
        { id: noSession.orchestratorSessionId },
        user.token,
      );
      expect(noSessionResume.resumeSession).toMatchObject({
        success: false,
        error: 'session is ended',
      });
    }, 180_000);

    it('API-WGR6: 并发重复 resume 幂等（acp:resume 仅下发一次、一条恢复提示）', async () => {
      const wg = await newWorkgroup(fake, 'wgr6');
      await failOrchestrator(wg.id, wg.orchestratorSessionId);
      const resumeCountBefore = fake.events.filter((event) => event === 'acp:resume').length;

      const [first, second] = await Promise.all([
        gql<any>(RESUME_SESSION, { id: wg.orchestratorSessionId }, user.token),
        gql<any>(RESUME_SESSION, { id: wg.orchestratorSessionId }, user.token),
      ]);
      // 在途门槛内重复调用返回同一受理结果；即便门槛已被 connecting 释放，
      // 第二次也会被 DB 状态（connecting）挡回，不会二次下发。
      expect([first, second].some((entry) => entry.resumeSession.success === true)).toBe(true);
      await waitFor(
        () =>
          fake.events.filter((event) => event === 'acp:resume').length - resumeCountBefore >= 1
            ? true
            : undefined,
        10_000,
        'acp:resume',
      );
      // 留出窗口确认没有第二次下发
      await sleep(1_000);
      expect(
        fake.events.filter((event) => event === 'acp:resume').length - resumeCountBefore,
      ).toBe(1);

      const row = await waitForMemberState(wg.id, 'orchestrator', 'ACTIVE');
      expect(row.failReason ?? null).toBeNull();
      await waitForRecoveryMessages(
        wg.orchestratorSessionId,
        (found) => found.length === 1,
      );
      await sleep(1_000);
      expect((await recoveryMessages(wg.orchestratorSessionId)).length).toBe(1);
    }, 120_000);

    it('API-WGR7: 控制器受理失败 → 成员回写 FAILED 可重试（成功口径=受理）', async () => {
      const wg = await newWorkgroup(fake, 'wgr7');
      await failOrchestrator(wg.id, wg.orchestratorSessionId);

      // 代码事实（D5）：resumeSession 以「命令发布成功」返回，控制器失败经 session:status
      // 回写 FAILED。这里断言失败变体后成员维持 FAILED（failReason 保留）并可重试成功。
      fake.flags.resumeSuccess = false;
      fake.events.length = 0;
      try {
        const resume = await gql<any>(
          RESUME_SESSION,
          { id: wg.orchestratorSessionId },
          user.token,
        );
        expect(resume.resumeSession.success).toBe(true);
        // 等 fake 真正收到命令、并等 controller-api 的 connecting→ended 回写完成
        await waitFor(
          () => (fake.events.includes('acp:resume') ? true : undefined),
          10_000,
          'acp:resume',
        );
        await sleep(1_500);
        const failed = await waitForMemberState(wg.id, 'orchestrator', 'FAILED');
        expect(failed.failReason).toBeTruthy();
        const session = await gql<any>(
          SESSION,
          { id: wg.orchestratorSessionId },
          user.token,
        );
        expect(session.session.readOnlyReason).toBe('WORKGROUP_MEMBER_FAILED');
      } finally {
        fake.flags.resumeSuccess = true;
      }

      const retried = await gql<any>(
        RESUME_SESSION,
        { id: wg.orchestratorSessionId },
        user.token,
      );
      expect(retried.resumeSession.success).toBe(true);
      await waitForMemberState(wg.id, 'orchestrator', 'ACTIVE');
    }, 150_000);

    it('API-WGR7b: F7 控制器离线 resume 失败 → 成员保持 FAILED，重连后可重试', async () => {
      const offlineFake = await registerFakeController(user.token, 'wgr7off');
      const wg = await newWorkgroup(offlineFake, 'wgr7off');
      const failedBefore = await failOrchestrator(wg.id, wg.orchestratorSessionId, offlineFake);
      expect(failedBefore.failReason).toBeTruthy();

      // 控制器离线：controller-api 早退 publishStatus('ended','CONTROLLER_OFFLINE')，
      // 不会产生 connecting，因此恢复钩子不应把成员置回 ACTIVE。
      offlineFake.client.disconnect();
      await sleep(1_500);
      offlineFake.events.length = 0;

      const resume = await gql<any>(
        RESUME_SESSION,
        { id: wg.orchestratorSessionId },
        user.token,
      );
      expect(resume.resumeSession.success).toBe(true);
      await sleep(2_000);

      const stillFailed = await waitForMemberState(wg.id, 'orchestrator', 'FAILED');
      expect(stillFailed.failReason).toBeTruthy();
      expect(String(stillFailed.sessionId)).toBe(wg.orchestratorSessionId);
      expect(offlineFake.events).not.toContain('acp:resume');
      const sessionAfterFail = await gql<any>(
        SESSION,
        { id: wg.orchestratorSessionId },
        user.token,
      );
      expect(sessionAfterFail.session.readOnlyReason).toBe('WORKGROUP_MEMBER_FAILED');

      // 控制器恢复在线 → 同一会话重试成功
      await connectFake(offlineFake);
      await sleep(1_000);
      const retried = await gql<any>(
        RESUME_SESSION,
        { id: wg.orchestratorSessionId },
        user.token,
      );
      expect(retried.resumeSession.success).toBe(true);
      await waitForMemberState(wg.id, 'orchestrator', 'ACTIVE');
    }, 180_000);

    it('API-WGR9: 成员 sessionId 已指向新会话 → 旧会话不可恢复（不误置 ACTIVE）', async () => {
      const wg = await newWorkgroup(fake, 'wgr9');
      await failOrchestrator(wg.id, wg.orchestratorSessionId);

      // role_create 同 slug 重试后：成员行 sessionId 指向新会话，旧会话仍带同一 workgroupMemberId
      const newSessionId = new mongoose.Types.ObjectId();
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { workgroupId: new mongoose.Types.ObjectId(wg.id), slug: 'orchestrator' },
          { $set: { sessionId: newSessionId } },
        );

      const oldSession = await gql<any>(
        SESSION,
        { id: wg.orchestratorSessionId },
        user.token,
      );
      expect(oldSession.session.readOnlyReason).toBe('WORKGROUP_MEMBER_DESTROYED');

      fake.events.length = 0;
      const oldResume = await gql<any>(
        RESUME_SESSION,
        { id: wg.orchestratorSessionId },
        user.token,
      );
      expect(oldResume.resumeSession).toMatchObject({
        success: false,
        error: 'session is ended',
      });
      await sleep(1_000);
      expect(fake.events).not.toContain('acp:resume');

      const row = (await memberRows(wg.id)).find((entry) => entry.slug === 'orchestrator');
      expect(row?.state).toBe('FAILED');
      expect(String(row?.failReason)).toBeTruthy();
      expect(String(row?.sessionId)).toBe(String(newSessionId));
    }, 120_000);

    it('API-WGR8: 跨用户不可恢复、不可见（不泄露存在性且归属者状态不变）', async () => {
      const wg = await newWorkgroup(fake, 'wgr8');
      const failed = await failOrchestrator(wg.id, wg.orchestratorSessionId);
      const outsider = await createFrontUser();

      const resumeResult = await gql<any>(
        RESUME_SESSION,
        { id: wg.orchestratorSessionId },
        outsider.token,
      );
      expect(resumeResult.resumeSession).toMatchObject({
        success: false,
        error: 'Session not found',
      });
      const outsiderView = await gql<any>(WORKGROUP, { id: wg.id }, outsider.token);
      expect(outsiderView.workgroup).toBeNull();

      const ownerRow = (await memberRows(wg.id)).find((entry) => entry.slug === 'orchestrator');
      expect(ownerRow?.state).toBe('FAILED');
      expect(ownerRow?.failReason).toBe(failed.failReason);
      expect(String(ownerRow?.sessionId)).toBe(wg.orchestratorSessionId);
    }, 120_000);
  });

  describe('4.5 跨用户隔离（workgroupWorktrees / 破坏性入口）', () => {
    it('他人不可见、不可销毁、不可归档或删除（统一不泄露存在性）', async () => {
      const wg = await newWorkgroup(fake, 'wgiso');
      await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        { slug: 'dev', subject: '开发', initial_prompt: '实现' },
      );
      const ownerView = await gql<any>(WORKGROUP, { id: wg.id }, user.token);
      const dev = memberBySlug(ownerView.workgroup, 'dev');

      const outsider = await createFrontUser();
      const outsiderView = await gql<any>(WORKGROUP, { id: wg.id }, outsider.token);
      expect(outsiderView.workgroup).toBeNull();
      const outsiderWorktrees = await gql<any>(WORKTREES, { id: wg.id }, outsider.token);
      expect(outsiderWorktrees.workgroupWorktrees).toEqual([]);

      fake.events.length = 0;
      const single = await gqlError(
        DESTROY_ONE,
        { id: wg.id, memberId: dev.id },
        outsider.token,
      );
      expect(single).toBe('工作组不存在或无权限');
      const batch = await gqlError(DESTROY_ALL, { id: wg.id }, outsider.token);
      expect(batch).toBe('工作组不存在或无权限');
      const archive = await gqlError(
        ARCHIVE_WORKGROUP,
        { id: wg.id, destroyWorktrees: true },
        outsider.token,
      );
      expect(archive).toBe('工作组不存在或无权限');
      const deletion = await gqlError(DELETE_WORKGROUP, { id: wg.id }, outsider.token);
      expect(deletion).toBe('工作组不存在或无权限');
      expect(fake.events).toHaveLength(0);

      // 原归属者状态未受影响
      const rows = await gql<any>(WORKTREES, { id: wg.id }, user.token);
      expect((rows.workgroupWorktrees as any[]).length).toBeGreaterThanOrEqual(2);
      expect(
        (rows.workgroupWorktrees as any[]).every((row) => row.cleanupState === 'NONE'),
      ).toBe(true);
    }, 120_000);
  });

  describe.skipIf(!HAS_IDLE_ENV)('4.5 成员运行态与停滞催促闭环（API-WGRI1~12）', () => {
    let redis: Redis | null = null;

    beforeAll(() => {
      redis = new Redis(REDIS_URL, {
        enableOfflineQueue: false,
        retryStrategy: () => null,
        // Aspire 自签证书：rediss:// 连接放行自签（与 MONGODB_URI tlsAllowInvalidCertificates 同口径）。
        ...(REDIS_URL.startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
      });
    });

    afterAll(async () => {
      redis?.disconnect();
      redis = null;
    });

    function oid(id: string): mongoose.Types.ObjectId {
      return new mongoose.Types.ObjectId(id);
    }

    async function waitForAsync<T>(
      fn: () => Promise<T | undefined>,
      timeoutMs: number,
      label: string,
    ): Promise<T> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const value = await fn();
        if (value !== undefined) return value;
        await sleep(200);
      }
      throw new Error(`Timeout waiting for ${label}`);
    }

    async function getMemberRow(workgroupId: string, slug: string): Promise<any> {
      return mongoose.connection
        .collection('workgroupmembers')
        .findOne({ workgroupId: oid(workgroupId), slug });
    }

    async function getSessionRow(sessionId: string): Promise<any> {
      return mongoose.connection.collection('sessions').findOne({ _id: oid(sessionId) });
    }

    async function insertInput(sessionId: string, text = 'round baseline'): Promise<void> {
      const now = new Date();
      await mongoose.connection.collection('acpmessages').insertOne({
        sessionId: oid(sessionId),
        direction: 'input',
        type: 'text',
        content: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } },
        createdAt: now,
        updatedAt: now,
      });
    }

    async function inputTexts(sessionId: string): Promise<string[]> {
      const rows = await mongoose.connection
        .collection('acpmessages')
        .find({ sessionId: oid(sessionId), direction: 'input' })
        .sort({ createdAt: 1 })
        .toArray();
      return rows.map((row) => JSON.stringify(row.content ?? ''));
    }

    async function setSessionIdling(sessionId: string, statusSeq: number): Promise<void> {
      await mongoose.connection
        .collection('sessions')
        .updateOne(
          { _id: oid(sessionId) },
          { $set: { status: 'idling', statusSeq } },
        );
    }

    async function publishStatus(
      sessionId: string,
      status: string,
      statusSeq: number,
      promptCompleted = false,
    ): Promise<void> {
      await redis!.publish(
        'session:status',
        JSON.stringify({ sessionId, status, statusSeq, ...(promptCompleted ? { promptCompleted: true } : {}) }),
      );
    }

    async function triggerIdle(sessionId: string, statusSeq: number): Promise<void> {
      await setSessionIdling(sessionId, statusSeq);
      await publishStatus(sessionId, 'idling', statusSeq, true);
    }

    async function idleScenario(tag: string) {
      const wg = await newWorkgroup(fake, tag);
      const created = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        { slug: 'dev', subject: '开发', initial_prompt: '实现功能' },
      );
      expect(created.isError, JSON.stringify(created.data)).toBe(false);
      const view = await gql<any>(WORKGROUP_RUNTIME, { id: wg.id }, user.token);
      const dev = memberBySlug(view.workgroup, 'dev');
      const devToken = sessionToken(fake, dev.sessionId);
      const seq = 10;
      await setSessionIdling(dev.sessionId, seq);
      await insertInput(dev.sessionId);
      return { wg, dev, devToken, seq, view: view.workgroup };
    }

    async function escalationRows(workgroupId: string): Promise<any[]> {
      return mongoose.connection
        .collection('notificationoutbox')
        .find({
          'payload.eventType': 'workgroup.idle.escalated',
          'payload.data.workgroupId': workgroupId,
        })
        .toArray();
    }

    it('API-WGRI1: 运行态字段与 sessions/acpmessages 一致；HUMAN/缺失会话为空值', async () => {
      const wg = await newWorkgroup(fake, 'wgri1');
      const created = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        { slug: 'dev', subject: '开发', initial_prompt: '实现' },
      );
      expect(created.isError).toBe(false);
      const first = await gql<any>(WORKGROUP_RUNTIME, { id: wg.id }, user.token);
      const dev = memberBySlug(first.workgroup, 'dev');

      await mongoose.connection
        .collection('sessions')
        .updateOne({ _id: oid(dev.sessionId) }, { $set: { status: 'running', statusSeq: 3 } });
      let view = await gql<any>(WORKGROUP_RUNTIME, { id: wg.id }, user.token);
      let row = memberBySlug(view.workgroup, 'dev');
      expect(row.sessionStatus).toBe('running');
      expect(row.idleActionCount).toBe(0);
      expect(row.idleActionAt).toBeNull();
      expect(row.idleStalled).toBe(false);

      await insertInput(dev.sessionId, 'latest activity');
      await mongoose.connection
        .collection('sessions')
        .updateOne({ _id: oid(dev.sessionId) }, { $set: { status: 'idling', statusSeq: 4 } });
      const session = await getSessionRow(dev.sessionId);
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { workgroupId: oid(wg.id), slug: 'dev' },
          { $set: { statusUpdatedAt: session.updatedAt } },
        );
      view = await gql<any>(WORKGROUP_RUNTIME, { id: wg.id }, user.token);
      row = memberBySlug(view.workgroup, 'dev');
      expect(row.sessionStatus).toBe('idling');
      const latest = await mongoose.connection
        .collection('acpmessages')
        .find({ sessionId: oid(dev.sessionId) })
        .sort({ createdAt: -1 })
        .limit(1)
        .next();
      expect(row.lastSessionActivityAt).toBe(new Date(latest!.createdAt).toISOString());
      expect(row.statusUpdatedAt).toBe(new Date(session.updatedAt).toISOString());

      const human = memberBySlug(view.workgroup, 'human');
      expect(human).toMatchObject({
        sessionStatus: null,
        lastSessionActivityAt: null,
        idleActionCount: 0,
        idleStalled: false,
      });

      // 会话行缺失 → sessionStatus null（保留成员行）
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { workgroupId: oid(wg.id), slug: 'dev' },
          { $set: { sessionId: new mongoose.Types.ObjectId() } },
        );
      view = await gql<any>(WORKGROUP_RUNTIME, { id: wg.id }, user.token);
      expect(memberBySlug(view.workgroup, 'dev').sessionStatus).toBeNull();
    }, 120_000);

    it('API-WGRI2: 人工催促成功链路（@人类消息对本人未读=false、直接注入、不 cancel、复位）', async () => {
      const { wg, dev, devToken } = await idleScenario('wgri2');
      expect(devToken).toBeTruthy();
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { _id: oid(dev.id) },
          { $set: { idleActionCount: 2, idleActionAt: new Date() } },
        );
      fake.events.length = 0;
      const before = await inputTexts(dev.sessionId);

      const result = await gql<any>(
        NUDGE_MEMBER,
        { id: wg.id, memberId: dev.id, note: '请继续补充测试' },
        user.token,
      );
      const message = result.nudgeWorkgroupMember;
      expect(message).toMatchObject({
        sender: 'human',
        receivers: ['dev'],
        unreadForHuman: false,
      });
      expect(`${message.subject}${message.description}`).toContain('请继续补充测试');

      const view = await gql<any>(WORKGROUP_RUNTIME, { id: wg.id }, user.token);
      const stored = (view.workgroup.messages as any[]).find((entry) => entry.id === message.id);
      expect(stored).toMatchObject({ sender: 'human', unreadForHuman: false });

      const after = await waitForAsync(
        async () => {
          const texts = await inputTexts(dev.sessionId);
          return texts.length > before.length ? texts : undefined;
        },
        15_000,
        'nudge input message',
      );
      expect(after.at(-1)).toContain('请继续补充测试');
      expect(fake.events).not.toContain('acp:cancel');

      const row = await getMemberRow(wg.id, 'dev');
      expect(row?.idleActionCount).toBe(0);
      expect(row?.idleActionAt).toBeNull();
    }, 120_000);

    it('API-WGRI3: nudge 拒绝矩阵（零副作用）', async () => {
      const { wg, dev } = await idleScenario('wgri3');
      const other = await newWorkgroup(fake, 'wgri3b');
      const messageCount = await mongoose.connection
        .collection('workgroupmessages')
        .countDocuments({ workgroupId: oid(wg.id) });

      await mongoose.connection
        .collection('sessions')
        .updateOne({ _id: oid(dev.sessionId) }, { $set: { status: 'running' } });
      expect(
        await gqlError(
          NUDGE_MEMBER,
          { id: wg.id, memberId: dev.id },
          user.token,
        ),
      ).toBe('成员不在空闲态，无法催促');

      const human = await getMemberRow(wg.id, 'human');
      expect(
        await gqlError(NUDGE_MEMBER, { id: wg.id, memberId: String(human!._id) }, user.token),
      ).toBe('不能催促 @人类 成员');

      const otherDev = await getMemberRow(other.id, 'dev');
      if (!otherDev) {
        await callOrchestratorTool(
          fake,
          other.orchestratorToken,
          other.orchestratorSessionId,
          'role_create',
          { slug: 'dev', subject: '开发', initial_prompt: '实现' },
        );
      }
      const otherView = await gql<any>(WORKGROUP_RUNTIME, { id: other.id }, user.token);
      const otherDevId = memberBySlug(otherView.workgroup, 'dev').id;
      expect(
        await gqlError(NUDGE_MEMBER, { id: wg.id, memberId: otherDevId }, user.token),
      ).toBe('成员不存在');

      await mongoose.connection
        .collection('sessions')
        .updateOne({ _id: oid(dev.sessionId) }, { $set: { status: 'idling' } });
      expect(
        await gqlError(
          NUDGE_MEMBER,
          { id: wg.id, memberId: dev.id, note: 'x'.repeat(501) },
          user.token,
        ),
      ).toBe('note 最多 500 个字符');

      await gql<any>(ARCHIVE_WORKGROUP, { id: wg.id, destroyWorktrees: false }, user.token);
      expect(
        await gqlError(NUDGE_MEMBER, { id: wg.id, memberId: dev.id }, user.token),
      ).toBe('工作组已归档，不能催促成员');

      expect(
        await mongoose.connection
          .collection('workgroupmessages')
          .countDocuments({ workgroupId: oid(wg.id) }),
      ).toBe(messageCount);
      expect(await escalationRows(wg.id)).toHaveLength(0);
    }, 180_000);

    it('API-WGRI4/5: 存量缺字段成员 0→1→2；第 1 层催成员 → 短间隔第 2 层唤醒编排者 + 入队升级', async () => {
      const { wg, dev, seq } = await idleScenario('wgri45');
      // P1 回归：模拟部署前存量成员文档（无 idleActionCount），验证 CAS 仍可 0→1→2。
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne({ _id: oid(dev.id) }, { $unset: { idleActionCount: '', idleActionAt: '' } });
      expect((await getMemberRow(wg.id, 'dev'))?.idleActionCount).toBeUndefined();
      const orchestratorInputsBefore = await inputTexts(wg.orchestratorSessionId);

      await triggerIdle(dev.sessionId, seq);
      await waitForAsync(
        async () => {
          const row = await getMemberRow(wg.id, 'dev');
          return row?.idleActionCount === 1 ? row : undefined;
        },
        25_000,
        'idleActionCount=1',
      );
      expect(await escalationRows(wg.id)).toHaveLength(0);
      const orchestratorInputsAfterL1 = await inputTexts(wg.orchestratorSessionId);
      expect(orchestratorInputsAfterL1.length).toBe(orchestratorInputsBefore.length);

      const inputsAfterL1 = await inputTexts(dev.sessionId);
      await triggerIdle(dev.sessionId, seq + 1);
      const row = await waitForAsync(
        async () => {
          const current = await getMemberRow(wg.id, 'dev');
          return current?.idleActionCount === 2 ? current : undefined;
        },
        25_000,
        'idleActionCount=2',
      );
      expect(row.idleActionAt).toBeTruthy();
      const escalated = await waitForAsync(
        async () => {
          const rows = await escalationRows(wg.id);
          return rows.length > 0 ? rows : undefined;
        },
        15_000,
        'workgroup.idle.escalated outbox',
      );
      expect(escalated).toHaveLength(1);
      expect(escalated[0].payload).toMatchObject({
        eventType: 'workgroup.idle.escalated',
        category: 'WORKGROUP_INTERVENTION',
        eventId: `workgroup-idle:${dev.id}:${new Date(row.idleActionAt).getTime()}`,
        data: { workgroupId: wg.id, memberSlug: 'dev' },
      });
      expect(escalated[0].payload.deepLink.endsWith(`/workgroups/${wg.id}`)).toBe(true);

      const orchestratorInputs = await inputTexts(wg.orchestratorSessionId);
      expect(orchestratorInputs.length).toBe(orchestratorInputsAfterL1.length + 1);
      expect(orchestratorInputs.at(-1)).toContain('成员停滞告警');
      expect((await inputTexts(dev.sessionId)).length).toBe(inputsAfterL1.length);

      const view = await gql<any>(WORKGROUP_RUNTIME, { id: wg.id }, user.token);
      expect(memberBySlug(view.workgroup, 'dev').idleStalled).toBe(true);
    }, 180_000);

    it('API-WGRI6: 编排者不可达仍升级（跳过注入但不跳过通知）', async () => {
      const { wg, dev, seq } = await idleScenario('wgri6');
      await mongoose.connection
        .collection('sessions')
        .updateOne(
          { _id: oid(wg.orchestratorSessionId) },
          { $set: { status: 'ended' } },
        );
      const orchestratorInputs = await inputTexts(wg.orchestratorSessionId);

      await triggerIdle(dev.sessionId, seq);
      await waitForAsync(
        async () => {
          const current = await getMemberRow(wg.id, 'dev');
          return current?.idleActionCount === 1 ? current : undefined;
        },
        25_000,
        'idleActionCount=1',
      );
      await triggerIdle(dev.sessionId, seq + 1);
      await waitForAsync(
        async () => {
          const current = await getMemberRow(wg.id, 'dev');
          return current?.idleActionCount === 2 ? current : undefined;
        },
        25_000,
        'idleActionCount=2',
      );
      const escalated = await waitForAsync(
        async () => {
          const rows = await escalationRows(wg.id);
          return rows.length > 0 ? rows : undefined;
        },
        15_000,
        'escalation despite unreachable orchestrator',
      );
      expect(escalated).toHaveLength(1);
      expect((await inputTexts(wg.orchestratorSessionId)).length).toBe(orchestratorInputs.length);
    }, 180_000);

    it('API-WGRI7: 编排者触达不复位、计数保持 2、不重复通知（闭环无死循环）', async () => {
      const { wg, dev, seq } = await idleScenario('wgri7');
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { _id: oid(dev.id) },
          { $set: { idleActionCount: 2, idleActionAt: new Date(Date.now() - 5_000) } },
        );
      // 先触发第 2 层，产生 1 条升级（计数已达 2 时 CAS 不会动作，因此先回填 1 再触发）
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne({ _id: oid(dev.id) }, { $set: { idleActionCount: 1 } });
      await triggerIdle(dev.sessionId, seq);
      await waitForAsync(
        async () => {
          const rows = await escalationRows(wg.id);
          return rows.length === 1 ? rows : undefined;
        },
        30_000,
        'initial escalation',
      );

      const inputsBefore = await inputTexts(dev.sessionId);
      const sent = await callMemberTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'message_send',
        {
          slug: `orch-touch-${Date.now().toString(36)}`,
          subject: '继续推进',
          description: '请继续',
          body: 'continue',
          receivers: ['dev'],
        },
      );
      expect(sent.isError).toBe(false);
      await waitForAsync(
        async () => {
          const texts = await inputTexts(dev.sessionId);
          return texts.length > inputsBefore.length ? texts : undefined;
        },
        15_000,
        'dispatch message injection',
      );
      expect((await getMemberRow(wg.id, 'dev'))?.idleActionCount).toBe(2);

      await triggerIdle(dev.sessionId, seq + 1);
      await sleep(10_000);
      expect((await getMemberRow(wg.id, 'dev'))?.idleActionCount).toBe(2);
      expect(await escalationRows(wg.id)).toHaveLength(1);
      expect((await inputTexts(dev.sessionId)).length).toBe(inputsBefore.length + 1);
    }, 240_000);

    it('API-WGRI8: 复位仅四入口（成员自报/成员发消息/人工催促/会话恢复）', async () => {
      const { wg, dev, devToken } = await idleScenario('wgri8');

      const setCount = async () => {
        await mongoose.connection
          .collection('workgroupmembers')
          .updateOne(
            { _id: oid(dev.id) },
            { $set: { idleActionCount: 2, idleActionAt: new Date() } },
          );
      };

      // ① status_update
      await setCount();
      const status = await callMemberTool(
        fake,
        devToken,
        dev.sessionId,
        'status_update',
        { subject: '完成', description: '已完成' },
      );
      expect(status.isError, JSON.stringify(status.data)).toBe(false);
      await waitForAsync(
        async () =>
          (await getMemberRow(wg.id, 'dev'))?.idleActionCount === 0 ? true : undefined,
        10_000,
        'reset after status_update',
      );
      expect((await getMemberRow(wg.id, 'dev')).idleActionAt).toBeNull();

      // ② message_send
      await setCount();
      const sent = await callMemberTool(
        fake,
        devToken,
        dev.sessionId,
        'message_send',
        {
          slug: `dev-reset-${Date.now().toString(36)}`,
          subject: '汇报',
          description: '完成',
          body: 'done',
        },
      );
      expect(sent.isError).toBe(false);
      await waitForAsync(
        async () =>
          (await getMemberRow(wg.id, 'dev'))?.idleActionCount === 0 ? true : undefined,
        10_000,
        'reset after message_send',
      );

      // ③ nudge
      await setCount();
      await gql<any>(NUDGE_MEMBER, { id: wg.id, memberId: dev.id }, user.token);
      expect((await getMemberRow(wg.id, 'dev')).idleActionCount).toBe(0);

      // ④ resume（FAILED + ended → acp:resume 受理 → connecting 钩子复位）
      await setCount();
      await mongoose.connection
        .collection('sessions')
        .updateOne({ _id: oid(dev.sessionId) }, { $set: { status: 'ended' } });
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { _id: oid(dev.id) },
          { $set: { state: 'FAILED', failReason: 'crash' } },
        );
      const resumed = await gql<any>(RESUME_SESSION, { id: dev.sessionId }, user.token);
      expect(resumed.resumeSession.success).toBe(true);
      await waitForAsync(
        async () => {
          const row = await getMemberRow(wg.id, 'dev');
          return row?.state === 'ACTIVE' && row?.idleActionCount === 0 ? row : undefined;
        },
        20_000,
        'reset after resume',
      );
      expect((await getMemberRow(wg.id, 'dev')).idleActionAt).toBeNull();
    }, 240_000);

    it('API-WGRI9: 跳过矩阵（已汇报/无基线/新输入/非 ACTIVE/归档）零动作', async () => {
      const { wg, dev, seq } = await idleScenario('wgri9');

      // 已汇报（statusUpdatedAt ≥ 基线）→ 允许复位，但不得计数/催促
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { _id: oid(dev.id) },
          { $set: { statusUpdatedAt: new Date(Date.now() + 60_000), idleActionCount: 1 } },
        );
      await triggerIdle(dev.sessionId, seq);
      await sleep(10_000);
      expect((await getMemberRow(wg.id, 'dev')).idleActionCount).toBe(0);
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne(
          { _id: oid(dev.id) },
          { $set: { statusUpdatedAt: null } },
        );

      // 无 input 基线
      await mongoose.connection
        .collection('acpmessages')
        .deleteMany({ sessionId: oid(dev.sessionId), direction: 'input' });
      await triggerIdle(dev.sessionId, seq + 1);
      await sleep(9_000);
      expect((await getMemberRow(wg.id, 'dev')).idleActionCount).toBe(0);

      // 事件后注入新 input（_id 游标变化）
      await insertInput(dev.sessionId, 'baseline');
      await setSessionIdling(dev.sessionId, seq + 2);
      await publishStatus(dev.sessionId, 'idling', seq + 2, true);
      await sleep(1_000);
      await insertInput(dev.sessionId, 'new round');
      await sleep(9_000);
      expect((await getMemberRow(wg.id, 'dev')).idleActionCount).toBe(0);

      // 非 ACTIVE
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne({ _id: oid(dev.id) }, { $set: { state: 'FAILED' } });
      await triggerIdle(dev.sessionId, seq + 3);
      await sleep(9_000);
      expect((await getMemberRow(wg.id, 'dev')).idleActionCount).toBe(0);

      // 归档组
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne({ _id: oid(dev.id) }, { $set: { state: 'ACTIVE' } });
      await gql<any>(ARCHIVE_WORKGROUP, { id: wg.id, destroyWorktrees: false }, user.token);
      await triggerIdle(dev.sessionId, seq + 4);
      await sleep(9_000);
      expect((await getMemberRow(wg.id, 'dev')).idleActionCount).toBe(0);

      expect(await escalationRows(wg.id)).toHaveLength(0);
    }, 240_000);

    it('API-WGRI10: 8s 防抖 + CAS 幂等（同 seq 连发三次只动作一次）', async () => {
      const { wg, dev, seq } = await idleScenario('wgri10');
      await triggerIdle(dev.sessionId, seq);
      await publishStatus(dev.sessionId, 'idling', seq, true);
      await publishStatus(dev.sessionId, 'idling', seq + 1, true);
      await waitForAsync(
        async () => {
          const row = await getMemberRow(wg.id, 'dev');
          return row?.idleActionCount === 1 ? row : undefined;
        },
        25_000,
        'single action after duplicate events',
      );
      await sleep(2_000);
      expect((await getMemberRow(wg.id, 'dev')).idleActionCount).toBe(1);
      const nudgeMessages = (await inputTexts(dev.sessionId)).filter((text) =>
        text.includes('请继续当前任务'),
      );
      expect(nudgeMessages).toHaveLength(1);
      expect(await escalationRows(wg.id)).toHaveLength(0);
    }, 180_000);

    it('API-WGRI11: members_list 权限与 GraphQL 运行态同源', async () => {
      const { wg, dev } = await idleScenario('wgri11');
      const result = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'members_list',
      );
      expect(result.isError).toBe(false);
      expect(result.data.group).toEqual({
        id: wg.id,
        name: wg.name,
        status: 'ACTIVE',
      });
      const listed = (result.data.members as any[]).find((member) => member.slug === 'dev');
      // idleScenario 在首次查询后写入了回合基线，比较前重取一次 GraphQL 运行态。
      const fresh = await gql<any>(WORKGROUP_RUNTIME, { id: wg.id }, user.token);
      const graph = memberBySlug(fresh.workgroup, 'dev');
      expect(listed).toMatchObject({
        slug: 'dev',
        kind: graph.kind,
        state: graph.state,
        sessionStatus: graph.sessionStatus,
        lastSessionActivityAt: graph.lastSessionActivityAt,
        statusUpdatedAt: graph.statusUpdatedAt,
        idleActionCount: graph.idleActionCount,
        idleActionAt: graph.idleActionAt,
        idleStalled: graph.idleStalled,
        failReason: graph.failReason,
      });
      expect(JSON.stringify(result.data)).not.toContain('body');

      // 普通成员会话未装配编排者工具（relay 层拒绝）
      const devToken = sessionToken(fake, dev.sessionId);
      const forbidden = await relayOrchestratorTool(
        fake,
        devToken,
        dev.sessionId,
        'members_list',
      );
      expect(forbidden.body.error).toMatchObject({
        code: 'SERVER_NOT_FOUND',
        message: 'Server not assembled in this session',
      });
    }, 120_000);

    it('API-WGRI12: 通知偏好 10 类默认开启；基础 workgroups 查询不受运行态影响', async () => {
      const settings = await gql<any>(
        `query { notificationSettings { preferences { categories { category enabled } } } }`,
        undefined,
        user.token,
      );
      const categories = settings.notificationSettings.preferences.categories as any[];
      expect(categories).toHaveLength(10);
      const workgroupCategory = categories.find(
        (entry) => entry.category === 'WORKGROUP_INTERVENTION',
      );
      expect(workgroupCategory).toMatchObject({ enabled: true });

      const base = await gql<any>(WORKGROUPS, undefined, user.token);
      expect(Array.isArray(base.workgroups)).toBe(true);

      const off = categories.map((entry) => ({
        category: entry.category,
        enabled: entry.category === 'WORKGROUP_INTERVENTION' ? false : entry.enabled,
      }));
      const updated = await gql<any>(
        `mutation Update($input: NotificationPreferencesInput!) {
          updateNotificationPreferences(input: $input) { categories { category enabled } }
        }`,
        {
          input: {
            categories: off,
            quietHours: { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' },
            webActiveSuppression: { mode: 'OFF', delaySeconds: 60 },
          },
        },
        user.token,
      );
      expect(
        updated.updateNotificationPreferences.categories.find(
          (entry: any) => entry.category === 'WORKGROUP_INTERVENTION',
        ).enabled,
      ).toBe(false);

      await gql<any>(
        `mutation Enable($input: NotificationPreferencesInput!) {
          updateNotificationPreferences(input: $input) { categories { category enabled } }
        }`,
        {
          input: {
            categories: off.map((entry) => ({
              category: entry.category,
              enabled: true,
            })),
            quietHours: { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' },
            webActiveSuppression: { mode: 'OFF', delaySeconds: 60 },
          },
        },
        user.token,
      );
    }, 120_000);
  });
  // -------------------------------------------------------------------------
  // 4.8 成员运行期更换模型（API-WGSM1~16，#762）
  // -------------------------------------------------------------------------
  describe.skipIf(!HAS_IDLE_ENV)('4.8 成员运行期更换模型（API-WGSM1~16）', () => {
    const MODEL_OPTIONS = [
      { id: 'mimo', name: 'MiMo' },
      { id: 'gpt', name: 'GPT', provider: 'openai' },
    ];
    const MODE_OPTIONS = [
      { id: 'build', name: 'Build' },
      { id: 'plan', name: 'Plan', description: '规划' },
    ];
    /** GraphQL 对可选字段显式返回 null；MCP 侧无该键。统一归一后比较，避免 null/缺键假红。 */
    function normalizeModels(list: any[] | null | undefined) {
      return (list ?? []).map((entry) => ({
        id: entry.id,
        name: entry.name,
        provider: entry.provider ?? null,
      }));
    }
    function normalizeModes(list: any[] | null | undefined) {
      return (list ?? []).map((entry) => ({
        id: entry.id,
        name: entry.name,
        description: entry.description ?? null,
      }));
    }
    const EXPECTED_MODELS = normalizeModels(MODEL_OPTIONS);
    const EXPECTED_MODES = normalizeModes(MODE_OPTIONS);
    const MODEL_FIELDS = `
      effectiveModelId effectiveModeId
      availableModels { id name provider }
      availableModes { id name description }
    `;
    const MEMBER_FIELDS = `
      id slug kind subject state sessionId sessionStatus
      ${MEMBER_RUNTIME_FIELDS}
      agentConfig { acpServerType modeId modelId }
      ${MODEL_FIELDS}
    `;
    const WORKGROUP_MODELS = `
      query WorkgroupModels($id: ID!) {
        workgroup(id: $id) { id status members { ${MEMBER_FIELDS} } }
      }
    `;
    const SWITCH_MEMBER_MODEL = `
      mutation SwitchMemberModel(
        $workgroupId: ID!, $memberId: ID!, $modelId: String!,
        $modeId: String, $continuePrompt: String
      ) {
        switchWorkgroupMemberModel(
          workgroupId: $workgroupId, memberId: $memberId, modelId: $modelId,
          modeId: $modeId, continuePrompt: $continuePrompt
        ) { ${MEMBER_FIELDS} }
      }
    `;

    let redis: Redis | null = null;

    beforeAll(() => {
      redis = new Redis(REDIS_URL, {
        enableOfflineQueue: false,
        retryStrategy: () => null,
        ...(REDIS_URL.startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
      });
    });

    afterAll(async () => {
      redis?.disconnect();
      redis = null;
    });

    function oid(id: string): mongoose.Types.ObjectId {
      return new mongoose.Types.ObjectId(id);
    }

    async function waitForAsync<T>(
      fn: () => Promise<T | undefined>,
      timeoutMs: number,
      label: string,
    ): Promise<T> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const value = await fn();
        if (value !== undefined) return value;
        await sleep(200);
      }
      throw new Error(`Timeout waiting for ${label}`);
    }

    function resetFakeEvents(): void {
      fake.events.length = 0;
      fake.eventLog.length = 0;
      fake.setModes.length = 0;
      fake.setModels.length = 0;
      fake.messages.length = 0;
    }

    /** 仅本会话相关的事件名序列（避免其他会话 / 延迟到达的提示污染） */
    function sessionEventTypes(sessionId: string): string[] {
      return fake.eventLog
        .filter((entry) => entry.sessionId === sessionId)
        .map((entry) => entry.type);
    }

    function sessionSetModels(sessionId: string): string[] {
      return fake.setModels
        .filter((entry) => entry.sessionId === sessionId)
        .map((entry) => entry.modelId);
    }

    function sessionSetModes(sessionId: string): string[] {
      return fake.setModes
        .filter((entry) => entry.sessionId === sessionId)
        .map((entry) => entry.modeId);
    }

    async function getMemberRow(workgroupId: string, slug: string): Promise<any> {
      return mongoose.connection
        .collection('workgroupmembers')
        .findOne({ workgroupId: oid(workgroupId), slug });
    }

    async function getSessionRow(sessionId: string): Promise<any> {
      return mongoose.connection.collection('sessions').findOne({ _id: oid(sessionId) });
    }

    async function updateSession(sessionId: string, set: Record<string, unknown>): Promise<void> {
      await mongoose.connection
        .collection('sessions')
        .updateOne({ _id: oid(sessionId) }, { $set: set });
    }

    async function publishStatus(
      sessionId: string,
      status: string,
      statusSeq: number,
    ): Promise<void> {
      await redis!.publish('session:status', JSON.stringify({ sessionId, status, statusSeq }));
    }

    async function countGroupMessages(workgroupId: string): Promise<number> {
      return mongoose.connection
        .collection('workgroupmessages')
        .countDocuments({ workgroupId: oid(workgroupId) });
    }

    async function inputMessages(sessionId: string): Promise<any[]> {
      return mongoose.connection
        .collection('acpmessages')
        .find({ sessionId: oid(sessionId), direction: 'input' })
        .sort({ createdAt: 1 })
        .toArray();
    }

    function inputText(message: any): string {
      const content = message?.content;
      if (typeof content === 'string') return content;
      if (content?.content?.text) return String(content.content.text);
      if (content?.content && Array.isArray(content.content)) {
        return content.content.map((part: any) => String(part?.text ?? '')).join('');
      }
      return JSON.stringify(content ?? '');
    }

    const SWITCH_RELEVANT_EVENTS = ['acp:cancel', 'acp:set-mode', 'acp:set-model', 'acp:message'];

    async function switchModel(
      workgroupId: string,
      memberId: string,
      modelId: string,
      extra: { modeId?: string | null; continuePrompt?: string | null } = {},
    ) {
      return gqlRaw<{ switchWorkgroupMemberModel: any }>(
        SWITCH_MEMBER_MODEL,
        {
          workgroupId,
          memberId,
          modelId,
          ...(extra.modeId === undefined ? {} : { modeId: extra.modeId }),
          ...(extra.continuePrompt === undefined
            ? {}
            : { continuePrompt: extra.continuePrompt }),
        },
        user.token,
      );
    }

    async function switchFixture(
      tag: string,
      options: {
        status?: string;
        snapshot?: { acpServerType: string; modeId: string; modelId: string } | null;
        idleActionCount?: number;
        currentModelId?: string | null;
        currentModeId?: string | null;
        availableModels?: unknown[];
        modes?: unknown[];
        controllerId?: string;
        worktreeMode?: string;
      } = {},
    ) {
      const wg = await newWorkgroup(fake, tag);
      const roleArgs: Record<string, unknown> = {
        slug: 'dev',
        subject: '开发',
        initial_prompt: '实现',
      };
      if (options.snapshot) {
        roleArgs.acp_server_type = options.snapshot.acpServerType;
        roleArgs.mode_id = options.snapshot.modeId;
        roleArgs.model_id = options.snapshot.modelId;
      }
      const created = await callOrchestratorTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'role_create',
        roleArgs,
      );
      expect(created.isError, JSON.stringify(created.data)).toBe(false);
      const member = await getMemberRow(wg.id, 'dev');
      expect(member?.sessionId).toBeTruthy();
      const sessionId = String(member.sessionId);
      await updateSession(sessionId, {
        status: options.status ?? 'idling',
        currentModelId:
          options.currentModelId === undefined ? 'mimo' : options.currentModelId,
        currentModeId:
          options.currentModeId === undefined ? 'build' : options.currentModeId,
        availableModels: options.availableModels ?? MODEL_OPTIONS,
        modes: options.modes ?? MODE_OPTIONS,
        statusSeq: 10,
      });
      if (options.idleActionCount !== undefined) {
        await mongoose.connection.collection('workgroupmembers').updateOne(
          { _id: member._id },
          {
            $set: {
              idleActionCount: options.idleActionCount,
              idleActionAt: options.idleActionCount > 0 ? new Date() : null,
            },
          },
        );
      }
      // role_create 的初始提示可能晚于 fixture 返回才到达控制器；先等它落网，
      // 后续 resetFakeEvents 才能保证命令序列断言只包含本次换模型（API spec §2.3）。
      await waitForAsync(
        async () =>
          fake.eventLog.some(
            (entry) => entry.type === 'acp:message' && entry.sessionId === sessionId,
          )
            ? true
            : undefined,
        10_000,
        'member initial prompt delivery',
      );
      return { wg, member, memberId: String(member._id), sessionId };
    }

    it('API-WGSM1: 4 字段装配与优先级（会话 → 快照 → 组默认；无会话/行缺失为 null）', async () => {
      const fx = await switchFixture('wgsm1', {
        snapshot: { acpServerType: 'opencode', modeId: 'plan', modelId: 'gpt' },
        currentModelId: 'mimo',
        currentModeId: 'build',
      });

      let view = await gql<any>(WORKGROUP_MODELS, { id: fx.wg.id }, user.token);
      let dev = memberBySlug(view.workgroup, 'dev');
      expect(dev.effectiveModelId).toBe('mimo');
      expect(dev.effectiveModeId).toBe('build');
      expect(normalizeModels(dev.availableModels)).toEqual(EXPECTED_MODELS);
      expect(normalizeModes(dev.availableModes)).toEqual(EXPECTED_MODES);

      // 会话当前值缺失 → 回退成员快照
      await updateSession(fx.sessionId, { currentModelId: null, currentModeId: null });
      view = await gql<any>(WORKGROUP_MODELS, { id: fx.wg.id }, user.token);
      dev = memberBySlug(view.workgroup, 'dev');
      expect(dev.effectiveModelId).toBe('gpt');
      expect(dev.effectiveModeId).toBe('plan');

      // 成员快照缺失（继承）→ 回退组默认
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne({ _id: oid(fx.memberId) }, { $unset: { agentConfig: 1 } });
      const groupRow = await mongoose.connection
        .collection('workgroups')
        .findOne({ _id: oid(fx.wg.id) });
      view = await gql<any>(WORKGROUP_MODELS, { id: fx.wg.id }, user.token);
      dev = memberBySlug(view.workgroup, 'dev');
      expect(dev.effectiveModelId).toBe(groupRow!.agentConfig?.modelId ?? null);
      expect(dev.effectiveModeId).toBe(groupRow!.agentConfig?.modeId ?? null);

      // 会话存在但清单为空 → []
      await updateSession(fx.sessionId, { availableModels: [], modes: [] });
      view = await gql<any>(WORKGROUP_MODELS, { id: fx.wg.id }, user.token);
      dev = memberBySlug(view.workgroup, 'dev');
      expect(dev.availableModels).toEqual([]);
      expect(dev.availableModes).toEqual([]);

      // HUMAN / 会话行缺失 → null
      const human = view.workgroup.members.find((entry: any) => entry.kind === 'HUMAN');
      expect(human.effectiveModelId).toBeNull();
      expect(human.availableModels).toBeNull();
      await mongoose.connection.collection('sessions').deleteOne({ _id: oid(fx.sessionId) });
      view = await gql<any>(WORKGROUP_MODELS, { id: fx.wg.id }, user.token);
      dev = memberBySlug(view.workgroup, 'dev');
      expect(dev.effectiveModelId).toBeNull();
      expect(dev.availableModels).toBeNull();
      expect(dev.availableModes).toBeNull();
    });

    it('API-WGSM2: 空闲成员切换 + 续跑 + 复位（不落群消息、无 set-mode）', async () => {
      const fx = await switchFixture('wgsm2', { idleActionCount: 2 });
      resetFakeEvents();
      const beforeMessageCount = await countGroupMessages(fx.wg.id);
      const beforeInputs = (await inputMessages(fx.sessionId)).length;

      const res = await switchModel(fx.wg.id, fx.memberId, 'gpt', {
        continuePrompt: '重点先把测试补齐',
      });
      expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
      const returned = res.data!.switchWorkgroupMemberModel;
      expect(returned.effectiveModelId).toBe('gpt');
      expect(returned.agentConfig).toMatchObject({ modelId: 'gpt', modeId: 'build' });
      expect(returned.availableModels.length).toBeGreaterThan(0);

      const member = await getMemberRow(fx.wg.id, 'dev');
      expect(member!.agentConfig).toMatchObject({
        acpServerType: 'opencode',
        modeId: 'build',
        modelId: 'gpt',
      });
      expect(member!.idleActionCount).toBe(0);
      expect(member!.idleActionAt).toBeNull();

      const session = await getSessionRow(fx.sessionId);
      expect(session!.currentModelId).toBe('gpt');
      expect(session!.currentModeId).toBe('build');

      const inputs = await inputMessages(fx.sessionId);
      expect(inputs.length).toBe(beforeInputs + 1);
      const text = inputText(inputs.at(-1));
      expect(text).toContain('模型已切换');
      expect(text).toContain('检查未读');
      expect(text).toContain('继续未完成');
      expect(text).toContain('重点先把测试补齐');

      expect(await countGroupMessages(fx.wg.id)).toBe(beforeMessageCount);
      expect(sessionSetModes(fx.sessionId)).toEqual([]);
      expect(sessionSetModels(fx.sessionId)).toEqual(['gpt']);
      await waitForAsync(
        async () => (sessionEventTypes(fx.sessionId).includes('acp:message') ? true : undefined),
        10_000,
        'continue prompt acp:message',
      );
      const switchEvents = sessionEventTypes(fx.sessionId).filter((event) =>
        SWITCH_RELEVANT_EVENTS.includes(event),
      );
      expect(switchEvents).toEqual(['acp:set-model', 'acp:message']);
    });

    it('API-WGSM3: 执行中成员 停止 → 等空闲 → 切模式 → 切模型 → 续跑（严格有序）', async () => {
      const fx = await switchFixture('wgsm3', { status: 'running', currentModelId: 'gpt' });
      resetFakeEvents();

      const pending = switchModel(fx.wg.id, fx.memberId, 'mimo', { modeId: 'plan' });
      await waitForAsync(
        async () => (sessionEventTypes(fx.sessionId).includes('acp:cancel') ? true : undefined),
        10_000,
        'acp:cancel',
      );
      await updateSession(fx.sessionId, { status: 'idling', statusSeq: 11 });
      await publishStatus(fx.sessionId, 'idling', 11);

      const res = await pending;
      expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
      const returned = res.data!.switchWorkgroupMemberModel;
      expect(returned.agentConfig).toMatchObject({ modeId: 'plan', modelId: 'mimo' });

      await waitForAsync(
        async () => (sessionEventTypes(fx.sessionId).includes('acp:message') ? true : undefined),
        10_000,
        'continue prompt acp:message',
      );
      const sequence = sessionEventTypes(fx.sessionId).filter((event) =>
        SWITCH_RELEVANT_EVENTS.includes(event),
      );
      expect(sequence).toEqual(['acp:cancel', 'acp:set-mode', 'acp:set-model', 'acp:message']);
      expect(sessionSetModes(fx.sessionId)).toEqual(['plan']);
      expect(sessionSetModels(fx.sessionId)).toEqual(['mimo']);

      const session = await getSessionRow(fx.sessionId);
      expect(session!.currentModeId).toBe('plan');
      const member = await getMemberRow(fx.wg.id, 'dev');
      expect(member!.agentConfig).toMatchObject({ modeId: 'plan', modelId: 'mimo' });
      expect(member!.idleActionCount).toBe(0);
    });

    it('API-WGSM4: 运行期 modeId 空值语义（不下发 set-mode）+ 仅切模式（跳过 set-model）', async () => {
      for (const [label, extra] of [
        ['empty', { modeId: '' }],
        ['null', { modeId: null }],
        ['omitted', {}],
      ] as const) {
        const fx = await switchFixture(`wgsm4-${label}`);
        resetFakeEvents();
        const res = await switchModel(fx.wg.id, fx.memberId, 'gpt', extra as never);
        expect(res.errors, `${label}: ${JSON.stringify(res.errors)}`).toBeUndefined();
        expect(sessionSetModes(fx.sessionId), label).toEqual([]);
        const member = await getMemberRow(fx.wg.id, 'dev');
        expect(member!.agentConfig.modeId, label).toBe('build');
        const session = await getSessionRow(fx.sessionId);
        expect(session!.currentModeId, label).toBe('build');
      }

      const onlyMode = await switchFixture('wgsm4-mode');
      resetFakeEvents();
      const res = await switchModel(onlyMode.wg.id, onlyMode.memberId, 'mimo', {
        modeId: 'plan',
      });
      expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
      const returned = res.data!.switchWorkgroupMemberModel;
      expect(returned.effectiveModelId).toBe('mimo');
      expect(returned.effectiveModeId).toBe('plan');
      expect(sessionSetModels(onlyMode.sessionId)).toEqual([]);
      expect(sessionSetModes(onlyMode.sessionId)).toEqual(['plan']);
      const member = await getMemberRow(onlyMode.wg.id, 'dev');
      expect(member!.agentConfig).toMatchObject({ modeId: 'plan', modelId: 'mimo' });
    }, 60_000);

    it('API-WGSM5: 停止 15s 未收敛 → SESSION_STOP_TIMEOUT，原模型不变、无续跑', async () => {
      const fx = await switchFixture('wgsm5', { status: 'running', idleActionCount: 2 });
      resetFakeEvents();

      const res = await switchModel(fx.wg.id, fx.memberId, 'gpt');
      expect(res.errors?.[0]?.extensions?.code).toBe('SESSION_STOP_TIMEOUT');
      await sleep(300);

      const member = await getMemberRow(fx.wg.id, 'dev');
      expect(member!.agentConfig ?? null).toBeNull();
      expect(member!.idleActionCount).toBe(2);
      const session = await getSessionRow(fx.sessionId);
      expect(session!.currentModelId).toBe('mimo');
      expect(sessionSetModels(fx.sessionId)).toEqual([]);
      expect(sessionSetModes(fx.sessionId)).toEqual([]);
      expect(sessionEventTypes(fx.sessionId)).not.toContain('acp:set-model');
      const inputs = await inputMessages(fx.sessionId);
      expect(inputs.some((message) => inputText(message).includes('模型已切换'))).toBe(false);
    }, 40_000);

    it('API-WGSM6: 权威清单校验（MODEL/MODE_NOT_AVAILABLE + 清单不可用硬失败）', async () => {
      const fx = await switchFixture('wgsm6');
      resetFakeEvents();

      const badModel = await switchModel(fx.wg.id, fx.memberId, 'not-exist');
      expect(badModel.errors?.[0]?.extensions?.code).toBe('MODEL_NOT_AVAILABLE');
      expect(
        (badModel.errors?.[0]?.extensions?.details?.availableModels ?? []).map(
          (entry: any) => entry.id,
        ),
      ).toEqual(expect.arrayContaining(['mimo', 'gpt']));

      const badMode = await switchModel(fx.wg.id, fx.memberId, 'gpt', {
        modeId: 'not-exist',
      });
      expect(badMode.errors?.[0]?.extensions?.code).toBe('MODE_NOT_AVAILABLE');
      expect(
        (badMode.errors?.[0]?.extensions?.details?.availableModes ?? []).map(
          (entry: any) => entry.id,
        ),
      ).toEqual(expect.arrayContaining(['build', 'plan']));

      expect(sessionEventTypes(fx.sessionId)).not.toContain('acp:set-model');
      expect(sessionEventTypes(fx.sessionId)).not.toContain('acp:cancel');

      // F11：独立控制器（fresh acp:options 缓存键）+ 会话清单为空 + 探测失败
      const probeFake = await registerFakeController(user.token, 'wgsm6', {
        respondProbe: false,
      });
      try {
        const wg = await newWorkgroup(probeFake, 'wgsm6-probe');
        const created = await callOrchestratorTool(
          probeFake,
          wg.orchestratorToken,
          wg.orchestratorSessionId,
          'role_create',
          { slug: 'dev', subject: '开发', initial_prompt: '实现' },
        );
        expect(created.isError).toBe(false);
        const member = await getMemberRow(wg.id, 'dev');
        await updateSession(String(member!.sessionId), {
          status: 'idling',
          currentModelId: null,
          currentModeId: null,
          availableModels: [],
          modes: [],
        });
        const res = await switchModel(wg.id, String(member!._id), 'gpt');
        expect(res.errors?.[0]?.extensions?.code).toBe('HARNESS_OPTIONS_UNAVAILABLE');
      } finally {
        probeFake.client.disconnect();
      }
    }, 90_000);

    it('API-WGSM7: 参数与无变更（INVALID_PARAMS，不停止不续跑）', async () => {
      const fx = await switchFixture('wgsm7');
      resetFakeEvents();

      const emptyModel = await switchModel(fx.wg.id, fx.memberId, '');
      expect(emptyModel.errors?.[0]?.extensions?.code).toBe('INVALID_PARAMS');

      const unchanged = await switchModel(fx.wg.id, fx.memberId, 'mimo');
      expect(unchanged.errors?.[0]?.extensions?.code).toBe('INVALID_PARAMS');
      // 显式传入当前模式也视为无变更（模型与模式都未变）
      const sameMode = await switchModel(fx.wg.id, fx.memberId, 'mimo', { modeId: 'build' });
      expect(sameMode.errors?.[0]?.extensions?.code).toBe('INVALID_PARAMS');
      expect(sessionEventTypes(fx.sessionId)).not.toContain('acp:cancel');

      const tooLong = await switchModel(fx.wg.id, fx.memberId, 'gpt', {
        continuePrompt: 'x'.repeat(501),
      });
      expect(tooLong.errors?.[0]?.extensions?.code).toBe('INVALID_PARAMS');

      const member = await getMemberRow(fx.wg.id, 'dev');
      expect(member!.agentConfig ?? null).toBeNull();
      expect(sessionEventTypes(fx.sessionId)).not.toContain('acp:set-model');
    });

    it('API-WGSM8a: 只读留档穿透锁内 assertSessionWritable（idling / running 双路径）', async () => {
      for (const status of ['idling', 'running'] as const) {
        // 独立控制器 + 独立工作区，避免删除 controllerworkspaces 影响共享夹具
        const roFake = await registerFakeController(user.token, `wgsm8a-${status}`);
        try {
          const workspaceId = await ensureWorkspace(roFake);
          const wg = await newWorkgroup(roFake, `wgsm8a-${status}`);
          const created = await callOrchestratorTool(
            roFake,
            wg.orchestratorToken,
            wg.orchestratorSessionId,
            'role_create',
            { slug: 'dev', subject: '开发', initial_prompt: '实现' },
          );
          expect(created.isError).toBe(false);
          const member = await getMemberRow(wg.id, 'dev');
          await updateSession(String(member!.sessionId), {
            status,
            currentModelId: 'mimo',
            currentModeId: 'build',
            availableModels: MODEL_OPTIONS,
            modes: MODE_OPTIONS,
          });
          // 删除工作目录行（新旧集合）→ 只读留档（WORKSPACE_MISSING）
          const workspaceOid = oid(workspaceId);
          await Promise.all([
            mongoose.connection.collection('workingdirectories').deleteOne({ _id: workspaceOid }),
            mongoose.connection.collection('controllerworkspaces').deleteOne({ _id: workspaceOid }),
          ]);
          roFake.events.length = 0;
          roFake.eventLog.length = 0;
          roFake.setModels.length = 0;
          roFake.setModes.length = 0;

          const res = await switchModel(wg.id, String(member!._id), 'gpt');
          expect(res.errors?.[0]?.extensions?.code, status).toBe('INVALID_STATE');
          expect(res.errors?.[0]?.message, status).toContain('会话不可写');
          await sleep(200);

          const after = await getMemberRow(wg.id, 'dev');
          expect(after!.agentConfig ?? null, status).toBeNull();
          const session = await getSessionRow(String(member!.sessionId));
          expect(session!.currentModelId, status).toBe('mimo');
          expect(sessionSetModels(String(member!.sessionId))).toEqual([]);
          expect(sessionSetModes(String(member!.sessionId))).toEqual([]);
          // running 变体：写前校验先于停止
          if (status === 'running') {
            expect(sessionEventTypes(String(member!.sessionId))).not.toContain('acp:cancel');
          }
        } finally {
          roFake.client.disconnect();
        }
      }
    }, 120_000);

    it('API-WGSM8b: 状态/归属/可见性拒绝矩阵（零副作用）', async () => {
      const fx = await switchFixture('wgsm8b');
      resetFakeEvents();

      // 成员非 ACTIVE
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne({ _id: oid(fx.memberId) }, { $set: { state: 'FAILED' } });
      expect(
        (await switchModel(fx.wg.id, fx.memberId, 'gpt')).errors?.[0]?.extensions?.code,
      ).toBe('INVALID_STATE');
      await mongoose.connection
        .collection('workgroupmembers')
        .updateOne({ _id: oid(fx.memberId) }, { $set: { state: 'ACTIVE' } });

      // HUMAN
      const humanRow = await getMemberRow(fx.wg.id, 'human');
      expect(
        (await switchModel(fx.wg.id, String(humanRow!._id), 'gpt')).errors?.[0]?.extensions
          ?.code,
      ).toBe('INVALID_STATE');

      // connecting / ended / 会话行缺失
      for (const status of ['connecting', 'ended'] as const) {
        await updateSession(fx.sessionId, { status });
        expect(
          (await switchModel(fx.wg.id, fx.memberId, 'gpt')).errors?.[0]?.extensions?.code,
          status,
        ).toBe('INVALID_STATE');
      }
      await mongoose.connection.collection('sessions').deleteOne({ _id: oid(fx.sessionId) });
      expect(
        (await switchModel(fx.wg.id, fx.memberId, 'gpt')).errors?.[0]?.extensions?.code,
      ).toBe('INVALID_STATE');

      // 已归档组
      const archived = await switchFixture('wgsm8b-arch');
      await gql(ARCHIVE_WORKGROUP, { id: archived.wg.id }, user.token);
      expect(
        (await switchModel(archived.wg.id, archived.memberId, 'gpt')).errors?.[0]?.extensions
          ?.code,
      ).toBe('INVALID_STATE');

      // 跨组成员：memberId 不属于该组 → NOT_FOUND（不泄露存在性）
      const other = await switchFixture('wgsm8b-other');
      expect(
        (await switchModel(other.wg.id, fx.memberId, 'gpt')).errors?.[0]?.extensions?.code,
      ).toBe('NOT_FOUND');

      expect(fake.setModels).toEqual([]);
      expect(fake.setModes).toEqual([]);
    }, 60_000);

    it('API-WGSM9: 等待期间会话终止 → INVALID_STATE（终态提前打断，不空等 15s）', async () => {
      const fx = await switchFixture('wgsm9', { status: 'running' });
      resetFakeEvents();
      const startedAt = Date.now();

      const pending = switchModel(fx.wg.id, fx.memberId, 'gpt');
      await waitForAsync(
        async () => (sessionEventTypes(fx.sessionId).includes('acp:cancel') ? true : undefined),
        10_000,
        'acp:cancel',
      );
      await updateSession(fx.sessionId, { status: 'ended', statusSeq: 12 });
      await publishStatus(fx.sessionId, 'ended', 12);

      const res = await pending;
      expect(res.errors?.[0]?.extensions?.code).toBe('INVALID_STATE');
      expect(Date.now() - startedAt).toBeLessThan(15_000);
      expect(sessionEventTypes(fx.sessionId)).not.toContain('acp:set-model');
      const member = await getMemberRow(fx.wg.id, 'dev');
      expect(member!.agentConfig ?? null).toBeNull();
    }, 40_000);

    it('API-WGSM10: 续跑提示内容单行化，不新增群消息、不改未读', async () => {
      const fx = await switchFixture('wgsm10');
      const before = await gql<any>(WORKGROUP_RUNTIME, { id: fx.wg.id }, user.token);
      const beforeMessageCount = await countGroupMessages(fx.wg.id);
      const beforeMessages = before.workgroup.messages.length;
      const beforeUnread = before.workgroup.unreadForHuman;

      const res = await switchModel(fx.wg.id, fx.memberId, 'gpt', {
        continuePrompt: '重点：\n先补测试',
      });
      expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();

      const inputs = await inputMessages(fx.sessionId);
      const text = inputText(inputs.at(-1));
      expect(text).toContain('模型已切换');
      expect(text).toContain('检查未读');
      expect(text).toContain('继续未完成');
      expect(text).toContain('status_update');
      expect(text).toContain('重点： 先补测试');
      expect(text).not.toContain('重点：\n先补测试');

      expect(await countGroupMessages(fx.wg.id)).toBe(beforeMessageCount);
      const after = await gql<any>(WORKGROUP_RUNTIME, { id: fx.wg.id }, user.token);
      expect(after.workgroup.messages.length).toBe(beforeMessages);
      expect(after.workgroup.unreadForHuman).toBe(beforeUnread);
    });

    it('API-WGSM11: 第 5 复位入口；群消息投递不清零', async () => {
      const fx = await switchFixture('wgsm11', { idleActionCount: 2 });
      const res = await switchModel(fx.wg.id, fx.memberId, 'gpt');
      expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
      let member = await getMemberRow(fx.wg.id, 'dev');
      expect(member!.idleActionCount).toBe(0);
      expect(member!.idleActionAt).toBeNull();

      // dispatchMessage 路径不复位（预置计数后经 MCP message_send 投递给该成员）
      await mongoose.connection.collection('workgroupmembers').updateOne(
        { _id: oid(fx.memberId) },
        { $set: { idleActionCount: 1, idleActionAt: new Date() } },
      );
      resetFakeEvents();
      const sent = await callMemberTool(
        fake,
        fx.wg.orchestratorToken,
        fx.wg.orchestratorSessionId,
        'message_send',
        {
          slug: `note-${Date.now()}`,
          subject: '通知',
          description: '群消息',
          body: '正文',
          receivers: ['dev'],
        },
      );
      expect(sent.isError).toBe(false);
      await waitForAsync(
        async () => (sessionEventTypes(fx.sessionId).includes('acp:message') ? true : undefined),
        10_000,
        'dispatch acp:message',
      );
      member = await getMemberRow(fx.wg.id, 'dev');
      expect(member!.idleActionCount).toBe(1);
    }, 60_000);

    it('API-WGSM12: 并发互斥与重复提交（同成员串行 / 不同成员并行 / 与消息调度互斥）', async () => {
      // ② 同成员并发两次同一目标：只产生一次效果（锁内二次无变更校验）
      const dup = await switchFixture('wgsm12-dup');
      resetFakeEvents();
      const [first, second] = await Promise.all([
        switchModel(dup.wg.id, dup.memberId, 'gpt'),
        switchModel(dup.wg.id, dup.memberId, 'gpt'),
      ]);
      const codes = [first, second].map((entry) => entry.errors?.[0]?.extensions?.code);
      expect(codes.filter((code) => code === undefined)).toHaveLength(1);
      expect(codes.filter((code) => code === 'INVALID_PARAMS')).toHaveLength(1);
      await waitForAsync(
        async () => (sessionEventTypes(dup.sessionId).includes('acp:message') ? true : undefined),
        10_000,
        'dup continue prompt',
      );
      const inputs = await inputMessages(dup.sessionId);
      expect(
        inputs.filter((message) => inputText(message).includes('模型已切换')),
      ).toHaveLength(1);

      // ① 同成员并发不同目标：成员级锁串行，最终为后完成者，命令不交错
      const serial = await switchFixture('wgsm12-serial', {
        availableModels: [...MODEL_OPTIONS, { id: 'o3', name: 'O3' }],
      });
      resetFakeEvents();
      const results = await Promise.all([
        switchModel(serial.wg.id, serial.memberId, 'gpt'),
        switchModel(serial.wg.id, serial.memberId, 'o3'),
      ]);
      for (const entry of results) {
        expect(entry.errors, JSON.stringify(entry.errors)).toBeUndefined();
      }
      await waitForAsync(
        async () => (sessionSetModels(serial.sessionId).length >= 2 ? true : undefined),
        20_000,
        'two set-model commands',
      );
      const finalSession = await getSessionRow(serial.sessionId);
      // 并发抢锁顺序不假设：命令集合稳定为两个目标，最终生效模型 = 最后一条下发命令
      expect([...sessionSetModels(serial.sessionId)].sort()).toEqual(['gpt', 'o3']);
      expect(finalSession!.currentModelId).toBe(sessionSetModels(serial.sessionId).at(-1));

      // ③ 不同成员并行：互不阻塞
      const pair = await switchFixture('wgsm12-pair');
      const qa = await callOrchestratorTool(
        fake,
        pair.wg.orchestratorToken,
        pair.wg.orchestratorSessionId,
        'role_create',
        { slug: 'qa', subject: '测试', initial_prompt: '回归' },
      );
      expect(qa.isError).toBe(false);
      const qaRow = await getMemberRow(pair.wg.id, 'qa');
      await updateSession(String(qaRow!.sessionId), {
        status: 'idling',
        currentModelId: 'mimo',
        currentModeId: 'build',
        availableModels: MODEL_OPTIONS,
        modes: MODE_OPTIONS,
      });
      const [devRes, qaRes] = await Promise.all([
        switchModel(pair.wg.id, pair.memberId, 'gpt'),
        switchModel(pair.wg.id, String(qaRow!._id), 'gpt'),
      ]);
      expect(devRes.errors, JSON.stringify(devRes.errors)).toBeUndefined();
      expect(qaRes.errors, JSON.stringify(qaRes.errors)).toBeUndefined();

      // ④ 换模型与 MCP message_send 同时发起：同 key 锁，set-model 与续跑 message 不被 cancel 穿插
      const mixed = await switchFixture('wgsm12-mixed');
      resetFakeEvents();
      const switchPromise = switchModel(mixed.wg.id, mixed.memberId, 'gpt');
      const sendPromise = callMemberTool(
        fake,
        mixed.wg.orchestratorToken,
        mixed.wg.orchestratorSessionId,
        'message_send',
        {
          slug: `mixed-${Date.now()}`,
          subject: '通知',
          description: '群消息',
          body: '正文',
          receivers: ['dev'],
        },
      );
      const [switchRes, sendRes] = await Promise.all([switchPromise, sendPromise]);
      expect(switchRes.errors, JSON.stringify(switchRes.errors)).toBeUndefined();
      expect(sendRes.isError).toBe(false);
      const mixedEvents = () => sessionEventTypes(mixed.sessionId);
      await waitForAsync(
        async () => (mixedEvents().filter((event) => event === 'acp:message').length >= 2
          ? true
          : undefined),
        20_000,
        'switch + dispatch messages',
      );
      const setModelIndex = mixedEvents().indexOf('acp:set-model');
      expect(setModelIndex).toBeGreaterThanOrEqual(0);
      const nextRelevant = mixedEvents()
        .slice(setModelIndex + 1)
        .find((event) => SWITCH_RELEVANT_EVENTS.includes(event));
      expect(nextRelevant).toBe('acp:message');
    }, 120_000);

    it('API-WGSM13: members_list 模型字段与 GraphQL 同源；普通成员 relay 层拒绝', async () => {
      const fx = await switchFixture('wgsm13', {
        snapshot: { acpServerType: 'opencode', modeId: 'plan', modelId: 'gpt' },
        currentModelId: 'mimo',
      });

      const listed = await callOrchestratorTool(
        fake,
        fx.wg.orchestratorToken,
        fx.wg.orchestratorSessionId,
        'members_list',
      );
      expect(listed.isError).toBe(false);
      const dev = (listed.data.members as any[]).find((entry) => entry.slug === 'dev');
      expect(dev).toMatchObject({
        acpServerType: 'opencode',
        effectiveModelId: 'mimo',
        effectiveModeId: 'build',
      });
      expect(normalizeModels(dev.availableModels)).toEqual(EXPECTED_MODELS);

      const view = await gql<any>(WORKGROUP_MODELS, { id: fx.wg.id }, user.token);
      const graphDev = memberBySlug(view.workgroup, 'dev');
      expect(graphDev.effectiveModelId).toBe(dev.effectiveModelId);
      expect(graphDev.effectiveModeId).toBe(dev.effectiveModeId);
      expect(normalizeModels(graphDev.availableModels)).toEqual(
        normalizeModels(dev.availableModels),
      );

      // 会话行缺失 → acpServerType 回退组默认
      await mongoose.connection.collection('sessions').deleteOne({ _id: oid(fx.sessionId) });
      const fallback = await callOrchestratorTool(
        fake,
        fx.wg.orchestratorToken,
        fx.wg.orchestratorSessionId,
        'members_list',
      );
      const fallbackDev = (fallback.data.members as any[]).find(
        (entry) => entry.slug === 'dev',
      );
      expect(fallbackDev.acpServerType).toBe('opencode');

      // 普通成员会话未装配 orchestrator 服务 → relay 层拒绝
      const devToken = sessionToken(fake, fx.sessionId);
      const forbidden = await relayOrchestratorTool(
        fake,
        devToken,
        fx.sessionId,
        'members_list',
      );
      expect(forbidden.body.error).toMatchObject({ code: 'SERVER_NOT_FOUND' });
    });

    it('API-WGSM14: MCP role_switch_model 全链路与错误变体', async () => {
      const fx = await switchFixture('wgsm14');
      resetFakeEvents();

      const switched = await callOrchestratorTool(
        fake,
        fx.wg.orchestratorToken,
        fx.wg.orchestratorSessionId,
        'role_switch_model',
        {
          member: 'dev',
          model_id: 'gpt',
          mode_id: 'plan',
          continue_prompt: '先补测试',
        },
      );
      expect(switched.isError).toBe(false);
      expect(switched.data).toMatchObject({
        member: { slug: 'dev', state: 'ACTIVE', sessionStatus: 'idling' },
        previousModelId: 'mimo',
        modelId: 'gpt',
        modeId: 'plan',
        continued: true,
      });
      expect(switched.data.member.acpServerType).toBe('opencode');

      const member = await getMemberRow(fx.wg.id, 'dev');
      expect(member!.agentConfig).toMatchObject({ modeId: 'plan', modelId: 'gpt' });
      const view = await gql<any>(WORKGROUP_MODELS, { id: fx.wg.id }, user.token);
      const dev = memberBySlug(view.workgroup, 'dev');
      expect(dev.effectiveModelId).toBe('gpt');
      expect(dev.effectiveModeId).toBe('plan');

      const missingModel = await callOrchestratorTool(
        fake,
        fx.wg.orchestratorToken,
        fx.wg.orchestratorSessionId,
        'role_switch_model',
        { member: 'dev' },
      );
      expect(missingModel.isError).toBe(true);
      expect(missingModel.data.code).toBe('INVALID_PARAMS');

      const unknownModel = await callOrchestratorTool(
        fake,
        fx.wg.orchestratorToken,
        fx.wg.orchestratorSessionId,
        'role_switch_model',
        { member: 'dev', model_id: 'not-exist' },
      );
      expect(unknownModel.isError).toBe(true);
      expect(unknownModel.data.code).toBe('MODEL_NOT_AVAILABLE');
    });

    it('API-WGSM15: 切换后三处展示一致（effective = agentConfig = session = 下发命令）', async () => {
      const fx = await switchFixture('wgsm15');
      resetFakeEvents();
      const res = await switchModel(fx.wg.id, fx.memberId, 'gpt', { modeId: 'plan' });
      expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();

      const view = await gql<any>(WORKGROUP_MODELS, { id: fx.wg.id }, user.token);
      const dev = memberBySlug(view.workgroup, 'dev');
      const member = await getMemberRow(fx.wg.id, 'dev');
      const session = await getSessionRow(fx.sessionId);

      expect(dev.effectiveModelId).toBe(dev.agentConfig.modelId);
      expect(dev.effectiveModelId).toBe(member!.agentConfig.modelId);
      expect(dev.effectiveModelId).toBe(session!.currentModelId);
      expect(dev.effectiveModelId).toBe(sessionSetModels(fx.sessionId).at(-1));
      expect(dev.effectiveModeId).toBe(dev.agentConfig.modeId);
      expect(dev.effectiveModeId).toBe(session!.currentModeId);
      expect(dev.effectiveModeId).toBe(sessionSetModes(fx.sessionId).at(-1));
      expect(dev.agentConfig.acpServerType).toBe('opencode');
      expect(dev.sessionStatus).toBe(session!.status);
    });

    it('API-WGSM16: 基础查询兼容与既有入口零回归冒烟', async () => {
      // ① 基础选择集（不含 4 新字段）仍可用
      const list = await gql<any>(WORKGROUPS, {}, user.token);
      expect(Array.isArray(list.workgroups)).toBe(true);

      const fx = await switchFixture('wgsm16');
      // ② 既有人工催促
      const nudged = await gql<any>(
        NUDGE_MEMBER,
        { id: fx.wg.id, memberId: fx.memberId, note: '加油' },
        user.token,
      );
      expect(nudged.nudgeWorkgroupMember.sender).toBe('human');
      // ③ 归档（无 worktree 清理）
      const archived = await gql<any>(
        ARCHIVE_WORKGROUP,
        { id: fx.wg.id, destroyWorktrees: false },
        user.token,
      );
      expect(archived.archiveWorkgroup.status).toBe('ARCHIVED');

      // 详情查询含 4 新字段可正常返回
      const detail = await gql<any>(WORKGROUP_MODELS, { id: fx.wg.id }, user.token);
      expect(detail.workgroup.id).toBe(fx.wg.id);
      const dev = memberBySlug(detail.workgroup, 'dev');
      expect(dev).toHaveProperty('effectiveModelId');
      expect(dev).toHaveProperty('availableModes');
    });
  });

});
