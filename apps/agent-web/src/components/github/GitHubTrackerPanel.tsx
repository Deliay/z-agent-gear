import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import {
  ExternalLink,
  ListChecks,
  Loader2,
  RefreshCw,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { SegmentedControl } from '@/components/ui/segmented-control'
import GitHubIssueDetail from './GitHubIssueDetail'
import GitHubLabelSelector from './GitHubLabelSelector'
import GitHubPullRequestDetail from './GitHubPullRequestDetail'
import PrFeedbackSelector from './PrFeedbackSelector'
import { useIsMobile } from '@/hooks/useIsMobile'
import {
  DISPATCH_PR_FEEDBACK_TO_SESSION,
  PR_FEEDBACK_TARGET_SESSIONS,
  REPO_ISSUES,
  REPO_ISSUE_DETAIL,
  REPO_LABELS,
  REPO_PULL_REQUESTS,
  REPO_PULL_REQUEST_DETAIL,
} from '@/graphql/github-tracker'
import type {
  DispatchPrFeedbackToSessionMutation,
  DispatchPrFeedbackToSessionMutationVariables,
  PrFeedbackTargetSessionsQuery,
  RepoIssueDetailQuery,
  RepoIssueDetailQueryVariables,
  RepoIssuesQuery,
  RepoIssuesQueryVariables,
  RepoLabelsQuery,
  RepoLabelsQueryVariables,
  RepoPullRequestDetailQuery,
  RepoPullRequestDetailQueryVariables,
  RepoPullRequestsQuery,
  RepoPullRequestsQueryVariables,
} from '@/graphql/generated/operations'
import type {
  GitHubTrackerSource,
  RepoListState,
  RepoPullRequestState,
} from '@/graphql/generated/schema'
import {
  extractGitHubTrackerError,
  resolveGitHubManagementUrl,
} from '@/lib/github-tracker-errors'
import {
  EMPTY_PR_FEEDBACK_SELECTION,
  applyFilterLabelToggle,
  buildLabelLookup,
  buildLabelLookupFromIssues,
  filterPrTargetSessions,
  formatFetchedAt,
  issueStateVisual,
  prFeedbackDraftKey,
  pullRequestStateVisual,
  resolveFilterLabelColor,
  resolvePrFeedbackReadOnlyReason,
  selectDefaultTargetSession,
  sourceLabel,
  toggleFeedbackSelection,
  validateLabelDraft,
  type PrFeedbackSelection,
  type RepoIssueDetailData,
  type RepoIssueLabelData,
  type RepoIssueSummaryData,
  type TrackerBadgeVariant,
} from '@/lib/github-tracker'

const PER_PAGE = 20

export interface GitHubTrackerPanelProps {
  repo: string
  source: GitHubTrackerSource
  context: { controllerId: string; workingDirectoryId: string } | null
  tab: 'issues' | 'pulls'
  state: RepoListState
  labels: string[]
  onTabChange: (tab: 'issues' | 'pulls') => void
  onStateChange: (state: RepoListState) => void
  onLabelsChange: (labels: string[]) => void
  readOnly?: boolean
  workspaceReadOnly?: boolean
  /** GITHUB_SCOPE_INSUFFICIENT 缺少 extensions.managementUrl 时的兜底授权管理地址 */
  managementUrlFallback?: string | null
  creatingIssueNumber?: number | null
  onCreateSession?: (detail: RepoIssueDetailData) => void
  creatingWorkflowIssueNumber?: number | null
  onCreateWorkflow?: (detail: RepoIssueDetailData) => void
}

type IssueListItem = RepoIssueSummaryData
interface PullRequestListItem {
  id: string
  repoFullName: string
  number: number
  title: string
  state: RepoPullRequestState
  draft: boolean
  authorLogin: string | null
  authorAvatarUrl: string | null
  headBranch: string
  baseBranch: string
  createdAt: string
  updatedAt: string
  url: string
}

function badgeVariant(variant: TrackerBadgeVariant): 'success' | 'warning' | 'info' | 'destructive' | 'secondary' | 'outline' {
  if (variant === 'neutral') return 'secondary'
  return variant
}

function formatListTime(value: string | null | undefined): string {
  if (!value) return '未知时间'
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
    return value
  }
}

function sameListItemList(
  prev: ReadonlyArray<IssueListItem | PullRequestListItem>,
  next: ReadonlyArray<IssueListItem | PullRequestListItem>,
): boolean {
  if (prev.length !== next.length) return false
  return prev.every((item, index) => {
    const other = next[index]
    if (!other) return false
    if (item.id !== other.id || item.repoFullName !== other.repoFullName || item.number !== other.number) return false
    if (item.title !== other.title || item.state !== other.state || item.updatedAt !== other.updatedAt) return false
    if ('draft' in item || 'draft' in other) {
      const a = item as PullRequestListItem
      const b = other as PullRequestListItem
      if (a.draft !== b.draft || a.headBranch !== b.headBranch || a.baseBranch !== b.baseBranch) return false
    }
    if ('commentCount' in item || 'commentCount' in other) {
      if ((item as IssueListItem).commentCount !== (other as IssueListItem).commentCount) return false
    }
    return true
  })
}

function trackerErrorSignature(error: unknown): string | null {
  if (!error) return null
  const info = extractGitHubTrackerError(error)
  return `${info.code ?? ''}|${info.message}|${info.rawMessage ?? ''}`
}

function listConnectionSignature(
  page: number,
  connection: { fetchedAt: string; items: ReadonlyArray<IssueListItem | PullRequestListItem> },
): string {
  return `${page}|${connection.fetchedAt}|${connection.items
    .map((item) => {
      const draft = 'draft' in item ? String((item as PullRequestListItem).draft) : ''
      return `${item.id}:${item.number}:${item.title}:${item.state}:${item.updatedAt}:${draft}`
    })
    .join(',')}`
}

function sameRepoLabelItems(
  prev: ReadonlyArray<RepoIssueLabelData>,
  next: ReadonlyArray<RepoIssueLabelData>,
): boolean {
  if (prev === next) return true
  if (prev.length !== next.length) return false
  return prev.every((item, index) => {
    const other = next[index]
    if (!other) return false
    return (
      item.name === other.name &&
      (item.color ?? null) === (other.color ?? null) &&
      (item.description ?? null) === (other.description ?? null)
    )
  })
}

function contextVariables(
  source: GitHubTrackerSource,
  context: { controllerId: string; workingDirectoryId: string } | null,
): { controllerId?: string; workingDirectoryId?: string } {
  if (source !== 'GH_CLI' || !context) return {}
  return {
    controllerId: context.controllerId,
    workingDirectoryId: context.workingDirectoryId,
  }
}

export default function GitHubTrackerPanel({
  repo,
  source,
  context,
  tab,
  state,
  labels,
  onTabChange,
  onStateChange,
  onLabelsChange,
  readOnly = false,
  workspaceReadOnly = false,
  managementUrlFallback = null,
  creatingIssueNumber = null,
  onCreateSession,
  creatingWorkflowIssueNumber = null,
  onCreateWorkflow,
}: GitHubTrackerPanelProps) {
  const [page, setPage] = useState(1)
  const [items, setItems] = useState<Array<IssueListItem | PullRequestListItem>>([])
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  // 三类错误分离：列表手动刷新 / 加载更多 / 详情刷新，避免重试路由串线
  const [listRefreshError, setListRefreshError] = useState<string | null>(null)
  const [listRefreshManagementUrl, setListRefreshManagementUrl] = useState<string | null>(null)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)
  const [loadMoreManagementUrl, setLoadMoreManagementUrl] = useState<string | null>(null)
  const [detailRefreshError, setDetailRefreshError] = useState<string | null>(null)
  const [detailRefreshManagementUrl, setDetailRefreshManagementUrl] = useState<string | null>(null)
  const [labelSelectorOpen, setLabelSelectorOpen] = useState(false)
  const [labelError, setLabelError] = useState<string | null>(null)
  const [repoLabelSnapshot, setRepoLabelSnapshot] = useState<{
    scopeKey: string
    items: RepoIssueLabelData[]
  } | null>(null)
  const [detailRefreshing, setDetailRefreshing] = useState(false)
  const [prSelection, setPrSelection] = useState<PrFeedbackSelection>(EMPTY_PR_FEEDBACK_SELECTION)
  const [targetSessionId, setTargetSessionId] = useState<string | null>(null)
  const [selectedRepoKey, setSelectedRepoKey] = useState(`${repo}|${tab}|${state}|${labels.join(',')}`)
  const prKeyRef = useRef<string | null>(null)
  const syncSuppressedRef = useRef(false)
  const lastListSyncSigRef = useRef('')
  const lastListFailureKindRef = useRef<'refresh' | 'loadMore' | null>(null)
  const [dismissedListErrorSig, setDismissedListErrorSig] = useState<string | null>(null)
  const [dismissedDetailErrorSig, setDismissedDetailErrorSig] = useState<string | null>(null)
  const isMobile = useIsMobile()
  const listPaneRef = useRef<HTMLDivElement | null>(null)
  const detailPaneRef = useRef<HTMLDivElement | null>(null)
  const savedListScrollTopRef = useRef<number | null>(null)

  const ctxVars = useMemo(() => contextVariables(source, context), [source, context])
  const labelScopeKey = useMemo(
    () => `${repo.toLowerCase()}|${source}|${context?.controllerId ?? ''}|${context?.workingDirectoryId ?? ''}`,
    [repo, source, context],
  )
  const labelsKey = labels.join(',')
  const currentListKey = `${repo}|${tab}|${state}|${labelsKey}`

  // 列表上下文变化（仓库/页签/状态/标签）：丢弃移动端列表位置记录并回到顶部
  useLayoutEffect(() => {
    savedListScrollTopRef.current = null
    if (listPaneRef.current) listPaneRef.current.scrollTop = 0
  }, [currentListKey])

  // 详情切换（条目/仓库/页签）：滚动位置复位到顶部；详情刷新/数据更新不触发
  useLayoutEffect(() => {
    if (detailPaneRef.current) detailPaneRef.current.scrollTop = 0
  }, [repo, tab, selectedNumber])

  // 移动端返回列表重新可见后恢复进入前列表位置；桌面/跨断点清空记录防止误用
  useLayoutEffect(() => {
    if (!isMobile) {
      savedListScrollTopRef.current = null
      return
    }
    if (selectedNumber != null) return
    const saved = savedListScrollTopRef.current
    if (saved == null) return
    savedListScrollTopRef.current = null
    const pane = listPaneRef.current
    if (pane) pane.scrollTop = saved
  }, [isMobile, selectedNumber])

  // 切换仓库/来源/工作目录上下文时关闭标签选择器（下次打开按新作用域重建查询与快照）
  useEffect(() => {
    setLabelSelectorOpen(false)
  }, [repo, source, context?.controllerId, context?.workingDirectoryId])

  // repo/页签/筛选变化：重置分页、列表与已选详情（保留 URL 由父级驱动）
  useEffect(() => {
    if (selectedRepoKey === currentListKey) return
    setSelectedRepoKey(currentListKey)
    setPage(1)
    setItems([])
    setHasMore(false)
    setSelectedNumber(null)
    setListRefreshError(null)
    setListRefreshManagementUrl(null)
    setLoadMoreError(null)
    setLoadMoreManagementUrl(null)
    setDetailRefreshError(null)
    setDetailRefreshManagementUrl(null)
    setDismissedListErrorSig(null)
    setDismissedDetailErrorSig(null)
    setLabelError(null)
    syncSuppressedRef.current = false
    lastListSyncSigRef.current = ''
    lastListFailureKindRef.current = null
  }, [currentListKey, selectedRepoKey])

  const issuesQuery = useQuery<RepoIssuesQuery, RepoIssuesQueryVariables>(REPO_ISSUES, {
    variables: {
      repoFullName: repo,
      state,
      ...(labels.length > 0 ? { labels } : {}),
      page,
      perPage: PER_PAGE,
      refresh: false,
      ...ctxVars,
    },
    skip: tab !== 'issues',
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  })
  const pullRequestsQuery = useQuery<RepoPullRequestsQuery, RepoPullRequestsQueryVariables>(REPO_PULL_REQUESTS, {
    variables: {
      repoFullName: repo,
      state,
      page,
      perPage: PER_PAGE,
      refresh: false,
      ...ctxVars,
    },
    skip: tab !== 'pulls',
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  })

  const labelsQuery = useQuery<RepoLabelsQuery, RepoLabelsQueryVariables>(REPO_LABELS, {
    variables: {
      repoFullName: repo,
      refresh: false,
      ...ctxVars,
    },
    skip: tab !== 'issues' || !labelSelectorOpen,
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  })

  // 最近一次成功 repoLabels 的权威快照：关闭浮层后 skip=true 导致 data 回落 undefined 时仍保留胶囊颜色
  const labelsConnection = labelsQuery.data?.repoLabels
  useEffect(() => {
    if (!labelsConnection) return
    setRepoLabelSnapshot((prev) => {
      if (
        prev &&
        prev.scopeKey === labelScopeKey &&
        sameRepoLabelItems(prev.items, labelsConnection.items)
      ) {
        return prev
      }
      return { scopeKey: labelScopeKey, items: labelsConnection.items }
    })
  }, [labelsConnection, labelScopeKey])

  const repoLabelsForValidation = useMemo<RepoIssueLabelData[]>(() => {
    if (labelsQuery.data?.repoLabels.items) return labelsQuery.data.repoLabels.items
    if (repoLabelSnapshot?.scopeKey === labelScopeKey) return repoLabelSnapshot.items
    return []
  }, [labelScopeKey, labelsQuery.data?.repoLabels.items, repoLabelSnapshot])

  // 胶囊颜色优先级：当前作用域权威快照（关闭浮层后保留）→ 已加载 Issue 标签 fallback → 中性色
  const repoLabelLookup = useMemo(() => {
    const issueFallbackLookup = buildLabelLookupFromIssues(items)
    if (!repoLabelSnapshot || repoLabelSnapshot.scopeKey !== labelScopeKey) {
      return issueFallbackLookup
    }
    const authoritative = buildLabelLookup(repoLabelSnapshot.items)
    const merged = new Map(issueFallbackLookup)
    for (const [key, value] of authoritative) merged.set(key, value)
    return merged
  }, [items, labelScopeKey, repoLabelSnapshot])

  const activeConnection =
    tab === 'issues' ? issuesQuery.data?.repoIssues : pullRequestsQuery.data?.repoPullRequests
  const listLoading = tab === 'issues' ? issuesQuery.loading : pullRequestsQuery.loading
  const listError = tab === 'issues' ? issuesQuery.error : pullRequestsQuery.error

  // 第一页覆盖、后续页按 id 去重追加；同签名列表不重复写 state（避免缓存刷新空转）
  // 手动刷新成功后由 refreshList 直接替换整表，这里抑制紧随其后的旧连接同步
  useEffect(() => {
    if (!activeConnection) return
    const signature = listConnectionSignature(page, activeConnection)
    if (syncSuppressedRef.current) {
      syncSuppressedRef.current = false
      lastListSyncSigRef.current = signature
      return
    }
    if (signature === lastListSyncSigRef.current) return
    lastListSyncSigRef.current = signature
    lastListFailureKindRef.current = null
    setLoadMoreError(null)
    setLoadMoreManagementUrl(null)
    setHasMore(activeConnection.hasMore)
    const nextItems = activeConnection.items as Array<IssueListItem | PullRequestListItem>
    if (page === 1) {
      setItems((prev) => (sameListItemList(prev, nextItems) ? prev : nextItems))
      return
    }
    setItems((prev) => {
      if (sameListItemList(prev, nextItems)) return prev
      const seen = new Set(prev.map((item) => item.id))
      const appended = nextItems.filter((item) => !seen.has(item.id))
      return appended.length === 0 ? prev : [...prev, ...appended]
    })
  }, [activeConnection, page])

  // 显式刷新替换列表后，确保一次性同步抑制标志不会遗留到后续分页/查询更新
  useEffect(() => {
    syncSuppressedRef.current = false
  }, [items])

  // 切换页签/仓库后，如果已选编号不在当前类型中则清空
  useEffect(() => {
    setPrSelection(EMPTY_PR_FEEDBACK_SELECTION)
  }, [repo, tab, selectedNumber])

  // 切换选中条目时清理上一条目遗留的详情刷新错误与已确认恢复的查询错误抑制
  useEffect(() => {
    setDetailRefreshError(null)
    setDetailRefreshManagementUrl(null)
    setDismissedDetailErrorSig(null)
  }, [selectedNumber, repo, tab])

  const selectedIssueDetailQuery = useQuery<RepoIssueDetailQuery, RepoIssueDetailQueryVariables>(REPO_ISSUE_DETAIL, {
    variables: {
      repoFullName: repo,
      number: selectedNumber ?? 0,
      refresh: false,
      ...ctxVars,
    },
    skip: tab !== 'issues' || selectedNumber == null,
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  })
  const selectedPullRequestDetailQuery = useQuery<
    RepoPullRequestDetailQuery,
    RepoPullRequestDetailQueryVariables
  >(REPO_PULL_REQUEST_DETAIL, {
    variables: {
      repoFullName: repo,
      number: selectedNumber ?? 0,
      refresh: false,
      ...ctxVars,
    },
    skip: tab !== 'pulls' || selectedNumber == null,
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  })

  const targetSessionsQuery = useQuery<PrFeedbackTargetSessionsQuery>(PR_FEEDBACK_TARGET_SESSIONS, {
    skip: tab !== 'pulls' || selectedNumber == null,
    fetchPolicy: 'cache-and-network',
  })
  const targetSessions = useMemo(
    () =>
      filterPrTargetSessions(targetSessionsQuery.data?.sessions ?? [], {
        workingDirectoryId: context?.workingDirectoryId,
        controllerId: context?.controllerId,
      }),
    [targetSessionsQuery.data, context],
  )
  const targetSessionsErrorInfo = targetSessionsQuery.error
    ? extractGitHubTrackerError(targetSessionsQuery.error)
    : null

  const pullRequestDetail = selectedPullRequestDetailQuery.data?.repoPullRequestDetail ?? null
  const issueDetail = selectedIssueDetailQuery.data?.repoIssueDetail ?? null

  const currentPrKey = pullRequestDetail
    ? `${repo}#${pullRequestDetail.pullRequest.number}`
    : null
  useEffect(() => {
    if (!currentPrKey) {
      prKeyRef.current = null
      setPrSelection(EMPTY_PR_FEEDBACK_SELECTION)
      return
    }
    if (prKeyRef.current === currentPrKey) return
    prKeyRef.current = currentPrKey
    setPrSelection(EMPTY_PR_FEEDBACK_SELECTION)
  }, [currentPrKey])

  useEffect(() => {
    if (!pullRequestDetail || targetSessions.length === 0) {
      setTargetSessionId(null)
      return
    }
    setTargetSessionId((previous) => {
      if (previous && targetSessions.some((session) => session.id === previous)) return previous
      return selectDefaultTargetSession(targetSessions, pullRequestDetail.pullRequest.headBranch)?.id ?? null
    })
  }, [pullRequestDetail, targetSessions])

  const [dispatchPrFeedback] = useMutation<
    DispatchPrFeedbackToSessionMutation,
    DispatchPrFeedbackToSessionMutationVariables
  >(DISPATCH_PR_FEEDBACK_TO_SESSION)

  const managementLinkForInfo = useCallback(
    (info: ReturnType<typeof extractGitHubTrackerError> | null): string | null => {
      if (!info || info.code !== 'GITHUB_SCOPE_INSUFFICIENT') return null
      return (
        resolveGitHubManagementUrl(
          info,
          managementUrlFallback ? [{ installations: [{ managementUrl: managementUrlFallback }] }] : undefined,
        ) ?? null
      )
    },
    [managementUrlFallback],
  )

  const showManagementLink = useCallback(
    (error: unknown): string | null => managementLinkForInfo(extractGitHubTrackerError(error)),
    [managementLinkForInfo],
  )

  // 加载更多分页查询失败时归入 loadMore 错误通道（手动列表刷新错误由 refreshList 独立维护）
  useEffect(() => {
    if (page > 1 && listError && !listLoading) {
      if (lastListFailureKindRef.current === 'refresh') return
      const info = extractGitHubTrackerError(listError)
      setLoadMoreError(info.message)
      setLoadMoreManagementUrl(managementLinkForInfo(info))
      lastListFailureKindRef.current = 'loadMore'
      return
    }
    if (!listLoading && !listError) {
      setLoadMoreError(null)
      setLoadMoreManagementUrl(null)
    }
  }, [listError, listLoading, managementLinkForInfo, page])

  const refreshList = useCallback(async () => {
    if (refreshing) return
    setRefreshing(true)
    setListRefreshError(null)
    setListRefreshManagementUrl(null)
    setLoadMoreError(null)
    setLoadMoreManagementUrl(null)
    lastListFailureKindRef.current = 'refresh'
    try {
      let refreshedConnection: RepoIssuesQuery['repoIssues'] | RepoPullRequestsQuery['repoPullRequests'] | undefined
      if (tab === 'issues') {
        const result = await issuesQuery.refetch({
          repoFullName: repo,
          state,
          ...(labels.length > 0 ? { labels } : {}),
          page: 1,
          perPage: PER_PAGE,
          refresh: true,
          ...ctxVars,
        })
        if (result.error) throw result.error
        refreshedConnection = result.data?.repoIssues
      } else {
        const result = await pullRequestsQuery.refetch({
          repoFullName: repo,
          state,
          page: 1,
          perPage: PER_PAGE,
          refresh: true,
          ...ctxVars,
        })
        if (result.error) throw result.error
        refreshedConnection = result.data?.repoPullRequests
      }
      if (!refreshedConnection) {
        throw new Error('empty refresh response')
      }
      const nextItems = refreshedConnection.items as Array<IssueListItem | PullRequestListItem>
      const currentSelected = selectedNumber
      // 手动刷新重置到第 1 页并完整替换列表；成功前保留旧内容
      syncSuppressedRef.current = true
      lastListFailureKindRef.current = null
      setDismissedListErrorSig(trackerErrorSignature(listError))
      setPage(1)
      setItems(nextItems)
      setHasMore(refreshedConnection.hasMore)
      if (currentSelected != null) {
        const stillPresent = nextItems.some((item) => item.number === currentSelected)
        if (!stillPresent) {
          // 清理越界分页后不存在的选中项
          setSelectedNumber(null)
        } else {
          // 选中项仍在第 1 页时刷新详情；失败归入详情刷新错误，不影响列表结果
          setDetailRefreshError(null)
          setDetailRefreshManagementUrl(null)
          try {
            if (tab === 'issues') {
              const result = await selectedIssueDetailQuery.refetch({
                repoFullName: repo,
                number: currentSelected,
                refresh: true,
                ...ctxVars,
              })
              if (result.error) throw result.error
              setDismissedDetailErrorSig(trackerErrorSignature(selectedIssueDetailQuery.error))
            } else {
              const result = await selectedPullRequestDetailQuery.refetch({
                repoFullName: repo,
                number: currentSelected,
                refresh: true,
                ...ctxVars,
              })
              if (result.error) throw result.error
              setDismissedDetailErrorSig(trackerErrorSignature(selectedPullRequestDetailQuery.error))
            }
          } catch (detailError) {
            const detailInfo = extractGitHubTrackerError(detailError)
            setDetailRefreshError(detailInfo.message)
            setDetailRefreshManagementUrl(showManagementLink(detailError))
          }
        }
      }
    } catch (error) {
      // 仅列表刷新失败写入 listRefresh 错误通道；旧列表/分页/选中保留
      lastListFailureKindRef.current = 'refresh'
      const info = extractGitHubTrackerError(error)
      setListRefreshError(info.message)
      setListRefreshManagementUrl(showManagementLink(error))
    } finally {
      setRefreshing(false)
    }
  }, [
    ctxVars,
    issuesQuery,
    labels,
    listError,
    pullRequestsQuery,
    refreshing,
    repo,
    selectedIssueDetailQuery,
    selectedNumber,
    selectedPullRequestDetailQuery,
    showManagementLink,
    state,
    tab,
  ])

  const retryLoadMore = useCallback(async () => {
    if (listLoading) return
    lastListFailureKindRef.current = 'loadMore'
    try {
      let connection: RepoIssuesQuery['repoIssues'] | RepoPullRequestsQuery['repoPullRequests'] | undefined
      if (tab === 'issues') {
        const result = await issuesQuery.refetch({
          repoFullName: repo,
          state,
          ...(labels.length > 0 ? { labels } : {}),
          page,
          perPage: PER_PAGE,
          refresh: false,
          ...ctxVars,
        })
        if (result.error) throw result.error
        connection = result.data?.repoIssues
      } else {
        const result = await pullRequestsQuery.refetch({
          repoFullName: repo,
          state,
          page,
          perPage: PER_PAGE,
          refresh: false,
          ...ctxVars,
        })
        if (result.error) throw result.error
        connection = result.data?.repoPullRequests
      }
      if (connection) {
        const nextItems = connection.items as Array<IssueListItem | PullRequestListItem>
        if (page <= 1) {
          setItems((prev) => (sameListItemList(prev, nextItems) ? prev : nextItems))
        } else {
          setItems((prev) => {
            const seen = new Set(prev.map((item) => item.id))
            const appended = nextItems.filter((item) => !seen.has(item.id))
            return appended.length === 0 ? prev : [...prev, ...appended]
          })
        }
        setHasMore(connection.hasMore)
        setLoadMoreError(null)
        setLoadMoreManagementUrl(null)
        lastListFailureKindRef.current = null
      } else {
        setLoadMoreError(null)
        setLoadMoreManagementUrl(null)
        lastListFailureKindRef.current = null
      }
    } catch (error) {
      // 加载更多重试失败仍留在 loadMore 错误通道，保持当前分页与 refresh:false 语义
      lastListFailureKindRef.current = 'loadMore'
      const info = extractGitHubTrackerError(error)
      setLoadMoreError(info.message)
      setLoadMoreManagementUrl(showManagementLink(error))
    }
  }, [
    ctxVars,
    issuesQuery,
    labels,
    listLoading,
    page,
    pullRequestsQuery,
    repo,
    showManagementLink,
    state,
    tab,
  ])

  const handleInlineRetry = useCallback(() => {
    void retryLoadMore()
  }, [retryLoadMore])

  const handleLoadMore = useCallback(() => {
    lastListFailureKindRef.current = 'loadMore'
    setPage((prev) => prev + 1)
  }, [])

  const refreshIssueDetail = useCallback(async () => {
    if (selectedNumber == null || detailRefreshing) return
    setDetailRefreshing(true)
    setDetailRefreshError(null)
    setDetailRefreshManagementUrl(null)
    try {
      const result = await selectedIssueDetailQuery.refetch({
        repoFullName: repo,
        number: selectedNumber,
        refresh: true,
        ...ctxVars,
      })
      if (result.error) throw result.error
      setDismissedDetailErrorSig(trackerErrorSignature(selectedIssueDetailQuery.error))
    } catch (error) {
      const info = extractGitHubTrackerError(error)
      setDetailRefreshError(info.message)
      setDetailRefreshManagementUrl(showManagementLink(error))
    } finally {
      setDetailRefreshing(false)
    }
  }, [ctxVars, detailRefreshing, repo, selectedIssueDetailQuery, selectedNumber, showManagementLink])

  const refreshPullRequestDetail = useCallback(async () => {
    if (selectedNumber == null || detailRefreshing) return
    setDetailRefreshing(true)
    setDetailRefreshError(null)
    setDetailRefreshManagementUrl(null)
    try {
      const result = await selectedPullRequestDetailQuery.refetch({
        repoFullName: repo,
        number: selectedNumber,
        refresh: true,
        ...ctxVars,
      })
      if (result.error) throw result.error
      setDismissedDetailErrorSig(trackerErrorSignature(selectedPullRequestDetailQuery.error))
    } catch (error) {
      const info = extractGitHubTrackerError(error)
      setDetailRefreshError(info.message)
      setDetailRefreshManagementUrl(showManagementLink(error))
    } finally {
      setDetailRefreshing(false)
    }
  }, [ctxVars, detailRefreshing, repo, selectedPullRequestDetailQuery, selectedNumber, showManagementLink])

  const handleTabChange = (next: 'issues' | 'pulls') => {
    if (next === tab) return
    savedListScrollTopRef.current = null
    setLabelSelectorOpen(false)
    setLabelError(null)
    setPage(1)
    setItems([])
    setHasMore(false)
    setSelectedNumber(null)
    setListRefreshError(null)
    setListRefreshManagementUrl(null)
    setLoadMoreError(null)
    setLoadMoreManagementUrl(null)
    setDetailRefreshError(null)
    setDetailRefreshManagementUrl(null)
    setDismissedListErrorSig(null)
    setDismissedDetailErrorSig(null)
    onTabChange(next)
  }

  const handleStateChange = (next: RepoListState) => {
    if (next === state) return
    savedListScrollTopRef.current = null
    setPage(1)
    setItems([])
    setHasMore(false)
    setSelectedNumber(null)
    setListRefreshError(null)
    setListRefreshManagementUrl(null)
    setLoadMoreError(null)
    setLoadMoreManagementUrl(null)
    setDetailRefreshError(null)
    setDetailRefreshManagementUrl(null)
    setDismissedListErrorSig(null)
    setDismissedDetailErrorSig(null)
    onStateChange(next)
  }

  const resetListAfterFilterChange = () => {
    savedListScrollTopRef.current = null
    setPage(1)
    setItems([])
    setHasMore(false)
    setSelectedNumber(null)
    setListRefreshError(null)
    setListRefreshManagementUrl(null)
    setLoadMoreError(null)
    setLoadMoreManagementUrl(null)
    setDetailRefreshError(null)
    setDetailRefreshManagementUrl(null)
    setDismissedListErrorSig(null)
    setDismissedDetailErrorSig(null)
  }

  const handleLabelSelectorOpenChange = (next: boolean) => {
    setLabelSelectorOpen(next)
    setLabelError(null)
  }

  const handleToggleLabel = (name: string): boolean => {
    const result = applyFilterLabelToggle(labels, name, repoLabelsForValidation)
    if (result.error) {
      setLabelError(result.error)
      return false
    }
    setLabelError(null)
    if (result.action !== 'unchanged') {
      resetListAfterFilterChange()
      onLabelsChange(result.labels)
    }
    return true
  }

  const handleAddCustomLabel = (raw: string): boolean => {
    const result = validateLabelDraft(raw, labels, repoLabelsForValidation)
    if (result.error) {
      setLabelError(result.error)
      return false
    }
    setLabelError(null)
    if (result.action !== 'unchanged') {
      resetListAfterFilterChange()
      onLabelsChange(result.labels)
    }
    return true
  }

  const removeLabel = (label: string) => {
    const result = applyFilterLabelToggle(labels, label, repoLabelsForValidation)
    if (result.action !== 'removed') return
    setLabelError(null)
    resetListAfterFilterChange()
    onLabelsChange(result.labels)
  }

  const handleToggleCheckRun = useCallback((id: string, checked: boolean) => {
    setPrSelection((prev) => toggleFeedbackSelection(prev, 'checkRun', id, checked))
  }, [])
  const handleToggleReviewThread = useCallback((id: string, checked: boolean) => {
    setPrSelection((prev) => toggleFeedbackSelection(prev, 'reviewThread', id, checked))
  }, [])
  const handlePrSelectionChange = useCallback((next: PrFeedbackSelection) => {
    setPrSelection(next)
  }, [])
  const handlePrFeedbackSuccess = useCallback(() => {
    void refreshPullRequestDetail()
  }, [refreshPullRequestDetail])

  const handleDispatch = useCallback(
    async (input: {
      deliveryMode: 'QUEUE' | 'STEER'
      customInstruction: string | null
      checkRunIds: string[]
      reviewThreadIds: string[]
    }) => {
      if (!pullRequestDetail || !targetSessionId) {
        throw new Error('PR_SESSION_MISMATCH')
      }
      await dispatchPrFeedback({
        variables: {
          sessionId: targetSessionId,
          input: {
            repoFullName: pullRequestDetail.repoFullName,
            pullRequestNumber: pullRequestDetail.pullRequest.number,
            checkRunIds: input.checkRunIds,
            reviewThreadIds: input.reviewThreadIds,
            customInstruction: input.customInstruction,
            deliveryMode: input.deliveryMode,
          },
        },
      })
    },
    [dispatchPrFeedback, pullRequestDetail, targetSessionId],
  )

  const listErrorInfo = listError ? extractGitHubTrackerError(listError) : null
  const detailQuery = tab === 'issues' ? selectedIssueDetailQuery : selectedPullRequestDetailQuery
  const detailError = selectedNumber != null ? detailQuery.error : undefined
  const detailLoading = selectedNumber != null ? detailQuery.loading : false
  const detailErrorInfo = detailError ? extractGitHubTrackerError(detailError) : null
  const listManagementLink = managementLinkForInfo(listErrorInfo)
  const detailManagementLink = managementLinkForInfo(detailErrorInfo)

  // 列表已有数据时合并手动刷新错误与查询级错误（cache-and-network 缓存续显 + 网络 error）
  const listQueryErrorActive = Boolean(
    listErrorInfo &&
      items.length > 0 &&
      page === 1 &&
      trackerErrorSignature(listError) !== dismissedListErrorSig,
  )
  const topListError = listRefreshError
    ? { message: listRefreshError, managementUrl: listRefreshManagementUrl }
    : listQueryErrorActive
      ? { message: listErrorInfo?.message ?? '列表刷新失败', managementUrl: listManagementLink }
      : null

  // 详情已有缓存数据时合并手动刷新错误与查询级错误，保留旧详情并展示内联错误/重试/授权外链
  const detailQueryErrorActive = Boolean(
    detailErrorInfo && trackerErrorSignature(detailError) !== dismissedDetailErrorSig,
  )
  const inlineDetailRefreshError =
    detailRefreshError ?? (detailQueryErrorActive ? detailErrorInfo?.message ?? '详情刷新失败' : null)
  const inlineDetailRefreshManagementUrl = detailRefreshError
    ? detailRefreshManagementUrl
    : detailQueryErrorActive
      ? detailManagementLink
      : null

  // 查询错误恢复后释放抑制，后续同文案的新错误仍可正常展示
  useEffect(() => {
    if (!listError) setDismissedListErrorSig(null)
  }, [listError])

  useEffect(() => {
    if (!detailError) setDismissedDetailErrorSig(null)
  }, [detailError])

  const isFiltered = labels.length > 0 || state !== 'OPEN'
  const creatingDisallowedReason = workspaceReadOnly
    ? '当前工作区只读，无法创建会话'
    : readOnly
      ? '当前工作区只读，无法创建会话'
      : null
  const creatingWorkflowDisallowedReason = workspaceReadOnly
    ? '当前工作区只读，无法创建工作流'
    : readOnly
      ? '当前工作区只读，无法创建工作流'
      : null
  // PR 反馈链路使用独立只读文案（工作区只读应提示无法回传反馈而非无法创建会话）
  const feedbackReadOnlyReason = resolvePrFeedbackReadOnlyReason({
    workspaceReadOnly: workspaceReadOnly || readOnly,
  })

  const handleSelectItem = (number: number) => {
    if (!isMobile) {
      savedListScrollTopRef.current = null
    } else if (selectedNumber == null) {
      savedListScrollTopRef.current = listPaneRef.current?.scrollTop ?? null
    }
    setSelectedNumber(number)
    setDetailRefreshError(null)
    setDetailRefreshManagementUrl(null)
  }

  const renderDetail = () => {
    if (selectedNumber == null) {
      return (
        <div className="flex min-h-full flex-col items-center justify-center gap-2 p-6 text-center" data-testid="github-detail-placeholder">
          <ListChecks className="size-8 text-muted-foreground/50" aria-hidden />
          <p className="text-sm font-medium text-foreground">选择左侧条目查看详情</p>
          <p className="text-xs text-muted-foreground">Issue 与 Pull Request 的正文、评论、CI Checks 与 Review Threads 将在这里展示。</p>
        </div>
      )
    }
    if (detailLoading && !(tab === 'issues' ? issueDetail : pullRequestDetail)) {
      return (
        <div className="animate-pulse space-y-3 p-4" data-testid="github-detail-skeleton">
          <div className="h-5 w-2/3 rounded bg-muted" />
          <div className="h-4 w-1/2 rounded bg-muted" />
          <div className="h-32 w-full rounded bg-muted" />
        </div>
      )
    }
    if (detailError && !(tab === 'issues' ? issueDetail : pullRequestDetail)) {
      return (
        <div className="flex flex-col gap-2 p-4 text-sm" role="alert" data-testid="github-detail-error">
          <p className="text-destructive-text wrap-anywhere">{detailErrorInfo?.message ?? '详情加载失败'}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void (tab === 'issues' ? refreshIssueDetail() : refreshPullRequestDetail())}
            >
              重试
            </Button>
            {detailManagementLink && (
              <a
                href={detailManagementLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-info-text underline"
              >
                <ExternalLink className="size-3" aria-hidden />
                前往更新 GitHub 授权
              </a>
            )}
          </div>
        </div>
      )
    }

    if (tab === 'issues' && issueDetail) {
      return (
        <GitHubIssueDetail
          detail={issueDetail}
          readOnly={readOnly || workspaceReadOnly}
          createDisabledReason={creatingDisallowedReason}
          creating={creatingIssueNumber === issueDetail.issue.number}
          onCreateSession={onCreateSession}
          creatingWorkflow={creatingWorkflowIssueNumber === issueDetail.issue.number}
          onCreateWorkflow={onCreateWorkflow}
          createWorkflowDisabledReason={creatingWorkflowDisallowedReason}
          onRefresh={() => void refreshIssueDetail()}
          refreshing={detailRefreshing}
          refreshError={inlineDetailRefreshError}
          refreshManagementUrl={inlineDetailRefreshManagementUrl}
        />
      )
    }

    if (tab === 'pulls' && pullRequestDetail) {
      const draftKey = prFeedbackDraftKey({
        repoFullName: pullRequestDetail.repoFullName,
        pullRequestNumber: pullRequestDetail.pullRequest.number,
      })
      return (
        <GitHubPullRequestDetail
          detail={pullRequestDetail}
          selectedCheckRunIds={prSelection.checkRunIds}
          selectedReviewThreadIds={prSelection.reviewThreadIds}
          onToggleCheckRun={handleToggleCheckRun}
          onToggleReviewThread={handleToggleReviewThread}
          selectionDisabled={Boolean(feedbackReadOnlyReason)}
          onRefresh={() => void refreshPullRequestDetail()}
          refreshing={detailRefreshing}
          refreshError={inlineDetailRefreshError}
          refreshManagementUrl={inlineDetailRefreshManagementUrl}
          feedbackSlot={
            <PrFeedbackSelector
              detail={pullRequestDetail}
              selection={prSelection}
              onSelectionChange={handlePrSelectionChange}
              draftKey={draftKey}
              readOnlyReason={feedbackReadOnlyReason}
              deliveryBusy={false}
              managementUrlFallback={managementUrlFallback}
              onDispatch={handleDispatch}
              onRefresh={refreshPullRequestDetail}
              onSuccess={handlePrFeedbackSuccess}
              showTargetSelector
              targetSessions={targetSessions}
              targetSessionsError={targetSessionsErrorInfo?.message ?? null}
              onRefreshTargetSessions={() => targetSessionsQuery.refetch()}
              targetSessionId={targetSessionId}
              onTargetSessionChange={setTargetSessionId}
            />
          }
        />
      )
    }

    return (
      <div className="p-4 text-sm text-muted-foreground" data-testid="github-detail-empty">
        暂无可展示的详情
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col" data-testid="github-tracker-panel">
      <div className="shrink-0 space-y-2 border-b border-border bg-card/40 p-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <SegmentedControl
            value={tab}
            onValueChange={handleTabChange}
            size="sm"
            aria-label="Issues 与 Pull Requests 页签"
            options={[
              { value: 'issues', label: 'Issues' },
              { value: 'pulls', label: 'Pull Requests' },
            ]}
          />
          <SegmentedControl
            value={state}
            onValueChange={handleStateChange}
            size="sm"
            aria-label="状态筛选"
            options={[
              { value: 'OPEN', label: 'Open' },
              { value: 'CLOSED', label: 'Closed' },
              { value: 'ALL', label: 'All' },
            ]}
          />
          <span className="text-xs text-muted-foreground" data-testid="github-source-label">
            来源：{sourceLabel(source)}
          </span>
          {activeConnection?.fetchedAt && (
            <span className="text-xs text-muted-foreground tabular-nums" data-testid="github-fetched-at">
              更新于 {formatFetchedAt(activeConnection.fetchedAt)}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void refreshList()}
            disabled={refreshing || listLoading}
            aria-label="刷新列表"
            data-testid="github-refresh"
            className="ml-auto"
          >
            <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
            刷新
          </Button>
        </div>

        {tab === 'issues' && (
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <GitHubLabelSelector
                repo={repo}
                open={labelSelectorOpen}
                onOpenChange={handleLabelSelectorOpenChange}
                selectedLabels={labels}
                onToggleLabel={handleToggleLabel}
                onAddCustomLabel={handleAddCustomLabel}
                validationError={labelError}
                labelQuery={{
                  data: labelsQuery.data,
                  loading: labelsQuery.loading,
                  error: labelsQuery.error,
                  refetch: (variables) =>
                    labelsQuery.refetch({
                      repoFullName: repo,
                      refresh: true,
                      ...ctxVars,
                      ...variables,
                    }),
                }}
                managementUrlFallback={managementUrlFallback}
              />
              {labels.map((label) => {
                const dotColor = resolveFilterLabelColor(label, repoLabelLookup)
                return (
                  <span
                    key={label}
                    title={label}
                    className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-xs text-foreground"
                    data-testid="github-label-chip"
                  >
                    {dotColor ? (
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: dotColor }}
                        aria-hidden
                        data-testid="github-label-chip-color"
                        data-color={dotColor}
                      />
                    ) : (
                      <span
                        className="size-2 shrink-0 rounded-full bg-muted-foreground/40"
                        aria-hidden
                        data-testid="github-label-chip-color"
                        data-color="neutral"
                      />
                    )}
                    <span className="min-w-0 max-w-40 truncate">{label}</span>
                    <button
                      type="button"
                      aria-label={`移除标签 ${label}`}
                      className="shrink-0 text-muted-foreground hover:text-destructive-text"
                      onClick={() => removeLabel(label)}
                    >
                      ×
                    </button>
                  </span>
                )
              })}
            </div>
          </div>
        )}

        {topListError && (
          <div
            className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive-text"
            role="alert"
            data-testid="github-refresh-error"
          >
            <span className="min-w-0 flex-1 wrap-anywhere">{topListError.message}（已保留当前内容）</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void refreshList()}
              disabled={refreshing}
              data-testid="github-refresh-retry"
            >
              重试
            </Button>
            {topListError.managementUrl && (
              <a
                href={topListError.managementUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline"
              >
                <ExternalLink className="size-3" aria-hidden />
                前往更新 GitHub 授权
              </a>
            )}
          </div>
        )}
      </div>

      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] md:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
        {/* 列表栏：移动端选中详情后隐藏，桌面端常驻 */}
        <div
          ref={listPaneRef}
          className={`min-h-0 min-w-0 overflow-y-auto border-b border-border md:border-b-0 md:border-r ${
            selectedNumber != null ? 'hidden md:block' : ''
          }`}
          data-testid="github-list-pane"
        >
          {listError && items.length === 0 ? (
            <div className="flex flex-col gap-2 p-4 text-sm" role="alert" data-testid="github-list-error">
              <p className="text-destructive-text wrap-anywhere">{listErrorInfo?.message ?? '列表加载失败'}</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => void refreshList()}>
                  重试
                </Button>
                {listManagementLink && (
                  <a
                    href={listManagementLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-info-text underline"
                  >
                    <ExternalLink className="size-3" aria-hidden />
                    前往更新 GitHub 授权
                  </a>
                )}
              </div>
            </div>
          ) : listLoading && items.length === 0 ? (
            <div className="space-y-2 p-3" aria-busy="true" data-testid="github-list-skeleton">
              {[0, 1, 2].map((index) => (
                <div key={index} className="animate-pulse space-y-1.5 rounded-lg border border-border p-2.5">
                  <div className="h-4 w-3/4 rounded bg-muted" />
                  <div className="h-3 w-1/2 rounded bg-muted" />
                </div>
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="p-6 text-center text-sm text-muted-foreground" data-testid="github-list-empty">
              {isFiltered
                ? '没有符合条件的条目'
                : tab === 'issues'
                  ? '暂无 Issue'
                  : '暂无 Pull Request'}
            </div>
          ) : (
            <ul className="min-w-0">
              {items.map((item) => {
                const isIssue = tab === 'issues'
                const issue = item as IssueListItem
                const pr = item as PullRequestListItem
                const visual = isIssue
                  ? issueStateVisual(issue.state)
                  : pullRequestStateVisual(pr.state, pr.draft)
                const selected = selectedNumber === item.number
                return (
                  <li key={item.id} className="min-w-0 border-b border-border">
                    <button
                      type="button"
                      className={`flex min-w-0 w-full flex-col gap-1 px-3 py-2 text-left transition-colors ${
                        selected ? 'bg-muted/70' : 'hover:bg-muted/40'
                      }`}
                      onClick={() => handleSelectItem(item.number)}
                      aria-current={selected ? 'true' : undefined}
                      data-testid={`github-list-item-${item.number}`}
                    >
                      <div className="flex min-w-0 items-start gap-2">
                        <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                          #{item.number}
                        </span>
                        <span className="min-w-0 flex-1 text-sm font-medium text-foreground wrap-anywhere">
                          {item.title}
                        </span>
                        <Badge variant={badgeVariant(visual.variant)} size="sm" className="shrink-0">
                          {visual.label}
                        </Badge>
                        {!isIssue && pr.draft && pr.state === 'OPEN' && (
                          <Badge variant="secondary" size="sm" className="shrink-0">
                            草稿
                          </Badge>
                        )}
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="max-w-48 truncate">
                          {item.authorLogin && item.authorLogin.trim() !== '' ? item.authorLogin : '未知作者'}
                        </span>
                        {isIssue ? (
                          <>
                            {issue.labels.slice(0, 3).map((label) => (
                              <span
                                key={label.name}
                                className="max-w-24 truncate rounded-full border border-border bg-muted/40 px-1.5 py-0.5"
                              >
                                {label.name}
                              </span>
                            ))}
                            <span className="tabular-nums">评论 {issue.commentCount}</span>
                          </>
                        ) : (
                          <span className="min-w-0 max-w-full truncate font-mono">
                            {pr.headBranch} → {pr.baseBranch}
                          </span>
                        )}
                        <span className="ml-auto shrink-0 tabular-nums">{formatListTime(item.updatedAt)}</span>
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
          {hasMore && items.length > 0 && !loadMoreError && (
            <div className="p-3 text-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleLoadMore}
                disabled={listLoading}
                data-testid="github-load-more"
              >
                {listLoading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                {listLoading ? '加载中…' : '加载更多'}
              </Button>
            </div>
          )}
          {loadMoreError && items.length > 0 && (
            <div
              className="flex min-w-0 flex-wrap items-center gap-2 p-3 text-xs text-destructive-text"
              role="alert"
              data-testid="github-list-inline-error"
            >
              <span className="min-w-0 flex-1 wrap-anywhere">加载更多失败：{loadMoreError}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleInlineRetry}
                disabled={listLoading || refreshing}
                data-testid="github-list-inline-retry"
              >
                重试
              </Button>
              {loadMoreManagementUrl && (
                <a
                  href={loadMoreManagementUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline"
                >
                  <ExternalLink className="size-3" aria-hidden />
                  前往更新 GitHub 授权
                </a>
              )}
            </div>
          )}
        </div>

        {/* 详情栏：移动端选中详情时全宽显示，桌面端常驻 */}
        <div
          ref={detailPaneRef}
          className={`min-h-0 min-w-0 overflow-y-auto ${selectedNumber != null ? 'block' : 'hidden md:block'}`}
          data-testid="github-detail-pane"
        >
          {selectedNumber != null && (
            <div
              className="sticky top-0 z-20 flex shrink-0 items-center gap-2 border-b border-border bg-card px-3 py-2 md:hidden"
              data-testid="github-mobile-detail-bar"
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSelectedNumber(null)}
                data-testid="github-mobile-back-to-list"
              >
                ← 返回列表
              </Button>
              <span className="truncate font-mono text-xs text-muted-foreground tabular-nums">#{selectedNumber}</span>
            </div>
          )}
          {renderDetail()}
        </div>
      </div>
    </div>
  )
}
