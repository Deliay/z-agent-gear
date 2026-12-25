import type WebSocket from 'ws';
import type { ImConnectionLike, ImCredentials } from '../im-platform-client.js';
import { getImPlatformClient } from '../im-platform-registry.js';
import { connectWebSocketWithReconnect, type GatewayHandle } from './im-ws-gateway.js';

export class SlackSocketGateway {
  constructor(
    private readonly connection: ImConnectionLike,
    private readonly credentials: ImCredentials,
    private readonly handlers: {
      onConnected?: () => void;
      onDisconnected?: (errorCode?: string) => void;
      onEnvelope: (
        envelope: Record<string, unknown>,
      ) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
    },
  ) {}

  async start(): Promise<GatewayHandle> {
    const client = getImPlatformClient('SLACK');
    const opened = await client.openSocketMode?.(this.connection, this.credentials);
    if (!opened?.ok || !opened.url) {
      throw new Error('IM_GATEWAY_OPEN_FAILED');
    }
    return connectWebSocketWithReconnect({
      url: opened.url,
      connectionId: String(this.connection._id ?? this.connection.id ?? ''),
      platform: 'SLACK',
      heartbeatIntervalMs: 30_000,
      shouldStopReconnect: (frame) => frame.type === 'error' || frame.code === 'invalid_auth',
      onConnected: this.handlers.onConnected,
      onDisconnected: this.handlers.onDisconnected,
      onMessage: async (socket: WebSocket, frame) => {
        const envelopeId = typeof frame.envelope_id === 'string' ? frame.envelope_id : null;
        if (frame.type === 'disconnect') {
          socket.close();
          return;
        }
        if (!envelopeId) {
          await this.handlers.onEnvelope(frame);
          return;
        }
        // 入站持久化/交互同步处理成功后才 ACK；失败不 ACK（并关闭连接触发平台重投）
        const result = await this.handlers.onEnvelope(frame);
        const ack: Record<string, unknown> = { envelope_id: envelopeId };
        if (result && typeof result === 'object' && result.payload && typeof result.payload === 'object') {
          ack.payload = result.payload;
        }
        try {
          socket.send(JSON.stringify(ack));
        } catch {
          // ignore send failure; close/reconnect will redeliver unacked envelope
        }
      },
    });
  }
}
