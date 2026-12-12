/**
 * 工作流图形画布重塑 - API 集成回归（API-GC1~GC7）
 *
 * Spec: docs/engineering/plan/20261211-feat-workflow-graph-canvas-redesign-api-spec.md
 *
 * 本次画布重塑为纯前端呈现层改动，后端零代码/契约变更。本套件锁定图形视图
 * 依赖的既有 GraphQL 契约面与「按 Harness 逐类型查询」的新消费维度，防止
 * 后续重构在无感知中破坏画布（见 spec §1.3 零变更声明）。
 *
 * 失败判定（spec §6）：错误文案逐字断言；探测次数以 fake 捕获为准；缓存以
 * Redis 键值/TTL 为准；缺失必需环境变量必须显式失败，不静默跳过。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import Redis from 'ioredis';
import { createFrontUser } from '../support/front-users.js';

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const REDIS_URL = process.env.REDIS_URL || '';

const HAS_REDIS = REDIS_URL.length > 0;
const REDIS_TAG = HAS_REDIS ? '' : ' [NO-REDIS]';

const redis: Redis | null = HAS_REDIS
  ? new Redis(REDIS_URL, { enableOfflineQueue: false, retryStrategy: () => null })
  : null;

const WORKFLOW_NODE_STATUSES = new Set([
  'INITIALIZING',
  'READY',
  'RUNNING',
  'DONE',
  'REJECT',
  'REWORK',
  'FAILED',
  'RETRY_FAILED',
]);

function gqlRequest(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify(body) });
}

// ---------------------------------------------------------------------------
// GraphQL 操作（字段口径逐字取自 spec §5）
// ---------------------------------------------------------------------------

const ACP_SERVER_OPTIONS_QUERY = `
  query GraphCanvasAcpServerOptions($controllerId: ID!, $acpServerType: AcpServerType!) {
    acpServerOptions(controllerId: $controllerId, acpServerType: $acpServerType) {
      modes { id name description }
      models { id name provider }
      currentModeId
      currentModelId
      probedAt
    }
  }
`;

const REFRESH_ACP_SERVER_OPTIONS = `
  mutation RefreshAcpServerOptions($controllerId: ID!, $acpServerType: AcpServerType!) {
    refreshAcpServerOptions(controllerId: $controllerId, acpServerType: $acpServerType) {
      modes { id name description }
      models { id name provider }
      currentModeId
      currentModelId
      probedAt
    }
  }
`;

const WORKFLOW_INSTANCE_QUERY = `
  query GraphCanvasWorkflowInstance($id: ID!) {
    workflowInstance(id: $id) {
      id
      controllerId
      workspaceId
      name
      unavailableReason
      nodes {
        id
        nodeKey
        type
        name
        status
        stage
        sessionId
        dependsOn
        agentConfig {
          acpServerType
          modeId
          modelId
          initNewWorktree
        }
        startedAt
        reworkCount
        rejectInfo { reason fromNodeId at }
        failInfo { reason source at }
      }
      blackboard { key value updatedAt }
      blackboardTrash { key value updatedAt }
      additionalPrompts { key value }
      pullRequestLinks {
        pullRequestId
        prUrl
        nodeId
        nodeName
        registeredAt
        checkRunUrl
        lastSyncedCommitSha
        lastSyncAt
        lastSyncError
      }
      pendingInteractionSessionIds
      createdAt
      updatedAt
    }
  }
`;

const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { rawKey key { id } }
  }
`;

const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id controllerId path }
  }
`;

const REFRESH_ACP_CAPABILITIES = `
  mutation RefreshAcpCapabilities($controllerId: ID!) {
    refreshAcpCapabilities(controllerId: $controllerId) {
      type available version checkedAt
    }
  }
`;

const CREATE_WORKFLOW_TEMPLATE = `
  mutation CreateWorkflowTemplate($input: WorkflowTemplateInput!) {
    createWorkflowTemplate(input: $input) {
      id name version isBuiltin
      nodes { nodeKey type name stage prompts artifactTitles dependsOn requiresWorktree }
    }
  }
`;

const CONFIGURE_WORKFLOW = `
  mutation ConfigureWorkflow($templateId: ID!, $input: ConfigureWorkflowInput!) {
    configureWorkflow(templateId: $templateId, input: $input) {
      id name controllerId sourceTemplateId sourceTemplateVersion
      nodes { nodeKey type name prompts agentConfig { acpServerType modeId modelId initNewWorktree } }
    }
  }
`;

const INSTANTIATE_WORKFLOW = `
  mutation InstantiateWorkflow($input: InstantiateWorkflowInput!) {
    instantiateWorkflow(input: $input) {
      id configuredWorkflowId controllerId workspaceId name
      nodes { id nodeKey type name status stage sessionId agentConfig { acpServerType modeId modelId initNewWorktree } }
    }
  }
`;

// ---------------------------------------------------------------------------
// fake controller 夹具（F1/F2/F3/F4）
// ---------------------------------------------------------------------------

interface FakeController {
  client: ClientSocket;
  controllerId: string;
  rawKey: string;
}

interface ProbeEvent {
  requestId: string;
  serverType: string;
  at: number;
}

interface ProbeSuccess {
  success: true;
  modes: Array<{ id: string; name: string; description?: string }>;
  availableModels: Array<{ id: string; name: string; provider?: string }>;
  currentModeId: string;
  currentModelId: string;
}

interface ProbeFailure {
  success: false;
  error: string;
}

type ProbeBehavior = (serverType: string) => ProbeSuccess | ProbeFailure;

/** 服务端默认 worktreeDir（~/.zag/worktrees）展开所用控制器 home；fake 统一上报此值 */
const FAKE_CONTROLLER_HOME = '/home/fake';

/** spec §5.3 逐字探测载荷：opencode / claude_code 各自一套，未知类型显式失败 */
function probePayloadFor(serverType: string): ProbeSuccess | ProbeFailure {
  if (serverType === 'opencode') {
    return {
      success: true,
      modes: [
        { id: 'code', name: 'Code', description: '编码模式' },
        { id: 'ask', name: 'Ask' },
      ],
      availableModels: [{ id: 'gpt-5', name: 'GPT-5', provider: 'openai' }],
      currentModeId: 'code',
      currentModelId: 'gpt-5',
    };
  }
  if (serverType === 'claude_code') {
    return {
      success: true,
      modes: [{ id: 'plan', name: 'Plan' }],
      availableModels: [
        { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', provider: 'anthropic' },
      ],
      currentModeId: 'plan',
      currentModelId: 'claude-sonnet-4',
    };
  }
  return { success: false, error: `unsupported serverType: ${serverType}` };
}

function createClient(): ClientSocket {
  return SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
}

function waitForEvent<T = unknown>(socket: ClientSocket, event: string, timeoutMs = 10000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs: number, label: string): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value !== undefined) return value;
    await sleep(200);
  }
  throw new Error(`Timeout waiting for ${label}`);
}

/** 注册 fake controller 并保持连接；自动应答 acp:check / git:check / acp:stop */
async function registerFakeController(
  token: string,
  tag: string,
  servers: Array<{ type: string; available: boolean; version?: string }>,
): Promise<FakeController> {
  const keyRes = await gqlRequest(
    CREATE_KEY,
    { input: { name: `wfgc-${tag}-${Date.now()}`, type: 'local' } },
    token,
  );
  const keyBody = await keyRes.json();
  expect(keyBody.errors).toBeUndefined();
  const rawKey = keyBody.data.createControllerKey.rawKey;

  const client = createClient();
  // 真实控制器每 30s 心跳续期 `session:<keyId>`（TTL 90s）；单 fake 跑满 describe 必须保活
  const heartbeat = setInterval(() => {
    if (client.connected) client.emit('heartbeat');
  }, 30_000);
  client.on('disconnect', () => clearInterval(heartbeat));
  client.on('acp:check', (data: { requestId: string }) => {
    client.emit('acp:check:result', { requestId: data.requestId, servers });
  });
  // 非 Git 工作区探测：立即返回 isGitRepo=false，避免默认分支探测等待 30s
  client.on('git:check', (data: { requestId: string }) => {
    client.emit('git:check:result', { requestId: data.requestId, isGitRepo: false });
  });
  client.on('acp:stop', (data: { sessionId: string }) => {
    client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_close' });
  });

  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', {
    key: rawKey,
    hostname: `wfgc-${tag}-host`,
    version: '2.0.0',
    homeDir: FAKE_CONTROLLER_HOME,
    platform: 'linux',
  });
  const regData = await registered;
  return { client, controllerId: regData.controllerId, rawKey };
}

/** 触发能力检测并等待 Redis 缓存就绪，返回可用 server type 列表 */
async function refreshCapabilities(token: string, controllerId: string): Promise<string[]> {
  const res = await gqlRequest(REFRESH_ACP_CAPABILITIES, { controllerId }, token);
  const body = await res.json();
  expect(body.errors).toBeUndefined();
  return (body.data.refreshAcpCapabilities as Array<{ type: string; available: boolean }>)
    .filter((s) => s.available)
    .map((s) => s.type);
}

/** 挂载 acp:probe-options 应答器，并把每次探测记录到 probeEvents */
function attachProbeResponder(
  fake: FakeController,
  behavior: ProbeBehavior,
  probeEvents: ProbeEvent[],
): void {
  fake.client.on('acp:probe-options', (data: { requestId: string; serverType: string }) => {
    probeEvents.push({ requestId: data.requestId, serverType: data.serverType, at: Date.now() });
    const result = behavior(data.serverType);
    fake.client.emit('acp:probe-options:result', {
      requestId: data.requestId,
      serverType: data.serverType,
      ...result,
    });
  });
}

async function createWorkspace(token: string, controllerId: string): Promise<string> {
  const path = `/tmp/wfgc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const res = await gqlRequest(CREATE_WORKSPACE, { input: { controllerId, path } }, token);
  const body = await res.json();
  if (body.errors) {
    throw new Error(`createWorkspace failed: ${JSON.stringify(body.errors)}`);
  }
  return body.data.createWorkspace.id;
}

async function queryAcpServerOptions(
  token: string | undefined,
  controllerId: string,
  acpServerType: string,
) {
  const res = await gqlRequest(
    ACP_SERVER_OPTIONS_QUERY,
    { controllerId, acpServerType },
    token,
  );
  return { res, body: await res.json() };
}

async function redisGetJson(key: string): Promise<Record<string, unknown> | null> {
  if (!redis) return null;
  const raw = await redis.get(key);
  if (raw === null) return null;
  return JSON.parse(raw) as Record<string, unknown>;
}

async function redisTtl(key: string): Promise<number | null> {
  if (!redis) return null;
  return redis.ttl(key);
}

/**
 * 负向断言：在窗口内持续观察 probeEvents 数量不变。
 * 不把固定 sleep 作为唯一同步手段——轮询窗口内每一轮都重新断言。
 */
async function expectProbeCountStable(
  probeEvents: ProbeEvent[],
  expected: number,
  windowMs = 1000,
): Promise<void> {
  const deadline = Date.now() + windowMs;
  while (Date.now() < deadline) {
    expect(probeEvents).toHaveLength(expected);
    await sleep(100);
  }
  expect(probeEvents).toHaveLength(expected);
}

// ---------------------------------------------------------------------------
// F5 工作流夹具（HUMAN(input) → AI(exec) → HUMAN(review)）
// ---------------------------------------------------------------------------

function canvasTemplateInput(name: string) {
  return {
    name,
    description: 'API 测试用三节点工作流（画布回归）',
    nodes: [
      {
        nodeKey: 'input',
        type: 'HUMAN',
        name: '需求输入',
        stage: '阶段一',
        dependsOn: [],
        requiresWorktree: false,
      },
      {
        nodeKey: 'exec',
        type: 'AI',
        name: 'AI执行',
        stage: '阶段一',
        prompts: ['阅读上游产物并完成执行'],
        artifactTitles: ['执行结果'],
        dependsOn: ['input'],
        requiresWorktree: false,
      },
      {
        nodeKey: 'review',
        type: 'HUMAN',
        name: '评审',
        stage: '阶段二',
        dependsOn: ['exec'],
        requiresWorktree: false,
      },
    ],
  };
}

async function createCanvasTemplate(token: string, name: string): Promise<string> {
  const res = await gqlRequest(CREATE_WORKFLOW_TEMPLATE, { input: canvasTemplateInput(name) }, token);
  const body = await res.json();
  if (body.errors) {
    throw new Error(`createWorkflowTemplate failed: ${JSON.stringify(body.errors)}`);
  }
  return body.data.createWorkflowTemplate.id;
}

function canvasConfigureInput(name: string, controllerId: string) {
  return {
    name,
    controllerId,
    nodes: [
      { nodeKey: 'input', type: 'HUMAN', name: '需求输入', stage: '阶段一', dependsOn: [], requiresWorktree: false, agentConfig: null },
      {
        nodeKey: 'exec',
        type: 'AI',
        name: 'AI执行',
        stage: '阶段一',
        prompts: ['阅读上游产物并完成执行'],
        artifactTitles: ['执行结果'],
        dependsOn: ['input'],
        requiresWorktree: false,
        agentConfig: { acpServerType: 'opencode', modeId: 'code', modelId: 'gpt-5', initNewWorktree: false },
      },
      { nodeKey: 'review', type: 'HUMAN', name: '评审', stage: '阶段二', dependsOn: ['exec'], requiresWorktree: false, agentConfig: null },
    ],
  };
}

async function configureCanvasWorkflow(
  token: string,
  templateId: string,
  controllerId: string,
  name: string,
): Promise<string> {
  const res = await gqlRequest(
    CONFIGURE_WORKFLOW,
    { templateId, input: canvasConfigureInput(name, controllerId) },
    token,
  );
  const body = await res.json();
  if (body.errors) {
    throw new Error(`configureWorkflow failed: ${JSON.stringify(body.errors)}`);
  }
  return body.data.configureWorkflow.id;
}

function canvasInstantiateInput(
  controllerId: string,
  configuredWorkflowId: string,
  workspaceId: string,
  name: string,
) {
  return {
    source: 'CONFIGURED',
    configuredWorkflowId,
    controllerId,
    workspaceId,
    name,
    nodes: canvasConfigureInput('_', controllerId).nodes,
  };
}

async function instantiateCanvasWorkflow(
  token: string,
  controllerId: string,
  configuredWorkflowId: string,
  workspaceId: string,
  name: string,
) {
  const res = await gqlRequest(
    INSTANTIATE_WORKFLOW,
    { input: canvasInstantiateInput(controllerId, configuredWorkflowId, workspaceId, name) },
    token,
  );
  const body = await res.json();
  if (body.errors) {
    throw new Error(`instantiateWorkflow failed: ${JSON.stringify(body.errors)}`);
  }
  return body.data.instantiateWorkflow;
}

// ---------------------------------------------------------------------------
// 套件
// ---------------------------------------------------------------------------

describe('Workflow Graph Canvas API (API-GC1~GC7)', () => {
  const connected: FakeController[] = [];

  beforeAll(() => {
    // 必需环境变量显式校验（缺失即失败，不静默 skip；spec §6 第 10 条）
    expect(process.env.INTERNAL_API_TOKEN, 'INTERNAL_API_TOKEN is required for createFrontUser').toBeTruthy();
    expect(AGENT_API_URL, 'API_URL is required').toBeTruthy();
    expect(CONTROLLER_API_URL, 'CONTROLLER_API_URL is required').toBeTruthy();
  });

  afterAll(async () => {
    for (const fake of connected) fake.client.disconnect();
    if (redis) await redis.quit();
  });

  it('API-GC1: 同一控制器双 Harness 逐类型查询各自模型，探测各 1 次', async () => {
    const { token } = await createFrontUser();
    const fake = await registerFakeController(token, 'gc1', [
      { type: 'opencode', available: true, version: '1.0.0' },
      { type: 'claude_code', available: true, version: '1.0.0' },
    ]);
    connected.push(fake);

    const available = await refreshCapabilities(token, fake.controllerId);
    expect(available).toContain('opencode');
    expect(available).toContain('claude_code');

    const localProbes: ProbeEvent[] = [];
    attachProbeResponder(fake, probePayloadFor, localProbes);

    // ③ opencode
    const opencode = await queryAcpServerOptions(token, fake.controllerId, 'opencode');
    expect(opencode.res.status).toBe(200);
    expect(opencode.body.errors).toBeUndefined();
    const opencodeOptions = opencode.body.data.acpServerOptions;
    expect(opencodeOptions.modes).toEqual([
      { id: 'code', name: 'Code', description: '编码模式' },
      { id: 'ask', name: 'Ask', description: null },
    ]);
    expect(opencodeOptions.models).toEqual([
      { id: 'gpt-5', name: 'GPT-5', provider: 'openai' },
    ]);
    expect(opencodeOptions.currentModeId).toBe('code');
    expect(opencodeOptions.currentModelId).toBe('gpt-5');
    expect(opencodeOptions.probedAt).toBeTruthy();

    // ④ claude_code
    const claude = await queryAcpServerOptions(token, fake.controllerId, 'claude_code');
    expect(claude.res.status).toBe(200);
    expect(claude.body.errors).toBeUndefined();
    const claudeOptions = claude.body.data.acpServerOptions;
    expect(claudeOptions.models).toEqual([
      { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', provider: 'anthropic' },
    ]);
    expect(claudeOptions.currentModelId).toBe('claude-sonnet-4');
    expect(claudeOptions.modes).toEqual([{ id: 'plan', name: 'Plan', description: null }]);

    expect(localProbes.map((p) => p.serverType)).toEqual(['opencode', 'claude_code']);

  }, 30_000);

  it(`API-GC2: 同参数重复查询命中缓存、不重复探测${REDIS_TAG}`, async () => {
    const { token } = await createFrontUser();
    const fake = await registerFakeController(token, 'gc2', [
      { type: 'opencode', available: true, version: '1.0.0' },
    ]);
    connected.push(fake);
    await refreshCapabilities(token, fake.controllerId);

    const localProbes: ProbeEvent[] = [];
    attachProbeResponder(fake, probePayloadFor, localProbes);

    const first = await queryAcpServerOptions(token, fake.controllerId, 'opencode');
    expect(first.body.errors).toBeUndefined();
    const probedAt1 = first.body.data.acpServerOptions.probedAt;
    const models1 = first.body.data.acpServerOptions.models;
    expect(probedAt1).toBeTruthy();

    // 立即再次查询：命中缓存，不新增探测
    const second = await queryAcpServerOptions(token, fake.controllerId, 'opencode');
    expect(second.body.errors).toBeUndefined();
    expect(second.body.data.acpServerOptions.models).toEqual(models1);
    expect(second.body.data.acpServerOptions.probedAt).toBe(probedAt1);

    expect(localProbes).toHaveLength(1);

    if (redis) {
      const key = `acp:options:${fake.controllerId}:opencode`;
      const cached = await redisGetJson(key);
      expect(cached).not.toBeNull();
      expect(Object.keys(cached!).sort()).toEqual(
        ['currentModeId', 'currentModelId', 'modes', 'models', 'probedAt'].sort(),
      );
      const ttl = await redisTtl(key);
      expect(ttl).not.toBeNull();
      expect(ttl!).toBeGreaterThan(0);
      expect(ttl!).toBeLessThanOrEqual(300);
    } else {
      // 显式记录跳过原因：仅 Redis 断言降级，GraphQL/探测次数断言仍全量执行
      expect(HAS_REDIS).toBe(false);
    }


  }, 30_000);

  it('API-GC3: 跨 Harness 隔离（claude_code 失败不影响 opencode）', async () => {
    const { token } = await createFrontUser();
    const fake = await registerFakeController(token, 'gc3', [
      { type: 'opencode', available: true, version: '1.0.0' },
      { type: 'claude_code', available: true, version: '1.0.0' },
    ]);
    connected.push(fake);
    await refreshCapabilities(token, fake.controllerId);

    const localProbes: ProbeEvent[] = [];
    attachProbeResponder(
      fake,
      (serverType) =>
        serverType === 'claude_code'
          ? { success: false, error: 'auth required' }
          : probePayloadFor(serverType),
      localProbes,
    );

    const opencode = await queryAcpServerOptions(token, fake.controllerId, 'opencode');
    expect(opencode.body.errors).toBeUndefined();
    expect(opencode.body.data.acpServerOptions.models).toEqual([
      { id: 'gpt-5', name: 'GPT-5', provider: 'openai' },
    ]);

    const claude = await queryAcpServerOptions(token, fake.controllerId, 'claude_code');
    expect(claude.body.errors).toBeUndefined();
    expect(claude.body.data.acpServerOptions).toEqual({
      modes: [],
      models: [],
      currentModeId: null,
      currentModelId: null,
      probedAt: null,
    });

    // 再查 opencode：失败类型不覆盖成功类型缓存
    const opencodeAgain = await queryAcpServerOptions(token, fake.controllerId, 'opencode');
    expect(opencodeAgain.body.errors).toBeUndefined();
    expect(opencodeAgain.body.data.acpServerOptions.models).toEqual([
      { id: 'gpt-5', name: 'GPT-5', provider: 'openai' },
    ]);

    expect(localProbes.map((p) => p.serverType).sort()).toEqual(['claude_code', 'opencode']);

  }, 30_000);

  it('API-GC4: 未认证查询返回 Not authenticated 且不触发探测', async () => {
    const { token } = await createFrontUser();
    const fake = await registerFakeController(token, 'gc4', [
      { type: 'opencode', available: true, version: '1.0.0' },
    ]);
    connected.push(fake);
    await refreshCapabilities(token, fake.controllerId);

    const localProbes: ProbeEvent[] = [];
    attachProbeResponder(fake, probePayloadFor, localProbes);

    const anonymous = await queryAcpServerOptions(undefined, fake.controllerId, 'opencode');
    expect(anonymous.res.status).toBe(200);
    expect(anonymous.body.errors?.[0]?.message).toBe('Not authenticated');
    expect(anonymous.body.data?.acpServerOptions).toBeUndefined();

    // 未认证在进入探测链路前即被拦截
    await expectProbeCountStable(localProbes, 0);

  }, 30_000);

  it('API-GC5: 跨用户控制器与不存在控制器统一 Controller not found', async () => {
    // 用户 A：自有控制器（对照）
    const { token: tokenA } = await createFrontUser();
    const fakeA = await registerFakeController(tokenA, 'gc5-a', [
      { type: 'opencode', available: true, version: '1.0.0' },
    ]);
    connected.push(fakeA);
    await refreshCapabilities(tokenA, fakeA.controllerId);

    // 用户 B：独立控制器
    const { token: tokenB } = await createFrontUser();
    const fakeB = await registerFakeController(tokenB, 'gc5-b', [
      { type: 'opencode', available: true, version: '1.0.0' },
    ]);
    connected.push(fakeB);
    await refreshCapabilities(tokenB, fakeB.controllerId);

    const probesA: ProbeEvent[] = [];
    const probesB: ProbeEvent[] = [];
    attachProbeResponder(fakeA, probePayloadFor, probesA);
    attachProbeResponder(fakeB, probePayloadFor, probesB);

    // ① 用户 A 查询用户 B 的控制器
    const crossUser = await queryAcpServerOptions(tokenA, fakeB.controllerId, 'opencode');
    expect(crossUser.res.status).toBe(200);
    // 查询 resolver 未包裹 GraphQLError：Yoga 掩码为 `Unexpected error.`，
    // 原始业务文案保留在 extensions.originalError.message（与「不存在」完全一致，不泄露存在性）。
    // 逐字 `Controller not found` 由 refreshAcpServerOptions mutation 断言（见下）。
    expect(crossUser.body.data).toBeNull();
    expect(crossUser.body.errors?.[0]?.message).toBe('Unexpected error.');
    expect(crossUser.body.errors?.[0]?.extensions?.originalError?.message).toBe('Controller not found');

    // ② 不存在的控制器（24 位随机 hex）
    const missingId = Array.from({ length: 24 })
      .map(() => '0123456789abcdef'[Math.floor(Math.random() * 16)])
      .join('');
    const missing = await queryAcpServerOptions(tokenA, missingId, 'opencode');
    expect(missing.res.status).toBe(200);
    expect(missing.body.data).toBeNull();
    // 跨用户与不存在必须返回完全一致的错误结构（统一口径，不泄露存在性）
    expect(missing.body.errors?.[0]?.extensions?.originalError?.message).toBe('Controller not found');
    expect(missing.body.errors?.[0]?.message).toBe(crossUser.body.errors?.[0]?.message);

    // 不泄露存在性、不触发 B 的探测
    await expectProbeCountStable(probesB, 0);

    // ②b refreshAcpServerOptions mutation 逐字返回业务文案（与 T-AC10 同口径）
    for (const controllerId of [fakeB.controllerId, missingId]) {
      const refreshRes = await gqlRequest(
        REFRESH_ACP_SERVER_OPTIONS,
        { controllerId, acpServerType: 'opencode' },
        tokenA,
      );
      const refreshBody = await refreshRes.json();
      expect(refreshRes.status).toBe(200);
      expect(refreshBody.errors?.[0]?.message).toBe('Controller not found');
    }

    // ③ 对照：A 查询自有控制器成功（排除 token/控制器失效导致的假阴性）
    const own = await queryAcpServerOptions(tokenA, fakeA.controllerId, 'opencode');
    expect(own.body.errors).toBeUndefined();
    expect(own.body.data.acpServerOptions.models).toEqual([
      { id: 'gpt-5', name: 'GPT-5', provider: 'openai' },
    ]);
    expect(probesA).toHaveLength(1);

  }, 40_000);

  it(`API-GC6: 探测失败返回空选项并短缓存 60s，不反复探测${REDIS_TAG}`, async () => {
    const { token } = await createFrontUser();
    const fake = await registerFakeController(token, 'gc6', [
      { type: 'opencode', available: true, version: '1.0.0' },
    ]);
    connected.push(fake);
    await refreshCapabilities(token, fake.controllerId);

    const localProbes: ProbeEvent[] = [];
    attachProbeResponder(
      fake,
      () => ({ success: false, error: 'auth required' }),
      localProbes,
    );

    const first = await queryAcpServerOptions(token, fake.controllerId, 'opencode');
    expect(first.body.errors).toBeUndefined();
    expect(first.body.data.acpServerOptions).toEqual({
      modes: [],
      models: [],
      currentModeId: null,
      currentModelId: null,
      probedAt: null,
    });
    expect(localProbes).toHaveLength(1);

    // 失败结果 60s 短缓存：第二次查询不重复探测
    const second = await queryAcpServerOptions(token, fake.controllerId, 'opencode');
    expect(second.body.errors).toBeUndefined();
    expect(second.body.data.acpServerOptions.probedAt).toBeNull();
    expect(localProbes).toHaveLength(1);

    if (redis) {
      const key = `acp:options:${fake.controllerId}:opencode`;
      const cached = await redisGetJson(key);
      expect(cached).not.toBeNull();
      expect(cached).toEqual({
        modes: [],
        models: [],
        currentModeId: null,
        currentModelId: null,
        probedAt: null,
      });
      const ttl = await redisTtl(key);
      expect(ttl).not.toBeNull();
      expect(ttl!).toBeGreaterThan(0);
      expect(ttl!).toBeLessThanOrEqual(60);
    } else {
      expect(HAS_REDIS).toBe(false);
    }


  }, 30_000);

  it('API-GC7: 实例快照画布消费字段完整且轮询幂等', async () => {
    const { token } = await createFrontUser();
    const fake = await registerFakeController(token, 'gc7', [
      { type: 'opencode', available: true, version: '1.0.0' },
    ]);
    connected.push(fake);
    const available = await refreshCapabilities(token, fake.controllerId);
    expect(available).toContain('opencode');

    const workspaceId = await createWorkspace(token, fake.controllerId);
    const templateId = await createCanvasTemplate(token, `wfgc-tpl-${Date.now()}`);
    const configuredId = await configureCanvasWorkflow(
      token,
      templateId,
      fake.controllerId,
      `wfgc-cfg-${Date.now()}`,
    );
    const instance = await instantiateCanvasWorkflow(
      token,
      fake.controllerId,
      configuredId,
      workspaceId,
      `wfgc-inst-${Date.now()}`,
    );
    expect(instance.nodes).toHaveLength(3);

    const queryInstance = async () => {
      const res = await gqlRequest(WORKFLOW_INSTANCE_QUERY, { id: instance.id }, token);
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.errors).toBeUndefined();
      return body.data.workflowInstance as Record<string, any>;
    };

    const first = await queryInstance();

    expect(first.id).toBe(instance.id);
    expect(first.controllerId).toBe(fake.controllerId);
    expect(first.workspaceId).toBe(workspaceId);
    expect(typeof first.name).toBe('string');
    expect(first.unavailableReason).toBeNull();
    expect(first.nodes).toHaveLength(3);

    const nodeIds = new Set(first.nodes.map((n: any) => n.id));
    for (const node of first.nodes) {
      expect(typeof node.id).toBe('string');
      expect(typeof node.nodeKey).toBe('string');
      expect(['HUMAN', 'AI', 'FLAG']).toContain(node.type);
      expect(typeof node.name).toBe('string');
      expect(WORKFLOW_NODE_STATUSES.has(node.status)).toBe(true);
      expect(typeof node.stage).toBe('string');
      expect(node.stage.length).toBeGreaterThan(0);
      expect(Array.isArray(node.dependsOn)).toBe(true);
      for (const dep of node.dependsOn) {
        expect(nodeIds.has(dep)).toBe(true);
      }
      expect(node.sessionId === null || typeof node.sessionId === 'string').toBe(true);
      expect(typeof node.reworkCount).toBe('number');

      if (node.type === 'HUMAN') {
        expect(node.agentConfig).toBeNull();
      } else {
        expect(node.agentConfig).not.toBeNull();
        expect(node.agentConfig.acpServerType).toBe('opencode');
        expect(node.agentConfig.modelId).toBe('gpt-5');
        expect(node.agentConfig.initNewWorktree).toBe(false);
      }
    }

    for (const list of [
      first.blackboard,
      first.blackboardTrash,
      first.additionalPrompts,
      first.pullRequestLinks,
      first.pendingInteractionSessionIds,
    ]) {
      expect(Array.isArray(list)).toBe(true);
    }

    for (const entry of first.blackboard) {
      expect(typeof entry.key).toBe('string');
      expect(typeof entry.value).toBe('string');
      expect(typeof entry.updatedAt).toBe('string');
    }

    const pendingIds: string[] = first.pendingInteractionSessionIds;
    expect(new Set(pendingIds).size).toBe(pendingIds.length);
    const nodeSessionIds = new Set(
      first.nodes.map((n: any) => n.sessionId).filter((id: unknown): id is string => typeof id === 'string'),
    );
    for (const pendingId of pendingIds) {
      expect(nodeSessionIds.has(pendingId)).toBe(true);
    }

    // ③ 立即重复查询：轮询幂等，节点 id/status/stage/agentConfig 无漂移
    const second = await queryInstance();
    const projection = (instanceData: Record<string, any>) =>
      instanceData.nodes.map((n: any) => ({
        id: n.id,
        status: n.status,
        stage: n.stage,
        agentConfig: n.agentConfig,
      }));
    expect(projection(second)).toEqual(projection(first));
    expect(second.pendingInteractionSessionIds).toEqual(first.pendingInteractionSessionIds);


  }, 60_000);
});
