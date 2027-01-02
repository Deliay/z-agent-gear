/**
 * Bot 绑定 IM 双向交互闭环 API 集成测试支持（API-IM1~22）。
 *
 * 复用 tests/api 既有前/团队用户、GraphQL、Mongo/Redis 与 fake controller helpers；
 * 仅新增本需求所需的最薄 IM GraphQL 文档封装、自签平台报文、本地 fake 平台 HTTP/WS server 与清理。
 */
import crypto from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  addTeamMember,
  assertRequiredEnv,
  closeMongo,
  closeRedis,
  createFrontUser,
  createTeamWorkspaceFixture,
  createWorkspace,
  getDb,
  getRedis,
  gql,
  gqlError,
  gqlRaw,
  instantiateWorkflow,
  oid,
  registerFakeController,
  rejectNode,
  simpleWorkflowNodes,
  workflowInstantiateInput,
} from './workflow-resource-scope-support.js';
import { listIndexes, wakeWorker, seedOutbox, findOutbox, waitFor } from './notification-support.js';

export {
  addTeamMember,
  assertRequiredEnv,
  closeMongo,
  closeRedis,
  createFrontUser,
  createTeamWorkspaceFixture,
  createWorkspace,
  getDb,
  getRedis,
  gql,
  gqlError,
  gqlRaw,
  instantiateWorkflow,
  oid,
  registerFakeController,
  rejectNode,
  simpleWorkflowNodes,
  workflowInstantiateInput,
  waitFor,
  listIndexes,
  wakeWorker,
  seedOutbox,
  findOutbox,
};

export const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const AGENT_API_BASE = API_URL.replace(/\/graphql\/?$/, '');
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
export const MONGODB_URI = process.env.MONGODB_URI;
export const REDIS_URL = process.env.REDIS_URL;

export const HAS_MONGO = Boolean(MONGODB_URI);
export const HAS_REDIS = Boolean(process.env.REDIS_URL);
export const HAS_CREDENTIAL_KEY = Boolean(process.env.CREDENTIAL_ENCRYPTION_KEY);
export const NEED_DB_CREDENTIAL_KEY = !HAS_MONGO || !HAS_CREDENTIAL_KEY;

const MOCK_ENV_KEYS = [
  'IM_SLACK_API_BASE_URL',
  'IM_FEISHU_API_BASE_URL',
  'IM_QQ_API_BASE_URL',
  'IM_WECHAT_API_BASE_URL',
  'IM_WECOM_API_BASE_URL',
] as const;

export interface ImMockBaseUrls {
  slack: string;
  feishu: string;
  qq: string;
  wechat: string;
  wecom: string;
}

function parseLocalBase(raw: string | undefined): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return null;
    return url;
  } catch {
    return null;
  }
}

export const IM_MOCK_URLS: ImMockBaseUrls | null = (() => {
  const parsed = MOCK_ENV_KEYS.map((key) => parseLocalBase(process.env[key]));
  if (parsed.some((url) => !url)) return null;
  return {
    slack: parsed[0]!.toString().replace(/\/+$/, ''),
    feishu: parsed[1]!.toString().replace(/\/+$/, ''),
    qq: parsed[2]!.toString().replace(/\/+$/, ''),
    wechat: parsed[3]!.toString().replace(/\/+$/, ''),
    wecom: parsed[4]!.toString().replace(/\/+$/, ''),
  };
})();

export const HAS_IM_PLATFORM_MOCK = Boolean(IM_MOCK_URLS);

export const IM_APP_CONNECTION_FIELDS = `
  id platform name mode enabled publicConfig configuredCredentials
  callbackEndpoints { purpose url }
  status lastEventAt lastErrorCode healthUpdatedAt createdByUserId createdAt updatedAt
`;

export const IM_USER_BINDING_FIELDS = `
  id platform appConnectionId appName externalUserId displayName bindMethod status
  credentialSet boundAt lastUsedAt revokedAt
`;

export const BOT_IM_CHANNEL_BINDING_FIELDS = `
  id botId workspaceId appConnectionId platform appName routeType channelId channelName
  enabled redactSensitiveContent lastMessageAt createdByUserId createdAt updatedAt
`;

export const IM_QUERIES = {
  imAppConnections: `query ImAppConnections { imAppConnections { ${IM_APP_CONNECTION_FIELDS} } }`,
  imAppConnection: `query ImAppConnection($id: ID!) { imAppConnection(id: $id) { ${IM_APP_CONNECTION_FIELDS} } }`,
  imBindableApps: `query ImBindableApps { imBindableApps { appConnectionId platform name mode bindMethods } }`,
  imUserBindings: `query ImUserBindings($platform: ImPlatform) { imUserBindings(platform: $platform) { ${IM_USER_BINDING_FIELDS} } }`,
  botImChannelBindings: `query BotImChannelBindings($botId: ID!) { botImChannelBindings(botId: $botId) { ${BOT_IM_CHANNEL_BINDING_FIELDS} } }`,
  wechatQrAuthSession: `query WechatQrAuthSession($qrId: ID!) { wechatQrAuthSession(qrId: $qrId) { qrId status qrContent qrImageDataUrl expiresAt errorCode } }`,
};

export const IM_MUTATIONS = {
  createImAppConnection: `mutation CreateImAppConnection($input: CreateImAppConnectionInput!) { createImAppConnection(input: $input) { ${IM_APP_CONNECTION_FIELDS} } }`,
  updateImAppConnection: `mutation UpdateImAppConnection($id: ID!, $input: UpdateImAppConnectionInput!) { updateImAppConnection(id: $id, input: $input) { ${IM_APP_CONNECTION_FIELDS} } }`,
  deleteImAppConnection: `mutation DeleteImAppConnection($id: ID!) { deleteImAppConnection(id: $id) }`,
  testImAppConnection: `mutation TestImAppConnection($id: ID!, $testUserBindingId: ID) { testImAppConnection(id: $id, testUserBindingId: $testUserBindingId) { success errorCode errorMessage durationMs } }`,
  generateImUserLinkCode: `mutation GenerateImUserLinkCode($appConnectionId: ID!) { generateImUserLinkCode(appConnectionId: $appConnectionId) { code expiresAt instruction platform appConnectionId } }`,
  revokeImUserBinding: `mutation RevokeImUserBinding($id: ID!) { revokeImUserBinding(id: $id) }`,
  startWechatQrAuth: `mutation StartWechatQrAuth($appConnectionId: ID!) { startWechatQrAuth(appConnectionId: $appConnectionId) { qrId status qrContent qrImageDataUrl expiresAt errorCode } }`,
  startImOAuthBinding: `mutation StartImOAuthBinding($appConnectionId: ID!) { startImOAuthBinding(appConnectionId: $appConnectionId) { authorizeUrl expiresAt } }`,
  createBotImChannelBinding: `mutation CreateBotImChannelBinding($botId: ID!, $input: CreateBotImChannelBindingInput!) { createBotImChannelBinding(botId: $botId, input: $input) { ${BOT_IM_CHANNEL_BINDING_FIELDS} } }`,
  updateBotImChannelBinding: `mutation UpdateBotImChannelBinding($id: ID!, $input: UpdateBotImChannelBindingInput!) { updateBotImChannelBinding(id: $id, input: $input) { ${BOT_IM_CHANNEL_BINDING_FIELDS} } }`,
  deleteBotImChannelBinding: `mutation DeleteBotImChannelBinding($id: ID!) { deleteBotImChannelBinding(id: $id) }`,
  testBotImChannelBinding: `mutation TestBotImChannelBinding($id: ID!) { testBotImChannelBinding(id: $id) { success errorCode errorMessage durationMs } }`,
};

export function slackCredentials(extra: Record<string, string> = {}) {
  return [
    { key: 'botToken', secret: `xoxb-${crypto.randomBytes(4).toString('hex')}` },
    { key: 'signingSecret', secret: `sign-${crypto.randomBytes(8).toString('hex')}` },
    ...(extra.appToken ? [{ key: 'appToken', secret: extra.appToken }] : []),
  ];
}

export function feishuCredentials() {
  return [
    { key: 'appSecret', secret: `fs-${crypto.randomBytes(6).toString('hex')}` },
    { key: 'verificationToken', secret: `vt-${crypto.randomBytes(6).toString('hex')}` },
    { key: 'encryptKey', secret: crypto.randomBytes(32).toString('base64').slice(0, 43) },
  ];
}

export function qqCredentials() {
  return [
    { key: 'appSecret', secret: `qq-app-${crypto.randomBytes(6).toString('hex')}` },
  ];
}

export function wecomCredentials() {
  return [
    { key: 'corpSecret', secret: `wc-${crypto.randomBytes(6).toString('hex')}` },
    { key: 'token', secret: `tok-${crypto.randomBytes(6).toString('hex')}` },
    { key: 'encodingAesKey', secret: crypto.randomBytes(32).toString('base64').slice(0, 43) },
  ];
}

export async function createImConnection(
  token: string,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ createImAppConnection: any }>(
    IM_MUTATIONS.createImAppConnection,
    { input },
    token,
    headers,
  );
  return data.createImAppConnection;
}

export async function createSlackConnection(
  token: string,
  headers?: Record<string, string>,
  name = `slack-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
): Promise<any> {
  return createImConnection(
    token,
    {
      platform: 'SLACK',
      name,
      mode: 'EVENTS_API',
      credentials: slackCredentials(),
    },
    headers,
  );
}

export async function createWechatConnection(
  token: string,
  headers?: Record<string, string>,
): Promise<any> {
  return createImConnection(
    token,
    {
      platform: 'WECHAT',
      name: `wechat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      mode: 'ILINK_POLLING',
      credentials: [],
    },
    headers,
  );
}

export async function createImBot(
  token: string,
  headers: Record<string, string> | undefined,
  workspaceId: string,
  slug?: string,
): Promise<any> {
  const data = await gql<{ createBot: any }>(
    `mutation CreateBot($input: CreateBotInput!) { createBot(input: $input) { id name slug workspaceId scope runtimeMode } }`,
    {
      input: {
        scope: 'WORKSPACE',
        slug: slug ?? `im-bot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        name: 'IM 测试 Bot',
        runtimeMode: 'HOSTED',
      },
    },
    token,
    headers ?? { 'x-workspace-id': workspaceId },
  );
  return data.createBot;
}

export async function createTeamUser(
  role: 'admin' | 'developer',
  teamTenantId: string,
  teamGlobalWorkspaceId: string,
): Promise<{ user: any; headers: Record<string, string> }> {
  const user = await createFrontUser();
  await addTeamMember(teamTenantId, user.username, role);
  return { user, headers: { 'x-workspace-id': teamGlobalWorkspaceId } };
}

// ---------------------------------------------------------------------------
// Platform callback signing helpers (raw bytes; test-only)
// ---------------------------------------------------------------------------

export function signSlackRequest(
  signingSecret: string,
  payload: Record<string, unknown>,
  options: { timestamp?: string; badSignature?: boolean; form?: boolean } = {},
): { rawBody: Buffer; headers: Record<string, string>; query: string } {
  const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
  const rawBody = options.form
    ? Buffer.from(`payload=${encodeURIComponent(JSON.stringify(payload))}`, 'utf8')
    : Buffer.from(JSON.stringify(payload), 'utf8');
  const digest = crypto
    .createHmac('sha256', signingSecret)
    .update(`v0:${timestamp}:${rawBody.toString('utf8')}`)
    .digest('hex');
  const signature = options.badSignature ? `v0=${'0'.repeat(64)}` : `v0=${digest}`;
  return {
    rawBody,
    headers: {
      'content-type': options.form ? 'application/x-www-form-urlencoded' : 'application/json',
      'x-slack-signature': signature,
      'x-slack-request-timestamp': timestamp,
    },
    query: '',
  };
}

export function buildFeishuEncryptedBody(input: {
  verificationToken: string;
  encryptKey: string;
  payload: Record<string, unknown>;
  timestamp?: string;
  nonce?: string;
  badSignature?: boolean;
  plain?: boolean;
}): { rawBody: Buffer; headers: Record<string, string>; query: string } {
  const timestamp = input.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = input.nonce ?? crypto.randomBytes(6).toString('hex');
  let rawBody: Buffer;
  if (input.plain) {
    rawBody = Buffer.from(JSON.stringify(input.payload), 'utf8');
  } else {
    const key = Buffer.from(`${input.encryptKey}=`, 'base64');
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
    const plain = Buffer.from(JSON.stringify(input.payload), 'utf8');
    const encrypted = Buffer.concat([iv, cipher.update(plain), cipher.final()]).toString('base64');
    rawBody = Buffer.from(JSON.stringify({ encrypt: encrypted }), 'utf8');
  }
  const signature = crypto
    .createHash('sha256')
    .update(`${timestamp}${nonce}${input.encryptKey}${rawBody.toString('utf8')}`)
    .digest('hex');
  return {
    rawBody,
    headers: {
      'content-type': 'application/json',
      'x-lark-request-timestamp': timestamp,
      'x-lark-request-nonce': nonce,
      'x-lark-signature': input.badSignature ? '0'.repeat(64) : signature,
    },
    query: '',
  };
}

/** 测试侧独立 QQ Bot API v2 seed 实现：UTF-8 字节循环重复至 >= 32 字节后截取前 32 字节 */
export function qqSeedFromSecret(secret: string): Buffer {
  const trimmed = String(secret ?? '').trim();
  if (!trimmed) throw new Error('QQ secret is required');
  const bytes = Buffer.from(trimmed, 'utf8');
  const seed = Buffer.alloc(32);
  for (let i = 0; i < 32; i += 1) seed[i] = bytes[i % bytes.length];
  return seed;
}

function qqPrivateKey(secret: string) {
  const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  return crypto.createPrivateKey({ key: Buffer.concat([prefix, qqSeedFromSecret(secret)]), format: 'der', type: 'pkcs8' });
}

export function deriveQqPublicKey(secret: string): string {
  const priv = qqPrivateKey(secret);
  const pub = crypto.createPublicKey(priv);
  const der = pub.export({ format: 'der', type: 'spki' }) as Buffer;
  return Buffer.from(der.subarray(der.length - 32)).toString('base64');
}

export function signQqRequest(
  secret: string,
  payload: Record<string, unknown>,
  options: { timestamp?: string; badSignature?: boolean } = {},
): { rawBody: Buffer; headers: Record<string, string>; query: string } {
  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
  const timestamp = options.timestamp ?? String(Math.floor(Date.now() / 1000));
  const signature = options.badSignature
    ? '0'.repeat(128)
    : crypto
        .sign(null, Buffer.concat([Buffer.from(timestamp, 'utf8'), rawBody]), qqPrivateKey(secret))
        .toString('hex');
  return {
    rawBody,
    headers: {
      'content-type': 'application/json',
      'x-signature-ed25519': signature,
      'x-signature-timestamp': timestamp,
    },
    query: '',
  };
}

/** 用派生公钥（raw base64 base64 SPKI 末 32 字节）校验 OpCode 13 响应签名（event_ts + plain_token） */
export function verifyQqResponseSignature(
  publicKey: string,
  eventTs: string,
  plainToken: string,
  signature: string,
): boolean {
  try {
    const prefix = Buffer.from('302a300506032b6570032100', 'hex');
    const key = crypto.createPublicKey({
      key: Buffer.concat([prefix, Buffer.from(publicKey, 'base64')]),
      format: 'der',
      type: 'spki',
    });
    return crypto.verify(null, Buffer.from(`${eventTs}${plainToken}`, 'utf8'), key, Buffer.from(signature, 'hex'));
  } catch {
    return false;
  }
}

function wecomKey(encodingAesKey: string): Buffer {
  return Buffer.from(`${encodingAesKey}=`, 'base64');
}

function pkcs7Pad(buffer: Buffer, blockSize: number): Buffer {
  const pad = blockSize - (buffer.length % blockSize);
  return Buffer.concat([buffer, Buffer.alloc(pad, pad)]);
}

export function encryptWecomMessage(message: string, encodingAesKey: string, receiveId = ''): string {
  const key = wecomKey(encodingAesKey);
  const iv = key.subarray(0, 16);
  const msg = Buffer.from(message, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(msg.length, 0);
  const plain = pkcs7Pad(Buffer.concat([crypto.randomBytes(16), len, msg, Buffer.from(receiveId, 'utf8')]), 32);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(plain), cipher.final()]).toString('base64');
}

export function wecomSignature(token: string, timestamp: string, nonce: string, encrypt: string): string {
  return crypto.createHash('sha1').update([token, timestamp, nonce, encrypt].sort().join('')).digest('hex');
}

export function buildWeComEncryptedBody(input: {
  token: string;
  encodingAesKey: string;
  message: string | Record<string, unknown>;
  timestamp?: string;
  nonce?: string;
  badSignature?: boolean;
}): { rawBody: Buffer; headers: Record<string, string>; query: string } {
  const timestamp = input.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = input.nonce ?? crypto.randomBytes(6).toString('hex');
  const messageText = typeof input.message === 'string' ? input.message : JSON.stringify(input.message);
  const encrypt = encryptWecomMessage(messageText, input.encodingAesKey);
  const sig = input.badSignature ? '0'.repeat(40) : wecomSignature(input.token, timestamp, nonce, encrypt);
  return {
    rawBody: Buffer.from(`<xml><Encrypt><![CDATA[${encrypt}]]></Encrypt></xml>`, 'utf8'),
    headers: { 'content-type': 'application/xml' },
    query: `msg_signature=${encodeURIComponent(sig)}&timestamp=${encodeURIComponent(timestamp)}&nonce=${encodeURIComponent(nonce)}`,
  };
}

export async function postImCallback(
  connectionId: string,
  path: string,
  rawBody: Buffer,
  headers: Record<string, string>,
  query = '',
): Promise<Response> {
  const url = `${AGENT_API_BASE}/api/im/${connectionId}${path}${query ? `?${query}` : ''}`;
  return fetch(url, { method: 'POST', headers, body: new Uint8Array(rawBody) });
}

export async function getImCallback(
  connectionId: string,
  path: string,
  query: string,
): Promise<Response> {
  return fetch(`${AGENT_API_BASE}/api/im/${connectionId}${path}?${query}`, { redirect: 'manual' });
}

// ---------------------------------------------------------------------------
// Local fake platform HTTP + WS server
// ---------------------------------------------------------------------------

export interface ImMockRequestRecord {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  json: any;
  query: Record<string, string>;
  time: number;
}

export interface ImPlatformMock {
  requests: ImMockRequestRecord[];
  wsConnections: Map<string, WebSocket[]>;
  wsMessages: Array<{ path: string; text: string; time: number }>;
  wsConnectionCount: number;
  setHandler: (
    pathSuffix: string,
    handler: (req: ImMockRequestRecord) => { status?: number; body?: unknown; delayMs?: number } | Promise<any>,
  ) => void;
  setQrStatuses: (statuses: Array<Record<string, unknown>>) => void;
  close: () => Promise<void>;
}

export async function startImPlatformMockServer(): Promise<ImPlatformMock> {
  if (!IM_MOCK_URLS) throw new Error('IM_*_API_BASE_URL fake platform env is required');
  const urls = [IM_MOCK_URLS.slack, IM_MOCK_URLS.feishu, IM_MOCK_URLS.qq, IM_MOCK_URLS.wechat, IM_MOCK_URLS.wecom];
  const origins = new Map<string, URL>();
  for (const raw of urls) {
    const url = new URL(raw);
    origins.set(`${url.protocol}//${url.host}`, url);
  }
  const requests: ImMockRequestRecord[] = [];
  const handlers = new Map<string, (req: ImMockRequestRecord) => any>();
  const wsConnections = new Map<string, WebSocket[]>();
  const wsMessages: Array<{ path: string; text: string; time: number }> = [];
  const wsPathBySocket = new WeakMap<WebSocket, string>();
  const servers: Server[] = [];
  const wss = new WebSocketServer({ noServer: true });
  const qrStatuses: Array<Record<string, unknown>> = [];
  const openSockets: WebSocket[] = [];

  const defaultResponse = (path: string): { status?: number; body?: unknown } => {
    if (path.includes('/slack/auth.test')) return { body: { ok: true, user_id: 'U-BOT', team_id: 'T1' } };
    if (path.includes('/slack/chat.postMessage')) return { body: { ok: true, ts: '1700000000.0001', channel: 'C1', message: { ts: '1700000000.0001' } } };
    if (path.includes('/slack/chat.update')) return { body: { ok: true, ts: '1700000000.0001' } };
    if (path.includes('/slack/apps.connections.open')) {
      const port = new URL(path.startsWith('http') ? path : `http://127.0.0.1${path}`).port;
      void port;
      const originPort = IM_MOCK_URLS ? new URL(IM_MOCK_URLS.slack).port : '';
      return { body: { ok: true, url: `ws://127.0.0.1:${originPort}/slack/ws?ticket=1` } };
    }
    if (path.includes('/slack/oauth.v2.access')) return { body: { ok: true, authed_user: { id: 'U-OAUTH', name: 'Slack OAuth User' } } };
    if (path.includes('/feishu/auth/v3/tenant_access_token/internal')) return { body: { code: 0, tenant_access_token: 'feishu-tenant-token' } };
    if (path.includes('/feishu/auth/v3/app_access_token/internal')) return { body: { code: 0, app_access_token: 'feishu-app-token', expire: 7200 } };
    if (path.includes('/feishu/callback/ws/endpoint')) {
      const port = IM_MOCK_URLS ? new URL(IM_MOCK_URLS.feishu).port : '';
      return { body: { code: 0, data: { URL: `ws://127.0.0.1:${port}/feishu/ws?ticket=1` } } };
    }
    if (path.includes('/feishu/im/v1/messages')) return { body: { code: 0, data: { message_id: 'om_mock_1' } } };
    if (path.includes('/feishu/authen/v1/oidc/access_token')) return { body: { code: 0, data: { open_id: 'ou-oauth', name: 'Feishu OAuth User' } } };
    if (path.includes('/qq/app/getAppAccessToken')) return { body: { access_token: 'qq-access-token', expires_in: 7200 } };
    if (path.includes('/qq/gateway')) {
      const port = IM_MOCK_URLS ? new URL(IM_MOCK_URLS.qq).port : '';
      return { body: { url: `ws://127.0.0.1:${port}/qq/ws?ticket=1` } };
    }
    if (/\/qq\/v2\/(users|groups)\/.*\/messages$/.test(path)) return { body: { id: `qq-msg-${crypto.randomBytes(4).toString('hex')}` } };
    if (path.includes('/wecom/cgi-bin/gettoken')) return { body: { errcode: 0, access_token: 'wecom-access-token', expires_in: 7200 } };
    if (path.includes('/wecom/cgi-bin/message/send')) return { body: { errcode: 0, msgid: 'wecom-msg-1' } };
    if (path.includes('/wecom/cgi-bin/message/update_template_card')) return { body: { errcode: 0 } };
    if (path.includes('/wechat/ilink/bot/get_bot_qrcode')) {
      return {
        body: {
          ret: 0,
          qrcode: 'wechat-qr-poll-token',
          qrcode_img_content: 'https://liteapp.weixin.qq.com/q/test?token=qr',
        },
      };
    }
    if (path.includes('/wechat/ilink/bot/get_qrcode_status')) {
      return { body: { ret: 0, status: 'wait' } };
    }
    if (path.includes('/wechat/ilink/bot/getupdates')) return { body: { ret: 0, msgs: [], get_updates_buf: 'cursor-1' } };
    if (path.includes('/wechat/ilink/bot/sendmessage')) return { body: { ret: 0, message_id: 'wx-msg-1' } };
    return { body: { ok: true } };
  };

  for (const [origin, baseUrl] of origins.entries()) {
    const url = new URL(origin);
    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', async () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        let json: any = null;
        try {
          json = rawBody ? JSON.parse(rawBody) : null;
        } catch {
          json = null;
        }
        const parsedUrl = new URL(req.url ?? '/', origin);
        const record: ImMockRequestRecord = {
          method: req.method ?? 'GET',
          path: parsedUrl.pathname,
          headers: req.headers,
          rawBody,
          json,
          query: Object.fromEntries(parsedUrl.searchParams.entries()),
          time: Date.now(),
        };
        requests.push(record);
        let handler: ((req: ImMockRequestRecord) => any) | undefined;
        for (const [suffix, fn] of handlers.entries()) {
          if (record.path.endsWith(suffix)) {
            handler = fn;
            break;
          }
        }
        let response: { status?: number; body?: unknown; delayMs?: number };
        try {
          if (
            record.path.endsWith('/wechat/ilink/bot/get_qrcode_status') &&
            !handler &&
            (
              record.method !== 'GET' ||
              !record.query.qrcode ||
              record.headers['ilink-app-clientversion'] !== '1'
            )
          ) {
            response = { status: 405, body: { ret: -1, err: 'invalid qrcode status request' } };
          } else if (record.path.endsWith('/wechat/ilink/bot/get_qrcode_status') && !handler) {
            const next = qrStatuses.shift() ?? { status: 'wait' };
            response = { body: { ret: 0, ...next } };
          } else {
            response = handler ? await handler(record) : defaultResponse(record.path);
          }
        } catch {
          response = { status: 500, body: { ok: false } };
        }
        const respond = () => {
          res.writeHead(response.status ?? 200, { 'Content-Type': 'application/json' });
          res.end(typeof response.body === 'string' ? response.body : JSON.stringify(response.body ?? {}));
        };
        if (response.delayMs && response.delayMs > 0) setTimeout(respond, response.delayMs);
        else respond();
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(Number(url.port), url.hostname, () => resolve());
    });
    server.on('upgrade', (req, socket, head) => {
      const pathname = new URL(req.url ?? '/', origin).pathname;
      wss.handleUpgrade(req, socket as never, head, (ws) => {
        openSockets.push(ws);
        const list = wsConnections.get(pathname) ?? [];
        list.push(ws);
        wsConnections.set(pathname, list);
        wsPathBySocket.set(ws, pathname);
        wss.emit('connection', ws, req);
      });
    });
    wss.on('connection', (ws: WebSocket) => {
      ws.on('message', (data: unknown) => {
        wsMessages.push({
          path: wsPathBySocket.get(ws) ?? '',
          text: typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : String(data),
          time: Date.now(),
        });
      });
    });
    servers.push(server);
    void baseUrl;
  }

  return {
    requests,
    wsConnections,
    wsMessages,
    get wsConnectionCount() {
      return openSockets.length;
    },
    setHandler(pathSuffix, handler) {
      handlers.set(pathSuffix, handler);
    },
    setQrStatuses(statuses) {
      qrStatuses.length = 0;
      qrStatuses.push(...statuses);
    },
    async close() {
      for (const ws of openSockets) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
      await Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => server.close(() => resolve())),
        ),
      );
    },
  };
}

// ---------------------------------------------------------------------------
// DB/Redis wait helpers + cleanup
// ---------------------------------------------------------------------------

export async function waitForImBinding(filter: Record<string, unknown>, timeoutMs = 15_000): Promise<Record<string, any>> {
  let found: Record<string, any> | null = null;
  await waitFor(
    async () => {
      const db = await getDb();
      found = (await db.collection('imuserbindings').findOne(filter)) as Record<string, any> | null;
      return found;
    },
    timeoutMs,
    300,
  );
  if (!found) throw new Error('imuserbindings not found');
  return found;
}

export async function waitForRedisKey(key: string, timeoutMs = 20_000): Promise<string> {
  let value: string | null = null;
  await waitFor(
    async () => {
      value = await getRedis().get(key);
      return value;
    },
    timeoutMs,
    300,
  );
  if (value === null) throw new Error(`Redis key not found: ${key}`);
  return value;
}

export async function waitForRedisKeyGone(key: string, timeoutMs = 20_000): Promise<void> {
  await waitFor(
    async () => {
      const exists = await getRedis().exists(key);
      return exists === 0;
    },
    timeoutMs,
    300,
  );
}

export async function waitForOutboxDelivery(
  eventId: string,
  predicate: (outbox: Record<string, any>) => boolean,
  timeoutMs = 25_000,
): Promise<Record<string, any>> {
  let found: Record<string, any> | null = null;
  await waitFor(
    async () => {
      const db = await getDb();
      const doc = (await db.collection('notificationoutbox').findOne({ eventId })) as Record<string, any> | null;
      if (doc && predicate(doc)) {
        found = doc;
        return doc;
      }
      return null;
    },
    timeoutMs,
    300,
  );
  if (!found) throw new Error(`outbox ${eventId} not converged`);
  return found;
}

export function qqQuotaDateKey(now = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const parts = formatter.formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}${get('month')}${get('day')}`;
}

export interface EncryptedImCredentials {
  iv: string;
  ciphertext: string;
  tag: string;
}

/** 与 agent-api services/crypto.ts 同构的 AES-256-GCM 加密（输出写入 imappconnections 的对象形态） */
export function encryptImCredentialsForDb(map: Record<string, string>): EncryptedImCredentials {
  const keyHex = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!keyHex) throw new Error('CREDENTIAL_ENCRYPTION_KEY is required');
  const key = Buffer.from(keyHex, 'hex');
  if (key.length !== 32) throw new Error('CREDENTIAL_ENCRYPTION_KEY must be 32 bytes hex');
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  let ciphertext = cipher.update(JSON.stringify(map), 'utf8', 'hex');
  ciphertext += cipher.final('hex');
  return { iv: iv.toString('hex'), ciphertext, tag: cipher.getAuthTag().toString('hex') };
}

/** 解密 imappconnections.credentialsEncrypted 并解析为映射（仅供断言 DB 内密文映射，不打印明文） */
export function decryptImCredentialsForDb(encrypted: EncryptedImCredentials): Record<string, string> {
  const keyHex = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!keyHex) throw new Error('CREDENTIAL_ENCRYPTION_KEY is required');
  const key = Buffer.from(keyHex, 'hex');
  if (!encrypted || !encrypted.iv || !encrypted.ciphertext || !encrypted.tag) {
    throw new Error('invalid encrypted credentials');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(encrypted.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(encrypted.tag, 'hex'));
  let plaintext = decipher.update(encrypted.ciphertext, 'hex', 'utf8');
  plaintext += decipher.final('utf8');
  const parsed = JSON.parse(plaintext) as Record<string, unknown>;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed ?? {})) {
    if (typeof value !== 'string') throw new Error('invalid credential value');
    result[key] = value;
  }
  return result;
}

/**
 * 受控 DB 夹具：仅模拟升级前历史 QQ 连接密文（appSecret+botSecret / 仅 botSecret / 空映射等），
 * 或构造显式公钥 + 无有效密钥边界；非正常业务写入，正常结果一律经 GraphQL/HTTP 产生。
 */
export async function setLegacyQqConnectionCredentials(
  connectionId: string,
  credentialsMap: Record<string, string>,
  options: { publicConfig?: Record<string, unknown>; credentialKeys?: string[] } = {},
): Promise<void> {
  const db = await getDb();
  const $set: Record<string, unknown> = {
    credentialsEncrypted: encryptImCredentialsForDb(credentialsMap),
    credentialKeys: options.credentialKeys ?? Object.keys(credentialsMap),
    credentialsUpdatedAt: new Date(),
  };
  if (options.publicConfig !== undefined) $set.publicConfig = options.publicConfig;
  await db.collection('imappconnections').updateOne({ _id: oid(connectionId) }, { $set });
}

export function encryptForTest(plaintext: string): string {
  const keyHex = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!keyHex) throw new Error('CREDENTIAL_ENCRYPTION_KEY is required');
  const key = Buffer.from(keyHex, 'hex');
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  let ciphertext = cipher.update(plaintext, 'utf8', 'hex');
  ciphertext += cipher.final('hex');
  return JSON.stringify({ iv: iv.toString('hex'), ciphertext, tag: cipher.getAuthTag().toString('hex') });
}

export interface ImCleanupTracker {
  connectionIds: string[];
  qrIds: string[];
  tenantIds: string[];
  bindingIds: string[];
  channelBindingIds: string[];
  botIds: string[];
  outboxEventIds: string[];
  sessionIds: string[];
  interactionIds: string[];
  todoIds: string[];
  workflowIds: string[];
  redisKeys: string[];
  userIds: string[];
}

export function createTracker(): ImCleanupTracker {
  return {
    connectionIds: [],
    qrIds: [],
    tenantIds: [],
    bindingIds: [],
    channelBindingIds: [],
    botIds: [],
    outboxEventIds: [],
    sessionIds: [],
    interactionIds: [],
    todoIds: [],
    workflowIds: [],
    redisKeys: [],
    userIds: [],
  };
}

export async function cleanupImFixtures(tracker: ImCleanupTracker): Promise<void> {
  if (HAS_REDIS) {
    try {
      const redis = getRedis();
      for (const key of tracker.redisKeys) await redis.del(key).catch(() => undefined);
      for (const qrId of tracker.qrIds) {
        await redis.del(`im:wechat:qr:${qrId}`).catch(() => undefined);
        await redis.del(`im:wechat:qr:poll-lease:${qrId}`).catch(() => undefined);
        await redis.del(`im:wechat:qr:lock:${qrId}`).catch(() => undefined);
      }
      for (const id of tracker.connectionIds) {
        await redis.del(`im:gateway:lease:${id}`).catch(() => undefined);
        await redis.del(`im:connection:health:${id}`).catch(() => undefined);
        const keys = await redis.keys(`im:dedupe:*:${id}:*`).catch(() => [] as string[]);
        if (keys.length) await redis.del(...keys).catch(() => undefined);
        const qqKeys = [...(await redis.keys(`im:qq:passive:${id}:*`).catch(() => [] as string[])), ...(await redis.keys(`im:qq:quota:${id}:*`).catch(() => [] as string[]))];
        if (qqKeys.length) await redis.del(...qqKeys).catch(() => undefined);
      }
      for (const id of tracker.bindingIds) {
        await redis.del(`im:gateway:lease:wechat:${id}`).catch(() => undefined);
        await redis.del(`im:wechat:context-token:${id}`).catch(() => undefined);
        await redis.del(`im:wechat:binding:health:${id}`).catch(() => undefined);
      }
      for (const key of tracker.workflowIds) await redis.del(key).catch(() => undefined);
    } catch {
      // best-effort
    }
  }
  if (HAS_MONGO) {
    try {
      const db = await getDb();
      if (HAS_REDIS && (tracker.connectionIds.length || tracker.userIds.length)) {
        try {
          const eventIds = await db.collection('iminboundevents').find({
            $or: [
              ...(tracker.connectionIds.length ? [{ appConnectionId: { $in: tracker.connectionIds.map((id) => oid(id)) } }] : []),
              ...(tracker.userIds.length ? [{ userId: { $in: tracker.userIds.map((id) => oid(id)) } }] : []),
            ],
          }).project({ _id: 1 }).toArray();
          const redis = getRedis();
          for (const ev of eventIds) await redis.del(`im:inbound:sensitive:${String(ev._id)}`).catch(() => undefined);
        } catch {
          // best-effort
        }
      }
      if (tracker.outboxEventIds.length) {
        await db.collection('notificationoutbox').deleteMany({ eventId: { $in: tracker.outboxEventIds } });
      }
      if (tracker.userIds.length) {
        const users = tracker.userIds.map((id) => oid(id));
        await db.collection('imuserbindings').deleteMany({ userId: { $in: users } });
        await db.collection('botimchannelbindings').deleteMany({ userId: { $in: users } });
        await db.collection('imconversationmappings').deleteMany({ userId: { $in: users } });
        await db.collection('sessions').deleteMany({ userId: { $in: users } });
        await db.collection('todoitems').deleteMany({ userId: { $in: users } });
        await db.collection('sessioninteractions').deleteMany({ userId: { $in: users } });
        await db.collection('workflowinstances').deleteMany({ userId: { $in: users } });
        await db.collection('notificationoutbox').deleteMany({ userId: { $in: users } });
      }
      if (tracker.connectionIds.length) {
        const ids = tracker.connectionIds.map((id) => oid(id));
        await db.collection('imappconnections').deleteMany({ _id: { $in: ids } });
        await db.collection('iminboundevents').deleteMany({ appConnectionId: { $in: ids } });
        await db.collection('imuserbindings').deleteMany({ appConnectionId: { $in: ids } });
        await db.collection('botimchannelbindings').deleteMany({ appConnectionId: { $in: ids } });
      }
      if (tracker.botIds.length) {
        const ids = tracker.botIds.map((id) => oid(id));
        await db.collection('bots').deleteMany({ _id: { $in: ids } });
        await db.collection('botimchannelbindings').deleteMany({ botId: { $in: ids } });
        await db.collection('imconversationmappings').deleteMany({ botId: { $in: ids } });
      }
      if (tracker.sessionIds.length) {
        const ids = tracker.sessionIds.map((id) => oid(id));
        await db.collection('acpmessages').deleteMany({ sessionId: { $in: ids } });
      }
      if (tracker.interactionIds.length) {
        await db.collection('sessioninteractions').deleteMany({ interactionId: { $in: tracker.interactionIds } });
      }
      if (tracker.channelBindingIds.length) {
        await db.collection('botimchannelbindings').deleteMany({ _id: { $in: tracker.channelBindingIds.map((id) => oid(id)) } });
      }
      if (tracker.workflowIds.length) {
        await db.collection('workflowinstances').deleteMany({ _id: { $in: tracker.workflowIds.map((id) => oid(id)) } });
      }
      for (const tenantId of tracker.tenantIds) {
        const tenantObjectId = oid(tenantId);
        await db.collection('tenantmembers').deleteMany({ tenantId: tenantObjectId });
        await db.collection('workspaces').deleteMany({ tenantId: tenantObjectId });
        await db.collection('tenants').deleteMany({ _id: tenantObjectId });
      }
    } catch {
      // cleanup failures should not mask test assertion failures
    }
  }
}

export function assertImEnv(): void {
  assertRequiredEnv();
}
