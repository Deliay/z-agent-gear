/** 资源进程域执行侧稳定错误码（契约 `agent-controller-websocket.md` §2.1 / 提案 §3.3.1）。 */
export type ScopeErrorCode =
  | 'CGROUP_UNAVAILABLE'
  | 'DOCKER_PROXY_FAILED'
  | 'SCOPE_NOT_FOUND'
  | 'SCOPE_RELEASE_FAILED'
  | 'SCOPE_RELEASING'
  | 'INVALID_PAYLOAD';

export interface SerializedScopeError {
  code: ScopeErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export class ScopeError extends Error {
  readonly code: ScopeErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: ScopeErrorCode, message?: string, details?: Record<string, unknown>) {
    super(message ?? code);
    this.name = 'ScopeError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }

  toJSON(): SerializedScopeError {
    return {
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

/** 将未知错误归一为可序列化的稳定错误；非 ScopeError 使用 fallback 错误码。 */
export function serializeScopeError(
  error: unknown,
  fallback: ScopeErrorCode = 'SCOPE_RELEASE_FAILED',
): SerializedScopeError {
  if (error instanceof ScopeError) return error.toJSON();
  if (error && typeof error === 'object') {
    const record = error as { code?: unknown; message?: unknown };
    if (isScopeErrorCode(record.code)) {
      return {
        code: record.code,
        message: typeof record.message === 'string' ? record.message : record.code,
      };
    }
    return {
      code: fallback,
      message: typeof record.message === 'string' ? record.message : String(error),
    };
  }
  return { code: fallback, message: String(error) };
}

export function scopeErrorCode(
  error: unknown,
  fallback: ScopeErrorCode = 'SCOPE_RELEASE_FAILED',
): ScopeErrorCode {
  return serializeScopeError(error, fallback).code;
}

export function isScopeErrorCode(value: unknown): value is ScopeErrorCode {
  return (
    value === 'CGROUP_UNAVAILABLE' ||
    value === 'DOCKER_PROXY_FAILED' ||
    value === 'SCOPE_NOT_FOUND' ||
    value === 'SCOPE_RELEASE_FAILED' ||
    value === 'SCOPE_RELEASING' ||
    value === 'INVALID_PAYLOAD'
  );
}
