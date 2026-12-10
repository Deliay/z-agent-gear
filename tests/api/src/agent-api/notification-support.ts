/**
 * 统一通知底座 API 集成测试基建（API-NT*）。
 *
 * 仅允许 Aspire 编排（tests/api/AGENTS.md）：服务端口由 `aspire describe` 注入环境变量。
 * - fake Webhook 接收方绑定**固定端口 18080 / 18081**，与 agent-api `WEBHOOK_SSRF_ALLOWLIST`
 *   精确匹配（实现计划 D23）；端口占用时显式失败，不做随机回退。
 * - fake Push 接收方端口可随机（Push endpoint 不经过 SSRF 校验）。
 * - Redis Stream `notification:dispatch` 读取必须用 `XRANGE`/`XREVRANGE`（`readStreamEntries`）；
 *   `watchRedis` 仅用于 Pub/Sub（`session:status`）。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import type { Socket as ClientSocket } from 'socket.io-client';
import { gql, gqlRequest, createFrontUser, connectDb } from './session-experience-support.js';

export { gql, gqlRequest, createFrontUser, connectDb };

export const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const AGENT_API_BASE = AGENT_API_URL.replace(/\/graphql\/?$/, '');
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
export const MONGODB_URI = process.env.MONGODB_URI;
export const REDIS_URL = process.env.REDIS_URL;

export const WEBHOOK_RECEIVER_PORT = 18080;
export const WEBHOOK_REDIRECT_RECEIVER_PORT = 18081;

export interface WebhookReceiverOptions {
  port?: number;
  status?: number;
  delayMs?: number;
  redirectTo?: string;
}

export interface WebhookRequestRecord {
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
  url?: string;
}

export interface WebhookReceiver {
  url: string;
  requests: WebhookRequestRecord[];
  setStatus: (status: number) => void;
  setDelay: (delayMs: number) => void;
  setRedirect: (redirectTo: string | undefined) => void;
  close: () => Promise<void>;
}

/** 固定端口 fake Webhook 接收方（18080 / 18081，与 SSRF 白名单精确匹配） */
export async function startWebhookReceiver(options: WebhookReceiverOptions = {}): Promise<WebhookReceiver> {
  const port = options.port ?? WEBHOOK_RECEIVER_PORT;
  let status = options.status ?? 200;
  let delayMs = options.delayMs ?? 0;
  let redirectTo = options.redirectTo;
  const requests: WebhookRequestRecord[] = [];

  const handler = (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      requests.push({ rawBody: Buffer.concat(chunks), headers: req.headers, url: req.url });
      const respond = () => {
        if (redirectTo) {
          res.writeHead(302, { Location: redirectTo });
          res.end();
          return;
        }
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: status < 300 }));
      };
      if (delayMs > 0) setTimeout(respond, delayMs);
      else respond();
    });
  };

  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    setStatus(next: number) {
      status = next;
    },
    setDelay(next: number) {
      delayMs = next;
    },
    setRedirect(next: string | undefined) {
      redirectTo = next;
    },
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

/** 常量时间比较验签（sha256=<hex>） */
export function verifySignature(secret: string, rawBody: Buffer, header: unknown): boolean {
  if (typeof header !== 'string' || !header.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const actual = header.slice('sha256='.length);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(actual, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export interface PushReceiver {
  url: string;
  port: number;
  requests: Array<{ headers: Record<string, string | string[] | undefined>; bodyBytes: number }>;
  setStatus: (status: number) => void;
  close: () => Promise<void>;
}

/** fake Push 接收方（endpoint 不走 SSRF 校验，端口随机） */
export async function startPushReceiver(options: { status?: number } = {}): Promise<PushReceiver> {
  let status = options.status ?? 201;
  const requests: PushReceiver['requests'] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      requests.push({ headers: req.headers, bodyBytes: Buffer.concat(chunks).byteLength });
      res.writeHead(status);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    setStatus(next: number) {
      status = next;
    },
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

/** 生成合法的 Web Push 订阅密钥（P-256 公钥 + 16 字节 auth） */
export function makePushKeys(): { p256dh: string; auth: string } {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
}

export function makePushSubscription(endpoint: string): {
  endpoint: string;
  keys: { p256dh: string; auth: string };
} {
  return { endpoint, keys: makePushKeys() };
}

// ===== Mongo 直写夹具 =====

async function db(): Promise<mongoose.mongo.Db> {
  if (!MONGODB_URI) throw new Error('MONGODB_URI is required for DB assertions');
  const connection = await connectDb();
  return connection.connection.db!;
}

export function oid(value: string | mongoose.Types.ObjectId): mongoose.Types.ObjectId {
  return typeof value === 'string' ? new mongoose.Types.ObjectId(value) : value;
}

function requireEncryptionKey(): string {
  const key = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!key) throw new Error('CREDENTIAL_ENCRYPTION_KEY is required for webhook fixtures');
  return key;
}

/** 与 agent-api `services/crypto.ts` 同构（AES-256-GCM） */
export function encryptSecret(plaintext: string): { iv: string; ciphertext: string; tag: string } {
  const key = Buffer.from(requireEncryptionKey(), 'hex');
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  let ciphertext = cipher.update(plaintext, 'utf8', 'hex');
  ciphertext += cipher.final('hex');
  return { iv: iv.toString('hex'), ciphertext, tag: cipher.getAuthTag().toString('hex') };
}

export interface SeedTodoInput {
  userId: string;
  tenantId: string;
  type?: 'permission_request' | 'elicitation_request' | 'harness_login_request' | 'workflow_intervention';
  sessionId?: string;
  requestId?: string;
  title?: string;
  description?: string;
  resolution?: string | null;
  expiresAt?: Date;
}

export async function seedTodo(input: SeedTodoInput): Promise<Record<string, unknown>> {
  const database = await db();
  const doc: Record<string, unknown> = {
    _id: new mongoose.Types.ObjectId(),
    userId: oid(input.userId),
    tenantId: oid(input.tenantId),
    type: input.type ?? 'permission_request',
    priority: 'immediate',
    title: input.title ?? 'seed todo',
    description: input.description ?? 'seed description',
    isRead: false,
    resolution: input.resolution ?? null,
    expiresAt: input.expiresAt ?? new Date(Date.now() + 15 * 60 * 1000),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  if (input.type === 'elicitation_request') {
    doc.elicitationData = { requestId: input.requestId ?? `req-${Date.now()}`, sessionId: input.sessionId ? oid(input.sessionId) : undefined };
  } else if (input.type === 'harness_login_request') {
    doc.harnessLoginData = { requestId: input.requestId ?? `req-${Date.now()}`, sessionId: input.sessionId ? oid(input.sessionId) : undefined };
  } else {
    doc.data = { requestId: input.requestId ?? `req-${Date.now()}`, sessionId: input.sessionId ? oid(input.sessionId) : undefined };
  }
  await database.collection('todoitems').insertOne(doc as never);
  return doc;
}

export interface SeedOutboxInput {
  userId: string;
  tenantId: string;
  workspaceId?: string | null;
  eventId: string;
  eventType?: string;
  category: string;
  payload?: Record<string, unknown>;
  status?: 'PENDING' | 'DELIVERED' | 'DEAD_LETTER';
  nextRetryAt?: Date;
  deliveries?: Array<{
    channel: 'WEB_PUSH' | 'WEBHOOK';
    targetId: string;
    status?: string;
    attempts?: number;
  }>;
}

export async function seedOutbox(input: SeedOutboxInput): Promise<Record<string, unknown>> {
  const database = await db();
  const now = new Date();
  const doc = {
    _id: new mongoose.Types.ObjectId(),
    eventId: input.eventId,
    tenantId: oid(input.tenantId),
    workspaceId: input.workspaceId ? oid(input.workspaceId) : null,
    userId: oid(input.userId),
    eventType: input.eventType ?? 'todo.created',
    category: input.category,
    payload:
      input.payload ??
      {
        eventId: input.eventId,
        eventType: input.eventType ?? 'todo.created',
        category: input.category,
        occurredAt: now.toISOString(),
        tenantId: input.tenantId,
        workspaceId: input.workspaceId ?? null,
        userId: input.userId,
        title: 'seed',
        summary: 'seed',
        deepLink: `${AGENT_API_BASE}/sessions/s1`,
        data: { sessionId: null, todoId: null, interactionId: null, reviewId: null },
      },
    status: input.status ?? 'PENDING',
    attempts: 0,
    nextRetryAt: input.nextRetryAt ?? new Date(Date.now() - 1000),
    deliveries: (input.deliveries ?? []).map((delivery) => ({
      channel: delivery.channel,
      targetId: oid(delivery.targetId),
      status: delivery.status ?? 'PENDING',
      attempts: delivery.attempts ?? 0,
      nextRetryAt: new Date(Date.now() - 1000),
    })),
    claimedAt: null,
    claimedBy: null,
    createdAt: now,
    updatedAt: now,
  };
  await database.collection('notificationoutbox').insertOne(doc as never);
  return doc;
}

export async function findTodoByRequestId(
  userId: string,
  requestId: string,
): Promise<Record<string, any> | null> {
  const database = await db();
  return (await database.collection('todoitems').findOne({
    userId: oid(userId),
    $or: [
      { 'data.requestId': requestId },
      { 'elicitationData.requestId': requestId },
      { 'harnessLoginData.requestId': requestId },
    ],
  })) as Record<string, any> | null;
}

export async function readSessionStatusSeq(sessionId: string): Promise<number | null> {
  const database = await db();
  const doc = await database.collection('sessions').findOne({ _id: oid(sessionId) });
  const seq = (doc as { statusSeq?: unknown } | null)?.statusSeq;
  return typeof seq === 'number' ? seq : null;
}

export async function seedSessionInteraction(input: {
  userId: string;
  tenantId: string;
  sessionId?: string;
  interactionId: string;
  status?: string;
  kind?: 'ELICITATION' | 'PERMISSION';
}): Promise<Record<string, unknown>> {
  const database = await db();
  const doc = {
    _id: new mongoose.Types.ObjectId(),
    userId: oid(input.userId),
    tenantId: oid(input.tenantId),
    sessionId: oid(input.sessionId ?? new mongoose.Types.ObjectId().toString()),
    interactionId: input.interactionId,
    kind: input.kind ?? 'ELICITATION',
    status: input.status ?? 'PENDING',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await database.collection('sessioninteractions').insertOne(doc as never);
  return doc;
}

export async function seedReview(input: {
  userId: string;
  tenantId: string;
  sessionId?: string;
  status?: string;
}): Promise<Record<string, unknown>> {
  const database = await db();
  const doc = {
    _id: new mongoose.Types.ObjectId(),
    userId: oid(input.userId),
    tenantId: oid(input.tenantId),
    sessionId: oid(input.sessionId ?? new mongoose.Types.ObjectId().toString()),
    controllerId: new mongoose.Types.ObjectId(),
    files: [{ path: 'src/a.ts', absPath: '/ws/src/a.ts' }],
    status: input.status ?? 'PENDING',
    createdAt: new Date(),
  };
  await database.collection('sessionreviews').insertOne(doc as never);
  return doc;
}

export interface TeamTenantWorkspaceFixture {
  teamTenantId: string;
  globalWorkspaceId: string;
  normalWorkspaceId: string;
}

/**
 * 直插团队租户 + 全局/普通工作区 + 两名成员（admin/developer）。
 * 用于 WORKSPACE 级 Webhook 可见性、只读全局工作区与跨租户偏好隔离断言（API-NT19/26）。
 */
export async function createTeamTenantWorkspace(input: {
  adminUserId: string;
  memberUserId: string;
}): Promise<TeamTenantWorkspaceFixture> {
  const database = await db();
  const teamTenantId = new mongoose.Types.ObjectId();
  const globalWorkspaceId = new mongoose.Types.ObjectId();
  const normalWorkspaceId = new mongoose.Types.ObjectId();
  const now = new Date();
  await database.collection('tenants').insertOne({
    _id: teamTenantId,
    name: `nt-team-${teamTenantId}`,
    type: 'team',
    createdAt: now,
    updatedAt: now,
  } as never);
  await database.collection('workspaces').insertMany([
    {
      _id: globalWorkspaceId,
      tenantId: teamTenantId,
      name: '全局工作区',
      type: 'global',
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: normalWorkspaceId,
      tenantId: teamTenantId,
      name: `nt-ws-${normalWorkspaceId}`,
      type: 'normal',
      createdBy: oid(input.adminUserId),
      createdAt: now,
      updatedAt: now,
    },
  ] as never);
  await database.collection('tenantmembers').insertMany([
    {
      tenantId: teamTenantId,
      userId: oid(input.adminUserId),
      role: 'admin',
      createdBy: 'test',
      createdAt: now,
      updatedAt: now,
    },
    {
      tenantId: teamTenantId,
      userId: oid(input.memberUserId),
      role: 'developer',
      createdBy: 'test',
      createdAt: now,
      updatedAt: now,
    },
  ] as never);
  await database.collection('workspacemembers').insertOne({
    workspaceId: normalWorkspaceId,
    tenantId: teamTenantId,
    userId: oid(input.memberUserId),
    createdAt: now,
    updatedAt: now,
  } as never);
  return {
    teamTenantId: teamTenantId.toString(),
    globalWorkspaceId: globalWorkspaceId.toString(),
    normalWorkspaceId: normalWorkspaceId.toString(),
  };
}

/** 经 controller-api relay 调用平台 MCP 工具（review 会同步长等待，调用方自行 submit/cancel 收敛） */
export async function callMcpTool(
  socket: ClientSocket,
  sessionId: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
  timeoutMs = 20_000,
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
      token,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
  });
}

export async function seedPreferences(input: {
  userId: string;
  tenantId: string;
  categories?: Array<{ category: string; enabled: boolean }>;
  quietHours?: Record<string, unknown>;
  webActiveSuppression?: Record<string, unknown>;
}): Promise<void> {
  const database = await db();
  await database.collection('notificationpreferences').insertOne({
    userId: oid(input.userId),
    tenantId: oid(input.tenantId),
    categories:
      input.categories ??
      [
        'PERMISSION_REQUEST',
        'ELICITATION_REQUEST',
        'HARNESS_LOGIN_REQUEST',
        'WORKFLOW_INTERVENTION',
        'SESSION_COMPLETED',
        'SESSION_FAILED',
        'SESSION_DISCONNECTED',
        'SESSION_REVIEW_REQUESTED',
      ].map((category) => ({ category, enabled: true })),
    quietHours: input.quietHours ?? {
      enabled: false,
      startTime: '22:00',
      endTime: '08:00',
      timezone: 'Asia/Shanghai',
    },
    webActiveSuppression: input.webActiveSuppression ?? { mode: 'OFF', delaySeconds: 60 },
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never);
}

export async function seedWebhook(input: {
  userId: string;
  tenantId: string;
  workspaceId?: string;
  scope?: 'USER' | 'WORKSPACE';
  url: string;
  secret?: string;
  eventCategories?: string[];
  enabled?: boolean;
}): Promise<string> {
  const database = await db();
  const id = new mongoose.Types.ObjectId();
  await database.collection('webhookendpoints').insertOne({
    _id: id,
    scope: input.scope ?? 'USER',
    userId: oid(input.userId),
    workspaceId: input.workspaceId ? oid(input.workspaceId) : null,
    tenantId: oid(input.tenantId),
    name: 'seed webhook',
    url: input.url,
    secretEncrypted: encryptSecret(input.secret ?? 'seed-secret-123'),
    eventCategories: input.eventCategories ?? ['PERMISSION_REQUEST'],
    enabled: input.enabled ?? true,
    lastDeliveryAt: null,
    lastDeliveryStatus: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never);
  return id.toString();
}

export async function seedSubscription(input: {
  userId: string;
  tenantId: string;
  endpoint: string;
  keys?: { p256dh: string; auth: string };
}): Promise<string> {
  const database = await db();
  const id = new mongoose.Types.ObjectId();
  await database.collection('pushsubscriptions').insertOne({
    _id: id,
    endpoint: input.endpoint,
    userId: oid(input.userId),
    tenantId: oid(input.tenantId),
    keys: input.keys ?? makePushKeys(),
    expirationTime: null,
    userAgent: 'api-test',
    lastUsedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never);
  return id.toString();
}

export async function setDue(outboxId: string, options: { deliveryTargetId?: string; msAgo?: number } = {}): Promise<void> {
  const database = await db();
  const due = new Date(Date.now() - (options.msAgo ?? 1000));
  if (options.deliveryTargetId) {
    await database.collection('notificationoutbox').updateOne(
      { _id: oid(outboxId), 'deliveries.targetId': oid(options.deliveryTargetId) },
      { $set: { nextRetryAt: due, 'deliveries.$.nextRetryAt': due } },
    );
    return;
  }
  await database.collection('notificationoutbox').updateOne(
    { _id: oid(outboxId) },
    { $set: { nextRetryAt: due, 'deliveries.$[].nextRetryAt': due } },
  );
}

export async function findOutbox(eventId: string): Promise<Record<string, any> | null> {
  const database = await db();
  return (await database.collection('notificationoutbox').findOne({ eventId })) as Record<string, any> | null;
}

export async function countOutbox(eventId: string): Promise<number> {
  const database = await db();
  return database.collection('notificationoutbox').countDocuments({ eventId });
}

export async function listIndexes(collectionName: string): Promise<Array<Record<string, any>>> {
  const database = await db();
  try {
    return (await database.collection(collectionName).indexes()) as Array<Record<string, any>>;
  } catch (err) {
    if ((err as { code?: number }).code === 26) return [];
    throw err;
  }
}

export async function findPreferences(userId: string, tenantId: string): Promise<Record<string, any> | null> {
  const database = await db();
  return (await database.collection('notificationpreferences').findOne({
    userId: oid(userId),
    tenantId: oid(tenantId),
  })) as Record<string, any> | null;
}

// ===== Redis helpers =====

let redis: Redis | null = null;

export function getTestRedis(): Redis {
  if (!REDIS_URL) throw new Error('REDIS_URL is required for Redis assertions');
  if (!redis) {
    redis = new Redis(REDIS_URL, {
      tls: REDIS_URL.startsWith('rediss://') ? { rejectUnauthorized: false } : undefined,
      maxRetriesPerRequest: 3,
    });
  }
  return redis;
}

export async function closeTestRedis(): Promise<void> {
  if (redis) {
    await redis.quit().catch(() => undefined);
    redis = null;
  }
}

export async function lastStreamId(streamKey = 'notification:dispatch'): Promise<string> {
  const client = getTestRedis();
  const entries = (await client.xrevrange(streamKey, '+', '-', 'COUNT', 1)) as Array<[string, string[]]>;
  return entries[0]?.[0] ?? '0-0';
}

export interface StreamEntry {
  id: string;
  fields: Record<string, string>;
}

/**
 * Redis Stream 专用读取：`XRANGE` 读取 `fromId` 之后的新条目（按 id 过滤旧条目）。
 * 对 Stream key 使用 `SUBSCRIBE` 永远收不到消息——`watchRedis` 仅用于 Pub/Sub（session:status）。
 */
export async function readStreamEntries(
  streamKey = 'notification:dispatch',
  options: { fromId?: string; count?: number; timeoutMs?: number } = {},
): Promise<StreamEntry[]> {
  const fromId = options.fromId ?? '0-0';
  const count = options.count ?? 100;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const client = getTestRedis();
  const deadline = Date.now() + timeoutMs;
  // Stream 不 trim 且可能长期累积：使用服务端排他区间 `(fromId`（Redis ≥ 6.2），
  // 避免「固定 COUNT 截断后本地过滤」在条数超过窗口时漏读目标条目。
  const start = fromId === '0-0' ? '-' : `(${fromId}`;
  while (Date.now() < deadline) {
    const entries = (await client.xrange(streamKey, start, '+', 'COUNT', count)) as Array<[string, string[]]>;
    if (entries.length > 0) {
      return entries.map(([id, fields]) => {
        const mapped: Record<string, string> = {};
        for (let index = 0; index < fields.length; index += 2) {
          mapped[fields[index]!] = fields[index + 1] ?? '';
        }
        return { id, fields: mapped };
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return [];
}

/** 向 Stream 注入唤醒消息（免等待 30s tick） */
export async function wakeWorker(outboxId: string, eventId: string): Promise<void> {
  await getTestRedis().xadd(
    'notification:dispatch',
    '*',
    'outboxId',
    outboxId,
    'eventId',
    eventId,
    '_meta',
    '{}',
  );
}

/** 发布任意 Pub/Sub 消息（仅 session:status 等 Pub/Sub 频道；Stream 用 wakeWorker） */
export async function publishPubSub(channel: string, payload: Record<string, unknown>): Promise<void> {
  await getTestRedis().publish(channel, JSON.stringify(payload));
}

export async function getPresenceKey(userId: string): Promise<{ presence: number; sse: number }> {
  const client = getTestRedis();
  const [presence, sse] = await Promise.all([
    client.exists(`notification:presence:${userId}`),
    client.exists(`notification:sse:${userId}`),
  ]);
  return { presence, sse };
}

export async function presenceTtl(userId: string): Promise<number> {
  return getTestRedis().ttl(`notification:presence:${userId}`);
}

export async function waitFor<T>(
  fn: () => Promise<T | null | undefined | false>,
  timeoutMs = 45_000,
  intervalMs = 250,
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
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`waitFor timeout${lastError ? `: ${String(lastError)}` : ''}`);
}

export async function gqlWithWorkspace<T>(
  query: string,
  variables: Record<string, unknown> | undefined,
  token: string,
  workspaceId: string,
): Promise<T> {
  const res = await fetch(AGENT_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Workspace-Id': workspaceId,
    },
    body: JSON.stringify({ query, variables }),
  });
  const body = (await res.json()) as { data?: T; errors?: Array<{ message: string; extensions?: unknown }> };
  if (body.errors?.length) {
    const error = new Error(body.errors[0]!.message) as Error & { extensions?: unknown };
    error.extensions = body.errors[0]!.extensions;
    throw error;
  }
  return body.data as T;
}
