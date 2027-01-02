import type WebSocket from 'ws';
import type { ImConnectionLike, ImCredentials } from '../im-platform-client.js';
import { resolveQqSecret } from '../qq-secret.js';
import { platformFetch, safeJson } from '../im-platform-client.js';
import { getImPlatformClient } from '../im-platform-registry.js';
import { connectWebSocketWithReconnect, type GatewayHandle } from './im-ws-gateway.js';

// QQ 官方 intent 位：GUILDS | GUILD_MESSAGES | GROUP_AND_C2C_EVENT | INTERACTION
export const QQ_GATEWAY_INTENTS = (1 << 0) | (1 << 9) | (1 << 25) | (1 << 26);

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
        clientSecret: resolveQqSecret(this.credentials),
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
    let stopped = false;
    let currentHandle: GatewayHandle | null = null;
    let reconnectTimer: NodeJS.Timeout | null = null;
    let reconnectAttempt = 0;
    let heartbeatTimer: NodeJS.Timeout | null = null;

    const clearHeartbeat = () => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (stopped || reconnectTimer) return;
      const delays = [1_000, 5_000, 15_000, 60_000];
      const delay = delays[Math.min(reconnectAttempt, delays.length - 1)];
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connect(false);
      }, delay);
      reconnectTimer.unref?.();
    };

    const connect = async (initial: boolean): Promise<void> => {
      if (stopped) return;
      let fetched: { token: string; url: string };
      try {
        fetched = await this.fetchGateway();
      } catch (err) {
        if (initial) throw err;
        this.handlers.onDisconnected?.('IM_GATEWAY_OPEN_FAILED');
        scheduleReconnect();
        return;
      }
      if (stopped) return;
      const { token, url } = fetched;
      let lastSeq: number | null = null;
      const handle = await connectWebSocketWithReconnect({
        url,
        connectionId: String(this.connection._id ?? this.connection.id ?? ''),
        platform: 'QQ',
        maxRetries: 0,
        onConnected: () => {
          reconnectAttempt = 0;
          this.handlers.onConnected?.();
        },
        onDisconnected: (code) => {
          clearHeartbeat();
          this.handlers.onDisconnected?.(code);
          // 鉴权失效/Invalid Session/Ticket 失效同样重新换 token + 重新 Identify，不永久停租约
          scheduleReconnect();
        },
        shouldStopReconnect: () => false,
        onOpen: (socket: WebSocket) => {
          void socket;
        },
        onMessage: async (socket, frame) => {
          const op = frame.op;
          if (op === 10) {
            const d = (frame.d ?? {}) as Record<string, unknown>;
            const interval = Number(d.heartbeat_interval ?? 30_000);
            clearHeartbeat();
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
                  intents: QQ_GATEWAY_INTENTS,
                  shard: [0, 1],
                  properties: { $os: 'linux', $browser: 'agent-gear', $device: 'agent-gear' },
                },
              }),
            );
            return;
          }
          if (op === 1) return;
          if (op === 0) {
            if (typeof frame.s === 'number') lastSeq = frame.s;
            await this.handlers.onEnvelope(frame);
            return;
          }
          if (op === 7 || op === 9) {
            // 服务端要求重连或 Invalid Session：关闭连接，由外层重新获取 token/gateway 并 Identify
            clearHeartbeat();
            socket.close();
          }
        },
      });
      if (stopped) {
        handle.stop();
        return;
      }
      currentHandle = handle;
      if (initial) return;
      // connectWebSocketWithReconnect(maxRetries:0) 在失败/关闭时不会自动重连；由外层负责
    };

    await connect(true);
    return {
      stop() {
        stopped = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        clearHeartbeat();
        try {
          currentHandle?.stop();
        } catch {
          // ignore
        }
        currentHandle = null;
      },
    };
  }
}
