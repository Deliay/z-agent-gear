import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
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

const ORCHESTRATOR_TOOLS = 'agent-workgroup-orchestrator-tools';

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
  starts: StartEvent[];
  /** controller 收到的命令时序（acp:stop / git:worktree:remove / fs:remove-dir / ...） */
  events: string[];
  probes: Array<{ serverType: string }>;
  flags: {
    respondAcpCheck: boolean;
    respondProbe: boolean;
    /** 探测成功但清单为空（兼容探测不到清单的 harness，API-WGC6） */
    emptyProbeOptions: boolean;
    gitRemoveSuccess: boolean;
    fsRemoveSuccess: boolean;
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
  id name status controllerId workspaceId createdAt unreadForHuman
  members {
    id slug kind subject state sessionId createdAt destroyedAt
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
  query Session($id: ID!) { session(id: $id) { id status worktreePath worktreeBranch } }
`;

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
  const client = createClient();
  const fake: FakeController = {
    client,
    controllerId: '',
    starts: [],
    events: [],
    probes: [],
    flags: {
      respondAcpCheck: true,
      respondProbe: true,
      emptyProbeOptions: false,
      gitRemoveSuccess: true,
      fsRemoveSuccess: true,
      ...overrides,
    },
    toolRequests: [],
  };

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
      externalSessionId: `ext_${tag}_${data.sessionId}`,
    });
  });
  client.on('acp:stop', (data: { sessionId: string }) => {
    fake.events.push('acp:stop');
    client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_close' });
  });
  client.on('mcp:request', (data: FakeController['toolRequests'][number]) => {
    fake.toolRequests.push(data);
  });

  const heartbeat = setInterval(() => {
    if (client.connected) client.emit('heartbeat');
  }, 30_000);
  client.on('disconnect', () => clearInterval(heartbeat));

  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', {
    key: key.createControllerKey.rawKey,
    hostname: `wgo-${tag}-host`,
    version: '2.20.0',
    homeDir: '/home/fake',
    platform: 'linux',
  });
  fake.controllerId = (await registered).controllerId;
  return fake;
}

let callSeq = 0;

async function relayOrchestratorTool(
  fake: FakeController,
  token: string,
  sessionId: string,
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
      serverName: ORCHESTRATOR_TOOLS,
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

  async function newWorkgroup(fakeController: FakeController = fake, tag = 'wg') {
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
      // 契约 §3.2.3：role_create 回显 agent_config（MCP wire snake_case）
      expect(full.data).toEqual({
        slug: 'full',
        agent_config: { acpServerType: 'kimi_code', modeId: 'build', modelId: 'mimo' },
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
      const stopIndex = fake.events.indexOf('acp:stop');
      const removeIndex = fake.events.indexOf('git:worktree:remove');
      expect(stopIndex).toBeGreaterThanOrEqual(0);
      expect(removeIndex).toBeGreaterThan(stopIndex);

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
      // orchestrator 有 worktree，会被清理；human 永不出现在候选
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
      expect(message).toBe('worktree path is not managed by this workspace');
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
      expect(batch.destroyWorkgroupWorktrees).toMatchObject({
        destroyed: 0,
        failed: 0,
        skipped: 0,
        rejected: 2,
      });
      expect(
        batch.destroyWorkgroupWorktrees.results.every(
          (entry: any) =>
            entry.rejected === true &&
            entry.success === false &&
            entry.skipped === false &&
            entry.error === 'worktree path is not managed by this workspace',
        ),
      ).toBe(true);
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
});
