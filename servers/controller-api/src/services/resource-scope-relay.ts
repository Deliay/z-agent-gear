import type { Socket } from 'socket.io';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { withTraceMeta } from '../middleware/trace-meta.js';
import { extractTraceparent } from '../observability/trace.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';

export const RESOURCE_SCOPE_STATUS_CHANNEL = 'scope:status';
export const RESOURCE_SCOPE_RESULT_PREFIX = 'scope:result:';
export const RESOURCE_SCOPE_RESULT_TTL_SECONDS = 60;
const PENDING_TRACEPARENT_TTL_MS = 60_000;
export const RESOURCE_SCOPE_ID_PATTERN = /^[a-f0-9]{24}$/;
export const RESOURCE_SCOPE_COMMAND_TYPES = ['scope:init', 'scope:release', 'scope:reconcile'] as const;
export const RESOURCE_SCOPE_CONTROLLER_EVENTS = [
  'scope:adopted',
  'scope:init:result',
  'scope:release:result',
  'scope:reconcile:result',
] as const;

export type ResourceScopeCommandType = (typeof RESOURCE_SCOPE_COMMAND_TYPES)[number];
export type ResourceScopeControllerEvent = (typeof RESOURCE_SCOPE_CONTROLLER_EVENTS)[number];

export interface ScopeDesiredEntry {
  scopeId: string;
  generation: number;
  action: 'KEEP' | 'RELEASE';
}

export interface ScopeAdoptedEntry {
  scopeId: string;
  generation: number;
  active: boolean;
  dockerProxyEnabled: boolean;
}

export interface ScopeRuntimePayload {
  cgroupV2: boolean;
  dockerProxy: boolean;
  tmpPath?: string;
  proxySocket?: string;
}

const MAX_ID_LENGTH = 200;
const MAX_ERROR_LENGTH = 500;
const MAX_RUNTIME_PATH_LENGTH = 1024;
const MAX_DESIRED_ENTRIES = 1000;
const MAX_SCOPES_ENTRIES = 1000;
const RELEASE_DETAIL_KEYS = [
  'cgroupKilled',
  'containersRemoved',
  'networksRemoved',
  'volumesRemoved',
  'proxyStopped',
  'tmpRemoved',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown, maxLength = MAX_ID_LENGTH): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

export function isValidScopeId(value: unknown): value is string {
  return typeof value === 'string' && RESOURCE_SCOPE_ID_PATTERN.test(value);
}

function isScopeCommandType(value: string): value is ResourceScopeCommandType {
  return (RESOURCE_SCOPE_COMMAND_TYPES as readonly string[]).includes(value);
}

function isControllerEvent(value: string): value is ResourceScopeControllerEvent {
  return (RESOURCE_SCOPE_CONTROLLER_EVENTS as readonly string[]).includes(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function normalizeError(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, MAX_ERROR_LENGTH);
}

function sanitizeRuntime(value: unknown): ScopeRuntimePayload | undefined {
  if (!isRecord(value)) return undefined;
  const runtime: ScopeRuntimePayload = {
    cgroupV2: value.cgroupV2 === true,
    dockerProxy: value.dockerProxy === true,
  };
  if (isNonEmptyString(value.tmpPath, MAX_RUNTIME_PATH_LENGTH)) {
    runtime.tmpPath = value.tmpPath;
  }
  if (isNonEmptyString(value.proxySocket, MAX_RUNTIME_PATH_LENGTH)) {
    runtime.proxySocket = value.proxySocket;
  }
  return runtime;
}

function sanitizeReleaseDetails(value: unknown): Record<string, boolean | number> | undefined {
  if (!isRecord(value)) return undefined;
  const details: Record<string, boolean | number> = {};
  for (const key of RELEASE_DETAIL_KEYS) {
    const raw = value[key];
    if (typeof raw === 'boolean') {
      details[key] = raw;
    } else if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      details[key] = Math.floor(raw);
    }
  }
  return Object.keys(details).length > 0 ? details : undefined;
}

function sanitizeAdoptedScopes(value: unknown): ScopeAdoptedEntry[] | null {
  if (!Array.isArray(value)) return null;
  const scopes: ScopeAdoptedEntry[] = [];
  for (const item of value.slice(0, MAX_SCOPES_ENTRIES)) {
    if (!isRecord(item) || !isValidScopeId(item.scopeId) || !isNonNegativeInteger(item.generation)) continue;
    scopes.push({
      scopeId: item.scopeId,
      generation: item.generation,
      active: item.active === true,
      dockerProxyEnabled: item.dockerProxyEnabled === true,
    });
  }
  return scopes;
}

function sanitizeReconcileScopes(value: unknown[]): Array<{
  scopeId: string;
  generation: number;
  active: boolean;
  released: boolean;
}> {
  const scopes: Array<{ scopeId: string; generation: number; active: boolean; released: boolean }> = [];
  for (const item of value.slice(0, MAX_SCOPES_ENTRIES)) {
    if (!isRecord(item) || !isValidScopeId(item.scopeId) || !isNonNegativeInteger(item.generation)) continue;
    scopes.push({
      scopeId: item.scopeId,
      generation: item.generation,
      active: item.active === true,
      released: item.released === true,
    });
  }
  return scopes;
}

function safeErrorCodeForLog(error: string | undefined): string | undefined {
  if (!error) return undefined;
  return /^[A-Za-z0-9_:.-]{1,64}$/.test(error) ? error : undefined;
}

/**
 * 资源进程域协议中继（controller-api 侧）：
 * - `scope:init` / `scope:release` / `scope:reconcile` 下行：校验 scopeId（ObjectId hex）与字段白名单后定向 emit；
 *   非法/控制器离线时写 `scope:result:{requestId}`（EX 60）失败回执并发布 `scope:status`。
 * - 控制器上行 `scope:adopted` / `scope:*:result`：结果写 `scope:result:{requestId}`（EX 60）并发布 `scope:status` 信封。
 * - 仅记录元数据日志，不打印宿主路径/命令输出/details 明文。
 */
export class ResourceScopeRelayService {
  private readonly logger: ObservationLogger;
  private readonly controllerSockets = new Map<string, Socket>();
  /** requestId → 原命令 traceparent（用于结果事件透传，消费即删 + TTL 清理） */
  private readonly pendingTraceparents = new Map<string, { traceparent: string; expiresAt: number }>();

  constructor(logger: ObservationLogger = rootLogger.child({ component: 'resource-scope-relay' })) {
    this.logger = logger;
  }

  registerControllerSocket(controllerId: string, socket: Socket): void {
    this.controllerSockets.set(controllerId, socket);
  }

  /** 注销控制器 socket：传入 socket 时仅当映射仍指向该连接才删除（防旧连接迟到断连误删新连接）。 */
  unregisterControllerSocket(controllerId: string, socket?: Socket): void {
    const current = this.controllerSockets.get(controllerId);
    if (!current) return;
    if (socket && current.id !== socket.id) return;
    this.controllerSockets.delete(controllerId);
  }

  shutdown(): void {
    this.controllerSockets.clear();
    this.pendingTraceparents.clear();
  }

  private rememberTraceparent(requestId: string, traceparent: string): void {
    const now = Date.now();
    for (const [key, entry] of this.pendingTraceparents.entries()) {
      if (entry.expiresAt <= now) this.pendingTraceparents.delete(key);
    }
    this.pendingTraceparents.set(requestId, {
      traceparent,
      expiresAt: now + PENDING_TRACEPARENT_TTL_MS,
    });
  }

  private takeTraceparent(requestId: string): string | undefined {
    const entry = this.pendingTraceparents.get(requestId);
    if (!entry) return undefined;
    this.pendingTraceparents.delete(requestId);
    return entry.expiresAt > Date.now() ? entry.traceparent : undefined;
  }

  async handleCommand(command: unknown): Promise<void> {
    const raw = isRecord(command) ? command : {};
    const rawType = typeof raw.type === 'string' ? raw.type : '';
    if (!isScopeCommandType(rawType)) {
      this.logger.warn({ event: 'scope.command_ignored', type: rawType.slice(0, 64) }, 'unknown scope command ignored');
      return;
    }
    const type = rawType;
    const traceparent = extractTraceparent(raw._meta);
    const requestId = isNonEmptyString(raw.requestId) ? raw.requestId : undefined;
    const controllerId = isNonEmptyString(raw.controllerId) ? raw.controllerId : undefined;
    if (!requestId) {
      this.logger.warn({ event: 'scope.command_invalid', type, controllerId: controllerId ?? null }, 'scope command missing requestId');
      return;
    }
    if (!controllerId) {
      await this.failCommand({ type, requestId, controllerId: '', error: 'INVALID_PAYLOAD', traceparent });
      return;
    }

    const rawScopeId = isValidScopeId(raw.scopeId) ? raw.scopeId : undefined;
    let payload: Record<string, unknown>;
    let scopeIdForFailure: string | undefined = rawScopeId;

    if (type === 'scope:init') {
      if (!rawScopeId) {
        await this.failCommand({ type, requestId, controllerId, error: 'INVALID_SCOPE_ID', traceparent });
        return;
      }
      if (!isNonNegativeInteger(raw.generation)) {
        await this.failCommand({ type, requestId, controllerId, scopeId: rawScopeId, error: 'INVALID_PAYLOAD', traceparent });
        return;
      }
      payload = {
        type,
        requestId,
        controllerId,
        scopeId: rawScopeId,
        generation: raw.generation,
      };
    } else if (type === 'scope:release') {
      if (!rawScopeId) {
        await this.failCommand({ type, requestId, controllerId, error: 'INVALID_SCOPE_ID', traceparent });
        return;
      }
      if (raw.generation !== undefined && !isNonNegativeInteger(raw.generation)) {
        await this.failCommand({ type, requestId, controllerId, scopeId: rawScopeId, error: 'INVALID_PAYLOAD', traceparent });
        return;
      }
      payload = {
        type,
        requestId,
        controllerId,
        scopeId: rawScopeId,
        ...(raw.generation !== undefined ? { generation: raw.generation } : {}),
      };
    } else {
      // scope:reconcile
      scopeIdForFailure = undefined;
      if (!Array.isArray(raw.desired) || raw.desired.length > MAX_DESIRED_ENTRIES) {
        await this.failCommand({ type, requestId, controllerId, error: 'INVALID_PAYLOAD', traceparent });
        return;
      }
      const desired: ScopeDesiredEntry[] = [];
      for (const entry of raw.desired) {
        if (!isRecord(entry)) {
          await this.failCommand({ type, requestId, controllerId, error: 'INVALID_PAYLOAD', traceparent });
          return;
        }
        if (!isValidScopeId(entry.scopeId)) {
          await this.failCommand({ type, requestId, controllerId, error: 'INVALID_SCOPE_ID', traceparent });
          return;
        }
        if (!isNonNegativeInteger(entry.generation) || (entry.action !== 'KEEP' && entry.action !== 'RELEASE')) {
          await this.failCommand({ type, requestId, controllerId, error: 'INVALID_PAYLOAD', traceparent });
          return;
        }
        desired.push({
          scopeId: entry.scopeId,
          generation: entry.generation,
          action: entry.action,
        });
      }
      payload = {
        type,
        requestId,
        controllerId,
        desired,
      };
    }

    const socket = this.controllerSockets.get(controllerId);
    if (!socket) {
      this.logger.warn(
        { event: 'scope.command_offline', type, controllerId, requestId, ...(scopeIdForFailure ? { scopeId: scopeIdForFailure } : {}) },
        'scope command target controller offline',
      );
      await this.failCommand({
        type,
        requestId,
        controllerId,
        scopeId: scopeIdForFailure,
        error: 'CONTROLLER_OFFLINE',
        traceparent,
      });
      return;
    }

    if (traceparent) this.rememberTraceparent(requestId, traceparent);
    const emitted = withTraceMeta({
      ...payload,
      ...(traceparent ? { _meta: { traceparent } } : {}),
    });
    socket.emit(type, emitted);
    this.logger.debug(
      { event: 'scope.command_dispatched', type, controllerId, requestId, ...(scopeIdForFailure ? { scopeId: scopeIdForFailure } : {}) },
      'scope command dispatched',
    );
  }

  async handleControllerEvent(controllerId: string, event: string, payload: unknown): Promise<void> {
    if (!isNonEmptyString(controllerId)) {
      this.logger.warn({ event: 'scope.event_invalid', controllerId: null }, 'scope event missing controllerId');
      return;
    }
    if (!isControllerEvent(event)) {
      this.logger.warn({ event: 'scope.event_ignored', controllerId, name: event.slice(0, 64) }, 'unknown scope event ignored');
      return;
    }
    if (!isRecord(payload)) {
      this.logger.warn({ event: 'scope.event_invalid', controllerId, name: event }, 'scope event payload invalid');
      return;
    }

    if (event === 'scope:adopted') {
      const scopes = sanitizeAdoptedScopes(payload.scopes);
      if (scopes === null) {
        this.logger.warn({ event: 'scope.adopted_invalid', controllerId }, 'scope adopted payload invalid');
        return;
      }
      const traceparent = extractTraceparent(payload._meta);
      this.logger.info(
        { event: 'scope.adopted', controllerId, scopeCount: scopes.length },
        'scope adopted received',
      );
      await this.publishStatus({
        event: 'scope:adopted',
        type: 'scope:adopted',
        controllerId,
        success: true,
        scopes,
        ...(traceparent ? { _meta: { traceparent } } : {}),
      });
      return;
    }

    const requestId = isNonEmptyString(payload.requestId) ? payload.requestId : undefined;
    if (!requestId) {
      this.logger.warn({ event: 'scope.result_invalid', controllerId, name: event }, 'scope result missing requestId');
      return;
    }
    const storedTraceparent = this.takeTraceparent(requestId);
    const resultTraceparent = extractTraceparent(payload._meta) ?? storedTraceparent;
    const traceMeta = resultTraceparent ? { _meta: { traceparent: resultTraceparent } } : {};

    if (event === 'scope:init:result') {
      const scopeId = isValidScopeId(payload.scopeId) ? payload.scopeId : undefined;
      let success = payload.success === true;
      let error: string | undefined;
      if (!scopeId) {
        success = false;
        error = 'INVALID_PAYLOAD';
      } else if (!success) {
        error = normalizeError(payload.error) ?? 'SCOPE_INIT_FAILED';
      }
      const runtime = sanitizeRuntime(payload.runtime);
      const result: Record<string, unknown> = {
        requestId,
        ...(scopeId ? { scopeId } : {}),
        success,
        ...(error ? { error } : {}),
        ...(runtime ? { runtime } : {}),
      };
      const envelope: Record<string, unknown> = {
        event,
        type: event,
        controllerId,
        ...(scopeId ? { scopeId } : {}),
        requestId,
        success,
        ...(error ? { error } : {}),
        ...(runtime ? { runtime } : {}),
        ...traceMeta,
      };
      await this.writeResult(requestId, result);
      await this.publishStatus(envelope);
      this.logResult(controllerId, requestId, scopeId, success, error);
      return;
    }

    if (event === 'scope:release:result') {
      const scopeId = isValidScopeId(payload.scopeId) ? payload.scopeId : undefined;
      const rawError = normalizeError(payload.error);
      let success = payload.success === true;
      let error: string | undefined;
      if (!scopeId) {
        success = false;
        error = 'INVALID_PAYLOAD';
      } else if (rawError === 'SCOPE_NOT_FOUND') {
        // 释放幂等：宿主找不到进程域视为成功
        success = true;
        error = undefined;
      } else if (!success) {
        error = rawError ?? 'SCOPE_RELEASE_FAILED';
      }
      const details = sanitizeReleaseDetails(payload.details);
      const result: Record<string, unknown> = {
        requestId,
        ...(scopeId ? { scopeId } : {}),
        success,
        ...(error ? { error } : {}),
        ...(details ? { details } : {}),
      };
      const envelope: Record<string, unknown> = {
        event,
        type: event,
        controllerId,
        ...(scopeId ? { scopeId } : {}),
        requestId,
        success,
        ...(error ? { error } : {}),
        ...(details ? { details } : {}),
        ...traceMeta,
      };
      await this.writeResult(requestId, result);
      await this.publishStatus(envelope);
      this.logResult(controllerId, requestId, scopeId, success, error);
      return;
    }

    // scope:reconcile:result
    const rawError = normalizeError(payload.error);
    let success = payload.success !== false;
    let error: string | undefined;
    let scopes: Array<{ scopeId: string; generation: number; active: boolean; released: boolean }> = [];
    if (!Array.isArray(payload.scopes)) {
      success = false;
      error = 'INVALID_PAYLOAD';
    } else {
      scopes = sanitizeReconcileScopes(payload.scopes);
      if (!success) error = rawError ?? 'SCOPE_RECONCILE_FAILED';
    }
    const result: Record<string, unknown> = {
      requestId,
      scopes,
      success,
      ...(error ? { error } : {}),
    };
    const envelope: Record<string, unknown> = {
      event,
      type: event,
      controllerId,
      requestId,
      success,
      scopes,
      ...(error ? { error } : {}),
      ...traceMeta,
    };
    await this.writeResult(requestId, result);
    await this.publishStatus(envelope);
    this.logResult(controllerId, requestId, undefined, success, error);
  }

  private async failCommand(params: {
    type: ResourceScopeCommandType;
    requestId: string;
    controllerId: string;
    scopeId?: string;
    error: string;
    traceparent?: string;
  }): Promise<void> {
    const result: Record<string, unknown> = {
      requestId: params.requestId,
      ...(params.scopeId ? { scopeId: params.scopeId } : {}),
      success: false,
      error: params.error,
    };
    await this.writeResult(params.requestId, result);
    await this.publishStatus({
      event: `${params.type}:result`,
      type: `${params.type}:result`,
      controllerId: params.controllerId,
      ...(params.scopeId ? { scopeId: params.scopeId } : {}),
      requestId: params.requestId,
      success: false,
      error: params.error,
      ...(params.traceparent ? { _meta: { traceparent: params.traceparent } } : {}),
    });
    this.logger.warn(
      {
        event: 'scope.command_failed',
        type: params.type,
        controllerId: params.controllerId,
        requestId: params.requestId,
        ...(params.scopeId ? { scopeId: params.scopeId } : {}),
        errorCode: params.error,
      },
      'scope command rejected or offline',
    );
  }

  private async writeResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(
      `${RESOURCE_SCOPE_RESULT_PREFIX}${requestId}`,
      JSON.stringify(result),
      'EX',
      RESOURCE_SCOPE_RESULT_TTL_SECONDS,
    );
  }

  private async publishStatus(envelope: Record<string, unknown>): Promise<void> {
    await publish(RESOURCE_SCOPE_STATUS_CHANNEL, envelope);
  }

  private logResult(
    controllerId: string,
    requestId: string,
    scopeId: string | undefined,
    success: boolean,
    error: string | undefined,
  ): void {
    const errorCode = safeErrorCodeForLog(error);
    const fields: Record<string, unknown> = {
      event: 'scope.result',
      controllerId,
      requestId,
      ...(scopeId ? { scopeId } : {}),
      success,
      ...(errorCode ? { errorCode } : {}),
    };
    if (success) {
      this.logger.info(fields, 'scope command result relayed');
    } else {
      this.logger.warn(fields, 'scope command result relayed');
    }
  }
}

export const resourceScopeRelayService = new ResourceScopeRelayService();
