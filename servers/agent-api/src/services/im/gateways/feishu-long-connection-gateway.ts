import type { ImConnectionLike, ImCredentials } from '../im-platform-client.js';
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
    const url = new URL(`${base.replace(/^http/, 'ws')}/ws`);
    url.searchParams.set('app_id', String(this.connection.publicConfig?.appId ?? ''));
    url.searchParams.set('app_secret', this.credentials.appSecret ?? '');
    return connectWebSocketWithReconnect({
      url: url.toString(),
      connectionId: String(this.connection._id ?? this.connection.id ?? ''),
      platform: 'FEISHU',
      onConnected: this.handlers.onConnected,
      onDisconnected: this.handlers.onDisconnected,
      onMessage: async (_socket, frame) => {
        if (frame.type === 'event' || frame.header || frame.event) {
          await this.handlers.onEnvelope(frame);
        }
      },
    });
  }
}
