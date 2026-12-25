import { describe, it, expect, vi, afterEach } from 'vitest';
import { feishuPlatformClient } from './feishu-platform-client.js';

const connection = { _id: 'c1', platform: 'FEISHU' as const, mode: 'WEBHOOK' as const, publicConfig: { appId: 'cli_1' } };
const creds = { appSecret: 'secret-1', verificationToken: 'vt', encryptKey: 'ek' };

function mockFetch(handler: (url: string, init: RequestInit) => Record<string, unknown>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const result = handler(url, init ?? {});
    const status = typeof result.status === 'number' ? result.status : 200;
    return new Response(JSON.stringify(result.body ?? result), { status });
  });
}

afterEach(() => vi.restoreAllMocks());

describe('FeishuPlatformClient 官方协议与 DM 目标', () => {
  it('无 channelId 时 DM 使用 receive_id_type=open_id；有 channelId 用 chat_id', async () => {
    const spy = mockFetch((url) => {
      if (url.endsWith('/tenant_access_token/internal')) return { code: 0, tenant_access_token: 'tenant-token' };
      if (url.includes('/im/v1/messages')) return { code: 0, data: { message_id: 'om1' } };
      return { code: 1 };
    });
    expect((await feishuPlatformClient.testConnectivity(connection, creds)).ok).toBe(true);
    await feishuPlatformClient.sendMessage(connection, creds, { externalUserId: 'ou_1', text: 'hi' });
    const dmCall = spy.mock.calls.find(([url]) => String(url).includes('/im/v1/messages'))!;
    expect(String(dmCall[0])).toContain('receive_id_type=open_id');
    expect(JSON.parse(String((dmCall[1] as RequestInit).body))).toMatchObject({ receive_id: 'ou_1', msg_type: 'text' });
    expect((dmCall[1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer tenant-token' });

    spy.mockClear();
    await feishuPlatformClient.sendMessage(connection, creds, { channelId: 'oc_1', text: 'group' });
    const groupCall = spy.mock.calls.find(([url]) => String(url).includes('/im/v1/messages'))!;
    expect(String(groupCall[0])).toContain('receive_id_type=chat_id');
    expect(JSON.parse(String((groupCall[1] as RequestInit).body))).toMatchObject({ receive_id: 'oc_1' });
  });

  it('OAuth exchange 先 app_access_token 再带 Bearer 调官方 oidc access_token', async () => {
    const spy = mockFetch((url) => {
      if (url.endsWith('/auth/v3/app_access_token/internal')) return { code: 0, app_access_token: 'app-token' };
      if (url.endsWith('/authen/v1/oidc/access_token')) return { code: 0, data: { open_id: 'ou-oauth', name: 'Feishu User' } };
      return { code: 1 };
    });
    const result = await feishuPlatformClient.exchangeOAuth!(connection, creds, {
      code: 'code', state: 's', redirectUri: 'http://localhost:10001/api/im/oauth/c1/callback',
    });
    expect(result).toMatchObject({ ok: true, externalUserId: 'ou-oauth', displayName: 'Feishu User' });
    expect(spy.mock.calls.map(([u]) => String(u))).toEqual([
      expect.stringContaining('/auth/v3/app_access_token/internal'),
      expect.stringContaining('/authen/v1/oidc/access_token'),
    ]);
    const oidcInit = spy.mock.calls[1][1] as RequestInit;
    expect(oidcInit.headers).toMatchObject({ Authorization: 'Bearer app-token' });
  });
});
