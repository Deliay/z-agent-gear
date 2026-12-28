import { describe, it, expect, vi, afterEach } from 'vitest';
import { wechatPlatformClient } from './wechat-platform-client.js';

const connection = { _id: 'c1', platform: 'WECHAT' as const, mode: 'ILINK_POLLING' as const, publicConfig: {} };
const creds = { botToken: 'bot-token-1' };

function mockFetch(handler: (url: string, init: RequestInit) => Record<string, unknown>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const result = handler(url, init ?? {});
    const status = typeof result.status === 'number' ? result.status : 200;
    return new Response(JSON.stringify(result.body ?? result), { status });
  });
}

afterEach(() => vi.restoreAllMocks());

describe('WechatPlatformClient 个人微信 iLink 协议', () => {
  it('getupdates 长轮询 HTTP 超时大于服务端 25s（避免每次必然超时）并基于游标请求', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    mockFetch((url) => {
      if (url.includes('/getupdates')) return { ret: 0, msgs: [], get_updates_buf: 'cursor-next' };
      return { ret: 1 };
    });
    const result = await wechatPlatformClient.getUpdates!(connection, creds, 'cursor-old');
    expect(result).toMatchObject({ ok: true, nextCursor: 'cursor-next' });
    expect(timeoutSpy).toHaveBeenCalledWith(35000);
    const call = vi.mocked(globalThis.fetch).mock.calls[0];
    expect(JSON.parse(String((call[1] as RequestInit).body))).toMatchObject({ cursor: 'cursor-old', timeout: 25000 });
  });

  it('二维码申请/轮询映射、context_token 缺失与过期归一', async () => {
    mockFetch((url) => {
      if (url.includes('/get_bot_qrcode')) return { ret: 0, qrcode: 'qr', qrcode_img_content: 'data:image/png;base64,AA' };
      if (url.includes('/get_qrcode_status')) return { body: { status: 'confirmed', bot_token: 'bt', ilink_bot_id: 'ib', ilink_user_id: 'iu' } };
      if (url.includes('/sendmessage')) return { status: 400, body: { ret: -1, err: 'context_token expired' } };
      return { ret: 1 };
    });
    const started = await wechatPlatformClient.startQrAuth!(connection);
    expect(started).toMatchObject({ ok: true, qrContent: 'qr' });
    const polled = await wechatPlatformClient.pollQrAuth!(connection, 'qr');
    expect(polled).toMatchObject({ status: 'CONFIRMED', botToken: 'bt', externalUserId: 'iu' });
    const missing = await wechatPlatformClient.sendMessage(connection, creds, { externalUserId: 'u', text: 'hi' });
    expect(missing).toMatchObject({ ok: false, errorKind: 'context_missing' });
    const expired = await wechatPlatformClient.sendMessage(connection, creds, { externalUserId: 'u', text: 'hi', contextToken: 'ctx' });
    expect(expired).toMatchObject({ ok: false, errorKind: 'context_expired', retryable: false });
  });
});
