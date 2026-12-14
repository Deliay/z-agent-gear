import mongoose from 'mongoose';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { agentApiBaseUrl } from '../support/front-users.js';
import { openUserStream } from '../support/user-stream.js';

/**
 * Review 草稿持久化（#757）API 回归 spec 的夹具与协议 helper。
 *
 * 定位：本需求后端零改动，本套件是「前端新消费面」的回归契约（见
 * `docs/engineering/plan/20261214-feat-review-draft-persistence-api-spec.md`）。
 * 协议 mock 与 helper 复用 `session-review.test.ts` / `tests/e2e/src/helpers.ts` 范式：
 * - fake controller 必须真实回执 `acp:start:result`，否则会话不可评审；
 * - MCP relay 的 token 必须用 `acp:start` 下发的 `mcpEndpoint.token`（不能用用户 JWT）；
 * - `sessionFileContent` 需 fake controller 显式应答 `fs:read-file` → `fs:read-file:result`。
 */

export const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const AGENT_API_BASE = AGENT_API_URL.replace(/\/graphql\/?$/, '');
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';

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

export const SESSION_REVIEWS = `
  query SessionReviews(
    $status: SessionReviewStatus
    $statuses: [SessionReviewStatus!]
    $sessionId: ID
  ) {
    sessionReviews(status: $status, statuses: $statuses, sessionId: $sessionId) {
      id sessionId sessionTitle files status fileReviews comment cancelReason createdAt resolvedAt
    }
  }
`;

export const SESSION_REVIEW_DETAIL = `
  query SessionReviewDetail($id: ID!) {
    sessionReview(id: $id) {
      id sessionId sessionTitle files status fileReviews comment cancelReason createdAt resolvedAt
    }
  }
`;

export const SUBMIT_REVIEW = `
  mutation SubmitSessionReview($id: ID!, $input: SubmitSessionReviewInput!) {
    submitSessionReview(id: $id, input: $input) {
      id sessionId files status fileReviews comment cancelReason createdAt resolvedAt
    }
  }
`;

export const SESSION_FILE_CONTENT = `
  query SessionFileContent($sessionId: ID!, $path: String!) {
    sessionFileContent(sessionId: $sessionId, path: $path) { path content truncated sizeBytes }
  }
`;

export const CLOSE_SESSION = `mutation Close($id: ID!) { closeSession(id: $id) }`;

export const REVIEW_MCP_SERVER = 'agent-session-preview-tools';

/** 每个会话 `acp:start` 下发的 MCP endpoint token（`mcp:request` 鉴权必须用它）。 */
const reviewMcpTokens = new Map<string, string>();

export function waitForEvent<T = unknown>(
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

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 注册 fake controller 并返回 `registered.controllerId`（工作区/会话一律用它）。 */
export async function openFakeController(
  rawKey: string,
): Promise<{ socket: ClientSocket; controllerId: string }> {
  const socket = SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
    auth: { token: `test-controller-key-${Date.now()}` },
  });
  const registered = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fake controller register timeout')), 10_000);
    socket.on('connect', () => {
      socket.emit('register', {
        key: rawKey,
        hostname: `rvdp-host-${Date.now()}`,
        version: '2.0.0',
      });
    });
    socket.on('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    socket.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve(data.controllerId);
    });
  });
  return { socket, controllerId: await registered };
}

/** 创建会话并等待 `acp:start`、记录 MCP token、回执成功（使 endpoint 收敛 active）。 */
export async function startSessionWithRelay(
  socket: ClientSocket,
  controllerId: string,
  workspaceId: string,
  token: string,
): Promise<string> {
  const startEvent = waitForEvent<Record<string, any>>(socket, 'acp:start', 15_000);
  const json = await gql(
    CREATE_SESSION,
    {
      input: {
        controllerId,
        workspaceId,
        acpServerType: 'opencode',
        mcpServerIds: [],
      },
    },
    token,
  );
  if (!json.json.data?.createSession?.session?.id) {
    throw new Error(`createSession failed: ${JSON.stringify(json.json.errors ?? json.json)}`);
  }
  const sessionId = json.json.data.createSession.session.id as string;
  const start = await startEvent;
  reviewMcpTokens.set(sessionId, (start.mcpEndpoint?.token as string | undefined) ?? '');
  socket.emit('acp:start:result', {
    requestId: start.requestId,
    sessionId,
    success: true,
    externalSessionId: `ext_rvdp_${Date.now()}`,
  });
  // 等 endpoint 收敛，避免随后的 MCP relay 命中「未就绪」。
  await sleep(300);
  return sessionId;
}

/** 经 MCP relay 调 `agent-session-preview-tools.review`（同步长等待，返回原始回包）。 */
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
      serverName: REVIEW_MCP_SERVER,
      token: reviewMcpTokens.get(sessionId) || token,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
  });
}

/** 触发 review 创建（同步长等待，本套件不等回执）。 */
export function triggerReview(
  socket: ClientSocket,
  sessionId: string,
  token: string,
  files: string[],
  summary?: string,
): void {
  void callPreviewTool(
    socket,
    sessionId,
    token,
    'review',
    summary ? { files, summary } : { files },
    1500,
  ).catch(() => null);
}

export async function listReviews(
  token: string,
  variables: { status?: string; statuses?: string[]; sessionId?: string },
  workspaceId?: string,
): Promise<Array<Record<string, any>>> {
  const res = await gql(SESSION_REVIEWS, variables, token, workspaceId);
  if (res.json.errors) {
    throw new Error(`sessionReviews failed: ${JSON.stringify(res.json.errors)}`);
  }
  return (res.json.data?.sessionReviews ?? []) as Array<Record<string, any>>;
}

export async function getReviewDetail(
  token: string | undefined,
  id: string,
  workspaceId?: string,
): Promise<GqlResponse> {
  return gql(SESSION_REVIEW_DETAIL, { id }, token, workspaceId);
}

export async function waitForPendingReview(
  token: string,
  sessionId: string,
  file: string,
  timeoutMs = 15_000,
): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(400);
    const list = await listReviews(token, { statuses: ['PENDING'], sessionId });
    const hit = list.find((review) => ((review.files as string[]) ?? []).includes(file));
    if (hit) return hit;
  }
  throw new Error(`review for ${file} not created within ${timeoutMs}ms`);
}

export async function submitReview(
  token: string,
  id: string,
  input: { fileReviews: Record<string, unknown>; comment?: string | null; status: 'approve' | 'reject' | 'comment' },
  workspaceId?: string,
): Promise<GqlResponse> {
  return gql(SUBMIT_REVIEW, { id, input }, token, workspaceId);
}

export async function closeSession(token: string, sessionId: string): Promise<GqlResponse> {
  return gql(CLOSE_SESSION, { id: sessionId }, token);
}

/**
 * fake controller 应答 `fs:read-file`（会话文件预览 relay）。
 * 键为绝对路径；未命中的路径返回失败结果，agent-api 侧落 `not found`。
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

export async function withDb<T>(fn: (db: mongoose.mongo.Db) => Promise<T>): Promise<T> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is required for Review 回归 spec（aspire describe mongodb）');
  }
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  return fn(mongoose.connection.db!);
}

export interface SeedReviewSpec {
  path: string;
  absPath?: string;
  status: string;
  cancelReason?: string | null;
  fileReviews?: Record<string, unknown> | null;
  comment?: string | null;
  createdAt?: Date;
  resolvedAt?: Date | null;
}

/** 直插 `sessionreviews`（造量 / 取消态），仅插入本用例新建用户与会话的数据。 */
export async function seedSessionWithReviews(
  db: mongoose.mongo.Db,
  fixture: {
    userId: string;
    tenantId: string;
    sessionId: string;
    controllerId: string;
    specs: SeedReviewSpec[];
  },
): Promise<string[]> {
  const docs = fixture.specs.map((spec) => ({
    userId: new mongoose.Types.ObjectId(fixture.userId),
    tenantId: new mongoose.Types.ObjectId(fixture.tenantId),
    sessionId: new mongoose.Types.ObjectId(fixture.sessionId),
    controllerId: new mongoose.Types.ObjectId(fixture.controllerId),
    files: [
      {
        path: spec.path,
        absPath: spec.absPath ?? `/tmp/${spec.path}`,
      },
    ],
    status: spec.status,
    ...(spec.cancelReason !== undefined ? { cancelReason: spec.cancelReason } : {}),
    ...(spec.fileReviews !== undefined ? { fileReviews: spec.fileReviews } : {}),
    ...(spec.comment !== undefined ? { comment: spec.comment } : {}),
    createdAt: spec.createdAt ?? new Date(),
    ...(spec.resolvedAt !== undefined ? { resolvedAt: spec.resolvedAt } : {}),
  }));
  const result = await db.collection('sessionreviews').insertMany(docs);
  return Object.values(result.insertedIds).map((id) => String(id));
}

/** agent-api 内部管理端点（团队租户/成员），Bearer INTERNAL_API_TOKEN。 */
export async function internalApi(
  path: string,
  method: 'POST' | 'DELETE',
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const internalToken = process.env.INTERNAL_API_TOKEN;
  if (!internalToken) throw new Error('INTERNAL_API_TOKEN is required for Review 回归 spec');
  const res = await fetch(`${agentApiBaseUrl()}${path}`, {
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

/** 每个用例共享一套服务：D1 等需要断言「未认证」。 */
export { openUserStream };
