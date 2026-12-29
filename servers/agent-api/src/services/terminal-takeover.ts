import { EventEmitter } from 'node:events';
import { Session } from '../models/session.js';
import { Controller } from '../models/controller.js';
import { config } from '../config/index.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { actorFilter, assertWorkspaceWritable, getWorkspaceContext, runWithWorkspace } from './workspace-context.js';
import { resolveSessionWorkspaceByDoc } from './session-workspace.js';
import {
  allocatePtyId,
  issuePtyToken,
  type IssuedPtyToken,
} from './pty-token.js';
import {
  getHarnessRuntimeDefinition,
  getTuiAttachCommand,
  type HarnessRuntimeDefinition,
} from './harness-runtime.js';
import { renderTuiAttachArgv, validateCommandTemplate } from './command-template.js';
import { resolveSessionScopeForPty } from './resource-scope/session-gate.js';
import { logger as rootLogger } from '../observability/logger.js';

const logger = rootLogger.child({ component: 'terminal-takeover' });

export const TAKEOVER_LEASE_KEY_PREFIX = 'session:takeover:';
export const TAKEOVER_CLEANUP_TIMEOUT_ERROR = 'TAKEOVER_CLEANUP_TIMEOUT';
export const TAKEOVER_ACTIVE_ERROR = 'session takeover is active';
export const TAKEOVER_NOT_AVAILABLE_ERROR = 'session takeover is not available';

type TakeoverSession = Record<string, unknown> & {
  _id: any;
  userId?: unknown;
  tenantId?: unknown;
  workspaceId?: unknown;
  controllerId?: unknown;
  runtimeKind?: unknown;
  protocolMode?: unknown;
  status?: unknown;
  terminalTakeoverActive?: unknown;
  terminalTakeoverPtyId?: unknown;
  terminalTakeoverStartedAt?: unknown;
  terminalTakeoverLeaseExpiresAt?: unknown;
  externalSessionId?: unknown;
  cwd?: unknown;
  worktreePath?: unknown;
  resourceScopeId?: unknown;
  acpServerType?: unknown;
};

export interface TakeoverAvailability {
  available: boolean;
  reason:
    | 'not_idling'
    | 'tui_command_missing'
    | 'pty_unavailable'
    | 'controller_offline'
    | 'protocol_mode_unsupported'
    | 'read_only'
    | 'takeover_active'
    | 'invalid_external_session'
    | null;
}

export interface TakeoverBeginResult {
  session: Record<string, unknown>;
  ptyToken: IssuedPtyToken & {
    endpoint: string;
    sessionId: string;
    controllerId: string;
    cwd: string;
    launchMode: 'TUI_ATTACH';
    attach: boolean;
  };
}

export interface TakeoverEndResult {
  success: boolean;
  resumed: boolean;
  error: string | null;
  session: Record<string, unknown> | null;
}

export interface TakeoverEvent {
  sessionId?: string;
  ptyId?: string;
  launchMode?: string;
  event?: 'pty_started' | 'pty_exit' | 'pty_error' | string;
  exitCode?: number | null;
  signal?: string | null;
  reason?: string | null;
  code?: string | null;
  message?: string | null;
  at?: string;
  controllerId?: string;
}

interface ReleaseResult {
  success: boolean;
  resumed: boolean;
  error: string | null;
  released: boolean;
}

function keyFor(sessionId: string): string {
  return `${TAKEOVER_LEASE_KEY_PREFIX}${sessionId}`;
}

function isHosted(session: TakeoverSession): boolean {
  return String(session.runtimeKind ?? 'ACP_CONTROLLER') === 'HOSTED_TOOL_LOOP';
}

function readPath(session: TakeoverSession): string {
  const worktree = typeof session.worktreePath === 'string' ? session.worktreePath.trim() : '';
  const cwd = typeof session.cwd === 'string' ? session.cwd.trim() : '';
  return worktree || cwd;
}

function safeExternalId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  return trimmed;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TerminalTakeoverService {
  private readonly events = new EventEmitter();
  private readonly releaseInFlight = new Map<string, Promise<ReleaseResult>>();
  private readonly leaseRenewAt = new Map<string, number>();

  constructor() {
    this.events.setMaxListeners(100);
  }

  private async resolveAvailability(
    session: TakeoverSession,
    opts: { userId?: string; controller?: Record<string, unknown> | null } = {},
  ): Promise<{
    availability: TakeoverAvailability;
    controller?: Record<string, unknown> | null;
    definition?: HarnessRuntimeDefinition | null;
    tuiAttachCommand?: string[];
  }> {
    if (isHosted(session)) {
      return { availability: { available: false, reason: 'protocol_mode_unsupported' } };
    }
    if (String(session.protocolMode ?? 'ACP') === 'PTY_CLI') {
      return { availability: { available: false, reason: 'protocol_mode_unsupported' } };
    }
    if (session.terminalTakeoverActive === true) {
      return { availability: { available: false, reason: 'takeover_active' } };
    }
    if (session.status !== 'idling') {
      return { availability: { available: false, reason: 'not_idling' } };
    }
    if (getWorkspaceContext()?.readOnly) {
      return { availability: { available: false, reason: 'read_only' } };
    }
    let controller = opts.controller;
    if (controller === undefined) {
      controller =
        (await Controller.findOne({
          _id: session.controllerId as never,
          ...(opts.userId ? actorFilter(opts.userId) : {}),
        }).lean()) as Record<string, unknown> | null;
    }
    if (!controller) {
      return { availability: { available: false, reason: 'read_only' }, controller: null };
    }
    if (controller.type === 'cloud') {
      // 云容器状态只读判定交由 write/reason 链路；这里保守拒绝离线。
      if (controller.status !== 'online') {
        return { availability: { available: false, reason: 'controller_offline' }, controller };
      }
    }
    if (controller.status !== 'online') {
      const host = controller.status === 'offline' || controller.status === 'registering' || controller.status === 'unbound';
      return {
        availability: { available: false, reason: host ? 'controller_offline' : 'pty_unavailable' },
        controller,
      };
    }
    const ptyAvailable = controller.ptyAvailable === true || controller.ptyAvailable === undefined;
    const features = (controller.ptyFeatures ?? {}) as { tuiAttach?: unknown };
    if (ptyAvailable !== true || features.tuiAttach !== true) {
      return { availability: { available: false, reason: 'pty_unavailable' }, controller };
    }
    const key = typeof session.acpServerType === 'string' ? session.acpServerType : '';
    const definition = await getHarnessRuntimeDefinition(key);
    const tuiAttachCommand = definition?.tuiAttachCommand ?? (await getTuiAttachCommand(key));
    if (!tuiAttachCommand || tuiAttachCommand.length === 0) {
      return {
        availability: { available: false, reason: 'tui_command_missing' },
        controller,
        definition,
        tuiAttachCommand: [],
      };
    }
    if (tuiAttachCommand.some((item) => item.includes('{{acpSessionId}}'))) {
      if (!safeExternalId(session.externalSessionId)) {
        return {
          availability: { available: false, reason: 'invalid_external_session' },
          controller,
          definition,
          tuiAttachCommand,
        };
      }
    }
    return {
      availability: { available: true, reason: null },
      controller,
      definition,
      tuiAttachCommand,
    };
  }

  async evaluateTakeoverAvailability(
    session: Record<string, unknown>,
    opts: { userId?: string; controller?: Record<string, unknown> | null; readOnly?: boolean } = {},
  ): Promise<TakeoverAvailability> {
    if (opts.readOnly) return { available: false, reason: 'read_only' };
    const { availability } = await this.resolveAvailability(session as TakeoverSession, opts);
    return availability;
  }

  async begin(sessionId: string, userId: string): Promise<TakeoverBeginResult> {
    assertWorkspaceWritable(getWorkspaceContext());
    const session = (await Session.findOne({
      _id: sessionId,
      ...actorFilter(userId),
    }).lean()) as TakeoverSession | null;
    if (!session) throw new Error('Session not found');
    if (session.status === 'ended') throw new Error('session is ended');

    // 前置校验必须先于任何加锁/租约/挂起命令
    const resolved = await this.resolveAvailability(session, { userId });
    if (!resolved.availability.available) {
      if (resolved.availability.reason === 'takeover_active') {
        throw new Error(TAKEOVER_ACTIVE_ERROR);
      }
      if (resolved.availability.reason === 'read_only') {
        throw new Error('session is ended');
      }
      throw new Error(TAKEOVER_NOT_AVAILABLE_ERROR);
    }
    const { controller, tuiAttachCommand = [] } = resolved;

    // 只读六场景（工作目录缺失 / 控制器缺失 / 云容器终态 / 工作组限制）
    const { sessionService } = await import('./session.js');
    try {
      await sessionService.assertSessionWritable(sessionId, userId);
    } catch (err) {
      throw new Error((err as Error).message);
    }

    const rawCommand = validateCommandTemplate(tuiAttachCommand, 'tui_attach');
    const cwd = readPath(session);
    if (!cwd) throw new Error(TAKEOVER_NOT_AVAILABLE_ERROR);
    const acpSessionId = safeExternalId(session.externalSessionId) ?? '';
    let command: string[];
    try {
      command = renderTuiAttachArgv(rawCommand, { acpSessionId, cwd });
    } catch {
      throw new Error(TAKEOVER_NOT_AVAILABLE_ERROR);
    }

    // 资源进程域双重门控
    let resourceScopeId: string | undefined;
    try {
      const scopeGate = await resolveSessionScopeForPty({
        _id: session._id,
        controllerId: session.controllerId,
        resourceScopeId: session.resourceScopeId,
      });
      resourceScopeId = scopeGate.resourceScopeId;
    } catch {
      resourceScopeId = undefined;
    }

    const ptyId = allocatePtyId(sessionId);
    const now = Date.now();
    const leaseExpiresAt = new Date(now + config.takeoverLeaseTtlSeconds * 1000);
    const leaseValue = JSON.stringify({
      userId,
      tenantId: String(session.tenantId ?? ''),
      ptyId,
      startedAt: new Date(now).toISOString(),
      lastActivityAt: new Date(now).toISOString(),
      expiresAt: leaseExpiresAt.toISOString(),
    });
    const redis = getRedisClient();
    const acquired = await redis.set(
      keyFor(sessionId),
      leaseValue,
      'EX',
      config.takeoverLeaseTtlSeconds,
      'NX',
    );
    if (!acquired) throw new Error(TAKEOVER_ACTIVE_ERROR);

    const cas = await Session.findOneAndUpdate(
      {
        _id: sessionId,
        status: 'idling',
        terminalTakeoverActive: { $ne: true },
        $or: [{ protocolMode: { $exists: false } }, { protocolMode: 'ACP' }],
      },
      {
        $set: {
          terminalTakeoverActive: true,
          terminalTakeoverStartedAt: new Date(now),
          terminalTakeoverLeaseExpiresAt: leaseExpiresAt,
          terminalTakeoverPtyId: ptyId,
        },
      },
      { new: true },
    );
    if (!cas) {
      await redis.del(keyFor(sessionId));
      throw new Error(TAKEOVER_ACTIVE_ERROR);
    }

    const rollback = async (): Promise<void> => {
      await Session.updateOne(
        { _id: sessionId, terminalTakeoverPtyId: ptyId },
        {
          $set: {
            terminalTakeoverActive: false,
            terminalTakeoverStartedAt: null,
            terminalTakeoverLeaseExpiresAt: null,
            terminalTakeoverPtyId: null,
          },
        },
      ).catch(() => undefined);
      await redis.del(keyFor(sessionId)).catch(() => undefined);
    };

    const requestId = `takeover_suspend_${now}_${Math.random().toString(36).slice(2, 8)}`;
    try {
      await publish('session:command', {
        type: 'acp:suspend',
        requestId,
        sessionId,
      });
    } catch (err) {
      await rollback();
      throw err;
    }

    const suspendResult = await this.waitForResult<{ success?: boolean; error?: string }>(
      `acp:suspend:${requestId}`,
      15000,
      100,
    );
    if (!suspendResult?.success) {
      await rollback();
      throw new Error(TAKEOVER_NOT_AVAILABLE_ERROR);
    }

    try {
      const controllerId = String(session.controllerId);
      const endpoint = config.controllerApiPublicEndpoint;
      if (!endpoint) throw new Error(TAKEOVER_NOT_AVAILABLE_ERROR);
      const issued = await issuePtyToken({
        userId,
        tenantId: String(session.tenantId ?? ''),
        workspaceId: String(session.workspaceId ?? ''),
        sessionId,
        controllerId,
        cwd,
        ptyId,
        launchMode: 'TUI_ATTACH',
        takeoverPtyId: ptyId,
        command,
        ...(resourceScopeId ? { resourceScopeId } : {}),
      });
      const updated = await Session.findById(sessionId).lean();
      const mapped = updated ? sessionService.mapSession(updated as unknown as Record<string, unknown>) : {};
      logger.info(
        {
          component: 'terminal-takeover',
          sessionId,
          controllerId,
          ptyId,
          launchMode: 'TUI_ATTACH',
          durationMs: Date.now() - now,
          reason: 'begin',
        },
        'terminal takeover started',
      );
      return {
        session: mapped,
        ptyToken: {
          ...issued,
          endpoint,
          sessionId,
          controllerId,
          cwd,
          launchMode: 'TUI_ATTACH',
          attach: false,
        },
      };
    } catch (err) {
      // 挂起已成功但令牌签发失败：内部恢复补偿，不留假 idling/锁
      await rollback();
      await sessionService.resumeForTakeover(sessionId).catch(() => undefined);
      throw err;
    }
  }

  private async waitForResult<T>(
    key: string,
    timeoutMs: number,
    intervalMs: number,
  ): Promise<T | null> {
    const redis = getRedisClient();
    const deadline = Date.now() + timeoutMs;
    while (Date.now() <= deadline) {
      const raw = await redis.get(key);
      if (raw) {
        try {
          return JSON.parse(raw) as T;
        } catch {
          return null;
        }
      }
      if (Date.now() + intervalMs > deadline) break;
      await sleep(intervalMs);
    }
    return null;
  }

  private waitForConfirmation(
    sessionId: string,
    ptyId: string,
    timeoutMs: number,
  ): Promise<{ event: string; payload: TakeoverEvent } | null> {
    return new Promise((resolve) => {
      let settled = false;
      const cleanup = () => {
        this.events.off(`confirm:${sessionId}`, listener);
        clearTimeout(timer);
      };
      const listener = (payload: TakeoverEvent) => {
        if (settled) return;
        if (payload.ptyId && payload.ptyId !== ptyId) return;
        if (payload.event !== 'pty_exit' && payload.event !== 'pty_error') return;
        settled = true;
        cleanup();
        resolve({ event: payload.event, payload });
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(null);
      }, timeoutMs);
      this.events.on(`confirm:${sessionId}`, listener);
    });
  }

  async end(sessionId: string, userId: string): Promise<TakeoverEndResult> {
    const session = (await Session.findOne({
      _id: sessionId,
      ...actorFilter(userId),
    }).lean()) as TakeoverSession | null;
    if (!session) throw new Error('Session not found');

    if (session.terminalTakeoverActive !== true) {
      const { sessionService } = await import('./session.js');
      return {
        success: false,
        resumed: false,
        error: null,
        session: sessionService.mapSession(session as unknown as Record<string, unknown>),
      };
    }

    const ptyId = String(session.terminalTakeoverPtyId ?? '');
    const controllerId = String(session.controllerId ?? '');
    const controller = (await Controller.findOne({
      _id: controllerId as never,
      ...actorFilter(userId),
    }).lean()) as Record<string, unknown> | null;
    if (!controller || controller.status !== 'online') {
      const result = await this.release(sessionId, {
        ptyId,
        exitReason: 'controller_disconnected',
        resume: false,
        writeNotice: false,
      });
      const { sessionService } = await import('./session.js');
      const latest = await Session.findById(sessionId).lean();
      return {
        success: result.success || result.released,
        resumed: false,
        error: null,
        session: latest
          ? sessionService.mapSession(latest as unknown as Record<string, unknown>)
          : null,
      };
    }

    const confirmationPromise = this.waitForConfirmation(
      sessionId,
      ptyId,
      config.takeoverCleanupTimeoutMs,
    );
    await publish('session:command', {
      type: 'pty:close',
      sessionId,
      controllerId,
      ptyId,
      launchMode: 'TUI_ATTACH',
      reason: 'user_close',
      ackIfMissing: true,
    });
    const confirmation = await confirmationPromise;
    if (!confirmation) {
      const { sessionService } = await import('./session.js');
      const latest = await Session.findById(sessionId).lean();
      logger.warn(
        { component: 'terminal-takeover', sessionId, ptyId, timeoutMs: config.takeoverCleanupTimeoutMs },
        'terminal takeover cleanup timed out',
      );
      return {
        success: false,
        resumed: false,
        error: TAKEOVER_CLEANUP_TIMEOUT_ERROR,
        session: latest
          ? sessionService.mapSession(latest as unknown as Record<string, unknown>)
          : null,
      };
    }

    const exitReason =
      confirmation.payload.reason ??
      (confirmation.event === 'pty_error' ? confirmation.payload.code ?? 'pty_error' : 'user_close');
    const result = await this.release(sessionId, {
      ptyId,
      exitReason: String(exitReason),
      resume: true,
      writeNotice: true,
    });
    const { sessionService } = await import('./session.js');
    const latest = await Session.findById(sessionId).lean();
    return {
      success: result.success,
      resumed: result.resumed,
      error: result.error,
      session: latest
        ? sessionService.mapSession(latest as unknown as Record<string, unknown>)
        : null,
    };
  }

  private async withSessionWorkspace<T>(
    session: Record<string, unknown>,
    fn: () => Promise<T>,
  ): Promise<T> {
    const workspace = await resolveSessionWorkspaceByDoc(session).catch(() => null);
    if (workspace === null) {
      throw new Error('workspace not accessible');
    }
    return runWithWorkspace(workspace, fn);
  }

  async handleTakeoverEvent(event: TakeoverEvent): Promise<void> {
    if (!event?.sessionId || !event.ptyId) return;
    const session = (await Session.findById(event.sessionId).lean()) as TakeoverSession | null;
    if (!session) return;
    if (session.terminalTakeoverActive !== true) return;
    if (String(session.terminalTakeoverPtyId ?? '') !== event.ptyId) {
      logger.info(
        { component: 'terminal-takeover', sessionId: event.sessionId, ptyId: event.ptyId },
        'stale takeover event ignored',
      );
      return;
    }
    if (event.event === 'pty_started') {
      try {
        const redis = getRedisClient();
        const raw = await redis.get(keyFor(event.sessionId));
        if (raw) {
          const lease = JSON.parse(raw) as Record<string, unknown>;
          lease.ptyStartedAt = new Date().toISOString();
          const ttl = await redis.ttl(keyFor(event.sessionId));
          if (ttl > 0) {
            await redis.set(keyFor(event.sessionId), JSON.stringify(lease), 'EX', ttl);
          }
        }
      } catch {
        // ignore
      }
      return;
    }
    if (event.event !== 'pty_exit' && event.event !== 'pty_error') return;
    this.events.emit(`confirm:${event.sessionId}`, event);
    const offline =
      event.event === 'pty_error' &&
      (event.code === 'CONTROLLER_OFFLINE' || event.reason === 'controller_disconnected');
    const exitReason =
      event.reason ?? (event.event === 'pty_error' ? event.code ?? 'pty_error' : 'pty_exit');
    await this.release(event.sessionId as string, {
      ptyId: event.ptyId,
      exitReason: String(exitReason),
      resume: !offline,
      writeNotice: !offline,
    }).catch((err) => {
      logger.warn({ component: 'terminal-takeover', sessionId: event.sessionId, err }, 'takeover event release failed');
    });
  }

  async release(
    sessionId: string,
    opts: {
      ptyId?: string | null;
      exitReason: string;
      resume: boolean;
      writeNotice: boolean;
    },
  ): Promise<ReleaseResult> {
    const existing = this.releaseInFlight.get(sessionId);
    if (existing) return existing;
    const promise = this.releaseInternal(sessionId, opts).finally(() => {
      this.releaseInFlight.delete(sessionId);
    });
    this.releaseInFlight.set(sessionId, promise);
    return promise;
  }

  private async releaseInternal(
    sessionId: string,
    opts: {
      ptyId?: string | null;
      exitReason: string;
      resume: boolean;
      writeNotice: boolean;
    },
  ): Promise<ReleaseResult> {
    const filter: Record<string, unknown> = {
      _id: sessionId,
      terminalTakeoverActive: true,
    };
    if (opts.ptyId) filter.terminalTakeoverPtyId = opts.ptyId;
    // 在 CAS/租约变更前解析工作区上下文；null=不可访问（fail-closed：只做清理，不恢复/Notice）
    const preDoc = (await Session.findById(sessionId)
      .select('workspaceId userId tenantId')
      .lean()
      .catch(() => null)) as Record<string, unknown> | null;
    if (!preDoc) {
      return { success: false, resumed: false, error: null, released: false };
    }
    const workspace = await resolveSessionWorkspaceByDoc(preDoc).catch(() => null);
    // 释放/清理是系统收尾，不受全局工作区 developer 只读拦截；仍保留工作区会员/租户作用域。
    const cleanupWorkspace =
      workspace && typeof workspace === 'object' ? { ...workspace, readOnly: false } : undefined;
    const updated = await runWithWorkspace(cleanupWorkspace, () =>
      Session.findOneAndUpdate(
        filter,
        {
          $set: {
            terminalTakeoverActive: false,
            terminalTakeoverStartedAt: null,
            terminalTakeoverLeaseExpiresAt: null,
            terminalTakeoverPtyId: null,
          },
        },
        { new: true },
      ),
    );
    if (!updated) {
      return { success: false, resumed: false, error: null, released: false };
    }
    const redis = getRedisClient();
    await redis.del(keyFor(sessionId)).catch(() => undefined);

    const rawDoc = (updated as { toObject?: () => unknown }).toObject;
    const doc = (typeof rawDoc === 'function' ? rawDoc.call(updated) : updated) as unknown as TakeoverSession;
    let resumed = false;
    let error: string | null = null;
    let success = true;

    const execute = async (): Promise<void> => {
    const sessionEnded = doc.status === 'ended' || doc.status === 'disconnected';
    const workspaceReadOnly = getWorkspaceContext()?.readOnly === true;
    let readOnly = sessionEnded || workspaceReadOnly;
    let shouldNotice = opts.writeNotice && !workspaceReadOnly;
    if (!readOnly && opts.resume) {
      const { sessionService } = await import('./session.js');
      // 只读六场景检查
      const readOnlyReason = await (sessionService as unknown as {
        resolveSessionReadOnlyReason?: (s: Record<string, unknown>, userId: string) => Promise<unknown>;
      }).resolveSessionReadOnlyReason?.(doc as unknown as Record<string, unknown>, String(doc.userId ?? ''));
      if (readOnlyReason) {
        readOnly = true;
        shouldNotice = false;
      } else {
        try {
          const resumedRes = await sessionService.resumeForTakeover(sessionId);
          resumed = resumedRes.success;
          if (!resumed) {
            success = false;
            error = resumedRes.error ?? 'ACP_RESUME_FAILED';
          }
        } catch (err) {
          success = false;
          error = 'ACP_RESUME_FAILED';
          logger.warn({ component: 'terminal-takeover', sessionId, err }, 'takeover resume failed');
        }
      }
    } else if (sessionEnded) {
      shouldNotice = false;
    }

    if (shouldNotice) {
      try {
        await this.writeNotice(sessionId, opts.exitReason, resumed, opts.ptyId ?? null);
      } catch (err) {
        logger.warn({ component: 'terminal-takeover', sessionId, err }, 'takeover notice write failed');
      }
    }
    };
    if (workspace !== null) {
      await runWithWorkspace(workspace, execute);
    }
    logger.info(
      {
        component: 'terminal-takeover',
        sessionId,
        ptyId: opts.ptyId ?? null,
        trigger: opts.exitReason,
        resumed,
        success,
      },
      'terminal takeover released',
    );
    return { success, resumed, error, released: true };
  }

  private async writeNotice(
    sessionId: string,
    exitReason: string,
    resumed: boolean,
    ptyId: string | null,
  ): Promise<void> {
    const { sessionService } = await import('./session.js');
    const description = `终端接管已结束（退出方式：${exitReason}），${resumed ? '对话已恢复' : '对话未恢复'}`;
    await sessionService.addMessage(sessionId, {
      direction: 'output',
      type: 'notice',
      content: {
        sessionUpdate: 'notice',
        severity: resumed ? 'info' : 'warning',
        title: '已结束终端接管',
        description,
      },
      metadata: JSON.stringify({
        source: 'terminal_takeover',
        ptyId,
        exitReason,
        resumed,
      }),
    });
  }

  private async publishForcedClose(
    sessionId: string,
    reason: string,
  ): Promise<string | null> {
    const session = (await Session.findById(sessionId).lean().catch(() => null)) as TakeoverSession | null;
    if (!session || session.terminalTakeoverActive !== true) return null;
    const ptyId = typeof session.terminalTakeoverPtyId === 'string' ? session.terminalTakeoverPtyId : null;
    if (ptyId) {
      await publish('session:command', {
        type: 'pty:close',
        sessionId,
        controllerId: String(session.controllerId ?? ''),
        ptyId,
        launchMode: 'TUI_ATTACH',
        reason,
        ackIfMissing: true,
      }).catch(() => undefined);
    }
    return ptyId;
  }

  async releaseForSessionEnd(sessionId: string, reason = 'session_ended'): Promise<void> {
    const ptyId = await this.publishForcedClose(sessionId, reason);
    await this.release(sessionId, {
      ptyId,
      exitReason: reason,
      resume: false,
      writeNotice: false,
    });
  }

  async releaseForControllerOffline(sessionId: string): Promise<void> {
    const ptyId = await this.publishForcedClose(sessionId, 'controller_disconnected');
    await this.release(sessionId, {
      ptyId,
      exitReason: 'controller_disconnected',
      resume: false,
      writeNotice: false,
    });
  }

  async releaseForDelete(sessionId: string): Promise<void> {
    const ptyId = await this.publishForcedClose(sessionId, 'session_ended');
    await this.release(sessionId, {
      ptyId,
      exitReason: 'session_ended',
      resume: false,
      writeNotice: false,
    });
  }

  async sweepExpiredTakeovers(limit = config.takeoverSweepBatchSize): Promise<number> {
    const now = Date.now();
    const pendingCutoff = new Date(now - config.takeoverPendingStartedTimeoutMs);
    const candidates = (await Session.find({
      terminalTakeoverActive: true,
      $or: [
        { terminalTakeoverLeaseExpiresAt: { $lt: new Date(now) } },
        { terminalTakeoverLeaseExpiresAt: null },
        { terminalTakeoverStartedAt: { $lt: pendingCutoff } },
      ],
    } as never)
      .limit(limit)
      .lean()) as unknown as TakeoverSession[];
    let processed = 0;
    const redis = getRedisClient();
    for (const session of candidates) {
      const sessionId = String(session._id);
      const workspace = await resolveSessionWorkspaceByDoc(session as unknown as Record<string, unknown>).catch(() => null);
      if (workspace === null) {
        const result = await this.release(sessionId, {
          ptyId: String(session.terminalTakeoverPtyId ?? '') || null,
          exitReason: 'workspace_inaccessible',
          resume: false,
          writeNotice: false,
        }).catch((err) => {
          logger.warn(
            { component: 'terminal-takeover', sessionId, err },
            'sweep workspace-inaccessible release failed',
          );
          return null;
        });
        if (result?.released) processed += 1;
        continue;
      }
      try {
      await runWithWorkspace(workspace, async () => {
      let lease: { ptyId?: string; expiresAt?: string; ptyStartedAt?: string } | null = null;
      const raw = await redis.get(keyFor(sessionId)).catch(() => null);
      if (raw) {
        try {
          const parsedLease = JSON.parse(raw) as { ptyId?: string; expiresAt?: string; ptyStartedAt?: string };
          lease = parsedLease;
        } catch {
          lease = null;
        }
      }
      const matchesPty = Boolean(lease?.ptyId && lease.ptyId === session.terminalTakeoverPtyId);
      const leaseValid = Boolean(lease?.expiresAt && Date.parse(lease.expiresAt) > now);
      const startedAtMs =
        session.terminalTakeoverStartedAt instanceof Date
          ? session.terminalTakeoverStartedAt.getTime()
          : Date.parse(String(session.terminalTakeoverStartedAt ?? ''));
      const pendingTooLong =
        !lease?.ptyStartedAt && Number.isFinite(startedAtMs) && startedAtMs < pendingCutoff.getTime();
      if (matchesPty && leaseValid && !pendingTooLong) {
        // 活跃续租（controller-api 仅续 Redis）：同步延后 Mongo 租约，绝不误杀
        const nextLease = new Date(lease!.expiresAt as string);
        await Session.updateOne(
          { _id: sessionId, terminalTakeoverActive: true },
          { $set: { terminalTakeoverLeaseExpiresAt: nextLease } },
        ).catch(() => undefined);
        return;
      }
      const controller = (await Controller.findById(session.controllerId).lean()) as
        | Record<string, unknown>
        | null;
      if (!controller || controller.status !== 'online') {
        const released = await this.release(sessionId, {
          ptyId: String(session.terminalTakeoverPtyId ?? '') || null,
          exitReason: 'controller_disconnected',
          resume: false,
          writeNotice: false,
        }).catch(() => null);
        if (released?.released) processed += 1;
        return;
      }
      const ptyId = String(session.terminalTakeoverPtyId ?? '');
      const confirmation = this.waitForConfirmation(sessionId, ptyId, config.takeoverCleanupTimeoutMs);
      await publish('session:command', {
        type: 'pty:close',
        sessionId,
        controllerId: String(session.controllerId),
        ptyId,
        launchMode: 'TUI_ATTACH',
        reason: 'session_ended',
        ackIfMissing: true,
      });
      const result = await confirmation;
      if (!result) return;
      const released = await this.release(sessionId, {
        ptyId,
        exitReason: String(result.payload.reason ?? result.event),
        resume: true,
        writeNotice: true,
      }).catch(() => null);
      if (released?.released) processed += 1;
      });
      } catch (err) {
        logger.warn({ component: 'terminal-takeover', sessionId: String(session._id), err }, 'takeover sweep candidate failed');
      }
    }
    return processed;
  }

  /** 活跃续租节流（≤1 次 / 60s）：只续 Redis，保持 Mongo 单写方口径。 */
  async renewLeaseIfNeeded(sessionId: string, ptyId: string): Promise<void> {
    const now = Date.now();
    const last = this.leaseRenewAt.get(sessionId) ?? 0;
    if (now - last < config.takeoverLeaseRenewThrottleMs) return;
    this.leaseRenewAt.set(sessionId, now);
    try {
      const redis = getRedisClient();
      const raw = await redis.get(keyFor(sessionId));
      if (!raw) return;
      const lease = JSON.parse(raw) as Record<string, unknown>;
      if (lease.ptyId !== ptyId) return;
      lease.lastActivityAt = new Date(now).toISOString();
      lease.expiresAt = new Date(now + config.takeoverLeaseTtlSeconds * 1000).toISOString();
      await redis.set(keyFor(sessionId), JSON.stringify(lease), 'EX', config.takeoverLeaseTtlSeconds);
    } catch {
      // ignore
    }
  }
}

export const terminalTakeoverService = new TerminalTakeoverService();
