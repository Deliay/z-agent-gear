import type WebSocket from 'ws';
import type { ImConnectionLike, ImCredentials } from '../im-platform-client.js';
import { getImPlatformClient } from '../im-platform-registry.js';
import { connectWebSocketWithReconnect, type GatewayHandle } from './im-ws-gateway.js';

const WECOM_AUTH_ERRCODES = new Set([48001, 40014]);
const WECOM_AUTH_ERROR = 'IM_AUTH_INVALID';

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
    let stopped = false;
    let currentHandle: GatewayHandle | null = null;
    let reconnectTimer: NodeJS.Timeout | null = null;
    let reconnectAttempt = 0;
    let pingTimer: NodeJS.Timeout | null = null;
    let pendingDisconnectCode: string | undefined;

    const clearPing = () => {
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (stopped || reconnectTimer) return;
      const delays = [1_000, 5_000, 15_000, 60_000];
      const delay = delays[Math.min(reconnectAttempt, delays.length - 1)];
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, delay);
      reconnectTimer.unref?.();
    };

    const connect = async (): Promise<void> => {
      if (stopped) return;
      const handle = await connectWebSocketWithReconnect({
        url,
        connectionId: String(this.connection._id ?? this.connection.id ?? ''),
        platform: 'WECOM',
        maxRetries: 0,
        onConnected: () => {
          reconnectAttempt = 0;
          this.handlers.onConnected?.();
        },
        onDisconnected: (code) => {
          clearPing();
          const errorCode = code ?? pendingDisconnectCode;
          pendingDisconnectCode = undefined;
          this.handlers.onDisconnected?.(errorCode);
          // 鉴权失效/连接错误不永久保活死连接：外层指数退避重连并重新订阅
          scheduleReconnect();
        },
        // 不再以 shouldStopReconnect 永久停止；鉴权失效帧交由 onMessage 关闭连接后重连重订阅
        shouldStopReconnect: () => false,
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
          clearPing();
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
        onMessage: async (socket, frame) => {
          if (frame.cmd === 'pong') return;
          const errcode = Number(frame.errcode ?? 0);
          if (WECOM_AUTH_ERRCODES.has(errcode)) {
            // 鉴权失效：标记错误健康状态并关闭连接，触发外层退避重连/重新订阅
            pendingDisconnectCode = WECOM_AUTH_ERROR;
            clearPing();
            try {
              socket.close(4001, 'auth-failed');
            } catch {
              // ignore
            }
            return;
          }
          if (frame.event || frame.msgs || frame.msgid || frame.cmd === 'aibot_event') {
            await this.handlers.onEnvelope(frame);
          }
        },
      });
      if (stopped) {
        handle.stop();
        return;
      }
      currentHandle = handle;
    };

    await connect();
    return {
      stop() {
        stopped = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        clearPing();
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
