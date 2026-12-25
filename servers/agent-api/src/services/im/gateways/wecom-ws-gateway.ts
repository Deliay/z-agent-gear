import type WebSocket from 'ws';
import type { ImConnectionLike, ImCredentials } from '../im-platform-client.js';
import { getImPlatformClient } from '../im-platform-registry.js';
import { connectWebSocketWithReconnect, type GatewayHandle } from './im-ws-gateway.js';

export class WecomWsGateway {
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
    const base = getImPlatformClient('WECOM').baseUrl();
    const url = new URL(`${base.replace(/^http/, 'ws')}/aibot/ws`);
    url.searchParams.set('token', this.credentials.token ?? '');
    url.searchParams.set('encoding_aes_key', this.credentials.encodingAesKey ?? '');
    return connectWebSocketWithReconnect({
      url: url.toString(),
      connectionId: String(this.connection._id ?? this.connection.id ?? ''),
      platform: 'WECOM',
      onConnected: this.handlers.onConnected,
      onDisconnected: this.handlers.onDisconnected,
      onOpen: (socket: WebSocket) => {
        socket.send(JSON.stringify({ cmd: 'aibot_subscribe', bot_id: String(this.connection.publicConfig?.agentId ?? '') }));
      },
      onMessage: async (_socket, frame) => {
        if (frame.event || frame.msgs || frame.msgid) await this.handlers.onEnvelope(frame);
      },
    });
  }
}
