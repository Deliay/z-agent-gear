import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import { createFrontUser } from '../support/front-users.js';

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
): Promise<GqlResult<T>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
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
  query ControllersPty { controllers { id ptyAvailable } }
`;

interface FakeControllerOptions {
  /** 是否上报 ptyAvailable: true（false 时省略字段，模拟旧版 agent-gear）。 */
  ptyAvailable?: boolean;
  /** 原始 ptyAvailable 载荷（用于字符串注入形态）。 */
  rawPtyAvailable?: unknown;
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
    const keyRes = await gql(CREATE_KEY, {
      input: { name: `pty-${Date.now()}-${Math.random()}`, type: 'local' },
    }, this.token);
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
      // 模拟 Shell 就绪回执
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
    const wsRes = await gql(
      CREATE_WORKSPACE,
      { input: { controllerId: this.controllerId, path: `/tmp/pty-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` } },
      this.token,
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

  it('API-PTY4 他人会话逐字 Session not found', async () => {
    const other = await createFrontUser();
    const body = await gql(CREATE_PTY_TOKEN, { sessionId }, other.token);
    expect(body.errors?.[0]?.message).toBe('Session not found');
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
  }, 30000);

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
    expect(openPayload).not.toHaveProperty('path');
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
    await mongoose.connect(MONGO_URI!, { tlsAllowInvalidCertificates: true });
    const db = mongoose.connection.db!;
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

  it.skipIf(!HAS_MONGO)('API-PTY19 零落库污染：sessionterminals / acpmessages 零新增', async () => {
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(MONGO_URI!, { tlsAllowInvalidCertificates: true });
    }
    const db = mongoose.connection.db!;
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
