import { config } from '../../config/index.js';
import type { ImConnectionMode, ImPlatform } from '../../models/im-app-connection.js';

export interface ImConnectionLike {
  _id?: unknown;
  id?: string;
  platform: ImPlatform;
  mode: ImConnectionMode;
  publicConfig?: Record<string, unknown> | null;
  userId?: unknown;
  tenantId?: unknown;
}

export interface ImCredentials {
  [key: string]: string;
}

export type ImMessageTargetKind = 'USER' | 'GROUP' | 'CHANNEL';

export interface ImSendMessageInput {
  /** 显式目标类型：QQ 等平台据此选择官方用户/群/频道端点，避免把 externalUserId 误当 channelId */
  targetKind?: ImMessageTargetKind;
  channelId?: string | null;
  externalUserId?: string | null;
  threadKey?: string | null;
  text: string;
  card?: Record<string, unknown> | null;
  replyToMessageId?: string | null;
  msgSeq?: number;
  contextToken?: string | null;
  passive?: boolean;
  active?: boolean;
}

export type ImPlatformErrorKind =
  | 'transient'
  | 'rejected'
  | 'context_missing'
  | 'context_expired'
  | 'quota_exhausted'
  | 'passive_window_expired';

export interface ImPlatformSendResult {
  ok: boolean;
  messageId?: string | null;
  statusCode?: number;
  errorCode?: string | null;
  errorKind?: ImPlatformErrorKind;
  retryable?: boolean;
}

export interface ImPlatformTestResult {
  ok: boolean;
  statusCode?: number;
  errorCode?: string | null;
  retryable?: boolean;
}

export interface ImQrStartResult {
  ok: boolean;
  /** 上游 qrcode_img_content：展示用二维码内容（由服务层本地渲染为图片 data URL） */
  qrContent?: string | null;
  /** 上游 qrcode：内部轮询 token，仅服务端会话保存，绝不投影/记日志 */
  pollToken?: string | null;
  errorCode?: string | null;
}

export interface ImQrPollResult {
  status: 'PENDING' | 'SCANNED' | 'CONFIRMED' | 'EXPIRED' | 'FAILED';
  botToken?: string | null;
  ilinkBotId?: string | null;
  externalUserId?: string | null;
  displayName?: string | null;
  baseUrl?: string | null;
  errorCode?: string | null;
  /** 瞬态错误（408/429/5xx/超时/网络/空体/不可解析）为 true；正常等待 PENDING 为 false */
  transient?: boolean;
}

export interface ImOAuthExchangeInput {
  code: string;
  state: string;
  redirectUri: string;
}
export interface ImOAuthExchangeResult {
  ok: boolean;
  externalUserId?: string | null;
  displayName?: string | null;
  errorCode?: string | null;
}

export interface ImPlatformClient {
  readonly platform: ImPlatform;
  baseUrl(): string;
  testConnectivity(connection: ImConnectionLike, credentials: ImCredentials): Promise<ImPlatformTestResult>;
  sendMessage(
    connection: ImConnectionLike,
    credentials: ImCredentials,
    input: ImSendMessageInput,
  ): Promise<ImPlatformSendResult>;
  editMessage(
    connection: ImConnectionLike,
    credentials: ImCredentials,
    messageId: string,
    input: ImSendMessageInput,
  ): Promise<ImPlatformSendResult>;
  openSocketMode?(connection: ImConnectionLike, credentials: ImCredentials): Promise<ImPlatformTestResult & { url?: string }>;
  startQrAuth?(connection: ImConnectionLike): Promise<ImQrStartResult>;
  pollQrAuth?(connection: ImConnectionLike, pollToken: string, options?: { signal?: AbortSignal }): Promise<ImQrPollResult>;
  getUpdates?(
    connection: ImConnectionLike,
    credentials: ImCredentials,
    cursor: string | null,
  ): Promise<{ messages: Array<Record<string, unknown>>; nextCursor: string | null; ok: boolean }>;
  exchangeOAuth?(
    connection: ImConnectionLike,
    credentials: ImCredentials,
    input: ImOAuthExchangeInput,
  ): Promise<ImOAuthExchangeResult>;
}

export async function platformFetch(
  url: string,
  init: RequestInit = {},
  timeoutMs = config.imHttpTimeoutMs,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(Math.max(1, timeoutMs));
  const externalSignal = init.signal;
  const signal =
    externalSignal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;
  return fetch(url, {
    ...init,
    signal,
  });
}

export async function safeJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const parsed = await response.json();
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function classifyHttpError(status: number): ImPlatformErrorKind {
  if (status === 429) return 'quota_exhausted';
  if (status >= 500 || status === 408) return 'transient';
  return 'rejected';
}

export function normalizeNetworkError(err: unknown): ImPlatformSendResult {
  const name = (err as { name?: string })?.name;
  const isTimeout = name === 'TimeoutError' || name === 'AbortError';
  return {
    ok: false,
    errorCode: isTimeout ? 'IM_REQUEST_TIMEOUT' : 'IM_NETWORK_ERROR',
    errorKind: 'transient',
    retryable: true,
  };
}
