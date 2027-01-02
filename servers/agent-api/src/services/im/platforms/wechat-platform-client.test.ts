import { describe, it, expect, vi, afterEach } from 'vitest';
import { wechatPlatformClient } from './wechat-platform-client.js';

const connection = { _id: 'c1', platform: 'WECHAT' as const, mode: 'ILINK_POLLING' as const, publicConfig: {} };
const creds = { botToken: 'bot-token-1' };

type MockReply = {
  status?: number;
  body?: unknown;
  rawBody?: string;
};

function mockFetch(handler: (url: string, init: RequestInit) => MockReply | Promise<MockReply>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const reply = await handler(url, init ?? {});
    const status = reply.status ?? 200;
    const text =
      reply.rawBody !== undefined
        ? reply.rawBody
        : JSON.stringify(reply.body ?? {});
    return new Response(text, { status });
  });
}

afterEach(() => vi.restoreAllMocks());

describe('WechatPlatformClient 个人微信 iLink 协议', () => {
  it('getupdates 长轮询 HTTP 超时大于服务端 25s（避免每次必然超时）并基于游标请求', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    mockFetch((url) => {
      if (url.includes('/getupdates')) return { body: { ret: 0, msgs: [], get_updates_buf: 'cursor-next' } };
      return { body: { ret: 1 } };
    });
    const result = await wechatPlatformClient.getUpdates!(connection, creds, 'cursor-old');
    expect(result).toMatchObject({ ok: true, nextCursor: 'cursor-next' });
    expect(timeoutSpy).toHaveBeenCalledWith(35000);
    const call = vi.mocked(globalThis.fetch).mock.calls[0];
    expect(JSON.parse(String((call[1] as RequestInit).body))).toMatchObject({ cursor: 'cursor-old', timeout: 25000 });
  });

  it('get_bot_qrcode 使用 GET ?bot_type=3，分离 pollToken 与 qrContent，不产出 qrImageDataUrl', async () => {
    mockFetch(() => ({
      body: {
        ret: 0,
        qrcode: 'poll-token-1',
        qrcode_img_content: 'https://liteapp.weixin.qq.com/q/demo',
      },
    }));
    const started = await wechatPlatformClient.startQrAuth!(connection);
    expect(started).toEqual({
      ok: true,
      qrContent: 'https://liteapp.weixin.qq.com/q/demo',
      pollToken: 'poll-token-1',
    });
    expect('qrImageDataUrl' in started).toBe(false);
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0]!;
    expect(String(url)).toMatch(/\/ilink\/bot\/get_bot_qrcode\?bot_type=3$/);
    expect((init as RequestInit).method).toBe('GET');
    expect((init as RequestInit).body).toBeUndefined();
  });

  it('get_bot_qrcode 省略 ret 视为成功；非零 ret/非 ok/缺字段失败', async () => {
    mockFetch(() => ({
      body: { qrcode: 'poll-token-2', qrcode_img_content: 'https://liteapp.weixin.qq.com/q/demo-2' },
    }));
    const omitted = await wechatPlatformClient.startQrAuth!(connection);
    expect(omitted).toMatchObject({
      ok: true,
      pollToken: 'poll-token-2',
      qrContent: 'https://liteapp.weixin.qq.com/q/demo-2',
    });

    const variants: MockReply[] = [
      { status: 500, body: { ret: 0 } },
      { body: { ret: -1, qrcode: 'x', qrcode_img_content: 'https://x' } },
      { body: { ret: 0, qrcode: '', qrcode_img_content: 'https://x' } },
      { body: { ret: 0, qrcode: 'x', qrcode_img_content: '' } },
      { body: { ret: 0, qrcode: 'x' } },
      { body: { ret: 0, qrcode_img_content: 'https://x' } },
    ];
    for (const variant of variants) {
      vi.restoreAllMocks();
      mockFetch(() => variant);
      const result = await wechatPlatformClient.startQrAuth!(connection);
      expect(result.ok).toBe(false);
    }
  });

  it('get_qrcode_status 使用 GET ?qrcode=<encoded> + iLink-App-ClientVersion: 1，超时取 max(imHttpTimeoutMs,40000)', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    mockFetch(() => ({ body: { ret: 0, status: 'wait' } }));
    const result = await wechatPlatformClient.pollQrAuth!(connection, 'tok/+= &');
    expect(result).toEqual({ status: 'PENDING', transient: false });
    expect(timeoutSpy).toHaveBeenCalledWith(40000);
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0]!;
    expect(String(url)).toMatch(
      /\/ilink\/bot\/get_qrcode_status\?qrcode=tok%2F%2B%3D%20%26$/,
    );
    const requestInit = init as RequestInit;
    expect(requestInit.method).toBe('GET');
    expect(requestInit.body).toBeUndefined();
    expect(requestInit.headers).toMatchObject({ 'iLink-App-ClientVersion': '1' });
  });

  it('外部 AbortSignal 透传并与超时信号合并', async () => {
    const controller = new AbortController();
    controller.abort();
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    mockFetch((_url, init) => {
      expect(init.signal?.aborted).toBe(true);
      throw new DOMException('aborted', 'AbortError');
    });
    const result = await wechatPlatformClient.pollQrAuth!(connection, 'tok', {
      signal: controller.signal,
    });
    expect(result).toEqual({ status: 'PENDING', transient: true });
    expect(timeoutSpy).toHaveBeenCalledWith(40000);
  });

  it.each([408, 429, 500, 503])('HTTP %i 视为瞬态 PENDING', async (status) => {
    mockFetch(() => ({ status, body: { ret: -1 } }));
    const result = await wechatPlatformClient.pollQrAuth!(connection, 'tok');
    expect(result).toEqual({ status: 'PENDING', transient: true });
  });

  it.each([400, 401, 403, 404, 405])('HTTP %i（除 408/429 的 4xx）为显式拒绝 FAILED', async (status) => {
    mockFetch(() => ({ status, body: { ret: -1 } }));
    const result = await wechatPlatformClient.pollQrAuth!(connection, 'tok');
    expect(result).toEqual({ status: 'FAILED', errorCode: 'IM_CONNECTIVITY_TEST_FAILED' });
  });

  it.each([
    ['TimeoutError', new DOMException('timed out', 'TimeoutError')],
    ['AbortError', new DOMException('aborted', 'AbortError')],
    ['network', new TypeError('fetch failed')],
  ])('%s 视为瞬态 PENDING（不写 FAILED）', async (_label, error) => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(error);
    const result = await wechatPlatformClient.pollQrAuth!(connection, 'tok');
    expect(result).toEqual({ status: 'PENDING', transient: true });
  });

  it.each([
    ['empty body', { rawBody: '' }],
    ['not-json body', { rawBody: 'not-json' }],
    ['null json', { rawBody: 'null' }],
  ])('%s 视为瞬态 PENDING', async (_label, reply) => {
    mockFetch(() => reply);
    const result = await wechatPlatformClient.pollQrAuth!(connection, 'tok');
    expect(result).toEqual({ status: 'PENDING', transient: true });
  });

  it('省略 ret/ret=0 成功；非零 ret 显式拒绝 FAILED', async () => {
    mockFetch(() => ({ body: { status: 'scaned' } }));
    expect(await wechatPlatformClient.pollQrAuth!(connection, 'tok')).toEqual({ status: 'SCANNED' });

    vi.restoreAllMocks();
    mockFetch(() => ({ body: { ret: 0, status: 'scanned' } }));
    expect(await wechatPlatformClient.pollQrAuth!(connection, 'tok')).toEqual({ status: 'SCANNED' });

    vi.restoreAllMocks();
    mockFetch(() => ({ body: { ret: 1, status: 'confirmed' } }));
    expect(await wechatPlatformClient.pollQrAuth!(connection, 'tok')).toEqual({
      status: 'FAILED',
      errorCode: 'IM_CONNECTIVITY_TEST_FAILED',
    });

    vi.restoreAllMocks();
    mockFetch(() => ({ body: { ret: -1, status: 'wait' } }));
    expect(await wechatPlatformClient.pollQrAuth!(connection, 'tok')).toEqual({
      status: 'FAILED',
      errorCode: 'IM_CONNECTIVITY_TEST_FAILED',
    });
  });

  it('状态归一：confirmed/confirm、scaned/scanned、expired/expire、failed/error、其他非终态', async () => {
    const expectStatus = async (body: Record<string, unknown>, expected: Record<string, unknown>) => {
      vi.restoreAllMocks();
      mockFetch(() => ({ body: { ret: 0, ...body } }));
      expect(await wechatPlatformClient.pollQrAuth!(connection, 'tok')).toEqual(expected);
    };

    await expectStatus(
      {
        status: 'confirmed',
        bot_token: 'bt',
        ilink_bot_id: 'ib',
        ilink_user_id: 12345,
        nickname: 'WeChat',
        baseurl: 'https://ilink.example.com/base',
      },
      {
        status: 'CONFIRMED',
        botToken: 'bt',
        ilinkBotId: 'ib',
        externalUserId: '12345',
        displayName: 'WeChat',
        baseUrl: 'https://ilink.example.com/base',
      },
    );
    await expectStatus(
      { status: 'confirm', ilink_user_id: 'iu' },
      {
        status: 'CONFIRMED',
        botToken: null,
        ilinkBotId: null,
        externalUserId: 'iu',
        displayName: null,
        baseUrl: null,
      },
    );
    await expectStatus({ status: 'scaned' }, { status: 'SCANNED' });
    await expectStatus({ status: 'scanned' }, { status: 'SCANNED' });
    await expectStatus({ status: 'expired' }, { status: 'EXPIRED' });
    await expectStatus({ status: 'expire' }, { status: 'EXPIRED' });
    await expectStatus(
      { status: 'failed' },
      { status: 'FAILED', errorCode: 'IM_CONNECTIVITY_TEST_FAILED' },
    );
    await expectStatus(
      { status: 'error' },
      { status: 'FAILED', errorCode: 'IM_CONNECTIVITY_TEST_FAILED' },
    );
    await expectStatus({ status: 'wait' }, { status: 'PENDING', transient: false });
    await expectStatus({ status: 'pending' }, { status: 'PENDING', transient: false });
    await expectStatus({ status: 'unknown' }, { status: 'PENDING', transient: false });
  });

  it('sendMessage context_token 缺失与过期归一保持既有行为', async () => {
    mockFetch((url) => {
      if (url.includes('/sendmessage')) {
        return { status: 400, body: { ret: -1, err: 'context_token expired' } };
      }
      return { status: 500, body: { ret: 1 } };
    });
    const missing = await wechatPlatformClient.sendMessage(connection, creds, {
      externalUserId: 'u',
      text: 'hi',
    });
    expect(missing).toMatchObject({ ok: false, errorKind: 'context_missing' });
    const expired = await wechatPlatformClient.sendMessage(connection, creds, {
      externalUserId: 'u',
      text: 'hi',
      contextToken: 'ctx',
    });
    expect(expired).toMatchObject({ ok: false, errorKind: 'context_expired', retryable: false });
  });
});
