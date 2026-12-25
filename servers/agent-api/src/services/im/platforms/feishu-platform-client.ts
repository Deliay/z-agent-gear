import { config } from '../../../config/index.js';
import {
  normalizeNetworkError,
  platformFetch,
  safeJson,
  type ImConnectionLike,
  type ImOAuthExchangeInput,
  type ImOAuthExchangeResult,
  type ImPlatformClient,
  type ImPlatformSendResult,
  type ImPlatformTestResult,
  type ImSendMessageInput,
} from '../im-platform-client.js';

async function feishuToken(connection: ImConnectionLike, credentials: Record<string, string>): Promise<string | null> {
  try {
    const response = await platformFetch(`${config.imFeishuApiBaseUrl}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: String(connection.publicConfig?.appId ?? ''),
        app_secret: credentials.appSecret ?? '',
      }),
    });
    const json = await safeJson(response);
    if (response.ok && json.code === 0 && typeof json.tenant_access_token === 'string') {
      return json.tenant_access_token;
    }
    return null;
  } catch {
    return null;
  }
}

export const feishuPlatformClient: ImPlatformClient = {
  platform: 'FEISHU',
  baseUrl: () => config.imFeishuApiBaseUrl,

  async testConnectivity(connection, credentials): Promise<ImPlatformTestResult> {
    try {
      const response = await platformFetch(`${this.baseUrl()}/auth/v3/tenant_access_token/internal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          app_id: String(connection.publicConfig?.appId ?? ''),
          app_secret: credentials.appSecret ?? '',
        }),
      });
      const json = await safeJson(response);
      return {
        ok: response.ok && json.code === 0,
        statusCode: response.status,
        errorCode: json.code === 0 ? null : 'IM_PLATFORM_REJECTED',
        retryable: response.status >= 500,
      };
    } catch (err) {
      return { ok: false, errorCode: normalizeNetworkError(err).errorCode, retryable: true };
    }
  },

  async sendMessage(connection, credentials, input: ImSendMessageInput): Promise<ImPlatformSendResult> {
    try {
      const token = await feishuToken(connection, credentials);
      if (!token) return { ok: false, errorCode: 'IM_PLATFORM_REJECTED', errorKind: 'rejected', retryable: false };
      const receiveId = input.channelId && input.channelId !== '*' ? input.channelId : input.externalUserId;
      const content = input.card
        ? { msg_type: 'interactive', content: JSON.stringify(input.card) }
        : { msg_type: 'text', content: JSON.stringify({ text: input.text }) };
      const response = await platformFetch(
        `${this.baseUrl()}/im/v1/messages?receive_id_type=${input.channelId && input.channelId !== '*' ? 'chat_id' : 'open_id'}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ receive_id: receiveId, ...content }),
        },
      );
      const json = await safeJson(response);
      const data = (json.data ?? {}) as Record<string, unknown>;
      const ok = response.ok && json.code === 0;
      return {
        ok,
        messageId: typeof data.message_id === 'string' ? data.message_id : null,
        statusCode: response.status,
        errorCode: ok ? null : 'IM_PLATFORM_REJECTED',
        errorKind: ok ? undefined : response.status >= 500 ? 'transient' : 'rejected',
        retryable: response.status >= 500,
      };
    } catch (err) {
      return normalizeNetworkError(err);
    }
  },

  async editMessage(connection, credentials, messageId, input): Promise<ImPlatformSendResult> {
    try {
      const token = await feishuToken(connection, credentials);
      if (!token) return { ok: false, errorCode: 'IM_PLATFORM_REJECTED', errorKind: 'rejected', retryable: false };
      const content = input.card
        ? { msg_type: 'interactive', content: JSON.stringify(input.card) }
        : { msg_type: 'text', content: JSON.stringify({ text: input.text }) };
      const response = await platformFetch(`${this.baseUrl()}/im/v1/messages/${messageId}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(content),
      });
      const json = await safeJson(response);
      const ok = response.ok && json.code === 0;
      return {
        ok,
        messageId,
        statusCode: response.status,
        errorCode: ok ? null : 'IM_PLATFORM_REJECTED',
        errorKind: ok ? undefined : response.status >= 500 ? 'transient' : 'rejected',
        retryable: response.status >= 500,
      };
    } catch (err) {
      return normalizeNetworkError(err);
    }
  },

  async exchangeOAuth(connection, credentials, input: ImOAuthExchangeInput): Promise<ImOAuthExchangeResult> {
    try {
      const appTokenRes = await platformFetch(`${this.baseUrl()}/auth/v3/app_access_token/internal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          app_id: String(connection.publicConfig?.appId ?? ''),
          app_secret: credentials.appSecret ?? '',
        }),
      });
      const appTokenJson = await safeJson(appTokenRes);
      const appAccessToken =
        typeof appTokenJson.app_access_token === 'string' ? appTokenJson.app_access_token : '';
      if (!appTokenRes.ok || !appAccessToken) {
        return { ok: false, errorCode: 'IM_PLATFORM_REJECTED' };
      }
      const response = await platformFetch(`${this.baseUrl()}/authen/v1/oidc/access_token`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${appAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code: input.code,
          redirect_uri: input.redirectUri,
        }),
      });
      const json = await safeJson(response);
      const data = (json.data ?? json) as Record<string, unknown>;
      if (response.ok && json.code === 0 && (typeof data.open_id === 'string' || typeof data.user_id === 'string')) {
        return {
          ok: true,
          externalUserId: String(data.open_id ?? data.user_id),
          displayName: data.name ? String(data.name) : null,
        };
      }
      return { ok: false, errorCode: 'IM_PLATFORM_REJECTED' };
    } catch (err) {
      return { ok: false, errorCode: normalizeNetworkError(err).errorCode ?? null };
    }
  },
};
