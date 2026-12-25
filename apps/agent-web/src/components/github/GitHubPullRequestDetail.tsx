import { useMemo, useState, type ReactNode } from 'react'
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitPullRequest,
  RefreshCw,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import MarkdownContent from '@/components/session/MarkdownContent'
import {
  checkRunVisual,
  formatFetchedAt,
  isFailureConclusion,
  isSelectableCheckRun,
  isSelectableReviewThread,
  pullRequestStateVisual,
  sourceLabel,
  type RepoCheckRunData,
  type RepoPullRequestDetailData,
  type RepoReviewThreadData,
  type TrackerBadgeVariant,
} from '@/lib/github-tracker'

export interface GitHubPullRequestDetailProps {
  detail: RepoPullRequestDetailData
  selectedCheckRunIds?: ReadonlyArray<string>
  selectedReviewThreadIds?: ReadonlyArray<string>
  onToggleCheckRun?: (id: string, checked: boolean) => void
  onToggleReviewThread?: (id: string, checked: boolean) => void
  /** 禁用所有勾选（如会话只读/提交中） */
  selectionDisabled?: boolean
  /** 底部反馈选择器（吸底栏） */
  feedbackSlot?: ReactNode
  onRefresh?: () => void
  refreshing?: boolean
  refreshError?: string | null
  /** 刷新失败的权限不足管理链接（仅 GITHUB_SCOPE_INSUFFICIENT 由父级计算） */
  refreshManagementUrl?: string | null
}

function badgeVariant(variant: TrackerBadgeVariant): 'success' | 'warning' | 'info' | 'destructive' | 'secondary' | 'outline' {
  if (variant === 'neutral') return 'secondary'
  return variant
}

function authorName(login: string | null | undefined): string {
  return login && login.trim() !== '' ? login : '未知作者'
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '未知时间'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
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

function sortCheckRuns(checkRuns: ReadonlyArray<RepoCheckRunData>): RepoCheckRunData[] {
  return [...checkRuns].sort((a, b) => {
    const aFailed = isFailureConclusion(a.conclusion) ? 0 : 1
    const bFailed = isFailureConclusion(b.conclusion) ? 0 : 1
    if (aFailed !== bFailed) return aFailed - bFailed
    const aTime = a.completedAt ? new Date(a.completedAt).getTime() : 0
    const bTime = b.completedAt ? new Date(b.completedAt).getTime() : 0
    if (aTime !== bTime) return bTime - aTime
    return a.name.localeCompare(b.name)
  })
}

function sortReviewThreads(threads: ReadonlyArray<RepoReviewThreadData>): RepoReviewThreadData[] {
  return [...threads].sort((a, b) => Number(a.isResolved) - Number(b.isResolved))
}

export default function GitHubPullRequestDetail({
  detail,
  selectedCheckRunIds = [],
  selectedReviewThreadIds = [],
  onToggleCheckRun,
  onToggleReviewThread,
  selectionDisabled = false,
  feedbackSlot,
  onRefresh,
  refreshing = false,
  refreshError,
  refreshManagementUrl = null,
}: GitHubPullRequestDetailProps) {
  const pullRequest = detail.pullRequest
  const stateVisual = pullRequestStateVisual(pullRequest.state, pullRequest.draft)
  const checkRuns = useMemo(() => sortCheckRuns(detail.checkRuns), [detail.checkRuns])
  const reviewThreads = useMemo(() => sortReviewThreads(detail.reviewThreads), [detail.reviewThreads])
  const comments = useMemo(
    () => [...detail.comments].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
    [detail.comments],
  )
  const selectedChecks = useMemo(() => new Set(selectedCheckRunIds), [selectedCheckRunIds])
  const selectedThreads = useMemo(() => new Set(selectedReviewThreadIds), [selectedReviewThreadIds])
  const [expandedChecks, setExpandedChecks] = useState<Set<string>>(new Set())
  const [expandedDiffs, setExpandedDiffs] = useState<Set<string>>(new Set())
  const [revealedResolved, setRevealedResolved] = useState<Set<string>>(new Set())
  const [revealedReplies, setRevealedReplies] = useState<Set<string>>(new Set())

  const toggleSet = (setter: (updater: (prev: Set<string>) => Set<string>) => void, id: string): void => {
    setter((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col" data-testid="github-pr-detail">
      <div className="min-h-0 flex-1 space-y-4 p-4">
        <header className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="inline-flex shrink-0 items-center gap-1 font-mono text-sm text-muted-foreground tabular-nums">
              <GitPullRequest className="size-4" aria-hidden />
              #{pullRequest.number}
            </span>
            <Badge variant={badgeVariant(stateVisual.variant)} size="sm" data-testid="github-pr-state">
              {stateVisual.label}
            </Badge>
            {pullRequest.draft && pullRequest.state === 'OPEN' && (
              <Badge variant="secondary" size="sm" data-testid="github-pr-draft-badge">
                草稿
              </Badge>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {onRefresh && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onRefresh}
                  disabled={refreshing}
                  aria-label="刷新 PR 详情"
                  data-testid="github-pr-refresh"
                >
                  <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
                  刷新
                </Button>
              )}
              <a
                href={pullRequest.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted"
                data-testid="github-pr-external-link"
              >
                <ExternalLink className="size-3.5" aria-hidden />
                在 GitHub 打开
              </a>
            </div>
          </div>
          <h2 className="min-w-0 text-lg font-semibold text-foreground wrap-anywhere" data-testid="github-pr-title">
            {pullRequest.title}
          </h2>
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex min-w-0 items-center gap-1 rounded-md bg-muted/60 px-2 py-0.5 font-mono">
              <span className="max-w-48 truncate" title={pullRequest.headBranch}>{pullRequest.headBranch}</span>
              <span aria-hidden>→</span>
              <span className="max-w-48 truncate" title={pullRequest.baseBranch}>{pullRequest.baseBranch}</span>
            </span>
            {pullRequest.authorAvatarUrl && (
              <img
                src={pullRequest.authorAvatarUrl}
                alt={`${authorName(pullRequest.authorLogin)} 头像`}
                className="size-5 shrink-0 rounded-full border border-border"
                loading="lazy"
              />
            )}
            <span className="font-medium text-foreground" data-testid="github-pr-author">
              {authorName(pullRequest.authorLogin)}
            </span>
            <span className="tabular-nums">更新于 {formatDate(pullRequest.updatedAt)}</span>
          </div>
          {refreshError && (
            <div
              className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive-text"
              role="alert"
              data-testid="github-pr-refresh-error"
            >
              <span className="min-w-0 flex-1 wrap-anywhere">{refreshError}</span>
              {onRefresh && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onRefresh}
                  disabled={refreshing}
                  data-testid="github-pr-refresh-retry"
                >
                  重试
                </Button>
              )}
              {refreshManagementUrl && (
                <a
                  href={refreshManagementUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 text-info-text underline"
                  data-testid="github-pr-refresh-management-link"
                >
                  前往更新 GitHub 授权
                </a>
              )}
            </div>
          )}
        </header>

        <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
          <span className="tabular-nums" data-testid="github-pr-stat-files">文件 {detail.changedFiles}</span>
          <span className="tabular-nums text-success-text" data-testid="github-pr-stat-additions">+{detail.additions}</span>
          <span className="tabular-nums text-destructive-text" data-testid="github-pr-stat-deletions">−{detail.deletions}</span>
          <span className="tabular-nums" data-testid="github-pr-stat-commits">提交 {detail.commits}</span>
          <span className="ml-auto text-xs text-muted-foreground">
            来源：{sourceLabel(detail.source)} · 更新于 {formatFetchedAt(detail.fetchedAt)}
          </span>
        </div>

        <div className="min-w-0 overflow-x-auto rounded-lg border border-border bg-card p-3" data-testid="github-pr-body">
          {detail.body.trim() ? (
            <MarkdownContent content={detail.body} />
          ) : (
            <p className="text-sm text-muted-foreground">暂无正文</p>
          )}
        </div>

        <section className="min-w-0 space-y-2" aria-label="CI Checks" data-testid="github-pr-checks">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">CI Checks</h3>
            <span className="text-xs text-muted-foreground tabular-nums">{checkRuns.length}</span>
          </div>
          {checkRuns.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="github-pr-checks-empty">暂无检查项</p>
          ) : (
            <ul className="space-y-2">
              {checkRuns.map((run) => {
                const selectable = isSelectableCheckRun(run)
                const visual = checkRunVisual(run)
                const summaryText = run.failureExcerpt?.trim() || run.summary?.trim() || ''
                const hasExcerpt = Boolean(summaryText)
                const expanded = expandedChecks.has(run.id)
                return (
                  <li
                    key={run.id}
                    className={`min-w-0 rounded-lg border p-2.5 ${
                      isFailureConclusion(run.conclusion)
                        ? 'border-destructive/30 bg-destructive/5'
                        : 'border-border bg-card'
                    }`}
                    data-testid="github-pr-check-run"
                    data-check-id={run.id}
                    data-check-selectable={selectable}
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      <Checkbox
                        checked={selectedChecks.has(run.id)}
                        disabled={!selectable || selectionDisabled}
                        onCheckedChange={(checked) => {
                          if (selectable && !selectionDisabled) onToggleCheckRun?.(run.id, checked === true)
                        }}
                        aria-label={`选择检查项 ${run.name}`}
                        data-testid={`github-pr-check-checkbox-${run.id}`}
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="min-w-0 font-medium text-sm text-foreground wrap-anywhere">{run.name}</span>
                          <Badge variant={badgeVariant(visual.variant)} size="sm">{visual.label}</Badge>
                          {run.status !== 'COMPLETED' && (
                            <span className="text-xs text-muted-foreground">{checkStatusText(run.status)}</span>
                          )}
                          {run.url && (
                            <a
                              href={run.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs text-info-text hover:underline"
                            >
                              <ExternalLink className="size-3" aria-hidden />
                              查看
                            </a>
                          )}
                        </div>
                        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="tabular-nums">{formatDate(run.completedAt ?? run.startedAt)}</span>
                          {hasExcerpt && (
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 text-xs text-info-text hover:underline"
                              onClick={() => toggleSet(setExpandedChecks, run.id)}
                              aria-expanded={expanded}
                            >
                              {expanded ? <ChevronDown className="size-3" aria-hidden /> : <ChevronRight className="size-3" aria-hidden />}
                              {expanded ? '收起摘要' : '展开摘要'}
                            </button>
                          )}
                          {!selectable && (
                            <span data-testid="github-pr-check-non-selectable">
                              {run.status !== 'COMPLETED' ? '检查进行中，暂不可选择' : '非失败类检查项不可选'}
                            </span>
                          )}
                        </div>
                        {hasExcerpt && expanded && (
                          <pre
                            className="max-h-64 min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-code p-2 font-mono text-xs text-code-foreground"
                            data-testid="github-pr-check-excerpt"
                          >
                            {summaryText}
                          </pre>
                        )}
                        {isFailureConclusion(run.conclusion) && !hasExcerpt && (
                          <p className="text-xs text-muted-foreground">
                            失败摘录不可用，回传时服务端将尝试获取日志尾部。
                          </p>
                        )}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {detail.checkRunsTruncated && (
            <p
              className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-text"
              data-testid="github-pr-checks-truncated"
            >
              Check 数量超过单次读取上限（100 条），仅展示部分检查项，可前往 GitHub 查看全部。
            </p>
          )}
        </section>

        <section className="min-w-0 space-y-2" aria-label="Review Threads" data-testid="github-pr-threads">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">Review Threads</h3>
            <span className="text-xs text-muted-foreground tabular-nums">{reviewThreads.length}</span>
          </div>
          {reviewThreads.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="github-pr-threads-empty">暂无 Review Threads</p>
          ) : (
            <ul className="space-y-2">
              {reviewThreads.map((thread) => {
                const selectable = isSelectableReviewThread(thread)
                const resolvedRevealed = revealedResolved.has(thread.id)
                const diffExpanded = expandedDiffs.has(thread.id)
                const repliesExpanded = revealedReplies.has(thread.id)
                const replies = thread.comments.slice(1)
                const location = `${thread.path}:${thread.line != null ? thread.line : '行号不可用'}`
                const content = (
                  <div className="space-y-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{authorName(thread.authorLogin)}</span>
                      {thread.line == null && (
                        <Badge variant="secondary" size="sm" data-testid="github-pr-thread-line-unavailable">
                          行号不可用
                        </Badge>
                      )}
                      {thread.isOutdated && (
                        <Badge variant="secondary" size="sm" data-testid="github-pr-thread-outdated">
                          已过期
                        </Badge>
                      )}
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-info-text hover:underline"
                        onClick={() => toggleSet(setExpandedDiffs, thread.id)}
                        aria-expanded={diffExpanded}
                        data-testid={`github-pr-thread-diff-toggle-${thread.id}`}
                      >
                        {diffExpanded ? <ChevronDown className="size-3" aria-hidden /> : <ChevronRight className="size-3" aria-hidden />}
                        {diffExpanded ? '收起 Diff' : '展开 Diff'}
                      </button>
                      {thread.url && (
                        <a
                          href={thread.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="ml-auto inline-flex items-center gap-1 text-info-text hover:underline"
                        >
                          <ExternalLink className="size-3" aria-hidden />
                          查看
                        </a>
                      )}
                    </div>
                    {diffExpanded && (
                      <pre
                        className="max-h-64 min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-code p-2 font-mono text-xs text-code-foreground"
                        data-testid="github-pr-thread-diff"
                      >
                        {thread.diffHunk}
                      </pre>
                    )}
                    <div className="min-w-0 overflow-x-auto rounded-md border border-border bg-card p-2">
                      <MarkdownContent content={thread.body || thread.comments[0]?.body || ''} />
                    </div>
                    {replies.length > 0 && (
                      <div>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 text-xs text-info-text hover:underline"
                          onClick={() => toggleSet(setRevealedReplies, thread.id)}
                          aria-expanded={repliesExpanded}
                          data-testid={`github-pr-thread-replies-toggle-${thread.id}`}
                        >
                          {repliesExpanded ? <ChevronDown className="size-3" aria-hidden /> : <ChevronRight className="size-3" aria-hidden />}
                          {repliesExpanded ? '收起回复' : `查看回复（${replies.length}）`}
                        </button>
                        {repliesExpanded && (
                          <ul className="mt-1.5 space-y-1.5 border-l-2 border-border pl-2" data-testid="github-pr-thread-replies">
                            {replies.map((reply) => (
                              <li key={reply.id} className="min-w-0 text-xs">
                                <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                                  <span className="font-medium text-foreground">{authorName(reply.authorLogin)}</span>
                                  <span className="tabular-nums">{formatDate(reply.createdAt)}</span>
                                </div>
                                <div className="min-w-0 overflow-x-auto">
                                  <MarkdownContent content={reply.body} />
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                )

                return (
                  <li
                    key={thread.id}
                    className={`min-w-0 rounded-lg border p-2.5 ${
                      thread.isResolved ? 'border-border bg-muted/20' : 'border-warning/30 bg-warning/5'
                    }`}
                    data-testid="github-pr-review-thread"
                    data-thread-id={thread.id}
                    data-thread-resolved={thread.isResolved}
                    data-thread-selectable={selectable}
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      <Checkbox
                        checked={selectedThreads.has(thread.id)}
                        disabled={!selectable || selectionDisabled}
                        onCheckedChange={(checked) => {
                          if (selectable && !selectionDisabled) onToggleReviewThread?.(thread.id, checked === true)
                        }}
                        aria-label={`选择评论线程 ${location}`}
                        data-testid={`github-pr-thread-checkbox-${thread.id}`}
                      />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="min-w-0 font-mono text-xs text-foreground break-all" data-testid="github-pr-thread-path">
                            {location}
                          </span>
                          <Badge variant={thread.isResolved ? 'secondary' : 'warning'} size="sm">
                            {thread.isResolved ? '已解决' : '未解决'}
                          </Badge>
                          {thread.isResolved && (
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 text-xs text-info-text hover:underline"
                              onClick={() => toggleSet(setRevealedResolved, thread.id)}
                              aria-expanded={resolvedRevealed}
                              data-testid={`github-pr-thread-resolved-toggle-${thread.id}`}
                            >
                              {resolvedRevealed ? <ChevronDown className="size-3" aria-hidden /> : <ChevronRight className="size-3" aria-hidden />}
                              {resolvedRevealed ? '收起' : '展开'}
                            </button>
                          )}
                        </div>
                        {thread.isResolved ? (
                          resolvedRevealed ? content : null
                        ) : (
                          content
                        )}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {detail.reviewThreadsTruncated && (
            <p
              className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-text"
              data-testid="github-pr-threads-truncated"
            >
              Review Threads 数量超过单次读取上限（100 条），仅展示部分条目，可前往 GitHub 查看全部。
            </p>
          )}
        </section>

        <section className="min-w-0 space-y-2" aria-label="PR 评论" data-testid="github-pr-comments">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">评论</h3>
            <span className="text-xs text-muted-foreground tabular-nums">{comments.length}</span>
          </div>
          {comments.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="github-pr-comments-empty">暂无评论</p>
          ) : (
            <ul className="space-y-2">
              {comments.map((comment) => (
                <li key={comment.id} className="min-w-0 rounded-lg border border-border bg-card p-3" data-testid="github-pr-comment">
                  <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{authorName(comment.authorLogin)}</span>
                    <span className="tabular-nums">{formatDate(comment.createdAt)}</span>
                    {comment.url && (
                      <a
                        href={comment.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-auto text-info-text hover:underline"
                      >
                        查看
                      </a>
                    )}
                  </div>
                  <div className="min-w-0 overflow-x-auto">
                    <MarkdownContent content={comment.body} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {feedbackSlot && (
        <div className="sticky bottom-0 z-10 shrink-0 border-t border-border bg-card/95 p-3 backdrop-blur" data-testid="github-pr-feedback-slot">
          {feedbackSlot}
        </div>
      )}
    </div>
  )
}

function checkStatusText(status: 'QUEUED' | 'IN_PROGRESS' | 'COMPLETED'): string {
  if (status === 'QUEUED') return '排队中'
  if (status === 'IN_PROGRESS') return '进行中'
  return '已完成'
}
