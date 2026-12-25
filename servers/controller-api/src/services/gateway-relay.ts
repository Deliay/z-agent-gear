import crypto from 'node:crypto';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { withTraceMeta } from '../middleware/trace-meta.js';
import { Controller } from '../models/controller.js';
import { config } from '../config/index.js';
import { sessionService } from './session.js';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import { extractTraceparent, withSpan } from '../observability/trace.js';
import { normalizeGatewayCapabilities, type GatewayCapabilities } from './gateway-capabilities.js';

export const COMMAND_CHANNEL = 'port-forward:command';
export const RESPONSE_CHANNEL = 'port-forward:response';
export const WS_C2S_CHANNEL = 'port-forward:ws:c2s';
export const WS_S2C_CHANNEL = 'port-forward:ws:s2c';

const HTTP_REQUEST_TIMEOUT_MS = 30_000;
const TUNNEL_CREATE_TIMEOUT_MS = 5_000;

interface ControllerConnection {
  socket: Socket;
  capabilities: GatewayCapabilities;
}

interface TunnelInfo {
  controllerId: string;
  port: number;
  socketId: string;
}

interface ProxyRequestContext {
  requestId: string;
  controllerId: string;
  port: number;
  socket: Socket;
  responseChunks: Buffer[];
  resolved: boolean;
  timeout: ReturnType<typeof setTimeout>;
  doneResolve?: () => void;
}

interface PendingHttpRequest {
  controllerId: string;
  socketId: string;
  port: number;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingTunnelCreate {
  resolve: (success: boolean, error?: string) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface WsStreamInfo {
  streamId: string;
  controllerId: string;
  port: number;
  socketId: string;
  socket: Socket;
}

interface ProxyRequestPayload {
  requestId: string;
  controllerId: string;
  port: number;
  path: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  body?: string;
}

export class GatewayRelayService {
  private io: SocketIOServer | null = null;
  private controllerSockets: Map<string, ControllerConnection> = new Map();
  private tunnels: Map<string, TunnelInfo> = new Map();
  private proxyRequests: Map<string, ProxyRequestContext> = new Map();
  private pendingHttpRequests: Map<string, PendingHttpRequest> = new Map();
  private pendingTunnelCreates: Map<string, PendingTunnelCreate> = new Map();
  private legacyQueues: Map<string, Promise<void>> = new Map();
  private wsStreams: Map<string, WsStreamInfo> = new Map();
  private readonly logger: ObservationLogger;

  constructor(logger: ObservationLogger = rootLogger.child({ component: 'gateway-relay' })) {
    this.logger = logger;
  }

  start(io: SocketIOServer): void {
    this.io = io;
    this.subscribe();
  }

  // ---------------------------------------------------------------------------
  // Controller connection registry（连接级能力，仅内存；断连即清理）
  // ---------------------------------------------------------------------------

  registerControllerSocket(
    controllerId: string,
    socket: Socket,
    capabilities: GatewayCapabilities = { concurrentHttp: false, wsProxy: false },
  ): void {
    this.controllerSockets.set(controllerId, { socket, capabilities });
  }

  unregisterControllerSocket(controllerId: string, socket: Socket): void {
    const current = this.controllerSockets.get(controllerId);
    if (current && current.socket.id === socket.id) {
      this.controllerSockets.delete(controllerId);
    }
    this.cleanupResourcesForSocket(controllerId, socket);
  }

  private cleanupResourcesForSocket(controllerId: string, socket: Socket): void {
    const socketId = socket.id;
    // 旧版隧道
    for (const [tunnelId, tunnel] of [...this.tunnels]) {
      if (tunnel.controllerId === controllerId && tunnel.socketId === socketId) {
        this.tunnels.delete(tunnelId);
      }
    }
    for (const [tunnelId, waiter] of [...this.pendingTunnelCreates]) {
      if (tunnelId.startsWith(`${controllerId}:`)) {
        clearTimeout(waiter.timer);
        this.pendingTunnelCreates.delete(tunnelId);
        waiter.resolve(false, 'Controller disconnected');
      }
    }
    // 旧版挂起请求
    for (const [requestId, ctx] of [...this.proxyRequests]) {
      if (ctx.controllerId === controllerId && ctx.socket.id === socketId && !ctx.resolved) {
        ctx.resolved = true;
        clearTimeout(ctx.timeout);
        this.proxyRequests.delete(requestId);
        ctx.doneResolve?.();
        void this.publishError(requestId, 502, 'Controller disconnected').catch(() => undefined);
      }
    }
    // 新版并发 HTTP 挂起请求
    for (const [requestId, pending] of [...this.pendingHttpRequests]) {
      if (pending.controllerId === controllerId && pending.socketId === socketId) {
        clearTimeout(pending.timer);
        this.pendingHttpRequests.delete(requestId);
        void this.publishError(requestId, 502, 'Controller disconnected').catch(() => undefined);
      }
    }
    // 活跃 WS 流
    for (const [streamId, stream] of [...this.wsStreams]) {
      if (stream.controllerId === controllerId && stream.socketId === socketId) {
        this.wsStreams.delete(streamId);
        void this.publishWsS2c({
          type: 'close',
          streamId,
          code: 1011,
          reason: 'controller_disconnected',
        }).catch(() => undefined);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Redis subscriptions
  // ---------------------------------------------------------------------------

  private subscribe(): void {
    const redis = getRedisClient();
    const subscriber = redis.duplicate();

    const onSubscribeError = (channel: string) => (err: Error | null | undefined) => {
      if (err) {
        this.logger.error({ err, channel }, 'failed to subscribe to channel');
      }
    };
    subscriber.subscribe(COMMAND_CHANNEL, onSubscribeError(COMMAND_CHANNEL));
    subscriber.subscribe(WS_C2S_CHANNEL, onSubscribeError(WS_C2S_CHANNEL));

    subscriber.on('message', async (channel: string, message: string) => {
      if (channel === COMMAND_CHANNEL) {
        try {
          const command = JSON.parse(message) as { type: string; _meta?: { traceparent?: string } } & Record<string, unknown>;
          const parent = extractTraceparent(command._meta);
          await withSpan(
            `${COMMAND_CHANNEL} handle`,
            { 'messaging.system': 'redis', 'messaging.destination.name': channel, commandType: command.type },
            async () => {
              switch (command.type) {
                case 'tunnel:create':
                  await this.handleTunnelCreate(command.controllerId as string, command.port as number);
                  break;
                case 'tunnel:close':
                  if (typeof command.tunnelId === 'string' && command.tunnelId) {
                    this.handleTunnelClose(command.tunnelId);
                  } else if (command.controllerId !== undefined && command.port !== undefined) {
                    this.handleTunnelCloseByEndpoint(
                      String(command.controllerId),
                      Number(command.port),
                    );
                  }
                  break;
                case 'proxy:request':
                  await this.handleProxyRequest(command as unknown as ProxyRequestPayload);
                  break;
              }
            },
            { parent },
          );
        } catch (err) {
          this.logger.error({ err, channel }, 'failed to process gateway command');
        }
        return;
      }
      if (channel === WS_C2S_CHANNEL) {
        try {
          const payload = JSON.parse(message) as Record<string, unknown>;
          if (payload.type === 'open') {
            const parent = extractTraceparent(payload._meta);
            await withSpan(
              `${WS_C2S_CHANNEL} open`,
              {
                'messaging.system': 'redis',
                'messaging.destination.name': channel,
                streamId: payload.streamId as string | undefined,
              },
              async () => {
                await this.handleWsC2sOpen(payload);
              },
              { parent },
            );
          } else {
            await this.handleWsC2sMessage(payload);
          }
        } catch (err) {
          this.logger.error({ err, channel }, 'failed to process ws c2s message');
        }
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Legacy tunnel commands
  // ---------------------------------------------------------------------------

  private async handleTunnelCreate(controllerId: string, port: number): Promise<void> {
    const tunnelId = `${controllerId}:${port}:${crypto.randomUUID()}`;
    const heldSocket = this.controllerSockets.get(controllerId)?.socket ?? null;
    const socket = heldSocket ?? (await this.findControllerSocket(controllerId));
    if (!socket) {
      this.logger.error({ controllerId, port }, 'controller offline');
      return;
    }
    this.tunnels.set(tunnelId, { controllerId, port, socketId: socket.id });
    socket.emit('port-forward:create', withTraceMeta({ tunnelId, port }));
  }

  // ---------------------------------------------------------------------------
  // HTTP proxy relay
  // ---------------------------------------------------------------------------

  private async handleProxyRequest(payload: ProxyRequestPayload): Promise<void> {
    const { requestId, controllerId, port, path, method, headers, body } = payload;
    const connection = this.controllerSockets.get(controllerId);
    // 多副本静默忽略不变量：本副本未持有目标控制器连接时不发布错误回包
    if (!connection) return;

    if (connection.capabilities.concurrentHttp) {
      const timer = setTimeout(() => {
        const pending = this.pendingHttpRequests.get(requestId);
        if (!pending) return;
        this.pendingHttpRequests.delete(requestId);
        void this.publishError(requestId, 502, 'Proxy timeout').catch(() => undefined);
      }, HTTP_REQUEST_TIMEOUT_MS);
      timer.unref?.();
      this.pendingHttpRequests.set(requestId, {
        controllerId,
        socketId: connection.socket.id,
        port,
        timer,
      });
      connection.socket.emit(
        'port-forward:http:request',
        withTraceMeta({
          requestId,
          port,
          method,
          path,
          headers,
          ...(body !== undefined ? { body } : {}),
        }),
      );
      return;
    }

    // 旧版回退：per-tunnel FIFO 串行排队
    const key = `${controllerId}:${port}`;
    const previous = this.legacyQueues.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const current = this.controllerSockets.get(controllerId);
        if (!current) {
          await this.publishError(requestId, 502, 'Controller disconnected');
          return;
        }
        try {
          await this.executeLegacyHttpRequest(current.socket, {
            requestId,
            controllerId,
            port,
            path,
            method,
            headers,
            body,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.logger.warn({ err, controllerId, port, requestId }, 'legacy gateway request failed');
          await this.publishError(requestId, 502, message || 'Bad gateway');
        }
      });
    this.legacyQueues.set(key, next);
    void next.finally(() => {
      if (this.legacyQueues.get(key) === next) this.legacyQueues.delete(key);
    });
  }

  private async ensureLegacyTunnel(
    controllerId: string,
    port: number,
    socket: Socket,
  ): Promise<string> {
    for (const [id, tunnel] of this.tunnels) {
      if (
        tunnel.controllerId === controllerId &&
        tunnel.port === port &&
        tunnel.socketId === socket.id
      ) {
        return id;
      }
    }
    const tunnelId = `${controllerId}:${port}:${crypto.randomUUID()}`;
    this.tunnels.set(tunnelId, { controllerId, port, socketId: socket.id });
    const created = new Promise<{ success: boolean; error?: string }>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingTunnelCreates.delete(tunnelId);
        this.tunnels.delete(tunnelId);
        resolve({ success: false, error: 'Tunnel creation timeout' });
      }, TUNNEL_CREATE_TIMEOUT_MS);
      timer.unref?.();
      this.pendingTunnelCreates.set(tunnelId, {
        timer,
        resolve: (success, error) => resolve({ success, error }),
      });
    });
    socket.emit('port-forward:create', withTraceMeta({ tunnelId, port }));
    const result = await created;
    if (!result.success) {
      this.tunnels.delete(tunnelId);
      throw new Error(result.error || 'Tunnel creation failed');
    }
    return tunnelId;
  }

  private async executeLegacyHttpRequest(
    socket: Socket,
    payload: ProxyRequestPayload,
  ): Promise<void> {
    const { requestId, controllerId, port, path, method, headers, body } = payload;
    const tunnelId = await this.ensureLegacyTunnel(controllerId, port, socket);

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timeout = setTimeout(() => {
        const ctx = this.proxyRequests.get(requestId);
        if (ctx && !ctx.resolved) {
          ctx.resolved = true;
          ctx.doneResolve = undefined;
          this.proxyRequests.delete(requestId);
          void this.publishError(requestId, 502, 'Proxy timeout').catch(() => undefined);
          done();
        }
      }, HTTP_REQUEST_TIMEOUT_MS);
      timeout.unref?.();

      this.proxyRequests.set(requestId, {
        requestId,
        controllerId,
        port,
        socket,
        responseChunks: [],
        resolved: false,
        timeout,
        doneResolve: done,
      });

      const requestData = JSON.stringify({
        type: 'http-request',
        requestId,
        method,
        path,
        headers,
        ...(body !== undefined ? { body } : {}),
      });
      socket.emit(
        'port-forward:data',
        withTraceMeta({
          tunnelId,
          data: Buffer.from(requestData).toString('base64'),
        }),
      );
    });
  }

  async handleTunnelData(tunnelId: string, data: Buffer): Promise<void> {
    let matchedRequestId: string | null = null;
    const tunnel = this.tunnels.get(tunnelId);
    for (const [requestId, ctx] of this.proxyRequests) {
      if (!ctx.resolved && tunnel && tunnel.controllerId === ctx.controllerId && tunnel.port === ctx.port) {
        matchedRequestId = requestId;
        break;
      }
    }
    // 兼容无隧道映射但按 controller/port 唯一匹配的直接测试场景
    if (!matchedRequestId && !tunnel) {
      for (const [requestId, ctx] of this.proxyRequests) {
        if (!ctx.resolved) {
          matchedRequestId = requestId;
          break;
        }
      }
    }

    if (!matchedRequestId) {
      return;
    }

    const ctx = this.proxyRequests.get(matchedRequestId)!;

    if (data[0] === 123) {
      try {
        const raw = data.toString();
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed.type === 'http-response' && parsed.requestId === ctx.requestId) {
          ctx.resolved = true;
          clearTimeout(ctx.timeout);
          this.proxyRequests.delete(matchedRequestId);
          const finish = ctx.doneResolve;
          ctx.doneResolve = undefined;

          const bodyBuffer = Buffer.from(parsed.body as string, 'base64');
          const headerEnd = bodyBuffer.indexOf('\r\n\r\n');
          if (headerEnd === -1) {
            await this.publishError(ctx.requestId, 502, 'Bad gateway response');
            finish?.();
            return;
          }

          const headerBlock = bodyBuffer.subarray(0, headerEnd).toString();
          const responseBody = bodyBuffer.subarray(headerEnd + 4);
          const statusLine = headerBlock.split('\r\n')[0];
          const statusCode = parseInt(statusLine.split(' ')[1], 10) || 502;

          const headers: Record<string, string | string[]> = {};
          for (const line of headerBlock.split('\r\n').slice(1)) {
            const idx = line.indexOf(':');
            if (idx !== -1) {
              const key = line.slice(0, idx).trim().toLowerCase();
              const value = line.slice(idx + 1).trim();
              if (headers[key] === undefined) headers[key] = value;
              else if (Array.isArray(headers[key])) (headers[key] as string[]).push(value);
              else headers[key] = [headers[key] as string, value];
            }
          }

          if (responseBody.byteLength > config.gatewayMaxResponseBytes) {
            await this.publishError(ctx.requestId, 502, 'Bad gateway');
          } else {
            await this.publishResponse(
              ctx.requestId,
              statusCode,
              headers,
              responseBody.toString('base64'),
            );
          }
          finish?.();
          return;
        }
      } catch {
        // fall through to chunk buffering
      }
    }

    ctx.responseChunks.push(data);
  }

  handleTunnelCreated(tunnelId: string, success: boolean, error?: string): void {
    const waiter = this.pendingTunnelCreates.get(tunnelId);
    if (waiter) {
      clearTimeout(waiter.timer);
      this.pendingTunnelCreates.delete(tunnelId);
      waiter.resolve(success, error);
    }
    if (!success) {
      this.logger.error({ tunnelId, error }, 'tunnel creation failed');
      this.tunnels.delete(tunnelId);
    }
  }

  handleTunnelClose(tunnelId: string): void {
    const tunnel = this.tunnels.get(tunnelId);
    this.tunnels.delete(tunnelId);
    const waiter = this.pendingTunnelCreates.get(tunnelId);
    if (waiter) {
      clearTimeout(waiter.timer);
      this.pendingTunnelCreates.delete(tunnelId);
      waiter.resolve(false, 'Tunnel closed');
    }

    if (tunnel) {
      for (const [requestId, ctx] of this.proxyRequests) {
        if (ctx.controllerId === tunnel.controllerId && ctx.port === tunnel.port && !ctx.resolved) {
          ctx.resolved = true;
          clearTimeout(ctx.timeout);
          this.proxyRequests.delete(requestId);
          const finish = ctx.doneResolve;
          ctx.doneResolve = undefined;
          void this.publishError(requestId, 502, 'Tunnel closed').catch(() => undefined);
          finish?.();
        }
      }
    }
  }

  /** 修复历史缺陷：`tunnel:close` 同时支持按 `{ controllerId, port }` 匹配旧隧道与活跃 WS 流。 */
  handleTunnelCloseByEndpoint(controllerId: string, port: number): void {
    for (const [tunnelId, tunnel] of [...this.tunnels]) {
      if (tunnel.controllerId === controllerId && tunnel.port === port) {
        this.handleTunnelClose(tunnelId);
      }
    }
    for (const [streamId, stream] of [...this.wsStreams]) {
      if (stream.controllerId === controllerId && stream.port === port) {
        this.wsStreams.delete(streamId);
        stream.socket.emit('port-forward:ws:close', { streamId, code: 1000, reason: 'closed' });
        void this.publishWsS2c({
          type: 'close',
          streamId,
          code: 1000,
          reason: 'closed',
        }).catch(() => undefined);
      }
    }
  }

  handleTunnelError(tunnelId: string, error: string): void {
    this.logger.error({ tunnelId, error }, 'tunnel error');
    this.handleTunnelClose(tunnelId);
  }

  // ---------------------------------------------------------------------------
  // Modern concurrent HTTP response
  // ---------------------------------------------------------------------------

  async handleHttpResponse(
    controllerId: string,
    socket: Socket,
    payload: {
      requestId?: string;
      statusCode?: number;
      headers?: Record<string, string | string[]>;
      body?: string;
      error?: string;
    },
  ): Promise<void> {
    const connection = this.controllerSockets.get(controllerId);
    if (!connection || connection.socket.id !== socket.id) return;
    const requestId = payload?.requestId;
    if (typeof requestId !== 'string' || requestId.length === 0) return;
    const pending = this.pendingHttpRequests.get(requestId);
    if (!pending || pending.controllerId !== controllerId || pending.socketId !== socket.id) return;

    clearTimeout(pending.timer);
    this.pendingHttpRequests.delete(requestId);

    if (payload.error) {
      await this.publishError(requestId, 502, 'Bad gateway');
      return;
    }
    const statusCode = typeof payload.statusCode === 'number' ? payload.statusCode : 502;
    const headers: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(payload.headers ?? {})) {
      if (typeof value === 'string') headers[key.toLowerCase()] = value;
      else if (Array.isArray(value)) {
        headers[key.toLowerCase()] = value.filter((item): item is string => typeof item === 'string');
      } else if (typeof value === 'number') {
        headers[key.toLowerCase()] = String(value);
      }
    }
    const bodyBase64 = typeof payload.body === 'string' ? payload.body : '';
    const decodedLength = bodyBase64
      ? Buffer.from(bodyBase64, 'base64').byteLength
      : 0;
    if (decodedLength > config.gatewayMaxResponseBytes) {
      await this.publishError(requestId, 502, 'Bad gateway');
      return;
    }
    await this.publishResponse(requestId, statusCode, headers, bodyBase64);
  }

  // ---------------------------------------------------------------------------
  // WebSocket / HMR relay（单向 Redis 频道 + 多副本静默忽略）
  // ---------------------------------------------------------------------------

  private async handleWsC2sMessage(payload: Record<string, unknown>): Promise<void> {
    const type = payload.type;
    if (type === 'data') {
      const streamId = payload.streamId;
      if (typeof streamId !== 'string') return;
      const stream = this.wsStreams.get(streamId);
      if (!stream) return;
      if (payload.controllerId !== undefined && payload.controllerId !== stream.controllerId) return;
      stream.socket.emit('port-forward:ws:data', {
        streamId,
        data: payload.data,
        isBinary: Boolean(payload.isBinary),
      });
      return;
    }
    if (type === 'close') {
      const streamId = payload.streamId;
      if (typeof streamId !== 'string') return;
      const stream = this.wsStreams.get(streamId);
      if (!stream) return;
      // 通知控制器关闭本地 WS；保留流记录等待 controller 回复 ws:close 后发布 s2c close（保证对称清理）
      stream.socket.emit('port-forward:ws:close', {
        streamId,
        code: typeof payload.code === 'number' ? payload.code : 1000,
        reason: typeof payload.reason === 'string' ? payload.reason : '',
      });
      const fallback = setTimeout(() => {
        if (this.wsStreams.get(streamId) === stream) {
          this.wsStreams.delete(streamId);
          void this.publishWsS2c({
            type: 'close',
            streamId,
            code: typeof payload.code === 'number' ? payload.code : 1000,
            reason: typeof payload.reason === 'string' ? payload.reason : '',
          }).catch(() => undefined);
        }
      }, 5_000);
      fallback.unref?.();
    }
  }

  private async handleWsC2sOpen(payload: Record<string, unknown>): Promise<void> {
    const streamId = payload.streamId;
    const controllerId = payload.controllerId;
    const port = payload.port;
    if (typeof streamId !== 'string' || typeof controllerId !== 'string' || typeof port !== 'number') {
      return;
    }
    const connection = this.controllerSockets.get(controllerId);
    // 多副本非持有者静默忽略（严禁发布 opened accepted:false）
    if (!connection) return;

    if (!connection.capabilities.wsProxy) {
      await this.publishWsS2c({
        type: 'opened',
        streamId,
        accepted: false,
        statusCode: 501,
        error: 'WS_PROXY_UNSUPPORTED',
      });
      return;
    }

    let active = 0;
    for (const stream of this.wsStreams.values()) {
      if (stream.controllerId === controllerId) active += 1;
    }
    if (active >= config.gatewayWsMaxPerController) {
      await this.publishWsS2c({
        type: 'opened',
        streamId,
        accepted: false,
        statusCode: 429,
        error: 'Too many connections',
      });
      return;
    }

    this.wsStreams.set(streamId, {
      streamId,
      controllerId,
      port,
      socketId: connection.socket.id,
      socket: connection.socket,
    });
    connection.socket.emit(
      'port-forward:ws:open',
      withTraceMeta({
        streamId,
        port,
        path: payload.path,
        headers: payload.headers ?? {},
        ...(Array.isArray(payload.protocols) ? { protocols: payload.protocols } : {}),
      }),
    );
  }

  async handleWsOpened(
    controllerId: string,
    socket: Socket,
    payload: {
      streamId?: string;
      accepted?: boolean;
      statusCode?: number;
      headers?: Record<string, string | string[]>;
      error?: string;
    },
  ): Promise<void> {
    const connection = this.controllerSockets.get(controllerId);
    if (!connection || connection.socket.id !== socket.id) return;
    const streamId = payload?.streamId;
    if (typeof streamId !== 'string') return;
    const stream = this.wsStreams.get(streamId);
    if (!stream || stream.controllerId !== controllerId || stream.socketId !== socket.id) return;

    const headers: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(payload.headers ?? {})) {
      if (typeof value === 'string') headers[key] = value;
      else if (Array.isArray(value)) headers[key] = value.filter((item): item is string => typeof item === 'string');
    }
    if (payload.accepted !== true) {
      this.wsStreams.delete(streamId);
      await this.publishWsS2c({
        type: 'opened',
        streamId,
        accepted: false,
        statusCode: typeof payload.statusCode === 'number' ? payload.statusCode : 502,
        error: payload.error || 'Bad gateway',
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      });
      return;
    }
    await this.publishWsS2c({
      type: 'opened',
      streamId,
      accepted: true,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    });
  }

  async handleWsData(
    controllerId: string,
    socket: Socket,
    payload: { streamId?: string; data?: string; isBinary?: boolean },
  ): Promise<void> {
    const connection = this.controllerSockets.get(controllerId);
    if (!connection || connection.socket.id !== socket.id) return;
    const streamId = payload?.streamId;
    if (typeof streamId !== 'string') return;
    const stream = this.wsStreams.get(streamId);
    if (!stream || stream.controllerId !== controllerId || stream.socketId !== socket.id) return;
    await this.publishWsS2c({
      type: 'data',
      streamId,
      data: typeof payload.data === 'string' ? payload.data : '',
      isBinary: Boolean(payload.isBinary),
    });
  }

  async handleWsClose(
    controllerId: string,
    socket: Socket,
    payload: { streamId?: string; code?: number; reason?: string },
  ): Promise<void> {
    const connection = this.controllerSockets.get(controllerId);
    if (!connection || connection.socket.id !== socket.id) return;
    const streamId = payload?.streamId;
    if (typeof streamId !== 'string') return;
    const stream = this.wsStreams.get(streamId);
    if (!stream || stream.controllerId !== controllerId || stream.socketId !== socket.id) return;
    this.wsStreams.delete(streamId);
    await this.publishWsS2c({
      type: 'close',
      streamId,
      code: typeof payload.code === 'number' ? payload.code : 1000,
      reason: typeof payload.reason === 'string' ? payload.reason : '',
    });
  }

  private async publishWsS2c(payload: Record<string, unknown>): Promise<void> {
    await publish(WS_S2C_CHANNEL, payload);
  }

  // ---------------------------------------------------------------------------
  // Publishing helpers
  // ---------------------------------------------------------------------------

  private async publishResponse(
    requestId: string,
    statusCode: number,
    headers: Record<string, string | string[]>,
    body: string,
  ): Promise<void> {
    await publish(RESPONSE_CHANNEL, { requestId, statusCode, headers, body });
  }

  private async publishError(requestId: string, statusCode: number, message: string): Promise<void> {
    const body = Buffer.from(JSON.stringify({ error: message })).toString('base64');
    await this.publishResponse(requestId, statusCode, { 'content-type': 'application/json' }, body);
  }

  private async findControllerSocket(controllerId: string): Promise<Socket | null> {
    if (!this.io) return null;
    const controller = await Controller.findById(controllerId).lean();
    if (!controller) return null;
    const keyId = controller.keyId.toString();
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) return null;
    return this.io.sockets.sockets.get(socketId) || null;
  }
}

export const gatewayRelayService = new GatewayRelayService();
