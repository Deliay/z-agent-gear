import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn<(...args: unknown[]) => Promise<Response>>(),
  connect: vi.fn((params: any) => ({ stop: vi.fn() })),
}));
vi.mock('../im-platform-client.js', () => ({
  platformFetch: (...a: unknown[]) => mocks.fetch(...a),
  safeJson: async (res: Response) => await res.json(),
}));
vi.mock('../im-platform-registry.js', () => ({
  getImPlatformClient: () => ({ baseUrl: () => 'https://api.sgroup.qq.com' }),
}));
vi.mock('./im-ws-gateway.js', () => ({
  connectWebSocketWithReconnect: (params: any) => mocks.connect(params),
}));

import { QqWsGateway } from './qq-ws-gateway.js';

describe('QqWsGateway 官方 Gateway/Hello/Identify 协议', () => {
  beforeEach(() => vi.clearAllMocks());

  it('先换 access_token 再 GET /gateway；Hello(op10) 后 Identify 使用 QQBot access_token（不暴露 appSecret）', async () => {
    mocks.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'qq-access-1' }), { status: 200 }));
    mocks.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ url: 'wss://qq/gateway?ticket=1' }), { status: 200 }));
    const onEnvelope = vi.fn();
    const gateway = new QqWsGateway(
      { _id: 'c1', platform: 'QQ', mode: 'WEBSOCKET', publicConfig: { appId: 'app-1' } },
      { appSecret: 'qq-app-secret-value' },
      { onEnvelope },
    );
    await gateway.start();
    const [tokenUrl, tokenInit] = mocks.fetch.mock.calls[0];
    expect(String(tokenUrl)).toContain('/app/getAppAccessToken');
    expect(JSON.parse(String((tokenInit as RequestInit).body))).toMatchObject({ appId: 'app-1', clientSecret: 'qq-app-secret-value' });
    const [gwUrl, gwInit] = mocks.fetch.mock.calls[1];
    expect(String(gwUrl)).toContain('/gateway');
    expect((gwInit as RequestInit).headers).toMatchObject({ Authorization: 'QQBot qq-access-1' });
    const params = mocks.connect.mock.calls[0][0];
    expect(params.url).not.toContain('qq-app-secret-value');

    const socket = { send: vi.fn(), close: vi.fn(), readyState: 1 };
    await params.onMessage(socket, { op: 10, d: { heartbeat_interval: 30_000 } });
    const identify = JSON.parse(socket.send.mock.calls[0][0]);
    expect(identify.op).toBe(2);
    expect(identify.d.token).toBe('QQBot qq-access-1');
    // 必须包含 GUILD_MESSAGES | GROUP_AND_C2C_EVENT | INTERACTION 等核心 intent
    expect(identify.d.intents & (1 << 9)).toBeTruthy();
    expect(identify.d.intents & (1 << 25)).toBeTruthy();
    expect(identify.d.intents & (1 << 26)).toBeTruthy();
    expect(JSON.stringify(identify)).not.toContain('qq-app-secret-value');
    await params.onMessage(socket, { op: 0, s: 5, t: 'MESSAGE_CREATE', d: { id: 'm1' } });
    expect(onEnvelope).toHaveBeenCalledWith(expect.objectContaining({ op: 0, s: 5 }));
    // Invalid Session(op9) 不得永久停止重连，应关闭连接并由外层重新换 token/Identify
    expect(params.shouldStopReconnect({ op: 9, d: false })).toBe(false);
    await params.onMessage(socket, { op: 9, d: false });
    expect(socket.close).toHaveBeenCalled();
  });

  it('fetchGateway 的 clientSecret 优先 appSecret，仅历史 botSecret 时回退', async () => {
    const runGateway = async (credentials: Record<string, string>) => {
      mocks.fetch.mockReset();
      mocks.connect.mockClear();
      mocks.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'qq-access-1' }), { status: 200 }));
      mocks.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ url: 'wss://qq/gateway?ticket=1' }), { status: 200 }));
      const gateway = new QqWsGateway(
        { _id: 'c1', platform: 'QQ', mode: 'WEBSOCKET', publicConfig: { appId: 'app-1' } },
        credentials,
        { onEnvelope: vi.fn() },
      );
      await gateway.start();
      const [, tokenInit] = mocks.fetch.mock.calls[0];
      return JSON.parse(String((tokenInit as RequestInit).body)).clientSecret;
    };
    expect(await runGateway({ appSecret: ' app-priority ', botSecret: 'legacy-bot' })).toBe('app-priority');
    expect(await runGateway({ botSecret: ' legacy-only ' })).toBe('legacy-only');
  });
});
