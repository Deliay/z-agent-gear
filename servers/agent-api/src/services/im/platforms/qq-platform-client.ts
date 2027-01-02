import { config } from '../../../config/index.js';
import { resolveQqSecret } from '../qq-secret.js';
import {
  normalizeNetworkError,
  platformFetch,
  safeJson,
  type ImConnectionLike,
  type ImPlatformClient,
  type ImPlatformSendResult,
  type ImPlatformTestResult,
  type ImSendMessageInput,
} from '../im-platform-client.js';

async function qqAccessToken(connection: ImConnectionLike, credentials: Record<string, string>): Promise<string | null> {
  try {
    const response = await platformFetch(`${config.imQqApiBaseUrl}/app/getAppAccessToken`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: String(connection.publicConfig?.appId ?? ''),
        clientSecret: resolveQqSecret(credentials),
      }),
    });
    const json = await safeJson(response);
    if (response.ok && typeof json.access_token === 'string') return json.access_token;
    return null;
  } catch {
    return null;
  }
}

export const qqPlatformClient: ImPlatformClient = {
  platform: 'QQ',
  baseUrl: () => config.imQqApiBaseUrl,

  async testConnectivity(connection, credentials): Promise<ImPlatformTestResult> {
    try {
      const response = await platformFetch(`${this.baseUrl()}/app/getAppAccessToken`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appId: String(connection.publicConfig?.appId ?? ''),
          clientSecret: resolveQqSecret(credentials),
        }),
      });
      const json = await safeJson(response);
      return {
        ok: response.ok && typeof json.access_token === 'string',
        statusCode: response.status,
        errorCode: typeof json.access_token === 'string' ? null : 'IM_PLATFORM_REJECTED',
        retryable: response.status >= 500,
      };
    } catch (err) {
      return { ok: false, errorCode: normalizeNetworkError(err).errorCode, retryable: true };
    }
  },

  async sendMessage(connection, credentials, input: ImSendMessageInput): Promise<ImPlatformSendResult> {
    try {
      const token = await qqAccessToken(connection, credentials);
      if (!token) return { ok: false, errorCode: 'IM_PLATFORM_REJECTED', errorKind: 'rejected', retryable: false };
      const targetKind =
        input.targetKind ??
        (input.channelId && input.channelId !== '*'
          ? 'GROUP'
          : 'USER');
      const channelTarget = input.channelId && input.channelId !== '*' ? input.channelId : '';
      const userTarget = input.externalUserId || (input.channelId && input.channelId !== '*' ? input.channelId : '');
      let path = '';
      if (targetKind === 'CHANNEL') {
        if (!channelTarget) {
          return { ok: false, errorCode: 'IM_PLATFORM_REJECTED', errorKind: 'rejected', retryable: false };
        }
        // QQ 官方频道（guild channel）消息端点为 /channels/{channel_id}/messages
        path = `${this.baseUrl()}/channels/${channelTarget}/messages`;
      } else if (targetKind === 'GROUP') {
        if (!channelTarget) {
          return { ok: false, errorCode: 'IM_PLATFORM_REJECTED', errorKind: 'rejected', retryable: false };
        }
        path = `${this.baseUrl()}/v2/groups/${channelTarget}/messages`;
      } else {
        if (!userTarget) {
          return { ok: false, errorCode: 'IM_PLATFORM_REJECTED', errorKind: 'rejected', retryable: false };
        }
        // QQ 官方 C2C 私聊端点为 /v2/users/{openid}/messages
        path = `${this.baseUrl()}/v2/users/${userTarget}/messages`;
      }
      const body: Record<string, unknown> = {
        content: input.text,
        msg_type: 0,
        ...(input.replyToMessageId ? { msg_id: input.replyToMessageId, msg_seq: input.msgSeq ?? 1 } : {}),
      };
      const cardButtons = Array.isArray((input.card as { buttons?: unknown } | null | undefined)?.buttons)
        ? ((input.card as { buttons?: Array<{ label?: string; data?: string }> }).buttons ?? [])
        : null;
      if (cardButtons && cardButtons.length > 0) {
        body.keyboard = {
          content: {
            rows: [
              cardButtons.map((button) => ({
                label: button.label ?? '',
                data: button.data ?? '',
                type: 2,
                visited_label: button.label ?? '',
              })),
            ],
          },
        };
        body.buttons = cardButtons;
      }
      const response = await platformFetch(path, {
        method: 'POST',
        headers: {
          Authorization: `QQBot ${token}`,
          'X-Union-Appid': String(connection.publicConfig?.appId ?? ''),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      const json = await safeJson(response);
      if (response.status === 429 || json.code === 22009) {
        return { ok: false, statusCode: response.status, errorCode: 'QQ_QUOTA_EXHAUSTED', errorKind: 'quota_exhausted', retryable: false };
      }
      const ok = response.ok;
      return {
        ok,
        messageId: typeof json.id === 'string' ? json.id : null,
        statusCode: response.status,
        errorCode: ok ? null : 'IM_PLATFORM_REJECTED',
        errorKind: ok ? undefined : response.status >= 500 ? 'transient' : 'rejected',
        retryable: response.status >= 500,
      };
    } catch (err) {
      return normalizeNetworkError(err);
    }
  },

  async editMessage(): Promise<ImPlatformSendResult> {
    return { ok: false, errorCode: 'IM_PLATFORM_REJECTED', errorKind: 'rejected', retryable: false };
  },
};
