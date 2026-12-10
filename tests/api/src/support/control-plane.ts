import mongoose from 'mongoose';
import Redis from 'ioredis';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';

/**
 * 平台控制面 MCP（PAT）API 测试基建（#728 api-spec §2.3）。
 *
 * 覆盖：PAT GraphQL 工厂、raw JSON-RPC MCP 客户端（initialize / session 头 / SSE 兼容）、
 * fake controller、Mongo/Redis 直连、限流预置与轮询等待。
 */

export const GRAPHQL_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const AGENT_API_BASE = GRAPHQL_URL.replace(/\/graphql\/?$/, '');
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
export const MONGO_URI = process.env.MONGODB_URI;
export const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
export const HAS_MONGO = Boolean(MONGO_URI);

export const MCP_URL = `${AGENT_API_BASE}/mcp/control-plane`;

export interface GqlResult<T = any> {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

export async function gql<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<GqlResult<T>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extraHeaders ?? {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(variables ? { query, variables } : { query }),
  });
  return (await res.json()) as GqlResult<T>;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor<T>(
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

// ---------------------------------------------------------------------------
// PAT GraphQL
// ---------------------------------------------------------------------------

const CREATE_PAT = `
  mutation CreatePat($input: CreatePersonalAccessTokenInput!) {
    createPersonalAccessToken(input: $input) {
      token { id name tokenPrefix workspaceIds scopes status expiresAt revokedAt lastUsedAt createdAt }
      rawToken
    }
  }
`;
const LIST_PATS = `
  query Pats { personalAccessTokens { id name tokenPrefix workspaceIds scopes status expiresAt revokedAt lastUsedAt createdAt } }
`;
const REVOKE_PAT = `
  mutation RevokePat($id: ID!) {
    revokePersonalAccessToken(id: $id) { id name tokenPrefix workspaceIds scopes status expiresAt revokedAt lastUsedAt createdAt }
  }
`;
const SETTINGS_WITH_PATS = `
  query SettingsPats { settingsOverview { personalAccessTokens { id tokenPrefix status } } }
`;

export interface PatCreateInput {
  name: string;
  workspaceIds: string[];
  scopes: string[];
  expiresAt: string;
}

export interface PatCreateResult {
  id: string;
  rawToken: string;
  tokenPrefix: string;
  scopes: string[];
  workspaceIds: string[];
  expiresAt: string;
  status: string;
}

export async function createPat(
  token: string,
  input: PatCreateInput,
  extraHeaders?: Record<string, string>,
): Promise<PatCreateResult> {
  const res = await gql<{ createPersonalAccessToken: { token: PatCreateResult; rawToken: string } }>(
    CREATE_PAT,
    { input },
    token,
    extraHeaders,
  );
  if (res.errors?.length) throw new Error(`createPersonalAccessToken failed: ${res.errors[0].message}`);
  const payload = res.data!.createPersonalAccessToken;
  return {
    ...payload.token,
    rawToken: payload.rawToken,
  };
}

export async function listPats(
  token: string,
  extraHeaders?: Record<string, string>,
): Promise<Array<Record<string, unknown>>> {
  const res = await gql<{ personalAccessTokens: Array<Record<string, unknown>> }>(
    LIST_PATS,
    undefined,
    token,
    extraHeaders,
  );
  if (res.errors?.length) throw new Error(`personalAccessTokens failed: ${res.errors[0].message}`);
  return res.data!.personalAccessTokens;
}

export async function revokePat(
  token: string,
  id: string,
  extraHeaders?: Record<string, string>,
): Promise<GqlResult<{ revokePersonalAccessToken: Record<string, unknown> }>> {
  return gql(REVOKE_PAT, { id }, token, extraHeaders);
}

export async function settingsPatIds(token: string, extraHeaders?: Record<string, string>): Promise<string[]> {
  const res = await gql<{ settingsOverview: { personalAccessTokens: Array<{ id: string }> } }>(
    SETTINGS_WITH_PATS,
    undefined,
    token,
    extraHeaders,
  );
  if (res.errors?.length) throw new Error(`settingsOverview failed: ${res.errors[0].message}`);
  return res.data!.settingsOverview.personalAccessTokens.map((pat) => pat.id);
}

export function futureIso(days = 30): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

/** 当前用户可访问工作区（默认取第一个全局工作区）。 */
export async function myWorkspaces(
  token: string,
): Promise<Array<{ id: string; name: string; type: string }>> {
  const res = await gql<{ myWorkspaces: Array<{ id: string; name: string; type: string }> }>(
    'query { myWorkspaces { id name type } }',
    undefined,
    token,
  );
  if (res.errors?.length) throw new Error(`myWorkspaces failed: ${res.errors[0].message}`);
  return res.data!.myWorkspaces;
}

export async function personalWorkspaceId(token: string): Promise<string> {
  const workspaces = await myWorkspaces(token);
  const global = workspaces.find((workspace) => workspace.type === 'global');
  if (!global) throw new Error('personal global workspace not found');
  return global.id;
}

async function internalRequest(
  pathName: string,
  method: 'POST' | 'DELETE',
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const token = process.env.INTERNAL_API_TOKEN;
  if (!token) throw new Error('requires INTERNAL_API_TOKEN');
  const res = await fetch(`${AGENT_API_BASE}${pathName}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // keep raw text
  }
  return { status: res.status, body: parsed };
}

export interface TeamWorkspaceFixture {
  tenantId: string;
  globalWorkspaceId: string;
  workspaceId: string;
}

/**
 * 创建 team 租户 + 将用户加为 admin + 创建普通工作区（API-PAT3 / API-MCP35 夹具）。
 * 依赖 `INTERNAL_API_TOKEN`；用户名必须是已存在的前台用户。
 */
export async function createTeamWorkspace(
  userToken: string,
  username: string,
  role: 'admin' | 'developer' = 'admin',
): Promise<TeamWorkspaceFixture> {
  const name = `cp-team-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.slice(0, 60);
  const team = await internalRequest('/internal/tenants', 'POST', { name });
  if (team.status !== 201) {
    throw new Error(`create team failed: ${team.status} ${JSON.stringify(team.body)}`);
  }
  const tenantId = team.body.tenant.id as string;
  const globalWorkspaceId = team.body.globalWorkspace.id as string;
  const added = await internalRequest(`/internal/tenants/${tenantId}/members`, 'POST', {
    username,
    role,
  });
  if (![200, 201].includes(added.status)) {
    throw new Error(`add team member failed: ${added.status} ${JSON.stringify(added.body)}`);
  }
  // 仅 admin 可创建普通工作区；developer 只用于只读全局工作区用例（如 API-MCP30），
  // 此时 workspaceId 回落到团队全局工作区。
  if (role !== 'admin') {
    return { tenantId, globalWorkspaceId, workspaceId: globalWorkspaceId };
  }
  const created = await gql<{ createTenantWorkspace: { id: string } }>(
    'mutation CreateTenantWorkspace($name: String!) { createTenantWorkspace(name: $name) { id } }',
    { name: `cp-ws-${Date.now().toString(36)}` },
    userToken,
    { 'x-workspace-id': globalWorkspaceId },
  );
  if (created.errors?.length) {
    throw new Error(`createTenantWorkspace failed: ${created.errors[0].message}`);
  }
  return { tenantId, globalWorkspaceId, workspaceId: created.data!.createTenantWorkspace.id };
}

/** 直接改写租户成员角色（API-MCP30：先以 admin 造控制器，再降为 developer 验证只读）。 */
export async function setTenantMemberRole(
  tenantId: string,
  userId: string,
  role: 'admin' | 'developer',
): Promise<void> {
  const db = await mongoDb();
  if (!db) throw new Error('setTenantMemberRole requires MONGODB_URI');
  const result = await db.collection('tenantmembers').updateOne(
    {
      tenantId: new mongoose.Types.ObjectId(tenantId),
      userId: new mongoose.Types.ObjectId(userId),
    },
    { $set: { role } },
  );
  if (result.matchedCount === 0) throw new Error('tenant member not found');
}

export async function deleteTenantWorkspace(
  userToken: string,
  workspaceId: string,
  contextWorkspaceId: string,
): Promise<boolean> {
  const res = await gql<{ deleteTenantWorkspace: boolean }>(
    'mutation DeleteTenantWorkspace($id: ID!) { deleteTenantWorkspace(id: $id) }',
    { id: workspaceId },
    userToken,
    { 'x-workspace-id': contextWorkspaceId },
  );
  if (res.errors?.length) {
    throw new Error(`deleteTenantWorkspace failed: ${res.errors[0].message}`);
  }
  return res.data!.deleteTenantWorkspace;
}

// ---------------------------------------------------------------------------
// MCP 客户端（raw JSON-RPC over Streamable HTTP）
// ---------------------------------------------------------------------------

interface RpcResponse {
  jsonrpc: '2.0';
  id?: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

export interface ToolCallResult {
  isError: boolean;
  code?: string;
  message?: string;
  data?: any;
}

export class McpTestClient {
  private sessionId?: string;
  private protocolVersion = '2025-06-18';
  private nextId = 1;

  constructor(private readonly patToken: string) {}

  getSessionId(): string | undefined {
    return this.sessionId;
  }

  private headers(withSession = true): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.patToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (withSession && this.sessionId) {
      headers['Mcp-Session-Id'] = this.sessionId;
      headers['MCP-Protocol-Version'] = this.protocolVersion;
    }
    return headers;
  }

  private async parse(res: Response): Promise<{ body: RpcResponse | null; raw: string }> {
    const raw = await res.text();
    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('text/event-stream')) {
      const dataLine = raw
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line.startsWith('data:'));
      return { body: dataLine ? (JSON.parse(dataLine.slice(5).trim()) as RpcResponse) : null, raw };
    }
    return { body: raw ? (JSON.parse(raw) as RpcResponse) : null, raw };
  }

  async initialize(): Promise<{ sessionId: string; protocolVersion: string; result: RpcResponse['result'] }> {
    const res = await fetch(MCP_URL, {
      method: 'POST',
      headers: this.headers(false),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: this.nextId++,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'zag-api-tests', version: '1.0.0' },
        },
      }),
    });
    const { body } = await this.parse(res);
    if (!res.ok) throw new Error(`initialize failed: HTTP ${res.status}`);
    this.sessionId = res.headers.get('mcp-session-id') ?? undefined;
    this.protocolVersion = String(body?.result?.protocolVersion ?? this.protocolVersion);
    return {
      sessionId: this.sessionId ?? '',
      protocolVersion: this.protocolVersion,
      result: body?.result,
    };
  }

  async notifyInitialized(): Promise<Response> {
    return fetch(MCP_URL, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    });
  }

  async request(method: string, params?: Record<string, unknown>): Promise<{ response: Response; body: RpcResponse | null }> {
    const response = await fetch(MCP_URL, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method, params }),
    });
    const { body } = await this.parse(response);
    return { response, body };
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolCallResult> {
    const { body } = await this.request('tools/call', { name, arguments: args });
    const content = (body?.result as { content?: Array<{ type: string; text?: string }> } | undefined)
      ?.content;
    const text = content?.[0]?.text ?? '';
    let parsed: { code?: string; message?: string } = {};
    try {
      parsed = text ? (JSON.parse(text) as { code?: string; message?: string }) : {};
    } catch {
      parsed = {};
    }
    const isError = Boolean((body?.result as { isError?: boolean } | undefined)?.isError);
    return isError
      ? { isError: true, code: parsed.code, message: parsed.message }
      : { isError: false, data: parsed };
  }

  async deleteSession(): Promise<Response> {
    return fetch(MCP_URL, { method: 'DELETE', headers: this.headers() });
  }

  async getStream(): Promise<Response> {
    return fetch(MCP_URL, { method: 'GET', headers: this.headers() });
  }

  /** 直接以任意 Bearer（或缺失）发起 initialize（鉴权矩阵用例）。 */
  static async rawInitialize(
    authorization: string | null,
    extraHeaders: Record<string, string> = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...extraHeaders,
    };
    if (authorization !== null) headers.Authorization = authorization;
    return fetch(MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'zag-api-tests', version: '1.0.0' },
        },
      }),
    });
  }
}

// ---------------------------------------------------------------------------
// Fake controller
// ---------------------------------------------------------------------------

const CREATE_KEY = `
  mutation CreateKey($input: CreateKeyInput!) { createControllerKey(input: $input) { key { id name } rawKey } }
`;
const CREATE_WORKSPACE = `
  mutation CreateWs($input: CreateWorkspaceInput!) { createWorkspace(input: $input) { id controllerId path } }
`;

export interface FakeController {
  controllerId: string;
  client: ClientSocket;
  messages: Array<{ sessionId: string; message: any }>;
  pendingStarts: Array<{ requestId: string; sessionId?: string }>;
  ackStart(sessionId: string, delayMs?: number): Promise<void>;
  createWorkspace(): Promise<string>;
  stop(): void;
}

export async function createFakeController(
  token: string,
  opts: { hostname?: string; autoAckStart?: boolean; headers?: Record<string, string> } = {},
): Promise<FakeController> {
  const headers = opts.headers ?? {};
  const keyRes = await gql<{ createControllerKey: { rawKey: string } }>(
    CREATE_KEY,
    { input: { name: `cp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type: 'local' } },
    token,
    headers,
  );
  if (keyRes.errors?.length) throw new Error(`createControllerKey failed: ${keyRes.errors[0].message}`);
  const rawKey = keyRes.data!.createControllerKey.rawKey;

  const client = SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
  const registered = new Promise<{ controllerId: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for controller registered')), 10_000);
    client.once('registered', (payload: { controllerId: string }) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
  client.emit('register', {
    key: rawKey,
    hostname: opts.hostname ?? `cp-${Date.now()}`,
    version: '2.0.0',
  });
  const { controllerId } = await registered;

  const messages: Array<{ sessionId: string; message: any }> = [];
  const pendingStarts: Array<{ requestId: string; sessionId?: string }> = [];
  let autoSessionId: string | null = null;

  client.on('acp:message', (payload: { sessionId: string; message: any }) => {
    messages.push(payload);
  });
  client.on('acp:start', async (payload: { requestId: string; sessionId?: string }) => {
    pendingStarts.push(payload);
    if (opts.autoAckStart && autoSessionId) {
      client.emit('acp:start:result', {
        requestId: payload.requestId,
        sessionId: autoSessionId,
        success: true,
        externalSessionId: `ext_${Date.now()}`,
      });
    }
  });

  const fake: FakeController = {
    controllerId,
    client,
    messages,
    pendingStarts,
    async ackStart(sessionId: string, delayMs = 0) {
      // controller-api 下发的 acp:start 携带 sessionId；按目标会话匹配，避免与历史待应答
      // 请求（如 MCP create_session 触发但未 ack 的启动）串台导致假超时。
      const pending =
        [...pendingStarts].reverse().find((entry) => entry.sessionId === sessionId) ??
        (pendingStarts.length === 1 ? pendingStarts[0] : undefined);
      if (!pending) throw new Error(`no pending acp:start for session ${sessionId}`);
      if (delayMs) await sleep(delayMs);
      client.emit('acp:start:result', {
        requestId: pending.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_${Date.now()}`,
      });
    },
    async createWorkspace() {
      const res = await gql<{ createWorkspace: { id: string } }>(
        CREATE_WORKSPACE,
        {
          input: {
            controllerId,
            path: `/tmp/cp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
          },
        },
        token,
        headers,
      );
      if (res.errors?.length) throw new Error(`createWorkspace failed: ${res.errors[0].message}`);
      return res.data!.createWorkspace.id;
    },
    stop() {
      client.disconnect();
    },
  };
  // 供 autoAckStart 使用：MCP 创建后调用 setAutoSession 即可
  (fake as FakeController & { setAutoSession: (id: string) => void }).setAutoSession = (id: string) => {
    autoSessionId = id;
  };
  return fake;
}

/** 切换 fake 的自动 ack 目标会话。 */
export function setAutoSession(fake: FakeController, sessionId: string): void {
  (fake as FakeController & { setAutoSession: (id: string) => void }).setAutoSession(sessionId);
}

// ---------------------------------------------------------------------------
// Mongo / Redis
// ---------------------------------------------------------------------------

export async function mongoDb(): Promise<mongoose.mongo.Db | null> {
  if (!MONGO_URI) return null;
  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(MONGO_URI, { tlsAllowInvalidCertificates: true } as never);
  }
  return mongoose.connection.db!;
}

export async function closeMongo(): Promise<void> {
  if (mongodbConnected()) await mongoose.disconnect();
}

function mongodbConnected(): boolean {
  return mongoose.connection.readyState === 1;
}

let redisClient: Redis | null = null;
export function redis(): Redis {
  if (!redisClient) {
    // 保留默认 enableOfflineQueue：连接建立期间的命令排队，避免首个 seed/clear 调用
    // 命中 "Stream isn't writeable" 的竞态（Aspire 冷启动 / 首连抖动）。
    redisClient = new Redis(REDIS_URL, {
      retryStrategy: () => null,
      lazyConnect: false,
    });
  }
  return redisClient;
}

export async function seedRateLimit(patId: string, count: number): Promise<string> {
  const minute = new Date()
    .toISOString()
    .slice(0, 16)
    .replace(/[-:T]/g, '')
    .slice(0, 12);
  const key = `ratelimit:control-plane-mcp:${patId}:${minute}`;
  const client = redis();
  await client.set(key, String(count), 'EX', 120);
  return key;
}

export async function clearRateLimit(patId: string): Promise<void> {
  const client = redis();
  const keys = await client.keys(`ratelimit:control-plane-mcp:${patId}:*`);
  if (keys.length > 0) await client.del(...keys);
}

/** 关闭测试进程持有的 Redis 连接（afterAll 收尾用，避免跨用例 "Connection is closed"）。 */
export function closeRedis(): void {
  redisClient?.disconnect();
  redisClient = null;
}
