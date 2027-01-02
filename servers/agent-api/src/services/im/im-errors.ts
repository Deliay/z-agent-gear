import { GraphQLError } from 'graphql';
import { logger as rootLogger } from '../../observability/logger.js';

const log = rootLogger.child({ component: 'im' });

/** GraphQL 错误白名单（逐字对齐 contracts/im-integration.graphql 头部）。 */
export const IM_ERRORS = {
  notAuthenticated: 'Not authenticated',
  workspaceNotFound: 'workspace not found',
  workspaceReadOnly: 'global workspace is read-only',
  adminRequired: 'IM_ADMIN_REQUIRED',
  connectionNotFound: 'Im connection not found',
  invalidConnectionMode: 'IM_INVALID_CONNECTION_MODE',
  invalidConfiguration: 'IM_INVALID_CONFIGURATION',
  credentialsRequired: 'im credentials required',
  credentialKeyInvalid: 'im credential key invalid',
  connectionNotEnabled: 'Im connection not enabled',
  connectivityTestFailed: 'IM_CONNECTIVITY_TEST_FAILED',
  linkCodeInvalid: 'IM_LINK_CODE_INVALID',
  bindingNotFound: 'IM_BINDING_NOT_FOUND',
  bindingConflict: 'IM_BINDING_CONFLICT',
  channelConflict: 'BOT_IM_CHANNEL_CONFLICT',
  botNotFound: 'Bot not found',
  wechatDmOnly: 'IM_WECHAT_DM_ONLY',
  publicChannelRedactionRequired: 'IM_PUBLIC_CHANNEL_REDACTION_REQUIRED',
  channelIdInvalid: 'IM_CHANNEL_ID_INVALID',
  workspaceAccessDenied: 'IM_WORKSPACE_ACCESS_DENIED',
  channelBindingNotFound: 'im channel binding not found',
  channelTestFailed: 'IM_CHANNEL_TEST_FAILED',
  qrAuthNotFound: 'IM_QR_AUTH_NOT_FOUND',
  qrAuthExpired: 'IM_QR_AUTH_EXPIRED',
  oauthNotSupported: 'IM_OAUTH_NOT_SUPPORTED',
  platformMismatch: 'IM_PLATFORM_MISMATCH',
  notSupported: 'IM_NOT_SUPPORTED',
} as const;

/** 内部脱敏原因码（日志 / 事件 lastErrorCode / Outbox lastError）。 */
export const IM_INTERNAL_REASONS = {
  IM_SIGNATURE_INVALID: 'IM_SIGNATURE_INVALID',
  IM_TIMESTAMP_OUT_OF_WINDOW: 'IM_TIMESTAMP_OUT_OF_WINDOW',
  IM_DECRYPT_FAILED: 'IM_DECRYPT_FAILED',
  IM_CONNECTION_NOT_FOUND: 'IM_CONNECTION_NOT_FOUND',
  IM_CONNECTION_DISABLED: 'IM_CONNECTION_DISABLED',
  IM_EVENT_DUPLICATE: 'IM_EVENT_DUPLICATE',
  IM_UNBOUND_USER: 'IM_UNBOUND_USER',
  IM_CHANNEL_NOT_BOUND: 'IM_CHANNEL_NOT_BOUND',
  IM_WORKSPACE_ACCESS_DENIED: 'IM_WORKSPACE_ACCESS_DENIED',
  IM_ACTION_TOKEN_INVALID: 'IM_ACTION_TOKEN_INVALID',
  IM_ACTION_TOKEN_EXPIRED: 'IM_ACTION_TOKEN_EXPIRED',
  IM_ACTION_BINDING_MISMATCH: 'IM_ACTION_BINDING_MISMATCH',
  IM_ACTION_WORKSPACE_MISMATCH: 'IM_ACTION_WORKSPACE_MISMATCH',
  IM_ACTION_INTERACTION_EXPIRED: 'IM_ACTION_INTERACTION_EXPIRED',
  IM_ACTION_ALREADY_HANDLED: 'IM_ACTION_ALREADY_HANDLED',
  IM_WORKFLOW_NODE_NOT_PENDING: 'IM_WORKFLOW_NODE_NOT_PENDING',
  IM_WORKFLOW_FIRST_NODE_NO_REJECT: 'IM_WORKFLOW_FIRST_NODE_NO_REJECT',
  IM_ACTION_REJECT_REASON_REQUIRED: 'IM_ACTION_REJECT_REASON_REQUIRED',
  IM_BOT_UNAVAILABLE: 'IM_BOT_UNAVAILABLE',
  IM_WORKSPACE_READ_ONLY: 'IM_WORKSPACE_READ_ONLY',
  IM_WORKFLOW_INSTANCE_UNAVAILABLE: 'IM_WORKFLOW_INSTANCE_UNAVAILABLE',
  IM_INBOUND_SENSITIVE_UNAVAILABLE: 'IM_INBOUND_SENSITIVE_UNAVAILABLE',
  IM_NEW_SESSION_MARKER_FAILED: 'IM_NEW_SESSION_MARKER_FAILED',
  IM_CONVERSATION_LOCK_BUSY: 'IM_CONVERSATION_LOCK_BUSY',
  IM_QR_AUTH_GENERATE_FAILED: 'IM_QR_AUTH_GENERATE_FAILED',
} as const;

const IM_ERROR_WHITELIST: ReadonlySet<string> = new Set([
  ...Object.values(IM_ERRORS),
  'internal error',
]);

export class ImError extends GraphQLError {
  readonly imCode?: string;

  constructor(message: string, code?: string) {
    super(message, code ? { extensions: { code } } : undefined);
    this.name = 'ImError';
    this.imCode = code ?? message;
  }
}

export function createImError(message: string, code?: string): ImError {
  return new ImError(message, code);
}

export function isImError(err: unknown): err is ImError {
  return err instanceof ImError;
}

export function imErrorMessage(err: unknown): string | null {
  if (err instanceof ImError) return err.message;
  if (err instanceof GraphQLError) return err.message;
  if (err instanceof Error) return err.message;
  return null;
}

/**
 * 将内部错误收敛为白名单 GraphQL 错误；未知错误记结构化日志并返回 internal error，
 * 绝不透出凭据/请求体/堆栈等敏感细节。
 */
export function toImGraphQLError(err: unknown, context: Record<string, unknown> = {}): GraphQLError {
  if (err instanceof GraphQLError) {
    if (IM_ERROR_WHITELIST.has(err.message)) return err;
    log.warn(
      { ...context, err: { type: err.name, message: err.message } },
      'im error collapsed to internal error',
    );
    return new GraphQLError('internal error');
  }
  if (err instanceof Error && IM_ERROR_WHITELIST.has(err.message)) {
    return new GraphQLError(err.message);
  }
  log.error({ ...context, err }, 'unexpected im error');
  return new GraphQLError('internal error');
}
