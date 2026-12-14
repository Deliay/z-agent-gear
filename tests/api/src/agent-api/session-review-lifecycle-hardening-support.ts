import mongoose from 'mongoose';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { openUserStream } from '../support/user-stream.js';

/**
 * Review 生命周期健壮性加固 API 集成测试 support（API-RLH1~42）。
 *
 * 复用既有 `tests/api/src/agent-api/session-review.test.ts` 的底座形态：
 * fake controller（socket.io）注册 + `mcp:request`/`mcp:response` relay + 用户 SSE +
 * `createFrontUser` 开户；不另写协议 mock。直写 Mongo 仅用于「过期 createdAt、
 * 历史 cancelReason、会话终态、controllerworkspaces 缺失」等无法走正常入口的变体。
 */

export const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const AGENT_API_BASE = AGENT_API_URL.replace(/\/graphql\/?$/, '');
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
export const SESSION_PREVIEW_SERVER_NAME = 'agent-session-preview-tools';

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor<T>(
  fn: () => Promise<T | null | undefined | false>,
  timeoutMs: number,
  label: string,
  intervalMs = 200,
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
    await sleep(intervalMs);
  }
  throw new Error(
    `waitFor(${label}) timed out after ${timeoutMs}ms${lastError ? `: ${String(lastError)}` : ''}`,
  );
}

export function gqlRequest(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  workspaceId?: string,
): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify(body) });
}

export async function gqlJson(
  query: string,
  variables: Record<string, unknown> | undefined,
  token: string | undefined,
  workspaceId?: string,
): Promise<any> {
  const res = await gqlRequest(query, variables, token, workspaceId);
  return res.json();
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

export const REVIEWS_LIST = `
  query SessionReviews($status: SessionReviewStatus, $sessionId: ID) {
    sessionReviews(status: $status, sessionId: $sessionId) {
      id sessionId files status fileReviews comment cancelReason createdAt resolvedAt
    }
  }
`;

export const REVIEW_DETAIL = `
  query SessionReview($id: ID!) {
    sessionReview(id: $id) {
      id sessionId status fileReviews comment cancelReason createdAt resolvedAt
    }
  }
`;

export const SUBMIT_REVIEW = `
  mutation SubmitSessionReview($id: ID!, $input: SubmitSessionReviewInput!) {
    submitSessionReview(id: $id, input: $input) {
      id status fileReviews comment cancelReason resolvedAt
    }
  }
`;

export const CLOSE_SESSION = `mutation Close($id: ID!) { closeSession(id: $id) }`;
export const CANCEL_GENERATION = `mutation CancelGeneration($sessionId: ID!) { cancelGeneration(sessionId: $sessionId) }`;
export const SESSION_DETAIL = `query Session($id: ID!) { session(id: $id) { id status readOnlyReason } }`;

export function waitForSocketEvent<T = unknown>(
  socket: ClientSocket,
  event: string,
  timeoutMs = 8_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

export interface FakeController {
  socket: ClientSocket;
  controllerId: string;
  cancelledCommands: Array<Record<string, unknown>>;
}

/** 注册 fake controller（本地控制器）；记录 `acp:cancel` 命令与 session→MCP token。 */
export async function createFakeController(
  token: string,
  tag: string,
): Promise<FakeController> {
  const keyJson = await gqlJson(
    CREATE_KEY,
    { input: { name: `${tag}-key-${Date.now()}`, type: 'local' } },
    token,
  );
  const rawKey = keyJson.data?.createControllerKey?.rawKey as string | undefined;
  if (!rawKey) throw new Error(`createControllerKey failed: ${JSON.stringify(keyJson.errors ?? keyJson)}`);

  const socket = SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    auth: { token: `test-controller-key-${Date.now()}-${tag}` },
  });
  const cancelledCommands: Array<Record<string, unknown>> = [];
  // controller-api 对 `acp:cancel` 走 acp-session-manager 专用事件（不是 `session:command` 透传）；
  // 同时保留 session:command 形态，兼容未来直发。
  socket.on('acp:cancel', (payload: Record<string, unknown>) => {
    cancelledCommands.push({ type: 'acp:cancel', ...payload });
  });
  socket.on('session:command', (command: Record<string, unknown>) => {
    if (command?.type === 'acp:cancel') cancelledCommands.push(command);
  });

  const controllerId = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('socket connect timeout')), 8_000);
    socket.on('connect', () => {
      clearTimeout(timer);
      socket.emit('register', {
        key: rawKey,
        hostname: `rlh-host-${tag}-${Date.now()}`,
        version: '2.0.0',
      });
    });
    socket.on('connect_error', reject);
    socket.once('registered', (data: { controllerId: string }) => resolve(data.controllerId));
  });
  return { socket, controllerId, cancelledCommands };
}

export async function createWorkspace(
  token: string,
  controllerId: string,
  pathSuffix: string,
): Promise<string> {
  const json = await gqlJson(
    CREATE_WORKSPACE,
    { input: { controllerId, path: `/tmp/rlh-ws-${pathSuffix}-${Date.now()}` } },
    token,
  );
  const id = json.data?.createWorkspace?.id as string | undefined;
  if (!id) throw new Error(`createWorkspace failed: ${JSON.stringify(json.errors ?? json)}`);
  return id;
}

const mcpTokens = new Map<string, string>();

export function mcpTokenFor(sessionId: string): string {
  return mcpTokens.get(sessionId) ?? '';
}

export async function awaitAcpStart(
  socket: ClientSocket,
  startPromise: Promise<Record<string, any>>,
  sessionId: string,
): Promise<void> {
  const start = await startPromise;
  mcpTokens.set(sessionId, (start.mcpEndpoint?.token as string | undefined) ?? '');
  socket.emit('acp:start:result', {
    requestId: start.requestId,
    sessionId,
    success: true,
    externalSessionId: `ext_rlh_${Date.now()}`,
  });
  await sleep(500);
}

export async function createSession(
  socket: ClientSocket,
  token: string,
  controllerId: string,
  workspaceId: string,
): Promise<string> {
  const startEvent = waitForSocketEvent<Record<string, any>>(socket, 'acp:start');
  const json = await gqlJson(
    CREATE_SESSION,
    { input: { controllerId, workspaceId, acpServerType: 'opencode', mcpServerIds: [] } },
    token,
  );
  const sessionId = json.data?.createSession?.session?.id as string | undefined;
  if (!sessionId) throw new Error(`createSession failed: ${JSON.stringify(json.errors ?? json)}`);
  await awaitAcpStart(socket, startEvent, sessionId);
  return sessionId;
}

export interface ToolCallHandle {
  relayRequestId: string;
  jsonRpcId: number;
  response: Promise<{ httpStatus: number; body: Record<string, any> }>;
}

/**
 * 发起 `tools/call review`：JSON-RPC `id` 可显式指定（取消关联使用它，与 relay requestId 不同）。
 * 返回值在评审终态/取消后 resolve。
 */
export function startPreviewTool(
  socket: ClientSocket,
  sessionId: string,
  token: string,
  args: Record<string, unknown>,
  options: { jsonRpcId?: number; timeoutMs?: number } = {},
): ToolCallHandle {
  const relayRequestId = `mcpreq_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const jsonRpcId = options.jsonRpcId ?? Math.floor(Math.random() * 1_000_000_000) + 1_000;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const response = new Promise<{ httpStatus: number; body: Record<string, any> }>(
    (resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`MCP relay timeout for review (${relayRequestId})`)),
        timeoutMs,
      );
      const onResponse = (data: { requestId: string; status: number; body: Record<string, any> }) => {
        if (data.requestId !== relayRequestId) return;
        clearTimeout(timer);
        socket.off('mcp:response', onResponse);
        resolve({ httpStatus: data.status, body: data.body });
      };
      socket.on('mcp:response', onResponse);
      socket.emit('mcp:request', {
        requestId: relayRequestId,
        sessionId,
        serverName: SESSION_PREVIEW_SERVER_NAME,
        token: mcpTokenFor(sessionId) || token,
        body: {
          jsonrpc: '2.0',
          id: jsonRpcId,
          method: 'tools/call',
          params: { name: 'review', arguments: args },
        },
      });
    },
  );
  return { relayRequestId, jsonRpcId, response };
}

export function sendMcpNotification(
  socket: ClientSocket,
  sessionId: string,
  token: string,
  method: string,
  params?: Record<string, unknown>,
): Promise<{ httpStatus: number; body: Record<string, any> | undefined }> {
  const relayRequestId = `mcpnotify_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`MCP notification timeout (${relayRequestId})`)),
      8_000,
    );
    const onResponse = (data: {
      requestId: string;
      status: number;
      body: Record<string, any> | undefined;
    }) => {
      if (data.requestId !== relayRequestId) return;
      clearTimeout(timer);
      socket.off('mcp:response', onResponse);
      resolve({ httpStatus: data.status, body: data.body });
    };
    socket.on('mcp:response', onResponse);
    socket.emit('mcp:request', {
      requestId: relayRequestId,
      sessionId,
      serverName: SESSION_PREVIEW_SERVER_NAME,
      token: mcpTokenFor(sessionId) || token,
      body: {
        jsonrpc: '2.0',
        method,
        ...(params ? { params } : {}),
      },
    });
  });
}

export function parseToolResult(body: Record<string, any>): Record<string, any> {
  const text = body?.result?.content?.[0]?.text;
  if (typeof text !== 'string') {
    throw new Error(`unexpected MCP tool response: ${JSON.stringify(body)}`);
  }
  return JSON.parse(text);
}

/**
 * `SessionReview` 契约不暴露创建时的 `summary`（仅 MCP 入参、落库字段），
 * 因此按「发起前已有 id 集合」差集定位本次新建的 PENDING 评审。
 */
export async function listReviewIds(token: string, sessionId: string): Promise<Set<string>> {
  const json = await gqlJson(REVIEWS_LIST, { status: 'PENDING', sessionId }, token);
  if (json.errors) throw new Error(`sessionReviews failed: ${JSON.stringify(json.errors)}`);
  const list = json.data.sessionReviews as Array<{ id: string }>;
  return new Set(list.map((review) => review.id));
}

export async function waitPendingReview(
  token: string,
  sessionId: string,
  marker: string,
  excludeIds: Set<string> = new Set(),
  timeoutMs = 20_000,
): Promise<Record<string, any>> {
  return waitFor(async () => {
    const json = await gqlJson(REVIEWS_LIST, { status: 'PENDING', sessionId }, token);
    if (json.errors) throw new Error(`sessionReviews failed: ${JSON.stringify(json.errors)}`);
    const list = json.data.sessionReviews as Array<Record<string, any>>;
    return list.find((review) => !excludeIds.has(review.id)) ?? null;
  }, timeoutMs, `pending review ${marker}`);
}

export function submitReview(
  token: string,
  id: string,
  input: Record<string, unknown>,
): Promise<any> {
  return gqlJson(SUBMIT_REVIEW, { id, input }, token);
}

export function closeSession(token: string, id: string): Promise<any> {
  return gqlJson(CLOSE_SESSION, { id }, token);
}

export function cancelGeneration(token: string, sessionId: string): Promise<any> {
  return gqlJson(CANCEL_GENERATION, { sessionId }, token);
}

export function readReview(token: string, id: string): Promise<any> {
  return gqlJson(REVIEW_DETAIL, { id }, token);
}

export { openUserStream };

export function withDb<T>(fn: (db: mongoose.mongo.Db) => Promise<T>): Promise<T> {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required（aspire describe mongodb）');
  return (async () => {
    if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
    return fn(mongoose.connection.db!);
  })();
}

export interface SeedReviewInput {
  userId: string;
  tenantId: string;
  sessionId: string;
  controllerId: string;
  marker: string;
  createdAt?: Date;
  status?: string;
  cancelReason?: string | null;
  resolvedAt?: Date | null;
}

export async function seedPendingReview(input: SeedReviewInput): Promise<string> {
  return withDb(async (db) => {
    const _id = new mongoose.Types.ObjectId();
    await db.collection('sessionreviews').insertOne({
      _id,
      userId: new mongoose.Types.ObjectId(input.userId),
      tenantId: new mongoose.Types.ObjectId(input.tenantId),
      sessionId: new mongoose.Types.ObjectId(input.sessionId),
      controllerId: new mongoose.Types.ObjectId(input.controllerId),
      files: [{ path: `${input.marker}.ts`, absPath: `/tmp/${input.marker}.ts` }],
      summary: input.marker,
      status: input.status ?? 'PENDING',
      createdAt: input.createdAt ?? new Date(),
      resolvedAt: input.resolvedAt ?? null,
      ...(input.cancelReason ? { cancelReason: input.cancelReason } : {}),
    });
    return String(_id);
  });
}

export async function readReviewDoc(id: string): Promise<Record<string, any> | null> {
  return withDb((db) =>
    db.collection('sessionreviews').findOne({ _id: new mongoose.Types.ObjectId(id) }),
  );
}

export async function countReviews(filter: Record<string, unknown>): Promise<number> {
  return withDb((db) => db.collection('sessionreviews').countDocuments(filter));
}

export async function readSessionDoc(sessionId: string): Promise<Record<string, any> | null> {
  return withDb((db) =>
    db.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) }),
  );
}

/** 模拟工作区缺失：直接删除会话 `controllerWorkspaceId` 对应的 controllerworkspaces 文档。 */
export async function deleteControllerWorkspaceDoc(sessionId: string): Promise<string> {
  const session = await readSessionDoc(sessionId);
  const workspaceId = session?.controllerWorkspaceId;
  if (!workspaceId) throw new Error(`session ${sessionId} has no controllerWorkspaceId`);
  await withDb((db) =>
    db.collection('controllerworkspaces').deleteOne({ _id: workspaceId }),
  );
  return String(workspaceId);
}

export async function deleteReviewsByMarker(marker: string): Promise<void> {
  await withDb((db) => db.collection('sessionreviews').deleteMany({ summary: marker }));
}
