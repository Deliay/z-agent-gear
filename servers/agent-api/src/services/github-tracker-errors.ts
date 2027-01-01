import { GraphQLError } from 'graphql';
import type { GitHubTrackerErrorCodeValue } from './github-tracker-types.js';

export type GitHubTrackerErrorCode = GitHubTrackerErrorCodeValue;

/** 安全错误文案（不包含 GitHub 响应体/请求头/token/gh stderr/内部路径）。 */
export const GITHUB_TRACKER_ERROR_MESSAGES: Record<GitHubTrackerErrorCode, string> = {
  GITHUB_VALIDATION_ERROR: 'invalid input',
  GITHUB_REPO_NOT_AUTHORIZED: 'repository is not authorized',
  GITHUB_NOT_BOUND: 'github is not bound',
  GITHUB_SCOPE_INSUFFICIENT: 'github scope insufficient',
  GITHUB_RATE_LIMITED: 'github rate limited',
  GITHUB_ISSUE_NOT_FOUND: 'issue not found',
  GITHUB_PR_NOT_FOUND: 'pull request not found',
  GITHUB_GH_UNAVAILABLE: 'github cli unavailable',
  GITHUB_UPSTREAM_ERROR: 'github upstream error',
  GITHUB_ISSUE_CONTEXT_QUEUE_FAILED: 'issue context enqueue failed',
  GITHUB_FEEDBACK_EMPTY: 'no feedback selected',
  GITHUB_FEEDBACK_STALE: 'selected feedback is stale',
  PR_SESSION_MISMATCH: 'pull request does not match session',
  CONTROLLER_UNAVAILABLE: 'controller unavailable',
  SESSION_NOT_WRITABLE: 'session is not writable',
};

export class GitHubTrackerError extends Error {
  public readonly code: GitHubTrackerErrorCode;
  public readonly managementUrl?: string;
  public readonly retryAfterSeconds?: number;

  constructor(
    code: GitHubTrackerErrorCode,
    message?: string,
    options?: { managementUrl?: string; retryAfterSeconds?: number },
  ) {
    super(message ?? GITHUB_TRACKER_ERROR_MESSAGES[code]);
    this.name = 'GitHubTrackerError';
    this.code = code;
    if (options?.managementUrl) this.managementUrl = options.managementUrl;
    if (typeof options?.retryAfterSeconds === 'number') {
      this.retryAfterSeconds = Math.max(0, Math.floor(options.retryAfterSeconds));
    }
  }
}

export function isGitHubTrackerError(err: unknown): err is GitHubTrackerError {
  return err instanceof GitHubTrackerError;
}

export function toGitHubTrackerGraphQLError(err: GitHubTrackerError): GraphQLError {
  const extensions: Record<string, unknown> = { code: err.code };
  if (err.managementUrl) extensions.managementUrl = err.managementUrl;
  if (typeof err.retryAfterSeconds === 'number') {
    extensions.retryAfterSeconds = err.retryAfterSeconds;
  }
  return new GraphQLError(err.message, { extensions });
}

export type HttpErrorContext = 'repo' | 'issue' | 'pr' | 'generic';

function parseRetryAfterSeconds(headers: Headers | Record<string, string | string[] | undefined>): number | undefined {
  const get = (name: string): string | undefined => {
    if (headers instanceof Headers) return headers.get(name) ?? undefined;
    const found = headers[name] ?? headers[name.toLowerCase()];
    if (Array.isArray(found)) return found[0];
    return found;
  };
  const retryAfter = get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, Math.ceil(seconds));
    const date = Date.parse(retryAfter);
    if (!Number.isNaN(date)) return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  }
  const reset = get('x-ratelimit-reset');
  if (reset) {
    const resetEpochSeconds = Number(reset);
    if (Number.isFinite(resetEpochSeconds)) {
      return Math.max(0, Math.ceil(resetEpochSeconds - Date.now() / 1000));
    }
  }
  return undefined;
}

function headerValue(
  headers: Headers | Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const found = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(found)) return found[0];
  return found;
}

export function normalizeGitHubHttpError(input: {
  status: number;
  headers?: Headers | Record<string, string | string[] | undefined>;
  context?: HttpErrorContext;
  rateLimitedHint?: boolean;
  permissionHint?: boolean;
  notFoundHint?: boolean;
  managementUrl?: string;
}): GitHubTrackerError {
  const { status, context = 'generic', managementUrl } = input;
  const headers = input.headers ?? {};
  const remaining = headerValue(headers, 'x-ratelimit-remaining');
  const rateLimited =
    status === 429 ||
    (status === 403 && remaining === '0') ||
    input.rateLimitedHint === true;
  if (rateLimited) {
    return new GitHubTrackerError('GITHUB_RATE_LIMITED', undefined, {
      retryAfterSeconds: parseRetryAfterSeconds(headers),
    });
  }
  if (status === 403 || status === 422 || input.permissionHint === true) {
    return new GitHubTrackerError('GITHUB_SCOPE_INSUFFICIENT', undefined, { managementUrl });
  }
  if (status === 404 || input.notFoundHint === true) {
    if (context === 'issue') return new GitHubTrackerError('GITHUB_ISSUE_NOT_FOUND');
    if (context === 'pr') return new GitHubTrackerError('GITHUB_PR_NOT_FOUND');
    return new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');
  }
  return new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
}

export function mapGhResultCode(
  code: unknown,
  context:
    | 'issue_list'
    | 'issue_detail'
    | 'pr_list'
    | 'pr_detail'
    | 'check_log'
    | 'label_list'
    | 'generic' = 'generic',
  retryAfterSeconds?: unknown,
): GitHubTrackerError {
  const normalized = typeof code === 'string' ? code : '';
  const retry = typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds)
    ? Math.max(0, Math.floor(retryAfterSeconds))
    : undefined;
  switch (normalized) {
    case 'GH_UNAVAILABLE':
      return new GitHubTrackerError('GITHUB_GH_UNAVAILABLE');
    case 'GH_SCOPE_INSUFFICIENT':
      return new GitHubTrackerError('GITHUB_SCOPE_INSUFFICIENT');
    case 'GH_RATE_LIMITED':
      return new GitHubTrackerError('GITHUB_RATE_LIMITED', undefined, {
        ...(retry !== undefined ? { retryAfterSeconds: retry } : {}),
      });
    case 'GH_NOT_FOUND':
      if (context === 'issue_detail') return new GitHubTrackerError('GITHUB_ISSUE_NOT_FOUND');
      if (context === 'pr_detail') return new GitHubTrackerError('GITHUB_PR_NOT_FOUND');
      return new GitHubTrackerError('GITHUB_REPO_NOT_AUTHORIZED');
    case 'INVALID_PAYLOAD':
      return new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
    default:
      return new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
  }
}

export function safeGhFailureMessage(code: string): string {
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
