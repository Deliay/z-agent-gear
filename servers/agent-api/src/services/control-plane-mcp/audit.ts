import { logger as rootLogger } from '../../observability/logger.js';
import type { ControlPlaneAuth, ToolErrorCode } from './types.js';

const logger = rootLogger.child({ component: 'control-plane-mcp' });

/** 审计字段白名单（D23）：禁止 rawToken/Authorization/text/prompt/task/响应正文。 */
export interface ToolAuditFields {
  patId: string;
  userId: string;
  tenantId: string;
  toolName: string;
  workspaceId?: string;
  result: 'ok' | ToolErrorCode;
  durationMs: number;
}

function fields(
  auth: ControlPlaneAuth,
  toolName: string,
  result: ToolAuditFields['result'],
  durationMs: number,
  workspaceId?: string,
): ToolAuditFields {
  return {
    patId: auth.patId,
    userId: auth.userId,
    tenantId: auth.tenantId,
    toolName,
    ...(workspaceId ? { workspaceId } : {}),
    result,
    durationMs,
  };
}

/** 工具调用结果审计：成功 info；限流/越权 warn；其余异常 error。 */
export function auditToolResult(
  auth: ControlPlaneAuth,
  toolName: string,
  result: ToolAuditFields['result'],
  durationMs: number,
  workspaceId?: string,
): void {
  const payload = fields(auth, toolName, result, durationMs, workspaceId);
  if (result === 'ok') {
    logger.info(payload, 'control-plane tool call');
    return;
  }
  if (
    result === 'SCOPE_DENIED' ||
    result === 'WORKSPACE_NOT_FOUND' ||
    result === 'READ_ONLY_WORKSPACE' ||
    result === 'SESSION_NOT_FOUND' ||
    result === 'RESOURCE_NOT_FOUND' ||
    result === 'VALIDATION_ERROR'
  ) {
    logger.warn(payload, 'control-plane tool call rejected');
    return;
  }
  logger.error(payload, 'control-plane tool call failed');
}

/** 鉴权失败审计（不含令牌原文/哈希）。 */
export function auditAuthFailure(code: string, reason?: string): void {
  logger.warn({ code, ...(reason ? { reason } : {}) }, 'control-plane auth failed');
}

/** 限流命中审计（per-PAT，单条）。 */
export function auditRateLimited(auth: ControlPlaneAuth, retryAfterSeconds: number): void {
  logger.warn(
    {
      patId: auth.patId,
      userId: auth.userId,
      tenantId: auth.tenantId,
      result: 'RATE_LIMITED',
      retryAfterSeconds,
    },
    'control-plane rate limited',
  );
}
