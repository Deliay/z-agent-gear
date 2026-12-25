import { describe, it, expect, vi, afterEach } from 'vitest';
import { wecomPlatformClient } from './wecom-platform-client.js';

const connection = { _id: 'c1', platform: 'WECOM' as const, mode: 'WEBHOOK' as const, publicConfig: { corpId: 'corp-1', agentId: '1000002' } };
const creds = { corpSecret: 'secret-1', token: 'tok', encodingAesKey: 'key' };

function mockFetch(handler: (url: string, init: RequestInit) => Record<string, unknown>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const result = handler(url, init ?? {});
    const status = typeof result.status === 'number' ? result.status : 200;
    return new Response(JSON.stringify(result.body ?? result), { status });
  });
}

afterEach(() => vi.restoreAllMocks());

describe('WecomPlatformClient 官方协议', () => {
  it('gettoken / message send（template_card）/ update_template_card', async () => {
    const spy = mockFetch((url) => {
      if (url.includes('/cgi-bin/gettoken')) return { errcode: 0, access_token: 'wc-token' };
      if (url.includes('/cgi-bin/message/send')) return { errcode: 0, msgid: 'wm1' };
      if (url.includes('/cgi-bin/message/update_template_card')) return { errcode: 0 };
      return { errcode: 1 };
    });
    expect((await wecomPlatformClient.testConnectivity(connection, creds)).ok).toBe(true);
    expect(String(spy.mock.calls[0][0])).toContain('corpid=corp-1');
    expect(String(spy.mock.calls[0][0])).toContain('corpsecret=secret-1');

    const sent = await wecomPlatformClient.sendMessage(connection, creds, {
      externalUserId: 'userid-1', text: 'hi', card: { card_type: 'button_interaction', button_list: [] },
    });
    expect(sent).toMatchObject({ ok: true, messageId: 'wm1' });
    const sendCall = spy.mock.calls.find(([u]) => String(u).includes('/message/send'))!;
    expect(JSON.parse(String((sendCall[1] as RequestInit).body))).toMatchObject({ touser: 'userid-1', msgtype: 'template_card' });
    expect((sendCall[1] as RequestInit).headers).toMatchObject({ 'Content-Type': 'application/json' });

    const edited = await wecomPlatformClient.editMessage(connection, creds, 'wm1', { externalUserId: 'userid-1', text: 'updated' });
    expect(edited.ok).toBe(true);
    expect(spy.mock.calls.some(([u]) => String(u).includes('/message/update_template_card'))).toBe(true);
  });
});
