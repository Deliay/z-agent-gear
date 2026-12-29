import { config } from '../../../config/index.js';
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

async function wecomToken(connection: ImConnectionLike, credentials: Record<string, string>): Promise<string | null> {
  try {
    const url = new URL(`${config.imWecomApiBaseUrl}/cgi-bin/gettoken`);
    url.searchParams.set('corpid', String(connection.publicConfig?.corpId ?? ''));
    url.searchParams.set('corpsecret', credentials.corpSecret ?? '');
    const response = await platformFetch(url.toString());
    const json = await safeJson(response);
    if (response.ok && json.errcode === 0 && typeof json.access_token === 'string') {
      return json.access_token;
    }
    return null;
  } catch {
    return null;
  }
}

export const wecomPlatformClient: ImPlatformClient = {
  platform: 'WECOM',
  baseUrl: () => config.imWecomApiBaseUrl,

  async testConnectivity(connection, credentials): Promise<ImPlatformTestResult> {
    try {
      const url = new URL(`${this.baseUrl()}/cgi-bin/gettoken`);
      url.searchParams.set('corpid', String(connection.publicConfig?.corpId ?? ''));
      url.searchParams.set('corpsecret', credentials.corpSecret ?? '');
      const response = await platformFetch(url.toString());
      const json = await safeJson(response);
      return {
        ok: response.ok && json.errcode === 0,
        statusCode: response.status,
        errorCode: json.errcode === 0 ? null : 'IM_PLATFORM_REJECTED',
        retryable: response.status >= 500,
      };
    } catch (err) {
      return { ok: false, errorCode: normalizeNetworkError(err).errorCode, retryable: true };
    }
  },

  async sendMessage(connection, credentials, input: ImSendMessageInput): Promise<ImPlatformSendResult> {
    try {
      const token = await wecomToken(connection, credentials);
      if (!token) return { ok: false, errorCode: 'IM_PLATFORM_REJECTED', errorKind: 'rejected', retryable: false };
      const to = input.channelId && input.channelId !== '*' ? input.channelId : input.externalUserId;
      const body = input.card
        ? {
            touser: to,
            agentid: Number(connection.publicConfig?.agentId ?? 0),
            msgtype: 'template_card',
            template_card: input.card,
          }
        : {
            touser: to,
            agentid: Number(connection.publicConfig?.agentId ?? 0),
            msgtype: 'text',
            text: { content: input.text },
          };
      const response = await platformFetch(`${this.baseUrl()}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await safeJson(response);
      const ok = response.ok && json.errcode === 0;
      return {
        ok,
        messageId: typeof json.msgid === 'string' ? json.msgid : null,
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
      const token = await wecomToken(connection, credentials);
      if (!token) return { ok: false, errorCode: 'IM_PLATFORM_REJECTED', errorKind: 'rejected', retryable: false };
      const to = input.channelId && input.channelId !== '*' ? input.channelId : input.externalUserId;
      const response = await platformFetch(
        `${this.baseUrl()}/cgi-bin/message/update_template_card?access_token=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            touser: to,
            agentid: Number(connection.publicConfig?.agentId ?? 0),
            msgid: messageId,
            template_card: input.card ?? { type: 'text_notice', main_title: { title: input.text } },
          }),
        },
      );
      const json = await safeJson(response);
      const ok = response.ok && json.errcode === 0;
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
};
