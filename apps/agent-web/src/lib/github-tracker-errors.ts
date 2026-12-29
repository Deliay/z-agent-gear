import type { GitHubTrackerErrorCode } from '../graphql/generated/schema'

/** GitHub Tracker 错误码中文文案（PRD 功能点 4 / 提案 §3.2.1 / §5.5 降级矩阵）。 */
export const GITHUB_TRACKER_ERROR_MESSAGES: Record<GitHubTrackerErrorCode, string> = {
  GITHUB_VALIDATION_ERROR: '请求参数有误，请检查筛选条件后重试',
  GITHUB_REPO_NOT_AUTHORIZED: '仓库未授权或不存在',
  GITHUB_NOT_BOUND: '尚未绑定 GitHub 账号，请先前往设置完成绑定',
  GITHUB_SCOPE_INSUFFICIENT:
    'GitHub 授权权限不足，需要补充 Issues、Pull Requests、Checks 与 Actions 的读取权限',
  GITHUB_RATE_LIMITED: 'GitHub 请求过于频繁，请稍后重试',
  GITHUB_ISSUE_NOT_FOUND: 'Issue 不存在或不可见',
  GITHUB_PR_NOT_FOUND: 'PR 不存在或不可见',
  GITHUB_GH_UNAVAILABLE: '本地只读来源不可用，请检查控制器在线状态、工作目录或 gh 登录状态',
  GITHUB_UPSTREAM_ERROR: 'GitHub 请求失败，请稍后重试',
  GITHUB_ISSUE_CONTEXT_QUEUE_FAILED: 'Issue 上下文未成功加入队列，可在会话中手动重试或重新发送',
  GITHUB_FEEDBACK_EMPTY: '请至少选择一项反馈或填写补充说明',
  GITHUB_FEEDBACK_STALE: '所选反馈已更新或已解决，请刷新后重新选择',
  PR_SESSION_MISMATCH: '目标会话与当前 PR 不匹配',
  CONTROLLER_UNAVAILABLE: '控制器暂不可用，请稍后重试',
  SESSION_NOT_WRITABLE: '当前会话或工作区只读，无法回传反馈',
}

const UNKNOWN_MESSAGE = '操作失败，请稍后重试'

/** 无 extensions.code 的既有服务端逐字错误文案白名单映射（遮蔽未知英文内部文案）。 */
const RAW_MESSAGE_MAP: Record<string, string> = {
  'queue is full': '待发队列已满（最多 20 条），请先清理队列',
  QUEUE_FULL: '待发队列已满（最多 20 条），请先清理队列',
  'session is ended': '会话已结束或只读，无法回传反馈',
  'Session not found': '会话不存在或无权访问',
  'steer_timeout': '纠偏中断超时，该条已保留在队首，将随本轮结束优先发送',
  'Working directory not found': '工作目录不存在或不可见',
  'Not authenticated': '登录状态已失效，请重新登录',
  'revert in progress': '当前会话正在回滚，请稍候再试',
}

export interface GitHubTrackerErrorInfo {
  code: string | null
  message: string
  managementUrl?: string
  retryAfterSeconds?: number
  /** 无码既有错误对应的原始消息（仅用于内部判断，不直接展示）。 */
  rawMessage?: string
}

interface ErrorExtensionsLike {
  code?: unknown
  managementUrl?: unknown
  retryAfterSeconds?: unknown
}

interface GraphQLErrorLike {
  message?: unknown
  extensions?: ErrorExtensionsLike
}

function readExtensions(error: unknown): ErrorExtensionsLike | null {
  if (!error || typeof error !== 'object') return null
  const candidate = error as {
    extensions?: unknown
    graphQLErrors?: unknown
    cause?: unknown
  }
  if (Array.isArray(candidate.graphQLErrors) && candidate.graphQLErrors.length > 0) {
    const first = candidate.graphQLErrors[0] as GraphQLErrorLike | undefined
    if (first?.extensions && typeof first.extensions === 'object') return first.extensions
  }
  if (candidate.extensions && typeof candidate.extensions === 'object') {
    return candidate.extensions as ErrorExtensionsLike
  }
  if (candidate.cause) {
    const nested = readExtensions(candidate.cause)
    if (nested) return nested
  }
  return null
}

function readMessage(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null
  const candidate = error as { graphQLErrors?: unknown; message?: unknown }
  if (Array.isArray(candidate.graphQLErrors) && candidate.graphQLErrors.length > 0) {
    const first = candidate.graphQLErrors[0] as GraphQLErrorLike | undefined
    if (typeof first?.message === 'string') return first.message
  }
  if (typeof candidate.message === 'string') return candidate.message
  return null
}

function normalizeRetryAfter(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed)
  }
  return undefined
}

export function isGitHubTrackerErrorCode(value: unknown): value is GitHubTrackerErrorCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(GITHUB_TRACKER_ERROR_MESSAGES, value)
}

/** 按错误码生成带 limit 信息的中文文案。 */
export function githubTrackerErrorMessage(
  code: GitHubTrackerErrorCode | string | null | undefined,
  options: { retryAfterSeconds?: number; rawMessage?: string | null } = {},
): string {
  if (code === 'GITHUB_RATE_LIMITED') {
    const seconds = normalizeRetryAfter(options.retryAfterSeconds)
    if (seconds != null) {
      return `${GITHUB_TRACKER_ERROR_MESSAGES.GITHUB_RATE_LIMITED}（约 ${seconds} 秒后可重试）`
    }
    return GITHUB_TRACKER_ERROR_MESSAGES.GITHUB_RATE_LIMITED
  }
  if (isGitHubTrackerErrorCode(code)) return GITHUB_TRACKER_ERROR_MESSAGES[code]
  if (code && Object.prototype.hasOwnProperty.call(RAW_MESSAGE_MAP, code)) return RAW_MESSAGE_MAP[code]
  if (typeof options.rawMessage === 'string' && Object.prototype.hasOwnProperty.call(RAW_MESSAGE_MAP, options.rawMessage)) {
    return RAW_MESSAGE_MAP[options.rawMessage]
  }
  return UNKNOWN_MESSAGE
}

/** 从 Apollo/GraphQL 错误中提取统一错误信息（不泄露上游原始响应体/token）。 */
export function extractGitHubTrackerError(error: unknown): GitHubTrackerErrorInfo {
  const extensions = readExtensions(error)
  const rawCode = typeof extensions?.code === 'string' ? extensions.code : null
  const managementUrl =
    typeof extensions?.managementUrl === 'string' && extensions.managementUrl.trim() !== ''
      ? extensions.managementUrl
      : undefined
  const retryAfterSeconds = normalizeRetryAfter(extensions?.retryAfterSeconds)
  const rawMessage = readMessage(error)
  const message = githubTrackerErrorMessage(rawCode, { retryAfterSeconds, rawMessage })
  return {
    code: rawCode && isGitHubTrackerErrorCode(rawCode) ? rawCode : rawCode,
    message,
    managementUrl,
    retryAfterSeconds,
    rawMessage: rawMessage ?? undefined,
  }
}

/**
 * 权限不足时 managementUrl 兜底：优先使用服务端 extensions.managementUrl，
 * 缺失时从既有 githubAccounts 安装信息取任一 managementUrl。
 */
export function resolveGitHubManagementUrl(
  info: Pick<GitHubTrackerErrorInfo, 'managementUrl' | 'code'>,
  accounts?: ReadonlyArray<{
    installations?: ReadonlyArray<{ managementUrl?: string | null }> | null
  }> | null,
): string | undefined {
  if (info.managementUrl) return info.managementUrl
  if (!accounts) return undefined
  for (const account of accounts) {
    for (const installation of account.installations ?? []) {
      if (installation.managementUrl) return installation.managementUrl
    }
  }
  return undefined
}
