import net from 'node:net';
import http from 'node:http';
import { WebSocket } from 'ws';
import type { Socket } from 'socket.io-client';
import { logger as rootLogger, type ObservationLogger } from './observability/logger.js';

interface Tunnel {
  id: string;
  port: number;
  localSocket: net.Socket | null;
  serverSocket: Socket;
  pendingRequestId?: string | null;
  responseBuffer: Buffer[];
  responseTimer?: ReturnType<typeof setTimeout> | null;
}

const RECONNECT_INTERVAL_MS = 3000;
const HTTP_RESPONSE_COLLECT_MS = 100;

function envPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export interface GatewayManagerOptions {
  maxResponseBytes?: number;
  httpRequestTimeoutMs?: number;
  wsMaxPerController?: number;
  wsHandshakeTimeoutMs?: number;
}

interface PendingHttpRequest {
  request: http.ClientRequest;
  timer: ReturnType<typeof setTimeout> | null;
  settled: boolean;
  settle: () => void;
}

interface ActiveLocalWs {
  streamId: string;
  ws: WebSocket;
  serverSocket: Socket;
  opened: boolean;
  closed: boolean;
  handshakeTimer: ReturnType<typeof setTimeout> | null;
}

export class GatewayManager {
  private tunnels: Map<string, Tunnel> = new Map();
  private reconnectTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private pendingHttp: Map<string, PendingHttpRequest> = new Map();
  private activeWs: Map<string, ActiveLocalWs> = new Map();
  private log: ObservationLogger;
  private readonly maxResponseBytes: number;
  private readonly httpRequestTimeoutMs: number;
  private readonly wsMaxPerController: number;
  private readonly wsHandshakeTimeoutMs: number;

  constructor(logger?: ObservationLogger, options: GatewayManagerOptions = {}) {
    this.log = logger ?? rootLogger.child({ component: 'gateway' });
    this.maxResponseBytes = options.maxResponseBytes ?? envPositiveInt('GATEWAY_MAX_RESPONSE_BYTES', 20 * 1024 * 1024);
    this.httpRequestTimeoutMs = options.httpRequestTimeoutMs ?? 30_000;
    this.wsMaxPerController = options.wsMaxPerController ?? envPositiveInt('GATEWAY_WS_MAX_PER_CONTROLLER', 16);
    this.wsHandshakeTimeoutMs = options.wsHandshakeTimeoutMs ?? envPositiveInt('GATEWAY_WS_HANDSHAKE_TIMEOUT_MS', 5_000);
  }

  // ---------------------------------------------------------------------------
  // Modern concurrent HTTP（port-forward:http:request / response）
  // ---------------------------------------------------------------------------

  handshakeInFlight(): number {
    return this.activeWs.size;
  }

  private normalizeOutgoingHeaders(headers: unknown): http.OutgoingHttpHeaders {
    const result: http.OutgoingHttpHeaders = {};
    if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return result;
    for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      if (lower === 'host' || lower === 'connection' || lower === 'upgrade' || lower === 'transfer-encoding') continue;
      if (typeof value === 'string') result[lower] = value;
      else if (Array.isArray(value)) {
        result[lower] = value.filter((item): item is string => typeof item === 'string');
      }
    }
    return result;
  }

  private normalizeResponseHeaders(headers: http.IncomingHttpHeaders): Record<string, string | string[]> {
    const result: Record<string, string | string[]> = {};
    for (const [key, value] of Object.entries(headers)) {
      if (typeof value === 'string') result[key.toLowerCase()] = value;
      else if (Array.isArray(value)) {
        result[key.toLowerCase()] = value.filter((item): item is string => typeof item === 'string');
      }
    }
    return result;
  }

  private respondHttp(
    requestId: string,
    serverSocket: Socket,
    payload: {
      statusCode: number;
      headers: Record<string, string | string[]>;
      body: string;
      error?: string;
    },
  ): void {
    const entry = this.pendingHttp.get(requestId);
    if (entry) {
      entry.settled = true;
      if (entry.timer) clearTimeout(entry.timer);
      this.pendingHttp.delete(requestId);
    }
    serverSocket.emit('port-forward:http:response', {
      requestId,
      statusCode: payload.statusCode,
      headers: payload.headers,
      body: payload.body,
      ...(payload.error ? { error: payload.error } : {}),
    });
  }

  private respondHttpError(requestId: string, serverSocket: Socket, statusCode: number, error: string): void {
    const body = Buffer.from(JSON.stringify({ error })).toString('base64');
    this.respondHttp(requestId, serverSocket, {
      statusCode,
      headers: { 'content-type': 'application/json' },
      body,
      error,
    });
  }

  handleHttpRequest(
    payload: {
      requestId?: string;
      port?: number;
      method?: string;
      path?: string;
      headers?: unknown;
      body?: string;
    },
    serverSocket: Socket,
  ): void {
    const requestId = payload?.requestId;
    const port = payload?.port;
    if (typeof requestId !== 'string' || !requestId || typeof port !== 'number') return;
    if (this.pendingHttp.has(requestId)) return;

    const method = typeof payload.method === 'string' ? payload.method : 'GET';
    const requestPath = typeof payload.path === 'string' && payload.path ? payload.path : '/';
    const headers = this.normalizeOutgoingHeaders(payload.headers);
    const body = typeof payload.body === 'string' && payload.body
      ? Buffer.from(payload.body, 'base64')
      : undefined;

    if (body) {
      headers['content-length'] = String(body.byteLength);
    } else if (method === 'GET' || method === 'HEAD') {
      delete headers['content-length'];
      delete headers['content-type'];
    }

    let request: http.ClientRequest;
    try {
      request = http.request(
        {
          host: '127.0.0.1',
          port,
          method,
          path: requestPath,
          headers,
        },
        (res) => {
          const statusCode = res.statusCode ?? 502;
          const responseHeaders = this.normalizeResponseHeaders(res.headers);
          const chunks: Buffer[] = [];
          let total = 0;
          let aborted = false;
          const finish = () => {
            if (aborted) return;
            const existing = this.pendingHttp.get(requestId);
            if (!existing || existing.settled) return;
            const buffer = Buffer.concat(chunks);
            this.respondHttp(requestId, serverSocket, {
              statusCode,
              headers: responseHeaders,
              body: buffer.toString('base64'),
            });
          };
          res.on('data', (chunk: Buffer | string) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.byteLength;
            if (total > this.maxResponseBytes) {
              aborted = true;
              res.destroy();
              request.destroy();
              this.respondHttpError(requestId, serverSocket, 502, 'Bad gateway');
              return;
            }
            chunks.push(buf);
          });
          res.on('end', finish);
          res.on('error', () => {
            if (aborted) return;
            this.respondHttpError(requestId, serverSocket, 502, 'Bad gateway');
          });
        },
      );
    } catch (err) {
      this.respondHttpError(requestId, serverSocket, 502, 'Bad gateway');
      return;
    }

    const timer = setTimeout(() => {
      const entry = this.pendingHttp.get(requestId);
      if (!entry || entry.settled) return;
      request.destroy();
      this.respondHttpError(requestId, serverSocket, 502, 'Proxy timeout');
    }, this.httpRequestTimeoutMs);
    timer.unref?.();

    const entry: PendingHttpRequest & { serveResponse?: boolean } = {
      request,
      timer,
      settled: false,
      settle: () => undefined,
    };
    this.pendingHttp.set(requestId, entry);

    request.on('error', () => {
      const current = this.pendingHttp.get(requestId);
      if (!current || current.settled) return;
      this.respondHttpError(requestId, serverSocket, 502, 'Bad gateway');
    });

    if (body) request.write(body);
    request.end();
  }

  // ---------------------------------------------------------------------------
  // WebSocket / HMR local bridge
  // ---------------------------------------------------------------------------

  private emitWsOpenedFailure(
    entry: ActiveLocalWs,
    statusCode: number,
    error: string,
  ): void {
    if (entry.closed) return;
    entry.closed = true;
    if (entry.handshakeTimer) {
      clearTimeout(entry.handshakeTimer);
      entry.handshakeTimer = null;
    }
    this.activeWs.delete(entry.streamId);
    try {
      entry.ws.terminate();
    } catch {
      // ignore
    }
    entry.serverSocket.emit('port-forward:ws:opened', {
      streamId: entry.streamId,
      accepted: false,
      statusCode,
      error,
    });
  }

  handleWsOpen(
    payload: { streamId?: string; port?: number; path?: string; headers?: unknown; protocols?: unknown },
    serverSocket: Socket,
  ): void {
    const streamId = payload?.streamId;
    const port = payload?.port;
    if (typeof streamId !== 'string' || !streamId || typeof port !== 'number') return;
    if (this.activeWs.has(streamId)) return;
    if (this.activeWs.size >= this.wsMaxPerController) {
      serverSocket.emit('port-forward:ws:opened', {
        streamId,
        accepted: false,
        statusCode: 429,
        error: 'Too many connections',
      });
      return;
    }
    const rawPath = typeof payload.path === 'string' && payload.path ? payload.path : '/';
    const requestPath = rawPath.startsWith('/') ? rawPath : '/' + rawPath;
    const protocols = Array.isArray(payload.protocols)
      ? payload.protocols.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : undefined;
    const headers = this.normalizeOutgoingHeaders(payload.headers);

    let ws: WebSocket;
    try {
      ws = new WebSocket(
        `ws://127.0.0.1:${port}${requestPath}`,
        protocols && protocols.length > 0 ? protocols : undefined,
        { headers: headers as Record<string, string>, handshakeTimeout: this.wsHandshakeTimeoutMs },
      );
    } catch {
      serverSocket.emit('port-forward:ws:opened', {
        streamId,
        accepted: false,
        statusCode: 502,
        error: 'Bad gateway',
      });
      return;
    }

    const entry: ActiveLocalWs = {
      streamId,
      ws,
      serverSocket,
      opened: false,
      closed: false,
      handshakeTimer: null,
    };
    this.activeWs.set(streamId, entry);
    entry.handshakeTimer = setTimeout(() => {
      if (!entry.opened && !entry.closed) {
        this.emitWsOpenedFailure(entry, 502, 'Bad gateway');
      }
    }, this.wsHandshakeTimeoutMs);
    entry.handshakeTimer.unref?.();

    ws.on('open', () => {
      if (entry.closed) return;
      entry.opened = true;
      if (entry.handshakeTimer) {
        clearTimeout(entry.handshakeTimer);
        entry.handshakeTimer = null;
      }
      serverSocket.emit('port-forward:ws:opened', {
        streamId,
        accepted: true,
        headers: ws.protocol ? { 'sec-websocket-protocol': ws.protocol } : {},
      });
    });

    ws.on('unexpected-response', (_req, res) => {
      const statusCode = res.statusCode && res.statusCode >= 400 ? res.statusCode : 502;
      const error = statusCode === 501 ? 'WS_PROXY_UNSUPPORTED' : 'Bad gateway';
      res.resume();
      this.emitWsOpenedFailure(entry, statusCode === 501 ? 501 : 502, error);
    });

    ws.on('message', (data, isBinary) => {
      if (entry.closed) return;
      let buffer: Buffer;
      if (Array.isArray(data)) buffer = Buffer.concat(data.map((item) => Buffer.from(item)));
      else if (Buffer.isBuffer(data)) buffer = data;
      else buffer = Buffer.from(data as ArrayBuffer);
      serverSocket.emit('port-forward:ws:data', {
        streamId,
        data: buffer.toString('base64'),
        isBinary: Boolean(isBinary),
      });
    });

    ws.on('error', () => {
      if (!entry.opened && !entry.closed) {
        this.emitWsOpenedFailure(entry, 502, 'Bad gateway');
      }
    });

    ws.on('close', (code, reason) => {
      if (entry.closed) return;
      entry.closed = true;
      if (entry.handshakeTimer) {
        clearTimeout(entry.handshakeTimer);
        entry.handshakeTimer = null;
      }
      this.activeWs.delete(streamId);
      if (entry.opened) {
        serverSocket.emit('port-forward:ws:close', {
          streamId,
          code,
          reason: reason ? reason.toString() : '',
        });
      }
    });
  }

  handleWsData(payload: { streamId?: string; data?: string; isBinary?: boolean }): void {
    const streamId = payload?.streamId;
    if (typeof streamId !== 'string') return;
    const entry = this.activeWs.get(streamId);
    if (!entry || !entry.opened || entry.closed) return;
    if (entry.ws.readyState !== WebSocket.OPEN) return;
    try {
      entry.ws.send(Buffer.from(typeof payload.data === 'string' ? payload.data : '', 'base64'), {
        binary: Boolean(payload.isBinary),
      });
    } catch {
      // ignore send failures; close event will clean up
    }
  }

  handleWsClose(payload: { streamId?: string; code?: number; reason?: string }): void {
    const streamId = payload?.streamId;
    if (typeof streamId !== 'string') return;
    const entry = this.activeWs.get(streamId);
    if (!entry || entry.closed) return;
    const code = typeof payload.code === 'number' ? payload.code : 1000;
    const reason = typeof payload.reason === 'string' ? payload.reason : '';
    try {
      if (entry.ws.readyState === WebSocket.OPEN) entry.ws.close(code, reason);
      else if (entry.ws.readyState !== WebSocket.CLOSED) entry.ws.terminate();
      else {
        entry.closed = true;
        this.activeWs.delete(streamId);
      }
    } catch {
      entry.ws.terminate();
    }
  }

  async createTunnel(tunnelId: string, port: number, serverSocket: Socket): Promise<void> {
    this.tunnels.set(tunnelId, { id: tunnelId, port, localSocket: null, serverSocket, responseBuffer: [] });
    await this.connect(tunnelId, true);
  }

  private async connect(tunnelId: string, isInitial: boolean): Promise<void> {
    const tunnel = this.tunnels.get(tunnelId);
    if (!tunnel) return;

    const localSocket = net.connect({ host: '127.0.0.1', port: tunnel.port });
    localSocket.setKeepAlive(true, 5000);

    return new Promise<void>((resolve) => {
      const onError = (err: Error) => {
        this.log.error({ event: 'gateway_tunnel_error', tunnelId, err }, 'gateway tunnel error');
        localSocket.destroy();
        this.scheduleReconnect(tunnelId);
        resolve();
      };

      localSocket.once('error', onError);

      localSocket.once('connect', () => {
        localSocket.removeListener('error', onError);

        tunnel.localSocket = localSocket;
        this.log.info({ event: 'gateway_tunnel_connected', tunnelId, port: tunnel.port }, 'gateway tunnel connected');

        if (isInitial) {
          tunnel.serverSocket.emit('port-forward:created', { tunnelId, success: true });
        }

        localSocket.on('data', (data: Buffer) => {
          if (tunnel.pendingRequestId) {
            tunnel.responseBuffer.push(data);
            if (tunnel.responseTimer) clearTimeout(tunnel.responseTimer);
            tunnel.responseTimer = setTimeout(() => this.flushResponse(tunnel), HTTP_RESPONSE_COLLECT_MS);
          } else {
            tunnel.serverSocket.emit('port-forward:data', {
              tunnelId,
              data: data.toString('base64'),
            });
          }
        });

        localSocket.on('close', () => {
          this.log.info({ event: 'gateway_local_socket_closed', tunnelId }, 'gateway local socket closed');
          tunnel.localSocket = null;
          this.scheduleReconnect(tunnelId);
        });

        localSocket.on('error', (err: Error) => {
          this.log.error({ event: 'gateway_local_socket_error', tunnelId, err }, 'gateway local socket error');
          tunnel.serverSocket.emit('port-forward:error', { tunnelId, error: err.message });
        });

        resolve();
      });
    });
  }

  private flushResponse(tunnel: Tunnel): void {
    if (!tunnel.pendingRequestId) return;
    const combined = Buffer.concat(tunnel.responseBuffer);
    tunnel.responseBuffer = [];
    const requestId = tunnel.pendingRequestId;
    tunnel.pendingRequestId = null;
    tunnel.responseTimer = null;

    tunnel.serverSocket.emit('port-forward:data', {
      tunnelId: tunnel.id,
      data: Buffer.from(JSON.stringify({
        type: 'http-response',
        requestId,
        body: combined.toString('base64'),
      })).toString('base64'),
    });
  }

  private scheduleReconnect(tunnelId: string): void {
    if (!this.tunnels.has(tunnelId) || this.reconnectTimers.has(tunnelId)) return;

    // 3s 周期重连属轮询类高频事件 → debug（R6 日志量控制）
    this.log.debug({ event: 'gateway_reconnect_scheduled', tunnelId }, 'gateway scheduling reconnection');
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(tunnelId);
      this.connect(tunnelId, false);
    }, RECONNECT_INTERVAL_MS);

    this.reconnectTimers.set(tunnelId, timer);
  }

  handleTunnelData(tunnelId: string, data: string): void {
    const tunnel = this.tunnels.get(tunnelId);
    if (!tunnel) {
      this.log.warn({ event: 'gateway_unknown_tunnel', tunnelId }, 'gateway data for unknown tunnel');
      return;
    }

    const buffer = Buffer.from(data, 'base64');
    let parsed: any;
    try {
      parsed = JSON.parse(buffer.toString('utf8'));
    } catch {
      if (tunnel.localSocket) {
        tunnel.localSocket.write(buffer);
      }
      return;
    }

    if (parsed.type === 'http-request') {
      const { method, path, headers, body } = parsed;
      let rawRequest = `${method} ${path} HTTP/1.1\r\n`;
      for (const [key, value] of Object.entries(headers || {})) {
        rawRequest += `${key}: ${value}\r\n`;
      }
      rawRequest += `Host: 127.0.0.1:${tunnel.port}\r\n`;
      rawRequest += 'Connection: close\r\n';
      rawRequest += '\r\n';
      if (body) rawRequest += Buffer.from(body, 'base64').toString('utf8');

      tunnel.pendingRequestId = parsed.requestId;
      tunnel.responseBuffer = [];

      if (tunnel.localSocket) {
        tunnel.localSocket.write(rawRequest);
      }
      return;
    }

    if (tunnel.localSocket) {
      tunnel.localSocket.write(buffer);
    }
  }

  closeTunnel(tunnelId: string): void {
    const tunnel = this.tunnels.get(tunnelId);
    if (!tunnel) return;

    this.log.info({ event: 'gateway_tunnel_close', tunnelId }, 'gateway closing tunnel');

    const timer = this.reconnectTimers.get(tunnelId);
    if (timer) {
      clearTimeout(timer);
      this.reconnectTimers.delete(tunnelId);
    }

    this.tunnels.delete(tunnelId);

    if (tunnel.localSocket) {
      tunnel.localSocket.destroy();
    }
    tunnel.serverSocket.emit('port-forward:close', { tunnelId });
  }

  closeAll(): void {
    this.log.info(
      { event: 'gateway_close_all', count: this.tunnels.size },
      'gateway closing all tunnels',
    );

    for (const [tunnelId, tunnel] of [...this.tunnels]) {
      const timer = this.reconnectTimers.get(tunnelId);
      if (timer) {
        clearTimeout(timer);
        this.reconnectTimers.delete(tunnelId);
      }

      this.tunnels.delete(tunnelId);

      if (tunnel.localSocket) {
        tunnel.localSocket.destroy();
      }
      tunnel.serverSocket.emit('port-forward:close', { tunnelId: tunnel.id });
    }

    // 同步销毁进行中的并发 HTTP 请求与全部活跃本地 WS 连接，防重连泄漏
    for (const [requestId, entry] of [...this.pendingHttp]) {
      entry.settled = true;
      if (entry.timer) clearTimeout(entry.timer);
      try {
        entry.request.destroy();
      } catch {
        // ignore
      }
      this.pendingHttp.delete(requestId);
    }
    for (const [streamId, entry] of [...this.activeWs]) {
      entry.closed = true;
      if (entry.handshakeTimer) clearTimeout(entry.handshakeTimer);
      try {
        entry.ws.terminate();
      } catch {
        // ignore
      }
      this.activeWs.delete(streamId);
    }
  }
}

export const gatewayManager = new GatewayManager();
