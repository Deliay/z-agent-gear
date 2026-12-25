import type WebSocket from 'ws';
import type { ImConnectionLike, ImCredentials } from '../im-platform-client.js';
import { getImPlatformClient } from '../im-platform-registry.js';
import { connectWebSocketWithReconnect, type GatewayHandle } from './im-ws-gateway.js';

export class QqWsGateway {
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
    const base = getImPlatformClient('QQ').baseUrl();
    const url = `${base.replace(/^http/, 'ws')}/gateway`;
    return connectWebSocketWithReconnect({
      url,
      connectionId: String(this.connection._id ?? this.connection.id ?? ''),
      platform: 'QQ',
      onConnected: this.handlers.onConnected,
      onDisconnected: this.handlers.onDisconnected,
      onOpen: (socket: WebSocket) => {
        socket.send(
          JSON.stringify({
            op: 2,
            d: {
              token: `QQBot ${String(this.connection.publicConfig?.appId ?? '')}:${this.credentials.appSecret ?? ''}`,
              intents: 0,
            },
          }),
        );
      },
      onMessage: async (_socket, frame) => {
        if (frame.op === 0) await this.handlers.onEnvelope(frame);
      },
    });
  }
}
