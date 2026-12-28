import http from 'node:http';
import crypto from 'node:crypto';
import type { ObservationLogger } from './observability/logger.js';
import { logger as rootLogger } from './observability/logger.js';

export type CliHookStatus = 'running' | 'idle' | 'needs_attention';

export interface CliHookStatusEvent {
  sessionId: string;
  ptyId: string;
  status: CliHookStatus;
  message?: string | null;
  seq: number;
  observedAt: string;
}

export interface CliHookServerOptions {
  logger?: ObservationLogger;
  onStatus?: (event: CliHookStatusEvent) => void | boolean | Promise<void | boolean>;
  maxBodyBytes?: number;
  requestTimeoutMs?: number;
  rateLimitPerMinute?: number;
  host?: string;
}

interface SessionBinding {
  sessionId: string;
  ptyId: string;
  routeId: string;
  tokenHash: Buffer;
  seq: number;
  startedAt: number;
  lastHookAt: number;
  rateWindowStart: number;
  rateCount: number;
}

export function sanitizeHookMessage(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500);
  return cleaned.length > 0 ? cleaned : null;
}

export class CliHookServer {
  private readonly log: ObservationLogger;
  private onStatus?: CliHookServerOptions['onStatus'];
  private readonly maxBodyBytes: number;
  private readonly requestTimeoutMs: number;
  private readonly rateLimitPerMinute: number;
  private readonly host: string;
  private server: http.Server | null = null;
  private listening: Promise<void> | null = null;
  private port = 0;
  private readonly bindingsBySession = new Map<string, SessionBinding>();
  private readonly bindingsByRoute = new Map<string, SessionBinding>();
  private readonly pendingLatest = new Map<string, CliHookStatusEvent>();

  constructor(options: CliHookServerOptions = {}) {
    this.log = options.logger ?? rootLogger.child({ component: 'cli-hook-server' });
    this.onStatus = options.onStatus;
    this.maxBodyBytes =
      options.maxBodyBytes ??
      Number(process.env.CLI_HOOK_MAX_BODY_BYTES || 16384);
    this.requestTimeoutMs =
      options.requestTimeoutMs ??
      Number(process.env.CLI_HOOK_REQUEST_TIMEOUT_MS || 2000);
    this.rateLimitPerMinute =
      options.rateLimitPerMinute ??
      Number(process.env.CLI_HOOK_RATE_LIMIT_PER_MINUTE || 60);
    this.host = options.host ?? '127.0.0.1';
  }

  setStatusHandler(handler: CliHookServerOptions['onStatus']): void {
    this.onStatus = handler;
  }

  private async ensureListening(): Promise<void> {
    if (this.server && this.port > 0) return;
    if (this.listening) return this.listening;
    this.listening = new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      server.on('error', (err) => {
        this.log.error({ component: 'cli-hook-server', err }, 'hook server listen failed');
        reject(err);
      });
      server.listen(0, this.host, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') this.port = addr.port;
        this.server = server;
        this.log.info({ component: 'cli-hook-server', port: this.port }, 'cli hook server started');
        resolve();
      });
    });
    return this.listening;
  }

  async bindSession(input: { sessionId: string; ptyId: string }): Promise<{
    ZAG_HOOK_ENDPOINT: string;
    ZAG_HOOK_TOKEN: string;
  }> {
    await this.ensureListening();
    const existing = this.bindingsBySession.get(input.sessionId);
    if (existing && existing.ptyId === input.ptyId) {
      // 同一会话同 ptyId 重新绑定：旧令牌失效，重签新令牌
      this.bindingsByRoute.delete(existing.routeId);
    }
    const routeId = crypto.randomBytes(16).toString('hex');
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(token, 'utf8').digest();
    const binding: SessionBinding = {
      sessionId: input.sessionId,
      ptyId: input.ptyId,
      routeId,
      tokenHash,
      seq: 0,
      startedAt: Date.now(),
      lastHookAt: 0,
      rateWindowStart: 0,
      rateCount: 0,
    };
    this.bindingsBySession.set(input.sessionId, binding);
    this.bindingsByRoute.set(routeId, binding);
    this.pendingLatest.delete(input.sessionId);
    const endpoint = `http://${this.host}:${this.port}/cli-hook/${routeId}`;
    return { ZAG_HOOK_ENDPOINT: endpoint, ZAG_HOOK_TOKEN: token };
  }

  unbindSession(sessionId: string, ptyId?: string): void {
    const binding = this.bindingsBySession.get(sessionId);
    if (!binding) return;
    if (ptyId && binding.ptyId !== ptyId) return;
    this.bindingsBySession.delete(sessionId);
    this.bindingsByRoute.delete(binding.routeId);
    this.pendingLatest.delete(sessionId);
  }

  async flushPendingStatuses(): Promise<number> {
    let sent = 0;
    for (const [sessionId, event] of [...this.pendingLatest.entries()]) {
      const ok = await this.emitStatus(event);
      if (ok) {
        this.pendingLatest.delete(sessionId);
        sent += 1;
      }
    }
    return sent;
  }

  private async emitStatus(event: CliHookStatusEvent): Promise<boolean> {
    if (!this.onStatus) return false;
    try {
      const result = await this.onStatus(event);
      return result !== false;
    } catch {
      return false;
    }
  }

  private reject(res: http.ServerResponse, status: number): void {
    res.statusCode = status;
    res.end();
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      timer = setTimeout(() => {
        if (!res.writableEnded) this.reject(res, 408);
      }, this.requestTimeoutMs);
      timer.unref?.();
      if (req.method !== 'POST') {
        this.reject(res, 404);
        return;
      }
      const url = new URL(req.url ?? '/', `http://${this.host}`);
      const match = url.pathname.match(/^\/cli-hook\/([a-f0-9]{32})$/);
      if (!match) {
        this.reject(res, 404);
        return;
      }
      const binding = this.bindingsByRoute.get(match[1]);
      if (!binding) {
        this.reject(res, 404);
        return;
      }
      const provided =
        typeof req.headers['x-zag-hook-token'] === 'string'
          ? req.headers['x-zag-hook-token']
          : typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
            ? req.headers.authorization.slice(7)
            : '';
      const providedHash = crypto.createHash('sha256').update(provided, 'utf8').digest();
      if (providedHash.length !== binding.tokenHash.length || !crypto.timingSafeEqual(providedHash, binding.tokenHash)) {
        this.reject(res, 401);
        return;
      }
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      if (!contentType.includes('application/json')) {
        this.reject(res, 400);
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      let tooLarge = false;
      await new Promise<void>((resolve) => {
        req.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > this.maxBodyBytes) {
            tooLarge = true;
            resolve();
            return;
          }
          chunks.push(chunk);
        });
        req.on('end', () => resolve());
        req.on('error', () => resolve());
      });
      if (tooLarge) {
        this.reject(res, 413);
        return;
      }
      const now = Date.now();
      if (now - binding.rateWindowStart >= 60_000) {
        binding.rateWindowStart = now;
        binding.rateCount = 0;
      }
      binding.rateCount += 1;
      if (binding.rateCount > this.rateLimitPerMinute) {
        this.reject(res, 429);
        return;
      }
      let payload: Record<string, unknown>;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not_object');
        payload = parsed as Record<string, unknown>;
      } catch {
        this.reject(res, 400);
        return;
      }
      const status = payload.status;
      if (status !== 'running' && status !== 'idle' && status !== 'needs_attention') {
        this.reject(res, 400);
        return;
      }
      let seq: number;
      if (payload.seq === undefined || payload.seq === null) {
        binding.seq += 1;
        seq = binding.seq;
      } else {
        if (
          typeof payload.seq !== 'number' ||
          !Number.isInteger(payload.seq) ||
          payload.seq <= 0 ||
          payload.seq <= binding.seq
        ) {
          this.reject(res, 400);
          return;
        }
        binding.seq = payload.seq;
        seq = payload.seq;
      }
      binding.lastHookAt = now;
      const event: CliHookStatusEvent = {
        sessionId: binding.sessionId,
        ptyId: binding.ptyId,
        status,
        ...(typeof payload.message === 'string'
          ? { message: sanitizeHookMessage(payload.message) }
          : {}),
        seq,
        observedAt:
          typeof payload.observedAt === 'string' && payload.observedAt
            ? payload.observedAt
            : new Date(now).toISOString(),
      };
      const delivered = await this.emitStatus(event);
      if (!delivered) {
        this.pendingLatest.set(binding.sessionId, event);
      } else {
        this.pendingLatest.delete(binding.sessionId);
      }
      this.log.info(
        {
          component: 'cli-hook-server',
          sessionId: binding.sessionId,
          ptyId: binding.ptyId,
          status,
          seq,
          accepted: true,
        },
        'cli hook status accepted',
      );
      res.statusCode = 204;
      res.end();
    } catch {
      this.reject(res, 500);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.listening = null;
    this.port = 0;
    this.bindingsBySession.clear();
    this.bindingsByRoute.clear();
    this.pendingLatest.clear();
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}
