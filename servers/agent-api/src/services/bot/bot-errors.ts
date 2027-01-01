import { GraphQLError } from 'graphql';

export const BOT_ERRORS = {
  notAuthenticated: 'Not authenticated',
  workspaceNotFound: 'workspace not found',
  workspaceReadOnly: 'global workspace is read-only',
  botNotFound: 'Bot not found',
  slugExists: 'Bot slug already exists',
  invalidSlug: 'invalid bot slug',
  invalidName: 'invalid bot name',
  invalidDescription: 'invalid bot description',
  invalidAvatar: 'invalid bot avatar',
  invalidSoul: 'invalid bot soul',
  projectRequiresBinding: 'project bot requires controller and working directory',
  workspaceHostedMustNotBind: 'workspace bot hosted runtime must not bind controller',
  workspaceControllerRequiresBinding: 'workspace bot requires controller and working directory',
  repoWriteConfirmRequired: 'REPO_WRITE_CONFIRMATION_REQUIRED',
  controllerNotFound: 'controller not found',
  workingDirectoryNotFound: 'working directory not found',
  modelNotFound: 'model not found',
  modelNotFoundCode: 'MODEL_NOT_FOUND',
  modelNotPriced: 'MODEL_NOT_PRICED',
  memoryNotFound: 'bot memory not found',
  workspaceMemoryUnsupportedForProject: 'workspace bot memory not supported for project bot',
  projectMemoryUnsupportedForWorkspace: 'project bot memory not supported for workspace bot',
  memoryVersionConflict: 'MEMORY_VERSION_CONFLICT',
  memoryContentTooLarge: 'memory content too large',
  memoryVersionNotFound: 'memory version not found',
  distillProposalExpired: 'distill proposal expired',
  distillProposalMismatch: 'distill proposal mismatch',
  controllerOffline: 'CONTROLLER_OFFLINE',
  cloudHostWakeInProgress: 'CLOUD_HOST_WAKE_IN_PROGRESS',
  cloudHostWakeFailed: 'CLOUD_HOST_WAKE_FAILED',
  workspaceReadOnlyCode: 'WORKSPACE_READ_ONLY',
  sessionEnded: 'session is ended',
  insufficientBalance: 'INSUFFICIENT_BALANCE',
  modelUnavailable: 'MODEL_UNAVAILABLE',
  botMemoryToolUnavailable: 'bot memory tool unavailable',
  sessionNotFound: 'Session not found',
} as const;

export const BOT_EXACT_WHITELIST: ReadonlySet<string> = new Set([
  ...Object.values(BOT_ERRORS),
  'workspace is not empty',
  'not found',
  'sha256_mismatch',
  'path out of bounds',
  'permission denied',
  'file too large',
  'invalid slug',
  'invalid file',
  'controller offline',
  'unsupported controller version',
]);

export const BOT_PREFIX_WHITELIST = [
  'invalid tool group: ',
  'harness not available: ',
] as const;

export const BOT_ERROR_CODE_SET: ReadonlySet<string> = new Set([
  BOT_ERRORS.repoWriteConfirmRequired,
  BOT_ERRORS.memoryVersionConflict,
  BOT_ERRORS.controllerOffline,
  BOT_ERRORS.cloudHostWakeInProgress,
  BOT_ERRORS.cloudHostWakeFailed,
  BOT_ERRORS.workspaceReadOnlyCode,
  BOT_ERRORS.insufficientBalance,
  BOT_ERRORS.modelUnavailable,
  BOT_ERRORS.modelNotFoundCode,
  BOT_ERRORS.modelNotPriced,
]);

export const PROJECT_MEMORY_NOTICE = (slug: string): string =>
  `已写入仓库 .zag/bots/${slug}/MEMORY.md，请视需要自行提交到 Git`;

export function createBotError(message: string, code?: string): GraphQLError {
  const effectiveCode = code ?? (BOT_ERROR_CODE_SET.has(message) ? message : undefined);
  return new GraphQLError(message, effectiveCode ? { extensions: { code: effectiveCode } } : undefined);
}

export function isWhitelistedBotError(message: string): boolean {
  if (BOT_EXACT_WHITELIST.has(message)) return true;
  return BOT_PREFIX_WHITELIST.some((prefix) => message.startsWith(prefix));
}

export function toBotGraphQLError(err: unknown): GraphQLError {
  if (err instanceof GraphQLError) {
    if (isWhitelistedBotError(err.message)) {
      return err;
    }
    return new GraphQLError('internal error');
  }
  const message = err instanceof Error ? err.message : '';
  if (isWhitelistedBotError(message)) {
    return createBotError(message);
  }
  return new GraphQLError('internal error');
}
