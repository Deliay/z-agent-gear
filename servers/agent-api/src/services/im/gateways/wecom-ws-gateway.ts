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
    // 凭据通过订阅帧 body 传递，禁止放 URL query
    const url = `${base.replace(/^http/, 'ws')}/aibot/ws`;
    const reqId = () => `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let pingTimer: NodeJS.Timeout | null = null;
    return connectWebSocketWithReconnect({
      url,
      connectionId: String(this.connection._id ?? this.connection.id ?? ''),
      platform: 'WECOM',
      onConnected: this.handlers.onConnected,
      onDisconnected: (code) => {
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        this.handlers.onDisconnected?.(code);
      },
      shouldStopReconnect: (frame) => frame.errcode === 48001 || frame.errcode === 40014,
      onOpen: (socket: WebSocket) => {
        socket.send(
          JSON.stringify({
            cmd: 'aibot_subscribe',
            headers: { req_id: reqId() },
            body: {
              bot_id: String(this.connection.publicConfig?.agentId ?? this.connection.publicConfig?.corpId ?? ''),
              secret: this.credentials.token ?? '',
            },
          }),
        );
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          try {
            if (socket.readyState === 1) {
              socket.send(JSON.stringify({ cmd: 'ping', headers: { req_id: reqId() } }));
            }
          } catch {
            // ignore
          }
        }, 30_000);
        pingTimer.unref?.();
      },
      onMessage: async (_socket, frame) => {
        if (frame.cmd === 'pong') return;
        if (frame.event || frame.msgs || frame.msgid || frame.cmd === 'aibot_event') {
          await this.handlers.onEnvelope(frame);
        }
      },
    });
  }
}
