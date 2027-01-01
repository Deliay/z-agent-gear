import { ExternalLink, Loader2, Plus, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import MarkdownContent from '@/components/session/MarkdownContent'
import {
  formatFetchedAt,
  issueStateVisual,
  sourceLabel,
  type RepoIssueDetailData,
  type TrackerBadgeVariant,
} from '@/lib/github-tracker'

export interface GitHubIssueDetailProps {
  detail: RepoIssueDetailData
  /** 当前工作区/会话只读：禁用创建会话并说明原因 */
  readOnly?: boolean
  /** 更具体的禁用原因（如无写权限/只读工作区） */
  createDisabledReason?: string | null
  creating?: boolean
  onCreateSession?: (detail: RepoIssueDetailData) => void
  /** 创建工作流中（与创建会话忙碌态互不阻塞） */
  creatingWorkflow?: boolean
  onCreateWorkflow?: (detail: RepoIssueDetailData) => void
  /** 创建工作流禁用原因（如无写权限/只读工作区，文案区分创建会话） */
  createWorkflowDisabledReason?: string | null
  onRefresh?: () => void
  refreshing?: boolean
  refreshError?: string | null
  /** 详情刷新失败的权限不足管理链接（仅 GITHUB_SCOPE_INSUFFICIENT 由父级计算） */
  refreshManagementUrl?: string | null
}

function badgeVariant(variant: TrackerBadgeVariant): 'success' | 'warning' | 'info' | 'destructive' | 'secondary' | 'outline' {
  if (variant === 'neutral') return 'secondary'
  return variant
}

function authorName(login: string | null | undefined): string {
  return login && login.trim() !== '' ? login : '未知作者'
}

function labelDotColor(color: string | null | undefined): string | undefined {
  if (!color || !/^[0-9a-fA-F]{6}$/.test(color)) return undefined
  return `#${color}`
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

export default function GitHubIssueDetail({
  detail,
  readOnly = false,
  createDisabledReason,
  creating = false,
  onCreateSession,
  creatingWorkflow = false,
  onCreateWorkflow,
  createWorkflowDisabledReason,
  onRefresh,
  refreshing = false,
  refreshError,
  refreshManagementUrl = null,
}: GitHubIssueDetailProps) {
  const issue = detail.issue
  const stateVisual = issueStateVisual(issue.state)
  const comments = [...detail.comments].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  )
  const disabledReason = readOnly
    ? createDisabledReason || '当前工作区只读，无法创建会话'
    : createDisabledReason || null
  const createDisabled = readOnly || creating || Boolean(disabledReason) || !onCreateSession
  const workflowDisabledReason = readOnly
    ? createWorkflowDisabledReason || '当前工作区只读，无法创建工作流'
    : createWorkflowDisabledReason || null
  const createWorkflowDisabled =
    readOnly || creatingWorkflow || Boolean(workflowDisabledReason) || !onCreateWorkflow

  return (
    <div className="flex min-w-0 flex-col gap-4 p-4" data-testid="github-issue-detail">
      <header className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="shrink-0 font-mono text-sm text-muted-foreground tabular-nums">
            #{issue.number}
          </span>
          <Badge variant={badgeVariant(stateVisual.variant)} size="sm" data-testid="github-issue-state">
            {stateVisual.label}
          </Badge>
          {issue.state === 'CLOSED' && (
            <span className="text-xs text-muted-foreground" data-testid="github-issue-closed-notice">
              该 Issue 当前为已关闭状态
            </span>
          )}
          <div
            className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1.5"
            data-testid="github-issue-actions"
          >
            {onRefresh && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRefresh}
                disabled={refreshing}
                aria-label="刷新 Issue 详情"
                data-testid="github-issue-refresh"
              >
                <RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden />
                刷新
              </Button>
            )}
            <a
              href={issue.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted"
              data-testid="github-issue-external-link"
            >
              <ExternalLink className="size-3.5" aria-hidden />
              在 GitHub 打开
            </a>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onCreateWorkflow?.(detail)}
              disabled={createWorkflowDisabled}
              title={workflowDisabledReason ?? '基于当前 Issue 创建工作流'}
              data-testid="github-issue-create-workflow"
            >
              {creatingWorkflow ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <Plus className="size-3.5" aria-hidden />
              )}
              {creatingWorkflow ? '创建中…' : '创建工作流'}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => onCreateSession?.(detail)}
              disabled={createDisabled}
              title={disabledReason ?? '创建独立 Worktree 会话并加入 Issue 上下文'}
              data-testid="github-issue-create-session"
            >
              {creating ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Plus className="size-3.5" aria-hidden />}
              {creating ? '创建中…' : '创建会话处理此 Issue'}
            </Button>
          </div>
        </div>
        <h2 className="min-w-0 text-lg font-semibold text-foreground wrap-anywhere" data-testid="github-issue-title">
          {issue.title}
        </h2>
        {disabledReason && (
          <p className="text-xs text-muted-foreground" data-testid="github-issue-create-disabled-reason">
            {disabledReason}
          </p>
        )}
        {workflowDisabledReason && workflowDisabledReason !== disabledReason && (
          <p
            className="text-xs text-muted-foreground"
            data-testid="github-issue-create-workflow-disabled-reason"
          >
            {workflowDisabledReason}
          </p>
        )}
        {refreshError && (
          <div
            className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive-text"
            role="alert"
            data-testid="github-issue-refresh-error"
          >
            <span className="min-w-0 flex-1 wrap-anywhere">{refreshError}</span>
            {onRefresh && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRefresh}
                disabled={refreshing}
                data-testid="github-issue-refresh-retry"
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
                data-testid="github-issue-refresh-management-link"
              >
                前往更新 GitHub 授权
              </a>
            )}
          </div>
        )}
      </header>

      <div className="flex min-w-0 flex-wrap items-center gap-2 border-y border-border py-2 text-xs text-muted-foreground">
        {issue.authorAvatarUrl && (
          <img
            src={issue.authorAvatarUrl}
            alt={`${authorName(issue.authorLogin)} 头像`}
            className="size-5 shrink-0 rounded-full border border-border"
            loading="lazy"
          />
        )}
        <span className="font-medium text-foreground" data-testid="github-issue-author">
          {authorName(issue.authorLogin)}
        </span>
        {issue.labels.map((label) => (
          <span
            key={label.name}
            className="inline-flex min-w-0 items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-xs text-foreground"
            title={label.description ?? label.name}
          >
            {labelDotColor(label.color) && (
              <span
                className="size-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: labelDotColor(label.color) }}
                aria-hidden
              />
            )}
            <span className="max-w-48 truncate">{label.name}</span>
          </span>
        ))}
        <span className="tabular-nums">评论 {issue.commentCount}</span>
        <span className="tabular-nums">创建于 {formatDate(issue.createdAt)}</span>
        <span className="tabular-nums">更新于 {formatDate(issue.updatedAt)}</span>
      </div>

      <div className="min-w-0 overflow-x-auto rounded-lg border border-border bg-card p-3" data-testid="github-issue-body">
        {detail.body.trim() ? (
          <MarkdownContent content={detail.body} />
        ) : (
          <p className="text-sm text-muted-foreground">暂无正文</p>
        )}
      </div>

      <section className="min-w-0 space-y-2" aria-label="Issue 评论" data-testid="github-issue-comments">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-foreground">评论</h3>
          <span className="text-xs text-muted-foreground tabular-nums">{comments.length}</span>
        </div>
        {comments.length === 0 ? (
          <p className="text-sm text-muted-foreground">暂无评论</p>
        ) : (
          <ul className="space-y-2">
            {comments.map((comment) => (
              <li key={comment.id} className="min-w-0 rounded-lg border border-border bg-card p-3" data-testid="github-issue-comment">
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
        {detail.commentsTruncated && (
          <p
            className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-text wrap-anywhere"
            data-testid="github-issue-comments-truncated"
          >
            评论过多，仅展示部分评论。
            <a href={issue.url} target="_blank" rel="noopener noreferrer" className="ml-1 underline">
              前往 GitHub 查看全部
            </a>
          </p>
        )}
      </section>

      <footer className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="github-issue-source">
        <span>来源：{sourceLabel(detail.source)}</span>
        <span aria-hidden>·</span>
        <span className="tabular-nums">更新于 {formatFetchedAt(detail.fetchedAt)}</span>
        <span aria-hidden>·</span>
        <span className="wrap-anywhere">{detail.repoFullName}</span>
      </footer>
    </div>
  )
}
