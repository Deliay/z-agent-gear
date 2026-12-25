import type WebSocket from 'ws';
import type { ImConnectionLike, ImCredentials } from '../im-platform-client.js';
import { platformFetch, safeJson } from '../im-platform-client.js';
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

  private async fetchGateway(): Promise<{ token: string; url: string }> {
    const base = getImPlatformClient('QQ').baseUrl();
    const tokenRes = await platformFetch(`${base}/app/getAppAccessToken`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: String(this.connection.publicConfig?.appId ?? ''),
        clientSecret: this.credentials.appSecret ?? '',
      }),
    });
    const tokenJson = await safeJson(tokenRes);
    const accessToken = typeof tokenJson.access_token === 'string' ? tokenJson.access_token : '';
    if (!tokenRes.ok || !accessToken) throw new Error('IM_GATEWAY_OPEN_FAILED');
    const gatewayRes = await platformFetch(`${base}/gateway`, {
      method: 'GET',
      headers: {
        Authorization: `QQBot ${accessToken}`,
        'X-Union-Appid': String(this.connection.publicConfig?.appId ?? ''),
      },
    });
    const gatewayJson = await safeJson(gatewayRes);
    const url = typeof gatewayJson.url === 'string' ? gatewayJson.url : '';
    if (!gatewayRes.ok || !url) throw new Error('IM_GATEWAY_OPEN_FAILED');
    return { token: accessToken, url };
  }

  async start(): Promise<GatewayHandle> {
    const { token, url } = await this.fetchGateway();
    let heartbeatTimer: NodeJS.Timeout | null = null;
    let lastSeq: number | null = null;
    return connectWebSocketWithReconnect({
      url,
      connectionId: String(this.connection._id ?? this.connection.id ?? ''),
      platform: 'QQ',
      onConnected: this.handlers.onConnected,
      onDisconnected: (code) => {
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        this.handlers.onDisconnected?.(code);
      },
      shouldStopReconnect: (frame) => frame.op === 9 && frame.d === false,
      onOpen: (socket: WebSocket) => {
        // 等待服务端 Hello(op 10) 后再 Identify；兼容测试服务端未发 Hello 时也保持连接
        void socket;
      },
      onMessage: async (socket, frame) => {
        const op = frame.op;
        if (op === 10) {
          const d = (frame.d ?? {}) as Record<string, unknown>;
          const interval = Number(d.heartbeat_interval ?? 30_000);
          if (heartbeatTimer) clearInterval(heartbeatTimer);
          heartbeatTimer = setInterval(() => {
            try {
              if (socket.readyState === 1) {
                socket.send(JSON.stringify({ op: 1, d: lastSeq }));
              }
            } catch {
              // ignore
            }
          }, Math.max(1_000, interval));
          heartbeatTimer.unref?.();
          socket.send(
            JSON.stringify({
              op: 2,
              d: {
                token: `QQBot ${token}`,
                intents: 1 << 30,
                shard: [0, 1],
                properties: { $os: 'linux', $browser: 'agent-gear', $device: 'agent-gear' },
              },
            }),
          );
          return;
        }
        if (op === 1) {
          return;
        }
        if (op === 0) {
          if (typeof frame.s === 'number') lastSeq = frame.s;
          await this.handlers.onEnvelope(frame);
          return;
        }
        if (op === 7 || op === 9) {
          socket.close();
        }
      },
    });
  }
}
