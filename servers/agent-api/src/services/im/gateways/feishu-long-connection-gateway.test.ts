import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  connect: vi.fn((params: any) => ({ stop: vi.fn() })),
}));
vi.mock('../im-platform-client.js', () => ({
  platformFetch: (...a: unknown[]) => mocks.fetch(...a),
}));
vi.mock('../im-platform-registry.js', () => ({
  getImPlatformClient: () => ({ baseUrl: () => 'https://open.feishu.cn/open-apis' }),
}));
vi.mock('./im-ws-gateway.js', () => ({
  connectWebSocketWithReconnect: (params: any) => mocks.connect(params),
}));

import { FeishuLongConnectionGateway } from './feishu-long-connection-gateway.js';

describe('FeishuLongConnectionGateway 官方长连接握手', () => {
  beforeEach(() => vi.clearAllMocks());

  it('POST /callback/ws/endpoint 凭据放 body，WS URL query 不携带 app_secret', async () => {
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ code: 0, data: { URL: 'wss://feishu/ws?ticket=1' } }), { status: 200 }));
    const onEnvelope = vi.fn();
    const gateway = new FeishuLongConnectionGateway(
      { _id: 'c1', platform: 'FEISHU', mode: 'LONG_CONNECTION', publicConfig: { appId: 'cli_1' } },
      { appSecret: 'feishu-secret-value' },
      { onEnvelope },
    );
    await gateway.start();
    const [url, init] = mocks.fetch.mock.calls[0];
    expect(String(url)).toContain('/callback/ws/endpoint');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toMatchObject({ AppID: 'cli_1', AppSecret: 'feishu-secret-value' });
    const params = mocks.connect.mock.calls[0][0];
    expect(params.url).toBe('wss://feishu/ws?ticket=1');
    expect(params.url).not.toContain('feishu-secret-value');
    expect(params.heartbeatIntervalMs).toBe(30_000);
    await params.onMessage({ send: vi.fn(), readyState: 1 }, { type: 'event', header: { event_id: 'e1' } });
    expect(onEnvelope).toHaveBeenCalled();
  });
});
