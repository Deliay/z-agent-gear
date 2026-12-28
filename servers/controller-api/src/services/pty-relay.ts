import type { Server as SocketIOServer, Socket } from 'socket.io';
import type { Redis } from 'ioredis';
import mongoose from 'mongoose';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { config } from '../config/index.js';
import { Session } from '../models/session.js';
import { cliHookStatusService } from './cli-hook-status-service.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';

export const PTY_NAMESPACE = '/pty';
export const PTY_TOKEN_PREFIX = 'pty:token:';
export const PTY_BIND_PREFIX = 'pty:bind:';
export const PTY_RESIZE_MIN_COLS = 5;
export const PTY_RESIZE_MAX_COLS = 500;
export const PTY_RESIZE_MIN_ROWS = 5;
export const PTY_RESIZE_MAX_ROWS = 300;
export const PTY_MAX_CHUNK_BYTES = 64 * 1024;
export const PTY_INPUT_RATE_WINDOW_MS = 1000;
export const PTY_INPUT_RATE_MAX_BYTES = 256 * 1024;
export const PTY_OUTPUT_HIGH_WATER_BYTES = 256 * 1024;
export const PTY_OUTPUT_LOW_WATER_BYTES = 128 * 1024;
export const PTY_TAKEOVER_LEASE_PREFIX = 'session:takeover:';

export type PtyLaunchMode = 'SHELL' | 'TUI_ATTACH' | 'PTY_CLI';

export interface PtyTokenClaims {
  userId: string;
  tenantId: string;
  workspaceId: string;
  sessionId: string;
  controllerId: string;
  cwd: string;
  ptyId: string;
  resourceScopeId?: string;
  launchMode?: PtyLaunchMode;
  takeoverPtyId?: string;
  command?: string[];
}

interface PtyOpenPayload {
  ptyId: string;
  cols?: number;
  rows?: number;
}

interface PtyBinding {
  socket: Socket;
  claims: PtyTokenClaims;
  active: boolean;
  openedAt: number | null;
  openedAudited: boolean;
  closedAudited: boolean;
  rateWindowStartedAt: number;
  rateBytes: number;
  outputDropped: boolean;
  launchMode: PtyLaunchMode;
}

interface PtyEventPayload {
  ptyId?: unknown;
  data?: unknown;
  cols?: unknown;
  rows?: unknown;
  shell?: unknown;
  cwd?: unknown;
  exitCode?: unknown;
  signal?: unknown;
  reason?: unknown;
  code?: unknown;
  message?: unknown;
  launchMode?: unknown;
  attached?: unknown;
  replayBytes?: unknown;
  ackIfMissing?: unknown;
}

export interface PtyRelayDeps {
  redis?: {
    getdel: (key: string) => Promise<string | null>;
    get?: (key: string) => Promise<string | null>;
    set?: (...args: unknown[]) => unknown;
    del?: (...args: unknown[]) => unknown;
    expire?: (...args: unknown[]) => unknown;
    ttl?: (...args: unknown[]) => unknown;
  };
  logger?: ObservationLogger;
  now?: () => number;
  writeBufferBytes?: (socket: Socket) => number;
}

function defaultWriteBufferBytes(socket: Socket): number {
  const transport = (socket.conn as { transport?: { socket?: unknown } } | undefined)?.transport;
  const raw = (transport?.socket as { _socket?: unknown } | undefined)?._socket ?? transport?.socket;
  if (raw && typeof raw === 'object') {
    const writableLength = (raw as { writableLength?: unknown }).writableLength;
    if (typeof writableLength === 'number' && Number.isFinite(writableLength)) return writableLength;
    const bufferedAmount = (raw as { bufferedAmount?: unknown }).bufferedAmount;
    if (typeof bufferedAmount === 'number' && Number.isFinite(bufferedAmount)) return bufferedAmount;
  }
  return 0;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function clampResize(cols: unknown, rows: unknown): { cols: number; rows: number } {
  const rawCols = typeof cols === 'number' && Number.isFinite(cols) ? Math.floor(cols) : PTY_RESIZE_MIN_COLS;
  const rawRows = typeof rows === 'number' && Number.isFinite(rows) ? Math.floor(rows) : PTY_RESIZE_MIN_ROWS;
  return {
    cols: Math.min(PTY_RESIZE_MAX_COLS, Math.max(PTY_RESIZE_MIN_COLS, rawCols)),
    rows: Math.min(PTY_RESIZE_MAX_ROWS, Math.max(PTY_RESIZE_MIN_ROWS, rawRows)),
  };
}

const LAUNCH_MODES: readonly PtyLaunchMode[] = ['SHELL', 'TUI_ATTACH', 'PTY_CLI'];

function parseClaims(raw: string): PtyTokenClaims | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PtyTokenClaims>;
    if (
      typeof parsed.userId !== 'string' ||
      typeof parsed.tenantId !== 'string' ||
      typeof parsed.workspaceId !== 'string' ||
      typeof parsed.sessionId !== 'string' ||
      typeof parsed.controllerId !== 'string' ||
      typeof parsed.cwd !== 'string' ||
      typeof parsed.ptyId !== 'string'
    ) {
      return null;
    }
    if (parsed.resourceScopeId !== undefined && typeof parsed.resourceScopeId !== 'string') return null;
    if (!parsed.ptyId.startsWith(`${parsed.sessionId}:`)) return null;
    if (parsed.launchMode !== undefined) {
      if (!LAUNCH_MODES.includes(parsed.launchMode as PtyLaunchMode)) return null;
      if (parsed.launchMode !== 'TUI_ATTACH') {
        if (parsed.command !== undefined || parsed.takeoverPtyId !== undefined) return null;
      } else {
        if (
          parsed.takeoverPtyId !== undefined &&
          (typeof parsed.takeoverPtyId !== 'string' || parsed.takeoverPtyId !== parsed.ptyId)
        ) {
          return null;
        }
        if (
          parsed.command !== undefined &&
          (!Array.isArray(parsed.command) || !parsed.command.every((item) => typeof item === 'string'))
        ) {
          return null;
        }
      }
    } else if (parsed.command !== undefined || parsed.takeoverPtyId !== undefined) {
      return null;
    }
    return parsed as PtyTokenClaims;
  } catch {
    return null;
  }
}

export class PtyRelay {
  private readonly namespace: ReturnType<SocketIOServer['of']>;
  private readonly redis: PtyRelayDeps['redis'];
  private readonly log: ObservationLogger;
  private readonly now: () => number;
  private readonly writeBufferBytes: (socket: Socket) => number;
  private readonly bindingsBySocket = new Map<string, PtyBinding>();
  private readonly bindingsByPtyId = new Map<string, PtyBinding>();
  private readonly controllerSockets = new Map<string, Socket>();
  private readonly serverCloseRequests = new Map<
    string,
    { sessionId: string; launchMode: PtyLaunchMode; expiresAt: number }
  >();
  private readonly lastLeaseRenewAt = new Map<string, number>();

  constructor(io: SocketIOServer, deps: PtyRelayDeps = {}) {
    this.namespace = io.of(PTY_NAMESPACE);
    this.redis = (deps.redis ?? getRedisClient()) as unknown as PtyRelayDeps['redis'];
    this.log = deps.logger ?? rootLogger.child({ component: 'pty' });
    this.now = deps.now ?? (() => Date.now());
    this.writeBufferBytes = deps.writeBufferBytes ?? defaultWriteBufferBytes;
  }

  private async redisGet(key: string): Promise<string | null> {
    const getter = this.redis?.get;
    if (typeof getter !== 'function') return null;
    try {
      return await getter.call(this.redis, key);
    } catch {
      return null;
    }
  }

  private async redisSet(key: string, value: string, exSeconds: number): Promise<void> {
    const setter = this.redis?.set;
    if (typeof setter !== 'function') return;
    try {
      await (setter as (...args: unknown[]) => unknown).call(this.redis, key, value, 'EX', exSeconds);
    } catch {
      // ignore
    }
  }

  private async redisDel(key: string): Promise<void> {
    const deleter = this.redis?.del;
    if (typeof deleter !== 'function') return;
    try {
      await (deleter as (...args: unknown[]) => unknown).call(this.redis, key);
    } catch {
      // ignore
    }
  }

  setupNamespace(): void {
    const nsp = this.namespace;
    nsp.use((socket: Socket, next: (err?: Error) => void) => {
      void this.authenticate(socket).then(
        (ok) => {
          if (ok) next();
          else next(new Error((socket.data.ptyBindRejected as string | undefined) ?? 'TOKEN_INVALID'));
        },
        (err) => {
          this.log.error({ event: 'pty_handshake_error', err }, 'pty handshake failed');
          next(new Error('TOKEN_INVALID'));
        },
      );
    });

    nsp.on('connection', (socket: Socket) => {
      const claims = socket.data.pty as PtyTokenClaims | undefined;
      if (!claims) {
        socket.disconnect(true);
        return;
      }
      const launchMode: PtyLaunchMode = claims.launchMode ?? 'SHELL';
      const binding: PtyBinding = {
        socket,
        claims,
        active: true,
        openedAt: null,
        openedAudited: false,
        closedAudited: false,
        rateWindowStartedAt: this.now(),
        rateBytes: 0,
        outputDropped: false,
        launchMode,
      };
      this.bindingsBySocket.set(socket.id, binding);
      if (launchMode === 'SHELL' || launchMode === 'TUI_ATTACH') {
        this.bindingsByPtyId.set(claims.ptyId, binding);
      }

      socket.on('pty:open', (payload: PtyOpenPayload) => {
        if (launchMode === 'SHELL') void this.handleOpen(binding, payload);
        else void this.handleOpenV2(binding, payload);
      });
      socket.on('pty:data', (payload: PtyEventPayload) => this.handleData(binding, payload));
      socket.on('pty:resize', (payload: PtyEventPayload) => this.handleResize(binding, payload));
      socket.on('pty:close', (payload: PtyEventPayload) => this.handleClose(binding, payload));
      socket.on('disconnect', () => this.handleBrowserDisconnect(socket.id));
    });
  }

  registerControllerSocket(controllerId: string, socket: Socket): void {
    this.controllerSockets.set(controllerId, socket);
  }

  unregisterControllerSocket(controllerId: string): void {
    this.controllerSockets.delete(controllerId);
  }

  private async authenticate(socket: Socket): Promise<boolean> {
    const token = asNonEmptyString(socket.handshake.auth?.token);
    if (!token) {
      this.log.warn(
        { component: 'pty', event: 'token_rejected', reason: 'missing' },
        'pty token rejected',
      );
      return false;
    }
    const raw = await this.redis!.getdel(`${PTY_TOKEN_PREFIX}${token}`);
    if (!raw) {
      this.log.warn(
        { component: 'pty', event: 'token_rejected', reason: 'not_found_or_consumed' },
        'pty token rejected',
      );
      return false;
    }
    const claims = parseClaims(raw);
    if (!claims) {
      this.log.warn(
        { component: 'pty', event: 'token_rejected', reason: 'invalid_claims' },
        'pty token rejected',
      );
      return false;
    }
    // 已有 pty:bind 且 launchMode/session/controller 不一致时拒绝（防旧令牌跨模式附着）
    if (claims.launchMode) {
      const existingRaw = await this.redisGet(`${PTY_BIND_PREFIX}${claims.ptyId}`);
      if (existingRaw) {
        try {
          const existing = JSON.parse(existingRaw) as Record<string, unknown>;
          if (
            existing.sessionId !== claims.sessionId ||
            existing.controllerId !== claims.controllerId ||
            existing.launchMode !== claims.launchMode
          ) {
            socket.data.ptyBindRejected = 'LAUNCH_MODE_MISMATCH';
            this.log.warn(
              { component: 'pty', event: 'token_rejected', reason: 'bind_mismatch' },
              'pty token rejected',
            );
            return false;
          }
        } catch {
          // ignore invalid bind
        }
      }
    }
    if (claims.launchMode === 'TUI_ATTACH' || claims.launchMode === 'PTY_CLI') {
      if (mongoose.connection.readyState !== 1) {
        socket.data.ptyBindRejected = claims.launchMode === 'TUI_ATTACH' ? 'TAKEOVER_NOT_ACTIVE' : 'CLI_SESSION_NOT_RUNNING';
        return false;
      }
      const session = (await Session.findById(claims.sessionId).lean().catch(() => null)) as
        | Record<string, unknown>
        | null;
      const controllerOk = String(session?.controllerId ?? '') === claims.controllerId;
      if (claims.launchMode === 'TUI_ATTACH') {
        const valid =
          session &&
          controllerOk &&
          session.terminalTakeoverActive === true &&
          String(session.terminalTakeoverPtyId ?? '') === claims.ptyId;
        if (!valid) {
          socket.data.ptyBindRejected = 'TAKEOVER_NOT_ACTIVE';
          this.log.warn({ component: 'pty', event: 'token_rejected', reason: 'takeover_not_active' }, 'pty token rejected');
          return false;
        }
      } else {
        const valid = controllerOk && this.isActiveCliSession(session, claims);
        if (!valid) {
          const stalePtyToken = Boolean(
            session &&
            controllerOk &&
            session.protocolMode === 'PTY_CLI' &&
            session.activePtyId &&
            String(session.activePtyId) !== claims.ptyId &&
            ['connecting', 'idling', 'running'].includes(String(session.status ?? '')),
          );
          socket.data.ptyBindRejected = stalePtyToken ? 'TOKEN_INVALID' : 'CLI_SESSION_NOT_RUNNING';
          this.log.warn({ component: 'pty', event: 'token_rejected', reason: stalePtyToken ? 'stale_pty_token' : 'cli_session_not_running' }, 'pty token rejected');
          return false;
        }
      }
    }
    socket.data.pty = claims;
    const traceparent = asNonEmptyString(socket.handshake.auth?.traceparent);
    if (traceparent) socket.data.traceparent = traceparent;
    if (claims.launchMode && claims.launchMode !== 'SHELL') {
      await this.writeBind(claims, socket.id);
    }
    this.log.info(
      {
        component: 'pty',
        event: 'pty_handshake',
        sessionId: claims.sessionId,
        controllerId: claims.controllerId,
        ptyId: claims.ptyId,
      },
      'pty connection authenticated',
    );
    return true;
  }

  private isActiveCliSession(
    session: Record<string, unknown> | null,
    claims: PtyTokenClaims,
  ): boolean {
    return Boolean(
      session &&
      session.protocolMode === 'PTY_CLI' &&
      ['connecting', 'idling', 'running'].includes(String(session.status ?? '')) &&
      String(session.controllerId ?? '') === claims.controllerId &&
      String(session.activePtyId ?? '') === claims.ptyId,
    );
  }

  private async writeBind(claims: PtyTokenClaims, socketId: string): Promise<void> {
    const nowIso = new Date(this.now()).toISOString();
    const existingRaw = await this.redisGet(`${PTY_BIND_PREFIX}${claims.ptyId}`);
    let attachedAt = nowIso;
    if (existingRaw) {
      try {
        const existing = JSON.parse(existingRaw) as { attachedAt?: string };
        if (typeof existing.attachedAt === 'string') attachedAt = existing.attachedAt;
      } catch {
        // ignore
      }
    }
    const payload = {
      ptyId: claims.ptyId,
      sessionId: claims.sessionId,
      controllerId: claims.controllerId,
      launchMode: claims.launchMode ?? 'SHELL',
      attach: claims.launchMode === 'PTY_CLI',
      userId: claims.userId,
      tenantId: claims.tenantId,
      socketId,
      attachedAt,
      updatedAt: nowIso,
    };
    await this.redisSet(
      `${PTY_BIND_PREFIX}${claims.ptyId}`,
      JSON.stringify(payload),
      config.ptyBindTtlSeconds,
    );
  }

  private controllerSocketFor(claims: PtyTokenClaims): Socket | null {
    return this.controllerSockets.get(claims.controllerId) ?? null;
  }

  private emitError(binding: PtyBinding, code: string, message = code): void {
    binding.socket.emit('pty:error', {
      ptyId: binding.claims.ptyId,
      code,
      message,
    });
  }

  private assertBoundPty(binding: PtyBinding, payload: PtyEventPayload): string | null {
    const ptyId = asNonEmptyString(payload?.ptyId);
    if (!ptyId || !binding.active || ptyId !== binding.claims.ptyId) {
      this.emitError(binding, 'PTY_NOT_FOUND', 'PTY_NOT_FOUND');
      return null;
    }
    return ptyId;
  }

  private async handleOpen(binding: PtyBinding, payload: PtyOpenPayload): Promise<void> {
    const ptyId = asNonEmptyString(payload?.ptyId);
    if (!ptyId || ptyId !== binding.claims.ptyId) {
      this.emitError(binding, 'SESSION_MISMATCH', 'SESSION_MISMATCH');
      binding.socket.disconnect(true);
      return;
    }
    if (!binding.active) {
      this.emitError(binding, 'PTY_NOT_FOUND', 'PTY_NOT_FOUND');
      return;
    }
    const controller = this.controllerSocketFor(binding.claims);
    if (!controller) {
      await this.rejectOpen(binding, 'SPAWN_FAILED');
      return;
    }
    const { cols, rows } = clampResize(payload?.cols, payload?.rows);
    const openPayload: Record<string, unknown> = {
      ptyId,
      sessionId: binding.claims.sessionId,
      cwd: binding.claims.cwd,
      cols,
      rows,
    };
    const resourceScopeId = asNonEmptyString(binding.claims.resourceScopeId);
    if (resourceScopeId) {
      openPayload.resourceScopeId = resourceScopeId;
    }
    controller.emit('pty:open', openPayload);
  }

  private async rejectOpen(binding: PtyBinding, code: string): Promise<void> {
    this.emitError(binding, code, code);
    binding.active = false;
    const current = this.bindingsByPtyId.get(binding.claims.ptyId);
    const owner = !current || current.socket.id === binding.socket.id;
    if (owner) {
      this.bindingsByPtyId.delete(binding.claims.ptyId);
      try {
        await this.redisDel(`${PTY_BIND_PREFIX}${binding.claims.ptyId}`);
      } catch (err) {
        this.log.warn(
          { component: 'pty', event: 'pty_bind_delete_failed', ptyId: binding.claims.ptyId, err },
          'pty bind delete failed on open reject',
        );
      }
    }
    this.bindingsBySocket.delete(binding.socket.id);
    binding.socket.disconnect(true);
  }

  private async handleOpenV2(binding: PtyBinding, payload: PtyOpenPayload): Promise<void> {
    const ptyId = asNonEmptyString(payload?.ptyId);
    if (!ptyId || ptyId !== binding.claims.ptyId) {
      await this.rejectOpen(binding, 'SESSION_MISMATCH');
      return;
    }
    if (!binding.active) {
      this.emitError(binding, 'PTY_NOT_FOUND', 'PTY_NOT_FOUND');
      return;
    }
    const mode = binding.launchMode;
    if (mode === 'TUI_ATTACH') {
      if (!binding.claims.takeoverPtyId || binding.claims.takeoverPtyId !== ptyId) {
        await this.rejectOpen(binding, 'LAUNCH_MODE_MISMATCH');
        return;
      }
      if (mongoose.connection.readyState !== 1) {
        await this.rejectOpen(binding, 'TAKEOVER_NOT_ACTIVE');
        return;
      }
      const session = (await Session.findById(binding.claims.sessionId).lean().catch(() => null)) as
        | Record<string, unknown>
        | null;
      if (
        !session ||
        session.terminalTakeoverActive !== true ||
        String(session.terminalTakeoverPtyId ?? '') !== ptyId
      ) {
        await this.rejectOpen(binding, 'TAKEOVER_NOT_ACTIVE');
        return;
      }
    } else if (mode === 'PTY_CLI') {
      if (mongoose.connection.readyState !== 1) {
        await this.rejectOpen(binding, 'CLI_SESSION_NOT_RUNNING');
        return;
      }
      const session = (await Session.findById(binding.claims.sessionId).lean().catch(() => null)) as
        | Record<string, unknown>
        | null;
      if (!this.isActiveCliSession(session, binding.claims)) {
        await this.rejectOpen(binding, 'CLI_SESSION_NOT_RUNNING');
        return;
      }
    }
    if (mode === 'PTY_CLI') {
      const existing = this.bindingsByPtyId.get(ptyId);
      if (existing && existing !== binding) {
        existing.socket.emit('pty:error', {
          ptyId,
          code: 'ATTACH_REPLACED',
          message: 'ATTACH_REPLACED',
        });
        existing.active = false;
        this.bindingsBySocket.delete(existing.socket.id);
        existing.socket.disconnect(true);
      }
      this.bindingsByPtyId.set(ptyId, binding);
    }
    const controller = this.controllerSocketFor(binding.claims);
    if (!controller) {
      await this.rejectOpen(binding, 'SPAWN_FAILED');
      return;
    }
    const { cols, rows } = clampResize(payload?.cols, payload?.rows);
    const openPayload: Record<string, unknown> = {
      ptyId,
      sessionId: binding.claims.sessionId,
      cwd: binding.claims.cwd,
      cols,
      rows,
      launchMode: mode,
      ...(mode === 'PTY_CLI' ? { attach: true } : {}),
      ...(mode === 'TUI_ATTACH' ? { attach: false } : {}),
    };
    const resourceScopeId = asNonEmptyString(binding.claims.resourceScopeId);
    if (resourceScopeId) openPayload.resourceScopeId = resourceScopeId;
    if (mode === 'TUI_ATTACH' && Array.isArray(binding.claims.command) && binding.claims.command.length > 0) {
      openPayload.command = binding.claims.command;
    }
    controller.emit('pty:open', openPayload);
    await this.writeBind(binding.claims, binding.socket.id);
  }

  private handleData(binding: PtyBinding, payload: PtyEventPayload): void {
    const ptyId = this.assertBoundPty(binding, payload);
    if (!ptyId) return;
    const data = asNonEmptyString(payload?.data);
    if (!data) return;
    const bytes = Buffer.from(data, 'base64').length;
    if (bytes > PTY_MAX_CHUNK_BYTES) {
      this.emitError(binding, 'RATE_LIMITED', 'RATE_LIMITED');
      return;
    }
    const now = this.now();
    if (now - binding.rateWindowStartedAt >= PTY_INPUT_RATE_WINDOW_MS) {
      binding.rateWindowStartedAt = now;
      binding.rateBytes = 0;
    }
    if (binding.rateBytes + bytes > PTY_INPUT_RATE_MAX_BYTES) {
      this.emitError(binding, 'RATE_LIMITED', 'RATE_LIMITED');
      return;
    }
    binding.rateBytes += bytes;
    const controller = this.controllerSocketFor(binding.claims);
    if (!controller) {
      this.emitError(binding, 'PTY_NOT_FOUND', 'PTY_NOT_FOUND');
      return;
    }
    controller.emit('pty:data', { ptyId, data });
  }

  private handleResize(binding: PtyBinding, payload: PtyEventPayload): void {
    const ptyId = this.assertBoundPty(binding, payload);
    if (!ptyId) return;
    const { cols, rows } = clampResize(payload?.cols, payload?.rows);
    const controller = this.controllerSocketFor(binding.claims);
    if (!controller) {
      this.emitError(binding, 'PTY_NOT_FOUND', 'PTY_NOT_FOUND');
      return;
    }
    controller.emit('pty:resize', { ptyId, cols, rows });
  }

  private handleClose(binding: PtyBinding, payload: PtyEventPayload): void {
    const ptyId = this.assertBoundPty(binding, payload);
    if (!ptyId) return;
    if (binding.launchMode === 'PTY_CLI') {
      // PTY_CLI 浏览器 pty:close 仅 detach viewer，不杀会话级进程
      this.detachBrowser(binding);
      return;
    }
    const controller = this.controllerSocketFor(binding.claims);
    if (controller) {
      if (binding.launchMode === 'TUI_ATTACH') {
        controller.emit('pty:close', {
          ptyId,
          launchMode: 'TUI_ATTACH',
          ackIfMissing: true,
        });
      } else {
        controller.emit('pty:close', { ptyId });
      }
    }
  }

  private detachBrowser(binding: PtyBinding): void {
    const ptyId = binding.claims.ptyId;
    const current = this.bindingsByPtyId.get(ptyId);
    if (current?.socket.id === binding.socket.id) {
      this.bindingsByPtyId.delete(ptyId);
    }
    binding.active = false;
    this.bindingsBySocket.delete(binding.socket.id);
    if (current?.socket.id === binding.socket.id) {
      void this.redisDel(`${PTY_BIND_PREFIX}${ptyId}`);
    }
  }

  private async renewTakeoverLease(binding: PtyBinding): Promise<void> {
    if (binding.launchMode !== 'TUI_ATTACH') return;
    const ptyId = binding.claims.ptyId;
    const now = this.now();
    const last = this.lastLeaseRenewAt.get(binding.claims.sessionId) ?? 0;
    if (now - last < 60_000) return;
    this.lastLeaseRenewAt.set(binding.claims.sessionId, now);
    try {
      const key = `${PTY_TAKEOVER_LEASE_PREFIX}${binding.claims.sessionId}`;
      const raw = await this.redisGet(key);
      if (!raw) return;
      const lease = JSON.parse(raw) as Record<string, unknown>;
      if (lease.ptyId !== ptyId) return;
      const ttl = Number(lease._ttl) || 1800;
      lease.lastActivityAt = new Date(now).toISOString();
      lease.expiresAt = new Date(now + ttl * 1000).toISOString();
      await this.redisSet(key, JSON.stringify(lease), ttl);
    } catch {
      // ignore
    }
  }

  private serverCloseKey(controllerId: string, ptyId: string): string {
    return `${controllerId}:${ptyId}`;
  }

  private publishTakeover(payload: Record<string, unknown>): void {
    try {
      const result = publish('session:takeover', payload);
      if (result && typeof (result as Promise<number>).catch === 'function') {
        void (result as Promise<number>).catch(() => undefined);
      }
    } catch {
      // ignore
    }
  }

  handleControllerEvent(controllerId: string, event: string, payload: PtyEventPayload): void {
    const ptyId = asNonEmptyString(payload?.ptyId);
    if (!ptyId) return;
    const binding = this.bindingsByPtyId.get(ptyId);
    const pendingKey = this.serverCloseKey(controllerId, ptyId);
    let pendingClose = this.serverCloseRequests.get(pendingKey);
    if (pendingClose && this.now() > pendingClose.expiresAt) {
      // 过期请求不参与后续确认，也不得占用内存：确定性清理
      this.serverCloseRequests.delete(pendingKey);
      pendingClose = undefined;
    }
    if (binding && binding.active && binding.claims.controllerId === controllerId && pendingClose && (event === 'pty:exit' || event === 'pty_error')) {
      this.serverCloseRequests.delete(pendingKey);
    }
    if (!binding || !binding.active || binding.claims.controllerId !== controllerId) {
      if (event === 'pty:exit' || event === 'pty_error') {
        // PTY_CLI 控制器事件不依赖浏览器 binding：按 ptyId 推导 sessionId 并校验 controllerId 后收敛
        const sessionIdFromPty = ptyId.includes(':') ? ptyId.slice(0, ptyId.lastIndexOf(':')) : '';
        if (sessionIdFromPty && mongoose.connection.readyState === 1) {
          void (async () => {
            const session = (await Session.findById(sessionIdFromPty)
              .select('controllerId protocolMode activePtyId')
              .lean()
              .catch(() => null)) as Record<string, unknown> | null;
            if (
              session &&
              String(session.controllerId ?? '') === controllerId &&
              session.protocolMode === 'PTY_CLI'
            ) {
              const exitCode = typeof payload?.exitCode === 'number' ? payload.exitCode : null;
              await cliHookStatusService.onPtyTerminated({
                sessionId: sessionIdFromPty,
                ptyId,
                reason: typeof payload?.reason === 'string' ? payload.reason : null,
                error:
                  event === 'pty_error'
                    ? String(payload?.code ?? 'SPAWN_FAILED')
                    : exitCode !== null && exitCode !== 0
                      ? `exit code ${exitCode}`
                      : null,
              });
              await this.redisDel(`${PTY_BIND_PREFIX}${ptyId}`);
            }
          })();
        }
      }
      if (pendingClose && pendingClose.launchMode === 'TUI_ATTACH' && this.now() <= pendingClose.expiresAt && (event === 'pty:exit' || event === 'pty_error')) {
        this.serverCloseRequests.delete(pendingKey);
        const takeoverPayload: Record<string, unknown> = {
          sessionId: pendingClose.sessionId,
          ptyId,
          controllerId,
          launchMode: pendingClose.launchMode,
          event: event === 'pty:exit' ? 'pty_exit' : 'pty_error',
          at: new Date(this.now()).toISOString(),
        };
        if (event === 'pty:exit') {
          takeoverPayload.exitCode = payload?.exitCode ?? null;
          takeoverPayload.signal = payload?.signal ?? null;
          takeoverPayload.reason = payload?.reason ?? 'takeover_cancelled';
        } else {
          takeoverPayload.code = payload?.code ?? 'SPAWN_FAILED';
          takeoverPayload.message = payload?.message ?? takeoverPayload.code;
        }
        this.publishTakeover(takeoverPayload);
        if (event === 'pty:exit') void this.redisDel(`${PTY_BIND_PREFIX}${ptyId}`);
      }
      return;
    }

    if (event === 'pty:started') {
      this.markOpened(binding);
      const startedPayload: Record<string, unknown> = {
        ptyId,
        shell: payload?.shell,
        cwd: payload?.cwd,
        cols: payload?.cols,
        rows: payload?.rows,
      };
      if (binding.launchMode !== 'SHELL') {
        startedPayload.launchMode = payload?.launchMode ?? binding.launchMode;
        startedPayload.attached = payload?.attached === true;
        if (typeof payload?.replayBytes === 'number') startedPayload.replayBytes = payload.replayBytes;
      }
      binding.socket.emit('pty:started', startedPayload);
      if (binding.launchMode === 'TUI_ATTACH') {
        this.publishTakeover({
          sessionId: binding.claims.sessionId,
          ptyId,
          launchMode: 'TUI_ATTACH',
          event: 'pty_started',
          at: new Date(this.now()).toISOString(),
        });
      }
      return;
    }
    if (event === 'pty:data') {
      const data = asNonEmptyString(payload?.data);
      if (!data) return;
      const bytes = Buffer.from(data, 'base64').length;
      const buffered = this.writeBufferBytes(binding.socket);
      if (binding.outputDropped && buffered <= PTY_OUTPUT_LOW_WATER_BYTES) {
        binding.outputDropped = false;
      }
      if (buffered + bytes > PTY_OUTPUT_HIGH_WATER_BYTES) {
        if (!binding.outputDropped) {
          binding.outputDropped = true;
          this.emitError(binding, 'OUTPUT_DROPPED', 'OUTPUT_DROPPED');
        }
        return;
      }
      binding.socket.emit('pty:data', { ptyId, data });
      void this.renewTakeoverLease(binding);
      return;
    }
    if (event === 'pty:exit') {
      const exitPayload: Record<string, unknown> = {
        ptyId,
        exitCode: payload?.exitCode ?? null,
        signal: payload?.signal ?? null,
      };
      if (payload?.reason) exitPayload.reason = payload.reason;
      if (binding.launchMode !== 'SHELL') {
        exitPayload.launchMode = payload?.launchMode ?? binding.launchMode;
      }
      binding.socket.emit('pty:exit', exitPayload);
      if (binding.launchMode === 'TUI_ATTACH') {
        this.publishTakeover({
          sessionId: binding.claims.sessionId,
          ptyId,
          launchMode: 'TUI_ATTACH',
          event: 'pty_exit',
          exitCode: payload?.exitCode ?? null,
          signal: payload?.signal ?? null,
          reason: payload?.reason ?? 'user_close',
          at: new Date(this.now()).toISOString(),
        });
        void this.redisDel(`${PTY_BIND_PREFIX}${ptyId}`);
      } else if (binding.launchMode === 'PTY_CLI') {
        void this.redisDel(`${PTY_BIND_PREFIX}${ptyId}`);
        const exitCode = typeof payload?.exitCode === 'number' ? payload.exitCode : null;
        void cliHookStatusService.onPtyTerminated({
          sessionId: binding.claims.sessionId,
          ptyId,
          reason: typeof payload?.reason === 'string' ? payload.reason : null,
          error: exitCode !== null && exitCode !== 0 ? `exit code ${exitCode}` : null,
        }).catch(() => undefined);
      }
      this.finishBinding(binding, 'pty closed');
      return;
    }
    if (event === 'pty:error') {
      const code = typeof payload?.code === 'string' ? payload.code : 'SPAWN_FAILED';
      const message = typeof payload?.message === 'string' ? payload.message : code;
      binding.socket.emit('pty:error', {
        ptyId,
        code,
        message,
        ...(binding.launchMode !== 'SHELL' ? { launchMode: binding.launchMode } : {}),
      });
      if (binding.launchMode === 'TUI_ATTACH') {
        this.publishTakeover({
          sessionId: binding.claims.sessionId,
          ptyId,
          launchMode: 'TUI_ATTACH',
          event: 'pty_error',
          code,
          message,
          at: new Date(this.now()).toISOString(),
        });
        void this.redisDel(`${PTY_BIND_PREFIX}${ptyId}`);
        this.finishBinding(binding, 'pty closed');
      } else if (binding.launchMode === 'PTY_CLI') {
        void this.redisDel(`${PTY_BIND_PREFIX}${ptyId}`);
        void cliHookStatusService.onPtyTerminated({
          sessionId: binding.claims.sessionId,
          ptyId,
          error: code,
        }).catch(() => undefined);
        this.finishBinding(binding, 'pty closed');
      }
    }
  }

  /** 服务端强制关闭（agent-api session:command pty:close 路由入口）。 */
  handleServerClose(input: {
    sessionId: string;
    controllerId: string;
    ptyId: string;
    reason?: string;
    launchMode?: string;
    ackIfMissing?: boolean;
  }): void {
    const controller = this.controllerSockets.get(input.controllerId);
    if (controller) {
      controller.emit('pty:close', {
        ptyId: input.ptyId,
        ...(input.launchMode ? { launchMode: input.launchMode } : {}),
        ...(input.ackIfMissing === true ? { ackIfMissing: true } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      });
    }
    const binding = this.bindingsByPtyId.get(input.ptyId);
    if (binding) {
      binding.socket.emit('pty:exit', {
        ptyId: input.ptyId,
        exitCode: null,
        signal: null,
        reason: input.reason ?? 'user_close',
      });
      this.terminateBinding(binding, input.reason ?? 'user_close');
    }
    if (input.launchMode === 'TUI_ATTACH') {
      const now = this.now();
      for (const [key, req] of [...this.serverCloseRequests.entries()]) {
        if (req.expiresAt < now) this.serverCloseRequests.delete(key);
      }
      this.serverCloseRequests.set(this.serverCloseKey(input.controllerId, input.ptyId), {
        sessionId: input.sessionId,
        launchMode: 'TUI_ATTACH',
        expiresAt: now + 30_000,
      });
    }
    void this.redisDel(`${PTY_BIND_PREFIX}${input.ptyId}`);
  }

  /** 浏览器断开：PTY_CLI 仅分离，TUI/SHELL 通知执行侧回收；socketId 守卫防被替换旧连接误杀。 */
  handleBrowserDisconnect(socketId: string): void {
    const binding = this.bindingsBySocket.get(socketId);
    if (!binding) return;
    const current = this.bindingsByPtyId.get(binding.claims.ptyId);
    if (current && current.socket.id !== socketId) {
      // 已被新连接替换的旧 socket：不得发 pty:close/不得删除新绑定
      this.bindingsBySocket.delete(socketId);
      return;
    }
    if (binding.launchMode === 'PTY_CLI') {
      this.detachBrowser(binding);
      return;
    }
    if (binding.active) {
      const controller = this.controllerSocketFor(binding.claims);
      if (controller) {
        if (binding.launchMode === 'TUI_ATTACH') {
          this.serverCloseRequests.set(
            this.serverCloseKey(binding.claims.controllerId, binding.claims.ptyId),
            {
              sessionId: binding.claims.sessionId,
              launchMode: 'TUI_ATTACH',
              expiresAt: this.now() + 30_000,
            },
          );
          controller.emit('pty:close', {
            ptyId: binding.claims.ptyId,
            launchMode: 'TUI_ATTACH',
            ackIfMissing: true,
            reason: 'client_disconnected',
          });
        } else {
          controller.emit('pty:close', { ptyId: binding.claims.ptyId });
        }
      }
    }
    this.finishBinding(binding, 'pty closed');
    this.bindingsBySocket.delete(socketId);
  }

  async handleControllerOffline(controllerId: string): Promise<void> {
    if (!controllerId) return;
    this.controllerSockets.delete(controllerId);
    for (const binding of this.bindingsForController(controllerId)) {
      if (binding.launchMode === 'TUI_ATTACH') {
        this.publishTakeover({
          sessionId: binding.claims.sessionId,
          ptyId: binding.claims.ptyId,
          launchMode: 'TUI_ATTACH',
          event: 'pty_error',
          code: 'CONTROLLER_OFFLINE',
          message: 'CONTROLLER_OFFLINE',
          at: new Date(this.now()).toISOString(),
        });
      }
      this.terminateBinding(binding, 'controller_disconnected');
    }
    for (const [key, req] of [...this.serverCloseRequests.entries()]) {
      if (key.startsWith(`${controllerId}:`)) {
        if (req.launchMode === 'TUI_ATTACH') {
          this.publishTakeover({
            sessionId: req.sessionId,
            ptyId: key.slice(controllerId.length + 1),
            launchMode: 'TUI_ATTACH',
            event: 'pty_error',
            code: 'CONTROLLER_OFFLINE',
            message: 'CONTROLLER_OFFLINE',
            at: new Date(this.now()).toISOString(),
          });
        }
        this.serverCloseRequests.delete(key);
      }
    }
    if (mongoose.connection.readyState === 1) {
      const rows = (await Session.find({ controllerId, protocolMode: 'PTY_CLI', status: { $ne: 'ended' } })
        .select('activePtyId')
        .lean()
        .catch(() => [])) as Array<{ activePtyId?: unknown }>;
      for (const row of rows) {
        if (row.activePtyId) await this.redisDel(`${PTY_BIND_PREFIX}${String(row.activePtyId)}`);
      }
    }
    await cliHookStatusService.onControllerOffline(controllerId).catch(() => undefined);
  }

  handleControllerDisconnect(socketId: string, controllerId?: string): void {
    let resolvedControllerId = controllerId;
    if (!resolvedControllerId) {
      for (const [id, socket] of this.controllerSockets.entries()) {
        if (socket.id === socketId) {
          resolvedControllerId = id;
          break;
        }
      }
    }
    if (
      resolvedControllerId &&
      this.controllerSockets.get(resolvedControllerId)?.id === socketId
    ) {
      this.controllerSockets.delete(resolvedControllerId);
    }
    for (const binding of this.bindingsForController(resolvedControllerId)) {
      if (binding.launchMode === 'TUI_ATTACH') {
        this.publishTakeover({
          sessionId: binding.claims.sessionId,
          ptyId: binding.claims.ptyId,
          launchMode: 'TUI_ATTACH',
          event: 'pty_error',
          code: 'CONTROLLER_OFFLINE',
          message: 'CONTROLLER_OFFLINE',
          at: new Date(this.now()).toISOString(),
        });
      } else if (binding.launchMode === 'PTY_CLI') {
        void cliHookStatusService
          .onPtyTerminated({
            sessionId: binding.claims.sessionId,
            ptyId: binding.claims.ptyId,
            reason: 'controller_disconnected',
          })
          .catch(() => undefined);
        void this.redisDel(`${PTY_BIND_PREFIX}${binding.claims.ptyId}`);
      }
      this.terminateBinding(binding, 'controller_disconnected');
    }
    if (resolvedControllerId) {
      if (mongoose.connection.readyState === 1) {
        void (async () => {
          const rows = (await Session.find({ controllerId: resolvedControllerId, protocolMode: 'PTY_CLI', status: { $ne: 'ended' } })
            .select('activePtyId')
            .lean()
            .catch(() => [])) as Array<{ activePtyId?: unknown }>;
          for (const row of rows) {
            if (row.activePtyId) await this.redisDel(`${PTY_BIND_PREFIX}${String(row.activePtyId)}`);
          }
          await cliHookStatusService.onControllerOffline(resolvedControllerId).catch(() => undefined);
        })();
      }
    }
    // 清理该控制器 pending serverClose requests
    for (const [key, req] of this.serverCloseRequests.entries()) {
      if (resolvedControllerId && key.startsWith(`${resolvedControllerId}:`)) {
        if (req.launchMode === 'TUI_ATTACH') {
          this.publishTakeover({
            sessionId: req.sessionId,
            ptyId: key.slice(resolvedControllerId.length + 1),
            launchMode: 'TUI_ATTACH',
            event: 'pty_error',
            code: 'CONTROLLER_OFFLINE',
            message: 'CONTROLLER_OFFLINE',
            at: new Date(this.now()).toISOString(),
          });
        }
        this.serverCloseRequests.delete(key);
      }
    }
  }

  handleSessionEnded(sessionId: string): void {
    for (const binding of this.bindingsForSession(sessionId)) {
      const controller = this.controllerSocketFor(binding.claims);
      if (controller && binding.active) {
        controller.emit('pty:close', {
          ptyId: binding.claims.ptyId,
          ...(binding.launchMode !== 'SHELL'
            ? { launchMode: binding.launchMode, ackIfMissing: true }
            : {}),
        });
      }
      this.terminateBinding(binding, 'session_ended');
    }
  }

  private finishBinding(binding: PtyBinding, message: string): void {
    if (binding.active) {
      binding.active = false;
      this.bindingsByPtyId.delete(binding.claims.ptyId);
      void this.redisDel(`${PTY_BIND_PREFIX}${binding.claims.ptyId}`);
      this.markClosed(binding, message);
    }
  }

  private terminateBinding(binding: PtyBinding, reason: string): void {
    if (!binding.active) return;
    binding.active = false;
    this.bindingsByPtyId.delete(binding.claims.ptyId);
    void this.redisDel(`${PTY_BIND_PREFIX}${binding.claims.ptyId}`);
    binding.socket.emit('pty:exit', {
      ptyId: binding.claims.ptyId,
      exitCode: null,
      signal: null,
      reason,
    });
    this.markClosed(binding, 'pty closed');
    binding.socket.disconnect(true);
  }

  private markOpened(binding: PtyBinding): void {
    if (binding.openedAt === null) binding.openedAt = this.now();
    if (binding.openedAudited) return;
    binding.openedAudited = true;
    this.log.info(
      {
        component: 'audit',
        action: 'pty.opened',
        userId: binding.claims.userId,
        tenantId: binding.claims.tenantId,
        workspaceId: binding.claims.workspaceId,
        sessionId: binding.claims.sessionId,
        controllerId: binding.claims.controllerId,
        cwd: binding.claims.cwd,
        ptyId: binding.claims.ptyId,
      },
      'pty opened',
    );
  }

  private markClosed(binding: PtyBinding, message: string): void {
    if (!binding.openedAudited || binding.closedAudited) return;
    binding.closedAudited = true;
    const durationMs = binding.openedAt === null ? 0 : Math.max(0, this.now() - binding.openedAt);
    this.log.info(
      {
        component: 'audit',
        action: 'pty.closed',
        userId: binding.claims.userId,
        tenantId: binding.claims.tenantId,
        workspaceId: binding.claims.workspaceId,
        sessionId: binding.claims.sessionId,
        controllerId: binding.claims.controllerId,
        cwd: binding.claims.cwd,
        ptyId: binding.claims.ptyId,
        durationMs,
      },
      message,
    );
  }

  private bindingsForController(controllerId: string | undefined): PtyBinding[] {
    if (!controllerId) return [];
    return [...this.bindingsBySocket.values()].filter(
      (binding) => binding.claims.controllerId === controllerId,
    );
  }

  private bindingsForSession(sessionId: string): PtyBinding[] {
    return [...this.bindingsBySocket.values()].filter(
      (binding) => binding.claims.sessionId === sessionId,
    );
  }

  shutdown(): void {
    for (const binding of [...this.bindingsBySocket.values()]) {
      this.finishBinding(binding, 'pty closed');
    }
    this.bindingsBySocket.clear();
    this.bindingsByPtyId.clear();
    this.controllerSockets.clear();
    this.serverCloseRequests.clear();
  }
}

let instance: PtyRelay | null = null;

export function setupPtyRelay(io: SocketIOServer, deps: PtyRelayDeps = {}): PtyRelay {
  instance = new PtyRelay(io, deps);
  instance.setupNamespace();
  return instance;
}

export const ptyRelayService = {
  registerControllerSocket(controllerId: string, socket: Socket): void {
    instance?.registerControllerSocket(controllerId, socket);
  },
  unregisterControllerSocket(controllerId: string): void {
    instance?.unregisterControllerSocket(controllerId);
  },
  handleControllerEvent(controllerId: string, event: string, payload: PtyEventPayload): void {
    instance?.handleControllerEvent(controllerId, event, payload);
  },
  handleControllerDisconnect(socketId: string, controllerId?: string): void {
    instance?.handleControllerDisconnect(socketId, controllerId);
  },
  handleControllerOffline(controllerId: string): void {
    void instance?.handleControllerOffline(controllerId);
  },
  handleSessionEnded(sessionId: string): void {
    instance?.handleSessionEnded(sessionId);
  },
  handleServerClose(input: {
    sessionId: string;
    controllerId: string;
    ptyId: string;
    reason?: string;
    launchMode?: string;
    ackIfMissing?: boolean;
  }): void {
    instance?.handleServerClose(input);
  },
  shutdown(): void {
    instance?.shutdown();
  },
};
