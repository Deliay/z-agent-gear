import { io as SocketIOClient, type Socket } from 'socket.io-client';
import { createServer } from 'node:http';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

// 种子管理员口令不再有公开默认值（问题 4/47）：E2E 直接改写 Mongo 中的口令哈希，
// 因此这里的取值仅是本测试进程自用的随机口令（可用 ADMIN_INITIAL_PASSWORD 覆盖便于排查）。
const RANDOM_ADMIN_PASSWORD = `E2e-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
export const DEFAULT_ADMIN_PASSWORD = process.env.ADMIN_INITIAL_PASSWORD || RANDOM_ADMIN_PASSWORD;

/**
 * 将内置管理员重置为「默认密码 + 首次强制改密」（T-E1 真实首登链路）。
 * 需要 MONGODB_URI（aspire 注入的共享 Mongo）；缺失时返回 false，调用方跳过。
 */
export async function resetAdminToDefaultPassword(): Promise<boolean> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return false;
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  const db = mongoose.connection.db;
  if (!db) return false;
  const passwordHash = await bcrypt.hash(DEFAULT_ADMIN_PASSWORD, 10);
  await db.collection('admin_users').updateOne(
    { username: 'admin' },
    { $set: { passwordHash, mustChangePassword: true } },
    { upsert: true },
  );
  return true;
}

/** 直接把管理员密码设为指定值并解除强制改密（用于测试后恢复）。 */
export async function forceAdminPassword(password: string): Promise<boolean> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return false;
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  const db = mongoose.connection.db;
  if (!db) return false;
  const passwordHash = await bcrypt.hash(password, 10);
  await db.collection('admin_users').updateOne(
    { username: 'admin' },
    { $set: { passwordHash, mustChangePassword: false } },
  );
  return true;
}

const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const ADMIN_API_URL = process.env.ADMIN_API_URL || 'http://localhost:10003/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:4001';

export const ADMIN_TEST_PASSWORD = 'AdminTestPass123';
export const ADMIN_WEB_URL = process.env.ADMIN_WEB_URL || process.env.BASE_URL || 'http://localhost:35273';

export function adminGqlRequest(page: import('@playwright/test').Page, query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return page.request.post(ADMIN_API_URL, { headers, data: body });
}

async function adminLoginWithPassword(page: import('@playwright/test').Page, password: string) {
  const res = await adminGqlRequest(page, `
    mutation AdminLogin($username: String!, $password: String!) {
      adminLogin(username: $username, password: $password) {
        token admin { mustChangePassword }
      }
    }
  `, { username: 'admin', password });
  const body = await res.json();
  return body.data?.adminLogin as { token: string; admin: { mustChangePassword: boolean } } | undefined;
}

/**
 * 归一化管理员密码到 ADMIN_TEST_PASSWORD 并返回可用 token（mustChangePassword=false）。
 * 优先直接尝试使用 ADMIN_TEST_PASSWORD 登录（配合 global-setup 一次性归一化，避免高频 bcrypt.hash 写库）；
 * 仅在凭据失效时（例如 admin-auth 轮换口令后或未走 global-setup）才回落到 Mongo 直写或默认口令改密。
 */
export async function adminLoginApi(page: import('@playwright/test').Page): Promise<string> {
  const fastPayload = await adminLoginWithPassword(page, ADMIN_TEST_PASSWORD);
  if (fastPayload && !fastPayload.admin.mustChangePassword) return fastPayload.token;

  if (await forceAdminPassword(ADMIN_TEST_PASSWORD)) {
    const payload = await adminLoginWithPassword(page, ADMIN_TEST_PASSWORD);
    if (payload && !payload.admin.mustChangePassword) return payload.token;
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    let payload = await adminLoginWithPassword(page, ADMIN_TEST_PASSWORD);
    if (!payload) payload = await adminLoginWithPassword(page, DEFAULT_ADMIN_PASSWORD);
    if (!payload) {
      await page.waitForTimeout(500);
      continue;
    }
    if (!payload.admin.mustChangePassword) return payload.token;

    const changed = await adminGqlRequest(page, `
      mutation ChangeAdminPassword($oldPassword: String!, $newPassword: String!) {
        changeAdminPassword(oldPassword: $oldPassword, newPassword: $newPassword) {
          token admin { mustChangePassword }
        }
      }
    `, { oldPassword: DEFAULT_ADMIN_PASSWORD, newPassword: ADMIN_TEST_PASSWORD }, payload.token);
    const changedBody = await changed.json();
    if (changedBody.data?.changeAdminPassword) return changedBody.data.changeAdminPassword.token;
    await page.waitForTimeout(500);
  }
  throw new Error('adminLoginApi failed to normalize admin credentials');
}

/** 通过 UI 登录管理后台；先经 API 归一化密码，确保落在 /models。 */
export async function adminLoginViaUI(page: import('@playwright/test').Page) {
  await adminLoginApi(page); // 归一化到 admin / ADMIN_TEST_PASSWORD（mustChangePassword=false）
  await page.goto(`${ADMIN_WEB_URL}/login`);
  await page.fill('#username', 'admin');
  await page.fill('#password', ADMIN_TEST_PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForURL('**/models', { timeout: 15000 });
}


export async function gqlRequest(page: import('@playwright/test').Page, query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return page.request.post(API_URL, { headers, data: body });
}

/** 前台账号统一初始密码（开户 / 登录 / UI 登录共用）。 */
export const FRONT_USER_PASSWORD = 'testpass123';

/**
 * 取当前租户可见的第一款容器规格（创建云电脑必填 specId）。
 * 迁移 025 预制的公开规格对全部租户可见。
 */
export async function fetchDefaultCloudSpecId(
  page: import('@playwright/test').Page,
  token: string,
): Promise<string> {
  const response = await gqlRequest(
    page,
    `query { cloudHostSpecs { id name unlimited } }`,
    undefined,
    token,
  );
  const body = (await response.json()) as {
    data?: { cloudHostSpecs?: Array<{ id: string }> };
    errors?: Array<{ message: string }>;
  };
  const id = body.data?.cloudHostSpecs?.[0]?.id;
  if (!id) throw new Error('no visible cloud host spec');
  return id;
}

const INTERNAL_API_TOKEN = process.env.INTERNAL_API_TOKEN || '';
/** agent-api REST 根地址：由 GraphQL 地址去掉 `/graphql` 推导（`POST /internal/users` 开户）。 */
const AGENT_API_BASE = API_URL.replace(/\/graphql\/?$/, '');

export interface FrontUser {
  token: string;
  username: string;
  userId: string;
}

/**
 * 开户走「后台开户」口径（前台注册已硬关闭，无 signup 契约）：
 * 1. 优先 agent-api `POST /internal/users`（Bearer INTERNAL_API_TOKEN，需注入该变量）；
 * 2. 否则经 admin-api GraphQL `adminCreateFrontUser`（需 admin 口令归一化，通常需要 MONGODB_URI）。
 * 创建后用 `login` 换取前台 token。
 */
async function createFrontUserViaInternal(
  page: import('@playwright/test').Page,
  username: string,
  password: string,
): Promise<void> {
  if (!INTERNAL_API_TOKEN) throw new Error('INTERNAL_API_TOKEN not configured');
  const res = await page.request.post(`${AGENT_API_BASE}/internal/users`, {
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${INTERNAL_API_TOKEN}` },
    data: { username, password },
  });
  if (!res.ok()) {
    throw new Error(`POST /internal/users failed (${res.status()}): ${await res.text()}`);
  }
}

const adminTokenCache = new WeakMap<object, Promise<string>>();

/** 同一 page 复用 admin token（开户需高频调用，避免反复登录）。 */
async function ensureAdminToken(page: import('@playwright/test').Page): Promise<string> {
  const cached = adminTokenCache.get(page);
  if (cached) {
    try {
      return await cached;
    } catch {
      adminTokenCache.delete(page);
    }
  }
  const pending = adminLoginApi(page);
  adminTokenCache.set(page, pending);
  return pending;
}

async function createFrontUserViaAdmin(
  page: import('@playwright/test').Page,
  username: string,
  password: string,
): Promise<void> {
  const token = await ensureAdminToken(page);
  const res = await adminGqlRequest(page, `
    mutation AdminCreateFrontUser($username: String!, $password: String!) {
      adminCreateFrontUser(username: $username, password: $password) { id name username }
    }
  `, { username, password }, token);
  const body = await res.json();
  if (body.errors?.length || !body.data?.adminCreateFrontUser) {
    throw new Error(`adminCreateFrontUser failed: ${JSON.stringify(body.errors ?? body)}`);
  }
}

/** 后台开户（不登录）：internal 端点优先，未配置 token 时回落 admin-api GraphQL。 */
export async function provisionFrontUser(
  page: import('@playwright/test').Page,
  options: { username?: string; password?: string; prefix?: string } = {},
): Promise<{ username: string; password: string }> {
  const username = options.username
    ?? `${options.prefix ?? 'eu'}${Date.now().toString(36).slice(-6)}${Math.random().toString(36).slice(2, 4)}`;
  const password = options.password ?? FRONT_USER_PASSWORD;
  const errors: string[] = [];
  if (INTERNAL_API_TOKEN) {
    try {
      await createFrontUserViaInternal(page, username, password);
      return { username, password };
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  try {
    await createFrontUserViaAdmin(page, username, password);
    return { username, password };
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }
  throw new Error(
    `create front user failed: ${errors.join(' | ')}. `
    + '前台已无 signup：请注入 INTERNAL_API_TOKEN（首选，走 POST /internal/users）'
    + '或 MONGODB_URI（回落 admin-api adminCreateFrontUser）以完成开户。',
  );
}

/** 前台登录（GraphQL login，载荷 user { id name tenant }）换取 token。 */
export async function loginFrontUser(
  page: import('@playwright/test').Page,
  username: string,
  password: string = FRONT_USER_PASSWORD,
): Promise<FrontUser> {
  const res = await gqlRequest(page, `
    mutation Login($username: String!, $password: String!) {
      login(username: $username, password: $password) {
        token
        user { id name tenant { id name type memberCount } }
      }
    }
  `, { username, password });
  const body = await res.json();
  const payload = body.data?.login;
  if (!payload) throw new Error(`login failed: ${JSON.stringify(body.errors ?? body)}`);
  return { token: payload.token, username, userId: payload.user.id };
}

/** 后台开户 + 前台登录（注册已关闭，测试造用户唯一入口）。 */
export async function createFrontUser(
  page: import('@playwright/test').Page,
  options: { username?: string; password?: string; prefix?: string } = {},
): Promise<FrontUser> {
  const { username, password } = await provisionFrontUser(page, options);
  return loginFrontUser(page, username, password);
}

/** 兼容别名：语义已切换为「后台开户 + 登录」，签名不变。 */
export const registerUser = createFrontUser;

/** 创建云电脑需先扣 5 credits：直接为前台测试租户准备余额（需 MONGODB_URI）。 */
export async function fundFrontUser(userId: string, username: string, credits = 100): Promise<boolean> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return false;
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  const db = mongoose.connection.db;
  if (!db) return false;
  const now = new Date();
  // 一期 personal 租户 `_id` 复用 userId，计费账户 ownerType=tenant、ownerId=tenantId==userId。
  await db.collection('billingaccounts').updateOne(
    { ownerType: 'tenant', ownerId: userId },
    {
      $set: {
        ownerType: 'tenant',
        ownerId: userId,
        ownerName: username,
        cashBalance: credits * 100,
        giftBalance: 0,
        creditLimit: 0,
        frozenAmount: 0,
        status: 'active',
        insufficientSince: null,
        updatedAt: now,
      },
      $setOnInsert: { invoiceSeq: 0, createdAt: now },
    },
    { upsert: true },
  );
  return true;
}

/** 开户并充值；无 MONGODB_URI 时保持原行为（创建步骤可能因余额不足失败）。 */
export async function registerFundedUser(page: import('@playwright/test').Page) {
  const user = await createFrontUser(page);
  await fundFrontUser(user.userId, user.username);
  return user;
}

export async function createControllerKey(page: import('@playwright/test').Page, token: string): Promise<{ rawKey: string }> {
  const res = await gqlRequest(page, `
    mutation CreateKey($input: CreateKeyInput!) {
      createControllerKey(input: $input) { rawKey key { id } }
    }
  `, { input: { name: `e2e-key-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type: 'local' } }, token);
  const body = await res.json();
  return { rawKey: body.data.createControllerKey.rawKey };
}

export interface FakeController {
  controllerId: string;
  disconnect: () => void;
  socket: Socket;
  /** 收到的 knowledge-bases:scan 请求（供「是否发起扫描」断言） */
  scans: Array<{ requestId: string; path: string }>;
}

/** 可选：项目工作流模板扫描应答 fixture（与 agent-gear 真实回包同形态） */
export interface FakeControllerOptions {
  version?: string;
  workflowTemplates?: Array<{ fileName: string; content?: string; error?: string }>;
  /** 仓库内建知识库扫描结果 fixture（与 agent-gear 真实回包同形态；可变对象便于「重新检测」用例改内容） */
  repoKnowledgeBases?: Record<string, unknown>;
}

/**
 * fake controller 应答 `fs:read-file`（会话文件预览 relay）。
 * `files` 未命中的路径返回失败结果（等价 worker 读不到文件）。
 * 必须在触发 read tool call 之前调用，否则前端 15s 轮询会超时并落到错误态。
 */
export function respondFileReads(
  socket: Socket,
  files: Record<string, string | { content: string; truncated?: boolean }> = {},
): void {
  socket.on('fs:read-file', (data: { requestId: string; path: string }) => {
    const entry = files[data.path];
    if (entry === undefined) {
      socket.emit('fs:read-file:result', { requestId: data.requestId, success: false, error: 'not found' });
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

export function registerController(
  rawKey: string,
  options: FakeControllerOptions = {},
): Promise<FakeController> {
  return new Promise((resolve, reject) => {
    const client = SocketIOClient(CONTROLLER_API_URL, { transports: ['websocket'], reconnection: false, forceNew: true });
    const timer = setTimeout(() => { client.disconnect(); reject(new Error('Timeout')); }, 10000);
    const scans: Array<{ requestId: string; path: string }> = [];

    // Handle acp:check - respond with available ACP servers
    client.on('acp:check', (data: { requestId: string }) => {
      client.emit('acp:check:result', {
        requestId: data.requestId,
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
      });
    });

    // workflow-templates:scan - 项目模板扫描（契约 §3.27/§3.28）
    client.on('workflow-templates:scan', (data: { requestId: string }) => {
      client.emit('workflow-templates:scan:result', {
        requestId: data.requestId,
        success: true,
        templates: options.workflowTemplates ?? [],
        truncated: false,
      });
    });

    // knowledge-bases:scan - 仓库内建知识库扫描（契约 §3.29/§3.30）
    client.on('knowledge-bases:scan', (data: { requestId: string; path: string }) => {
      scans.push(data);
      client.emit('knowledge-bases:scan:result', {
        requestId: data.requestId,
        ...(options.repoKnowledgeBases ?? { success: true, sources: [], truncated: false }),
      });
    });

    // Handle git:worktree:list - 首页聚合查询会按工作区扇出 Worktree 列表，需即时应答避免阻塞首屏
    client.on('git:worktree:list', (data: { requestId: string }) => {
      client.emit('git:worktree:list:result', {
        requestId: data.requestId,
        success: true,
        worktrees: [],
      });
    });

    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve({ controllerId: data.controllerId, disconnect: () => client.disconnect(), socket: client, scans });
    });
    client.once('error', (data: { code: string; message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Failed: ${data.message}`));
    });
    client.emit('register', {
      key: rawKey,
      hostname: 'e2e-host',
      version: options.version ?? '2.0.0',
      homeDir: '/home/fake',
      platform: 'linux',
    });
  });
}

/**
 * 在页面文档加载前注入 EventSource 观测器（必须早于应用创建连接，通常由 loginViaUI 调用）。
 * 仅用于 E2E readiness 判定，不改变应用行为。
 */
export async function installRealtimeProbe(page: import('@playwright/test').Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __zagStreams?: Array<{ url: string; source: EventSource }>;
      EventSource: typeof EventSource;
    };
    if (w.__zagStreams) return;
    w.__zagStreams = [];
    const Original = w.EventSource;
    class ProbedEventSource extends Original {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        w.__zagStreams!.push({ url: String(url), source: this });
      }
    }
    w.EventSource = ProbedEventSource;
  });
}

/** 等待用户级 SSE（/api/user/stream）进入 OPEN；事件类用例 emit 前的就绪条件。 */
export async function waitForUserStream(
  page: import('@playwright/test').Page,
  timeoutMs = 15000,
): Promise<void> {
  await page.waitForFunction(
    () => {
      const streams = (window as unknown as {
        __zagStreams?: Array<{ url: string; source: EventSource }>;
      }).__zagStreams;
      return Boolean(
        streams?.some(
          (entry) => entry.url.includes('/api/user/stream') && entry.source.readyState === 1,
        ),
      );
    },
    undefined,
    { timeout: timeoutMs },
  );
}

/** 等待会话级 SSE（/api/session/:id/stream）进入 OPEN。 */
export async function waitForSessionStream(
  page: import('@playwright/test').Page,
  sessionId: string,
  timeoutMs = 15000,
): Promise<void> {
  await page.waitForFunction(
    (id) => {
      const streams = (window as unknown as {
        __zagStreams?: Array<{ url: string; source: EventSource }>;
      }).__zagStreams;
      return Boolean(
        streams?.some(
          (entry) =>
            entry.url.includes(`/api/session/${id}/stream`) && entry.source.readyState === 1,
        ),
      );
    },
    sessionId,
    { timeout: timeoutMs },
  );
}

/** 可重试的瞬时网络错误（轮询 helper 用；最终仍按 deadline 失败，不吞真实错误）。 */
export function isTransientNetworkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /socket hang up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|net::ERR_/i.test(message);
}

export async function loginViaUI(page: import('@playwright/test').Page, username: string) {
  // 实时通道观测器必须在首次导航前注入
  await installRealtimeProbe(page);
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'testpass123');
  await page.click('button[type="submit"]');
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 10000 });
  // 用户级 SSE 是权限/登录引导等即时事件唯一通道：就绪后再返回，避免用例 emit 早于订阅
  await waitForUserStream(page);
}

export async function createWorkspace(page: import('@playwright/test').Page, controllerId: string, path: string, token: string): Promise<{ id: string }> {
  const res = await gqlRequest(page, `
    mutation CreateWorkspace($input: CreateWorkspaceInput!) {
      createWorkspace(input: $input) { id name path }
    }
  `, { input: { controllerId, path } }, token);
  const body = await res.json();
  return body.data.createWorkspace;
}

export async function createSession(page: import('@playwright/test').Page, controllerId: string, token: string, workspaceId: string): Promise<string> {
  const res = await gqlRequest(page, `
    mutation CreateSession($input: CreateSessionInput!) {
      createSession(input: $input) { session { id } }
    }
  `, { input: { controllerId, acpServerType: 'opencode', workspaceId } }, token);
  const body = await res.json();
  return body.data.createSession.session.id;
}

// ---------------------------------------------------------------------------
// admin 套件：mock LLM 供应商 endpoint（拉取模型列表用）
// ---------------------------------------------------------------------------
export interface MockLlmServer {
  port: number;
  close: () => Promise<void>;
}

const FAKE_OPENAI_MODELS = ['gpt-4o', 'gpt-4o-mini', 'gpt-3.5-turbo'];

export function startMockLlmServer(): Promise<MockLlmServer> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const url = req.url ?? '';
      if ((url === '/v1/models' || url === '/models') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          object: 'list',
          data: FAKE_OPENAI_MODELS.map((id) => ({ id, object: 'model', created: 1715368187, owned_by: 'openai' })),
        }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ port, close: () => new Promise<void>((r) => server.close(() => r())) });
    });
  });
}

export const MOCK_OPENAI_MODELS = FAKE_OPENAI_MODELS;

