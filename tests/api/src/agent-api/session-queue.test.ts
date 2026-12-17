import { describe, it, expect, beforeAll } from 'vitest';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import { createFrontUser } from '../support/front-users.js';

/**
 * 会话消息队列（Prompt Queue）与运行中纠偏（Steering）API 集成测试（Issue #720）。
 *
 * 用例编号镜像 `docs/engineering/plan/20261207-feat-prompt-queue-steering-api-spec.md` §4（API-PQ1~27）。
 * DB 依赖用例（预置 DISPATCHING 滞留 / 只读构造 / 团队工作区）缺 `MONGODB_URI` 时显式 skip 并在标题标注。
 */

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
const SSE_BASE_URL = (process.env.API_URL || 'http://localhost:10001').replace(/\/graphql\/?$/, '');
const MONGO_URI = process.env.MONGODB_URI;
const HAS_MONGO = Boolean(MONGO_URI);

type GqlResult<T = any> = { data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }> };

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

async function waitFor<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, timeoutMs: number, label: string): Promise<T> {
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

// ---------------------------------------------------------------------------
// GraphQL documents
// ---------------------------------------------------------------------------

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
    createSession(input: $input) { session { id status } }
  }
`;
const CLOSE_SESSION = `mutation CloseSession($id: ID!) { closeSession(id: $id) }`;
const DELETE_SESSION = `mutation DeleteSession($id: ID!) { deleteSession(id: $id) }`;
const RESUME_SESSION = `
  mutation ResumeSession($id: ID!) { resumeSession(id: $id) { success status error } }
`;
const SET_CONFIG_OPTION = `
  mutation SetConfig($sessionId: ID!, $configId: String!, $value: String!) {
    setSessionConfigOption(sessionId: $sessionId, configId: $configId, value: $value)
  }
`;

const QUEUED_PROMPT_FIELDS = `
  id sessionId content
  parts { type text data mimeType name uri description size title }
  mode status error createdAt updatedAt
`;

const SESSION_STATUS = `query SessionStatus($id: ID!) { session(id: $id) { id status } }`;

const SESSION_QUEUE = `
  query SessionQueue($id: ID!) {
    session(id: $id) {
      id
      status
      readOnlyReason
      queuedPrompts { ${QUEUED_PROMPT_FIELDS} }
    }
  }
`;

const QUEUED_PROMPT_ONE = `
  query QueuedPromptOne($sessionId: ID!, $queuedPromptId: ID!) {
    queuedPrompt(sessionId: $sessionId, queuedPromptId: $queuedPromptId) { ${QUEUED_PROMPT_FIELDS} }
  }
`;

const ENQUEUE = `
  mutation Enqueue($sessionId: ID!, $content: String!, $parts: [PromptPartInput!], $attachments: [MessageAttachmentInput!], $mode: QueuedPromptMode) {
    enqueueSessionPrompt(sessionId: $sessionId, content: $content, parts: $parts, attachments: $attachments, mode: $mode) { ${QUEUED_PROMPT_FIELDS} }
  }
`;
const UPDATE_QUEUED = `
  mutation UpdateQueued($sessionId: ID!, $queuedPromptId: ID!, $content: String!, $parts: [PromptPartInput!]) {
    updateQueuedPrompt(sessionId: $sessionId, queuedPromptId: $queuedPromptId, content: $content, parts: $parts) { ${QUEUED_PROMPT_FIELDS} }
  }
`;
const REMOVE_QUEUED = `
  mutation RemoveQueued($sessionId: ID!, $queuedPromptId: ID!) {
    removeQueuedPrompt(sessionId: $sessionId, queuedPromptId: $queuedPromptId)
  }
`;
const STEER = `
  mutation Steer($sessionId: ID!, $content: String, $parts: [PromptPartInput!], $attachments: [MessageAttachmentInput!], $queuedPromptId: ID) {
    steerSession(sessionId: $sessionId, content: $content, parts: $parts, attachments: $attachments, queuedPromptId: $queuedPromptId) { ${QUEUED_PROMPT_FIELDS} }
  }
`;
const DISPATCH_QUEUED = `
  mutation DispatchQueued($sessionId: ID!) {
    dispatchQueuedPrompt(sessionId: $sessionId) { ${QUEUED_PROMPT_FIELDS} }
  }
`;

async function getSessionQueue(token: string, sessionId: string) {
  const body = await gql<{ session: any }>(SESSION_QUEUE, { id: sessionId }, token);
  expect(body.errors).toBeUndefined();
  return body.data!.session;
}

async function waitForStatus(
  token: string,
  sessionId: string,
  status: string,
  timeoutMs = 15000,
  headers?: Record<string, string>,
) {
  return waitFor(async () => {
    const body = await gql<{ session: any }>(SESSION_STATUS, { id: sessionId }, token, headers);
    return body.data?.session?.status === status ? body.data.session : undefined;
  }, timeoutMs, `session ${sessionId} status=${status}`);
}

// ---------------------------------------------------------------------------
// Fake controller
// ---------------------------------------------------------------------------

interface FakeOptions {
  /** acp:start:result 应答延迟（慢启动竞态变体） */
  startDelayMs?: number;
  /** 是否自动应答 acp:cancel（默认 true；false = 不应答/迟到变体） */
  autoRespondCancel?: boolean;
  /** acp:start:result 额外字段（configOptions/modes 等） */
  startExtra?: Record<string, unknown>;
}

class FakeController {
  client!: ClientSocket;
  controllerId = '';
  readonly messages: Array<{ sessionId: string; message: any }> = [];
  readonly cancels: Array<{ sessionId: string }> = [];

  constructor(
    private readonly token: string,
    private readonly hostname: string,
    private readonly opts: FakeOptions = {},
  ) {}

  async start(): Promise<void> {
    const keyRes = await gql(CREATE_KEY, { input: { name: `pq-${Date.now()}-${Math.random()}`, type: 'local' } }, this.token);
    expect(keyRes.errors).toBeUndefined();
    const rawKey = keyRes.data!.createControllerKey.rawKey as string;

    this.client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    const registered = waitForEvent<{ controllerId: string }>(this.client, 'registered');
    this.client.emit('register', { key: rawKey, hostname: this.hostname, version: '2.0.0' });
    this.controllerId = (await registered).controllerId;

    // controller-api 转发形状为 {sessionId, message:{type, content, parts}}（无 direction/metadata）
    this.client.on('acp:message', (payload: { sessionId: string; message: any }) => {
      this.messages.push(payload);
    });
    this.client.on('acp:cancel', (payload: { sessionId: string }) => {
      this.cancels.push(payload);
      if (this.opts.autoRespondCancel !== false) {
        // 模拟安全中断：当前轮次结束（触发 promptCompleted idle 边沿）
        void this.goIdle(payload.sessionId);
      }
    });
  }

  async createWorkspace(): Promise<string> {
    const res = await gql(
      CREATE_WORKSPACE,
      { input: { controllerId: this.controllerId, path: `/tmp/pq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` } },
      this.token,
    );
    expect(res.errors).toBeUndefined();
    return res.data!.createWorkspace.id as string;
  }

  /** 创建会话并自动应答 acp:start（可选延迟）；返回 sessionId */
  async createSession(workspaceId: string, inputExtra: Record<string, unknown> = {}): Promise<string> {
    let resolveId!: (id: string) => void;
    const sessionIdReady = new Promise<string>((resolve) => { resolveId = resolve; });

    this.client.once('acp:start', async (payload: { requestId: string }) => {
      const sessionId = await sessionIdReady;
      if (this.opts.startDelayMs) await sleep(this.opts.startDelayMs);
      this.client.emit('acp:start:result', {
        requestId: payload.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_pq_${Date.now()}`,
        ...(this.opts.startExtra ?? {}),
      });
    });

    const res = await gql(
      CREATE_SESSION,
      { input: { controllerId: this.controllerId, acpServerType: 'opencode', workspaceId, ...inputExtra } },
      this.token,
    );
    if (res.errors) throw new Error(`createSession failed: ${JSON.stringify(res.errors)}`);
    const sessionId = res.data!.createSession.session.id as string;
    resolveId(sessionId);
    await waitForStatus(this.token, sessionId, 'idling', 20000);
    return sessionId;
  }

  async goRunning(sessionId: string): Promise<void> {
    this.client.emit('acp:prompt:start', { sessionId });
    await waitForStatus(this.token, sessionId, 'running');
  }

  async goIdle(sessionId: string): Promise<void> {
    this.client.emit('acp:prompt:complete', { sessionId, stopReason: 'end_turn' });
    await waitForStatus(this.token, sessionId, 'idling');
  }

  stop(): void {
    this.client?.disconnect();
  }
}

// ---------------------------------------------------------------------------
// SSE
// ---------------------------------------------------------------------------

async function openSse(token: string, sessionId: string) {
  const controller = new AbortController();
  const res = await fetch(`${SSE_BASE_URL}/api/session/${sessionId}/stream`, {
    headers: { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'identity' },
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events: any[] = [];
  const rawLines: string[] = [];

  const readUntil = async (predicate: (event: any) => boolean, timeoutMs = 15000): Promise<any> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        rawLines.push(line);
        const event = JSON.parse(line.slice(6));
        events.push(event);
        if (predicate(event)) return event;
      }
    }
    return null;
  };
  // 服务端先写 SSE 响应头、再异步建立 Redis 订阅并回放 history/status/subagents 快照；
  // 等初态快照到达后再返回，避免调用方立即触发的事件早于订阅建立而丢失。
  await readUntil((event) => event.type === 'subagents', 10_000);
  return { controller, readUntil, events, rawLines };
}

// ---------------------------------------------------------------------------
// Mongo helpers
// ---------------------------------------------------------------------------

async function mongoDb(): Promise<mongoose.mongo.Db | null> {
  if (!MONGO_URI) return null;
  if (mongoose.connection.readyState === 0) await mongoose.connect(MONGO_URI);
  return mongoose.connection.db ?? null;
}

function oid(value: string) {
  return new mongoose.Types.ObjectId(value);
}

async function seedQueuedPrompt(
  sessionId: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const db = await mongoDb();
  if (!db) throw new Error('MONGODB_URI required');
  const id = new mongoose.Types.ObjectId();
  const now = new Date();
  await db.collection('sessionqueuedprompts').insertOne({
    _id: id,
    sessionId: oid(sessionId),
    mode: 'QUEUE',
    status: 'PENDING',
    content: 'seeded',
    parts: [{ type: 'text', text: 'seeded' }],
    attempts: 0,
    error: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
  return id.toString();
}

async function countQueued(sessionId: string, filter: Record<string, unknown> = {}): Promise<number> {
  const db = await mongoDb();
  if (!db) return 0;
  return db.collection('sessionqueuedprompts').countDocuments({ sessionId: oid(sessionId), ...filter });
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

let token = '';
let otherToken = '';

beforeAll(async () => {
  const user = await createFrontUser();
  token = user.token;
  expect(token).toBeTruthy();
  const other = await createFrontUser();
  otherToken = other.token;
}, 60_000);

describe('Prompt Queue API（API-PQ1~27）', () => {
  /** 每个用例独立 controller+workspace+session（防状态互污） */
  async function freshSession(opts: FakeOptions = {}, inputExtra: Record<string, unknown> = {}) {
    const fake = new FakeController(token, `pq-host-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, opts);
    await fake.start();
    const workspaceId = await fake.createWorkspace();
    const sessionId = await fake.createSession(workspaceId, inputExtra);
    return { fake, workspaceId, sessionId };
  }

  // ----- 4.1 队列入队与管理 -------------------------------------------------

  it('API-PQ1: 运行态入队黄金路径（文本+图片、顺序、摘要投影）', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);

    const sse = await openSse(token, sessionId);
    const parts = [
      { type: 'text', text: '第2条' },
      { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png', name: 'shot.png' },
    ];
    for (let i = 0; i < 3; i += 1) {
      const res = await gql(ENQUEUE, {
        sessionId,
        content: `第${i + 1}条`,
        parts: i === 1 ? parts : undefined,
        mode: 'QUEUE',
      }, token);
      expect(res.errors).toBeUndefined();
      expect(res.data.enqueueSessionPrompt).toMatchObject({ mode: 'QUEUE', status: 'PENDING' });
    }

    const changed = await sse.readUntil(
      (event) => event.type === 'queue:changed' && event.data.queuedPrompts.length === 3,
    );
    expect(changed).toBeTruthy();
    const snapshot = changed.data.queuedPrompts as any[];
    expect(snapshot).toHaveLength(3);
    expect(snapshot.every((item) => item.sessionId === sessionId)).toBe(true);
    expect(snapshot.map((item) => item.content)).toEqual(['第1条', '第2条', '第3条']);
    const imagePart = snapshot[1].parts.find((part: any) => part.type === 'image');
    expect(imagePart).toMatchObject({ data: null, mimeType: 'image/png', name: 'shot.png' });
    expect(JSON.stringify(snapshot)).not.toContain('aGVsbG8=');

    const session = await getSessionQueue(token, sessionId);
    expect(session.queuedPrompts.map((item: any) => item.content)).toEqual(['第1条', '第2条', '第3条']);
    sse.controller.abort();
    fake.stop();
  }, 60_000);

  it('API-PQ2: 内容校验逐字（empty / 12MB）与附件全类型归一化', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);

    const empty = await gql(ENQUEUE, { sessionId, content: '   ' }, token);
    expect(empty.errors?.[0]?.message).toBe('empty prompt');
    expect(empty.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');

    const oversize = await gql(ENQUEUE, {
      sessionId,
      content: 'x',
      parts: [{ type: 'text', text: 'x'.repeat(13 * 1024 * 1024) }],
    }, token);
    expect(oversize.errors?.[0]?.message).toBe('prompt parts too large');

    const res = await gql(ENQUEUE, {
      sessionId,
      content: 'ignored',
      parts: [{ type: 'text', text: '附件' }],
      attachments: [
        { type: 'image', data: 'aW1n', mimeType: 'image/png', name: 'i.png', size: 3 },
        { type: 'audio', data: 'YXVk', mimeType: 'audio/wav' },
        { type: 'resource', uri: 'file:///tmp/a.txt', title: 'a' },
        { type: 'resource_link', uri: 'https://example.com/a', name: 'link' },
      ],
    }, token);
    expect(res.errors).toBeUndefined();
    expect(res.data.enqueueSessionPrompt.parts.map((part: any) => part.type)).toEqual([
      'text', 'image', 'audio', 'resource', 'resource_link',
    ]);

    // 显式空数组 parts: [] 等价未提供 → 纯文本（content 生效、parts=[]），不误抛 empty prompt
    const emptyParts = await gql(ENQUEUE, { sessionId, content: ' 纯文本入队 ', parts: [] }, token);
    expect(emptyParts.errors).toBeUndefined();
    expect(emptyParts.data.enqueueSessionPrompt).toMatchObject({ content: '纯文本入队', parts: [] });
    fake.stop();
  }, 60_000);

  it('API-PQ3/21: 单会话上限 20（第 21 条 QUEUE_FULL）', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);
    for (let i = 0; i < 20; i += 1) {
      const res = await gql(ENQUEUE, { sessionId, content: `q${i}` }, token);
      expect(res.errors).toBeUndefined();
    }
    const overflow = await gql(ENQUEUE, { sessionId, content: 'q20' }, token);
    expect(overflow.errors?.[0]?.message).toBe('queue is full');
    expect(overflow.errors?.[0]?.extensions?.code).toBe('QUEUE_FULL');
    const session = await getSessionQueue(token, sessionId);
    expect(session.queuedPrompts).toHaveLength(20);
    expect(session.queuedPrompts[0].content).toBe('q0');
    fake.stop();
  }, 90_000);

  it('API-PQ4: 编辑语义（保留非文本 / parts [] 特例 / 全量替换）', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);
    const enqueued = await gql(ENQUEUE, {
      sessionId,
      content: '原文本',
      parts: [
        { type: 'text', text: '原文本' },
        { type: 'image', data: 'aW1n', mimeType: 'image/png' },
      ],
    }, token);
    const queuedPromptId = enqueued.data.enqueueSessionPrompt.id as string;

    // ① parts 缺省：保留图片、重建文本
    const kept = await gql(UPDATE_QUEUED, { sessionId, queuedPromptId, content: '新文本' }, token);
    expect(kept.errors).toBeUndefined();
    expect(kept.data.updateQueuedPrompt.parts[0]).toMatchObject({ type: 'text', text: '新文本' });
    expect(kept.data.updateQueuedPrompt.parts[1]).toMatchObject({ type: 'image', data: 'aW1n' });

    // ② parts: [] 特例（纯文本口径）
    const cleared = await gql(UPDATE_QUEUED, { sessionId, queuedPromptId, content: ' 纯文本 ', parts: [] }, token);
    expect(cleared.errors).toBeUndefined();
    expect(cleared.data.updateQueuedPrompt.parts).toEqual([]);
    expect(cleared.data.updateQueuedPrompt.content).toBe('纯文本');

    const invalid = await gql(UPDATE_QUEUED, { sessionId, queuedPromptId, content: '   ', parts: [] }, token);
    expect(invalid.errors?.[0]?.message).toBe('empty prompt');

    // ③ 显式非空 parts 全量替换 + 重算 content
    const replaced = await gql(UPDATE_QUEUED, {
      sessionId,
      queuedPromptId,
      content: 'ignored',
      parts: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }],
    }, token);
    expect(replaced.data.updateQueuedPrompt.content).toBe('a\n\nb');
    fake.stop();
  }, 60_000);

  it.skipIf(!HAS_MONGO)('API-PQ4d: 非 PENDING（已认领 DISPATCHING）编辑 → QUEUED_PROMPT_NOT_FOUND（需 MONGODB_URI）', async () => {
    const { fake, sessionId } = await freshSession();
    const queuedPromptId = await seedQueuedPrompt(sessionId, { status: 'DISPATCHING' });
    const res = await gql(UPDATE_QUEUED, { sessionId, queuedPromptId, content: 'x' }, token);
    expect(res.errors?.[0]?.message).toBe('queued prompt not found or already dispatched');
    expect(res.errors?.[0]?.extensions?.code).toBe('QUEUED_PROMPT_NOT_FOUND');
    fake.stop();
  }, 60_000);

  it('API-PQ5: 删除软取消（CANCELLED 留存）与重复删除 NOT_FOUND', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);
    const enqueued = await gql(ENQUEUE, { sessionId, content: '待删' }, token);
    const queuedPromptId = enqueued.data.enqueueSessionPrompt.id as string;

    const removed = await gql(REMOVE_QUEUED, { sessionId, queuedPromptId }, token);
    expect(removed.data.removeQueuedPrompt).toBe(true);
    const session = await getSessionQueue(token, sessionId);
    expect(session.queuedPrompts).toHaveLength(0);
    if (HAS_MONGO) {
      // 留存审计：软取消不物理删除（CANCELLED 随会话留存）
      const db = await mongoDb();
      const doc = await db!.collection('sessionqueuedprompts').findOne({ _id: oid(queuedPromptId) });
      expect(doc).toMatchObject({ status: 'CANCELLED' });
    }

    const again = await gql(REMOVE_QUEUED, { sessionId, queuedPromptId }, token);
    expect(again.errors?.[0]?.message).toBe('queued prompt not found or already dispatched');
    expect(again.errors?.[0]?.extensions?.code).toBe('QUEUED_PROMPT_NOT_FOUND');
    fake.stop();
  }, 60_000);

  it('API-PQ6: 纠偏入口校验（STEER 拒绝 / 两者皆空 / 提升幂等 / 新建）', async () => {
    // 不自动应答中断：保持在 running，避免提升后立即被 idle 边沿消费而导致二次提升 404
    const { fake, sessionId } = await freshSession({ autoRespondCancel: false });
    await fake.goRunning(sessionId);

    const badMode = await gql(ENQUEUE, { sessionId, content: 'x', mode: 'STEER' }, token);
    expect(badMode.errors?.[0]?.message).toBe('use steerSession for steering');
    expect(badMode.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');

    const emptySteer = await gql(STEER, { sessionId }, token);
    expect(emptySteer.errors?.[0]?.message).toBe('provide either content or queuedPromptId');

    const enqueued = await gql(ENQUEUE, { sessionId, content: '提升我' }, token);
    const queuedPromptId = enqueued.data.enqueueSessionPrompt.id as string;
    const promoted = await gql(STEER, { sessionId, queuedPromptId }, token);
    expect(promoted.data.steerSession.mode).toBe('STEER');
    const promotedAgain = await gql(STEER, { sessionId, queuedPromptId }, token);
    expect(promotedAgain.data.steerSession.mode).toBe('STEER');

    const created = await gql(STEER, { sessionId, content: '新纠偏' }, token);
    expect(created.data.steerSession).toMatchObject({ mode: 'STEER', status: 'PENDING' });
    fake.stop();
  }, 60_000);

  // ----- 4.2 轮次结束 FIFO 派发 ---------------------------------------------

  it('API-PQ7: idle 边沿自动派发（黄金路径）', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);
    const enqueued = await gql(ENQUEUE, {
      sessionId,
      content: '派发我',
      parts: [{ type: 'text', text: '派发我' }, { type: 'image', data: 'aW1n', mimeType: 'image/png', name: 'x.png' }],
    }, token);
    const queuedPromptId = enqueued.data.enqueueSessionPrompt.id as string;

    const sse = await openSse(token, sessionId);
    await fake.goIdle(sessionId);

    // controller-api 只透传 {type, content, parts}（metadata 为 agent-api 侧幂等键，不出服务端），
    // 故 fake 侧按唯一 content 关联；幂等键走 Mongo acpmessages 直查（见下）。
    const message = await waitFor(() => {
      const found = fake.messages.find((item) => JSON.stringify(item.message.content).includes('派发我'));
      return found ? found : undefined;
    }, 15000, 'dispatched acp:message');
    expect(message.message.parts).toEqual([
      { type: 'text', text: '派发我' },
      { type: 'image', data: 'aW1n', mimeType: 'image/png', name: 'x.png' },
    ]);
    if (HAS_MONGO) {
      const db = await mongoDb();
      const row = await db!.collection('acpmessages').findOne({
        sessionId: oid(sessionId),
        direction: 'input',
      }, { sort: { createdAt: -1 } });
      const meta = typeof row?.metadata === 'string' ? JSON.parse(row.metadata) : row?.metadata;
      expect(meta?.queuedPromptId).toBe(queuedPromptId);
    }

    await waitFor(async () => ((await countQueued(sessionId)) === 0 ? true : undefined), 15000, 'queue drained');
    const empty = await sse.readUntil((event) => event.type === 'queue:changed' && event.data.queuedPrompts.length === 0);
    expect(empty).toBeTruthy();
    sse.controller.abort();
    fake.stop();
  }, 60_000);

  it('API-PQ8: 顺序与一轮一条（STEER 优先、同 mode createdAt 升序）', async () => {
    const { fake, sessionId } = await freshSession({ autoRespondCancel: false });
    await fake.goRunning(sessionId);

    for (const [content, mode] of [
      ['Q1', 'QUEUE'],
      ['Q2', 'QUEUE'],
    ] as const) {
      const res = await gql(ENQUEUE, { sessionId, content, mode }, token);
      expect(res.errors).toBeUndefined();
      await sleep(20);
    }
    for (const content of ['S1', 'S2'] as const) {
      const res = await gql(STEER, { sessionId, content }, token);
      expect(res.errors).toBeUndefined();
      await sleep(20);
    }

    const order: string[] = [];
    for (let round = 0; round < 4; round += 1) {
      await fake.goIdle(sessionId);
      const message = await waitFor(() => {
        const next = fake.messages[round];
        return next ? next : undefined;
      }, 15000, `round ${round} dispatch`);
      // controller-api 不透传 metadata：按唯一 content 还原派发序
      const text = JSON.stringify(message.message.content);
      order.push(['S1', 'S2', 'Q1', 'Q2'].find((candidate) => text.includes(candidate)) as string);
      // 每轮只派发一条
      expect(fake.messages).toHaveLength(round + 1);
      if (round < 3) await fake.goRunning(sessionId);
    }
    expect(order).toEqual(['S1', 'S2', 'Q1', 'Q2']);
    fake.stop();
  }, 90_000);

  it('API-PQ9: dispatchInFlight 门控（连点/并发双触发不双发）', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);
    const first = await gql(ENQUEUE, { sessionId, content: '第一条' }, token);
    const second = await gql(ENQUEUE, { sessionId, content: '第二条' }, token);
    expect(first.errors).toBeUndefined();
    expect(second.errors).toBeUndefined();

    await fake.goIdle(sessionId);
    await waitFor(() => (fake.messages.length >= 1 ? fake.messages[0] : undefined), 15000, 'first dispatch');

    const clicks = await Promise.all([
      gql(DISPATCH_QUEUED, { sessionId }, token),
      gql(DISPATCH_QUEUED, { sessionId }, token),
      gql(DISPATCH_QUEUED, { sessionId }, token),
    ]);
    expect(clicks.every((res) => res.errors === undefined)).toBe(true);
    expect(clicks.every((res) => res.data.dispatchQueuedPrompt === null)).toBe(true);
    expect(fake.messages).toHaveLength(1);

    await fake.goRunning(sessionId);
    await fake.goIdle(sessionId);
    await waitFor(() => (fake.messages.length >= 2 ? fake.messages[1] : undefined), 15000, 'second dispatch');
    expect(fake.messages).toHaveLength(2);
    fake.stop();
  }, 90_000);

  it.skipIf(!HAS_MONGO)('API-PQ10: 派发失败终态（预置 attempts=2 滞留 → CANCELLED + queue:error）（需 MONGODB_URI）', async () => {
    const { fake, sessionId } = await freshSession();
    const queuedPromptId = await seedQueuedPrompt(sessionId, {
      status: 'DISPATCHING',
      attempts: 2,
      updatedAt: new Date(Date.now() - 120_000),
    });
    const sse = await openSse(token, sessionId);
    const res = await gql(DISPATCH_QUEUED, { sessionId }, token);
    expect(res.errors).toBeUndefined();

    const error = await sse.readUntil((event) => event.type === 'queue:error');
    expect(error.data).toMatchObject({ queuedPromptId, kind: 'dispatch_failed' });
    const db = await mongoDb();
    const doc = await db!.collection('sessionqueuedprompts').findOne({ _id: oid(queuedPromptId) });
    expect(doc).toMatchObject({ status: 'CANCELLED', attempts: 3 });
    sse.controller.abort();
    fake.stop();
  }, 60_000);

  it('API-PQ11: dispatchQueuedPrompt 幂等（空队列 / running / 门控中返回 null）', async () => {
    const { fake, sessionId } = await freshSession();

    const empty = await gql(DISPATCH_QUEUED, { sessionId }, token);
    expect(empty.errors).toBeUndefined();
    expect(empty.data.dispatchQueuedPrompt).toBeNull();

    await fake.goRunning(sessionId);
    const enqueued = await gql(ENQUEUE, { sessionId, content: '待显式派发' }, token);
    expect(enqueued.errors).toBeUndefined();
    const runningDispatch = await gql(DISPATCH_QUEUED, { sessionId }, token);
    expect(runningDispatch.data.dispatchQueuedPrompt).toBeNull();

    // idle 边沿自动派发第一条后进入门控：再次显式派发幂等返回 null
    await fake.goIdle(sessionId);
    await waitFor(() => (fake.messages.length >= 1 ? fake.messages[0] : undefined), 15000, 'idle edge dispatch');
    const gated = await gql(DISPATCH_QUEUED, { sessionId }, token);
    expect(gated.errors).toBeUndefined();
    expect(gated.data.dispatchQueuedPrompt).toBeNull();
    expect(fake.messages).toHaveLength(1);
    fake.stop();
  }, 60_000);

  it.skipIf(!HAS_MONGO)('API-PQ11b: 正常 idling 有队首 → 返回 DISPATCHING 认领快照且不改 mode（需 MONGODB_URI）', async () => {
    const { fake, sessionId } = await freshSession();
    const queuedPromptId = await seedQueuedPrompt(sessionId, { status: 'PENDING', mode: 'QUEUE', content: '显式派发' });

    const res = await gql(DISPATCH_QUEUED, { sessionId }, token);
    expect(res.errors).toBeUndefined();
    expect(res.data.dispatchQueuedPrompt).toMatchObject({
      id: queuedPromptId,
      status: 'DISPATCHING',
      mode: 'QUEUE',
    });
    fake.stop();
  }, 60_000);

  // ----- 4.3 Steering -------------------------------------------------------

  it('API-PQ12: 空闲态直发（Mutation 内 await 后置派发，零 acp:cancel）', async () => {
    const { fake, sessionId } = await freshSession();
    const res = await gql(STEER, { sessionId, content: '空闲纠偏' }, token);
    expect(res.errors).toBeUndefined();
    expect(fake.cancels).toHaveLength(0);
    // Mutation 返回时派发已 await 完成（AcpMessage 已落库 + session:message 已发布）；
    // 远端 fake 需经 Redis→controller-api→Socket.IO 才可见，故用短期 waitFor（spec R8 假绿/假红防护）
    const message = await waitFor(() => (fake.messages[0] ? fake.messages[0] : undefined), 10000, 'idle steer acp:message');
    expect(JSON.stringify(message.message)).toContain('空闲纠偏');

    // 门控未解除期间的再次空闲态入队：后置派发幂等返回 PENDING（不双发）
    const again = await gql(ENQUEUE, { sessionId, content: '空闲入队' }, token);
    expect(again.errors).toBeUndefined();
    expect(again.data.enqueueSessionPrompt.status).toBe('PENDING');
    expect(fake.messages).toHaveLength(1);
    fake.stop();
  }, 60_000);

  it('API-PQ13: 运行中纠偏全链（acp:cancel 恰一次 → idle 边沿优先续发）', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);
    const steer = await gql(STEER, { sessionId, content: '中断后优先' }, token);
    const queuedPromptId = steer.data.steerSession.id as string;

    await waitFor(() => (fake.cancels.length >= 1 ? fake.cancels[0] : undefined), 10000, 'acp:cancel');
    expect(fake.cancels).toHaveLength(1);
    expect(fake.cancels[0].sessionId).toBe(sessionId);

    // fake 已自动应答中断 → idle 边沿 → STEER 优先续发
    const message = await waitFor(
      () => fake.messages.find((item) => JSON.stringify(item.message.content).includes('中断后优先')),
      15000,
      'steer dispatch',
    );
    expect(message).toBeTruthy();
    if (HAS_MONGO) {
      const db = await mongoDb();
      const row = await db!.collection('acpmessages').findOne({
        sessionId: oid(sessionId),
        direction: 'input',
      }, { sort: { createdAt: -1 } });
      const meta = typeof row?.metadata === 'string' ? JSON.parse(row.metadata) : row?.metadata;
      expect(meta?.queuedPromptId).toBe(queuedPromptId);
    }
    fake.stop();
  }, 60_000);

  it('API-PQ14: 超时兜底（30s 重发 / 60s steer_timeout 保留队首）', async () => {
    const { fake, sessionId } = await freshSession({ autoRespondCancel: false });
    await fake.goRunning(sessionId);
    const sse = await openSse(token, sessionId);
    await gql(STEER, { sessionId, content: '超时纠偏' }, token);

    await waitFor(() => (fake.cancels.length >= 1 ? true : undefined), 10000, 'first cancel');
    await waitFor(() => (fake.cancels.length >= 2 ? true : undefined), 40_000, 'retry cancel at 30s');
    expect(fake.cancels).toHaveLength(2);

    const error = await sse.readUntil((event) => event.type === 'queue:error', 40_000);
    expect(error.data.kind).toBe('steer_timeout');
    const session = await getSessionQueue(token, sessionId);
    expect(session.queuedPrompts).toHaveLength(1);
    expect(session.queuedPrompts[0]).toMatchObject({ mode: 'STEER', status: 'PENDING' });

    // 随后轮次结束仍优先派发（不卡死、不丢内容）
    await fake.goIdle(sessionId);
    await waitFor(() => (fake.messages[0] ? fake.messages[0] : undefined), 15000, 'steer dispatch after timeout');
    expect(JSON.stringify(fake.messages[0].message)).toContain('超时纠偏');
    sse.controller.abort();
    fake.stop();
  }, 120_000);

  it('API-PQ15: 在途复用与多条 STEER（不重复 cancel，顺序 A→B）', async () => {
    const { fake, sessionId } = await freshSession({ autoRespondCancel: false });
    await fake.goRunning(sessionId);
    await gql(STEER, { sessionId, content: 'A' }, token);
    await waitFor(() => (fake.cancels.length >= 1 ? true : undefined), 10000, 'first cancel');
    await gql(STEER, { sessionId, content: 'B' }, token);
    await sleep(300);
    expect(fake.cancels).toHaveLength(1);

    await fake.goIdle(sessionId);
    await waitFor(() => (fake.messages.length >= 1 ? fake.messages[0] : undefined), 15000, 'A dispatched');
    expect(JSON.stringify(fake.messages[0].message)).toContain('A');
    await fake.goRunning(sessionId);
    await fake.goIdle(sessionId);
    await waitFor(() => (fake.messages.length >= 2 ? fake.messages[1] : undefined), 15000, 'B dispatched');
    expect(JSON.stringify(fake.messages[1].message)).toContain('B');
    fake.stop();
  }, 90_000);

  // ----- 4.4 崩溃恢复与并发 ------------------------------------------------

  it('API-PQ16: 滞留自愈——已落库补删（不重复下发，MONGODB_URI 缺失即失败）', async () => {
    const { fake, sessionId } = await freshSession();
    const queuedPromptId = await seedQueuedPrompt(sessionId, {
      status: 'DISPATCHING',
      updatedAt: new Date(Date.now() - 120_000),
    });
    const db = await mongoDb();
    await db!.collection('acpmessages').insertOne({
      sessionId: oid(sessionId),
      direction: 'input',
      type: 'text',
      content: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'seeded' } },
      metadata: JSON.stringify({ parts: [{ type: 'text', text: 'seeded' }], queuedPromptId }),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const before = fake.messages.length;
    await gql(DISPATCH_QUEUED, { sessionId }, token);
    await waitFor(async () => ((await countQueued(sessionId)) === 0 ? true : undefined), 15000, 'stale removed');
    expect(fake.messages).toHaveLength(before);
    fake.stop();
  }, 60_000);

  it.skipIf(!HAS_MONGO)('API-PQ17: 滞留自愈——未落库回退 PENDING；attempts=2 → CANCELLED（需 MONGODB_URI）', async () => {
    const { fake, sessionId } = await freshSession();
    const rolledBack = await seedQueuedPrompt(sessionId, {
      status: 'DISPATCHING',
      attempts: 0,
      updatedAt: new Date(Date.now() - 120_000),
    });
    const cancelled = await seedQueuedPrompt(sessionId, {
      status: 'DISPATCHING',
      attempts: 2,
      updatedAt: new Date(Date.now() - 120_000),
    });

    await gql(DISPATCH_QUEUED, { sessionId }, token);
    const db = await mongoDb();
    const rolled = await db!.collection('sessionqueuedprompts').findOne({ _id: oid(rolledBack) });
    // 回退 PENDING 后可能被本次显式派发继续消费（允许删除）；未消费则 attempts+1
    expect(rolled === null || rolled.attempts === 1).toBe(true);
    const cancelledDoc = await db!.collection('sessionqueuedprompts').findOne({ _id: oid(cancelled) });
    expect(cancelledDoc).toMatchObject({ status: 'CANCELLED', attempts: 3 });
    fake.stop();
  }, 60_000);

  it.skipIf(!HAS_MONGO)('API-PQ18: 并发竞态守恒（同项认领 vs 删除恰一方成功；并发双触发只发一条，需 MONGODB_URI）', async () => {
    const { fake, sessionId } = await freshSession();
    // 预置 PENDING 队首（idling 下直接构造，避免空闲态入队后置派发干扰）
    const targetId = await seedQueuedPrompt(sessionId, { status: 'PENDING', content: '竞态项', parts: [] });

    const [dispatchResult, removeResult] = await Promise.all([
      gql(DISPATCH_QUEUED, { sessionId }, token),
      gql(REMOVE_QUEUED, { sessionId, queuedPromptId: targetId }, token),
    ]);
    expect(dispatchResult.errors).toBeUndefined();
    const removed = removeResult.data?.removeQueuedPrompt === true;
    const removeNotFound = removeResult.errors?.[0]?.extensions?.code === 'QUEUED_PROMPT_NOT_FOUND';
    const claimed = dispatchResult.data?.dispatchQueuedPrompt?.id === targetId;
    // 同项恰一方成功：认领成功 ⇔ 删除 NOT_FOUND；删除成功 ⇔ 派发 null
    expect((claimed && removeNotFound) || (removed && dispatchResult.data?.dispatchQueuedPrompt === null)).toBe(true);
    if (claimed) {
      await waitFor(
        () => fake.messages.find((item) => JSON.stringify(item.message.content).includes('竞态项')),
        15000,
        'claim delivered',
      );
    } else {
      await sleep(600);
      expect(fake.messages.some((item) => JSON.stringify(item.message.content).includes('竞态项'))).toBe(false);
    }

    // 等待在途门控按 10s TTL 自然解除（不构造 idle 边沿，避免后台边沿与显式派发竞态）
    await sleep(10_500);

    // 并发双触发派发：仅一条被认领并下发，另一条幂等 null / CAS 放弃
    const doubleId = await seedQueuedPrompt(sessionId, { status: 'PENDING', content: '双触发', parts: [] });
    const [a, b] = await Promise.all([
      gql(DISPATCH_QUEUED, { sessionId }, token),
      gql(DISPATCH_QUEUED, { sessionId }, token),
    ]);
    expect(a.errors).toBeUndefined();
    expect(b.errors).toBeUndefined();
    const claims = [a, b].filter((res) => res.data?.dispatchQueuedPrompt?.id === doubleId);
    expect(claims).toHaveLength(1);
    const delivered = await waitFor(() => {
      const matched = fake.messages.filter((item) => JSON.stringify(item.message.content).includes('双触发'));
      return matched.length >= 1 ? matched : undefined;
    }, 15000, 'single concurrent dispatch');
    await sleep(600);
    const deliveredAfter = fake.messages.filter((item) => JSON.stringify(item.message.content).includes('双触发'));
    expect(delivered).toHaveLength(1);
    expect(deliveredAfter).toHaveLength(1);
    fake.stop();
  }, 90_000);

  // ----- 4.5 权限与边界 ----------------------------------------------------

  it('API-PQ19: 非归属会话（他人 token）→ Session not found 且队列不可见', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);
    await gql(ENQUEUE, { sessionId, content: 'A 的队列' }, token);

    const other = await gql(SESSION_QUEUE, { id: sessionId }, otherToken);
    expect(other.errors).toBeUndefined();
    expect(other.data?.session).toBeNull();

    const otherEnqueue = await gql(ENQUEUE, { sessionId, content: 'B 想入队' }, otherToken);
    expect(otherEnqueue.errors?.[0]?.message).toBe('Session not found');

    const otherDispatch = await gql(DISPATCH_QUEUED, { sessionId }, otherToken);
    expect(otherDispatch.errors?.[0]?.message).toBe('Session not found');

    // 全部写/读入口一律不泄露存在性
    const anyId = '507f1f77bcf86cd799439011';
    for (const res of [
      await gql(UPDATE_QUEUED, { sessionId, queuedPromptId: anyId, content: 'B 想编辑' }, otherToken),
      await gql(REMOVE_QUEUED, { sessionId, queuedPromptId: anyId }, otherToken),
      await gql(STEER, { sessionId, content: 'B 想纠偏' }, otherToken),
      await gql(STEER, { sessionId, queuedPromptId: anyId }, otherToken),
      await gql(QUEUED_PROMPT_ONE, { sessionId, queuedPromptId: anyId }, otherToken),
    ]) {
      expect(res.errors?.[0]?.message).toBe('Session not found');
    }
    fake.stop();
  }, 60_000);

  it.skipIf(!HAS_MONGO)('API-PQ20: 只读六场景队列写照拒 session is ended，读路径放行（需 MONGODB_URI）', async () => {
    // 本用例覆盖可直插构造的两类：CONTROLLER_MISSING / WORKSPACE_MISSING。
    // 其余四类（CLOUD_HOST_DESTROYED / WORKGROUP_MEMBER_DESTROYED / WORKGROUP_MEMBER_FAILED /
    // WORKGROUP_ARCHIVED）的只读判定由既有 `session-readonly.test.ts` 矩阵用例逐场景覆盖；
    // 队列写入口与 sendSessionMessage/cancelGeneration 共享同一 `assertControllerWritable`
    // （claim：session-queue.ts assertWritable → sessionService.assertSessionWritable），故无需重复造云电脑/工作组夹具。
    const db = await mongoDb();
    const scenarios: Array<{
      reason: 'CONTROLLER_MISSING' | 'WORKSPACE_MISSING';
      prepare: (sessionId: string, controllerId: string) => Promise<void>;
    }> = [
      {
        reason: 'CONTROLLER_MISSING',
        prepare: async (_sessionId, controllerId) => {
          await db!.collection('controllers').deleteOne({ _id: oid(controllerId) });
        },
      },
      {
        reason: 'WORKSPACE_MISSING',
        prepare: async (_sessionId, controllerId) => {
          const filter = { controllerId: oid(controllerId) };
          await Promise.all([
            db!.collection('workingdirectories').deleteMany(filter),
            db!.collection('controllerworkspaces').deleteMany(filter),
          ]);
        },
      },
    ];

    for (const scenario of scenarios) {
      const { fake, sessionId } = await freshSession();
      await fake.goRunning(sessionId);
      await gql(ENQUEUE, { sessionId, content: `只读前-${scenario.reason}` }, token);

      await scenario.prepare(sessionId, fake.controllerId);
      const anyId = '000000000000000000000000';
      const rejected = [
        await gql(ENQUEUE, { sessionId, content: '只读后' }, token),
        await gql(UPDATE_QUEUED, { sessionId, queuedPromptId: anyId, content: 'x' }, token),
        await gql(REMOVE_QUEUED, { sessionId, queuedPromptId: anyId }, token),
        await gql(STEER, { sessionId, content: '只读纠偏' }, token),
        await gql(STEER, { sessionId, queuedPromptId: anyId }, token),
        await gql(DISPATCH_QUEUED, { sessionId }, token),
      ];
      for (const res of rejected) {
        expect(res.errors?.[0]?.message).toBe('session is ended');
      }

      const session = await getSessionQueue(token, sessionId);
      expect(session.readOnlyReason).toBe(scenario.reason);
      expect(Array.isArray(session.queuedPrompts)).toBe(true);
      fake.stop();
    }
  }, 120_000);

  it.skipIf(!HAS_MONGO)('API-PQ21: 删除会话级联清理队列项（需 MONGODB_URI）', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);
    await gql(ENQUEUE, { sessionId, content: '级联' }, token);
    expect(await countQueued(sessionId)).toBe(1);

    const res = await gql(DELETE_SESSION, { id: sessionId }, token);
    expect(res.errors).toBeUndefined();
    expect(await countQueued(sessionId)).toBe(0);
    fake.stop();
  }, 60_000);

  // ----- 4.6 查询与 SSE ----------------------------------------------------

  it.skipIf(!HAS_MONGO)('API-PQ22: 查询投影（列表含 PENDING+DISPATCHING / 摘要 data=null；单条全量）（需 MONGODB_URI）', async () => {
    const { fake, sessionId } = await freshSession();
    const imageParts = [
      { type: 'text', text: '带图' },
      { type: 'image', data: 'aW1n', mimeType: 'image/png', name: 'i.png', size: 3 },
    ];
    // 显式拉开 createdAt，避免依赖插入耗时（STEER 优先后再按 createdAt 升序）
    const base = Date.now() - 60_000;
    const pending1 = await seedQueuedPrompt(sessionId, { content: 'p1', createdAt: new Date(base + 1_000), parts: [] });
    const pending2 = await seedQueuedPrompt(sessionId, { content: 'p2', createdAt: new Date(base + 2_000), parts: [] });
    const steer = await seedQueuedPrompt(sessionId, { content: 's1', mode: 'STEER', createdAt: new Date(base + 3_000) });
    const dispatching = await seedQueuedPrompt(sessionId, { content: 'd1', status: 'DISPATCHING', createdAt: new Date(base + 4_000), parts: imageParts });
    await seedQueuedPrompt(sessionId, { content: 'c1', status: 'CANCELLED', createdAt: new Date(base + 5_000) });

    const session = await getSessionQueue(token, sessionId);
    expect(session.queuedPrompts.map((item: any) => item.id)).toEqual([steer, pending1, pending2, dispatching]);
    const dispatchingItem = session.queuedPrompts.find((item: any) => item.id === dispatching);
    expect(dispatchingItem.parts.find((part: any) => part.type === 'image')).toMatchObject({
      data: null,
      mimeType: 'image/png',
      name: 'i.png',
      size: 3,
    });
    expect(session.queuedPrompts.find((item: any) => item.id === pending1).parts).toEqual([]);

    const one = await gql(QUEUED_PROMPT_ONE, { sessionId, queuedPromptId: dispatching }, token);
    expect(one.errors).toBeUndefined();
    expect(one.data.queuedPrompt.parts.find((part: any) => part.type === 'image').data).toBe('aW1n');
    fake.stop();
  }, 60_000);

  it('API-PQ23: queue:changed 全量快照语义（多次变更整体覆盖、无 base64）', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);
    const sse = await openSse(token, sessionId);

    const first = await gql(ENQUEUE, { sessionId, content: 'a', parts: [{ type: 'image', data: 'aW1n', mimeType: 'image/png' }] }, token);
    const queuedPromptId = first.data.enqueueSessionPrompt.id as string;
    const snapshotA = await sse.readUntil((event) => event.type === 'queue:changed' && event.data.queuedPrompts.length === 1);
    expect(snapshotA).toBeTruthy();

    await gql(UPDATE_QUEUED, { sessionId, queuedPromptId, content: 'b' }, token);
    const snapshotB = await sse.readUntil((event) => event.type === 'queue:changed' && event.data.queuedPrompts[0]?.content === 'b');
    expect(snapshotB).toBeTruthy();

    await gql(REMOVE_QUEUED, { sessionId, queuedPromptId }, token);
    const snapshotC = await sse.readUntil((event) => event.type === 'queue:changed' && event.data.queuedPrompts.length === 0);
    expect(snapshotC).toBeTruthy();

    for (const line of sse.rawLines.filter((item) => item.includes('"type":"queue:changed"'))) {
      expect(line).not.toMatch(/"data":"[A-Za-z0-9+/=]{8,}"/);
    }
    sse.controller.abort();
    fake.stop();
  }, 60_000);

  it('API-PQ24: queue:error 与 session_error 隔离（configId 链路零回归）', async () => {
    const { fake, sessionId } = await freshSession(
      { startExtra: { configOptions: [{ id: 'flag', name: 'Flag', type: 'boolean', currentValue: 'false' }] } },
    );
    fake.client.once('acp:set-config-option', (payload: { sessionId: string; configId: string }) => {
      fake.client.emit('acp:set-config-option:result', {
        sessionId: payload.sessionId,
        configId: payload.configId,
        success: false,
        error: 'boolean option rejected',
      });
    });

    const sse = await openSse(token, sessionId);
    await sleep(300);
    const mutation = await gql(SET_CONFIG_OPTION, { sessionId, configId: 'flag', value: 'true' }, token);
    expect(mutation.data.setSessionConfigOption).toBe(true);

    const sessionError = await sse.readUntil((event) => event.type === 'session_error');
    expect(sessionError.data).toMatchObject({ sessionId, configId: 'flag', error: 'boolean option rejected' });

    const queueErrors = sse.events.filter((event) => event.type === 'queue:error');
    expect(queueErrors).toHaveLength(0);
    sse.controller.abort();
    fake.stop();
  }, 60_000);

  it('API-PQ25: 连接初态不推 queue:changed；订阅后新事件可见', async () => {
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);
    await gql(ENQUEUE, { sessionId, content: '存量队列' }, token);

    const sse = await openSse(token, sessionId);
    await sleep(700);
    expect(sse.events.some((event) => event.type === 'queue:changed')).toBe(false);

    const session = await getSessionQueue(token, sessionId);
    expect(session.queuedPrompts).toHaveLength(1);
    const queuedPromptId = session.queuedPrompts[0].id as string;

    await gql(REMOVE_QUEUED, { sessionId, queuedPromptId }, token);
    const changed = await sse.readUntil((event) => event.type === 'queue:changed');
    expect(changed.data.queuedPrompts).toHaveLength(0);
    sse.controller.abort();
    fake.stop();
  }, 60_000);

  // ----- 4.7 中断恢复与多租户上下文 ---------------------------------------

  it('API-PQ26: resume 恢复后绝不自动派发 PENDING；DISPATCHING 滞留经读路径复查立即可见（MONGODB_URI 缺失即失败）', async () => {
    const db = await mongoDb();
    if (!db) throw new Error('API-PQ26 requires MONGODB_URI (核心用例不允许 skip)');
    const { fake, sessionId } = await freshSession();
    await fake.goRunning(sessionId);
    const enqueued = await gql(ENQUEUE, { sessionId, content: '恢复后手动' }, token);
    expect(enqueued.errors).toBeUndefined();
    await gql(CLOSE_SESSION, { id: sessionId }, token);
    await waitForStatus(token, sessionId, 'ended');

    // F6 变体 A：DISPATCHING 滞留 + acpmessages 幂等键命中 → 补删（视为已派发）
    const delivered = await seedQueuedPrompt(sessionId, {
      status: 'DISPATCHING',
      content: '已落库滞留',
      updatedAt: new Date(Date.now() - 120_000),
    });
    await db.collection('acpmessages').insertOne({
      sessionId: oid(sessionId),
      direction: 'input',
      type: 'text',
      content: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '已落库滞留' } },
      metadata: JSON.stringify({ parts: [{ type: 'text', text: '已落库滞留' }], queuedPromptId: delivered }),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    // F6 变体 B：DISPATCHING 滞留无幂等键 → 回退 PENDING（attempts+1）
    const rolledBack = await seedQueuedPrompt(sessionId, {
      status: 'DISPATCHING',
      attempts: 0,
      content: '未落库滞留',
      updatedAt: new Date(Date.now() - 120_000),
    });

    fake.client.once('acp:resume', (payload: { requestId: string }) => {
      fake.client.emit('acp:resume:result', { requestId: payload.requestId, sessionId, success: true });
    });
    const before = fake.messages.length;

    const resumed = await gql(RESUME_SESSION, { id: sessionId }, token);
    expect(resumed.errors).toBeUndefined();
    expect(resumed.data.resumeSession).toMatchObject({ success: true, status: 'connecting' });
    await waitForStatus(token, sessionId, 'idling', 20000);

    // 恢复完成至 idle 全程零自动派发（PRD 功能点 5）
    await sleep(1500);
    expect(fake.messages).toHaveLength(before);

    // 读路径立即可见滞留复查结果：A 补删、B 回退 PENDING、原 PENDING 保持
    const session = await getSessionQueue(token, sessionId);
    const ids = session.queuedPrompts.map((item: any) => item.id);
    expect(ids).not.toContain(delivered);
    expect(ids).toContain(rolledBack);
    expect(session.queuedPrompts.find((item: any) => item.id === rolledBack)).toMatchObject({
      status: 'PENDING',
    });
    expect(session.queuedPrompts).toHaveLength(2);
    const deliveredDoc = await db.collection('sessionqueuedprompts').findOne({ _id: oid(delivered) });
    expect(deliveredDoc).toBeNull();
    const rolledDoc = await db.collection('sessionqueuedprompts').findOne({ _id: oid(rolledBack) });
    expect(rolledDoc).toMatchObject({ status: 'PENDING', attempts: 1 });

    // 显式「继续发送」才派发一条
    await gql(DISPATCH_QUEUED, { sessionId }, token);
    await waitFor(() => (fake.messages.length > before ? fake.messages[before] : undefined), 15000, 'manual dispatch after resume');
    expect(fake.messages).toHaveLength(before + 1);
    fake.stop();
  }, 120_000);

  it('API-PQ27: 团队工作区共享控制器派发（后台上下文还原不误判只读，MONGODB_URI 缺失即失败）', async () => {
    const db = await mongoDb();
    if (!db) throw new Error('API-PQ27 requires MONGODB_URI (核心用例不允许 skip)');
    const member = await createFrontUser();
    const admin = await createFrontUser();

    // 团队租户 + 工作区 + 成员关系（直插夹具）
    const teamTenantId = new mongoose.Types.ObjectId();
    const normalWorkspaceId = new mongoose.Types.ObjectId();
    const globalWorkspaceId = new mongoose.Types.ObjectId();
    const now = new Date();
    await db.collection('tenants').insertOne({ _id: teamTenantId, name: `pq-team-${teamTenantId}`, type: 'team', createdAt: now, updatedAt: now });
    await db.collection('workspaces').insertMany([
      { _id: globalWorkspaceId, tenantId: teamTenantId, name: '全局工作区', type: 'global', createdBy: null, createdAt: now, updatedAt: now },
      { _id: normalWorkspaceId, tenantId: teamTenantId, name: `pq-ws-${normalWorkspaceId}`, type: 'normal', createdBy: new mongoose.Types.ObjectId(admin.userId), createdAt: now, updatedAt: now },
    ]);
    await db.collection('tenantmembers').insertMany([
      { tenantId: teamTenantId, userId: new mongoose.Types.ObjectId(member.userId), role: 'developer', createdBy: 'test', createdAt: now, updatedAt: now },
      { tenantId: teamTenantId, userId: new mongoose.Types.ObjectId(admin.userId), role: 'admin', createdBy: 'test', createdAt: now, updatedAt: now },
    ]);
    await db.collection('workspacemembers').insertOne({
      workspaceId: normalWorkspaceId,
      tenantId: teamTenantId,
      userId: new mongoose.Types.ObjectId(member.userId),
      createdAt: now,
      updatedAt: now,
    });

    // 管理员 B 注册共享控制器，再迁移到团队工作区
    const fake = new FakeController(admin.token, `pq-team-host-${Date.now()}`, {});
    await fake.start();
    await db.collection('controllers').updateOne(
      { _id: oid(fake.controllerId) },
      { $set: { tenantId: teamTenantId, workspaceId: normalWorkspaceId, updatedAt: now } },
    );
    const controllerWorkspaceId = new mongoose.Types.ObjectId();
    const workspacePath = `/tmp/pq-team-${Date.now()}`;
    await db.collection('controllerworkspaces').insertOne({
      _id: controllerWorkspaceId,
      userId: new mongoose.Types.ObjectId(admin.userId),
      tenantId: teamTenantId,
      workspaceId: normalWorkspaceId,
      controllerId: oid(fake.controllerId),
      name: 'team-pq',
      path: workspacePath,
      createdAt: now,
      updatedAt: now,
    });

    // 成员 A 在团队工作区上下文创建会话（共享控制器）
    let resolveId!: (id: string) => void;
    const sessionIdReady = new Promise<string>((resolve) => { resolveId = resolve; });
    fake.client.once('acp:start', async (payload: { requestId: string }) => {
      const sessionId = await sessionIdReady;
      fake.client.emit('acp:start:result', {
        requestId: payload.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_team_${Date.now()}`,
      });
    });
    const created = await gql(
      CREATE_SESSION,
      {
        input: {
          controllerId: fake.controllerId,
          acpServerType: 'opencode',
          workspaceId: controllerWorkspaceId.toString(),
        },
      },
      member.token,
      { 'x-workspace-id': normalWorkspaceId.toString() },
    );
    expect(created.errors).toBeUndefined();
    const sessionId = created.data!.createSession.session.id as string;
    resolveId(sessionId);
    const teamHeaders = { 'x-workspace-id': normalWorkspaceId.toString() };
    await waitForStatus(member.token, sessionId, 'idling', 20000, teamHeaders);

    await fake.client.emit('acp:prompt:start', { sessionId });
    await waitForStatus(member.token, sessionId, 'running', 15000, teamHeaders);
    const enqueued = await gql(ENQUEUE, { sessionId, content: '团队工作区派发' }, member.token, {
      'x-workspace-id': normalWorkspaceId.toString(),
    });
    expect(enqueued.errors).toBeUndefined();

    await fake.client.emit('acp:prompt:complete', { sessionId, stopReason: 'end_turn' });
    const message = await waitFor(() => (fake.messages[0] ? fake.messages[0] : undefined), 15000, 'team dispatch');
    expect(JSON.stringify(message.message)).toContain('团队工作区派发');

    // 同环境 DISPATCHING 滞留复查：后台 runWithWorkspace 不误判 CONTROLLER_MISSING，正常回退
    const staleId = await seedQueuedPrompt(sessionId, {
      status: 'DISPATCHING',
      attempts: 0,
      content: '团队滞留',
      updatedAt: new Date(Date.now() - 120_000),
    });
    const readBack = await gql(SESSION_QUEUE, { id: sessionId }, member.token, {
      'x-workspace-id': normalWorkspaceId.toString(),
    });
    expect(readBack.errors).toBeUndefined();
    const stale = (readBack.data!.session.queuedPrompts as any[]).find((item) => item.id === staleId);
    expect(stale).toMatchObject({ status: 'PENDING' });
    expect(stale.status).not.toBe('DISPATCHING');

    // 对照组（无 workspaceId 的 `{userId}` 口径）：GraphQL 层恒带工作区上下文，workspace-scope 会过滤
    // null-workspaceId 会话（迁移 015 已回填），API 层不可达；由 T-PQG4c 单测（dispatcher 直调 +
    // getWorkspaceContext()===undefined）与既有存量会话用例覆盖，不在此造不可达断言。
    fake.stop();
  }, 120_000);
});
