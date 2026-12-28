import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import { GitPullRequest, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import GitHubPullRequestDetail from '@/components/github/GitHubPullRequestDetail'
import PrFeedbackSelector from '@/components/github/PrFeedbackSelector'
import {
  DISPATCH_PR_FEEDBACK_TO_SESSION,
  REPO_PULL_REQUEST_DETAIL,
} from '@/graphql/github-tracker'
import { SESSION_PULL_REQUEST } from '@/graphql/queries'
import type {
  DispatchPrFeedbackToSessionMutation,
  DispatchPrFeedbackToSessionMutationVariables,
  RepoPullRequestDetailQuery,
  RepoPullRequestDetailQueryVariables,
  SessionPullRequestQuery,
} from '@/graphql/generated/operations'
import type { SessionReadOnlyReason } from '@/graphql/types'
import {
  extractGitHubTrackerError,
  resolveGitHubManagementUrl,
} from '@/lib/github-tracker-errors'
import {
  EMPTY_PR_FEEDBACK_SELECTION,
  formatFetchedAt,
  parseRepoFullNameFromPullRequestUrl,
  prFeedbackDraftKey,
  pullRequestStateVisual,
  resolvePrFeedbackReadOnlyReason,
  sourceLabel,
  toggleFeedbackSelection,
  type PrFeedbackSelection,
} from '@/lib/github-tracker'
import { readCurrentPreviewUserId, usePreviewStore } from '@/stores/preview'

export interface PrDetailPanelProps {
  sessionId: string
  readOnlyReason?: SessionReadOnlyReason | null
  sessionStatus?: string
  workspaceReadOnly?: boolean
  /** GITHUB_SCOPE_INSUFFICIENT 缺少 extensions.managementUrl 时的账号安装兜底地址 */
  managementUrlFallback?: string | null
  /** 会话控制器 id（gh 回退上下文；App 授权仓库可省略） */
  controllerId?: string | null
  /** 会话工作目录 id（gh 回退上下文；App 授权仓库可省略） */
  workingDirectoryId?: string | null
  /** 低频静默刷新间隔；0 关闭（测试/配置可关闭） */
  pollingIntervalMs?: number
}

export default function PrDetailPanel({
  sessionId,
  readOnlyReason = null,
  sessionStatus = '',
  workspaceReadOnly = false,
  managementUrlFallback = null,
  controllerId = null,
  workingDirectoryId = null,
  pollingIntervalMs = 30000,
}: PrDetailPanelProps) {
  const previewStore = usePreviewStore(sessionId, readCurrentPreviewUserId())
  const [visible, setVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden',
  )
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [refreshManagementUrl, setRefreshManagementUrl] = useState<string | null>(null)
  const [selection, setSelection] = useState<PrFeedbackSelection>(EMPTY_PR_FEEDBACK_SELECTION)
  const detailKeyRef = useRef<string | null>(null)

  useEffect(() => {
    if (typeof document === 'undefined') return
    const handleVisibility = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  const detailContextVars = useMemo(
    () =>
      controllerId && workingDirectoryId
        ? { controllerId, workingDirectoryId }
        : {},
    [controllerId, workingDirectoryId],
  )
  // 会话 PR 摘要（解析 repo/number）；详情统一走 repoPullRequestDetail，支持 refresh:true 穿透服务端缓存
  const {
    data: summaryData,
    loading: summaryLoading,
    error: summaryError,
    refetch: refetchSummary,
  } = useQuery<SessionPullRequestQuery>(SESSION_PULL_REQUEST, {
    variables: { sessionId },
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
  })
  const pullRequestSummary = summaryData?.sessionPullRequest ?? null
  const prRepoFullName = useMemo(
    () => parseRepoFullNameFromPullRequestUrl(pullRequestSummary?.url),
    [pullRequestSummary?.url],
  )
  const detailVariables = useMemo<RepoPullRequestDetailQueryVariables>(
    () => ({
      repoFullName: prRepoFullName ?? '',
      number: pullRequestSummary?.number ?? 0,
      refresh: false,
      ...detailContextVars,
    }),
    [detailContextVars, prRepoFullName, pullRequestSummary?.number],
  )
  const {
    data: detailData,
    loading: detailLoading,
    error: detailError,
    refetch: refetchDetail,
    networkStatus,
  } = useQuery<RepoPullRequestDetailQuery, RepoPullRequestDetailQueryVariables>(REPO_PULL_REQUEST_DETAIL, {
    variables: detailVariables,
    skip: !pullRequestSummary || !prRepoFullName,
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: false,
    pollInterval: visible && pollingIntervalMs > 0 ? pollingIntervalMs : 0,
  })
  const detail = detailData?.repoPullRequestDetail ?? null
  const summaryErrorInfo = summaryError ? extractGitHubTrackerError(summaryError) : null
  const detailErrorInfo = detailError ? extractGitHubTrackerError(detailError) : null
  const refreshingState = refreshing || networkStatus === 4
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
  const detailManagementLink = managementLinkForInfo(detailErrorInfo)
  const summaryManagementLink = managementLinkForInfo(summaryErrorInfo)

  // 成功获取到新详情（轮询/后台刷新）时清除本地手动刷新错误横幅
  const detailSignature = detail
    ? `${detail.fetchedAt}|${detail.pullRequest.number}|${detail.checkRuns
        .map((run) => `${run.id}:${run.status}:${run.conclusion ?? ''}`)
        .join(',')}|${detail.reviewThreads
        .map((thread) => `${thread.id}:${String(thread.isResolved)}`)
        .join(',')}`
    : null
  const lastDetailSignatureRef = useRef<string | null>(null)
  useEffect(() => {
    if (!detailSignature) return
    if (lastDetailSignatureRef.current === null) {
      lastDetailSignatureRef.current = detailSignature
      return
    }
    if (detailSignature === lastDetailSignatureRef.current) return
    lastDetailSignatureRef.current = detailSignature
    setRefreshError(null)
    setRefreshManagementUrl(null)
  }, [detailSignature])

  useEffect(() => {
    if (!detail) {
      detailKeyRef.current = null
      setSelection(EMPTY_PR_FEEDBACK_SELECTION)
      return
    }
    const key = `${detail.repoFullName}#${detail.pullRequest.number}`
    if (detailKeyRef.current === key) return
    detailKeyRef.current = key
    setSelection(EMPTY_PR_FEEDBACK_SELECTION)
  }, [detail])

  const refreshDetail = useCallback(async () => {
    if (refreshing) return
    setRefreshing(true)
    setRefreshError(null)
    setRefreshManagementUrl(null)
    try {
      if (!pullRequestSummary || !prRepoFullName) {
        const result = await refetchSummary()
        if (result.error) throw result.error
        return
      }
      const result = await refetchDetail({
        repoFullName: prRepoFullName,
        number: pullRequestSummary.number,
        refresh: true,
        ...detailContextVars,
      })
      if (result.error) throw result.error
    } catch (err) {
      const info = extractGitHubTrackerError(err)
      setRefreshError(info.message)
      setRefreshManagementUrl(managementLinkForInfo(info))
    } finally {
      setRefreshing(false)
    }
  }, [
    detailContextVars,
    managementLinkForInfo,
    pullRequestSummary,
    prRepoFullName,
    refetchDetail,
    refetchSummary,
    refreshing,
  ])

  const [dispatchPrFeedback] = useMutation<
    DispatchPrFeedbackToSessionMutation,
    DispatchPrFeedbackToSessionMutationVariables
  >(DISPATCH_PR_FEEDBACK_TO_SESSION)

  const handleToggleCheckRun = useCallback((id: string, checked: boolean) => {
    setSelection((prev) => toggleFeedbackSelection(prev, 'checkRun', id, checked))
  }, [])
  const handleToggleReviewThread = useCallback((id: string, checked: boolean) => {
    setSelection((prev) => toggleFeedbackSelection(prev, 'reviewThread', id, checked))
  }, [])
  const handleSelectionChange = useCallback((next: PrFeedbackSelection) => {
    setSelection(next)
  }, [])
  const handleFeedbackSuccess = useCallback(() => {
    void refreshDetail()
  }, [refreshDetail])

  const handleDispatch = useCallback(
    async (input: {
      deliveryMode: 'QUEUE' | 'STEER'
      customInstruction: string | null
      checkRunIds: string[]
      reviewThreadIds: string[]
    }) => {
      if (!detail) throw new Error('PR detail unavailable')
      await dispatchPrFeedback({
        variables: {
          sessionId,
          input: {
            repoFullName: detail.repoFullName,
            pullRequestNumber: detail.pullRequest.number,
            checkRunIds: input.checkRunIds,
            reviewThreadIds: input.reviewThreadIds,
            customInstruction: input.customInstruction,
            deliveryMode: input.deliveryMode,
          },
        },
      })
    },
    [detail, dispatchPrFeedback, sessionId],
  )

  const feedbackReadOnlyReason = useMemo(
    () =>
      resolvePrFeedbackReadOnlyReason({
        sessionStatus,
        readOnlyReason,
        workspaceReadOnly,
      }),
    [readOnlyReason, sessionStatus, workspaceReadOnly],
  )

  const renderErrorState = (message: string, managementUrl: string | null, onRetry: () => void) => (
    <div className="flex flex-col gap-2 p-4 text-sm" role="alert" data-testid="pr-detail-error">
      <p className="text-destructive-text wrap-anywhere">{message}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          重试
        </Button>
        {managementUrl && (
          <a
            href={managementUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-info-text underline"
            data-testid="pr-detail-management-link"
          >
            前往更新 GitHub 授权
          </a>
        )}
      </div>
    </div>
  )

  if (!pullRequestSummary && summaryErrorInfo) {
    return renderErrorState(summaryErrorInfo.message, summaryManagementLink, () => void refetchSummary())
  }

  if (pullRequestSummary && !detail && detailErrorInfo) {
    return renderErrorState(detailErrorInfo.message, detailManagementLink, () => void refreshDetail())
  }

  if ((!pullRequestSummary && summaryLoading) || (pullRequestSummary && !detail && detailLoading)) {
    return (
      <div className="animate-pulse space-y-3 p-4" data-testid="pr-detail-skeleton">
        <div className="h-5 w-2/3 rounded bg-muted" />
        <div className="h-4 w-1/3 rounded bg-muted" />
        <div className="h-32 w-full rounded bg-muted" />
      </div>
    )
  }

  if (!pullRequestSummary) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 p-6 text-center" data-testid="pr-detail-empty">
        <GitPullRequest className="size-8 text-muted-foreground/50" aria-hidden />
        <p className="text-sm font-medium text-foreground">当前会话分支暂无关联 PR</p>
        <p className="text-xs text-muted-foreground">可在「Git 变更」面板中创建 PR，创建后即可查看 CI Checks 与 Review Threads。</p>
        <Button type="button" variant="outline" size="sm" onClick={() => previewStore.openGit()} data-testid="pr-detail-go-git">
          前往 Git 变更面板
        </Button>
      </div>
    )
  }

  if (!detail) {
    return renderErrorState('PR 详情加载失败', detailManagementLink, () => void refreshDetail())
  }

  const stateVisual = pullRequestStateVisual(detail.pullRequest.state, detail.pullRequest.draft)
  const draftKey = prFeedbackDraftKey({
    sessionId,
    repoFullName: detail.repoFullName,
    pullRequestNumber: detail.pullRequest.number,
  })
  const inlineRefreshError = refreshError ?? (detailError ? detailErrorInfo?.message ?? 'PR 详情刷新失败' : null)
  const inlineRefreshManagementUrl = refreshError ? refreshManagementUrl : detailManagementLink

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" data-testid="pr-detail-panel">
      <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border bg-card/40 px-3 py-2">
        <GitPullRequest className="size-4 shrink-0 text-primary" aria-hidden />
        <span className="min-w-0 font-mono text-xs text-muted-foreground tabular-nums">
          PR #{detail.pullRequest.number}
        </span>
        <Badge
          variant={
            stateVisual.variant === 'neutral'
              ? 'secondary'
              : stateVisual.variant === 'success'
                ? 'success'
                : stateVisual.variant === 'info'
                  ? 'info'
                  : 'destructive'
          }
          size="sm"
        >
          {stateVisual.label}
        </Badge>
        <span className="min-w-0 flex-1 text-xs text-muted-foreground">
          来源：{sourceLabel(detail.source)} · 更新于 {formatFetchedAt(detail.fetchedAt)}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void refreshDetail()}
          disabled={refreshingState}
          aria-label="刷新会话 PR 详情"
          data-testid="pr-detail-refresh"
        >
          <RefreshCw className={`size-3.5 ${refreshingState ? 'animate-spin' : ''}`} aria-hidden />
          刷新
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <GitHubPullRequestDetail
          detail={detail}
          selectedCheckRunIds={selection.checkRunIds}
          selectedReviewThreadIds={selection.reviewThreadIds}
          onToggleCheckRun={handleToggleCheckRun}
          onToggleReviewThread={handleToggleReviewThread}
          selectionDisabled={Boolean(feedbackReadOnlyReason)}
          onRefresh={() => void refreshDetail()}
          refreshing={refreshingState}
          refreshError={inlineRefreshError}
          refreshManagementUrl={inlineRefreshManagementUrl}
          feedbackSlot={
            <PrFeedbackSelector
              detail={detail}
              selection={selection}
              onSelectionChange={handleSelectionChange}
              draftKey={draftKey}
              readOnlyReason={feedbackReadOnlyReason}
              deliveryBusy={refreshing}
              managementUrlFallback={managementUrlFallback}
              onDispatch={handleDispatch}
              onRefresh={refreshDetail}
              onSuccess={handleFeedbackSuccess}
              showTargetSelector={false}
            />
          }
        />
      </div>
    </div>
  )
}
