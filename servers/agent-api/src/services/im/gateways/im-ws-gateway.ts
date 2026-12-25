import WebSocket from 'ws';
import { logger as rootLogger } from '../../../observability/logger.js';

const log = rootLogger.child({ component: 'im-gateway' });

export interface GatewayHandle {
  stop(): Promise<void> | void;
}

export interface GatewayEventContext {
  onConnected?: () => void;
  onDisconnected?: (errorCode?: string) => void;
  onFrame: (frame: Record<string, unknown>) => Promise<void> | void;
}

export function connectWebSocketWithReconnect(params: {
  url: string;
  connectionId: string;
  platform: string;
  onOpen?: (socket: WebSocket) => void | Promise<void>;
  onMessage: (socket: WebSocket, frame: Record<string, unknown>) => void | Promise<void>;
  onConnected?: () => void;
  onDisconnected?: (errorCode?: string) => void;
  maxRetries?: number;
  heartbeatIntervalMs?: number;
  shouldStopReconnect?: (frame: Record<string, unknown>) => boolean;
}): GatewayHandle {
  let stopped = false;
  let socket: WebSocket | null = null;
  let attempts = 0;
  let reconnectTimer: NodeJS.Timeout | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  const delays = [1_000, 5_000, 15_000, 60_000];

  const clearHeartbeat = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const connect = () => {
    if (stopped) return;
    try {
      socket = new WebSocket(params.url);
    } catch (err) {
      log.warn({ err, connectionId: params.connectionId, platform: params.platform }, 'im ws connect failed');
      scheduleReconnect();
      return;
    }
    socket.on('open', () => {
      attempts = 0;
      params.onConnected?.();
      if (params.heartbeatIntervalMs && params.heartbeatIntervalMs > 0) {
        clearHeartbeat();
        heartbeatTimer = setInterval(() => {
          try {
            if (socket?.readyState === WebSocket.OPEN) socket.ping();
          } catch {
            // ignore ping failure; close event reconnects
          }
        }, params.heartbeatIntervalMs);
        heartbeatTimer.unref?.();
      }
      void Promise.resolve(params.onOpen?.(socket as WebSocket)).catch(() => undefined);
    });
    socket.on('message', (data) => {
      try {
        const text = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
        const frame = JSON.parse(text) as Record<string, unknown>;
        if (params.shouldStopReconnect?.(frame)) {
          stopped = true;
          clearHeartbeat();
          try {
            socket?.close(4001, 'auth-failed');
          } catch {
            // ignore
          }
          params.onDisconnected?.('IM_AUTH_INVALID');
          return;
        }
        void Promise.resolve(params.onMessage(socket as WebSocket, frame)).catch((err) => {
          log.warn({ err, connectionId: params.connectionId, platform: params.platform }, 'im ws frame handler failed');
          // 落库/处理失败不得静默确认：关闭连接触发重连，让平台重投未确认事件
          try {
            socket?.close(1011, 'handler-failed');
          } catch {
            // ignore
          }
        });
      } catch {
        // ignore malformed frame
      }
    });
    const onClose = (errorCode?: string) => {
      socket = null;
      clearHeartbeat();
      if (stopped) return;
      params.onDisconnected?.(errorCode);
      scheduleReconnect();
    };
    socket.on('close', () => onClose());
    socket.on('error', (err) => {
      log.warn({ err, connectionId: params.connectionId, platform: params.platform }, 'im ws error');
    });
  };

  const scheduleReconnect = () => {
    if (stopped) return;
    const max = params.maxRetries ?? Number.POSITIVE_INFINITY;
    if (attempts >= max) return;
    const delay = delays[Math.min(attempts, delays.length - 1)];
    attempts += 1;
    reconnectTimer = setTimeout(connect, delay);
    reconnectTimer.unref?.();
  };

  connect();

  return {
    stop() {
      stopped = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      clearHeartbeat();
      try {
        socket?.close();
      } catch {
        // ignore
      }
      socket = null;
    },
  };
}
