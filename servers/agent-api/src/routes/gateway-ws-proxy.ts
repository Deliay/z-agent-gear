import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { config } from '../config/index.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';
import { extractTraceparent, withSpan } from '../observability/trace.js';
import {
  getRawQueryString,
  sanitizeUpstreamHeaders,
  stripInternalQuery,
} from '../services/gateway-request-utils.js';
import {
  GatewayAccessError,
  authenticateGatewayRequest,
  authorizeControllerGatewayAccess,
  type GatewayAuthorizationGrant,
} from '../services/gateway-auth.js';

const logger = rootLogger.child({ component: 'gateway-ws-proxy' });

export const WS_C2S_CHANNEL = 'port-forward:ws:c2s';
export const WS_S2C_CHANNEL = 'port-forward:ws:s2c';

interface WsStreamContext {
  streamId: string;
  controllerId: string;
  gatewayName: string;
  req: IncomingMessage;
  socket: Duplex;
  head: Buffer;
  startedAt: number;
  state: 'pending' | 'open' | 'closed';
  remoteClosed: boolean;
  selectedProtocol: string | null;
  ws: WebSocket | null;
  handshakeTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const streams = new Map<string, WsStreamContext>();
let subscriberReady: Promise<void> | null = null;

function ensureSubscriber(): Promise<void> {
  if (subscriberReady) return subscriberReady;
  const sub = getRedisClient().duplicate();
  sub.on('message', (channel: string, message: string) => {
    if (channel !== WS_S2C_CHANNEL) return;
    try {
      const payload = JSON.parse(message) as {
        type?: string;
        streamId?: string;
        accepted?: boolean;
        statusCode?: number;
        headers?: Record<string, string | string[]>;
        error?: string;
        data?: string;
        isBinary?: boolean;
        code?: number;
        reason?: string;
      };
      if (!payload || typeof payload.streamId !== 'string') return;
      handleS2cMessage(payload);
    } catch {
      // ignore malformed frames
    }
  });
  subscriberReady = Promise.resolve(sub.subscribe(WS_S2C_CHANNEL))
    .then(() => undefined)
    .catch((err: Error) => {
      logger.error({ err, channel: WS_S2C_CHANNEL }, 'failed to subscribe to ws s2c channel');
      subscriberReady = null;
      throw err;
    });
  return subscriberReady;
}

const STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  429: 'Too Many Requests',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
};

function rejectUpgrade(
  socket: Duplex,
  statusCode: number,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): void {
  if (socket.destroyed) return;
  const text = JSON.stringify(body);
  const statusText = STATUS_TEXT[statusCode] ?? 'Error';
  const headerLines = [
    `HTTP/1.1 ${statusCode} ${statusText}`,
    'Connection: close',
    'Content-Type: application/json',
    `Content-Length: ${Buffer.byteLength(text)}`,
    ...Object.entries(extraHeaders).map(([key, value]) => `${key}: ${value}`),
  ].join('\r\n');
  try {
    socket.write(`${headerLines}\r\n\r\n${text}`, () => {
      socket.destroy();
    });
  } catch {
    socket.destroy();
  }
}

function headerValue(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name];
  if (Array.isArray(raw)) return typeof raw[0] === 'string' ? raw[0] : undefined;
  return typeof raw === 'string' ? raw : undefined;
}

function normalizeOutgoingHeaders(req: IncomingMessage): Record<string, string> {
  const sanitized = sanitizeUpstreamHeaders(req.headers, { websocket: true });
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(sanitized)) {
    result[key] = Array.isArray(value) ? value.join(', ') : value;
  }
  return result;
}

function extractSelectedProtocol(headers: Record<string, string | string[]> | undefined): string | null {
  if (!headers) return null;
  let raw: string | string[] | undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'sec-websocket-protocol') {
      raw = value;
      break;
    }
  }
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string' || !value.trim()) return null;
  const selected = value.split(',')[0]?.trim();
  return selected || null;
}

function parseProtocols(req: IncomingMessage): string[] | undefined {
  const header = headerValue(req, 'sec-websocket-protocol');
  if (!header) return undefined;
  const protocols = header
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return protocols.length > 0 ? protocols : undefined;
}

function activeCount(controllerId: string): number {
  let count = 0;
  for (const stream of streams.values()) {
    if (stream.controllerId === controllerId && stream.state !== 'closed') count += 1;
  }
  return count;
}

function clearTimers(stream: WsStreamContext): void {
  if (stream.handshakeTimer) {
    clearTimeout(stream.handshakeTimer);
    stream.handshakeTimer = null;
  }
  if (stream.idleTimer) {
    clearTimeout(stream.idleTimer);
    stream.idleTimer = null;
  }
}

function publishC2s(payload: Record<string, unknown>): void {
  void publish(WS_C2S_CHANNEL, payload).catch((err: unknown) => {
    logger.warn({ err, streamId: payload.streamId }, 'failed to publish ws c2s message');
  });
}

function cleanupStream(
  stream: WsStreamContext,
  options: { notifyController?: boolean; code?: number; reason?: string; closeReason: string } = {
    closeReason: 'closed',
  },
): void {
  if (stream.state === 'closed') return;
  stream.state = 'closed';
  clearTimers(stream);
  streams.delete(stream.streamId);
  if (options.notifyController && !stream.remoteClosed) {
    publishC2s({
      type: 'close',
      streamId: stream.streamId,
      controllerId: stream.controllerId,
      code: options.code ?? 1000,
      reason: options.reason ?? options.closeReason,
    });
  }
  logger.info(
    {
      controllerId: stream.controllerId,
      gatewayName: stream.gatewayName,
      streamId: stream.streamId,
      durationMs: Date.now() - stream.startedAt,
      closeReason: options.closeReason,
    },
    'gateway ws proxy closed',
  );
}

function resetIdleTimer(stream: WsStreamContext): void {
  if (stream.state !== 'open') return;
  if (stream.idleTimer) clearTimeout(stream.idleTimer);
  stream.idleTimer = setTimeout(() => {
    stream.idleTimer = null;
    if (stream.state !== 'open') return;
    if (stream.ws) {
      try {
        stream.ws.close(1001, 'idle_timeout');
        setTimeout(() => {
          if (stream.ws && stream.ws.readyState !== WebSocket.CLOSED) stream.ws.terminate();
        }, 200).unref?.();
      } catch {
        stream.ws.terminate();
      }
    }
    cleanupStream(stream, { notifyController: true, code: 1001, reason: 'idle_timeout', closeReason: 'idle_timeout' });
  }, config.gatewayWsIdleTimeoutMs);
  stream.idleTimer.unref?.();
}

function attachWebSocket(stream: WsStreamContext): void {
  if (stream.state !== 'pending') return;
  if (stream.socket.destroyed || !stream.socket.readable || !stream.socket.writable) {
    cleanupStream(stream, {
      notifyController: true,
      code: 1011,
      reason: 'client_disconnected',
      closeReason: 'socket_unavailable',
    });
    return;
  }
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols: Set<string>) => {
      const selected = stream.selectedProtocol;
      if (!selected) return false;
      return protocols.has(selected) ? selected : false;
    },
  });
  let callbackInvoked = false;
  try {
    wss.handleUpgrade(stream.req, stream.socket, stream.head, (ws) => {
      callbackInvoked = true;
      if (stream.state === 'closed' || stream.socket.destroyed) {
        try {
          ws.close(1001, 'stream_closed');
        } catch {
          ws.terminate();
        }
        cleanupStream(stream, {
          notifyController: true,
          code: 1011,
          reason: 'client_disconnected',
          closeReason: 'stream_closed_before_open',
        });
        return;
      }
      stream.ws = ws;
      stream.state = 'open';
      resetIdleTimer(stream);
      ws.on('message', (data, isBinary) => {
        if (stream.state !== 'open') return;
        resetIdleTimer(stream);
        let buffer: Buffer;
        if (Array.isArray(data)) buffer = Buffer.concat(data.map((item) => Buffer.from(item)));
        else if (Buffer.isBuffer(data)) buffer = data;
        else buffer = Buffer.from(data as ArrayBuffer);
        publishC2s({
          type: 'data',
          streamId: stream.streamId,
          controllerId: stream.controllerId,
          data: buffer.toString('base64'),
          isBinary: Boolean(isBinary),
        });
      });
      ws.on('close', (code, reason) => {
        const reasonText = reason ? reason.toString() : '';
        cleanupStream(stream, {
          notifyController: !stream.remoteClosed,
          code,
          reason: reasonText || 'closed',
          closeReason: stream.remoteClosed ? 'remote_closed' : 'client_closed',
        });
      });
      ws.on('error', (err) => {
        logger.warn(
          { err, controllerId: stream.controllerId, gatewayName: stream.gatewayName, streamId: stream.streamId },
          'gateway ws proxy socket error',
        );
      });
      logger.info(
        {
          controllerId: stream.controllerId,
          gatewayName: stream.gatewayName,
          streamId: stream.streamId,
        },
        'gateway ws proxy established',
      );
    });
    if (!callbackInvoked) {
      // ws 库在 socket 已不可读写时既不抛错也不调用回调：主动兜底清理并通知 controller
      if (!stream.socket.destroyed) {
        rejectUpgrade(stream.socket, 502, { error: 'Bad gateway' });
      }
      cleanupStream(stream, {
        notifyController: true,
        code: 1011,
        reason: 'upgrade_failed',
        closeReason: 'upgrade_no_callback',
      });
    }
  } catch (err) {
    logger.warn({ err, streamId: stream.streamId }, 'gateway ws upgrade failed');
    rejectUpgrade(stream.socket, 502, { error: 'Bad gateway' });
    cleanupStream(stream, {
      notifyController: true,
      code: 1011,
      reason: 'upgrade_failed',
      closeReason: 'upgrade_failed',
    });
  }
}

function handleS2cMessage(payload: {
  type?: string;
  streamId?: string;
  accepted?: boolean;
  statusCode?: number;
  headers?: Record<string, string | string[]>;
  error?: string;
  data?: string;
  isBinary?: boolean;
  code?: number;
  reason?: string;
}): void {
  if (!payload.streamId) return;
  const stream = streams.get(payload.streamId);
  if (!stream || stream.state === 'closed') return;

  if (payload.type === 'opened') {
    if (stream.state !== 'pending') return;
    if (stream.socket.destroyed || !stream.socket.readable || !stream.socket.writable) {
      cleanupStream(stream, {
        notifyController: true,
        code: 1011,
        reason: 'client_disconnected',
        closeReason: 'socket_unavailable',
      });
      return;
    }
    if (stream.handshakeTimer) {
      clearTimeout(stream.handshakeTimer);
      stream.handshakeTimer = null;
    }
    if (!payload.accepted) {
      const statusCode = typeof payload.statusCode === 'number' ? payload.statusCode : 502;
      const error =
        statusCode === 501
          ? payload.error || 'WS_PROXY_UNSUPPORTED'
          : payload.error || 'Bad gateway';
      logger.warn(
        {
          controllerId: stream.controllerId,
          gatewayName: stream.gatewayName,
          streamId: stream.streamId,
          statusCode,
          closeReason: statusCode === 501 ? 'ws_proxy_unsupported' : 'handshake_rejected',
        },
        'gateway ws proxy rejected by controller',
      );
      rejectUpgrade(
        stream.socket,
        statusCode,
        { error },
        statusCode === 501 ? { 'X-Zag-Error': 'WS_PROXY_UNSUPPORTED' } : {},
      );
      cleanupStream(stream, { notifyController: false, closeReason: 'controller_rejected' });
      return;
    }
    stream.selectedProtocol = extractSelectedProtocol(payload.headers);
    attachWebSocket(stream);
    return;
  }

  if (payload.type === 'data') {
    if (stream.state !== 'open' || !stream.ws) return;
    if (stream.ws.readyState !== WebSocket.OPEN) return;
    resetIdleTimer(stream);
    try {
      const data = Buffer.from(payload.data ?? '', 'base64');
      stream.ws.send(data, { binary: Boolean(payload.isBinary) });
    } catch (err) {
      logger.warn({ err, streamId: stream.streamId }, 'gateway ws s2c send failed');
    }
    return;
  }

  if (payload.type === 'close') {
    stream.remoteClosed = true;
    if (stream.ws) {
      const code = typeof payload.code === 'number' ? payload.code : 1000;
      try {
        stream.ws.close(code, payload.reason ?? '');
      } catch {
        stream.ws.terminate();
      }
      setTimeout(() => {
        if (stream.ws && stream.ws.readyState !== WebSocket.CLOSED) stream.ws.terminate();
      }, 200).unref?.();
      cleanupStream(stream, { notifyController: false, closeReason: 'remote_closed' });
      return;
    }
    // 挂起原始 Upgrade 请求期间收到 close：必须显式回 502 并关闭 socket，不能永久悬挂客户端
    if (stream.state === 'pending') {
      logger.warn(
        {
          controllerId: stream.controllerId,
          gatewayName: stream.gatewayName,
          streamId: stream.streamId,
          closeReason: 'remote_closed_before_open',
        },
        'gateway ws proxy closed before upgrade completed',
      );
      rejectUpgrade(stream.socket, 502, { error: 'Bad gateway' });
    }
    cleanupStream(stream, { notifyController: false, closeReason: 'remote_closed' });
  }
}

/**
 * HTTP Upgrade 处理器：匹配 `/api/gateway/:controllerId/:name` 或 `/:name/*` 时执行
 * 登录鉴权 + 租户/工作区/预览令牌授权 + 并发上限 + 单向 Redis 频道中继。
 * 返回 false 表示非目标路径（不处理，由其它 upgrade 监听器负责）。
 */
export async function handleGatewayWsUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): Promise<boolean> {
  const rawUrl = req.url ?? '/';
  let url: URL;
  try {
    url = new URL(rawUrl, 'http://localhost');
  } catch {
    return false;
  }
  const match = /^\/api\/gateway\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(url.pathname);
  if (!match) return false;
  const controllerId = decodeURIComponent(match[1]!);
  const gatewayName = decodeURIComponent(match[2]!);
  const subPath = '/' + (match[3] ?? '');

  // 最早时机绑定原始 Upgrade socket 守卫（先于任何 await）：防止握手期间 RST 触发未捕获 error 崩溃，
  // 并在客户端断开时立即清理 stream 且通知 controller 对称收敛（避免并发配额永久泄漏）。
  let clientSocketGone = false;
  let activeStream: WsStreamContext | null = null;
  const onSocketError = (err: Error) => {
    clientSocketGone = true;
    logger.warn({ err, controllerId, gatewayName }, 'gateway ws upgrade socket error');
    if (!socket.destroyed) socket.destroy();
    if (activeStream) {
      if (activeStream.state === 'pending') {
        cleanupStream(activeStream, {
          notifyController: true,
          code: 1011,
          reason: 'client_disconnected',
          closeReason: 'client_socket_error',
        });
      } else if (
        activeStream.state === 'open' &&
        activeStream.ws &&
        activeStream.ws.readyState !== WebSocket.CLOSED
      ) {
        // 已升级 open 态：交由 ws 库的 close 事件按真实 close code 清理，避免抢先写成 1011
        try {
          activeStream.ws.terminate();
        } catch {
          // ignore
        }
      }
    }
  };
  const onSocketClose = () => {
    clientSocketGone = true;
    if (activeStream && activeStream.state === 'pending') {
      cleanupStream(activeStream, {
        notifyController: true,
        code: 1011,
        reason: 'client_disconnected',
        closeReason: 'client_disconnected',
      });
    }
  };
  socket.on('error', onSocketError);
  socket.once('close', onSocketClose);
  const detachSocketGuard = () => {
    socket.off('error', onSocketError);
    socket.off('close', onSocketClose);
  };
  const guardClosedSocket = () => clientSocketGone || Boolean(socket.destroyed);

  const remainingQuery = stripInternalQuery(getRawQueryString(rawUrl));
  const upstreamPath = remainingQuery ? `${subPath}?${remainingQuery}` : subPath;

  const user = await authenticateGatewayRequest(req);
  if (guardClosedSocket()) {
    detachSocketGuard();
    return true;
  }
  if (!user) {
    rejectUpgrade(socket, 401, { error: 'Not authenticated' });
    return true;
  }

  // WS / HMR 透传不做 HTML 注入：仅执行登录 + 租户/工作区授权 + 活跃网关检查；
  // 内部预览参数仍从转发 query 中剥离（例如 SPA 子资源或 HMR 连接上的 __zag_preview）。
  let grant: GatewayAuthorizationGrant;
  try {
    grant = await authorizeControllerGatewayAccess({
      user,
      controllerId,
      gatewayName,
      workspaceHeader: headerValue(req, 'x-workspace-id'),
      previewFlag: false,
      previewToken: null,
    });
  } catch (err) {
    if (guardClosedSocket()) {
      detachSocketGuard();
      return true;
    }
    if (err instanceof GatewayAccessError) {
      rejectUpgrade(socket, err.statusCode, { error: err.message });
    } else {
      logger.error({ err, controllerId, gatewayName }, 'gateway ws authorization failed');
      rejectUpgrade(socket, 502, { error: 'Bad gateway' });
    }
    return true;
  }
  if (guardClosedSocket()) {
    detachSocketGuard();
    return true;
  }

  if (activeCount(controllerId) >= config.gatewayWsMaxPerController) {
    logger.warn(
      {
        controllerId,
        gatewayName,
        activeCount: activeCount(controllerId),
        max: config.gatewayWsMaxPerController,
        closeReason: 'concurrency_limit',
      },
      'gateway ws proxy concurrency limit reached',
    );
    rejectUpgrade(socket, 429, { error: 'Too many connections' });
    return true;
  }

  try {
    await ensureSubscriber();
  } catch {
    rejectUpgrade(socket, 502, { error: 'Bad gateway' });
    return true;
  }
  if (guardClosedSocket()) {
    detachSocketGuard();
    return true;
  }
  const streamId = crypto.randomUUID();
  const stream: WsStreamContext = {
    streamId,
    controllerId,
    gatewayName,
    req,
    socket,
    head,
    startedAt: Date.now(),
    state: 'pending',
    remoteClosed: false,
    selectedProtocol: null,
    ws: null,
    handshakeTimer: null,
    idleTimer: null,
  };
  activeStream = stream;
  streams.set(streamId, stream);
  stream.handshakeTimer = setTimeout(() => {
    stream.handshakeTimer = null;
    if (stream.state !== 'pending') return;
    if (guardClosedSocket()) {
      cleanupStream(stream, {
        notifyController: true,
        code: 1011,
        reason: 'client_disconnected',
        closeReason: 'client_disconnected',
      });
      return;
    }
    logger.warn(
      {
        controllerId,
        gatewayName,
        streamId,
        closeReason: 'handshake_timeout',
      },
      'gateway ws proxy handshake timeout',
    );
    rejectUpgrade(socket, 502, { error: 'Bad gateway' });
    cleanupStream(stream, {
      notifyController: true,
      code: 1001,
      reason: 'handshake_timeout',
      closeReason: 'handshake_timeout',
    });
  }, config.gatewayWsHandshakeTimeoutMs);
  stream.handshakeTimer.unref?.();

  const protocols = parseProtocols(req);
  const traceparentHeader = headerValue(req, 'traceparent');
  try {
    await withSpan(
      'gateway.ws.open',
      {
        'messaging.system': 'redis',
        'messaging.destination.name': WS_C2S_CHANNEL,
        controllerId,
        gatewayName,
        streamId,
      },
      async () => {
        await publish(WS_C2S_CHANNEL, {
          type: 'open',
          streamId,
          controllerId,
          port: grant.gateway.port,
          path: upstreamPath,
          headers: normalizeOutgoingHeaders(req),
          ...(protocols ? { protocols } : {}),
        });
      },
      { parent: extractTraceparent(traceparentHeader ? { traceparent: traceparentHeader } : undefined) },
    );
  } catch (err) {
    logger.warn({ err, controllerId, gatewayName, streamId }, 'failed to publish ws open');
    rejectUpgrade(socket, 502, { error: 'Bad gateway' });
    cleanupStream(stream, {
      notifyController: true,
      code: 1011,
      reason: 'publish_failed',
      closeReason: 'publish_failed',
    });
  }
  return true;
}
