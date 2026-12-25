import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  connect: vi.fn((params: any) => ({ stop: vi.fn() })),
}));
vi.mock('../im-platform-registry.js', () => ({
  getImPlatformClient: () => ({ baseUrl: () => 'https://qyapi.weixin.qq.com' }),
}));
vi.mock('./im-ws-gateway.js', () => ({
  connectWebSocketWithReconnect: (params: any) => mocks.connect(params),
}));

import { WecomWsGateway } from './wecom-ws-gateway.js';

describe('WecomWsGateway 官方智能机器人 WS 协议', () => {
  beforeEach(() => vi.clearAllMocks());

  it('凭据不在 URL query；首帧 aibot_subscribe body 携带 bot_id/secret；事件帧交上层', async () => {
    const onEnvelope = vi.fn();
    const gateway = new WecomWsGateway(
      { _id: 'c1', platform: 'WECOM', mode: 'WECOM_WS', publicConfig: { corpId: 'corp-1', agentId: '1000002' } },
      { corpSecret: 's', token: 'wecom-token-secret', encodingAesKey: 'wecom-aes-secret' },
      { onEnvelope },
    );
    await gateway.start();
    const params = mocks.connect.mock.calls[0][0];
    expect(params.url).toMatch(/^wss:\/\/qyapi\.weixin\.qq\.com\/aibot\/ws$/);
    expect(params.url).not.toContain('wecom-token-secret');
    expect(params.url).not.toContain('wecom-aes-secret');
    const socket = { send: vi.fn(), readyState: 1 };
    params.onOpen(socket);
    const subscribe = JSON.parse(socket.send.mock.calls[0][0]);
    expect(subscribe.cmd).toBe('aibot_subscribe');
    expect(subscribe.body).toMatchObject({ bot_id: '1000002', secret: 'wecom-token-secret' });
    await params.onMessage(socket, { cmd: 'aibot_event', event: { msgid: 'm1' } });
    expect(onEnvelope).toHaveBeenCalled();
  });
});
