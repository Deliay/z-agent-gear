import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { expect } from 'vitest';
import { createFrontUser } from '../support/front-users.js';
import { openUserStream, type UserStream, type UserStreamEvent } from '../support/user-stream.js';

/**
 * API-MHA1~11 支撑：Markdown / HTML 批注精度（#767）消费面回归契约夹具与 helper。
 *
 * 本需求后端零改动（零 schema / 零模型 / 零校验 / 零迁移），复刻
 * `session-review.test.ts` / `review-draft-persistence-support.ts` 的 fake controller +
 * MCP relay + 用户级 SSE 范式：
 * - 业务状态一律走真实入口（MCP `review` 创建 / `submitSessionReview` 提交 / `sessionFileContent` 读取）；
 * - MCP relay 的 token 必须用 `acp:start` 下发的 `mcpEndpoint.token`（不能用用户 JWT）；
 * - `sessionFileContent` 需 fake controller 显式应答 `fs:read-file` → `fs:read-file:result`。
 */

export const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const AGENT_API_BASE = AGENT_API_URL.replace(/\/graphql\/?$/, '');
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
export const REVIEW_MCP_SERVER = 'agent-session-preview-tools';

export interface GqlError {
  message: string;
  extensions?: { code?: string; [key: string]: unknown };
}

export interface GqlResponse<T = Record<string, any>> {
  status: number;
  json: { data?: T; errors?: GqlError[] };
}

/** POST `${API_URL}`，保留逐字 `errors[0].message` 与 `extensions.code`。 */
export async function gql(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  workspaceId?: string,
): Promise<GqlResponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  const res = await fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as GqlResponse['json'] };
}

export const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) { key { id name } rawKey }
  }
`;

export const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id controllerId path }
  }
`;

export const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id status } }
  }
`;

const REVIEW_FIELDS = 'id sessionId files summary status fileReviews comment cancelReason createdAt resolvedAt';

export const SESSION_REVIEW_DETAIL = `
  query SessionReviewDetail($id: ID!) {
    sessionReview(id: $id) {
      ${REVIEW_FIELDS}
    }
  }
`;

export const SESSION_REVIEWS = `
  query SessionReviews(
    $status: SessionReviewStatus
    $statuses: [SessionReviewStatus!]
    $sessionId: ID
  ) {
    sessionReviews(status: $status, statuses: $statuses, sessionId: $sessionId) {
      ${REVIEW_FIELDS}
    }
  }
`;

export const SUBMIT_REVIEW = `
  mutation SubmitSessionReview($id: ID!, $input: SubmitSessionReviewInput!) {
    submitSessionReview(id: $id, input: $input) {
      ${REVIEW_FIELDS}
    }
  }
`;

export const SESSION_FILE_CONTENT = `
  query SessionFileContent($sessionId: ID!, $path: String!) {
    sessionFileContent(sessionId: $sessionId, path: $path) { path content truncated sizeBytes }
  }
`;

/** 每个会话 `acp:start` 下发的 MCP endpoint token（`mcp:request` 鉴权必须用它）。 */
const reviewMcpTokens = new Map<string, string>();

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 开户并登录，返回用户 token；用户名 `prefix-<timestamp>` 需满足 2~20 字符规则。 */
export async function newUserToken(prefix: string): Promise<string> {
  const user = await createFrontUser(`${prefix}-${Date.now()}`);
  return user.token;
}

export function waitForEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  timeoutMs = 8000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timeout waiting for "${event}"`));
    }, timeoutMs);
    const onEvent = (data: T) => {
      clearTimeout(timer);
      resolve(data);
    };
    socket.once(event, onEvent);
  });
}

/** 建立 fake controller socket（transport 与 auth 形态对齐既有 Review 套件）。 */
export function connectFakeControllerSocket(tag = 'mha'): ClientSocket {
  return SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
    auth: { token: `test-controller-key-${Date.now()}-${tag}` },
  });
}

/** 复用既有 `register` 握手，返回 `registered.controllerId`。 */
export async function registerFakeController(
  socket: ClientSocket,
  rawKey: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('connect', onConnect);
      socket.off('connect_error', onConnectError);
      socket.off('registered', onRegistered);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('fake controller register timeout'));
    }, 10_000);
    const onConnect = () => {
      socket.emit('register', {
        key: rawKey,
        hostname: `mha-host-${Date.now()}`,
        version: '2.0.0',
      });
    };
    const onConnectError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onRegistered = (data: { controllerId: string }) => {
      cleanup();
      resolve(data.controllerId);
    };
    socket.on('connect', onConnect);
    socket.on('connect_error', onConnectError);
    socket.once('registered', onRegistered);
    if (socket.connected) onConnect();
  });
}

export interface WorkspaceSessionFixture {
  workspaceId: string;
  workspacePath: string;
  sessionId: string;
}

/**
 * 建工作区 + 会话，等待 `acp:start` 并记录 MCP token，随后回执成功（使 endpoint 收敛 active）。
 */
export async function createWorkspaceAndSession(
  socket: ClientSocket,
  options: { token: string; controllerId: string; workspacePath: string },
): Promise<WorkspaceSessionFixture> {
  const wsRes = await gql(
    CREATE_WORKSPACE,
    { input: { controllerId: options.controllerId, path: options.workspacePath } },
    options.token,
  );
  if (!wsRes.json.data?.createWorkspace?.id) {
    throw new Error(`createWorkspace failed: ${JSON.stringify(wsRes.json.errors ?? wsRes.json)}`);
  }
  const workspaceId = wsRes.json.data.createWorkspace.id as string;

  const startEvent = waitForEvent<Record<string, any>>(socket, 'acp:start', 15_000);
  const sessionRes = await gql(
    CREATE_SESSION,
    {
      input: {
        controllerId: options.controllerId,
        workspaceId,
        acpServerType: 'opencode',
        mcpServerIds: [],
      },
    },
    options.token,
  );
  if (!sessionRes.json.data?.createSession?.session?.id) {
    throw new Error(`createSession failed: ${JSON.stringify(sessionRes.json.errors ?? sessionRes.json)}`);
  }
  const sessionId = sessionRes.json.data.createSession.session.id as string;
  const start = await startEvent;
  reviewMcpTokens.set(sessionId, (start.mcpEndpoint?.token as string | undefined) ?? '');
  socket.emit('acp:start:result', {
    requestId: start.requestId,
    sessionId,
    success: true,
    externalSessionId: `ext_mha_${Date.now()}`,
  });
  await sleep(300);
  return { workspaceId, workspacePath: options.workspacePath, sessionId };
}

/** 模拟 agent-controller 经 relay 调平台 preview MCP 工具（`review` 同步长等待）。 */
export async function callPreviewTool(
  socket: ClientSocket,
  sessionId: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
  timeoutMs = 8000,
): Promise<{ httpStatus: number; body: Record<string, any> }> {
  const requestId = `mcpreq_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve, reject) => {
    const onResponse = (data: { requestId: string; status: number; body: Record<string, any> }) => {
      if (data.requestId !== requestId) return;
      clearTimeout(timer);
      socket.off('mcp:response', onResponse);
      resolve({ httpStatus: data.status, body: data.body });
    };
    const timer = setTimeout(() => {
      socket.off('mcp:response', onResponse);
      reject(new Error(`MCP relay timeout for ${name}`));
    }, timeoutMs);
    socket.on('mcp:response', onResponse);
    socket.emit('mcp:request', {
      requestId,
      sessionId,
      serverName: REVIEW_MCP_SERVER,
      token: reviewMcpTokens.get(sessionId) || token,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
  });
}

export interface ReviewTestContext {
  socket: ClientSocket;
  sessionId: string;
  token: string;
}

let reviewMarkerSeq = 0;

/**
 * 经 MCP `review` 工具创建 PENDING 评审并用 `sessionReviews(status:PENDING, sessionId)` 轮询确认。
 *
 * 每次调用在 summary 末尾附加唯一 marker，仅用于本 helper 精确命中「本次新建」的文档
 * （不依赖前序用例是否残留 PENDING，也不等待同步长等待的 MCP 回执）。
 */
export async function createPendingReview(
  ctx: ReviewTestContext,
  files: string[],
  summary = 'mha-review',
): Promise<Record<string, any>> {
  reviewMarkerSeq += 1;
  const marker = `${summary} [${Date.now()}-${reviewMarkerSeq}-${Math.random().toString(36).slice(2, 6)}]`;
  void callPreviewTool(
    ctx.socket,
    ctx.sessionId,
    ctx.token,
    'review',
    { files, summary: marker },
    1500,
  ).catch(() => null);

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    await sleep(250);
    const res = await gql(
      SESSION_REVIEWS,
      { status: 'PENDING', sessionId: ctx.sessionId },
      ctx.token,
    );
    if (res.json.errors) {
      throw new Error(`sessionReviews failed: ${JSON.stringify(res.json.errors)}`);
    }
    const list = (res.json.data?.sessionReviews ?? []) as Array<Record<string, any>>;
    const hit = list.find((review) => review.summary === marker);
    if (hit) return hit;
  }
  throw new Error(`pending review (${summary}) not created within 15000ms`);
}

export async function submitReview(
  reviewId: string,
  input: {
    fileReviews: Record<string, unknown>;
    comment?: string | null;
    status: 'approve' | 'reject' | 'comment';
  },
  token?: string,
  workspaceId?: string,
): Promise<GqlResponse> {
  return gql(SUBMIT_REVIEW, { id: reviewId, input }, token, workspaceId);
}

export async function fetchReviewDetail(
  reviewId: string,
  token?: string,
  workspaceId?: string,
): Promise<GqlResponse> {
  return gql(SESSION_REVIEW_DETAIL, { id: reviewId }, token, workspaceId);
}

export async function fetchSessionReviews(
  sessionId: string,
  statuses?: string[],
  token?: string,
  workspaceId?: string,
): Promise<GqlResponse> {
  const variables: Record<string, unknown> = { sessionId };
  if (statuses !== undefined) variables.statuses = statuses;
  return gql(SESSION_REVIEWS, variables, token, workspaceId);
}

export interface ReviewStreamHandle {
  stream: UserStream;
  waitForEvent: (
    type: 'session_review_requested' | 'session_review_updated',
    reviewPredicate: (review: Record<string, any>) => boolean,
    timeoutMs?: number,
  ) => Promise<UserStreamEvent>;
  close: () => void;
}

/** 打开用户级 SSE 流，`waitForEvent` 统一同时匹配事件类型与 `data.review.*` 谓词。 */
export async function openReviewStream(token: string): Promise<ReviewStreamHandle> {
  const stream = await openUserStream(AGENT_API_BASE, token);
  return {
    stream,
    waitForEvent(type, reviewPredicate, timeoutMs = 8000) {
      return stream.next((event) => {
        if (event.type !== type) return false;
        const review = event.data?.review;
        if (!review || typeof review !== 'object') return false;
        return reviewPredicate(review as Record<string, any>);
      }, timeoutMs);
    },
    close() {
      stream.close();
    },
  };
}

/**
 * fake controller 应答 `fs:read-file`（会话文件预览 relay）。
 * 键为绝对路径；未命中路径回 `not found`，避免轮询 15s 超时。
 */
export function respondFileReads(
  socket: ClientSocket,
  files: Record<string, string | { content: string; truncated?: boolean }> = {},
): void {
  socket.on('fs:read-file', (data: { requestId: string; path: string }) => {
    const entry = files[data.path];
    if (entry === undefined) {
      socket.emit('fs:read-file:result', {
        requestId: data.requestId,
        success: false,
        error: 'not found',
      });
      return;
    }
    const content = typeof entry === 'string' ? entry : entry.content;
    const truncated = typeof entry === 'string' ? false : (entry.truncated ?? false);
    socket.emit('fs:read-file:result', {
      requestId: data.requestId,
      success: true,
      content,
      truncated,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
    });
  });
}

/** 断言 GraphQL 返回 `BAD_USER_INPUT` 且文案匹配（字符串为包含，正则直接匹配）。 */
export function expectBadUserInput(
  errors: GqlError[] | undefined,
  pattern?: string | RegExp,
): void {
  expect(errors, 'GraphQL errors 必须存在').toBeTruthy();
  expect(errors!.length).toBeGreaterThan(0);
  const first = errors![0]!;
  expect(first.extensions?.code).toBe('BAD_USER_INPUT');
  if (pattern !== undefined) {
    if (typeof pattern === 'string') expect(first.message).toContain(pattern);
    else expect(first.message).toMatch(pattern);
  }
}
