import { describe, it, expect, vi, afterEach } from 'vitest';
import { slackPlatformClient } from './slack-platform-client.js';

const connection = { _id: 'c1', platform: 'SLACK' as const, mode: 'EVENTS_API' as const, publicConfig: { clientId: 'cid' } };
const creds = { botToken: 'xoxb-1', signingSecret: 'sign-1', appToken: 'xapp-1', clientSecret: 'csecret-1' };

function mockFetch(handler: (url: string, init: RequestInit) => Record<string, unknown>) {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const result = handler(url, init ?? {});
    const status = typeof result.status === 'number' ? result.status : 200;
    return new Response(JSON.stringify(result.body ?? result), { status });
  });
  return spy;
}

afterEach(() => vi.restoreAllMocks());

describe('SlackPlatformClient 官方协议', () => {
  it('auth.test / chat.postMessage / chat.update 使用正确端点与 bearer；DM 目标不误走 channel 参数', async () => {
    const spy = mockFetch((url, init) => {
      if (url.endsWith('/auth.test')) return { ok: true };
      if (url.endsWith('/chat.postMessage')) return { ok: true, ts: '170.1' };
      if (url.endsWith('/chat.update')) return { ok: true, ts: '170.1' };
      return { ok: false };
    });
    expect((await slackPlatformClient.testConnectivity(connection, creds)).ok).toBe(true);
    expect(String(spy.mock.calls[0][0])).toContain('/auth.test');

    const sentDm = await slackPlatformClient.sendMessage(connection, creds, { externalUserId: 'U1', text: 'hi' });
    expect(sentDm.ok).toBe(true);
    const dmCall = spy.mock.calls.find(([url]) => String(url).endsWith('/chat.postMessage'))!;
    expect((dmCall[1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer xoxb-1' });
    expect(JSON.parse(String((dmCall[1] as RequestInit).body))).toMatchObject({ channel: 'U1', text: 'hi' });

    await slackPlatformClient.sendMessage(connection, creds, { channelId: 'C1', text: 'channel' });
    const channelCall = spy.mock.calls.filter(([url]) => String(url).endsWith('/chat.postMessage')).pop()!;
    expect(JSON.parse(String((channelCall[1] as RequestInit).body)).channel).toBe('C1');

    const edited = await slackPlatformClient.editMessage(connection, creds, '170.1', { channelId: 'C1', text: 'updated' });
    expect(edited.ok).toBe(true);
    expect(spy.mock.calls.some(([url]) => String(url).endsWith('/chat.update'))).toBe(true);
  });

  it('OAuth authorize/ exchange 遵循官方 v2：authorize 根域、exchange 表单带 client_id/client_secret', async () => {
    mockFetch((url) => {
      if (url.endsWith('/oauth.v2.access')) return { ok: true, authed_user: { id: 'U-OAUTH', name: 'OAuth' } };
      return { ok: false };
    });
    const exchanged = await slackPlatformClient.exchangeOAuth!(connection, creds, {
      code: 'code-1', state: 's1', redirectUri: 'http://localhost:10001/api/im/oauth/c1/callback',
    });
    expect(exchanged).toMatchObject({ ok: true, externalUserId: 'U-OAUTH' });
    const call = vi.mocked(globalThis.fetch).mock.calls[0];
    expect(String(call[0])).toContain('/oauth.v2.access');
    const body = String((call[1] as RequestInit).body);
    expect(body).toContain('client_id=cid');
    expect(body).toContain('client_secret=csecret-1');
    expect(body).not.toContain('signingSecret');
    expect((call[1] as RequestInit).headers).not.toHaveProperty('Authorization');
  });
});
