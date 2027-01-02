import { config } from '../../../config/index.js';
import {
  normalizeNetworkError,
  platformFetch,
  safeJson,
  type ImConnectionLike,
  type ImPlatformClient,
  type ImPlatformSendResult,
  type ImPlatformTestResult,
  type ImQrPollResult,
  type ImQrStartResult,
  type ImSendMessageInput,
} from '../im-platform-client.js';

function botTokenFromCredential(credential: Record<string, unknown> | null | undefined): string {
  const token = credential?.bot_token ?? credential?.botToken;
  return typeof token === 'string' ? token : '';
}

export const wechatPlatformClient: ImPlatformClient = {
  platform: 'WECHAT',
  baseUrl: () => config.imWechatApiBaseUrl,

  async testConnectivity(): Promise<ImPlatformTestResult> {
    return { ok: true, statusCode: 200, errorCode: null };
  },

  async startQrAuth(connection: ImConnectionLike): Promise<ImQrStartResult> {
    try {
      const response = await platformFetch(`${this.baseUrl()}/ilink/bot/get_bot_qrcode?bot_type=3`, {
        method: 'GET',
      });
      if (!response.ok) return { ok: false, errorCode: 'IM_CONNECTIVITY_TEST_FAILED' };
      const json = await safeJson(response);
      if (json.ret !== undefined && json.ret !== null && json.ret !== 0) {
        return { ok: false, errorCode: 'IM_CONNECTIVITY_TEST_FAILED' };
      }
      const pollToken = typeof json.qrcode === 'string' ? json.qrcode : null;
      const qrContent = typeof json.qrcode_img_content === 'string' ? json.qrcode_img_content : null;
      if (!pollToken || !pollToken.trim() || !qrContent || !qrContent.trim()) {
        return { ok: false, errorCode: 'IM_CONNECTIVITY_TEST_FAILED' };
      }
      return { ok: true, qrContent, pollToken };
    } catch (err) {
      return { ok: false, errorCode: normalizeNetworkError(err).errorCode ?? null };
    }
  },

  async pollQrAuth(
    connection: ImConnectionLike,
    pollToken: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ImQrPollResult> {
    try {
      const response = await platformFetch(
        `${this.baseUrl()}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(pollToken)}`,
        {
          method: 'GET',
          headers: { 'iLink-App-ClientVersion': '1' },
          ...(options.signal ? { signal: options.signal } : {}),
        },
        Math.max(config.imHttpTimeoutMs, 40_000),
      );
      if (!response.ok) {
        if (response.status === 408 || response.status === 429 || response.status >= 500) {
          return { status: 'PENDING', transient: true };
        }
        return { status: 'FAILED', errorCode: 'IM_CONNECTIVITY_TEST_FAILED' };
      }
      const raw = await response.text();
      let parsed: unknown;
      try {
        parsed = raw.trim() ? JSON.parse(raw) : null;
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { status: 'PENDING', transient: true };
      }
      const json = parsed as Record<string, unknown>;
      if (json.ret !== undefined && json.ret !== null && json.ret !== 0) {
        return { status: 'FAILED', errorCode: 'IM_CONNECTIVITY_TEST_FAILED' };
      }
      const status = String(json.status ?? '').toLowerCase();
      if (status === 'confirmed' || status === 'confirm') {
        const ilinkUserId = json.ilink_user_id;
        const externalUserId =
          typeof ilinkUserId === 'string'
            ? ilinkUserId
            : typeof ilinkUserId === 'number'
              ? String(ilinkUserId)
              : null;
        const ilinkBotIdRaw = json.ilink_bot_id;
        const ilinkBotId =
          typeof ilinkBotIdRaw === 'string'
            ? ilinkBotIdRaw
            : typeof ilinkBotIdRaw === 'number'
              ? String(ilinkBotIdRaw)
              : null;
        return {
          status: 'CONFIRMED',
          botToken: typeof json.bot_token === 'string' ? json.bot_token : null,
          ilinkBotId,
          externalUserId,
          displayName: typeof json.nickname === 'string' ? json.nickname : null,
          baseUrl: typeof json.baseurl === 'string' ? json.baseurl : null,
        };
      }
      if (status === 'scaned' || status === 'scanned') return { status: 'SCANNED' };
      if (status === 'expired' || status === 'expire') return { status: 'EXPIRED' };
      if (status === 'failed' || status === 'error') {
        return { status: 'FAILED', errorCode: 'IM_CONNECTIVITY_TEST_FAILED' };
      }
      return { status: 'PENDING', transient: false };
    } catch {
      return { status: 'PENDING', transient: true };
    }
  },

  async sendMessage(
    connection: ImConnectionLike,
    credentials: Record<string, string>,
    input: ImSendMessageInput,
  ): Promise<ImPlatformSendResult> {
    try {
      const token = credentials.botToken ?? botTokenFromCredential(credentials as Record<string, unknown>);
      const to = input.externalUserId ?? input.channelId;
      if (!input.contextToken) {
        return {
          ok: false,
          errorCode: 'wechat-context-token-missing',
          errorKind: 'context_missing',
          retryable: false,
        };
      }
      const response = await platformFetch(`${this.baseUrl()}/ilink/bot/sendmessage`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to_user_id: to,
          context_token: input.contextToken,
          message_type: 2,
          message_state: 2,
          item_list: [{ type: 1, text_item: { text: input.text } }],
        }),
      });
      const json = await safeJson(response);
      if (response.status === 400 && /context|token/i.test(JSON.stringify(json))) {
        return {
          ok: false,
          statusCode: response.status,
          errorCode: 'wechat-context-token-expired',
          errorKind: 'context_expired',
          retryable: false,
        };
      }
      const ok = response.ok && (json.ret === undefined || json.ret === 0);
      return {
        ok,
        messageId: typeof json.message_id === 'string' ? json.message_id : null,
        statusCode: response.status,
        errorCode: ok ? null : 'IM_PLATFORM_REJECTED',
        errorKind: ok ? undefined : response.status >= 500 ? 'transient' : 'rejected',
        retryable: response.status >= 500,
      };
    } catch (err) {
      return normalizeNetworkError(err);
    }
  },

  async getUpdates(connection, credentials, cursor) {
    try {
      const token = credentials.botToken ?? botTokenFromCredential(credentials as Record<string, unknown>);
      // 长轮询服务端可能挂起 25s：HTTP 超时必须大于服务端 timeout（避免每次空轮询必然超时）
      const response = await platformFetch(
        `${this.baseUrl()}/ilink/bot/getupdates`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ cursor: cursor ?? '', timeout: 25_000 }),
        },
        Math.max(config.imHttpTimeoutMs, 35_000),
      );
      const json = await safeJson(response);
      const messages = Array.isArray(json.msgs) ? (json.msgs as Array<Record<string, unknown>>) : [];
      const nextCursor =
        (typeof json.get_updates_buf === 'string' && json.get_updates_buf) ||
        (typeof json.next_cursor === 'string' && json.next_cursor) ||
        cursor;
      return { ok: response.ok, messages, nextCursor };
    } catch {
      return { ok: false, messages: [], nextCursor: cursor };
    }
  },

  async editMessage(): Promise<ImPlatformSendResult> {
    return { ok: false, errorCode: 'IM_PLATFORM_REJECTED', errorKind: 'rejected', retryable: false };
  },
};

export interface WechatCredentialPayload {
  bot_token?: string;
  ilink_bot_id?: string;
  ilink_user_id?: string;
  base_url?: string;
}
