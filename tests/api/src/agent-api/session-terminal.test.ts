import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import Redis from 'ioredis';
import mongoose from 'mongoose';
import { createFrontUser } from '../support/front-users.js';

/**
 * 只读终端流 API 集成测试（Issue #682，API-TS1~18）。
 * 规范：docs/engineering/plan/20261206-feat-acp-terminal-stream-api-spec.md。
 *
 * 依赖：agent-api + controller-api 就绪；MONGODB_URI 用于落库断言；REDIS_URL 可选。
 * 仅允许 Aspire 编排服务（tests/api/AGENTS.md）。
 */

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const SSE_BASE_URL = (process.env.API_URL || 'http://localhost:10001').replace(/\/graphql\/?$/, '');
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const MONGODB_URI = process.env.MONGODB_URI;
const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const HAS_MONGO = Boolean(MONGODB_URI);

let redis: Redis | null = null;

function gqlRequest(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify(body) });
}

const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { rawKey key { id name } }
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
const SESSION_STATUS = `
  query SessionStatus($id: ID!) {
    session(id: $id) { id status }
  }
`;
const SESSION_TERMINALS = `
  query SessionTerminals($sessionId: ID!) {
    sessionTerminals(sessionId: $sessionId) {
      id sessionId terminalId toolCallId command cwd cols rows
      status exitCode signal cancelState cancelable
      output outputTruncated outputBytes seq createdAt updatedAt
    }
  }
`;
const CANCEL_TERMINAL = `
  mutation CancelSessionTerminal($sessionId: ID!, $terminalId: String!) {
    cancelSessionTerminal(sessionId: $sessionId, terminalId: $terminalId) {
      success errorCode message
      terminal { terminalId status cancelState cancelable exitCode signal seq output outputBytes }
    }
  }
`;
const GET_MESSAGES = `
  query GetMessages($sessionId: ID!) {
    sessionMessages(sessionId: $sessionId, limit: 100) { id type content }
  }
`;
const DELETE_WORKSPACE = `
  mutation DeleteWorkspace($id: ID!) {
    deleteWorkspace(id: $id)
  }
`;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForEvent<T>(socket: ClientSocket, event: string, timeoutMs = 15000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting ${event}`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function createClient(): ClientSocket {
  return SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
}

async function mongoDb() {
  if (!MONGODB_URI) throw new Error('MONGODB_URI is required');
  if (mongoose.connection.readyState === 0) await mongoose.connect(MONGODB_URI);
  return mongoose.connection.db!;
}

async function findTerminal(sessionId: string, terminalId: string): Promise<Record<string, unknown> | null> {
  const db = await mongoDb();
  return db.collection('sessionterminals').findOne({ sessionId: new mongoose.Types.ObjectId(sessionId), terminalId });
}

async function waitForTerminal(
  sessionId: string,
  terminalId: string,
  predicate: (doc: Record<string, unknown> | null) => boolean,
  timeoutMs = 8000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let doc: Record<string, unknown> | null = null;
  while (Date.now() < deadline) {
    doc = await findTerminal(sessionId, terminalId);
    if (predicate(doc)) return doc!;
    await sleep(100);
  }
  throw new Error(`timeout waiting terminal ${terminalId}: ${JSON.stringify(doc)}`);
}

interface Fixture {
  token: string;
  userId: string;
  controllerId: string;
  client: ClientSocket;
  workspaceId: string;
  sessionId: string;
  events: Array<{ event: string; data: Record<string, unknown> }>;
}

const openClients = new Set<ClientSocket>();

async function createFixture(token?: string): Promise<Fixture> {
  const user = token ? { token, userId: '' } : await createFrontUser();
  const authToken = user.token;

  const keyRes = await gqlRequest(
    CREATE_KEY,
    { input: { name: `term-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type: 'local' } },
    authToken,
  );
  const keyBody = await keyRes.json();
  const rawKey = keyBody.data.createControllerKey.rawKey as string;

  const client = createClient();
  openClients.add(client);
  const registered = waitForEvent<{ controllerId: string }>(client, 'registered');
  client.emit('register', { key: rawKey, hostname: 'terminal-test-host', version: '2.0.0' });
  const reg = await registered;

  const wsRes = await gqlRequest(
    CREATE_WORKSPACE,
    { input: { controllerId: reg.controllerId, path: `/tmp/terminal-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` } },
    authToken,
  );
  const wsBody = await wsRes.json();
  const workspaceId = wsBody.data.createWorkspace.id as string;

  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const event of ['acp:terminal:update', 'acp:terminal:output', 'acp:terminal:cancel', 'acp:terminal:cancel:result']) {
    client.on(event, (data: Record<string, unknown>) => {
      events.push({ event, data });
    });
  }

  let sessionId = '';
  let resolveSessionId!: (id: string) => void;
  const sessionReady = new Promise<string>((resolve) => { resolveSessionId = resolve; });
  client.once('acp:start', (data: Record<string, unknown>) => {
    void sessionReady.then((sid) => {
      client.emit('acp:start:result', {
        requestId: data.requestId,
        sessionId: sid,
        success: true,
        externalSessionId: `ext_${Date.now()}`,
      });
    });
  });

  const res = await gqlRequest(
    CREATE_SESSION,
    { input: { controllerId: reg.controllerId, acpServerType: 'opencode', workspaceId } },
    authToken,
  );
  const body = await res.json();
  if (body.errors) throw new Error(JSON.stringify(body.errors));
  sessionId = body.data.createSession.session.id as string;
  resolveSessionId(sessionId);
  // 等待 controller-api 处理 acp:start:result（sessions Map 写入、状态进入 idling）后再发终端事件。
  for (let i = 0; i < 50; i++) {
    const statusRes = await gqlRequest(SESSION_STATUS, { id: sessionId }, authToken);
    const statusBody = await statusRes.json();
    const status = statusBody.data?.session?.status as string | undefined;
    if (status && status !== 'creating' && status !== 'connecting') break;
    await sleep(100);
  }

  return {
    token: authToken,
    userId: user.userId,
    controllerId: reg.controllerId,
    client,
    workspaceId,
    sessionId,
    events,
  };
}

function emitTerminalUpdate(fixture: Fixture, terminal: Record<string, unknown>): void {
  fixture.client.emit('acp:terminal:update', { sessionId: fixture.sessionId, terminal });
}

function emitTerminalOutput(
  fixture: Fixture,
  terminalId: string,
  chunks: string[],
  seq: number,
  droppedBytes?: number,
): void {
  fixture.client.emit('acp:terminal:output', {
    sessionId: fixture.sessionId,
    terminalId,
    seq,
    chunks,
    ...(droppedBytes ? { droppedBytes } : {}),
  });
}

function base64(text: string | Buffer): string {
  return Buffer.from(text).toString('base64');
}

async function queryTerminals(fixture: Fixture): Promise<Array<Record<string, unknown>>> {
  const res = await gqlRequest(SESSION_TERMINALS, { sessionId: fixture.sessionId }, fixture.token);
  const body = await res.json();
  if (body.errors) throw new Error(JSON.stringify(body.errors));
  return body.data.sessionTerminals as Array<Record<string, unknown>>;
}

async function cancelTerminal(fixture: Fixture, terminalId: string) {
  const res = await gqlRequest(CANCEL_TERMINAL, { sessionId: fixture.sessionId, terminalId }, fixture.token);
  return res.json() as Promise<{
    data?: { cancelSessionTerminal: Record<string, unknown> };
    errors?: Array<{ message: string }>;
  }>;
}

async function openSse(fixture: Fixture): Promise<{
  controller: AbortController;
  readUntil: (predicate: (event: any) => boolean, timeoutMs?: number) => Promise<any>;
}> {
  const controller = new AbortController();
  const res = await fetch(`${SSE_BASE_URL}/api/session/${fixture.sessionId}/stream`, {
    headers: { Authorization: `Bearer ${fixture.token}`, 'Accept-Encoding': 'identity' },
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const pendingEvents: any[] = [];
  // 等待服务端完成订阅（历史/status 写出后才会 subscribe），避免首事件竞态。
  await new Promise((resolve) => setTimeout(resolve, 150));
  const readUntil = async (predicate: (event: any) => boolean, timeoutMs = 10000): Promise<any> => {
    const deadline = Date.now() + timeoutMs;
    const takePending = (): any | null => {
      const index = pendingEvents.findIndex(predicate);
      if (index < 0) return null;
      return pendingEvents.splice(index, 1)[0];
    };
    const existing = takePending();
    if (existing) return existing;
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      let timer: ReturnType<typeof setTimeout> | null = null;
      const read = await Promise.race([
        reader.read(),
        new Promise<{ timeout: true }>((resolve) => {
          timer = setTimeout(() => resolve({ timeout: true }), remaining);
        }),
      ]);
      if (timer) clearTimeout(timer);
      if ('timeout' in read) {
        return takePending();
      }
      const { value, done } = read as ReadableStreamReadResult<Uint8Array>;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        pendingEvents.push(JSON.parse(line.slice(6)));
      }
      const event = takePending();
      if (event) return event;
    }
    return takePending();
  };
  return { controller, readUntil };
}

beforeAll(async () => {
  if (process.env.REDIS_URL) {
    redis = new Redis(REDIS_URL, { enableOfflineQueue: false, retryStrategy: () => null });
  }
});

afterAll(async () => {
  for (const client of openClients) client.disconnect();
  openClients.clear();
  if (redis) await redis.quit().catch(() => undefined);
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
});

describe('只读终端流 API（API-TS1~18）', () => {
  it('API-TS1 终端创建与 patch 三态 upsert（省略/null/值）', async () => {
    const fx = await createFixture();
    const sse = await openSse(fx);

    emitTerminalUpdate(fx, {
      terminalId: 'term-1',
      command: 'cargo test',
      cwd: '/workspace/project',
      capabilities: { cancel: {} },
    });
    const updateEvent = await sse.readUntil((event) => event.type === 'terminal:update'
      && event.data?.terminal?.terminalId === 'term-1');
    expect(updateEvent.data.terminal).toMatchObject({
      terminalId: 'term-1',
      command: 'cargo test',
      cwd: '/workspace/project',
      status: 'RUNNING',
      cancelState: 'NONE',
      cancelable: true,
    });

    await sleep(300);
    const first = await waitForTerminal(fx.sessionId, 'term-1', (doc) => Boolean(doc));
    expect(first).toMatchObject({
      status: 'running',
      cancelable: true,
      cancelState: 'none',
      seq: 0,
    });

    emitTerminalUpdate(fx, { terminalId: 'term-1', cwd: null, command: 'cargo test --release' });
    await sleep(300);
    const patched = await waitForTerminal(
      fx.sessionId,
      'term-1',
      (doc) => doc?.cwd === null && doc?.command === 'cargo test --release',
    );
    expect(patched.cwd).toBeNull();
    expect(patched.command).toBe('cargo test --release');
    sse.controller.abort();
  });

  it('API-TS2 高频 chunk 合并与字节保真（切断 UTF-8/ANSI）', async () => {
    const fx = await createFixture();
    const sse = await openSse(fx);
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    await sleep(200);

    const world = Buffer.from('世界', 'utf8');
    const first = Buffer.concat([Buffer.from('hello '), world.subarray(0, 2)]);
    const second = Buffer.concat([world.subarray(2), Buffer.from('\u001b[31mred\u001b[0m\n')]);
    emitTerminalOutput(fx, 'term-1', [base64(first)], 1);
    emitTerminalOutput(fx, 'term-1', [base64(second)], 2);

    const batches: Array<{ seq: number; chunks: string[] }> = [];
    while (batches.length < 2) {
      const event = await sse.readUntil((e) => e.type === 'terminal:output' && e.data?.terminalId === 'term-1');
      if (!event) break;
      batches.push(event.data);
    }
    expect(batches.map((b) => b.seq)).toEqual([1, 2]);
    const decoded = Buffer.concat(batches.flatMap((b) => b.chunks.map((chunk) => Buffer.from(chunk, 'base64'))));
    expect(decoded.toString('utf8')).toBe('hello 世界\u001b[31mred\u001b[0m\n');
    sse.controller.abort();
  });

  it.skipIf(!HAS_MONGO)('API-TS3 快照替换 vs 增量追加', async () => {
    const fx = await createFixture();
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    emitTerminalOutput(fx, 'term-1', [base64('old')], 1);
    await sleep(300);

    emitTerminalUpdate(fx, { terminalId: 'term-1', output: { data: base64('new-base') } });
    await sleep(300);
    let doc = await waitForTerminal(fx.sessionId, 'term-1', (d) => d?.outputSnapshot === base64('new-base'));
    expect(doc.outputSnapshot).toBe(base64('new-base'));

    emitTerminalOutput(fx, 'term-1', [base64('-tail')], 2);
    emitTerminalUpdate(fx, { terminalId: 'term-1', exitStatus: { exitCode: 0, signal: null } });
    await sleep(400);
    doc = await waitForTerminal(fx.sessionId, 'term-1', (d) => d?.status === 'exited');
    expect(Buffer.from(doc.outputSnapshot as string, 'base64').toString()).toBe('new-base-tail');
  });

  it.skipIf(!HAS_MONGO)('API-TS4 尾窗截断 256KiB + outputTruncated + outputBytes 全量累计', async () => {
    const fx = await createFixture();
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    for (let i = 0; i < 5; i++) {
      emitTerminalOutput(fx, 'term-1', [chunk.toString('base64')], i + 1);
    }
    emitTerminalUpdate(fx, { terminalId: 'term-1', exitStatus: { exitCode: 0, signal: null } });

    const doc = await waitForTerminal(fx.sessionId, 'term-1', (d) => d?.status === 'exited' && d?.outputTruncated === true);
    const snapshot = Buffer.from(doc.outputSnapshot as string, 'base64');
    expect(snapshot.length).toBe(256 * 1024);
    expect(snapshot.every((byte) => byte === 0x61)).toBe(true);
    expect(doc.outputBytes).toBe(5 * 64 * 1024);
  });

  it.skipIf(!HAS_MONGO)('API-TS4b 300KiB/500KiB 全量快照保留尾窗，outputBytes 为原始累计', async () => {
    const fx = await createFixture();
    const cases = [
      { terminalId: 'term-300', size: 300 * 1024 },
      { terminalId: 'term-500', size: 500 * 1024 },
    ];
    for (const item of cases) {
      const snapshot = Buffer.alloc(item.size, 0x61);
      snapshot[item.size - 1] = 0x7a;
      emitTerminalUpdate(fx, {
        terminalId: item.terminalId,
        output: { data: base64(snapshot) },
      });
    }

    for (const item of cases) {
      const doc = await waitForTerminal(
        fx.sessionId,
        item.terminalId,
        (d) => d?.outputTruncated === true && d?.outputBytes === item.size,
      );
      const snapshot = Buffer.from(doc.outputSnapshot as string, 'base64');
      expect(snapshot.length).toBe(256 * 1024);
      expect(snapshot[snapshot.length - 1]).toBe(0x7a);
      expect(doc.outputBytes).toBe(item.size);
      expect(doc.outputTruncated).toBe(true);
    }
  });

  it.skipIf(!HAS_MONGO)('API-TS5 toolCallId 后到先补（终端先到 / 工具调用先到）', async () => {
    const fx = await createFixture();
    emitTerminalUpdate(fx, { terminalId: 'term-early', capabilities: { cancel: {} } });
    await sleep(200);
    fx.client.emit('acp:message', {
      sessionId: fx.sessionId,
      message: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-early',
        content: [{ type: 'terminal', terminalId: 'term-early' }],
      },
    });
    await sleep(400);
    const early = await waitForTerminal(fx.sessionId, 'term-early', (d) => d?.toolCallId === 'call-early');
    expect(early.toolCallId).toBe('call-early');

    fx.client.emit('acp:message', {
      sessionId: fx.sessionId,
      message: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-late',
        content: [{ type: 'terminal', terminalId: 'term-late' }],
      },
    });
    await sleep(200);
    emitTerminalUpdate(fx, { terminalId: 'term-late', capabilities: { cancel: {} } });
    const late = await waitForTerminal(fx.sessionId, 'term-late', (d) => d?.toolCallId === 'call-late');
    expect(late.toolCallId).toBe('call-late');

    const terminals = await queryTerminals(fx);
    expect(terminals.find((t) => t.terminalId === 'term-early')?.toolCallId).toBe('call-early');
    expect(terminals.find((t) => t.terminalId === 'term-late')?.toolCallId).toBe('call-late');
  });

  it('API-TS6 取消成功（accept 变体）与终态收敛', async () => {
    const fx = await createFixture();
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    await sleep(400);

    fx.client.once('acp:terminal:cancel', (data: Record<string, unknown>) => {
      expect(String(data.requestId)).toMatch(/^terminalcancel_/);
      fx.client.emit('acp:terminal:cancel:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        terminalId: data.terminalId,
        success: true,
      });
    });

    const body = await cancelTerminal(fx, 'term-1');
    expect(body.errors).toBeUndefined();
    expect(body.data?.cancelSessionTerminal).toMatchObject({ success: true });
    expect((body.data?.cancelSessionTerminal.terminal as Record<string, unknown>).cancelState).toBe('ACCEPTED');

    if (HAS_MONGO) {
      await waitForTerminal(fx.sessionId, 'term-1', (d) => d?.cancelState === 'accepted');
    }
    emitTerminalUpdate(fx, { terminalId: 'term-1', exitStatus: { exitCode: 143, signal: 'SIGTERM' } });
    await sleep(400);
    if (HAS_MONGO) {
      const doc = await waitForTerminal(fx.sessionId, 'term-1', (d) => d?.status === 'exited');
      expect(doc.signal).toBe('SIGTERM');
      expect(doc.cancelState).toBe('accepted');
    }
  });

  it('API-TS7 预检失败三态（不存在 / 已退出 / 不可取消）', async () => {
    const fx = await createFixture();
    const notFound = await cancelTerminal(fx, 'term-missing');
    expect(notFound.data?.cancelSessionTerminal).toMatchObject({
      success: false,
      errorCode: 'TERMINAL_NOT_FOUND',
    });

    emitTerminalUpdate(fx, { terminalId: 'term-exited', capabilities: { cancel: {} } });
    await sleep(200);
    emitTerminalUpdate(fx, { terminalId: 'term-exited', exitStatus: { exitCode: 0, signal: null } });
    await sleep(300);
    const exited = await cancelTerminal(fx, 'term-exited');
    expect(exited.data?.cancelSessionTerminal).toMatchObject({
      success: false,
      errorCode: 'TERMINAL_ALREADY_EXITED',
    });

    emitTerminalUpdate(fx, { terminalId: 'term-no-cancel' });
    await sleep(300);
    const notCancellable = await cancelTerminal(fx, 'term-no-cancel');
    expect(notCancellable.data?.cancelSessionTerminal).toMatchObject({
      success: false,
      errorCode: 'TERMINAL_NOT_CANCELLABLE',
    });

    expect(fx.events.filter((event) => event.event === 'acp:terminal:cancel')).toHaveLength(0);
  });

  it('API-TS8 -32602 拒绝映射后可重试成功', async () => {
    const fx = await createFixture();
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    await sleep(300);

    fx.client.once('acp:terminal:cancel', (data: Record<string, unknown>) => {
      fx.client.emit('acp:terminal:cancel:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        terminalId: data.terminalId,
        success: false,
        error: { code: 'TERMINAL_CANCEL_REJECTED', message: 'agent rejected cancel' },
      });
    });
    const first = await cancelTerminal(fx, 'term-1');
    expect(first.data?.cancelSessionTerminal).toMatchObject({
      success: false,
      errorCode: 'TERMINAL_CANCEL_REJECTED',
    });

    fx.client.once('acp:terminal:cancel', (data: Record<string, unknown>) => {
      fx.client.emit('acp:terminal:cancel:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        terminalId: data.terminalId,
        success: true,
      });
    });
    const retry = await cancelTerminal(fx, 'term-1');
    expect(retry.data?.cancelSessionTerminal).toMatchObject({ success: true });
  });

  it.skipIf(!HAS_MONGO)('API-TS9 取消超时（10s）后迟到 result 幂等收敛', async () => {
    const fx = await createFixture();
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    await waitForTerminal(fx.sessionId, 'term-1', (doc) => doc?.cancelable === true);

    let captured: Record<string, unknown> | null = null;
    fx.client.once('acp:terminal:cancel', (data: Record<string, unknown>) => {
      captured = data;
    });

    const body = await cancelTerminal(fx, 'term-1');
    expect(body.data?.cancelSessionTerminal).toMatchObject({
      success: false,
      errorCode: 'CANCEL_TIMEOUT',
    });
    expect(captured).toBeTruthy();
    expect(await findTerminal(fx.sessionId, 'term-1')).toMatchObject({ cancelState: 'pending' });

    // 迟到回执：仍按 pending → accepted 收敛（Mutation 已超时不改写），结果幂等可回看。
    fx.client.emit('acp:terminal:cancel:result', {
      requestId: captured!.requestId,
      sessionId: captured!.sessionId,
      terminalId: captured!.terminalId,
      success: true,
    });
    const accepted = await waitForTerminal(
      fx.sessionId,
      'term-1',
      (doc) => doc?.cancelState === 'accepted',
    );
    expect(accepted.cancelState).toBe('accepted');
  }, 30000);

  it('API-TS10 重复取消与迟到 exitStatus 幂等（CAS 不回退）', async () => {
    const fx = await createFixture();
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    await sleep(300);

    for (let i = 0; i < 2; i++) {
      fx.client.once('acp:terminal:cancel', (data: Record<string, unknown>) => {
        fx.client.emit('acp:terminal:cancel:result', {
          requestId: data.requestId,
          sessionId: data.sessionId,
          terminalId: data.terminalId,
          success: true,
        });
      });
      const result = await cancelTerminal(fx, 'term-1');
      expect(result.data?.cancelSessionTerminal).toMatchObject({ success: true });
    }

    emitTerminalUpdate(fx, { terminalId: 'term-1', exitStatus: { signal: 'SIGTERM' } });
    await sleep(300);
    if (HAS_MONGO) {
      const doc = await waitForTerminal(fx.sessionId, 'term-1', (d) => d?.status === 'exited');
      expect(doc.cancelState).toBe('accepted');
    }
  });

  it('API-TS11 归属校验：他人会话取消返回 Session not found', async () => {
    const fx = await createFixture();
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    await sleep(300);

    const other = await createFrontUser();
    const res = await gqlRequest(
      CANCEL_TERMINAL,
      { sessionId: fx.sessionId, terminalId: 'term-1' },
      other.token,
    );
    const body = await res.json();
    expect(body.errors?.[0]?.message).toBe('Session not found');
    expect(body.data?.cancelSessionTerminal).toBeFalsy();

    // 跨用户查询同样拒绝
    const q = await gqlRequest(SESSION_TERMINALS, { sessionId: fx.sessionId }, other.token);
    const qBody = await q.json();
    expect(qBody.errors?.[0]?.message).toBe('Session not found');
  });

  it.skipIf(!HAS_MONGO)('API-TS11b 只读（工作区缺失）会话：查询允许、取消拒绝', async () => {
    const fx = await createFixture();
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    await waitForTerminal(fx.sessionId, 'term-1', (doc) => Boolean(doc));

    const del = await gqlRequest(DELETE_WORKSPACE, { id: fx.workspaceId }, fx.token);
    const delBody = await del.json();
    expect(delBody.errors).toBeUndefined();
    expect(delBody.data.deleteWorkspace).toBe(true);

    const terminals = await queryTerminals(fx);
    expect(terminals.find((terminal) => terminal.terminalId === 'term-1')).toBeTruthy();

    const cancelRes = await cancelTerminal(fx, 'term-1');
    expect(cancelRes.errors?.[0]?.message).toBe('session is ended');
    expect(cancelRes.data?.cancelSessionTerminal).toBeFalsy();
    expect(fx.events.filter((event) => event.event === 'acp:terminal:cancel')).toHaveLength(0);
  });

  it.skipIf(!HAS_MONGO)('API-TS11c 控制器离线：取消返回 CONTROLLER_UNAVAILABLE', async () => {
    const fx = await createFixture();
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    await waitForTerminal(fx.sessionId, 'term-1', (doc) => Boolean(doc));

    fx.client.disconnect();
    await sleep(600);

    const body = await cancelTerminal(fx, 'term-1');
    expect(body.data?.cancelSessionTerminal).toMatchObject({
      success: false,
      errorCode: 'CONTROLLER_UNAVAILABLE',
    });
  });

  it.skipIf(!HAS_MONGO)('API-TS12 sessionTerminals 快照查询字段与 size null 归一化', async () => {
    const fx = await createFixture();
    emitTerminalUpdate(fx, {
      terminalId: 'term-1',
      command: 'ls',
      cwd: '/tmp',
      capabilities: { cancel: {} },
    });
    emitTerminalUpdate(fx, {
      terminalId: 'term-2',
      command: 'top',
      size: { cols: 120, rows: 40 },
      exitStatus: { exitCode: 0, signal: null },
    });
    await sleep(500);

    const terminals = await queryTerminals(fx);
    expect(terminals.map((t) => t.terminalId)).toEqual(['term-1', 'term-2']);
    expect(terminals[0]).toMatchObject({
      cols: null,
      rows: null,
      status: 'RUNNING',
      cancelable: true,
      output: '',
      outputTruncated: false,
      outputBytes: 0,
      seq: 0,
    });
    expect(terminals[1]).toMatchObject({
      cols: 120,
      rows: 40,
      status: 'EXITED',
      exitCode: 0,
    });
  });

  it('API-TS13 SSE terminal:output seq 去重与 update 全量替换', async () => {
    const fx = await createFixture();
    const sse = await openSse(fx);
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    emitTerminalOutput(fx, 'term-1', [base64('a')], 1);
    emitTerminalOutput(fx, 'term-1', [base64('b')], 1); // duplicate seq
    emitTerminalOutput(fx, 'term-1', [base64('c')], 3); // gap

    const seqs: number[] = [];
    while (seqs.length < 3) {
      const event = await sse.readUntil((e) => e.type === 'terminal:output' && e.data?.terminalId === 'term-1');
      if (!event) break;
      seqs.push(event.data.seq);
    }
    expect(seqs).toEqual([1, 1, 3]);

    emitTerminalUpdate(fx, { terminalId: 'term-1', exitStatus: { exitCode: 0, signal: null } });
    const update = await sse.readUntil((e) => e.type === 'terminal:update'
      && e.data?.terminal?.terminalId === 'term-1'
      && e.data?.terminal?.status === 'EXITED');
    expect(update).toBeTruthy();
    sse.controller.abort();
  });

  it('API-TS14 多终端并行隔离（≥5 终端各自 seq/输出）', async () => {
    const fx = await createFixture();
    const sse = await openSse(fx);
    const terminalIds = ['t1', 't2', 't3', 't4', 't5'];
    for (const [index, terminalId] of terminalIds.entries()) {
      emitTerminalUpdate(fx, { terminalId, capabilities: { cancel: {} } });
      emitTerminalOutput(fx, terminalId, [base64(`out-${terminalId}`)], 1);
      if (index === 0) emitTerminalUpdate(fx, { terminalId, exitStatus: { exitCode: 0, signal: null } });
    }

    const outputs = new Map<string, string>();
    while (outputs.size < terminalIds.length) {
      const event = await sse.readUntil((e) => e.type === 'terminal:output');
      if (!event) break;
      const terminalId = event.data.terminalId as string;
      const bytes = Buffer.from(event.data.chunks[0], 'base64').toString();
      outputs.set(terminalId, `${outputs.get(terminalId) ?? ''}${bytes}`);
      expect(event.data.seq).toBe(1);
    }
    for (const terminalId of terminalIds) {
      expect(outputs.get(terminalId)).toBe(`out-${terminalId}`);
    }
    sse.controller.abort();
  });

  it('API-TS15 首连不推历史 terminal:update', async () => {
    const fx = await createFixture();
    if (HAS_MONGO) {
      emitTerminalUpdate(fx, { terminalId: 'term-existing', capabilities: { cancel: {} } });
      await sleep(400);
    }
    const sse = await openSse(fx);
    // 建立连接后 500ms 内不应收到存量终端的 terminal:update
    const event = await sse.readUntil((e) => e.type === 'terminal:update', 500);
    expect(event).toBeNull();
    sse.controller.abort();
  });

  it('API-TS16 高频输出不阻塞消息流', async () => {
    const fx = await createFixture();
    const sse = await openSse(fx);
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });

    for (let i = 1; i <= 20; i++) {
      emitTerminalOutput(fx, 'term-1', [base64('x'.repeat(512))], i);
    }
    fx.client.emit('acp:message', {
      sessionId: fx.sessionId,
      message: {
        sessionUpdate: 'agent_message',
        messageId: 'm-concurrent',
        content: [{ type: 'text', text: 'message-during-terminal' }],
      },
    });

    const message = await sse.readUntil((e) => e.type === 'message'
      && JSON.stringify(e.data).includes('message-during-terminal'), 5000);
    expect(message).toBeTruthy();
    sse.controller.abort();
  });

  it('API-TS17 droppedBytes 上报透传', async () => {
    const fx = await createFixture();
    const sse = await openSse(fx);
    emitTerminalUpdate(fx, { terminalId: 'term-1', capabilities: { cancel: {} } });
    emitTerminalOutput(fx, 'term-1', [base64('partial')], 1, 4096);

    const event = await sse.readUntil((e) => e.type === 'terminal:output' && e.data?.terminalId === 'term-1');
    expect(event.data.droppedBytes).toBe(4096);
    sse.controller.abort();
  });

  it.skipIf(!HAS_MONGO)('API-TS18 ingress 钳制与 acpmessages 零污染', async () => {
    const fx = await createFixture();
    const db = await mongoDb();
    const before = await db.collection('acpmessages').countDocuments({
      sessionId: new mongoose.Types.ObjectId(fx.sessionId),
    });

    const oversize = Buffer.alloc(300 * 1024, 0x7a).toString('base64');
    emitTerminalOutput(fx, 'term-1', [oversize], 1);
    emitTerminalUpdate(fx, {
      terminalId: 'term-1',
      command: 'x'.repeat(3000),
      cwd: '/tmp/' + 'y'.repeat(2100),
      capabilities: { cancel: {} },
      exitStatus: { exitCode: 0, signal: 'S'.repeat(80) },
    });
    await sleep(600);

    const doc = await waitForTerminal(fx.sessionId, 'term-1', (d) => Boolean(d));
    expect(String(doc.command)).toHaveLength(2000);
    expect(String(doc.cwd)).toHaveLength(2048);
    expect(String(doc.signal)).toHaveLength(64);
    expect(doc.outputBytes).toBe(0);

    const after = await db.collection('acpmessages').countDocuments({
      sessionId: new mongoose.Types.ObjectId(fx.sessionId),
    });
    // 终端事件不写 acpmessages（本用例仅发终端事件，before == after）。
    expect(after).toBe(before);
    const messages = await db.collection('acpmessages').find({
      sessionId: new mongoose.Types.ObjectId(fx.sessionId),
    }).toArray();
    expect(messages.some((message) => JSON.stringify(message.content).includes('terminalId'))).toBe(false);
  });
});
