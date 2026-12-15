import type { Server as SocketIOServer, Socket } from 'socket.io';
import type { Redis } from 'ioredis';
import { getRedisClient } from '../middleware/redis.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';

export const PTY_NAMESPACE = '/pty';
export const PTY_TOKEN_PREFIX = 'pty:token:';
export const PTY_RESIZE_MIN_COLS = 5;
export const PTY_RESIZE_MAX_COLS = 500;
export const PTY_RESIZE_MIN_ROWS = 5;
export const PTY_RESIZE_MAX_ROWS = 300;
export const PTY_MAX_CHUNK_BYTES = 64 * 1024;
export const PTY_INPUT_RATE_WINDOW_MS = 1000;
export const PTY_INPUT_RATE_MAX_BYTES = 256 * 1024;
/** 输出写缓冲高水位：超过即丢弃该块并提示 OUTPUT_DROPPED（不重传）。 */
export const PTY_OUTPUT_HIGH_WATER_BYTES = 256 * 1024;
/** 输出低水位：回落到此值以下恢复转发并重置丢弃提示。 */
export const PTY_OUTPUT_LOW_WATER_BYTES = 128 * 1024;

export interface PtyTokenClaims {
  userId: string;
  tenantId: string;
  workspaceId: string;
  sessionId: string;
  controllerId: string;
  cwd: string;
  ptyId: string;
  /** 资源进程域 ID（可选；仅 agent-api 双重门控满足时签发，旧令牌缺省） */
  resourceScopeId?: string;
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
  /** 输出背压丢弃提示是否已发送（高水位期间只发一次）。 */
  outputDropped: boolean;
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
}

export interface PtyRelayDeps {
  redis?: Pick<Redis, 'getdel'>;
  logger?: ObservationLogger;
  now?: () => number;
  /** 输出写缓冲字节数（默认读取 engine.io 传输层 socket 的 writableLength / bufferedAmount）。 */
  writeBufferBytes?: (socket: Socket) => number;
}

/** 读取绑定浏览器 socket 的真实写缓冲水位（engine.io → ws/net socket）。 */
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
    // 可选 resourceScopeId：旧令牌缺失兼容；存在时必须是字符串（非 string 视为非法 claims）
    if (parsed.resourceScopeId !== undefined && typeof parsed.resourceScopeId !== 'string') return null;
    // claims 自洽校验：ptyId 必须由 sessionId 预分配（防篡改 sessionId 后仍复用合法 ptyId）
    if (!parsed.ptyId.startsWith(`${parsed.sessionId}:`)) return null;
    return parsed as PtyTokenClaims;
  } catch {
    return null;
  }
}

/**
 * 交互式 PTY 中继（Issue #725）：
 * - `/pty` 命名空间握手一次性消费令牌（GETDEL），缺失/伪造/过期/复用统一 `TOKEN_INVALID`；
 * - 一连接一令牌一 ptyId（`pty:open.ptyId === token.ptyId`）；
 * - 浏览器 ↔ agent-gear 默认命名空间定向透明中继（输入限速 / resize 钳制）；
 * - 生命周期清理与审计（仅开闭元数据，零击键/零输出）。
 */
export class PtyRelay {
  private readonly namespace: ReturnType<SocketIOServer['of']>;
  private readonly redis: Pick<Redis, 'getdel'>;
  private readonly log: ObservationLogger;
  private readonly now: () => number;
  private readonly writeBufferBytes: (socket: Socket) => number;
  private readonly bindingsBySocket = new Map<string, PtyBinding>();
  private readonly bindingsByPtyId = new Map<string, PtyBinding>();
  private readonly controllerSockets = new Map<string, Socket>();

  constructor(
    io: SocketIOServer,
    deps: PtyRelayDeps = {},
  ) {
    this.namespace = io.of(PTY_NAMESPACE);
    this.redis = deps.redis ?? getRedisClient();
    this.log = deps.logger ?? rootLogger.child({ component: 'pty' });
    this.now = deps.now ?? (() => Date.now());
    this.writeBufferBytes = deps.writeBufferBytes ?? defaultWriteBufferBytes;
  }

  setupNamespace(): void {
    const nsp = this.namespace;
    nsp.use((socket: Socket, next: (err?: Error) => void) => {
      void this.authenticate(socket).then(
        (ok) => {
          if (ok) next();
          else next(new Error('TOKEN_INVALID'));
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
      };
      this.bindingsBySocket.set(socket.id, binding);
      this.bindingsByPtyId.set(claims.ptyId, binding);

      socket.on('pty:open', (payload: PtyOpenPayload) => this.handleOpen(binding, payload));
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
    const raw = await this.redis.getdel(`${PTY_TOKEN_PREFIX}${token}`);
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
    socket.data.pty = claims;
    const traceparent = asNonEmptyString(socket.handshake.auth?.traceparent);
    if (traceparent) socket.data.traceparent = traceparent;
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

  private handleOpen(binding: PtyBinding, payload: PtyOpenPayload): void {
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
      this.emitError(binding, 'SPAWN_FAILED', 'controller unavailable');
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
    const controller = this.controllerSocketFor(binding.claims);
    if (controller) controller.emit('pty:close', { ptyId });
    // 不在此处 finish：等待执行侧 pty:exit 回执后统一收口审计（避免丢失退出码）
  }

  /** agent-gear 上行事件 → 绑定浏览器 socket。 */
  handleControllerEvent(controllerId: string, event: string, payload: PtyEventPayload): void {
    const ptyId = asNonEmptyString(payload?.ptyId);
    if (!ptyId) return;
    const binding = this.bindingsByPtyId.get(ptyId);
    if (!binding || !binding.active || binding.claims.controllerId !== controllerId) return;

    if (event === 'pty:started') {
      this.markOpened(binding);
      binding.socket.emit('pty:started', {
        ptyId,
        shell: payload?.shell,
        cwd: payload?.cwd,
        cols: payload?.cols,
        rows: payload?.rows,
      });
      return;
    }
    if (event === 'pty:data') {
      const data = asNonEmptyString(payload?.data);
      if (!data) return;
      const bytes = Buffer.from(data, 'base64').length;
      const buffered = this.writeBufferBytes(binding.socket);
      // 低水位恢复：允许后续输出重新转发（错误提示只在高水位期间发一次）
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
      return;
    }
    if (event === 'pty:exit') {
      binding.socket.emit('pty:exit', {
        ptyId,
        exitCode: payload?.exitCode ?? null,
        signal: payload?.signal ?? null,
        ...(payload?.reason ? { reason: payload.reason } : {}),
      });
      this.finishBinding(binding, 'pty closed');
      return;
    }
    if (event === 'pty:error') {
      binding.socket.emit('pty:error', {
        ptyId,
        code: payload?.code ?? 'SPAWN_FAILED',
        message: payload?.message ?? payload?.code ?? 'SPAWN_FAILED',
      });
    }
  }

  /** 浏览器断开：通知执行侧回收进程（交互式通道断连即回收）。 */
  handleBrowserDisconnect(socketId: string): void {
    const binding = this.bindingsBySocket.get(socketId);
    if (!binding) return;
    if (binding.active) {
      const controller = this.controllerSocketFor(binding.claims);
      if (controller) controller.emit('pty:close', { ptyId: binding.claims.ptyId });
    }
    this.finishBinding(binding, 'pty closed');
    this.bindingsBySocket.delete(socketId);
  }

  /** 控制器断连：关闭该控制器全部绑定连接并审计收口。 */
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
    // 仅当映射仍指向本连接时才删除：避免 SESSION_REPLACED 旧连接迟到断开误删新连接映射。
    if (
      resolvedControllerId &&
      this.controllerSockets.get(resolvedControllerId)?.id === socketId
    ) {
      this.controllerSockets.delete(resolvedControllerId);
    }
    for (const binding of this.bindingsForController(resolvedControllerId)) {
      this.terminateBinding(binding, 'controller_disconnected');
    }
  }

  /** 会话 ended：批量关闭同会话全部绑定并发 pty:close 回收。 */
  handleSessionEnded(sessionId: string): void {
    for (const binding of this.bindingsForSession(sessionId)) {
      const controller = this.controllerSocketFor(binding.claims);
      if (controller && binding.active) controller.emit('pty:close', { ptyId: binding.claims.ptyId });
      this.terminateBinding(binding, 'session_ended');
    }
  }

  /** 进程退出（自然退出/空闲）后同 ptyId 迟到事件幂等忽略。 */
  private finishBinding(binding: PtyBinding, message: string): void {
    if (binding.active) {
      binding.active = false;
      this.bindingsByPtyId.delete(binding.claims.ptyId);
      this.markClosed(binding, message);
    }
  }

  private terminateBinding(binding: PtyBinding, reason: string): void {
    if (!binding.active) return;
    binding.active = false;
    this.bindingsByPtyId.delete(binding.claims.ptyId);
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

  /** graceful shutdown：关闭全部绑定并审计收口。 */
  shutdown(): void {
    for (const binding of [...this.bindingsBySocket.values()]) {
      this.finishBinding(binding, 'pty closed');
    }
    this.bindingsBySocket.clear();
    this.bindingsByPtyId.clear();
    this.controllerSockets.clear();
  }
}

let instance: PtyRelay | null = null;

/** 入口初始化（index.ts 调用）；返回实例便于 graceful shutdown。 */
export function setupPtyRelay(io: SocketIOServer, deps: PtyRelayDeps = {}): PtyRelay {
  instance = new PtyRelay(io, deps);
  instance.setupNamespace();
  return instance;
}

/**
 * socketio / acp-session-manager 的收敛入口：未初始化时安全 no-op（单测直连旧路径不炸）。
 */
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
  handleSessionEnded(sessionId: string): void {
    instance?.handleSessionEnded(sessionId);
  },
  shutdown(): void {
    instance?.shutdown();
  },
};
