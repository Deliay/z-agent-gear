import type { ImConnectionLike, ImCredentials } from '../im-platform-client.js';
import { platformFetch } from '../im-platform-client.js';
import { getImPlatformClient } from '../im-platform-registry.js';
import { connectWebSocketWithReconnect, type GatewayHandle } from './im-ws-gateway.js';

export class FeishuLongConnectionGateway {
  constructor(
    private readonly connection: ImConnectionLike,
    private readonly credentials: ImCredentials,
    private readonly handlers: {
      onConnected?: () => void;
      onDisconnected?: (errorCode?: string) => void;
      onEnvelope: (envelope: Record<string, unknown>) => Promise<void> | void;
    },
  ) {}

  async start(): Promise<GatewayHandle> {
    const base = getImPlatformClient('FEISHU').baseUrl();
    // 飞书官方长连接：POST 端点换取 ws URL（凭据放请求体，禁止放 URL query）
    const root = base.replace(/\/open-apis$/, '');
    let wsUrl = '';
    try {
      const response = await platformFetch(`${root}/callback/ws/endpoint`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          AppID: String(this.connection.publicConfig?.appId ?? ''),
          AppSecret: this.credentials.appSecret ?? '',
        }),
      });
      const json = (await response.json()) as Record<string, unknown>;
      const data = (json.data ?? json) as Record<string, unknown>;
      if (response.ok && typeof (data.URL ?? data.url) === 'string') {
        wsUrl = String(data.URL ?? data.url);
      }
    } catch {
      // handled below
    }
    if (!wsUrl) throw new Error('IM_GATEWAY_OPEN_FAILED');
    return connectWebSocketWithReconnect({
      url: wsUrl,
      connectionId: String(this.connection._id ?? this.connection.id ?? ''),
      platform: 'FEISHU',
      heartbeatIntervalMs: 30_000,
      onConnected: this.handlers.onConnected,
      onDisconnected: this.handlers.onDisconnected,
      onMessage: async (socket, frame) => {
        if (frame.type === 'event' || frame.header || frame.event) {
          await this.handlers.onEnvelope(frame);
        } else if (frame.type === 'pong' || frame.type === 'ping') {
          try {
            if (frame.type === 'ping' && socket.readyState === 1) {
              socket.send(JSON.stringify({ type: 'pong' }));
            }
          } catch {
            // ignore
          }
        }
      },
    });
  }
}
