import { describe, it, expect, vi, afterEach } from 'vitest';
import { qqPlatformClient } from './qq-platform-client.js';

const connection = { _id: 'c1', platform: 'QQ' as const, mode: 'WEBHOOK' as const, publicConfig: { appId: 'app-1' } };
const creds = { appSecret: 'secret-1', botSecret: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' };

function mockFetch(handler: (url: string, init: RequestInit) => Record<string, unknown>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const result = handler(url, init ?? {});
    const status = typeof result.status === 'number' ? result.status : 200;
    return new Response(JSON.stringify(result.body ?? result), { status });
  });
}

afterEach(() => vi.restoreAllMocks());

describe('QqPlatformClient 官方协议与 DM/频道路径', () => {
  it('DM 无 channelId 走 /v2/users/<openid>/messages；channelId 走 /v2/groups/<id>/messages；支持键盘按钮与 429 配额', async () => {
    const spy = mockFetch((url) => {
      if (url.endsWith('/app/getAppAccessToken')) return { access_token: 'qq-token' };
      if (url.includes('/v2/users/') || url.includes('/v2/groups/') || url.includes('/channels/')) return { id: 'msg-1' };
      return { ok: false };
    });
    expect((await qqPlatformClient.testConnectivity(connection, creds)).ok).toBe(true);
    await qqPlatformClient.sendMessage(connection, creds, { externalUserId: 'openid-1', text: 'hi' });
    const dm = spy.mock.calls.find(([u]) => String(u).includes('/v2/users/'))!;
    expect(String(dm[0])).toContain('/v2/users/openid-1/messages');
    expect((dm[1] as RequestInit).headers).toMatchObject({ Authorization: 'QQBot qq-token', 'X-Union-Appid': 'app-1' });
    expect(JSON.parse(String((dm[1] as RequestInit).body))).toMatchObject({ content: 'hi', msg_type: 0 });

    spy.mockClear();
    await qqPlatformClient.sendMessage(connection, creds, {
      channelId: 'group-1', text: 'group',
      card: { buttons: [{ label: '批准', data: '{"at":"tok"}' }] },
    });
    const group = spy.mock.calls.find(([u]) => String(u).includes('/v2/groups/'))!;
    const body = JSON.parse(String((group[1] as RequestInit).body));
    expect(body.keyboard.content.rows[0][0]).toMatchObject({ label: '批准', data: '{"at":"tok"}' });

    // 显式 targetKind=USER 时即使误传 channelId 也必须走用户私聊端点（不把 externalUserId 当 channelId）
    spy.mockClear();
    await qqPlatformClient.sendMessage(connection, creds, {
      targetKind: 'USER', channelId: 'group-should-ignore', externalUserId: 'openid-dm', text: 'dm',
    });
    const dmTargetCall = spy.mock.calls.find(([u]) => String(u).includes('/v2/users/openid-dm/messages'))!;
    expect(String(dmTargetCall[0])).toContain('/v2/users/openid-dm/messages');
    await qqPlatformClient.sendMessage(connection, creds, {
      targetKind: 'CHANNEL', channelId: 'guild-channel-1', externalUserId: 'u', text: 'channel',
    });
    expect(spy.mock.calls.some(([u]) => String(u).includes('/channels/guild-channel-1/messages'))).toBe(true);

    // 429 配额语义
    vi.restoreAllMocks();
    mockFetch((url) => url.includes('/app/getAppAccessToken')
      ? { body: { access_token: 'qq-token' } }
      : { status: 429, body: { code: 22009 } });
    const limited = await qqPlatformClient.sendMessage(connection, creds, { externalUserId: 'u', text: 'x' });
    expect(limited).toMatchObject({ ok: false, errorKind: 'quota_exhausted', retryable: false });
  });
});
