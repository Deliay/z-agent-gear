import type {
  RepoIssueDetailQuery,
  RepoIssuesQuery,
  RepoPullRequestsQuery,
} from '../graphql/generated/operations'
import type {
  GitHubTrackerSource,
  RepoCheckConclusion,
  RepoCheckStatus,
  RepoIssueState,
  RepoListState,
  RepoPullRequestState,
  SessionReadOnlyReason,
} from '../graphql/generated/schema'

export type RepoIssueDetailData = RepoIssueDetailQuery['repoIssueDetail']
export type RepoIssueSummaryData = RepoIssueDetailData['issue']
export type RepoIssueCommentData = RepoIssueDetailData['comments'][number]
export type RepoIssueConnectionData = RepoIssuesQuery['repoIssues']
export type RepoPullRequestSummaryData = NonNullable<RepoPullRequestsQuery['repoPullRequests']>['items'][number]
export type RepoPullRequestConnectionData = RepoPullRequestsQuery['repoPullRequests']
export type RepoPullRequestDetailData = NonNullable<
  import('../graphql/generated/operations').RepoPullRequestDetailQuery['repoPullRequestDetail']
>
export type RepoCheckRunData = RepoPullRequestDetailData['checkRuns'][number]
export type RepoReviewThreadData = RepoPullRequestDetailData['reviewThreads'][number]
export type RepoReviewCommentData = RepoReviewThreadData['comments'][number]

export type TrackerBadgeVariant = 'success' | 'warning' | 'info' | 'destructive' | 'neutral'

export interface TrackerVisual {
  label: string
  variant: TrackerBadgeVariant
}

export const TRACKER_SOURCE_LABELS: Record<GitHubTrackerSource, string> = {
  GITHUB_APP: '平台 GitHub 授权',
  GH_CLI: '本地只读来源',
}

export function sourceLabel(source: GitHubTrackerSource | null | undefined): string {
  if (!source) return '未知来源'
  return TRACKER_SOURCE_LABELS[source] ?? '未知来源'
}

export function issueStateVisual(state: RepoIssueState): TrackerVisual {
  return state === 'OPEN'
    ? { label: 'Open', variant: 'success' }
    : { label: 'Closed', variant: 'neutral' }
}

export function pullRequestStateVisual(state: RepoPullRequestState, _draft?: boolean): TrackerVisual {
  if (state === 'MERGED') return { label: '已合并', variant: 'info' }
  if (state === 'CLOSED') return { label: 'Closed', variant: 'neutral' }
  // 状态徽标只表达 Open/Closed/已合并；草稿由独立「草稿」徽标标注，避免重复徽标
  return { label: 'Open', variant: 'success' }
}

export function checkStatusLabel(status: RepoCheckStatus): string {
  if (status === 'QUEUED') return '排队中'
  if (status === 'IN_PROGRESS') return '进行中'
  return '已完成'
}

export function checkConclusionLabel(conclusion: RepoCheckConclusion | null | undefined): string | null {
  switch (conclusion) {
    case 'SUCCESS':
      return '成功'
    case 'FAILURE':
      return '失败'
    case 'NEUTRAL':
      return '中性'
    case 'CANCELLED':
      return '已取消'
    case 'SKIPPED':
      return '跳过'
    case 'TIMED_OUT':
      return '超时'
    case 'ACTION_REQUIRED':
      return '需处理'
    case 'STALE':
      return '已过期'
    case 'STARTUP_FAILURE':
      return '启动失败'
    default:
      return null
  }
}

export const FAILURE_CHECK_CONCLUSIONS: ReadonlySet<RepoCheckConclusion> = new Set([
  'FAILURE',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'CANCELLED',
  'STARTUP_FAILURE',
])

export function isFailureConclusion(conclusion: RepoCheckConclusion | null | undefined): boolean {
  return conclusion != null && FAILURE_CHECK_CONCLUSIONS.has(conclusion)
}

export function isSelectableCheckRun(checkRun: Pick<RepoCheckRunData, 'status' | 'conclusion'>): boolean {
  return checkRun.status === 'COMPLETED' && isFailureConclusion(checkRun.conclusion)
}

export function isSelectableReviewThread(thread: Pick<RepoReviewThreadData, 'isResolved'>): boolean {
  return thread.isResolved === false
}

export function checkRunVisual(checkRun: Pick<RepoCheckRunData, 'status' | 'conclusion'>): TrackerVisual {
  if (checkRun.status === 'QUEUED') return { label: '排队中', variant: 'neutral' }
  if (checkRun.status === 'IN_PROGRESS') return { label: '进行中', variant: 'info' }
  if (checkRun.conclusion === 'SUCCESS') return { label: '成功', variant: 'success' }
  if (isFailureConclusion(checkRun.conclusion)) {
    return { label: checkConclusionLabel(checkRun.conclusion) ?? '失败', variant: 'destructive' }
  }
  if (checkRun.conclusion === 'NEUTRAL' || checkRun.conclusion === 'SKIPPED' || checkRun.conclusion === 'STALE') {
    return { label: checkConclusionLabel(checkRun.conclusion) ?? '其他', variant: 'neutral' }
  }
  return { label: '已完成', variant: 'neutral' }
}

export interface PrFeedbackSelection {
  checkRunIds: string[]
  reviewThreadIds: string[]
}

export const EMPTY_PR_FEEDBACK_SELECTION: PrFeedbackSelection = {
  checkRunIds: [],
  reviewThreadIds: [],
}

export const PR_FEEDBACK_MAX_INSTRUCTION_LENGTH = 2000

export function toggleFeedbackSelection(
  selection: PrFeedbackSelection,
  kind: 'checkRun' | 'reviewThread',
  id: string,
  checked: boolean,
): PrFeedbackSelection {
  const key = kind === 'checkRun' ? 'checkRunIds' : 'reviewThreadIds'
  const current = selection[key]
  const next = checked
    ? current.includes(id)
      ? current
      : [...current, id]
    : current.filter((item) => item !== id)
  return { ...selection, [key]: next }
}

export interface ReconcileSelectionResult {
  selection: PrFeedbackSelection
  removedCheckRunIds: string[]
  removedReviewThreadIds: string[]
  removedCount: number
}

function uniqueIds(ids: ReadonlyArray<string>): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of ids) {
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

/** 刷新后保留仍存在且可回传的勾选；失效项自动取消并返回移除清单。 */
export function reconcileSelection(
  detail: Pick<RepoPullRequestDetailData, 'checkRuns' | 'reviewThreads'> | null | undefined,
  selection: PrFeedbackSelection,
): ReconcileSelectionResult {
  const selectableCheckIds = new Set(
    (detail?.checkRuns ?? []).filter((run) => isSelectableCheckRun(run)).map((run) => run.id),
  )
  const selectableThreadIds = new Set(
    (detail?.reviewThreads ?? []).filter((thread) => isSelectableReviewThread(thread)).map((thread) => thread.id),
  )

  const nextCheckRunIds: string[] = []
  const removedCheckRunIds: string[] = []
  for (const id of uniqueIds(selection.checkRunIds)) {
    if (selectableCheckIds.has(id)) nextCheckRunIds.push(id)
    else removedCheckRunIds.push(id)
  }

  const nextReviewThreadIds: string[] = []
  const removedReviewThreadIds: string[] = []
  for (const id of uniqueIds(selection.reviewThreadIds)) {
    if (selectableThreadIds.has(id)) nextReviewThreadIds.push(id)
    else removedReviewThreadIds.push(id)
  }

  return {
    selection: { checkRunIds: nextCheckRunIds, reviewThreadIds: nextReviewThreadIds },
    removedCheckRunIds,
    removedReviewThreadIds,
    removedCount: removedCheckRunIds.length + removedReviewThreadIds.length,
  }
}

export interface CiSummary {
  total: number
  passed: number
  failed: number
  inProgress: number
  other: number
}

export function computeCiSummary(
  checkRuns: ReadonlyArray<Pick<RepoCheckRunData, 'status' | 'conclusion'>> | null | undefined,
): CiSummary {
  const summary: CiSummary = { total: 0, passed: 0, failed: 0, inProgress: 0, other: 0 }
  for (const run of checkRuns ?? []) {
    summary.total += 1
    if (run.status === 'QUEUED' || run.status === 'IN_PROGRESS') {
      summary.inProgress += 1
    } else if (run.conclusion === 'SUCCESS') {
      summary.passed += 1
    } else if (isFailureConclusion(run.conclusion)) {
      summary.failed += 1
    } else {
      summary.other += 1
    }
  }
  return summary
}

export function formatCiSummary(
  checkRuns: ReadonlyArray<Pick<RepoCheckRunData, 'status' | 'conclusion'>> | null | undefined,
): string {
  const summary = computeCiSummary(checkRuns)
  if (summary.total === 0) return '暂无检查项'
  const base = `CI：${summary.passed} 通过 · ${summary.failed} 失败 · ${summary.inProgress} 进行中`
  return summary.other > 0 ? `${base} · ${summary.other} 其他` : base
}

export function countUnresolvedReviewThreads(
  threads: ReadonlyArray<Pick<RepoReviewThreadData, 'isResolved'>> | null | undefined,
): number {
  return (threads ?? []).filter((thread) => thread.isResolved === false).length
}

export interface GitHubTrackerSearchParams {
  controllerId: string | null
  workingDirectoryId: string | null
  tab: 'issues' | 'pulls'
  repo: string | null
  state: RepoListState
  labels: string[]
}

const VALID_STATES: ReadonlySet<string> = new Set(['OPEN', 'CLOSED', 'ALL'])

/** 解析 `/github` 深链查询参数：controllerId/workingDirectoryId 必须成对，非法值安全回退。 */
export function parseGitHubTrackerSearchParams(
  input: string | URLSearchParams | Readonly<Record<string, string | string[] | null | undefined>>,
): GitHubTrackerSearchParams {
  const params =
    typeof input === 'string'
      ? new URLSearchParams(input.startsWith('?') ? input.slice(1) : input)
      : input instanceof URLSearchParams
        ? input
        : new URLSearchParams(
            Object.entries(input).flatMap(([key, value]) => {
              if (value == null) return []
              return Array.isArray(value) ? value.map((entry) => [key, entry]) : [[key, value]]
            }),
          )

  const rawControllerId = params.get('controllerId')?.trim() || null
  const rawWorkingDirectoryId = params.get('workingDirectoryId')?.trim() || null
  const hasContextPair = Boolean(rawControllerId && rawWorkingDirectoryId)
  const tab = params.get('tab') === 'pulls' ? 'pulls' : 'issues'
  const rawRepo = params.get('repo')?.trim() || null
  const repo = rawRepo && /^[^/\s]+\/[^/\s]+$/.test(rawRepo) ? rawRepo : null
  const rawState = params.get('state')
  const state: RepoListState = rawState && VALID_STATES.has(rawState) ? (rawState as RepoListState) : 'OPEN'

  const labelEntries = [...params.getAll('labels'), ...params.getAll('label')]
    .flatMap((entry) => entry.split(','))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry.length <= 50)
  const labels = [...new Set(labelEntries)].slice(0, 10)

  return {
    controllerId: hasContextPair ? rawControllerId : null,
    workingDirectoryId: hasContextPair ? rawWorkingDirectoryId : null,
    tab,
    repo,
    state,
    labels,
  }
}

/** 序列化 `/github` 深链查询参数（稳定顺序，默认值也显式输出便于分享与刷新恢复）。 */
export function serializeGitHubTrackerSearchParams(input: GitHubTrackerSearchParams): string {
  const params = new URLSearchParams()
  if (input.controllerId && input.workingDirectoryId) {
    params.set('controllerId', input.controllerId)
    params.set('workingDirectoryId', input.workingDirectoryId)
  }
  if (input.repo) params.set('repo', input.repo)
  params.set('tab', input.tab)
  params.set('state', input.state)
  if (input.labels.length > 0) params.set('labels', input.labels.join(','))
  return params.toString()
}

/** 从 GitHub PR URL 解析 owner/repo（仅 github.com，失败返回 null）。 */
export function parseRepoFullNameFromPullRequestUrl(url: string | null | undefined): string | null {
  if (!url) return null
  const match = /^https?:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/\d+(?:[/?#]|$)/i.exec(url.trim())
  return match ? match[1] : null
}

export function prTargetSessionStatusLabel(status: string): string {
  switch (status) {
    case 'creating':
      return '创建中'
    case 'connecting':
      return '连接中'
    case 'idling':
      return '空闲'
    case 'running':
      return '运行中'
    case 'authRequired':
      return '等待认证'
    case 'disconnected':
      return '已断开'
    case 'ended':
      return '已结束'
    default:
      return '未知状态'
  }
}

/** 反馈补充说明草稿 key：按会话 + 仓库 + PR 号隔离，同会话换 PR/仓库不串草稿。 */
export function prFeedbackDraftKey(input: {
  sessionId?: string | null
  repoFullName: string
  pullRequestNumber: number
}): string {
  const repo = input.repoFullName.toLowerCase()
  if (input.sessionId) {
    return `zag:github-pr-feedback-draft:session:${input.sessionId}:repo:${repo}:pr:${input.pullRequestNumber}`
  }
  return `zag:github-pr-feedback-draft:repo:${repo}:pr:${input.pullRequestNumber}`
}

const READ_ONLY_REASON_MESSAGES: Record<SessionReadOnlyReason, string> = {
  WORKSPACE_MISSING: '工作目录已不存在，会话仅供只读回看',
  CONTROLLER_MISSING: '控制器已不存在，会话仅供只读回看',
  CLOUD_HOST_DESTROYED: '云容器已销毁，会话仅供只读回看',
  WORKGROUP_MEMBER_DESTROYED: '角色已销毁，会话仅供只读回看',
  WORKGROUP_MEMBER_FAILED: '会话已中断，仅供只读回看（可先恢复会话）',
  WORKGROUP_ARCHIVED: '工作组已归档，会话仅供只读回看',
}

/** 统一派生 PR 反馈禁用原因中文文案（可写返回 null）。 */
export function resolvePrFeedbackReadOnlyReason(input: {
  sessionStatus?: string | null
  readOnlyReason?: SessionReadOnlyReason | null
  workspaceReadOnly?: boolean
}): string | null {
  if (input.sessionStatus === 'ended') return '会话已结束，仅供只读回看'
  if (input.readOnlyReason) return READ_ONLY_REASON_MESSAGES[input.readOnlyReason]
  if (input.workspaceReadOnly) return '当前工作区只读，无法回传反馈'
  return null
}

export interface PrTargetSession {
  id: string
  title: string | null
  status: string
  controllerId: string | null
  controllerName: string | null
  workingDirectoryId: string | null
  worktreeBranch: string | null
  archived: boolean
  readOnlyReason: SessionReadOnlyReason | null
}

/**
 * 候选目标会话：限定同一控制器 + 同一工作目录下活跃、未归档且可写的会话。
 * 缺少任一上下文维度（如全局 /github 入口）时不返回不受限候选，避免跨工作目录/控制器回传。
 */
export function filterPrTargetSessions(
  sessions: ReadonlyArray<PrTargetSession>,
  context: { workingDirectoryId?: string | null; controllerId?: string | null },
): PrTargetSession[] {
  if (!context.controllerId || !context.workingDirectoryId) return []
  return sessions.filter((session) => {
    if (session.archived || session.status === 'ended' || session.readOnlyReason) return false
    return (
      session.controllerId === context.controllerId &&
      session.workingDirectoryId === context.workingDirectoryId
    )
  })
}

/** 默认选中分支与 PR 源分支一致的会话；无匹配时返回首个候选。 */
export function selectDefaultTargetSession(
  sessions: ReadonlyArray<PrTargetSession>,
  headBranch: string | null | undefined,
): PrTargetSession | null {
  if (sessions.length === 0) return null
  if (headBranch) {
    const matched = sessions.find((session) => session.worktreeBranch === headBranch)
    if (matched) return matched
  }
  return sessions[0] ?? null
}

/** 数据获取时间展示（ISO 字符串安全回退）。 */
export function formatFetchedAt(value: string | null | undefined): string {
  if (!value) return '时间未知'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date)
  } catch {
    return date.toISOString()
  }
}

export function formatTrackerErrorTime(iso: string | null | undefined): string {
  return formatFetchedAt(iso)
}
