import { config } from '../../../config/index.js';
import {
  normalizeNetworkError,
  platformFetch,
  safeJson,
  type ImConnectionLike,
  type ImCredentials,
  type ImOAuthExchangeInput,
  type ImOAuthExchangeResult,
  type ImPlatformClient,
  type ImPlatformSendResult,
  type ImPlatformTestResult,
  type ImSendMessageInput,
} from '../im-platform-client.js';

async function slackPost(
  url: string,
  token: string,
  body: Record<string, unknown> | URLSearchParams,
): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  const isForm = body instanceof URLSearchParams;
  const response = await platformFetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(isForm
        ? { 'Content-Type': 'application/x-www-form-urlencoded' }
        : { 'Content-Type': 'application/json; charset=utf-8' }),
    },
    body: isForm ? body.toString() : JSON.stringify(body),
  });
  const json = await safeJson(response);
  return { ok: response.ok && json.ok !== false, status: response.status, json };
}

export const slackPlatformClient: ImPlatformClient = {
  platform: 'SLACK',
  baseUrl: () => config.imSlackApiBaseUrl,

  async testConnectivity(connection, credentials): Promise<ImPlatformTestResult> {
    try {
      const response = await platformFetch(`${this.baseUrl()}/auth.test`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${credentials.botToken ?? ''}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'token=' + encodeURIComponent(credentials.botToken ?? ''),
      });
      const json = await safeJson(response);
      return {
        ok: response.ok && json.ok === true,
        statusCode: response.status,
        errorCode: json.ok === true ? null : 'IM_PLATFORM_REJECTED',
        retryable: response.status >= 500,
      };
    } catch (err) {
      const normalized = normalizeNetworkError(err);
      return { ok: false, errorCode: normalized.errorCode, retryable: true };
    }
  },

  async sendMessage(connection, credentials, input: ImSendMessageInput): Promise<ImPlatformSendResult> {
    try {
      const channel = input.channelId && input.channelId !== '*' ? input.channelId : input.externalUserId;
      const payload: Record<string, unknown> = {
        channel,
        text: input.text,
        ...(input.threadKey ? { thread_ts: input.threadKey } : {}),
        ...(input.card ? { blocks: input.card.blocks ?? [input.card] } : {}),
      };
      const { ok, status, json } = await slackPost(
        `${this.baseUrl()}/chat.postMessage`,
        credentials.botToken ?? '',
        payload,
      );
      return {
        ok,
        messageId: (json.ts as string) ?? (json.message && (json.message as Record<string, unknown>).ts as string) ?? null,
        statusCode: status,
        errorCode: ok ? null : 'IM_PLATFORM_REJECTED',
        errorKind: ok ? undefined : status >= 500 ? 'transient' : 'rejected',
        retryable: status >= 500,
      };
    } catch (err) {
      return normalizeNetworkError(err);
    }
  },

  async editMessage(connection, credentials, messageId, input): Promise<ImPlatformSendResult> {
    try {
      const channel = input.channelId && input.channelId !== '*' ? input.channelId : input.externalUserId;
      const { ok, status } = await slackPost(`${this.baseUrl()}/chat.update`, credentials.botToken ?? '', {
        channel,
        ts: messageId,
        text: input.text,
        ...(input.card ? { blocks: input.card.blocks ?? [input.card] } : {}),
      });
      return {
        ok,
        messageId,
        statusCode: status,
        errorCode: ok ? null : 'IM_PLATFORM_REJECTED',
        errorKind: ok ? undefined : status >= 500 ? 'transient' : 'rejected',
        retryable: status >= 500,
      };
    } catch (err) {
      return normalizeNetworkError(err);
    }
  },

  async openSocketMode(connection, credentials) {
    try {
      const { ok, status, json } = await slackPost(
        `${this.baseUrl()}/apps.connections.open`,
        credentials.appToken ?? '',
        new URLSearchParams(),
      );
      return {
        ok,
        statusCode: status,
        url: typeof json.url === 'string' ? json.url : undefined,
        errorCode: ok ? null : 'IM_PLATFORM_REJECTED',
      };
    } catch (err) {
      return { ok: false, errorCode: normalizeNetworkError(err).errorCode };
    }
  },

  async exchangeOAuth(connection, credentials, input: ImOAuthExchangeInput): Promise<ImOAuthExchangeResult> {
    try {
      const body = new URLSearchParams({
        code: input.code,
        redirect_uri: input.redirectUri,
        client_id: String(connection.publicConfig?.clientId ?? ''),
        client_secret: credentials.clientSecret ?? '',
        grant_type: 'authorization_code',
      });
      const response = await platformFetch(`${this.baseUrl()}/oauth.v2.access`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      const json = await safeJson(response);
      const authedUser = (json.authed_user ?? {}) as Record<string, unknown>;
      if (response.ok && json.ok !== false && authedUser.id) {
        return {
          ok: true,
          externalUserId: String(authedUser.id),
          displayName: authedUser.name ? String(authedUser.name) : null,
        };
      }
      return { ok: false, errorCode: 'IM_PLATFORM_REJECTED' };
    } catch (err) {
      return { ok: false, errorCode: normalizeNetworkError(err).errorCode ?? null };
    }
  },
};
