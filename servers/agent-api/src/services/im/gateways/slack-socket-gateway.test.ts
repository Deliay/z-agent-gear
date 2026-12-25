import { describe, it, expect, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  openSocketMode: vi.fn(),
  connect: vi.fn((params: any) => ({ stop: vi.fn() })),
}));
vi.mock('../im-platform-registry.js', () => ({
  getImPlatformClient: () => ({ openSocketMode: (...a: unknown[]) => mocks.openSocketMode(...a) }),
}));
vi.mock('./im-ws-gateway.js', () => ({
  connectWebSocketWithReconnect: (params: any) => mocks.connect(params),
}));

import { SlackSocketGateway } from './slack-socket-gateway.js';

describe('SlackSocketGateway 官方 Socket Mode 帧处理', () => {
  it('openSocketMode 取 ws url（凭据不拼 URL）；ack envelope_id；disconnect 关闭重连；事件交给上层', async () => {
    mocks.openSocketMode.mockResolvedValue({ ok: true, url: 'wss://sock/slack?ticket=1' });
    const onEnvelope = vi.fn();
    const gateway = new SlackSocketGateway(
      { _id: 'c1', platform: 'SLACK', mode: 'SOCKET_MODE', publicConfig: {} },
      { botToken: 'b', signingSecret: 's', appToken: 'xapp-token-secret' },
      { onEnvelope },
    );
    await gateway.start();
    expect(mocks.connect).toHaveBeenCalledWith(expect.objectContaining({
      url: 'wss://sock/slack?ticket=1', platform: 'SLACK', heartbeatIntervalMs: 30_000,
    }));
    const params = mocks.connect.mock.calls[0][0];
    expect(params.url).not.toContain('xapp-token-secret');
    const socket = { send: vi.fn(), close: vi.fn(), readyState: 1 };
    await params.onMessage(socket, { envelope_id: 'env-1', type: 'events_api', payload: { type: 'event_callback' } });
    expect(socket.send).toHaveBeenCalledWith(JSON.stringify({ envelope_id: 'env-1' }));
    expect(onEnvelope).toHaveBeenCalled();
    await params.onMessage(socket, { type: 'disconnect', reason: 'refresh_requested' });
    expect(socket.close).toHaveBeenCalled();
  });
});
