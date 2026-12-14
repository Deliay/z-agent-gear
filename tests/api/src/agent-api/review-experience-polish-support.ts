/**
 * API-RXP1~18 支撑：Review 背景透传 / 用户取消 / 终态竞争 / 租户隔离夹具。
 *
 * 复用 `session-review.test.ts` 的 fake controller + MCP relay + 用户级 SSE 样板：
 * - 业务状态一律走真实入口（MCP `review` / `submitSessionReview` / `cancelSessionReview` / `closeSession`）；
 * - 直写 `sessionreviews` 仅用于「历史行缺字段」「>20 条上限」「团队租户存量行」这类正常入口成本过高的夹具；
 * - 不另写协议 mock，也不额外引入依赖。
 */
import mongoose from 'mongoose';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import { openUserStream, type UserStream } from '../support/user-stream.js';

export const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const AGENT_API_BASE = AGENT_API_URL.replace(/\/graphql\/?$/, '');
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';

export const CANCEL_CAS_MESSAGE = 'Review not found or already resolved';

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

export const REVIEW_FIELDS = `
  id sessionId sessionTitle files summary status fileReviews comment cancelReason createdAt resolvedAt
`;

export const SESSION_REVIEW = `
  query SessionReview($id: ID!) {
    sessionReview(id: $id) { ${REVIEW_FIELDS} }
  }
`;

export const SESSION_REVIEWS = `
  query SessionReviews($status: SessionReviewStatus, $statuses: [SessionReviewStatus!], $sessionId: ID) {
    sessionReviews(status: $status, statuses: $statuses, sessionId: $sessionId) { ${REVIEW_FIELDS} }
  }
`;

export const HOME_SESSION_REVIEWS = `
  query HomeSessionReviews {
    homeOverview { sessionReviews { id sessionId sessionTitle files summary status cancelReason resolvedAt } }
  }
`;

export const SUBMIT_SESSION_REVIEW = `
  mutation SubmitSessionReview($id: ID!, $input: SubmitSessionReviewInput!) {
    submitSessionReview(id: $id, input: $input) {
      id status fileReviews comment cancelReason resolvedAt
    }
  }
`;

export const CANCEL_SESSION_REVIEW = `
  mutation CancelSessionReview($id: ID!) {
    cancelSessionReview(id: $id) { ${REVIEW_FIELDS} }
  }
`;

export const CLOSE_SESSION = `mutation CloseSession($id: ID!) { closeSession(id: $id) }`;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function gqlRequest(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  workspaceId?: string,
): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify(body) });
}

export async function gqlJson(
  query: string,
  variables: Record<string, unknown> | undefined,
  token: string,
  workspaceId?: string,
): Promise<any> {
  const res = await gqlRequest(query, variables, token, workspaceId);
  return res.json();
}

/** agent-api 内部管理端点（团队租户/成员），Bearer INTERNAL_API_TOKEN。 */
export async function internalApi(
  path: string,
  method: 'POST' | 'DELETE',
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const internalToken = process.env.INTERNAL_API_TOKEN;
  if (!internalToken) {
    throw new Error('INTERNAL_API_TOKEN is required for team-tenant fixtures (API-RXP17~18)');
  }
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

/** 团队租户 + 批量成员（角色默认 admin，复用 T-API-SR16 样板）。 */
export async function createTeamWithMembers(
  usernames: string[],
  role: 'admin' | 'developer' = 'admin',
): Promise<{ teamId: string; teamGlobalId: string }> {
  const team = await internalApi('/internal/tenants', 'POST', {
    name: `rxp-team-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
  });
  if (team.status !== 201) {
    throw new Error(`create team tenant failed: ${team.status} ${JSON.stringify(team.body)}`);
  }
  const teamId = team.body.tenant.id as string;
  const teamGlobalId = team.body.globalWorkspace.id as string;
  for (const username of usernames) {
    const added = await internalApi(`/internal/tenants/${teamId}/members`, 'POST', {
      username,
      role,
    });
    if (![200, 201].includes(added.status)) {
      throw new Error(`add team member ${username} failed: ${added.status} ${JSON.stringify(added.body)}`);
    }
  }
  return { teamId, teamGlobalId };
}

interface WaitForEventOptions {
  timeoutMs?: number;
}

function waitForSocketEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  { timeoutMs = 8000 }: WaitForEventOptions = {},
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

export interface ProjectFixture {
  user: FrontUser;
  controllerId: string;
  workspaceId: string;
  sessionId: string;
  socket: ClientSocket;
  mcpToken: string;
  close: () => void;
}

/**
 * 独立用户 + fake controller + 工作区 + 会话：
 * `createControllerKey` → socket `register` → `createWorkspace` → `createSession` → 回执 `acp:start`。
 */
export async function createProjectFixture(tag: string): Promise<ProjectFixture> {
  const user = await createFrontUser();
  const keyJson = await gqlJson(
    CREATE_KEY,
    { input: { name: `rxp-${tag}-${Date.now()}`, type: 'local' } },
    user.token,
  );
  if (!keyJson.data?.createControllerKey?.rawKey) {
    throw new Error(`createControllerKey failed: ${JSON.stringify(keyJson.errors ?? keyJson)}`);
  }
  const rawKey = keyJson.data.createControllerKey.rawKey as string;

  const socket = SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    auth: { token: `test-controller-key-${Date.now()}-${tag}` },
  });
  const controllerId = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('socket connect timeout')), 8000);
    socket.on('connect', () => {
      clearTimeout(timer);
      socket.emit('register', {
        key: rawKey,
        hostname: `rxp-host-${tag}-${Date.now()}`,
        version: '2.0.0',
      });
    });
    socket.on('connect_error', reject);
    socket.once('registered', (data: { controllerId: string }) => resolve(data.controllerId));
  });

  const wsJson = await gqlJson(
    CREATE_WORKSPACE,
    { input: { controllerId, path: `/tmp/rxp-${tag}-${Date.now()}` } },
    user.token,
  );
  if (!wsJson.data?.createWorkspace?.id) {
    throw new Error(`createWorkspace failed: ${JSON.stringify(wsJson.errors ?? wsJson)}`);
  }
  const workspaceId = wsJson.data.createWorkspace.id as string;

  const startEvent = waitForSocketEvent<Record<string, any>>(socket, 'acp:start');
  const sessionJson = await gqlJson(
    CREATE_SESSION,
    { input: { controllerId, workspaceId, acpServerType: 'opencode', mcpServerIds: [] } },
    user.token,
  );
  if (!sessionJson.data?.createSession?.session?.id) {
    throw new Error(`createSession failed: ${JSON.stringify(sessionJson.errors ?? sessionJson)}`);
  }
  const sessionId = sessionJson.data.createSession.session.id as string;
  const start = await startEvent;
  const mcpToken = (start.mcpEndpoint?.token as string | undefined) ?? '';
  socket.emit('acp:start:result', {
    requestId: start.requestId,
    sessionId,
    success: true,
    externalSessionId: `ext_rxp_${Date.now()}`,
  });
  await sleep(400);

  return {
    user,
    controllerId,
    workspaceId,
    sessionId,
    socket,
    mcpToken,
    close: () => socket.close(),
  };
}

/** 模拟 agent-controller 经 relay 调平台 preview MCP 工具（review 会同步长等待）。 */
export async function callReviewTool(
  fixture: ProjectFixture,
  args: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<{ httpStatus: number; body: Record<string, any> }> {
  const requestId = `mcpreq_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      fixture.socket.off('mcp:response', onResponse);
      reject(new Error('MCP relay timeout for review'));
    }, timeoutMs);
    const onResponse = (data: { requestId: string; status: number; body: Record<string, any> }) => {
      if (data.requestId !== requestId) return;
      clearTimeout(timer);
      fixture.socket.off('mcp:response', onResponse);
      resolve({ httpStatus: data.status, body: data.body });
    };
    fixture.socket.on('mcp:response', onResponse);
    fixture.socket.emit('mcp:request', {
      requestId,
      sessionId: fixture.sessionId,
      serverName: 'agent-session-preview-tools',
      token: fixture.mcpToken,
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'review', arguments: args },
      },
    });
  });
}

/** 触发 review 创建但不等回执（长等待由 submit/cancel/close 收敛）。 */
export function triggerReview(fixture: ProjectFixture, args: Record<string, unknown>): void {
  void callReviewTool(fixture, args, 2_000).catch(() => null);
}

export function parseToolResult(body: Record<string, any>): { isError: boolean; data: Record<string, any> } {
  const result = body.result;
  if (!result?.content?.[0]?.text) {
    throw new Error(`unexpected MCP tool response: ${JSON.stringify(body)}`);
  }
  return { isError: Boolean(result.isError), data: JSON.parse(result.content[0].text) };
}

export async function queryReview(token: string, id: string, workspaceId?: string) {
  const json = await gqlJson(SESSION_REVIEW, { id }, token, workspaceId);
  if (json.errors) throw new Error(`sessionReview failed: ${JSON.stringify(json.errors)}`);
  return json.data.sessionReview as Record<string, any> | null;
}

export async function queryReviews(
  token: string,
  variables: { status?: string; statuses?: string[]; sessionId?: string },
  workspaceId?: string,
): Promise<Array<Record<string, any>>> {
  const json = await gqlJson(SESSION_REVIEWS, variables, token, workspaceId);
  if (json.errors) throw new Error(`sessionReviews failed: ${JSON.stringify(json.errors)}`);
  return json.data.sessionReviews as Array<Record<string, any>>;
}

export async function queryHomeReviews(
  token: string,
  workspaceId?: string,
): Promise<Array<Record<string, any>>> {
  const json = await gqlJson(HOME_SESSION_REVIEWS, undefined, token, workspaceId);
  if (json.errors) throw new Error(`homeOverview failed: ${JSON.stringify(json.errors)}`);
  return json.data.homeOverview.sessionReviews as Array<Record<string, any>>;
}

export async function submitReview(
  token: string,
  id: string,
  status: 'approve' | 'reject' | 'comment',
  comment?: string,
  fileReviews: Record<string, unknown> = {},
  workspaceId?: string,
): Promise<any> {
  return gqlJson(
    SUBMIT_SESSION_REVIEW,
    { id, input: { fileReviews, status, ...(comment === undefined ? {} : { comment }) } },
    token,
    workspaceId,
  );
}

export async function cancelReview(
  token: string,
  id: string,
  workspaceId?: string,
): Promise<any> {
  return gqlJson(CANCEL_SESSION_REVIEW, { id }, token, workspaceId);
}

export async function closeSession(token: string, id: string): Promise<any> {
  return gqlJson(CLOSE_SESSION, { id }, token);
}

/** 轮询直到 predicate 成立；超时抛错（不使用固定 sleep 替代等待）。 */
export async function waitForReview<T>(
  fn: () => Promise<T | null | undefined>,
  timeoutMs = 15_000,
  label = 'review',
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(300);
  }
  throw new Error(
    `timeout waiting for ${label}${lastError ? `: ${(lastError as Error).message}` : ''}`,
  );
}

export async function waitForPendingByFile(
  token: string,
  sessionId: string,
  file: string,
  timeoutMs = 15_000,
): Promise<Record<string, any>> {
  return waitForReview(
    async () => {
      const list = await queryReviews(token, { statuses: ['PENDING'], sessionId });
      return list.find((review) => (review.files as string[]).includes(file));
    },
    timeoutMs,
    `PENDING review for ${file}`,
  );
}

export function hasDb(): boolean {
  return Boolean(process.env.MONGODB_URI);
}

export async function withDb<T>(fn: (db: mongoose.mongo.Db) => Promise<T>): Promise<T> {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required for DB assertions (aspire describe mongodb)');
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  return fn(mongoose.connection.db!);
}

export async function closeDb(): Promise<void> {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
}

export async function readReviewDoc(id: string): Promise<Record<string, any> | null> {
  return withDb(async (db) => {
    const doc = await db
      .collection('sessionreviews')
      .findOne({ _id: new mongoose.Types.ObjectId(id) });
    return doc as unknown as Record<string, any> | null;
  });
}

export interface SeedReviewOverrides {
  _id?: string;
  userId: string;
  tenantId: string;
  sessionId: string;
  controllerId: string;
  files?: Array<{ path: string; absPath: string }>;
  summary?: unknown;
  status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'COMMENTED' | 'CANCELLED';
  fileReviews?: unknown;
  comment?: unknown;
  cancelReason?: string | null;
  createdAt?: Date;
  resolvedAt?: Date | null;
}

/**
 * 直写 `sessionreviews`：仅用于正常入口成本过高的夹具（历史行缺 summary / >20 上限 /
 * 团队租户存量行）。字段语义与 MCP review / cancelSessionReview 落库一致。
 */
export async function seedReviewDoc(overrides: SeedReviewOverrides): Promise<string> {
  const id = overrides._id ? new mongoose.Types.ObjectId(overrides._id) : new mongoose.Types.ObjectId();
  const doc: Record<string, unknown> = {
    _id: id,
    userId: new mongoose.Types.ObjectId(overrides.userId),
    tenantId: new mongoose.Types.ObjectId(overrides.tenantId),
    sessionId: new mongoose.Types.ObjectId(overrides.sessionId),
    controllerId: new mongoose.Types.ObjectId(overrides.controllerId),
    files: overrides.files ?? [{ path: 'seed.ts', absPath: '/tmp/seed.ts' }],
    status: overrides.status ?? 'PENDING',
    createdAt: overrides.createdAt ?? new Date(),
  };
  if (overrides.summary !== undefined) doc.summary = overrides.summary;
  if (overrides.fileReviews !== undefined) doc.fileReviews = overrides.fileReviews;
  if (overrides.comment !== undefined) doc.comment = overrides.comment;
  if (overrides.cancelReason !== undefined) doc.cancelReason = overrides.cancelReason;
  if (overrides.resolvedAt !== undefined) doc.resolvedAt = overrides.resolvedAt;

  await withDb(async (db) => {
    await db.collection('sessionreviews').insertOne(doc);
  });
  return String(id);
}

export async function openStream(token: string): Promise<UserStream> {
  return openUserStream(AGENT_API_BASE, token);
}

/** 判断 MCP 调用是否仍挂起（用于竞争前的前置断言）。 */
export async function isStillPending(promise: Promise<unknown>, waitMs = 200): Promise<boolean> {
  return Promise.race([
    promise.then(() => false).catch(() => false),
    sleep(waitMs).then(() => true),
  ]);
}
