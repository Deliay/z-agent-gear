import { GraphQLError } from 'graphql';
import { WORKSPACE_READ_ONLY_MESSAGE } from '../workspace-context.js';

/** 技术提案 §3.4 错误码总表（逐字）。 */
export const AUTOMATION_ERROR_CODES = {
  workspaceReadOnly: 'WORKSPACE_READ_ONLY',
  triggerNotFound: 'AUTOMATION_TRIGGER_NOT_FOUND',
  invalidCron: 'AUTOMATION_INVALID_CRON',
  invalidTimezone: 'AUTOMATION_INVALID_TIMEZONE',
  cronIntervalTooShort: 'AUTOMATION_CRON_INTERVAL_TOO_SHORT',
  invalidHeaderName: 'AUTOMATION_INVALID_HEADER_NAME',
  invalidTemplate: 'AUTOMATION_INVALID_TEMPLATE',
  invalidTargetConfig: 'AUTOMATION_INVALID_TARGET_CONFIG',
  webhookOnly: 'AUTOMATION_WEBHOOK_ONLY',
  actorPermissionDenied: 'AUTOMATION_ACTOR_PERMISSION_DENIED',
  controllerOffline: 'TARGET_CONTROLLER_OFFLINE',
  targetResourceNotFound: 'TARGET_RESOURCE_NOT_FOUND',
  botRuntimeUnavailable: 'BOT_RUNTIME_UNAVAILABLE',
  webhookInvalidJson: 'WEBHOOK_INVALID_JSON',
  dispatchFailed: 'AUTOMATION_DISPATCH_FAILED',
} as const;

export type AutomationErrorCode =
  (typeof AUTOMATION_ERROR_CODES)[keyof typeof AUTOMATION_ERROR_CODES];

export const AUTOMATION_ERROR_MESSAGES: Record<AutomationErrorCode, string> = {
  WORKSPACE_READ_ONLY: WORKSPACE_READ_ONLY_MESSAGE,
  AUTOMATION_TRIGGER_NOT_FOUND: 'automation trigger not found',
  AUTOMATION_INVALID_CRON: 'invalid cron expression',
  AUTOMATION_INVALID_TIMEZONE: 'invalid timezone',
  AUTOMATION_CRON_INTERVAL_TOO_SHORT: 'cron interval must be at least 5 minutes',
  AUTOMATION_INVALID_HEADER_NAME: 'invalid signature header name',
  AUTOMATION_INVALID_TEMPLATE: 'invalid template',
  AUTOMATION_INVALID_TARGET_CONFIG: 'invalid target config',
  AUTOMATION_WEBHOOK_ONLY: 'only webhook triggers support secret rotation',
  AUTOMATION_ACTOR_PERMISSION_DENIED: '创建者已失去自动化执行权限',
  TARGET_CONTROLLER_OFFLINE: '目标控制器离线或已删除',
  TARGET_RESOURCE_NOT_FOUND: '目标资源不存在或已失效',
  BOT_RUNTIME_UNAVAILABLE: '常驻 Bot 运行时不可用',
  WEBHOOK_INVALID_JSON: 'Webhook 请求体 JSON 非法',
  AUTOMATION_DISPATCH_FAILED: '自动化目标派发失败',
};

export class AutomationError extends Error {
  readonly code: AutomationErrorCode;

  constructor(code: AutomationErrorCode, message?: string) {
    super(message ?? AUTOMATION_ERROR_MESSAGES[code]);
    this.name = 'AutomationError';
    this.code = code;
  }
}

/**
 * 将服务层错误转换为 GraphQLError：
 * - `AutomationError` 透传 code + message；
 * - `workspace-scope` / `assertWorkspaceWritable` 抛出的普通 `Error('global workspace is read-only')`
 *   显式转换为 `WORKSPACE_READ_ONLY`（防止 GraphQL-Yoga 掩蔽为 Unexpected error）。
 */
export function toGraphQLError(err: unknown): GraphQLError {
  if (err instanceof GraphQLError) return err;
  if (err instanceof AutomationError) {
    return new GraphQLError(err.message, { extensions: { code: err.code } });
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message === WORKSPACE_READ_ONLY_MESSAGE) {
    return new GraphQLError(WORKSPACE_READ_ONLY_MESSAGE, {
      extensions: { code: AUTOMATION_ERROR_CODES.workspaceReadOnly },
    });
  }
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && code in AUTOMATION_ERROR_MESSAGES) {
    return new GraphQLError(message, { extensions: { code } });
  }
  return new GraphQLError('internal error');
}
