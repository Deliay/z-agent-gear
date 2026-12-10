/**
 * 会话体验增强 API 集成测试共用夹具（#683 Phase 2）。
 *
 * 仅 Aspire 编排环境执行；fake controller 在 Socket.IO 事件层模拟 ACP
 * （`acp:start` / `acp:fork` / `acp:set-title` 与 `acp:message` 原始 SessionUpdate），
 * 断言以 GraphQL / DB 文档 / fake 捕获载荷为准。
 */
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import { createFrontUser } from '../support/front-users.js';

export const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
export const AGENT_API_BASE = AGENT_API_URL.replace(/\/graphql\/?$/, '');
export const MONGODB_URI = process.env.MONGODB_URI;
export const REDIS_URL = process.env.REDIS_URL;

export const FEATURE_IDS_23 = [
  'session.load',
  'session.resume',
  'session.close',
  'session.list',
  'session.delete',
  'session.fork',
  'session.additionalDirectories',
  'session.setTitle',
  'session.systemPrompt',
  'prompt.image',
  'prompt.audio',
  'prompt.embeddedContext',
  'auth.login',
  'auth.logout',
  'mcp.http',
  'mcp.sse',
  'config.boolean',
  'config.model',
  'config.mode',
  'commands',
  'elicitation.form',
  'elicitation.url',
  'providers.manage',
];

export function capabilitySnapshot(unsupported: string[] = []) {
  return {
    protocolVersion: 2,
    agentInfo: { name: 'fake-controller', version: '1.0.0' },
    features: FEATURE_IDS_23.map((id) => ({
      id,
      status: unsupported.includes(id) ? 'unsupported' : 'supported',
      detail: unsupported.includes(id) ? '未声明' : null,
    })),
    raw: { agentCapabilities: {}, authMethods: [], clientCapabilities: {} },
  };
}

export function gqlRequest(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify(body) });
}

export async function gql<T = Record<string, any>>(
  query: string,
  variables: Record<string, unknown> | undefined,
  token: string,
): Promise<T> {
  const res = await gqlRequest(query, variables, token);
  const body = (await res.json()) as { data?: T; errors?: Array<{ message: string; extensions?: unknown }> };
  if (body.errors?.length) {
    const error = new Error(body.errors[0].message) as Error & { extensions?: unknown; errors?: unknown };
    error.extensions = body.errors[0].extensions;
    error.errors = body.errors;
    throw error;
  }
  return body.data as T;
}

const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { key { id name } rawKey }
  }
`;

const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id controllerId path }
  }
`;

const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) {
      session { id status title systemPrompt forkedFromSessionId plans { planId planType } }
    }
  }
`;

export interface FakeController {
  controllerId: string;
  client: ClientSocket;
  received: Array<{ event: string; data: Record<string, unknown> }>;
}

export function waitForEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  timeoutMs = 10000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

export async function createFreshController(token: string): Promise<FakeController> {
  const key = await gql<{ createControllerKey: { rawKey: string } }>(
    CREATE_KEY,
    { input: { name: `sxp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type: 'local' } },
    token,
  );
  const client = SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', {
    key: key.createControllerKey.rawKey,
    hostname: 'sxp-test-host',
    version: '2.0.0',
  });
  const reg = await registered;
  const received: FakeController['received'] = [];
  for (const event of ['acp:start', 'acp:fork', 'acp:set-title', 'acp:message']) {
    client.on(event, (data: Record<string, unknown>) => received.push({ event, data }));
  }
  return { controllerId: reg.controllerId, client, received };
}

const workspaceCache = new Map<string, string>();

export async function createWorkspace(token: string, controllerId: string): Promise<string> {
  const cached = workspaceCache.get(controllerId);
  if (cached) return cached;
  const res = await gql<{ createWorkspace: { id: string } }>(
    CREATE_WORKSPACE,
    { input: { controllerId, path: `/tmp/sxp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` } },
    token,
  );
  workspaceCache.set(controllerId, res.createWorkspace.id);
  return res.createWorkspace.id;
}

export interface StartSessionOptions {
  externalSessionId?: string;
  unsupportedCapabilities?: string[];
  systemPrompt?: string;
  /** 追加/覆盖 `acp:start:result` 字段（modes/currentModeId/currentModel/... 继承断言用）。 */
  startResult?: Record<string, unknown>;
}

/**
 * 创建会话并等待 fake controller 收到 `acp:start`，但不回执启动结果。
 * 供需要自行构造 `acp:start:result`（成功/失败/不应答）的用例使用。
 */
export async function createPendingSession(
  token: string,
  controller: FakeController,
  options: StartSessionOptions = {},
): Promise<{ sessionId: string; startPayload: Record<string, unknown> }> {
  const workspaceId = await createWorkspace(token, controller.controllerId);
  const startEvent = waitForEvent<Record<string, unknown>>(controller.client, 'acp:start', 15000);

  const created = await gql<{ createSession: { session: { id: string } } }>(
    CREATE_SESSION,
    {
      input: {
        controllerId: controller.controllerId,
        acpServerType: 'opencode',
        workspaceId,
        ...(options.systemPrompt !== undefined ? { systemPrompt: options.systemPrompt } : {}),
      },
    },
    token,
  );
  const sessionId = created.createSession.session.id;
  const startPayload = await startEvent;
  if (startPayload.sessionId !== sessionId) {
    throw new Error(`acp:start sessionId mismatch: ${String(startPayload.sessionId)} != ${sessionId}`);
  }
  return { sessionId, startPayload };
}

/**
 * 创建会话并完成 fake controller 启动应答。
 * 返回会话 id 与 fake 收到的 `acp:start` 载荷（用于 systemPrompt 断言）。
 */
export async function createStartedSession(
  token: string,
  controller: FakeController,
  options: StartSessionOptions = {},
): Promise<{ sessionId: string; startPayload: Record<string, unknown> }> {
  const { sessionId, startPayload } = await createPendingSession(token, controller, options);

  controller.client.emit('acp:start:result', {
    requestId: startPayload.requestId,
    sessionId,
    success: true,
    externalSessionId: options.externalSessionId ?? `ext-${sessionId}`,
    modes: [],
    configOptions: [],
    capabilities: capabilitySnapshot(options.unsupportedCapabilities),
    ...(options.startResult ?? {}),
  });
  await waitForSessionStatus(token, sessionId, 'idling');
  return { sessionId, startPayload };
}

export async function waitForSessionStatus(
  token: string,
  sessionId: string,
  status: string,
  timeoutMs = 10000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await gqlRequest(
      `query Session($id: ID!) { session(id: $id) { id status title forkedFromSessionId systemPrompt plans { planId planType entries { content priority status } content path } } }`,
      { id: sessionId },
      token,
    );
    const body = (await res.json()) as { data?: { session?: { status?: string } | null } };
    if (body.data?.session?.status === status) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timeout waiting for session ${sessionId} status=${status}`);
}

export async function getSession(
  token: string,
  sessionId: string,
): Promise<Record<string, any> | null> {
  const res = await gqlRequest(
      `query Session($id: ID!) {
      session(id: $id) {
        id userId status title externalSessionId forkedFromSessionId systemPrompt cwd
        worktreePath currentModeId currentModelId archived
        plans { planId planType entries { content priority status } content path updatedAt }
      }
    }`,
    { id: sessionId },
    token,
  );
  const body = (await res.json()) as { data?: { session?: Record<string, any> | null } };
  return body.data?.session ?? null;
}

export async function getMessages(
  token: string,
  sessionId: string,
): Promise<Array<Record<string, any>>> {
  return (
    await gql<{ sessionMessages: Array<Record<string, any>> }>(
      `query Messages($sessionId: ID!) {
        sessionMessages(sessionId: $sessionId) { id type content metadata messageId createdAt }
      }`,
      { sessionId },
      token,
    )
  ).sessionMessages;
}

export async function waitFor<T>(
  fn: () => Promise<T | null | undefined | false>,
  timeoutMs = 10000,
  intervalMs = 150,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error('waitFor timeout');
}

export async function connectDb(): Promise<typeof mongoose> {
  if (!MONGODB_URI) throw new Error('MONGODB_URI is required for DB assertions');
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(MONGODB_URI, { tlsAllowInvalidCertificates: true } as never);
  }
  return mongoose;
}

export async function findPlans(sessionId: string): Promise<Array<Record<string, any>>> {
  const db = await connectDb();
  return db.connection.db!
    .collection('sessionplans')
    .find({ sessionId: new mongoose.Types.ObjectId(sessionId) })
    .toArray() as Promise<Array<Record<string, any>>>;
}

export async function findMessages(sessionId: string): Promise<Array<Record<string, any>>> {
  const db = await connectDb();
  return db.connection.db!
    .collection('acpmessages')
    .find({ sessionId: new mongoose.Types.ObjectId(sessionId) })
    .sort({ createdAt: 1 })
    .toArray() as Promise<Array<Record<string, any>>>;
}

export { createFrontUser };

/** 读取 SSE 事件直到满足 predicate（返回命中事件）或超时。 */
export async function collectSseEvents(
  url: string,
  predicate: (event: Record<string, any>) => boolean,
  timeoutMs = 10000,
): Promise<Record<string, any>> {
  const events = await collectSseEventsUntil(url, (items) => items.some(predicate), timeoutMs);
  return events.find(predicate)!;
}

/**
 * 收集 SSE 事件直到 `isDone(events)` 成立；返回全部已收到事件（含初始 history/status）。
 * 用于需要断言「事件序列/数量」或初始快照的场景。
 */
export function collectSseEventsUntil(
  url: string,
  isDone: (events: Array<Record<string, any>>) => boolean,
  timeoutMs = 10000,
): Promise<Array<Record<string, any>>> {
  const abort = new AbortController();
  const events: Array<Record<string, any>> = [];
  let settled = false;
  return new Promise((resolve, reject) => {
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      abort.abort();
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new Error(`SSE timeout waiting for condition; events=${JSON.stringify(events)}`)));
    }, timeoutMs);
    void (async () => {
      try {
        const res = await fetch(url, { signal: abort.signal });
        if (!res.body) throw new Error('SSE response has no body');
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            if (isDone(events)) finish(() => resolve(events));
            else finish(() => reject(new Error(`SSE stream ended before condition; events=${JSON.stringify(events)}`)));
            return;
          }
          buffer += decoder.decode(value, { stream: true });
          const chunks = buffer.split('\n\n');
          buffer = chunks.pop() ?? '';
          for (const chunk of chunks) {
            for (const line of chunk.split('\n')) {
              if (!line.startsWith('data: ')) continue;
              try {
                events.push(JSON.parse(line.slice('data: '.length)) as Record<string, any>);
              } catch {
                // ignore partial json
              }
            }
          }
          if (isDone(events)) {
            finish(() => resolve(events));
            return;
          }
        }
      } catch (err) {
        if (isDone(events)) finish(() => resolve(events));
        else finish(() => reject(err));
      }
    })();
  });
}

export function sessionStreamUrl(sessionId: string, token: string): string {
  return `${AGENT_API_BASE}/api/session/${sessionId}/stream?token=${encodeURIComponent(token)}`;
}

export interface RedisWatcher {
  events: Array<Record<string, any>>;
  waitFor: (predicate: (event: Record<string, any>) => boolean, timeoutMs?: number) => Promise<Record<string, any>>;
  close: () => Promise<void>;
}

/**
 * 订阅 Redis 通道并收集事件（用于 `session:plan` / `session:message` / `session:status` 断言）。
 * Aspire 自签 TLS：显式关闭证书校验。
 */
export async function watchRedis(channel: string): Promise<RedisWatcher> {
  if (!REDIS_URL) throw new Error('REDIS_URL is required for Redis channel assertions');
  const subscriber = new Redis(REDIS_URL, {
    ...(REDIS_URL.startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
  });
  const events: Array<Record<string, any>> = [];
  subscriber.on('message', (_channel, message) => {
    try {
      events.push(JSON.parse(message) as Record<string, any>);
    } catch {
      // ignore malformed payload
    }
  });
  await subscriber.subscribe(channel);
  return {
    events,
    async waitFor(predicate, timeoutMs = 10000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = events.find(predicate);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(
        `Redis "${channel}" timeout; events=${JSON.stringify(events)}`,
      );
    },
    async close() {
      try {
        await subscriber.quit();
      } catch {
        // ignore close errors
      }
    },
  };
}

export interface SessionDoc {
  _id: unknown;
  status?: string;
  title?: string;
  externalSessionId?: string | null;
  forkedFromSessionId?: unknown;
  workspaceId?: unknown;
  controllerWorkspaceId?: unknown;
  systemPrompt?: string | null;
  currentModeId?: string;
  currentModelId?: string;
  [key: string]: unknown;
}

export async function findSessionDoc(sessionId: string): Promise<SessionDoc | null> {
  const db = await connectDb();
  return db.connection.db!
    .collection('sessions')
    .findOne({ _id: new mongoose.Types.ObjectId(sessionId) }) as Promise<SessionDoc | null>;
}

/** 查询用户会话列表（用于标题/无残留一致性断言）。 */
export async function listSessions(
  token: string,
  controllerId?: string,
): Promise<Array<Record<string, any>>> {
  return (
    await gql<{ sessions: Array<Record<string, any>> }>(
      `query Sessions($controllerId: ID) { sessions(controllerId: $controllerId) { id title status forkedFromSessionId } }`,
      controllerId ? { controllerId } : {},
      token,
    )
  ).sessions;
}

/** 发送用户消息（分叉后独立续聊断言）。 */
export async function sendSessionMessage(
  token: string,
  sessionId: string,
  content: string,
): Promise<Record<string, any>> {
  return (
    await gql<{ sendSessionMessage: Record<string, any> }>(
      `mutation Send($sessionId: ID!, $content: String!) {
        sendSessionMessage(sessionId: $sessionId, content: $content) { id type content }
      }`,
      { sessionId, content },
      token,
    )
  ).sendSessionMessage;
}

/** 轮询直到函数返回真值；超时抛出带最后状态的错误。 */
export async function waitUntil<T>(
  fn: () => Promise<T | null | undefined | false>,
  label: string,
  timeoutMs = 10000,
  intervalMs = 150,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`${label} timeout; last=${JSON.stringify(last)}`);
}

/** 解析 Redis/SSE 中 JSON 字符串承载的 message.content。 */
export function parseContent(value: unknown): Record<string, any> {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as Record<string, any>;
    } catch {
      return {};
    }
  }
  return (value ?? {}) as Record<string, any>;
}

/**
 * 预置控制器 ACP 能力缓存（`acp:capability:{controllerId}`）。
 * 跨 Harness 会话接力的目标可用性守卫读该缓存；预置避免真实探测 10s 延迟。
 */
export async function seedAcpCapabilities(
  controllerId: string,
  servers: Array<{ type: string; available: boolean; version?: string }>,
): Promise<void> {
  if (!REDIS_URL) throw new Error('REDIS_URL is required to seed ACP capabilities');
  const client = new Redis(REDIS_URL, { tls: { rejectUnauthorized: false } });
  try {
    await client.set(
      `acp:capability:${controllerId}`,
      JSON.stringify({ servers, checkedAt: new Date().toISOString() }),
      'EX',
      3600,
    );
  } finally {
    await client.quit().catch(() => {});
  }
}

/** 默认可用能力集合（含跨 Harness 常用目标）。 */
export function defaultAcpServers(): Array<{ type: string; available: boolean; version?: string }> {
  return [
    { type: 'opencode', available: true, version: '1.0.0' },
    { type: 'claude_code', available: true, version: '1.0.0' },
    { type: 'gemini_cli', available: true, version: '1.0.0' },
  ];
}

/** 等待交接启动的 `acp:start`（带 `context.handoffPack`），返回载荷。 */
export async function waitForHandoffStart(
  controller: FakeController,
  timeoutMs = 20000,
): Promise<Record<string, any>> {
  return waitUntil(
    async () =>
      controller.received.find(
        (entry) => entry.event === 'acp:start' && Boolean((entry.data as Record<string, any>).context?.handoffPack),
      )?.data as Record<string, any> | undefined,
    'handoff acp:start',
    timeoutMs,
  );
}

/**
 * 回执交接启动（fake controller）。`contextDelivery` 传 undefined 时模拟旧 agent-gear（无该字段）。
 * 返回后等待新会话收敛为 idling。
 */
export async function ackHandoffStart(
  token: string,
  controller: FakeController,
  payload: Record<string, any>,
  contextDelivery?: 'system_prompt' | 'first_message' | 'failed',
  extra: Record<string, unknown> = {},
): Promise<void> {
  controller.client.emit('acp:start:result', {
    requestId: payload.requestId,
    sessionId: payload.sessionId,
    success: true,
    externalSessionId: `ext-${String(payload.sessionId)}`,
    modes: [],
    configOptions: [],
    capabilities: capabilitySnapshot(),
    ...(contextDelivery !== undefined ? { contextDelivery } : {}),
    ...extra,
  });
  await waitForSessionStatus(token, String(payload.sessionId), 'idling', 15000);
}
