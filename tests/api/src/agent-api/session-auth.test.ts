import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as SocketIOClient, type Socket } from 'socket.io-client';
import mongoose from 'mongoose';
import { createFrontUser } from '../support/front-users.js';

/**
 * ACP Auth 认证全链路 API（TDD 矩阵 API-ACPAUTH1~3，#628）。
 *
 * 覆盖：`acp:auth:required` 上行落库 + `session:auth` → SSE `auth:required`/`auth:changed`；
 * `authenticateAcpSession` 成功 / 失败 / 超时三路；`logoutAcpSession` 成功 / 失败；
 * 非归属人拒绝。fake controller 应答 `acp:start` / `acp:authenticate` / `acp:logout`
 * （协议形态与 agent-gear 2.25.0 一致：请求与回执均带 `requestId`）。
 *
 * Harness 认证优化（#664）：追加 T-API-HAO1~4，锁定前端徽标/悬停提示框所依赖的
 * `authRequired` / `authMethods` 数据前提（认证成功后保留、登出后保留、无认证能力零渲染、
 * 失败原因保留并重试）。
 *
 * 需要 agent-api + controller-api + Redis 就绪，`INTERNAL_API_TOKEN`（开户）必填；
 * 未配置时整套 skip（与 tests/api 其它套件同口径）。T-API-HAO1 的落库复核分支仅在
 * 提供 `MONGODB_URI` 时执行（可选，缺省跳过）。
 */
const GRAPHQL_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const API_BASE = GRAPHQL_URL.replace(/\/graphql\/?$/, '');
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const HAS_INTERNAL_TOKEN = Boolean(process.env.INTERNAL_API_TOKEN);

function gql(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
): Promise<{ data?: any; errors?: Array<{ message: string }> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(GRAPHQL_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  }).then((res) => res.json() as Promise<{ data?: any; errors?: Array<{ message: string }> }>);
}

const CREATE_KEY = `
  mutation CreateKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { rawKey }
  }
`;

const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id path }
  }
`;

const CREATE_SESSION = `
  mutation Create($input: CreateSessionInput!) {
    createSession(input: $input) { session { id status } }
  }
`;

const SESSION_AUTH = `
  query SessionAuth($id: ID!) {
    session(id: $id) {
      id
      authRequired
      authMethods { id kind name description url }
    }
  }
`;

const AUTHENTICATE = `
  mutation Authenticate($sessionId: ID!, $methodId: String!, $input: JSON) {
    authenticateAcpSession(sessionId: $sessionId, methodId: $methodId, input: $input) {
      success
      authRequired
      error
    }
  }
`;

const LOGOUT = `
  mutation Logout($sessionId: ID!) {
    logoutAcpSession(sessionId: $sessionId)
  }
`;

interface AuthMethodFixture {
  id: string;
  kind: string | null;
  name: string | null;
  description: string | null;
  url: string | null;
}

const AUTH_METHODS: AuthMethodFixture[] = [
  { id: 'env', kind: 'env_var', name: 'Environment', description: 'Set API key', url: null },
  { id: 'oauth', kind: 'agent', name: 'OAuth', description: null, url: 'https://example.com/auth' },
];

/** 库内 authMethods 可能带 Mongoose 子文档 `_id`，按 GraphQL 契约字段归一后逐字段比对。 */
function normalizeAuthMethods(methods: unknown): AuthMethodFixture[] {
  if (!Array.isArray(methods)) return [];
  return methods.map((method) => {
    const record = method as Record<string, unknown>;
    return {
      id: String(record.id ?? ''),
      kind: (record.kind as string | null | undefined) ?? null,
      name: (record.name as string | null | undefined) ?? null,
      description: (record.description as string | null | undefined) ?? null,
      url: (record.url as string | null | undefined) ?? null,
    };
  });
}

// ---------------------------------------------------------------------------
// Fake controller：acp:start / acp:authenticate / acp:logout（协议与 agent-gear 2.25.0 一致）
// ---------------------------------------------------------------------------

interface FakeController {
  controllerId: string;
  socket: Socket;
  disconnect: () => void;
  /** 收到的认证/登出请求（断言 requestId/methodId/input 下发口径） */
  authRequests: Array<{ requestId: string; sessionId: string; methodId?: string; input?: unknown }>;
  setAuthOutcome: (outcome: { success: boolean; error?: string } | 'no-response') => void;
  setLogoutOutcome: (outcome: { success: boolean; error?: string }) => void;
}

interface FakeControllerOptions {
  /** 声明认证方式；`null` = 不声明认证能力（T-API-HAO3：无徽标/无浮层的数据前提）。 */
  authMethods?: AuthMethodFixture[] | null;
}

function registerFakeController(
  rawKey: string,
  hostname: string,
  options: FakeControllerOptions = {},
): Promise<FakeController> {
  const declaredAuthMethods = options.authMethods === undefined ? AUTH_METHODS : options.authMethods;
  return new Promise((resolve, reject) => {
    const client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    const timer = setTimeout(() => {
      client.disconnect();
      reject(new Error('Timeout registering controller'));
    }, 10000);

    const authRequests: FakeController['authRequests'] = [];
    let authOutcome: { success: boolean; error?: string } | 'no-response' = { success: true };
    let logoutOutcome: { success: boolean; error?: string } = { success: true };
    const startedSessions = new Set<string>();

    client.on('acp:check', (data: { requestId: string }) => {
      client.emit('acp:check:result', {
        requestId: data.requestId,
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
      });
    });

    client.on('git:worktree:list', (data: { requestId: string }) => {
      client.emit('git:worktree:list:result', { requestId: data.requestId, success: true, worktrees: [] });
    });

    client.on('acp:start', (data: { requestId: string; sessionId: string }) => {
      startedSessions.add(data.sessionId);
      client.emit('acp:start:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: true,
        externalSessionId: `ext_${data.sessionId}`,
        ...(declaredAuthMethods ? { authMethods: declaredAuthMethods } : {}),
      });
      if (declaredAuthMethods) {
        // 真实 agent-gear 在 initialize 后单独上行 acp:auth:required（落库 + session:auth → SSE）
        client.emit('acp:auth:required', { sessionId: data.sessionId, authMethods: declaredAuthMethods });
      }
    });

    client.on('acp:authenticate', (data: { requestId: string; sessionId: string; methodId: string; input?: unknown }) => {
      authRequests.push(data);
      if (authOutcome === 'no-response') return;
      client.emit('acp:authenticate:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: authOutcome.success,
        ...(authOutcome.error ? { error: authOutcome.error } : {}),
      });
    });

    client.on('acp:logout', (data: { requestId: string; sessionId: string }) => {
      authRequests.push(data);
      client.emit('acp:logout:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: logoutOutcome.success,
        ...(logoutOutcome.error ? { error: logoutOutcome.error } : {}),
      });
    });

    client.on('acp:stop', (data: { sessionId: string; ackRequired?: boolean }) => {
      if (data.ackRequired) {
        client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'test_cleanup', killed: true });
      }
    });

    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve({
        controllerId: data.controllerId,
        socket: client,
        disconnect: () => client.disconnect(),
        authRequests,
        setAuthOutcome: (outcome) => { authOutcome = outcome; },
        setLogoutOutcome: (outcome) => { logoutOutcome = outcome; },
      });
    });
    client.once('error', (data: { message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Register failed: ${data.message}`));
    });
    client.emit('register', { key: rawKey, hostname, version: '2.25.0' });
  });
}

// ---------------------------------------------------------------------------
// 会话 SSE（?token= 鉴权）：按 \n\n 分帧，事件按到达顺序缓冲
// ---------------------------------------------------------------------------

interface StreamEvent {
  type: string;
  data?: Record<string, unknown>;
}

interface SessionStream {
  next: (predicate?: (event: StreamEvent) => boolean, timeoutMs?: number) => Promise<StreamEvent>;
  close: () => void;
}

async function openSessionStream(token: string, sessionId: string): Promise<SessionStream> {
  const controller = new AbortController();
  const res = await fetch(
    `${API_BASE}/api/session/${sessionId}/stream?token=${encodeURIComponent(token)}`,
    { signal: controller.signal, headers: { Accept: 'text/event-stream' } },
  );
  if (!res.ok || !res.body) throw new Error(`SSE failed: ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const buffered: StreamEvent[] = [];
  const waiters: Array<{ predicate: (event: StreamEvent) => boolean; resolve: (event: StreamEvent) => void }> = [];
  let closed = false;
  let buffer = '';

  const push = (event: StreamEvent) => {
    const index = waiters.findIndex((waiter) => waiter.predicate(event));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      waiter!.resolve(event);
      return;
    }
    buffered.push(event);
  };

  void (async () => {
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = frame
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim())
            .join('\n');
          if (data) {
            try {
              push(JSON.parse(data) as StreamEvent);
            } catch {
              /* 心跳/注释帧忽略 */
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
    } catch {
      /* 关闭时 abort 属预期 */
    }
  })();

  return {
    next(predicate = () => true, timeoutMs = 10000) {
      const index = buffered.findIndex(predicate);
      if (index >= 0) return Promise.resolve(buffered.splice(index, 1)[0]!);
      return new Promise<StreamEvent>((resolve, reject) => {
        const waiter = {
          predicate,
          resolve: (event: StreamEvent) => {
            clearTimeout(timer);
            resolve(event);
          },
        };
        const timer = setTimeout(() => {
          const position = waiters.indexOf(waiter);
          if (position >= 0) waiters.splice(position, 1);
          reject(new Error('Timeout waiting for session SSE event'));
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
    close() {
      closed = true;
      controller.abort();
    },
  };
}

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

interface Fixture {
  token: string;
  userId: string;
  controllerId: string;
  sessionId: string;
  controller: FakeController;
}

const fixtures: FakeController[] = [];

interface FixtureOptions extends FakeControllerOptions {
  /** `false` 时不等 `authRequired=true`（无认证能力会话，T-API-HAO3）。 */
  awaitAuthRequired?: boolean;
}

async function createFixture(tag: string, options: FixtureOptions = {}): Promise<Fixture> {
  const user = await createFrontUser();
  const keyRes = await gql(CREATE_KEY, { input: { name: `acpauth-${tag}`, type: 'local' } }, user.token);
  if (keyRes.errors) throw new Error(JSON.stringify(keyRes.errors));
  const controller = await registerFakeController(
    keyRes.data.createControllerKey.rawKey,
    `acpauth-${tag}-host`,
    options,
  );
  fixtures.push(controller);

  const wsRes = await gql(CREATE_WORKSPACE, {
    input: { controllerId: controller.controllerId, path: `/tmp/e2e-acpauth-${tag}-${Date.now()}` },
  }, user.token);
  if (wsRes.errors) throw new Error(JSON.stringify(wsRes.errors));
  const workspaceId = wsRes.data.createWorkspace.id as string;

  const sessionRes = await gql(CREATE_SESSION, {
    input: { controllerId: controller.controllerId, acpServerType: 'opencode', workspaceId },
  }, user.token);
  if (sessionRes.errors) throw new Error(JSON.stringify(sessionRes.errors));
  const sessionId = sessionRes.data.createSession.session.id as string;

  if (options.awaitAuthRequired !== false) {
    await waitForAuthRequired(user.token, sessionId);
  }
  return { token: user.token, userId: user.userId, controllerId: controller.controllerId, sessionId, controller };
}

async function waitForAuthRequired(token: string, sessionId: string, attempts = 20): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    const res = await gql(SESSION_AUTH, { id: sessionId }, token);
    if (res.data?.session?.authRequired === true) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('authRequired did not become true');
}

/**
 * 可选落库复核（spec §4.2 T-API-HAO1 分支③）：仅在提供 `MONGODB_URI` 时执行，
 * 缺省返回 null 由用例跳过该分支（其余断言必须执行）。
 */
async function readSessionDoc(sessionId: string): Promise<Record<string, any> | null> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  const db = mongoose.connection.db;
  if (!db) throw new Error('MongoDB connection not ready');
  return db.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
}

afterAll(() => {
  for (const controller of fixtures) {
    try {
      controller.disconnect();
    } catch {
      /* 已断开 */
    }
  }
});

describe.skipIf(!HAS_INTERNAL_TOKEN)('ACP Auth API（API-ACPAUTH）', () => {
  let secondUserToken = '';

  beforeAll(async () => {
    secondUserToken = (await createFrontUser()).token;
  });

  it('API-ACPAUTH3: 未认证 / 非归属人拒绝', async () => {
    const unauthenticated = await gql(AUTHENTICATE, { sessionId: 'irrelevant', methodId: 'env' });
    expect(unauthenticated.errors?.[0]?.message).toBe('Not authenticated');

    const { sessionId } = await createFixture('owner');
    const foreign = await gql(AUTHENTICATE, { sessionId, methodId: 'env' }, secondUserToken);
    expect(foreign.errors?.[0]?.message).toBe('Session not found');

    const foreignLogout = await gql(LOGOUT, { sessionId }, secondUserToken);
    expect(foreignLogout.errors?.[0]?.message).toBe('Session not found');
  });

  it('API-ACPAUTH1a: 认证引导实时出现（GraphQL + SSE auth:required），成功后 authRequired=false + SSE auth:changed', async () => {
    const { token, sessionId, controller } = await createFixture('success');

    const authState = await gql(SESSION_AUTH, { id: sessionId }, token);
    expect(authState.data?.session?.authRequired).toBe(true);
    expect(authState.data?.session?.authMethods).toEqual([
      { id: 'env', kind: 'env_var', name: 'Environment', description: 'Set API key', url: null },
      { id: 'oauth', kind: 'agent', name: 'OAuth', description: null, url: 'https://example.com/auth' },
    ]);

    const stream = await openSessionStream(token, sessionId);
    try {
      // 新连接不发初态认证事件（D14），这里用「登出成功后」触发的 auth:required 验证增量推送
      const result = await gql(AUTHENTICATE, {
        sessionId,
        methodId: 'env',
        input: { value: 'sk-secret' },
      }, token);
      expect(result.data?.authenticateAcpSession).toEqual({
        success: true,
        authRequired: false,
        error: null,
      });

      const changed = await stream.next((event) => event.type === 'auth:changed');
      expect(changed.data).toMatchObject({ sessionId, authRequired: false });

      // 请求下发口径：requestId / methodId / input 透传
      const request = controller.authRequests.find((entry) => entry.methodId === 'env');
      expect(request).toBeTruthy();
      expect(request!.requestId).toBeTruthy();
      expect(request!.input).toEqual({ value: 'sk-secret' });

      const after = await gql(SESSION_AUTH, { id: sessionId }, token);
      expect(after.data?.session?.authRequired).toBe(false);
      // 认证成功后 authMethods 保留（D7）
      expect(after.data?.session?.authMethods).toHaveLength(2);
    } finally {
      stream.close();
    }
  });

  it('API-ACPAUTH1b: 认证失败返回 {success:false, authRequired:true, error}（error 逐字）', async () => {
    const { token, sessionId, controller } = await createFixture('failure');
    controller.setAuthOutcome({ success: false, error: 'bad credentials' });

    const result = await gql(AUTHENTICATE, { sessionId, methodId: 'env' }, token);
    expect(result.data?.authenticateAcpSession).toEqual({
      success: false,
      authRequired: true,
      error: 'bad credentials',
    });

    const after = await gql(SESSION_AUTH, { id: sessionId }, token);
    expect(after.data?.session?.authRequired).toBe(true);
  });

  it(
    'API-ACPAUTH1c: 控制器无回执 → 60s 超时返回 authentication timed out',
    async () => {
      const { token, sessionId, controller } = await createFixture('timeout');
      controller.setAuthOutcome('no-response');

      const result = await gql(AUTHENTICATE, { sessionId, methodId: 'env' }, token);
      expect(result.data?.authenticateAcpSession).toEqual({
        success: false,
        authRequired: true,
        error: 'authentication timed out',
      });
    },
    90000,
  );

  it('API-ACPAUTH2: 登出成功返回 true 并重新引导（SSE auth:required），失败抛 GraphQL error', async () => {
    const { token, sessionId, controller } = await createFixture('logout');

    const stream = await openSessionStream(token, sessionId);
    try {
      const ok = await gql(LOGOUT, { sessionId }, token);
      expect(ok.errors).toBeUndefined();
      expect(ok.data?.logoutAcpSession).toBe(true);

      const required = await stream.next(
        (event) => event.type === 'auth:required' && (event.data?.sessionId as string) === sessionId,
      );
      expect(required.data?.authMethods).toHaveLength(2);

      const after = await gql(SESSION_AUTH, { id: sessionId }, token);
      expect(after.data?.session?.authRequired).toBe(true);
      expect(after.data?.session?.authMethods).toHaveLength(2);

      // 失败路径：error 逐字透传为 GraphQL error
      controller.setLogoutOutcome({ success: false, error: 'logout failed' });
      const failed = await gql(LOGOUT, { sessionId }, token);
      expect(failed.errors?.[0]?.message).toBe('logout failed');
    } finally {
      stream.close();
    }
  });

  // -------------------------------------------------------------------------
  // Harness 认证优化（#664）数据前提：徽标「未登录 / 已认证」与悬停提示框渲染
  // -------------------------------------------------------------------------
  describe('Harness 认证优化数据前提（T-API-HAO）', () => {
    it('T-API-HAO1: 认证成功后 authRequired=false 且 authMethods 保留（「已认证」徽标与登出入口数据前提）', async () => {
      const { token, sessionId } = await createFixture('hao1');

      const before = await gql(SESSION_AUTH, { id: sessionId }, token);
      expect(before.data?.session?.authRequired).toBe(true);
      expect(before.data?.session?.authMethods).toEqual(AUTH_METHODS);

      const result = await gql(AUTHENTICATE, {
        sessionId,
        methodId: 'env',
        input: { value: 'sk-hao1' },
      }, token);
      expect(result.data?.authenticateAcpSession).toEqual({
        success: true,
        authRequired: false,
        error: null,
      });

      const after = await gql(SESSION_AUTH, { id: sessionId }, token);
      expect(after.data?.session?.authRequired).toBe(false);
      // 契约 §3.1：认证成功后不清除 authMethods（「已认证」徽标与登出入口依赖其非空）
      expect(after.data?.session?.authMethods).toEqual(AUTH_METHODS);

      // 可选落库复核（提供 MONGODB_URI 时执行，缺省跳过该分支）
      const doc = await readSessionDoc(sessionId);
      if (doc) {
        expect(doc.authRequired).toBe(false);
        expect(normalizeAuthMethods(doc.authMethods)).toEqual(AUTH_METHODS);
      }
    });

    it('T-API-HAO2: 登出成功后 authRequired=true 且 authMethods 保留（「未登录」徽标 + 悬停提示框内容数据齐备）', async () => {
      const { token, sessionId } = await createFixture('hao2');

      const stream = await openSessionStream(token, sessionId);
      try {
        const ok = await gql(LOGOUT, { sessionId }, token);
        expect(ok.errors).toBeUndefined();
        expect(ok.data?.logoutAcpSession).toBe(true);

        const required = await stream.next(
          (event) => event.type === 'auth:required' && (event.data?.sessionId as string) === sessionId,
        );
        // SSE auth:required 载荷按契约字段逐字段与上行认证方式一致（悬停提示框内容数据前提）；
        // controller-api 直出会话子文档会带 Mongoose `_id`，归一后比对契约字段。
        expect(normalizeAuthMethods(required.data?.authMethods)).toEqual(AUTH_METHODS);

        const after = await gql(SESSION_AUTH, { id: sessionId }, token);
        expect(after.data?.session?.authRequired).toBe(true);
        expect(after.data?.session?.authMethods).toEqual(AUTH_METHODS);
      } finally {
        stream.close();
      }
    });

    it('T-API-HAO3: 无认证能力会话（authMethods 空）authRequired 恒 false，认证调用不产生状态翻转', async () => {
      const { token, sessionId } = await createFixture('hao3', {
        authMethods: null,
        awaitAuthRequired: false,
      });

      const before = await gql(SESSION_AUTH, { id: sessionId }, token);
      expect(before.data?.session?.authRequired).toBe(false);
      // 前端「无徽标无浮层」的数据前提：authMethods 为空（PRD §3.5）
      expect(before.data?.session?.authMethods ?? []).toEqual([]);

      const result = await gql(AUTHENTICATE, { sessionId, methodId: 'env' }, token);
      expect(result.data?.authenticateAcpSession).toMatchObject({
        success: true,
        authRequired: false,
      });

      const after = await gql(SESSION_AUTH, { id: sessionId }, token);
      expect(after.data?.session?.authRequired).toBe(false);
      expect(after.data?.session?.authMethods ?? []).toEqual([]);
    });

    it('T-API-HAO4: 认证失败 SSE 保留 error 且 authRequired 保持 true，同会话重试成功翻 false', async () => {
      const { token, sessionId, controller } = await createFixture('hao4');

      const stream = await openSessionStream(token, sessionId);
      try {
        controller.setAuthOutcome({ success: false, error: 'invalid credentials' });
        const failed = await gql(AUTHENTICATE, { sessionId, methodId: 'env' }, token);
        expect(failed.data?.authenticateAcpSession).toEqual({
          success: false,
          authRequired: true,
          error: 'invalid credentials',
        });

        // SSE auth:changed 携带逐字 error（提示框「失败原因保留可重试」前提）
        const changed = await stream.next(
          (event) => event.type === 'auth:changed' && (event.data?.sessionId as string) === sessionId,
        );
        expect(changed.data).toMatchObject({
          sessionId,
          authRequired: true,
          error: 'invalid credentials',
        });

        const afterFailure = await gql(SESSION_AUTH, { id: sessionId }, token);
        expect(afterFailure.data?.session?.authRequired).toBe(true);

        // 重试路径零退化：同会话再次认证成功 → authRequired 翻 false
        controller.setAuthOutcome({ success: true });
        const retried = await gql(AUTHENTICATE, { sessionId, methodId: 'env' }, token);
        expect(retried.data?.authenticateAcpSession).toEqual({
          success: true,
          authRequired: false,
          error: null,
        });

        const afterRetry = await gql(SESSION_AUTH, { id: sessionId }, token);
        expect(afterRetry.data?.session?.authRequired).toBe(false);
      } finally {
        stream.close();
      }
    });
  });
});
