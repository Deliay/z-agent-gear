import type { Server as SocketIOServer } from 'socket.io';
import { Controller } from '../models/controller.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { withTraceMeta } from '../middleware/trace-meta.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import { sessionService } from './session.js';
import { applySessionAuthState } from './acp-session-manager.js';

/**
 * `session:auth` 通道（controller-api → agent-api，契约 §3 领域事件）。
 * agent-api `session-auth-subscriber` 按 `event` 分流为 SSE `auth:required` / `auth:changed`
 * （两侧各自声明同形接口，不建跨服务共享包）。
 */
export const SESSION_AUTH_CHANNEL = 'session:auth';

/** 认证/登出结果键 TTL（契约 §4.2：120s，覆盖发起方 60s 轮询窗口） */
export const ACP_AUTH_RESULT_TTL_SECONDS = 120;
/** 旧版兜底 pending 项存活期（> TTL 即无意义） */
export const ACP_AUTH_PENDING_TTL_MS = 60_000;
/** 中继失败错误文案单一来源（D13：发起方 GraphQL 逐字透传） */
export const CONTROLLER_OFFLINE_ERROR = 'controller offline';

export interface AcpAuthMethodPayload {
  id: string;
  kind?: string | null;
  name?: string | null;
  description?: string | null;
  url?: string | null;
}

type AcpAuthAction = 'authenticate' | 'logout';

interface PendingAuthRequest {
  requestId: string;
  kind: AcpAuthAction;
  at: number;
}

interface HandleAuthRequiredInput {
  sessionId?: string;
  authMethods?: AcpAuthMethodPayload[];
}

interface HandleAuthenticateInput {
  requestId: string;
  sessionId: string;
  controllerId: string;
  methodId: string;
  input?: Record<string, unknown>;
}

interface HandleLogoutInput {
  requestId: string;
  sessionId: string;
  controllerId: string;
}

interface HandleResultInput {
  requestId?: string;
  sessionId?: string;
  success?: boolean;
  error?: string;
}

/**
 * ACP Auth 中继服务（契约 §2.25-2.29，提案实现点 2 / 计划 Phase 2）：
 *
 * - 上行：`acp:auth:required` 落库（`applySessionAuthState` 单一写口径）并发布 `session:auth auth:required`；
 *   `acp:authenticate:result` / `acp:logout:result` 落库状态、写结果键（EX 120）并发布 `auth:changed` / `auth:required`。
 * - 下行：`session:command` 白名单命令转发为 `socket.emit('acp:authenticate' | 'acp:logout')`；
 *   控制器离线/查不到/socket 缺失**必写失败结果键**（D1：发起方不悬挂至 60s 超时）。
 * - 旧版兜底（D5）：≤2.24.x 回执无 `requestId`，按 sessionId 匹配最近一条 in-flight pending 写键。
 */
export class AcpAuthService {
  private io: SocketIOServer | null = null;
  private readonly logger: ObservationLogger;
  /** 旧版兜底：sessionId → 最近一次 in-flight 请求（单 in-flight，新请求覆盖旧值并 warn） */
  private readonly pending = new Map<string, PendingAuthRequest>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(logger: ObservationLogger = rootLogger.child({ component: 'acp-auth-service' })) {
    this.logger = logger;
  }

  start(io: SocketIOServer): void {
    this.io = io;
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      this.sweepExpiredPending();
    }, ACP_AUTH_PENDING_TTL_MS);
    // 不阻止进程退出（守护进程退出时无需等待清理）
    this.sweepTimer.unref?.();
  }

  stop(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.pending.clear();
  }

  /** 清理过期 pending（D5：60s 存活期，防内存泄漏）；返回清理条数。 */
  sweepExpiredPending(now: number = Date.now()): number {
    let removed = 0;
    for (const [sessionId, entry] of this.pending) {
      if (now - entry.at >= ACP_AUTH_PENDING_TTL_MS) {
        this.pending.delete(sessionId);
        removed += 1;
      }
    }
    return removed;
  }

  private rememberPending(sessionId: string, requestId: string, kind: AcpAuthAction): void {
    const existing = this.pending.get(sessionId);
    if (existing && existing.requestId !== requestId) {
      this.logger.warn(
        { sessionId, previousRequestId: existing.requestId, requestId },
        'acp auth pending overwritten (single in-flight per session)',
      );
    }
    this.pending.set(sessionId, { requestId, kind, at: Date.now() });
  }

  private takePending(sessionId: string, kind: AcpAuthAction): string | null {
    const entry = this.pending.get(sessionId);
    if (!entry) return null;
    if (entry.kind !== kind) return null;
    if (Date.now() - entry.at >= ACP_AUTH_PENDING_TTL_MS) {
      this.pending.delete(sessionId);
      return null;
    }
    this.pending.delete(sessionId);
    return entry.requestId;
  }

  private async writeResultKey(kind: AcpAuthAction, requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(
      `acp:${kind}:${requestId}`,
      JSON.stringify(result),
      'EX',
      ACP_AUTH_RESULT_TTL_SECONDS,
    );
  }

  /** 上行：Agent 声明需要认证（initialize / start / resume 携带 authMethods） */
  async handleAuthRequired(payload: HandleAuthRequiredInput): Promise<void> {
    const sessionId = payload.sessionId;
    if (!sessionId) {
      this.logger.warn({ event: 'acp:auth:required', op: 'acp:auth:required' }, 'auth required without sessionId, ignore');
      return;
    }
    const authMethods = Array.isArray(payload.authMethods) ? payload.authMethods : [];
    await applySessionAuthState(sessionId, { authRequired: true, authMethods });
    await publish(SESSION_AUTH_CHANNEL, {
      sessionId,
      event: 'auth:required',
      authRequired: true,
      authMethods,
    });
  }

  /** 下行：转发认证命令到控制器（失败写结果键，绝不悬挂） */
  async handleAuthenticate(command: HandleAuthenticateInput): Promise<void> {
    this.rememberPending(command.sessionId, command.requestId, 'authenticate');
    await this.forwardToController(
      'authenticate',
      command.requestId,
      command.controllerId,
      {
        requestId: command.requestId,
        sessionId: command.sessionId,
        methodId: command.methodId,
        ...(command.input !== undefined ? { input: command.input } : {}),
      },
    );
  }

  /** 下行：转发登出命令到控制器（失败写结果键，绝不悬挂） */
  async handleLogout(command: HandleLogoutInput): Promise<void> {
    this.rememberPending(command.sessionId, command.requestId, 'logout');
    await this.forwardToController('logout', command.requestId, command.controllerId, {
      requestId: command.requestId,
      sessionId: command.sessionId,
    });
  }

  private async forwardToController(
    kind: AcpAuthAction,
    requestId: string,
    controllerId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.io) return;
    const failOffline = async (reason: string, context: Record<string, unknown>) => {
      this.logger.error({ ...context, requestId, op: `acp:${kind}` }, reason);
      await this.writeResultKey(kind, requestId, { success: false, error: CONTROLLER_OFFLINE_ERROR });
    };

    const controller = await Controller.findById(controllerId).lean();
    if (!controller) {
      await failOffline('controller not found', { controllerId });
      return;
    }
    const keyId = controller.keyId.toString();
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) {
      await failOffline('controller offline', { controllerId });
      return;
    }
    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) {
      await failOffline('socket not found', { controllerId, socketId });
      return;
    }
    socket.emit(`acp:${kind}`, withTraceMeta(payload));
  }

  /** 上行：认证结果（成功 → authRequired=false；失败 → 保持 true） */
  async handleAuthenticateResult(payload: HandleResultInput): Promise<void> {
    const sessionId = payload.sessionId;
    const requestId = payload.requestId ?? (sessionId ? this.takePending(sessionId, 'authenticate') : null);
    if (!sessionId || !requestId) {
      this.logger.warn(
        { event: 'acp:authenticate:result', requestId: payload.requestId ?? null, sessionId: sessionId ?? null },
        'authenticate result without resolvable requestId, ignore',
      );
      return;
    }
    if (sessionId) this.pending.delete(sessionId);

    const success = payload.success === true;
    const error = typeof payload.error === 'string' && payload.error.length > 0 ? payload.error : undefined;

    await applySessionAuthState(sessionId, { authRequired: !success });
    await this.writeResultKey('authenticate', requestId, {
      success,
      ...(error ? { error } : {}),
    });
    await publish(SESSION_AUTH_CHANNEL, {
      sessionId,
      event: 'auth:changed',
      authRequired: !success,
      ...(error ? { error } : {}),
    });
  }

  /** 上行：登出结果（成功 → 回到未认证状态并重发 auth:required；失败 → 状态不变） */
  async handleLogoutResult(payload: HandleResultInput): Promise<void> {
    const sessionId = payload.sessionId;
    const requestId = payload.requestId ?? (sessionId ? this.takePending(sessionId, 'logout') : null);
    if (!sessionId || !requestId) {
      this.logger.warn(
        { event: 'acp:logout:result', requestId: payload.requestId ?? null, sessionId: sessionId ?? null },
        'logout result without resolvable requestId, ignore',
      );
      return;
    }
    if (sessionId) this.pending.delete(sessionId);

    const success = payload.success === true;
    const error = typeof payload.error === 'string' && payload.error.length > 0 ? payload.error : undefined;

    await this.writeResultKey('logout', requestId, {
      success,
      ...(error ? { error } : {}),
    });

    if (!success) {
      // 失败：状态不变，仅回传失败结果与原因
      await publish(SESSION_AUTH_CHANNEL, {
        sessionId,
        event: 'auth:changed',
        authRequired: true,
        ...(error ? { error } : {}),
      });
      return;
    }

    // 成功：登出 = 回到未认证状态；authMethods 保留（可直接再认证）
    await applySessionAuthState(sessionId, { authRequired: true });
    const authMethods = await this.readAuthMethods(sessionId);
    await publish(SESSION_AUTH_CHANNEL, {
      sessionId,
      event: 'auth:required',
      authRequired: true,
      authMethods,
    });
  }

  /** 登出成功后重发 auth:required 需要原 authMethods（保留语义，不清空） */
  private async readAuthMethods(sessionId: string): Promise<AcpAuthMethodPayload[]> {
    const redis = getRedisClient();
    try {
      const cached = await redis.get(`session:${sessionId}:authMethods`);
      if (cached) return JSON.parse(cached) as AcpAuthMethodPayload[];
    } catch (err) {
      this.logger.warn({ sessionId, err }, 'failed to read cached authMethods');
    }
    return [];
  }
}

export const acpAuthService = new AcpAuthService();
