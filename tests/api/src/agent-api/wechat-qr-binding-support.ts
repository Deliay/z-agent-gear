/**
 * 个人微信扫码绑定可靠性修复（Issue #951）API 集成测试薄 helper/夹具。
 *
 * 复用 `bot-im-integration-support.ts` 的 fake iLink 平台 mock、GraphQL 客户端与清理底座；
 * 仅新增本需求专用的会话读取/等待、可控 status/qrcode handler、Redis 白名单直写夹具、
 * AES-256-GCM 解密验证与并发统计 helper（不新增第二套平台协议 mock / GraphQL 客户端）。
 */
import crypto from 'node:crypto';
import {
  HAS_IM_PLATFORM_MOCK,
  HAS_MONGO,
  HAS_REDIS,
  IM_MOCK_URLS,
  IM_MUTATIONS,
  IM_QUERIES,
  addTeamMember,
  assertImEnv,
  cleanupImFixtures,
  closeMongo,
  closeRedis,
  createFrontUser,
  createImBot,
  createImConnection,
  createTeamUser,
  createTeamWorkspaceFixture,
  createTracker,
  createWechatConnection,
  encryptForTest,
  getDb,
  getRedis,
  gql,
  gqlError,
  gqlRaw,
  oid,
  startImPlatformMockServer,
  waitFor,
  waitForImBinding,
  waitForRedisKey,
  waitForRedisKeyGone,
  type ImCleanupTracker,
  type ImMockRequestRecord,
  type ImPlatformMock,
} from './bot-im-integration-support.js';

export {
  HAS_IM_PLATFORM_MOCK,
  HAS_MONGO,
  HAS_REDIS,
  IM_MOCK_URLS,
  IM_MUTATIONS,
  IM_QUERIES,
  addTeamMember,
  assertImEnv,
  cleanupImFixtures,
  closeMongo,
  closeRedis,
  createFrontUser,
  createImBot,
  createImConnection,
  createTeamUser,
  createTeamWorkspaceFixture,
  createTracker,
  createWechatConnection,
  encryptForTest,
  getDb,
  getRedis,
  gql,
  gqlError,
  gqlRaw,
  oid,
  startImPlatformMockServer,
  waitFor,
  waitForImBinding,
  waitForRedisKey,
  waitForRedisKeyGone,
  type ImCleanupTracker,
  type ImMockRequestRecord,
  type ImPlatformMock,
};

export interface WechatQrAuthPayload {
  qrId: string;
  status: 'PENDING' | 'SCANNED' | 'CONFIRMED' | 'EXPIRED' | 'FAILED';
  qrContent: string | null;
  qrImageDataUrl: string | null;
  expiresAt: string;
  errorCode: string | null;
}

export interface StoredQrSessionForTest {
  userId: string;
  tenantId: string;
  appConnectionId: string;
  status: WechatQrAuthPayload['status'];
  qrContent: string | null;
  qrImageDataUrl: string | null;
  pollToken?: string | null;
  expiresAt: string;
  errorCode: string | null;
}

export const WECHAT_QR_KEY_PREFIX = 'im:wechat:qr:';
export const WECHAT_QR_LEASE_PREFIX = 'im:wechat:qr:poll-lease:';
export const WECHAT_QR_LOCK_PREFIX = 'im:wechat:qr:lock:';
export const WECHAT_QR_STATUS_PATH = '/wechat/ilink/bot/get_qrcode_status';
export const WECHAT_QR_QRCODE_PATH = '/wechat/ilink/bot/get_bot_qrcode';

export function recordQrSession(tracker: ImCleanupTracker, qrId: string): void {
  if (qrId && !tracker.qrIds.includes(qrId)) tracker.qrIds.push(qrId);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startWechatQrSession(
  token: string,
  connectionId: string,
  headers?: Record<string, string>,
  tracker?: ImCleanupTracker,
): Promise<{ qrId: string; payload: WechatQrAuthPayload; startedAt: number }> {
  const startedAt = Date.now();
  const data = await gql<{ startWechatQrAuth: WechatQrAuthPayload }>(
    IM_MUTATIONS.startWechatQrAuth,
    { appConnectionId: connectionId },
    token,
    headers,
  );
  const payload = data.startWechatQrAuth;
  if (tracker) recordQrSession(tracker, payload.qrId);
  return { qrId: payload.qrId, payload, startedAt };
}

export async function startWechatQrSessionError(
  token: string,
  connectionId: string,
  headers?: Record<string, string>,
): Promise<{ message: string; code?: string; messageAll: string; errors: Array<{ message: string }> }> {
  return gqlError(
    IM_MUTATIONS.startWechatQrAuth,
    { appConnectionId: connectionId },
    token,
    headers,
  );
}

export async function queryWechatQrSession(
  token: string,
  qrId: string,
  headers?: Record<string, string>,
): Promise<WechatQrAuthPayload> {
  const data = await gql<{ wechatQrAuthSession: WechatQrAuthPayload }>(
    IM_QUERIES.wechatQrAuthSession,
    { qrId },
    token,
    headers,
  );
  return data.wechatQrAuthSession;
}

export async function queryWechatQrSessionError(
  token: string,
  qrId: string,
  headers?: Record<string, string>,
): Promise<{ message: string; code?: string; messageAll: string; errors: Array<{ message: string }> }> {
  return gqlError(IM_QUERIES.wechatQrAuthSession, { qrId }, token, headers);
}

export type WechatMockHandler = (
  req: ImMockRequestRecord,
) =>
  | { status?: number; body?: unknown; delayMs?: number }
  | Promise<{ status?: number; body?: unknown; delayMs?: number }>;

export function setWechatStatusHandler(mock: ImPlatformMock, handler: WechatMockHandler): void {
  mock.setHandler(WECHAT_QR_STATUS_PATH, handler);
}

export function setWechatQrcodeHandler(mock: ImPlatformMock, handler: WechatMockHandler): void {
  mock.setHandler(WECHAT_QR_QRCODE_PATH, handler);
}

export function wechatStatusRequests(mock: ImPlatformMock): ImMockRequestRecord[] {
  return mock.requests.filter((req) => req.path.endsWith(WECHAT_QR_STATUS_PATH));
}

export function wechatQrcodeRequests(mock: ImPlatformMock): ImMockRequestRecord[] {
  return mock.requests.filter((req) => req.path.endsWith(WECHAT_QR_QRCODE_PATH));
}

export async function waitForWechatQrStatus(
  token: string,
  qrId: string,
  predicate: (payload: WechatQrAuthPayload) => boolean,
  timeoutMs = 20_000,
  headers?: Record<string, string>,
): Promise<WechatQrAuthPayload> {
  const deadline = Date.now() + timeoutMs;
  let last: WechatQrAuthPayload | null = null;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const payload = await queryWechatQrSession(token, qrId, headers);
      last = payload;
      if (predicate(payload)) return payload;
    } catch (err) {
      lastError = err;
    }
    await sleep(200);
  }
  const lastErrorText = lastError
    ? ` lastError=${String((lastError as { message?: string })?.message ?? lastError)}`
    : '';
  throw new Error(
    `waitForWechatQrStatus timeout qrId=${qrId} status=${last?.status ?? 'none'} errorCode=${last?.errorCode ?? 'none'}${lastErrorText}`,
  );
}

export function qrSessionKey(qrId: string): string {
  return `${WECHAT_QR_KEY_PREFIX}${qrId}`;
}
export function qrLeaseKey(qrId: string): string {
  return `${WECHAT_QR_LEASE_PREFIX}${qrId}`;
}
export function qrLockKey(qrId: string): string {
  return `${WECHAT_QR_LOCK_PREFIX}${qrId}`;
}

export async function readQrSessionRedis(qrId: string): Promise<StoredQrSessionForTest | null> {
  if (!HAS_REDIS) throw new Error('REDIS_URL is required for readQrSessionRedis');
  const raw = await getRedis().get(qrSessionKey(qrId));
  if (!raw) return null;
  return JSON.parse(raw) as StoredQrSessionForTest;
}

export async function pttlMs(key: string): Promise<number> {
  if (!HAS_REDIS) throw new Error('REDIS_URL is required for pttlMs');
  return getRedis().pttl(key);
}

export async function readQrTtlMs(keyOrQrId: string): Promise<number> {
  const key = keyOrQrId.startsWith(WECHAT_QR_KEY_PREFIX) ? keyOrQrId : qrSessionKey(keyOrQrId);
  return pttlMs(key);
}

/** 白名单夹具：仅用于过期/旧格式/剩余 TTL/锁占用/外部租约模拟；ttlMs 单位为毫秒。 */
export async function setQrSessionRedisForTest(
  qrId: string,
  session: StoredQrSessionForTest,
  ttlMs: number,
): Promise<void> {
  if (!HAS_REDIS) throw new Error('REDIS_URL is required for setQrSessionRedisForTest');
  await getRedis().set(qrSessionKey(qrId), JSON.stringify(session), 'PX', Math.max(1, Math.trunc(ttlMs)));
}

export async function deleteQrSessionRedis(qrId: string): Promise<void> {
  if (!HAS_REDIS) return;
  await getRedis().del(qrSessionKey(qrId));
}

export interface EncryptedWechatCredential {
  iv: string;
  ciphertext: string;
  tag: string;
}

export function decryptWechatCredentialForTest(
  encrypted: EncryptedWechatCredential | null | undefined,
): Record<string, unknown> {
  const keyHex = process.env.CREDENTIAL_ENCRYPTION_KEY;
  if (!keyHex) throw new Error('CREDENTIAL_ENCRYPTION_KEY is required for decryptWechatCredentialForTest');
  if (!encrypted || !encrypted.iv || !encrypted.ciphertext || !encrypted.tag) {
    throw new Error('encrypted wechat credential missing {iv,ciphertext,tag}');
  }
  try {
    const key = Buffer.from(keyHex, 'hex');
    const iv = Buffer.from(encrypted.iv, 'hex');
    const tag = Buffer.from(encrypted.tag, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    let plaintext = decipher.update(encrypted.ciphertext, 'hex', 'utf8');
    plaintext += decipher.final('utf8');
    const parsed = JSON.parse(plaintext) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('decrypted wechat credential is not a JSON object');
    }
    return parsed;
  } catch {
    throw new Error('failed to decrypt wechat credential (ciphertext/plaintext omitted)');
  }
}

export function buildPngMagic(): Buffer {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
}

export function decodeDataUrl(dataUrl: string | null | undefined): Buffer | null {
  if (typeof dataUrl !== 'string') return null;
  const prefix = 'data:image/png;base64,';
  if (!dataUrl.startsWith(prefix)) return null;
  try {
    return Buffer.from(dataUrl.slice(prefix.length), 'base64');
  } catch {
    return null;
  }
}

export interface StatusConcurrencyStats {
  active: number;
  maxActive: number;
  calls: number;
}

/**
 * 统计上游 status 并发/调用次数；延迟必须在 wrapper async handler 内部
 * `await` 后再 `active--`（不依赖 mock server 外层 delayMs，否则并发会提前归零）。
 */
export function countUpstreamStatusConcurrency(
  mock: ImPlatformMock,
  handler: WechatMockHandler,
): StatusConcurrencyStats {
  const stats: StatusConcurrencyStats = { active: 0, maxActive: 0, calls: 0 };
  mock.setHandler(WECHAT_QR_STATUS_PATH, async (req) => {
    stats.active += 1;
    stats.calls += 1;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    try {
      const result = await handler(req);
      if (result?.delayMs && result.delayMs > 0) await sleep(result.delayMs);
      const { delayMs: _delayMs, ...rest } = result ?? {};
      return rest;
    } finally {
      stats.active -= 1;
    }
  });
  return stats;
}

export async function waitNoNewRequests(
  mock: ImPlatformMock,
  predicate: (req: ImMockRequestRecord) => boolean,
  windowMs = 800,
): Promise<void> {
  const startCount = mock.requests.filter(predicate).length;
  await sleep(windowMs);
  const endCount = mock.requests.filter(predicate).length;
  if (endCount !== startCount) {
    throw new Error(
      `expected no new upstream requests in ${windowMs}ms window (count ${startCount} -> ${endCount})`,
    );
  }
}
