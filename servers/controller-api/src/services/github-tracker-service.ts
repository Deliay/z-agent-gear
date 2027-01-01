import type { Server as SocketIOServer } from 'socket.io';
import { getRedisClient } from '../middleware/redis.js';
import { withTraceMeta } from '../middleware/trace-meta.js';
import { Controller } from '../models/controller.js';
import { sessionService } from './session.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';

const ACTIONS = new Set([
  'issue_list',
  'issue_detail',
  'pr_list',
  'pr_detail',
  'check_log',
  'label_list',
]);
const ALLOWED_KEYS = new Set([
  'action',
  'path',
  'repoFullName',
  'number',
  'state',
  'labels',
  'page',
  'perPage',
  'checkRunId',
  'jobId',
  'runId',
]);
const GH_RESULT_CODES = new Set([
  'GH_UNAVAILABLE',
  'GH_SCOPE_INSUFFICIENT',
  'GH_RATE_LIMITED',
  'GH_NOT_FOUND',
  'INVALID_PAYLOAD',
]);
const REPO_FULL_NAME_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const RESULT_TTL_SECONDS = 60;
const RESULT_MAX_BYTES = 1024 * 1024;

function safeGhErrorMessage(code: string): string {
  switch (code) {
    case 'GH_UNAVAILABLE':
      return 'github cli unavailable';
    case 'GH_SCOPE_INSUFFICIENT':
      return 'github scope insufficient';
    case 'GH_RATE_LIMITED':
      return 'github rate limited';
    case 'GH_NOT_FOUND':
      return 'github not found';
    case 'INVALID_PAYLOAD':
      return 'invalid payload';
    default:
      return 'github upstream error';
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function normalizeNumericId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^\d{1,30}$/.test(value.trim())) return value.trim();
  return null;
}

function validateTrackerPayload(
  payload: Record<string, unknown>,
): { ok: true; value: Record<string, unknown> } | { ok: false } {
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_KEYS.has(key)) return { ok: false };
  }
  const action = payload.action;
  if (typeof action !== 'string' || !ACTIONS.has(action)) return { ok: false };
  const path = payload.path;
  if (typeof path !== 'string' || !path.trim() || path.length > 4096) return { ok: false };
  const repoFullName = payload.repoFullName;
  if (typeof repoFullName !== 'string' || !REPO_FULL_NAME_PATTERN.test(repoFullName.trim())) {
    return { ok: false };
  }
  const value: Record<string, unknown> = {
    action,
    path,
    repoFullName: repoFullName.trim(),
  };

  if (payload.state !== undefined) {
    if (payload.state !== 'open' && payload.state !== 'closed' && payload.state !== 'all') {
      return { ok: false };
    }
    value.state = payload.state;
  }
  if (payload.page !== undefined) {
    if (!isPositiveInteger(payload.page) || payload.page > 1000) return { ok: false };
    value.page = payload.page;
  }
  if (payload.perPage !== undefined) {
    if (!isPositiveInteger(payload.perPage) || payload.perPage > 50) return { ok: false };
    value.perPage = payload.perPage;
  }
  if (payload.number !== undefined) {
    if (!isPositiveInteger(payload.number)) return { ok: false };
    value.number = payload.number;
  }
  if (payload.labels !== undefined) {
    if (
      !Array.isArray(payload.labels) ||
      payload.labels.length > 10 ||
      payload.labels.some(
        (label) =>
          typeof label !== 'string' || !label.trim() || Array.from(label.trim()).length > 50,
      )
    ) {
      return { ok: false };
    }
    value.labels = payload.labels.map((label) => String(label).trim());
  }
  if (payload.checkRunId !== undefined) {
    if (
      typeof payload.checkRunId !== 'string' ||
      !payload.checkRunId.trim() ||
      payload.checkRunId.length > 128
    ) {
      return { ok: false };
    }
    value.checkRunId = payload.checkRunId.trim();
  }
  if (payload.jobId !== undefined) {
    const jobId = normalizeNumericId(payload.jobId);
    if (!jobId) return { ok: false };
    value.jobId = jobId;
  }
  if (payload.runId !== undefined) {
    const runId = normalizeNumericId(payload.runId);
    if (!runId) return { ok: false };
    value.runId = runId;
  }

  if ((action === 'issue_detail' || action === 'pr_detail') && !isPositiveInteger(payload.number)) {
    return { ok: false };
  }
  if (action === 'check_log' && !value.checkRunId && !value.jobId) {
    return { ok: false };
  }
  return { ok: true, value };
}

function sanitizeResult(raw: Record<string, unknown>): Record<string, unknown> {
  if (raw.success === true) {
    const data = raw.data;
    if (data !== undefined && (data === null || typeof data !== 'object')) {
      return { success: false, code: 'INVALID_PAYLOAD', error: safeGhErrorMessage('INVALID_PAYLOAD') };
    }
    const result: Record<string, unknown> = { success: true };
    if (data !== undefined) result.data = data;
    try {
      if (Buffer.byteLength(JSON.stringify(result), 'utf8') > RESULT_MAX_BYTES) {
        return { success: false, code: 'INVALID_PAYLOAD', error: safeGhErrorMessage('INVALID_PAYLOAD') };
      }
    } catch {
      return { success: false, code: 'INVALID_PAYLOAD', error: safeGhErrorMessage('INVALID_PAYLOAD') };
    }
    return result;
  }
  const code =
    typeof raw.code === 'string' && GH_RESULT_CODES.has(raw.code) ? raw.code : 'GH_UNAVAILABLE';
  const result: Record<string, unknown> = {
    success: false,
    code,
    error: safeGhErrorMessage(code),
  };
  if (
    code === 'GH_RATE_LIMITED' &&
    typeof raw.retryAfterSeconds === 'number' &&
    Number.isFinite(raw.retryAfterSeconds) &&
    raw.retryAfterSeconds >= 0
  ) {
    result.retryAfterSeconds = Math.floor(raw.retryAfterSeconds);
  }
  return result;
}

/**
 * 只读 `github:tracker` 命令中继（controller-api）：
 * 二次校验载荷白名单 → 向控制器 socket 转发 → 结果回流写 Redis `github:tracker:{requestId}` EX 60。
 * 不允许未处理异常，不打印 token/完整日志/内部路径。
 */
export class GitHubTrackerRelayService {
  private io: SocketIOServer | null = null;
  private readonly logger: ObservationLogger;

  constructor(logger: ObservationLogger = rootLogger.child({ component: 'github-tracker-relay' })) {
    this.logger = logger;
  }

  start(io: SocketIOServer): void {
    this.io = io;
  }

  private async writeResult(requestId: string, result: Record<string, unknown>): Promise<void> {
    try {
      const redis = getRedisClient();
      await redis.set(`github:tracker:${requestId}`, JSON.stringify(result), 'EX', RESULT_TTL_SECONDS);
    } catch (err) {
      this.logger.warn({ requestId, err }, 'write github tracker result failed');
    }
  }

  async handleTracker(
    requestId: string,
    controllerId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const startedAt = Date.now();
    if (typeof requestId !== 'string' || !requestId) {
      this.logger.warn({ controllerId, event: 'invalid-request-id' }, 'github:tracker missing requestId');
      return;
    }
    if (typeof controllerId !== 'string' || !controllerId || !isPlainObject(payload)) {
      await this.writeResult(requestId, {
        success: false,
        code: 'INVALID_PAYLOAD',
        error: safeGhErrorMessage('INVALID_PAYLOAD'),
      });
      this.logger.warn({ requestId, controllerId, code: 'INVALID_PAYLOAD' }, 'github:tracker invalid payload');
      return;
    }
    const validation = validateTrackerPayload(payload);
    if (!validation.ok) {
      await this.writeResult(requestId, {
        success: false,
        code: 'INVALID_PAYLOAD',
        error: safeGhErrorMessage('INVALID_PAYLOAD'),
      });
      this.logger.warn({ requestId, controllerId, code: 'INVALID_PAYLOAD' }, 'github:tracker invalid payload');
      return;
    }
    const action = String(validation.value.action ?? '');
    if (!this.io) {
      await this.writeResult(requestId, {
        success: false,
        code: 'GH_UNAVAILABLE',
        error: safeGhErrorMessage('GH_UNAVAILABLE'),
      });
      this.logger.warn(
        { requestId, controllerId, action, code: 'GH_UNAVAILABLE', durationMs: Date.now() - startedAt },
        'github:tracker relay not started',
      );
      return;
    }
    try {
      const controller = await Controller.findById(controllerId).lean();
      if (!controller) {
        await this.writeResult(requestId, {
          success: false,
          code: 'GH_UNAVAILABLE',
          error: safeGhErrorMessage('GH_UNAVAILABLE'),
        });
        this.logger.warn(
          { requestId, controllerId, action, code: 'GH_UNAVAILABLE', durationMs: Date.now() - startedAt },
          'github:tracker controller not found',
        );
        return;
      }
      const keyId = String((controller as { keyId?: unknown }).keyId ?? '');
      const socketId = keyId ? await sessionService.getSocketId(keyId) : null;
      const socket = socketId ? this.io.sockets.sockets.get(socketId) : undefined;
      if (!socket) {
        await this.writeResult(requestId, {
          success: false,
          code: 'GH_UNAVAILABLE',
          error: safeGhErrorMessage('GH_UNAVAILABLE'),
        });
        this.logger.warn(
          { requestId, controllerId, action, code: 'GH_UNAVAILABLE', durationMs: Date.now() - startedAt },
          'github:tracker controller offline',
        );
        return;
      }
      socket.emit(
        'github:tracker',
        withTraceMeta({ type: 'github:tracker', requestId, controllerId, ...validation.value }),
      );
      this.logger.info(
        { requestId, controllerId, action, durationMs: Date.now() - startedAt },
        'github:tracker forwarded to controller',
      );
    } catch (err) {
      await this.writeResult(requestId, {
        success: false,
        code: 'GH_UNAVAILABLE',
        error: safeGhErrorMessage('GH_UNAVAILABLE'),
      });
      this.logger.warn(
        { requestId, controllerId, action, code: 'GH_UNAVAILABLE', durationMs: Date.now() - startedAt, err },
        'github:tracker forward failed',
      );
    }
  }

  async handleTrackerResult(
    requestId: string,
    result: Record<string, unknown>,
  ): Promise<void> {
    if (typeof requestId !== 'string' || !requestId) {
      this.logger.warn({ event: 'invalid-request-id' }, 'github:tracker:result missing requestId');
      return;
    }
    const safe = sanitizeResult(isPlainObject(result) ? result : {});
    await this.writeResult(requestId, safe);
    this.logger.info(
      {
        requestId,
        success: safe.success === true,
        ...(typeof safe.code === 'string' ? { code: safe.code } : {}),
      },
      'github:tracker result stored',
    );
  }
}

export const githubTrackerRelayService = new GitHubTrackerRelayService();
