import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import { agentApiBaseUrl, createFrontUser } from '../support/front-users.js';

/**
 * 会话内嵌交互式 PTY 终端 API 集成测试（Issue #725）。
 *
 * 用例编号镜像 `docs/engineering/plan/20261209-feat-web-terminal-api-spec.md` §4。
 * DB 依赖用例缺 `MONGODB_URI` / `REDIS_URL` 时显式 skip 并在标题标注。
 */

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const MONGO_URI = process.env.MONGODB_URI;
const REDIS_URL = process.env.REDIS_URL;
const HAS_MONGO = Boolean(MONGO_URI);
const HAS_REDIS = Boolean(REDIS_URL);

type GqlResult<T = any> = {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
};

function gql<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<GqlResult<T>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(extraHeaders ?? {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return fetch(AGENT_API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  }).then((res) => res.json() as Promise<GqlResult<T>>);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(
  fn: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value as T;
    } catch (err) {
      last = err;
    }
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${label}${last ? ` (last error: ${String(last)})` : ''}`);
}

function waitForEvent<T = unknown>(socket: ClientSocket, event: string, timeoutMs = 15000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

const CREATE_KEY = `
  mutation CreateKey($input: CreateKeyInput!) {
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
    createSession(input: $input) { session { id status } }
  }
`;
const SESSION_STATUS = `query SessionStatus($id: ID!) { session(id: $id) { id status } }`;
const CREATE_PTY_TOKEN = `
  mutation CreateSessionPtyToken($sessionId: ID!) {
    createSessionPtyToken(sessionId: $sessionId) {
      token endpoint ptyId sessionId controllerId cwd expiresAt
    }
  }
`;
const SESSION_PTY = `
  query SessionPty($id: ID!) { session(id: $id) { id ptyAvailable } }
`;
const CONTROLLERS_PTY = `
  query ControllersPty {
    controllers { id name hostname type status version ptyAvailable }
  }
`;
const SESSION_TERMINALS = `
  query SessionTerminals($sessionId: ID!) { sessionTerminals(sessionId: $sessionId) { id terminalId status } }
`;
const CANCEL_TERMINAL = `
  mutation CancelTerminal($sessionId: ID!, $terminalId: String!) {
    cancelSessionTerminal(sessionId: $sessionId, terminalId: $terminalId) {
      success errorCode message
    }
  }
`;
const SEND_MESSAGE = `
  mutation SendMessage($sessionId: ID!, $content: String!) {
    sendSessionMessage(sessionId: $sessionId, content: $content, type: text) { id direction type }
  }
`;

let redisClient: any = null;

async function getRedis() {
  if (!REDIS_URL) throw new Error('REDIS_URL is required for core PTY API cases');
  if (!redisClient) {
    const { default: Redis } = await import('ioredis');
    redisClient = new Redis(REDIS_URL);
  }
  return redisClient;
}

async function mongoDb(): Promise<mongoose.mongo.Db> {
  if (!MONGO_URI) throw new Error('MONGODB_URI is required for core PTY API cases');
  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(MONGO_URI, { tlsAllowInvalidCertificates: true });
  }
  return mongoose.connection.db!;
}

async function internalJson(
  path: string,
  method: 'POST' | 'DELETE',
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const token = process.env.INTERNAL_API_TOKEN;
  if (!token) throw new Error('INTERNAL_API_TOKEN is required');
  const res = await fetch(`${agentApiBaseUrl()}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: any = text;
  try { parsed = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, body: parsed };
}

/**
 * API-PTY5 夹具：团队成员 developer + 团队全局工作区只读上下文。
 * 通过内部 API 建团队/成员（工作区上下文可解析），再直插该团队全局工作区的
 * controller/controllerworkspace/session（developer 无法经 GraphQL 写入全局工作区）。
 */
async function seedReadOnlyGlobalSession(user: Awaited<ReturnType<typeof createFrontUser>>) {
  const db = await mongoDb();
  const teamName = `pty-ro-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.slice(0, 60);
  const team = await internalJson('/internal/tenants', 'POST', { name: teamName });
  if (![200, 201].includes(team.status)) throw new Error(`create team failed: ${JSON.stringify(team.body)}`);
  const tenantId = new mongoose.Types.ObjectId(team.body.tenant.id);
  const workspaceId = new mongoose.Types.ObjectId(team.body.globalWorkspace.id);
  const added = await internalJson(`/internal/tenants/${tenantId}/members`, 'POST', {
    username: user.username,
    role: 'developer',
  });
  if (![200, 201].includes(added.status)) throw new Error(`add member failed: ${JSON.stringify(added.body)}`);

  const now = new Date();
  const controllerId = new mongoose.Types.ObjectId();
  const controllerWorkspaceId = new mongoose.Types.ObjectId();
  const path = `/tmp/pty-ro-${controllerId.toString()}`;
  await db.collection('controllers').insertOne({
    _id: controllerId,
    userId: new mongoose.Types.ObjectId(user.userId),
    tenantId,
    workspaceId,
    name: `pty-ro-${controllerId.toString()}`,
    hostname: `pty-ro-${controllerId.toString()}`,
    type: 'local',
    status: 'online',
    keyId: new mongoose.Types.ObjectId(),
    version: '2.27.0',
    ptyAvailable: true,
    createdAt: now,
    updatedAt: now,
  });
  await db.collection('controllerworkspaces').insertOne({
    _id: controllerWorkspaceId,
    userId: new mongoose.Types.ObjectId(user.userId),
    tenantId,
    controllerId,
    name: 'workspace',
    path,
    isEnabled: true,
    createdAt: now,
    updatedAt: now,
  });
  const inserted = await db.collection('sessions').insertOne({
    userId: new mongoose.Types.ObjectId(user.userId),
    tenantId,
    workspaceId,
    controllerId,
    controllerName: 'pty-ro',
    acpServerType: 'opencode',
    status: 'idling',
    title: 'pty-ro-session',
    cwd: path,
    controllerWorkspaceId,
    archivedAt: null,
    endedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  return {
    workspaceId: workspaceId.toString(),
    sessionId: inserted.insertedId.toString(),
    controllerId,
    controllerWorkspaceId,
    async cleanup() {
      await db.collection('sessions').deleteOne({ _id: inserted.insertedId });
      await db.collection('controllerworkspaces').deleteOne({ _id: controllerWorkspaceId });
      await db.collection('controllers').deleteOne({ _id: controllerId });
    },
  };
}

interface FakeControllerOptions {
  /** 是否上报 ptyAvailable: true（false 时省略字段，模拟旧版 agent-gear）。 */
  ptyAvailable?: boolean;
  /** 原始 ptyAvailable 载荷（用于字符串注入形态）。 */
  rawPtyAvailable?: unknown;
  /** 是否自动回 pty:started（false = 不应答变体）。 */
  autoRespondOpen?: boolean;
  /** 团队工作区请求头（createKey/createWorkspace/createSession 用）。 */
  workspaceIdHeader?: string;
}

class FakeController {
  client!: ClientSocket;
  controllerId = '';
  readonly ptyOpens: any[] = [];
  readonly ptyData: any[] = [];
  readonly ptyResizes: any[] = [];
  readonly ptyCloses: any[] = [];
  private echo = true;

  constructor(
    private readonly token: string,
    private readonly hostname: string,
    private readonly opts: FakeControllerOptions = {},
  ) {}

  async start(): Promise<void> {
    const headers = this.opts.workspaceIdHeader
      ? { 'x-workspace-id': this.opts.workspaceIdHeader }
      : undefined;
    const keyRes = await gql(CREATE_KEY, {
      input: { name: `pty-${Date.now()}-${Math.random()}`, type: 'local' },
    }, this.token, headers);
    expect(keyRes.errors).toBeUndefined();
    const rawKey = keyRes.data!.createControllerKey.rawKey as string;

    this.client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    const registered = waitForEvent<{ controllerId: string }>(this.client, 'registered');
    this.client.emit('register', {
      key: rawKey,
      hostname: this.hostname,
      version: '2.0.0',
      ...(this.opts.rawPtyAvailable !== undefined
        ? { ptyAvailable: this.opts.rawPtyAvailable }
        : this.opts.ptyAvailable === true
          ? { ptyAvailable: true }
          : {}),
    });
    this.controllerId = (await registered).controllerId;

    this.client.on('pty:open', (payload: any) => {
      this.ptyOpens.push(payload);
      // 模拟 Shell 就绪回执（autoRespondOpen=false 时保持不应答）
      if (this.opts.autoRespondOpen === false) return;
      this.client.emit('pty:started', {
        ptyId: payload.ptyId,
        shell: '/bin/bash',
        cwd: payload.cwd,
        cols: payload.cols,
        rows: payload.rows,
      });
    });
    this.client.on('pty:data', (payload: any) => {
      this.ptyData.push(payload);
      if (this.echo) this.client.emit('pty:data', payload);
    });
    this.client.on('pty:resize', (payload: any) => {
      this.ptyResizes.push(payload);
    });
    this.client.on('pty:close', (payload: any) => {
      this.ptyCloses.push(payload);
      this.client.emit('pty:exit', { ptyId: payload.ptyId, exitCode: 0, signal: null });
    });
  }

  setEcho(enabled: boolean) {
    this.echo = enabled;
  }

  async createSession(): Promise<string> {
    const headers = this.opts.workspaceIdHeader
      ? { 'x-workspace-id': this.opts.workspaceIdHeader }
      : undefined;
    const wsRes = await gql(
      CREATE_WORKSPACE,
      { input: { controllerId: this.controllerId, path: `/tmp/pty-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` } },
      this.token,
      headers,
    );
    expect(wsRes.errors).toBeUndefined();
    const workspaceId = wsRes.data!.createWorkspace.id as string;

    let resolveId!: (id: string) => void;
    const sessionIdReady = new Promise<string>((resolve) => { resolveId = resolve; });
    this.client.once('acp:start', async (payload: { requestId: string }) => {
      const sessionId = await sessionIdReady;
      this.client.emit('acp:start:result', {
        requestId: payload.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_pty_${Date.now()}`,
      });
    });
    const res = await gql(
      CREATE_SESSION,
      { input: { controllerId: this.controllerId, acpServerType: 'opencode', workspaceId } },
      this.token,
      headers,
    );
    expect(res.errors).toBeUndefined();
    const sessionId = res.data!.createSession.session.id as string;
    resolveId(sessionId);
    await waitFor(async () => {
      const body = await gql(SESSION_STATUS, { id: sessionId }, this.token);
      return body.data?.session?.status === 'idling' ? true : undefined;
    }, 20000, `session ${sessionId} idling`);
    return sessionId;
  }

  stop(): void {
    this.client?.disconnect();
  }
}

interface PtyConnection {
  socket: ClientSocket;
  events: Array<{ event: string; payload: any }>;
  connected: Promise<{ ok: boolean; error?: string }>;
}

function connectPty(token: string): PtyConnection {
  const socket = SocketIOClient(`${CONTROLLER_API_URL}/pty`, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
  const events: Array<{ event: string; payload: any }> = [];
  for (const event of ['pty:started', 'pty:data', 'pty:exit', 'pty:error']) {
    socket.on(event, (payload: any) => events.push({ event, payload }));
  }
  const connected = new Promise<{ ok: boolean; error?: string }>((resolve) => {
    socket.on('connect', () => resolve({ ok: true }));
    socket.on('connect_error', (err) => resolve({ ok: false, error: err.message }));
  });
  return { socket, events, connected };
}

async function waitEvent(conn: PtyConnection, event: string, predicate?: (payload: any) => boolean, timeoutMs = 15000) {
  return waitFor(() => {
    const found = conn.events.find((item) => item.event === event && (!predicate || predicate(item.payload)));
    return found?.payload;
  }, timeoutMs, `pty event ${event}`);
}

async function issueToken(token: string, sessionId: string) {
  const body = await gql(CREATE_PTY_TOKEN, { sessionId }, token);
  expect(body.errors).toBeUndefined();
  return body.data!.createSessionPtyToken as {
    token: string;
    endpoint: string;
    ptyId: string;
    sessionId: string;
    controllerId: string;
    cwd: string;
    expiresAt: string;
  };
}

let user: Awaited<ReturnType<typeof createFrontUser>>;
let fake: FakeController;
let sessionId = '';

describe('交互式 PTY 终端 API（API-PTY）', () => {
  beforeAll(async () => {
    user = await createFrontUser();
    fake = new FakeController(user.token, 'pty-api-host', { ptyAvailable: true });
    await fake.start();
    sessionId = await fake.createSession();
  }, 60000);

  afterAll(async () => {
    fake?.stop();
    if (mongoose.connection.readyState === 1) await mongoose.disconnect();
  });

  it('API-PTY1 签发黄金路径：七字段 + cwd/endpoint/ptyId 形态', async () => {
    const issued = await issueToken(user.token, sessionId);
    expect(issued.token).toMatch(/^[0-9a-f]{64}$/);
    expect(issued.endpoint).toBeTruthy();
    expect(issued.ptyId).toBe(`${sessionId}:${issued.ptyId.split(':').slice(1).join(':')}`);
    expect(issued.ptyId.startsWith(`${sessionId}:`)).toBe(true);
    expect(issued.sessionId).toBe(sessionId);
    expect(issued.controllerId).toBe(fake.controllerId);
    expect(issued.cwd).toBeTruthy();
    const expiresAt = Date.parse(issued.expiresAt);
    expect(Number.isFinite(expiresAt)).toBe(true);
    expect(Math.abs(expiresAt - Date.now() - 60_000)).toBeLessThan(5000);
  });

  it('API-PTY2 令牌一次性：首连成功后复用统一 TOKEN_INVALID', async () => {
    const issued = await issueToken(user.token, sessionId);
    const first = connectPty(issued.token);
    await expect(first.connected).resolves.toEqual({ ok: true });
    first.socket.disconnect();

    const second = connectPty(issued.token);
    await expect(second.connected).resolves.toEqual({ ok: false, error: 'TOKEN_INVALID' });
    second.socket.disconnect();
  });

  it('API-PTY3 伪造令牌统一 TOKEN_INVALID（不出现 TOKEN_USED/TOKEN_EXPIRED）', async () => {
    const conn = connectPty('f'.repeat(64));
    const result = await conn.connected;
    expect(result.ok).toBe(false);
    expect(result.error).toBe('TOKEN_INVALID');
    expect(result.error).not.toBe('TOKEN_USED');
    expect(result.error).not.toBe('TOKEN_EXPIRED');
    conn.socket.disconnect();
  });

  it('API-PTY3b 过期令牌与篡改 claims 统一 TOKEN_INVALID', async () => {
    const redis = await getRedis();
    const claims = {
      userId: user.userId,
      tenantId: user.tenantId,
      workspaceId: '',
      sessionId,
      controllerId: fake.controllerId,
      cwd: '/tmp',
      ptyId: `${sessionId}:expired`,
    };
    const expired = `${Date.now().toString(16)}${'a'.repeat(48)}`.slice(0, 64);
    await redis.set(`pty:token:${expired}`, JSON.stringify(claims), 'PX', 1);
    await sleep(20);
    const expiredConn = connectPty(expired);
    await expect(expiredConn.connected).resolves.toEqual({ ok: false, error: 'TOKEN_INVALID' });
    expiredConn.socket.disconnect();

    // 篡改 sessionId 但复用合法 ptyId 前缀：claims 自洽校验拒绝
    const issued = await issueToken(user.token, sessionId);
    const tampered = `${Date.now().toString(16)}${'b'.repeat(48)}`.slice(0, 64);
    await redis.set(
      `pty:token:${tampered}`,
      JSON.stringify({ ...claims, cwd: issued.cwd, sessionId: 'other-session', ptyId: issued.ptyId }),
      'EX',
      60,
    );
    const tamperedConn = connectPty(tampered);
    await expect(tamperedConn.connected).resolves.toEqual({ ok: false, error: 'TOKEN_INVALID' });
    tamperedConn.socket.disconnect();
    await redis.del(`pty:token:${tampered}`);
  });

  it('API-PTY4 他人会话逐字 Session not found', async () => {
    const other = await createFrontUser();
    const body = await gql(CREATE_PTY_TOKEN, { sessionId }, other.token);
    expect(body.errors?.[0]?.message).toBe('Session not found');
  });

  it('API-PTY5 全局工作区 developer 只读逐字 session is ended 且零令牌键', async () => {
    const fixture = await seedReadOnlyGlobalSession(user);
    const redis = await getRedis();
    const before = await redis.keys('pty:token:*');
    try {
      const body = await gql(
        CREATE_PTY_TOKEN,
        { sessionId: fixture.sessionId },
        user.token,
        { 'x-workspace-id': fixture.workspaceId },
      );
      expect(body.errors?.[0]?.message).toBe('session is ended');
      const after = await redis.keys('pty:token:*');
      expect(after.length).toBe(before.length);
    } finally {
      await fixture.cleanup();
    }
  });

  it('API-PTY6 能力门控：未上报 ptyAvailable 的控制器逐字 pty is not available', async () => {
    const legacy = new FakeController(user.token, 'pty-legacy-host');
    await legacy.start();
    try {
      const legacySession = await legacy.createSession();
      const body = await gql(CREATE_PTY_TOKEN, { sessionId: legacySession }, user.token);
      expect(body.errors?.[0]?.message).toBe('pty is not available');
      const flags = await gql(SESSION_PTY, { id: legacySession }, user.token);
      expect(flags.data?.session?.ptyAvailable).toBe(false);
      const controllers = await gql(CONTROLLERS_PTY, undefined, user.token);
      const row = controllers.data?.controllers?.find((item: any) => item.id === legacy.controllerId);
      expect(row?.ptyAvailable).toBe(false);
    } finally {
      legacy.stop();
    }
  }, 40000);

  it('API-PTY6b 已上报 ptyAvailable=true：Controller/Session 透出 true', async () => {
    const controllers = await gql(CONTROLLERS_PTY, undefined, user.token);
    const row = controllers.data?.controllers?.find((item: any) => item.id === fake.controllerId);
    expect(row?.ptyAvailable).toBe(true);
    const flags = await gql(SESSION_PTY, { id: sessionId }, user.token);
    expect(flags.data?.session?.ptyAvailable).toBe(true);
  });

  it('API-PTY7 握手黄金路径：连接建立 + 绑定生效 + token 不进 URL/query', async () => {
    const issued = await issueToken(user.token, sessionId);
    const conn = connectPty(issued.token);
    await expect(conn.connected).resolves.toEqual({ ok: true });

    const optsQuery = JSON.stringify((conn.socket.io as any).opts?.query ?? {});
    const engineQuery = JSON.stringify((conn.socket.io as any).engine?.transport?.query ?? {});
    expect(optsQuery).not.toContain(issued.token);
    expect(engineQuery).not.toContain(issued.token);
    expect((conn.socket.io as any).opts?.auth?.token).toBe(issued.token);

    // 绑定生效：连接内使用本令牌 ptyId 可正常打开终端
    conn.socket.emit('pty:open', { ptyId: issued.ptyId, cols: 80, rows: 24 });
    const started = await waitEvent(conn, 'pty:started');
    expect(started).toMatchObject({ ptyId: issued.ptyId, cwd: issued.cwd });
    conn.socket.emit('pty:close', { ptyId: issued.ptyId });
    conn.socket.disconnect();
  }, 30000);

  it('API-PTY8/9 ptyId 强绑定与 open→started 全链（cwd 取令牌锁定值）', async () => {
    const issued = await issueToken(user.token, sessionId);
    const conn = connectPty(issued.token);
    await expect(conn.connected).resolves.toEqual({ ok: true });

    // 同会话再申请一个令牌（模拟另一 Tab），跨 ptyId 打开必须 SESSION_MISMATCH
    const other = await issueToken(user.token, sessionId);
    conn.socket.emit('pty:open', { ptyId: other.ptyId, cols: 120, rows: 40 });
    const mismatch = await waitEvent(conn, 'pty:error', (payload) => payload.code === 'SESSION_MISMATCH');
    expect(mismatch).toMatchObject({ ptyId: issued.ptyId, code: 'SESSION_MISMATCH' });
    expect(fake.ptyOpens.some((item) => item.ptyId === other.ptyId)).toBe(false);
    conn.socket.disconnect();

    // ② 同一连接 data 携带异 ptyId → PTY_NOT_FOUND 幂等且不断连
    const bound = await issueToken(user.token, sessionId);
    const conn2 = connectPty(bound.token);
    await expect(conn2.connected).resolves.toEqual({ ok: true });
    conn2.socket.emit('pty:open', { ptyId: bound.ptyId, cols: 80, rows: 24 });
    await waitEvent(conn2, 'pty:started');
    conn2.socket.emit('pty:data', { ptyId: other.ptyId, data: Buffer.from('cross').toString('base64') });
    const idempotent = await waitEvent(conn2, 'pty:error', (payload) => payload.code === 'PTY_NOT_FOUND');
    expect(idempotent).toMatchObject({ ptyId: bound.ptyId, code: 'PTY_NOT_FOUND' });
    expect(conn2.socket.connected).toBe(true);
    expect(fake.ptyData.some((item) => item.ptyId === other.ptyId)).toBe(false);
    conn2.socket.emit('pty:close', { ptyId: bound.ptyId });
    conn2.socket.disconnect();
  }, 40000);

  it('API-PTY9b open→started 载荷逐字（cwd 为令牌锁定值，无客户端目录）', async () => {
    const issued = await issueToken(user.token, sessionId);
    const conn = connectPty(issued.token);
    await expect(conn.connected).resolves.toEqual({ ok: true });
    conn.socket.emit('pty:open', { ptyId: issued.ptyId, cols: 120, rows: 40 });

    const started = await waitEvent(conn, 'pty:started');
    expect(started).toMatchObject({ ptyId: issued.ptyId, cwd: issued.cwd, cols: 120, rows: 40 });
    const openPayload = fake.ptyOpens.find((item) => item.ptyId === issued.ptyId);
    expect(openPayload).toMatchObject({
      ptyId: issued.ptyId,
      sessionId,
      cwd: issued.cwd,
      cols: 120,
      rows: 40,
    });
    // 客户端无目录选择权：载荷不得出现任何客户端目录字段
    expect(Object.keys(openPayload).sort()).toEqual(['cols', 'cwd', 'ptyId', 'rows', 'sessionId']);
    conn.socket.emit('pty:close', { ptyId: issued.ptyId });
    await waitEvent(conn, 'pty:exit');
    conn.socket.disconnect();
  }, 30000);

  it('API-PTY10 data 双向 base64 保真（UTF-8 多字节 / ANSI / 边界）', async () => {
    const issued = await issueToken(user.token, sessionId);
    const conn = connectPty(issued.token);
    await expect(conn.connected).resolves.toEqual({ ok: true });
    conn.socket.emit('pty:open', { ptyId: issued.ptyId, cols: 120, rows: 40 });
    await waitEvent(conn, 'pty:started');

    const chunk = Buffer.from('你好\u001b[31mred\u001b[0m', 'utf8').toString('base64');
    conn.socket.emit('pty:data', { ptyId: issued.ptyId, data: chunk });
    const echoed = await waitEvent(conn, 'pty:data', (payload) => payload.data === chunk);
    expect(echoed).toEqual({ ptyId: issued.ptyId, data: chunk });

    const before = conn.events.filter((item) => item.event === 'pty:data').length;
    const big = Buffer.alloc(32 * 1024, 0x61).toString('base64');
    fake.client.emit('pty:data', { ptyId: issued.ptyId, data: big });
    const pushed = await waitFor(
      () => conn.events.filter((item) => item.event === 'pty:data').slice(before).find((item) => item.payload.data === big)?.payload,
      15000,
      'large pty data',
    );
    expect(Buffer.from(pushed.data, 'base64')).toEqual(Buffer.from(big, 'base64'));

    conn.socket.emit('pty:close', { ptyId: issued.ptyId });
    conn.socket.disconnect();
  }, 30000);

  it('API-PTY8b/10b 多 Tab 双连接并行零串扰 + UTF-8 块边界切断重组', async () => {
    const a = await issueToken(user.token, sessionId);
    const b = await issueToken(user.token, sessionId);
    const connA = connectPty(a.token);
    const connB = connectPty(b.token);
    await expect(connA.connected).resolves.toEqual({ ok: true });
    await expect(connB.connected).resolves.toEqual({ ok: true });
    connA.socket.emit('pty:open', { ptyId: a.ptyId, cols: 80, rows: 24 });
    connB.socket.emit('pty:open', { ptyId: b.ptyId, cols: 80, rows: 24 });
    await waitEvent(connA, 'pty:started');
    await waitEvent(connB, 'pty:started');

    const dataA = Buffer.from('A-only').toString('base64');
    const dataB = Buffer.from('B-only').toString('base64');
    connA.socket.emit('pty:data', { ptyId: a.ptyId, data: dataA });
    connB.socket.emit('pty:data', { ptyId: b.ptyId, data: dataB });
    await waitFor(
      () => connA.events.filter((item) => item.event === 'pty:data').length > 0
        && connB.events.filter((item) => item.event === 'pty:data').length > 0,
      15000,
      'parallel pty data',
    );
    expect(connA.events.filter((item) => item.event === 'pty:data').every((item) => item.payload.ptyId === a.ptyId)).toBe(true);
    expect(connB.events.filter((item) => item.event === 'pty:data').every((item) => item.payload.ptyId === b.ptyId)).toBe(true);
    expect(connA.events.some((item) => item.payload?.data === dataB)).toBe(false);
    expect(connB.events.some((item) => item.payload?.data === dataA)).toBe(false);

    // UTF-8 多字节从块中间切断：两段 base64 拼接后字节一致
    const bytes = Buffer.from('你好', 'utf8');
    const part1 = bytes.subarray(0, 2).toString('base64');
    const part2 = bytes.subarray(2).toString('base64');
    const before = connA.events.filter((item) => item.event === 'pty:data').length;
    connA.socket.emit('pty:data', { ptyId: a.ptyId, data: part1 });
    connA.socket.emit('pty:data', { ptyId: a.ptyId, data: part2 });
    const parts = await waitFor(() => {
      const chunks = connA.events
        .filter((item) => item.event === 'pty:data')
        .slice(before)
        .map((item) => item.payload.data);
      return chunks.length >= 2 ? chunks : undefined;
    }, 15000, 'split utf8 chunks');
    expect(Buffer.concat(parts.map((chunk: string) => Buffer.from(chunk, 'base64')))).toEqual(bytes);

    connA.socket.emit('pty:close', { ptyId: a.ptyId });
    connB.socket.emit('pty:close', { ptyId: b.ptyId });
    connA.socket.disconnect();
    connB.socket.disconnect();
  }, 40000);

  it('API-PTY11 resize 越界钳制 5..500 / 5..300', async () => {
    const issued = await issueToken(user.token, sessionId);
    const conn = connectPty(issued.token);
    await expect(conn.connected).resolves.toEqual({ ok: true });
    conn.socket.emit('pty:open', { ptyId: issued.ptyId, cols: 120, rows: 40 });
    await waitEvent(conn, 'pty:started');

    conn.socket.emit('pty:resize', { ptyId: issued.ptyId, cols: 5000, rows: 0 });
    await waitFor(() => fake.ptyResizes.find((item) => item.ptyId === issued.ptyId && item.cols === 500 && item.rows === 5), 15000, 'resize clamp max');
    conn.socket.emit('pty:resize', { ptyId: issued.ptyId, cols: 3, rows: 400 });
    await waitFor(() => fake.ptyResizes.find((item) => item.ptyId === issued.ptyId && item.cols === 5 && item.rows === 300), 15000, 'resize clamp min');
    conn.socket.emit('pty:close', { ptyId: issued.ptyId });
    conn.socket.disconnect();
  }, 30000);

  it('API-PTY12 error/exit 透传逐字', async () => {
    const issued = await issueToken(user.token, sessionId);
    const conn = connectPty(issued.token);
    await expect(conn.connected).resolves.toEqual({ ok: true });
    conn.socket.emit('pty:open', { ptyId: issued.ptyId, cols: 120, rows: 40 });
    await waitEvent(conn, 'pty:started');

    fake.client.emit('pty:error', { ptyId: issued.ptyId, code: 'SPAWN_FAILED', message: 'spawn failed' });
    const error = await waitEvent(conn, 'pty:error', (payload) => payload.code === 'SPAWN_FAILED');
    expect(error).toEqual({ ptyId: issued.ptyId, code: 'SPAWN_FAILED', message: 'spawn failed' });

    fake.client.emit('pty:exit', { ptyId: issued.ptyId, exitCode: 130, signal: 'SIGINT', reason: 'idle_timeout' });
    const exit = await waitEvent(conn, 'pty:exit');
    expect(exit).toMatchObject({ ptyId: issued.ptyId, exitCode: 130, signal: 'SIGINT', reason: 'idle_timeout' });
    conn.socket.disconnect();
  }, 30000);

  it('API-PTY13 主动关闭：pty:close → pty:exit 与回收', async () => {
    const issued = await issueToken(user.token, sessionId);
    const conn = connectPty(issued.token);
    await expect(conn.connected).resolves.toEqual({ ok: true });
    conn.socket.emit('pty:open', { ptyId: issued.ptyId, cols: 80, rows: 24 });
    await waitEvent(conn, 'pty:started');

    conn.socket.emit('pty:close', { ptyId: issued.ptyId });
    const close = await waitFor(() => fake.ptyCloses.find((item) => item.ptyId === issued.ptyId), 15000, 'controller pty:close');
    expect(close).toEqual({ ptyId: issued.ptyId });
    const exit = await waitEvent(conn, 'pty:exit');
    expect(exit).toMatchObject({ ptyId: issued.ptyId, exitCode: 0, signal: null });
    conn.socket.disconnect();
  }, 30000);

  it('API-PTY14 会话 ended 批量清理：双连接均收 exit(reason=session_ended)', async () => {
    const local = new FakeController(user.token, 'pty-session-ended-host', { ptyAvailable: true });
    await local.start();
    try {
      const localSession = await local.createSession();
      const a = await issueToken(user.token, localSession);
      const b = await issueToken(user.token, localSession);
      const connA = connectPty(a.token);
      const connB = connectPty(b.token);
      await expect(connA.connected).resolves.toEqual({ ok: true });
      await expect(connB.connected).resolves.toEqual({ ok: true });
      connA.socket.emit('pty:open', { ptyId: a.ptyId, cols: 80, rows: 24 });
      connB.socket.emit('pty:open', { ptyId: b.ptyId, cols: 80, rows: 24 });
      await waitEvent(connA, 'pty:started');
      await waitEvent(connB, 'pty:started');

      local.client.emit('acp:stopped', { sessionId: localSession, reason: 'test_cleanup' });

      const exitA = await waitEvent(connA, 'pty:exit');
      const exitB = await waitEvent(connB, 'pty:exit');
      expect(exitA).toMatchObject({ ptyId: a.ptyId, reason: 'session_ended' });
      expect(exitB).toMatchObject({ ptyId: b.ptyId, reason: 'session_ended' });
      await waitFor(() => local.ptyCloses.filter((item) => item.ptyId === a.ptyId || item.ptyId === b.ptyId).length >= 2, 15000, 'controller batch close');
      connA.socket.disconnect();
      connB.socket.disconnect();
    } finally {
      local.stop();
    }
  }, 60000);

  it('API-PTY15 控制器断连清理：绑定连接收 exit(reason=controller_disconnected)', async () => {
    const local = new FakeController(user.token, 'pty-disconnect-host', { ptyAvailable: true });
    await local.start();
    try {
      const localSession = await local.createSession();
      const issued = await issueToken(user.token, localSession);
      const conn = connectPty(issued.token);
      await expect(conn.connected).resolves.toEqual({ ok: true });
      conn.socket.emit('pty:open', { ptyId: issued.ptyId, cols: 80, rows: 24 });
      await waitEvent(conn, 'pty:started');

      local.stop();
      const exit = await waitEvent(conn, 'pty:exit', undefined, 20000);
      expect(exit).toMatchObject({ ptyId: issued.ptyId, reason: 'controller_disconnected' });
      conn.socket.disconnect();
    } finally {
      local.stop();
    }
  }, 60000);

  it('API-PTY14b 会话 ended 时无 open PTY：零事件零报错幂等', async () => {
    const local = new FakeController(user.token, 'pty-ended-empty-host', { ptyAvailable: true });
    await local.start();
    try {
      const localSession = await local.createSession();
      local.client.emit('acp:stopped', { sessionId: localSession, reason: 'test_empty_cleanup' });
      await waitFor(async () => {
        const body = await gql(SESSION_STATUS, { id: localSession }, user.token);
        return body.data?.session?.status === 'ended' ? true : undefined;
      }, 15000, 'session ended without pty');
      expect(local.ptyCloses).toHaveLength(0);
    } finally {
      local.stop();
    }
  }, 60000);

  it('API-PTY17b fake 不应答 pty:open：连接保持、无 started 假活', async () => {
    const local = new FakeController(user.token, 'pty-slow-open-host', {
      ptyAvailable: true,
      autoRespondOpen: false,
    });
    await local.start();
    try {
      const localSession = await local.createSession();
      const issued = await issueToken(user.token, localSession);
      const conn = connectPty(issued.token);
      await expect(conn.connected).resolves.toEqual({ ok: true });
      conn.socket.emit('pty:open', { ptyId: issued.ptyId, cols: 80, rows: 24 });
      await sleep(1200);
      expect(conn.events.some((item) => item.event === 'pty:started')).toBe(false);
      expect(conn.socket.connected).toBe(true);
      conn.socket.emit('pty:close', { ptyId: issued.ptyId });
      conn.socket.disconnect();
    } finally {
      local.stop();
    }
  }, 60000);

  it('API-PTY17 错误码透传矩阵（配额/能力/限速/输出丢弃）', async () => {
    // 独立 controller，避免前述用例的断连状态
    const local = new FakeController(user.token, 'pty-errors-host', { ptyAvailable: true });
    await local.start();
    try {
      const localSession = await local.createSession();
      const issued = await issueToken(user.token, localSession);
      const conn = connectPty(issued.token);
      await expect(conn.connected).resolves.toEqual({ ok: true });
      conn.socket.emit('pty:open', { ptyId: issued.ptyId, cols: 80, rows: 24 });
      await waitEvent(conn, 'pty:started');

      for (const code of ['PTY_LIMIT_SESSION', 'PTY_LIMIT_CONTROLLER', 'PTY_UNAVAILABLE', 'RATE_LIMITED', 'OUTPUT_DROPPED']) {
        local.client.emit('pty:error', { ptyId: issued.ptyId, code, message: code });
        const received = await waitEvent(conn, 'pty:error', (payload) => payload.code === code);
        expect(received).toMatchObject({ ptyId: issued.ptyId, code });
      }
      conn.socket.disconnect();
    } finally {
      local.stop();
    }
  }, 60000);

  it.skipIf(!HAS_MONGO)('API-PTY18 ptyAvailable 上报归一化（字符串 true 落 false）', async () => {
    const db = await mongoDb();
    const stringly = new FakeController(user.token, 'pty-string-host', { rawPtyAvailable: 'true' });
    await stringly.start();
    try {
      const row = await waitFor(async () => {
        const doc = await db.collection('controllers').findOne({ keyId: { $exists: true }, hostname: 'pty-string-host' });
        return doc ?? undefined;
      }, 15000, 'controllers ptyAvailable normalization');
      expect(row.ptyAvailable).toBe(false);
    } finally {
      stringly.stop();
    }
  });

  it('API-PTY20 零回归聚焦：只读终端流/消息主链路可用且 controllers 其余字段零变化', async () => {
    const beforeControllers = await gql(CONTROLLERS_PTY, undefined, user.token);
    const beforeRow = beforeControllers.data?.controllers?.find((item: any) => item.id === fake.controllerId);
    expect(beforeRow).toBeTruthy();

    const terminalsBefore = await gql(SESSION_TERMINALS, { sessionId }, user.token);
    expect(terminalsBefore.errors).toBeUndefined();
    expect(terminalsBefore.data?.sessionTerminals).toEqual([]);

    const cancel = await gql(CANCEL_TERMINAL, { sessionId, terminalId: 'term-missing' }, user.token);
    expect(cancel.errors).toBeUndefined();
    expect(cancel.data?.cancelSessionTerminal).toMatchObject({
      success: false,
      errorCode: 'TERMINAL_NOT_FOUND',
    });

    const send = await gql(SEND_MESSAGE, { sessionId, content: 'pty-zero-regression' }, user.token);
    expect(send.errors).toBeUndefined();
    expect(send.data?.sendSessionMessage).toMatchObject({ direction: 'input', type: 'text' });

    const issued = await issueToken(user.token, sessionId);
    const conn = connectPty(issued.token);
    await expect(conn.connected).resolves.toEqual({ ok: true });
    conn.socket.emit('pty:open', { ptyId: issued.ptyId, cols: 80, rows: 24 });
    await waitEvent(conn, 'pty:started');
    conn.socket.emit('pty:data', { ptyId: issued.ptyId, data: Buffer.from('pwd\n').toString('base64') });
    conn.socket.emit('pty:close', { ptyId: issued.ptyId });
    await waitEvent(conn, 'pty:exit');
    conn.socket.disconnect();

    const terminalsAfter = await gql(SESSION_TERMINALS, { sessionId }, user.token);
    expect(terminalsAfter.data?.sessionTerminals).toEqual([]);
    const afterControllers = await gql(CONTROLLERS_PTY, undefined, user.token);
    const afterRow = afterControllers.data?.controllers?.find((item: any) => item.id === fake.controllerId);
    expect(afterRow).toEqual(beforeRow);
  }, 60000);

  it('API-PTY19 零落库污染：sessionterminals / acpmessages 零新增', async () => {
    const db = await mongoDb();
    const terminalsBefore = await db.collection('sessionterminals').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) });
    const messagesBefore = await db.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) });

    const issued = await issueToken(user.token, sessionId);
    const conn = connectPty(issued.token);
    await expect(conn.connected).resolves.toEqual({ ok: true });
    conn.socket.emit('pty:open', { ptyId: issued.ptyId, cols: 80, rows: 24 });
    await waitEvent(conn, 'pty:started');
    conn.socket.emit('pty:data', { ptyId: issued.ptyId, data: Buffer.from('pwd\n').toString('base64') });
    conn.socket.emit('pty:close', { ptyId: issued.ptyId });
    await waitEvent(conn, 'pty:exit');
    conn.socket.disconnect();
    await sleep(300);

    expect(await db.collection('sessionterminals').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) })).toBe(terminalsBefore);
    expect(await db.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) })).toBe(messagesBefore);
  });

  it.skipIf(!HAS_REDIS)('API-PTY2b Redis 令牌键 TTL/claims 与消费后消失', async () => {
    const { default: Redis } = await import('ioredis');
    const redis = new Redis(REDIS_URL!);
    try {
      const issued = await issueToken(user.token, sessionId);
      const key = `pty:token:${issued.token}`;
      const raw = await redis.get(key);
      expect(raw).toBeTruthy();
      const claims = JSON.parse(raw!) as Record<string, unknown>;
      expect(claims).toMatchObject({
        userId: user.userId,
        tenantId: user.tenantId,
        sessionId,
        controllerId: fake.controllerId,
        cwd: issued.cwd,
        ptyId: issued.ptyId,
      });
      const ttl = await redis.ttl(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(60);

      const conn = connectPty(issued.token);
      await expect(conn.connected).resolves.toEqual({ ok: true });
      expect(await redis.exists(key)).toBe(0);
      conn.socket.disconnect();
    } finally {
      redis.disconnect();
    }
  });
});
