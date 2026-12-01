import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { createFrontUser } from '../support/front-users.js';
import { openUserStream } from '../support/user-stream.js';

/**
 * T-API-SR1~5：会话内建 Review 生命周期（#461）。
 *
 * MCP tools/call 直调 `agent-session-preview-tools.review` 创建 → `sessionReviews`
 * 可见（PENDING）→ `submitSessionReview` → 结果 JSON 含 file_reviews/comment/status；
 * 会话关闭 → PENDING 批量 CANCELLED；`homeOverview.sessionReviews` 聚合。
 */

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const AGENT_API_BASE = AGENT_API_URL.replace(/\/graphql\/?$/, '');
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';

function gqlRequest(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  workspaceId?: string,
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify(body) });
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
    createSession(input: $input) { session { id status } }
  }
`;

const SESSION_REVIEWS = `
  query SessionReviews($status: SessionReviewStatus, $sessionId: ID) {
    sessionReviews(status: $status, sessionId: $sessionId) {
      id sessionId files status fileReviews comment cancelReason createdAt resolvedAt
    }
  }
`;

const SUBMIT_REVIEW = `
  mutation SubmitSessionReview($id: ID!, $input: SubmitSessionReviewInput!) {
    submitSessionReview(id: $id, input: $input) {
      id status fileReviews comment resolvedAt
    }
  }
`;

const HOME_SESSION_REVIEWS = `
  query HomeSessionReviews {
    homeOverview { sessionReviews { id status sessionTitle } }
  }
`;

async function newUserToken(prefix: string): Promise<string> {
  const user = await createFrontUser(`${prefix}-${Date.now()}`);
  return user.token;
}

/** 每个会话 acp:start 携带的 MCP endpoint token（mcp:request 鉴权必须用它，不能用用户 JWT）。 */
const reviewMcpTokens = new Map<string, string>();

function waitForEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  timeoutMs = 8000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

/** 会话创建后等待 acp:start、记录 mcpEndpoint token 并回执成功（使 endpoint 收敛 active）。 */
async function awaitAcpStart(
  socket: ClientSocket,
  startPromise: Promise<Record<string, any>>,
  sessionId: string,
): Promise<void> {
  const start = await startPromise;
  reviewMcpTokens.set(sessionId, (start.mcpEndpoint?.token as string | undefined) ?? '');
  socket.emit('acp:start:result', {
    requestId: start.requestId,
    sessionId,
    success: true,
    externalSessionId: `ext_review_${Date.now()}`,
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
}

/** 模拟 agent-controller 经 relay 调用平台 preview MCP 工具（review 会同步长等待，独立超时） */
async function callPreviewTool(
  socket: ClientSocket,
  sessionId: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
  timeoutMs = 8000,
): Promise<{ httpStatus: number; body: Record<string, any> }> {
  const requestId = `mcpreq_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`MCP relay timeout for ${name}`)), timeoutMs);
    const onResponse = (data: { requestId: string; status: number; body: Record<string, any> }) => {
      if (data.requestId !== requestId) return;
      clearTimeout(timer);
      socket.off('mcp:response', onResponse);
      resolve({ httpStatus: data.status, body: data.body });
    };
    socket.on('mcp:response', onResponse);
    socket.emit('mcp:request', {
      requestId,
      sessionId,
      serverName: 'agent-session-preview-tools',
      token: reviewMcpTokens.get(sessionId) || token,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
  });
}

function parseToolResult(body: Record<string, any>): { isError: boolean; data: Record<string, any> } {
  const result = body.result;
  if (!result?.content?.[0]?.text) {
    throw new Error(`unexpected MCP tool response: ${JSON.stringify(body)}`);
  }
  return { isError: Boolean(result.isError), data: JSON.parse(result.content[0].text) };
}

describe('Session Review API (T-API-SR1~5)', () => {
  let token = '';
  let keyId = '';
  let sessionId = '';
  let socket: ClientSocket;

  beforeAll(async () => {
    token = await newUserToken('review');
    const keyRes = await gqlRequest(
      CREATE_KEY,
      { input: { name: `review-key-${Date.now()}`, type: 'local' } },
      token,
    );
    const keyJson = await keyRes.json();
    const rawKey = keyJson.data.createControllerKey.rawKey as string;

    // 假 controller WebSocket（mcp relay 通道）：先注册，工作区/会话使用注册返回的 controllerId
    socket = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      auth: { token: `test-controller-key-${Date.now()}` },
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('socket connect timeout')), 8000);
      socket.on('connect', () => {
        clearTimeout(timer);
        socket.emit('register', {
          key: rawKey,
          hostname: `review-host-${Date.now()}`,
          version: '2.0.0',
        });
      });
      socket.on('connect_error', reject);
      socket.once('registered', (data: { controllerId: string }) => {
        keyId = data.controllerId;
        resolve(undefined);
      });
    });

    // 工作区与会话（cwd 落 /tmp 便于文件路径解析）
    const wsRes = await gqlRequest(
      CREATE_WORKSPACE,
      { input: { controllerId: keyId, path: `/tmp/review-ws-${Date.now()}` } },
      token,
    );
    const wsJson = await wsRes.json();
    if (!wsJson.data?.createWorkspace) {
      throw new Error(`createWorkspace failed: ${JSON.stringify(wsJson.errors ?? wsJson)}`);
    }
    const startEvent = waitForEvent<Record<string, any>>(socket, 'acp:start');
    const sessionRes = await gqlRequest(
      CREATE_SESSION,
      {
        input: {
          controllerId: keyId,
          workspaceId: wsJson.data.createWorkspace.id,
          acpServerType: 'opencode',
          mcpServerIds: [],
        },
      },
      token,
    );
    const sessionJson = await sessionRes.json();
    if (!sessionJson.data?.createSession?.session) {
      throw new Error(`createSession failed: ${JSON.stringify(sessionJson.errors ?? sessionJson)}`);
    }
    sessionId = sessionJson.data.createSession.session.id;
    await awaitAcpStart(socket, startEvent, sessionId);
  }, 60000);

  afterAll(() => {
    socket?.close();
  });

  it('T-API-SR1 review 创建（MCP tools/call）→ sessionReviews 可见 PENDING', async () => {
    const pending = callPreviewTool(
      socket,
      sessionId,
      token,
      'review',
      { files: ['src/a.ts', 'README.md'], summary: '请评审' },
      2000,
    ).catch(() => null); // review 同步长等待：本用例只验证创建，不等结果

    // 等待 PENDING 文档出现
    let list: Array<Record<string, any>> = [];
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const res = await gqlRequest(SESSION_REVIEWS, { status: 'PENDING', sessionId }, token);
      const json = await res.json();
      list = json.data.sessionReviews;
      if (list.length > 0) break;
    }
    expect(list.length).toBeGreaterThan(0);
    expect(list[0].status).toBe('PENDING');
    expect(list[0].files).toEqual(['src/a.ts', 'README.md']);
    await pending;
  }, 30000);

  it('T-API-SR2 submitSessionReview：PENDING→APPROVED，写 fileReviews/comment', async () => {
    const res = await gqlRequest(SESSION_REVIEWS, { status: 'PENDING', sessionId }, token);
    const list = (await res.json()).data.sessionReviews as Array<Record<string, any>>;
    expect(list.length).toBeGreaterThan(0);

    const submitRes = await gqlRequest(
      SUBMIT_REVIEW,
      {
        id: list[0].id,
        input: {
          fileReviews: { 'src/a.ts': [{ id: 'c1', anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 1, endLine: 1 }, body: 'fix', createdAt: '2026-11-05T00:00:00Z' }] },
          comment: '整体 OK',
          status: 'approve',
        },
      },
      token,
    );
    const submitJson = await submitRes.json();
    expect(submitJson.data.submitSessionReview.status).toBe('APPROVED');
    expect(submitJson.data.submitSessionReview.comment).toBe('整体 OK');
    expect(submitJson.data.submitSessionReview.resolvedAt).toBeTruthy();
  });

  it('T-API-SR3 重复提交抛 Review not found or already resolved', async () => {
    const res = await gqlRequest(SESSION_REVIEWS, { status: 'APPROVED', sessionId }, token);
    const list = (await res.json()).data.sessionReviews as Array<Record<string, any>>;
    const submitRes = await gqlRequest(
      SUBMIT_REVIEW,
      { id: list[0].id, input: { fileReviews: {}, status: 'comment' } },
      token,
    );
    const submitJson = await submitRes.json();
    expect(submitJson.errors?.[0]?.message).toContain('Review not found or already resolved');
  });

  it('T-API-SR4 review 回包结构：{file_reviews, comment, status}', async () => {
    // 创建新 review 并在 submit 后校验 tools/call 终态回包
    const callPromise = callPreviewTool(
      socket,
      sessionId,
      token,
      'review',
      { files: ['src/b.ts'] },
      8000,
    );
    let reviewId = '';
    for (let i = 0; i < 20 && !reviewId; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const res = await gqlRequest(SESSION_REVIEWS, { status: 'PENDING', sessionId }, token);
      const list = (await res.json()).data.sessionReviews as Array<Record<string, any>>;
      if (list.length > 0) reviewId = list[0].id;
    }
    expect(reviewId).toBeTruthy();

    await gqlRequest(
      SUBMIT_REVIEW,
      { id: reviewId, input: { fileReviews: { 'src/b.ts': [] }, comment: 'lgtm', status: 'reject' } },
      token,
    );

    const { body } = await callPromise;
    const { data } = parseToolResult(body);
    expect(data.status).toBe('Reject');
    expect(data.comment).toBe('lgtm');
    expect(data.file_reviews).toEqual({ 'src/b.ts': [] });
  }, 30000);

  it('T-API-SR6 close 会话 → PENDING 批量 CANCELLED(session_closed)', async () => {
    // 新建一个 review 后关闭会话
    const callPromise = callPreviewTool(socket, sessionId, token, 'review', { files: ['src/c.ts'] }, 8000).catch(() => null);
    let reviewId = '';
    for (let i = 0; i < 20 && !reviewId; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const res = await gqlRequest(SESSION_REVIEWS, { status: 'PENDING', sessionId }, token);
      const list = (await res.json()).data.sessionReviews as Array<Record<string, any>>;
      if (list.length > 0) reviewId = list[0].id;
    }
    expect(reviewId).toBeTruthy();

    const closeRes = await gqlRequest(
      'mutation Close($id: ID!) { closeSession(id: $id) }',
      { id: sessionId },
      token,
    );
    expect((await closeRes.json()).errors).toBeUndefined();

    // PENDING → CANCELLED(session_closed)
    let cancelled: Record<string, any> | null = null;
    for (let i = 0; i < 20 && !cancelled; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const res = await gqlRequest(
        'query R($id: ID!) { sessionReview(id: $id) { id status cancelReason } }',
        { id: reviewId },
        token,
      );
      const row = (await res.json()).data.sessionReview;
      if (row && row.status !== 'PENDING') cancelled = row;
    }
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancelReason: 'session_closed' });
    await callPromise;
  }, 40000);

  it('T-API-SR5 homeOverview.sessionReviews 聚合（PENDING 在前）', async () => {
    const res = await gqlRequest(HOME_SESSION_REVIEWS, undefined, token);
    const json = await res.json();
    const reviews = json.data.homeOverview.sessionReviews as Array<Record<string, any>>;
    expect(Array.isArray(reviews)).toBe(true);
    if (reviews.length >= 2) {
      const firstPendingIndex = reviews.findIndex((review) => review.status === 'PENDING');
      const firstResolvedIndex = reviews.findIndex((review) => review.status !== 'PENDING');
      if (firstPendingIndex >= 0 && firstResolvedIndex >= 0) {
        expect(firstPendingIndex).toBeLessThan(firstResolvedIndex);
      }
    }
  });
});

/**
 * T-API-SR7~15：Review 查询口径增量（契约 §3.2）。
 *
 * - 造数：单条创建（PENDING / requested SSE）走 MCP relay（与线上同源）；批量上限
 *   （SR11 55 条）与本套件无关的终态补齐走直插 `sessionreviews`（需 `MONGODB_URI`）。
 * - 串行纪律：同一文件内按用例顺序共享 primary session 的 3 条初始 PENDING。
 */
const REVIEWS_EXT = `
  query SessionReviewsExt($status: SessionReviewStatus, $statuses: [SessionReviewStatus!], $sessionId: ID) {
    sessionReviews(status: $status, statuses: $statuses, sessionId: $sessionId) {
      id sessionId sessionTitle files status cancelReason createdAt resolvedAt
    }
  }
`;

const SESSION_REVIEW_DETAIL = `
  query SessionReviewDetail($id: ID!) {
    sessionReview(id: $id) { id sessionId sessionTitle files status cancelReason }
  }
`;

const SESSION_TITLE = `query SessionTitle($id: ID!) { session(id: $id) { id title } }`;

const TERMINAL_STATUSES = ['APPROVED', 'REJECTED', 'COMMENTED', 'CANCELLED'] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function gqlJson(
  query: string,
  variables: Record<string, unknown> | undefined,
  token: string,
  workspaceId?: string,
): Promise<any> {
  const res = await gqlRequest(query, variables, token, workspaceId);
  return res.json();
}

/** agent-api 内部管理端点（团队租户/成员），Bearer INTERNAL_API_TOKEN。 */
async function internalApi(
  path: string,
  method: 'POST' | 'DELETE',
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const internalToken = process.env.INTERNAL_API_TOKEN;
  if (!internalToken) throw new Error('INTERNAL_API_TOKEN is required for T-API-SR16');
  const res = await fetch(`${AGENT_API_BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${internalToken}`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 保留原始文本便于排查
  }
  return { status: res.status, body: parsed };
}

async function createSession(
  socket: ClientSocket,
  controllerId: string,
  workspaceId: string,
  token: string,
): Promise<string> {
  const startEvent = waitForEvent<Record<string, any>>(socket, 'acp:start');
  const json = await gqlJson(CREATE_SESSION, {
    input: { controllerId, workspaceId, acpServerType: 'opencode', mcpServerIds: [] },
  }, token);
  if (!json.data?.createSession?.session?.id) {
    throw new Error(`createSession failed: ${JSON.stringify(json.errors ?? json)}`);
  }
  const sessionId = json.data.createSession.session.id as string;
  await awaitAcpStart(socket, startEvent, sessionId);
  return sessionId;
}

/** 触发 MCP review 创建（同步长等待，本套件不等回执）。 */
function triggerReview(
  socket: ClientSocket,
  sessionId: string,
  token: string,
  files: string[],
  summary: string,
): void {
  void callPreviewTool(socket, sessionId, token, 'review', { files, summary }, 1500).catch(() => null);
}

async function listReviews(
  token: string,
  variables: { status?: string; statuses?: string[]; sessionId?: string },
  workspaceId?: string,
): Promise<Array<Record<string, any>>> {
  const json = await gqlJson(REVIEWS_EXT, variables, token, workspaceId);
  if (json.errors) throw new Error(`sessionReviews failed: ${JSON.stringify(json.errors)}`);
  return json.data.sessionReviews as Array<Record<string, any>>;
}

async function waitForReviewByFile(
  token: string,
  sessionId: string,
  file: string,
  timeoutMs = 15_000,
): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(400);
    const list = await listReviews(token, { statuses: ['PENDING'], sessionId });
    const hit = list.find((review) => (review.files as string[]).includes(file));
    if (hit) return hit;
  }
  throw new Error(`review for ${file} not created within ${timeoutMs}ms`);
}

async function submitReview(
  token: string,
  id: string,
  status: 'approve' | 'reject' | 'comment',
  comment = `comment-${status}`,
): Promise<Record<string, any>> {
  const json = await gqlJson(SUBMIT_REVIEW, {
    id,
    input: { fileReviews: {}, comment, status },
  }, token);
  if (json.errors) throw new Error(`submitSessionReview failed: ${JSON.stringify(json.errors)}`);
  return json.data.submitSessionReview as Record<string, any>;
}

async function withDb<T>(fn: (db: mongoose.mongo.Db) => Promise<T>): Promise<T> {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required for T-API-SR11（aspire describe mongodb）');
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  return fn(mongoose.connection.db!);
}

describe('Session Review 查询口径增量 (T-API-SR7~16)', () => {
  let token = '';
  let otherToken = '';
  let username = '';
  let otherUsername = '';
  let userId = '';
  let tenantId = '';
  let controllerId = '';
  let workspaceId = '';
  let sessionId = '';
  let socket: ClientSocket;
  let pendingReviews: Array<Record<string, any>> = [];

  beforeAll(async () => {
    // 用户名规则 2~20：前缀保持短，避免时间戳超长
    const user = await createFrontUser(`rvext-${Date.now()}`);
    token = user.token;
    username = user.username;
    userId = user.userId;
    tenantId = user.tenantId;
    const other = await createFrontUser(`rvexto-${Date.now()}`);
    otherToken = other.token;
    otherUsername = other.username;

    const keyJson = await gqlJson(CREATE_KEY, {
      input: { name: `review-ext-key-${Date.now()}`, type: 'local' },
    }, token);
    const rawKey = keyJson.data.createControllerKey.rawKey as string;

    socket = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      auth: { token: `test-controller-key-${Date.now()}` },
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('socket connect timeout')), 8000);
      socket.on('connect', () => {
        clearTimeout(timer);
        socket.emit('register', {
          key: rawKey,
          hostname: `review-ext-host-${Date.now()}`,
          version: '2.0.0',
        });
      });
      socket.on('connect_error', reject);
      socket.once('registered', (data: { controllerId: string }) => {
        controllerId = data.controllerId;
        resolve(undefined);
      });
    });

    const wsJson = await gqlJson(CREATE_WORKSPACE, {
      input: {
        controllerId,
        path: `/tmp/review-ext-${Date.now()}`,
      },
    }, token);
    if (!wsJson.data?.createWorkspace) {
      throw new Error(`createWorkspace failed: ${JSON.stringify(wsJson.errors ?? wsJson)}`);
    }
    workspaceId = wsJson.data.createWorkspace.id;
    sessionId = await createSession(socket, controllerId, workspaceId, token);

    // 初始 3 条 PENDING（不同文件，互不合并）
    for (const file of ['sr7-a.ts', 'sr7-b.ts', 'sr7-c.ts']) {
      triggerReview(socket, sessionId, token, [file], `pending ${file}`);
    }
    await waitForReviewByFile(token, sessionId, 'sr7-c.ts');
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      pendingReviews = await listReviews(token, { statuses: ['PENDING'], sessionId });
      if (pendingReviews.length >= 3) break;
      await sleep(400);
    }
    expect(pendingReviews.length).toBeGreaterThanOrEqual(3);
  }, 120_000);

  afterAll(async () => {
    socket?.close();
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });

  it('T-API-SR7 statuses:[PENDING] 过滤：仅返回 PENDING、createdAt 倒序、同会话多条逐条返回', async () => {
    const list = await listReviews(token, { statuses: ['PENDING'], sessionId });

    expect(list.length).toBe(3);
    expect(list.every((review) => review.status === 'PENDING')).toBe(true);
    expect(list.map((review) => review.id)).toEqual(
      [...list]
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .map((review) => review.id),
    );
    expect(new Set(list.map((review) => review.files[0])).size).toBe(3);
  });

  it('T-API-SR8 statuses 四态终态：PENDING 不出现、resolvedAt 倒序、四态可区分', async () => {
    const byFile = new Map(pendingReviews.map((review) => [review.files[0], review]));
    await submitReview(token, byFile.get('sr7-a.ts')!.id, 'approve');
    await submitReview(token, byFile.get('sr7-b.ts')!.id, 'reject');
    await submitReview(token, byFile.get('sr7-c.ts')!.id, 'comment');

    // CANCELLED：新会话创建 review 后关闭会话（session_closed）
    const cancelledSession = await createSession(socket, controllerId, workspaceId, token);
    triggerReview(socket, cancelledSession, token, ['sr8-cancelled.ts'], 'to cancel');
    const cancelledReview = await waitForReviewByFile(token, cancelledSession, 'sr8-cancelled.ts');
    const closeRes = await gqlRequest(
      'mutation Close($id: ID!) { closeSession(id: $id) }',
      { id: cancelledSession },
      token,
    );
    expect((await closeRes.json()).errors).toBeUndefined();

    let cancelled: Record<string, any> | undefined;
    for (let i = 0; i < 20 && !cancelled; i += 1) {
      await sleep(300);
      const detail = await gqlJson(SESSION_REVIEW_DETAIL, { id: cancelledReview.id }, token);
      if (detail.data.sessionReview?.status === 'CANCELLED') cancelled = detail.data.sessionReview;
    }
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancelReason: 'session_closed' });

    const terminals = await listReviews(token, {
      statuses: TERMINAL_STATUSES as unknown as string[],
      sessionId,
    });
    expect(terminals.some((review) => review.status === 'PENDING')).toBe(false);
    expect(new Set(terminals.map((review) => review.status))).toEqual(
      new Set(['APPROVED', 'REJECTED', 'COMMENTED']),
    );
    expect(terminals.map((review) => review.resolvedAt)).toEqual(
      [...terminals]
        .sort((a, b) => String(b.resolvedAt ?? '').localeCompare(String(a.resolvedAt ?? '')))
        .map((review) => review.resolvedAt),
    );

    const cancelledList = await listReviews(token, {
      statuses: ['CANCELLED'],
      sessionId: cancelledSession,
    });
    expect(cancelledList).toHaveLength(1);
    expect(cancelledList[0]).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'session_closed',
    });

    // 四态齐备可区分：不限会话时 APPROVED / REJECTED / COMMENTED / CANCELLED 同时返回，
    // 且统一按 resolvedAt 倒序（CANCELLED 同口径）。
    const allTerminals = await listReviews(token, {
      statuses: TERMINAL_STATUSES as unknown as string[],
    });
    expect(new Set(allTerminals.map((review) => review.status))).toEqual(
      new Set(TERMINAL_STATUSES),
    );
    expect(allTerminals.map((review) => review.resolvedAt)).toEqual(
      [...allTerminals]
        .sort((a, b) => String(b.resolvedAt ?? '').localeCompare(String(a.resolvedAt ?? '')))
        .map((review) => review.resolvedAt),
    );
  }, 60_000);

  it('T-API-SR9 status+statuses 互斥逐字报错；statuses:[] 等价无过滤', async () => {
    const conflict = await gqlJson(REVIEWS_EXT, {
      status: 'PENDING',
      statuses: ['APPROVED'],
      sessionId,
    }, token);
    expect(conflict.errors?.[0]?.message).toBe('Provide either status or statuses, not both');
    expect(conflict.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');

    const noArg = await listReviews(token, { sessionId });
    const empty = await listReviews(token, { statuses: [], sessionId });
    expect(empty.map((review) => review.id)).toEqual(noArg.map((review) => review.id));
  });

  it('T-API-SR10 sessionTitle：列表 / 详情 / homeOverview 统一补齐，会话删除后为 null', async () => {
    const titleJson = await gqlJson(SESSION_TITLE, { id: sessionId }, token);
    const expectedTitle = titleJson.data.session.title as string | null;

    const list = await listReviews(token, { statuses: TERMINAL_STATUSES as unknown as string[], sessionId });
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((review) => review.sessionTitle === expectedTitle)).toBe(true);

    const detail = await gqlJson(SESSION_REVIEW_DETAIL, { id: list[0].id }, token);
    expect(detail.data.sessionReview.sessionTitle).toBe(expectedTitle);

    const home = await gqlJson(HOME_SESSION_REVIEWS, undefined, token);
    const homeRow = (home.data.homeOverview.sessionReviews as Array<Record<string, any>>)
      .find((review) => review.id === list[0].id);
    expect(homeRow?.sessionTitle).toBe(expectedTitle);

    // 会话已删除 → null（直接删除 session 行，保留 review 文档）
    const orphanSession = await createSession(socket, controllerId, workspaceId, token);
    triggerReview(socket, orphanSession, token, ['sr10-orphan.ts'], 'orphan');
    const orphanReview = await waitForReviewByFile(token, orphanSession, 'sr10-orphan.ts');
    await withDb(async (db) => {
      await db.collection('sessions').deleteOne({ _id: new mongoose.Types.ObjectId(orphanSession) });
    });
    const orphanDetail = await gqlJson(SESSION_REVIEW_DETAIL, { id: orphanReview.id }, token);
    expect(orphanDetail.data.sessionReview).toMatchObject({ id: orphanReview.id, sessionTitle: null });
  }, 60_000);

  it('T-API-SR11 上限口径：statuses 过滤 50、无过滤 20 且 PENDING 在前', async () => {
    await withDb(async (db) => {
      const now = Date.now();
      const docs = Array.from({ length: 55 }, (_, index) => ({
        userId: new mongoose.Types.ObjectId(userId),
        tenantId: new mongoose.Types.ObjectId(tenantId),
        sessionId: new mongoose.Types.ObjectId(sessionId),
        controllerId: new mongoose.Types.ObjectId(controllerId),
        files: [{ path: `bulk-${index}.ts`, absPath: `/tmp/bulk-${index}.ts` }],
        status: 'APPROVED',
        createdAt: new Date(now - index * 1000),
        resolvedAt: new Date(now - index * 1000),
      }));
      await db.collection('sessionreviews').insertMany(docs);

      const mixed = Array.from({ length: 25 }, (_, index) => ({
        userId: new mongoose.Types.ObjectId(userId),
        tenantId: new mongoose.Types.ObjectId(tenantId),
        sessionId: new mongoose.Types.ObjectId(sessionId),
        controllerId: new mongoose.Types.ObjectId(controllerId),
        files: [{ path: `mixed-${index}.ts`, absPath: `/tmp/mixed-${index}.ts` }],
        status: index % 2 === 0 ? 'PENDING' : 'REJECTED',
        createdAt: new Date(now + (25 - index) * 1000),
        resolvedAt: index % 2 === 0 ? null : new Date(now + (25 - index) * 1000),
      }));
      await db.collection('sessionreviews').insertMany(mixed);
    });

    const capped = await listReviews(token, {
      statuses: TERMINAL_STATUSES as unknown as string[],
      sessionId,
    });
    expect(capped).toHaveLength(50);

    const plain = await listReviews(token, { sessionId });
    expect(plain).toHaveLength(20);
    expect(plain[0].status).toBe('PENDING');
    const firstResolvedIndex = plain.findIndex((review) => review.status !== 'PENDING');
    if (firstResolvedIndex >= 0) {
      expect(plain.slice(0, firstResolvedIndex).every((review) => review.status === 'PENDING')).toBe(true);
    }
  }, 60_000);

  it('T-API-SR12 归属与隔离：用户 B 列表 []、详情 null，SSE 不跨用户', async () => {
    const otherList = await listReviews(otherToken, {});
    expect(otherList).toEqual([]);
    const otherDetail = await gqlJson(SESSION_REVIEW_DETAIL, { id: pendingReviews[0].id }, otherToken);
    expect(otherDetail.data.sessionReview).toBeNull();

    const ownerStream = await openUserStream(AGENT_API_BASE, token);
    const otherStream = await openUserStream(AGENT_API_BASE, otherToken);
    try {
      triggerReview(socket, sessionId, token, ['sr12-isolation.ts'], 'isolation');
      await ownerStream.next(
        (event) =>
          event.type === 'session_review_requested' &&
          ((event.data?.review as Record<string, any>)?.files as string[] | undefined)?.includes(
            'sr12-isolation.ts',
          ) === true,
        15_000,
      );
      await expect(
        otherStream.next(
          (event) =>
            event.type === 'session_review_requested' &&
            ((event.data?.review as Record<string, any>)?.files as string[] | undefined)?.includes(
              'sr12-isolation.ts',
            ) === true,
          800,
        ),
      ).rejects.toThrow();
    } finally {
      ownerStream.close();
      otherStream.close();
    }
  }, 60_000);

  it(
    'T-API-SR16 同租户跨用户隔离：同团队工作区下 B 看不到也提交不了 A 的 Review',
    async () => {
      // 团队租户 + A/B 双成员（显式带 x-workspace-id 才会进入工作区租户上下文）
      const team = await internalApi('/internal/tenants', 'POST', {
        name: `sr16-team-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      });
      expect(team.status, JSON.stringify(team.body)).toBe(201);
      const teamId = team.body.tenant.id as string;
      const teamGlobalId = team.body.globalWorkspace.id as string;
      for (const member of [username, otherUsername]) {
        const added = await internalApi(`/internal/tenants/${teamId}/members`, 'POST', {
          username: member,
          role: 'admin',
        });
        expect([200, 201], JSON.stringify(added.body)).toContain(added.status);
      }

      // A 的团队租户 Review（存量 MCP 链路形态：userId=A、tenantId=团队租户）
      const reviewId = new mongoose.Types.ObjectId();
      await withDb(async (db) => {
        await db.collection('sessionreviews').insertOne({
          _id: reviewId,
          userId: new mongoose.Types.ObjectId(userId),
          tenantId: new mongoose.Types.ObjectId(teamId),
          sessionId: new mongoose.Types.ObjectId(sessionId),
          controllerId: new mongoose.Types.ObjectId(controllerId),
          files: [{ path: 'sr16-team.ts', absPath: '/tmp/sr16-team.ts' }],
          status: 'PENDING',
          createdAt: new Date(),
        });
      });

      // 正控制：A 在同一团队上下文可见（证明租户上下文生效，非环境问题）
      const aList = await listReviews(token, {}, teamGlobalId);
      expect(aList.some((review) => review.id === String(reviewId))).toBe(true);

      // 同租户成员 B：列表不可见、详情 null、提交被拒（userId 为主键）
      const bList = await listReviews(otherToken, {}, teamGlobalId);
      expect(bList.some((review) => review.id === String(reviewId))).toBe(false);

      const bDetail = await gqlJson(
        SESSION_REVIEW_DETAIL,
        { id: String(reviewId) },
        otherToken,
        teamGlobalId,
      );
      expect(bDetail.data.sessionReview).toBeNull();

      const bSubmit = await gqlJson(
        SUBMIT_REVIEW,
        { id: String(reviewId), input: { fileReviews: {}, status: 'approve', comment: 'hijack' } },
        otherToken,
        teamGlobalId,
      );
      expect(bSubmit.errors?.[0]?.message).toBe('Review not found or already resolved');

      // 归属用户 A 仍可正常提交（未误伤）
      const aSubmit = await gqlJson(
        SUBMIT_REVIEW,
        { id: String(reviewId), input: { fileReviews: {}, status: 'approve', comment: 'ok' } },
        token,
        teamGlobalId,
      );
      expect(aSubmit.data.submitSessionReview.status).toBe('APPROVED');
    },
    60_000,
  );

  it('T-API-SR13 会话关闭：待审查列表不含取消条目、终态可见 CANCELLED、SSE updated 一次', async () => {
    const targetSession = await createSession(socket, controllerId, workspaceId, token);
    triggerReview(socket, targetSession, token, ['sr13-close.ts'], 'close me');
    const review = await waitForReviewByFile(token, targetSession, 'sr13-close.ts');

    const stream = await openUserStream(AGENT_API_BASE, token);
    try {
      const closeRes = await gqlRequest(
        'mutation Close($id: ID!) { closeSession(id: $id) }',
        { id: targetSession },
        token,
      );
      expect((await closeRes.json()).errors).toBeUndefined();

      const event = await stream.next(
        (item) =>
          item.type === 'session_review_updated' &&
          (item.data?.review as Record<string, any>)?.id === review.id &&
          (item.data?.review as Record<string, any>)?.status === 'CANCELLED',
        15_000,
      );
      expect((event.data?.review as Record<string, any>).cancelReason).toBe('session_closed');
    } finally {
      stream.close();
    }

    const pending = await listReviews(token, { statuses: ['PENDING'], sessionId: targetSession });
    expect(pending).toEqual([]);
    const terminal = await listReviews(token, { statuses: ['CANCELLED'], sessionId: targetSession });
    expect(terminal).toHaveLength(1);
  }, 60_000);

  it.skipIf(!process.env.MCP_REVIEW_TIMEOUT_MS)(
    'T-API-SR14 等待超时自动取消（独立轮次 MCP_REVIEW_TIMEOUT_MS）',
    async () => {
      const timeoutSession = await createSession(socket, controllerId, workspaceId, token);
      const start = Date.now();
      const { body } = await callPreviewTool(
        socket,
        timeoutSession,
        token,
        'review',
        { files: ['sr14-timeout.ts'] },
        20_000,
      );
      const { data } = parseToolResult(body);
      expect(data).toEqual({ cancelled: true, reason: 'timeout' });
      expect(Date.now() - start).toBeGreaterThanOrEqual(4_000);

      const list = await listReviews(token, { sessionId: timeoutSession });
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ status: 'CANCELLED', cancelReason: 'timeout' });
      const pending = await listReviews(token, { statuses: ['PENDING'], sessionId: timeoutSession });
      expect(pending).toEqual([]);
    },
    40_000,
  );

  it('T-API-SR15 SSE 事件序列：创建 requested → 提交 updated（仅归属用户）', async () => {
    const streamSession = await createSession(socket, controllerId, workspaceId, token);
    const stream = await openUserStream(AGENT_API_BASE, token);
    try {
      triggerReview(socket, streamSession, token, ['sr15-events.ts'], 'events');
      const requested = await stream.next(
        (item) =>
          item.type === 'session_review_requested' &&
          ((item.data?.review as Record<string, any>)?.files as string[] | undefined)?.includes(
            'sr15-events.ts',
          ) === true,
        15_000,
      );
      const requestedReview = requested.data?.review as Record<string, any>;
      expect(requestedReview).toMatchObject({ sessionId: streamSession, status: 'PENDING' });
      expect(typeof requestedReview.id).toBe('string');
      expect(Array.isArray(requestedReview.files)).toBe(true);

      await submitReview(token, requestedReview.id, 'approve', 'sse ok');
      const updated = await stream.next(
        (item) =>
          item.type === 'session_review_updated' &&
          (item.data?.review as Record<string, any>)?.id === requestedReview.id,
        15_000,
      );
      expect(updated.data?.review).toMatchObject({ id: requestedReview.id, status: 'APPROVED' });
    } finally {
      stream.close();
    }
  }, 60_000);
});
