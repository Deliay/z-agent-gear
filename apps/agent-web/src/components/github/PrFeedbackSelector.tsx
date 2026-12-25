import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { CheckSquare, Loader2, RotateCw, Send } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  extractGitHubTrackerError,
  githubTrackerErrorMessage,
  resolveGitHubManagementUrl,
} from '@/lib/github-tracker-errors'
import {
  isSelectableCheckRun,
  isSelectableReviewThread,
  PR_FEEDBACK_MAX_INSTRUCTION_LENGTH,
  prTargetSessionStatusLabel,
  reconcileSelection,
  type PrFeedbackSelection,
  type PrTargetSession,
  type RepoPullRequestDetailData,
} from '@/lib/github-tracker'

export interface PrFeedbackDispatchInput {
  deliveryMode: 'QUEUE' | 'STEER'
  customInstruction: string | null
  checkRunIds: string[]
  reviewThreadIds: string[]
}

export interface PrFeedbackSelectorProps {
  detail: RepoPullRequestDetailData
  selection: PrFeedbackSelection
  onSelectionChange: (next: PrFeedbackSelection) => void
  /** 草稿隔离键（按会话 / 项目 PR 维度） */
  draftKey: string
  /** 具体中文只读原因；非 null 时展示原因并禁用回传按钮 */
  readOnlyReason?: string | null
  deliveryBusy?: boolean
  /** GITHUB_SCOPE_INSUFFICIENT 缺少 extensions.managementUrl 时的账号安装兜底地址 */
  managementUrlFallback?: string | null
  onDispatch: (input: PrFeedbackDispatchInput) => Promise<unknown> | unknown
  onRefresh?: () => void | Promise<unknown>
  showTargetSelector?: boolean
  targetSessions?: ReadonlyArray<PrTargetSession>
  targetSessionsError?: string | null
  onRefreshTargetSessions?: () => void | Promise<unknown>
  targetSessionId?: string | null
  onTargetSessionChange?: (sessionId: string) => void
  onSuccess?: (deliveryMode: 'QUEUE' | 'STEER') => void
}

function readDraft(draftKey: string): string {
  try {
    if (typeof localStorage === 'undefined') return ''
    return localStorage.getItem(draftKey) ?? ''
  } catch {
    return ''
  }
}

function writeDraft(draftKey: string, value: string): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (value === '') localStorage.removeItem(draftKey)
    else localStorage.setItem(draftKey, value)
  } catch {
    // 隐私模式/配额不足时忽略，仅本次会话生效
  }
}

export default function PrFeedbackSelector({
  detail,
  selection,
  onSelectionChange,
  draftKey,
  readOnlyReason = null,
  deliveryBusy = false,
  managementUrlFallback = null,
  onDispatch,
  onRefresh,
  showTargetSelector = false,
  targetSessions = [],
  targetSessionsError = null,
  onRefreshTargetSessions,
  targetSessionId = null,
  onTargetSessionChange,
  onSuccess,
}: PrFeedbackSelectorProps) {
  const [instruction, setInstruction] = useState(() => readDraft(draftKey))
  const [submittingMode, setSubmittingMode] = useState<'QUEUE' | 'STEER' | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [errorManagementUrl, setErrorManagementUrl] = useState<string | null>(null)
  const [staleNotice, setStaleNotice] = useState(false)
  const [removedNotice, setRemovedNotice] = useState<string | null>(null)
  const staleSignatureRef = useRef<string | null>(null)
  const detailSignature = `${detail.repoFullName}|${detail.pullRequest.number}|${detail.fetchedAt}|${detail.checkRuns
    .map((run) => `${run.id}:${run.status}:${run.conclusion ?? ''}`)
    .join(',')}|${detail.reviewThreads.map((thread) => `${thread.id}:${String(thread.isResolved)}`).join(',')}`

  useEffect(() => {
    setInstruction(readDraft(draftKey))
    setErrorMessage(null)
    setErrorManagementUrl(null)
    setStaleNotice(false)
    staleSignatureRef.current = null
    setRemovedNotice(null)
  }, [draftKey])

  // stale 错误提示在父级刷新并取回新详情后清除，不持续残留
  useEffect(() => {
    if (!staleNotice) {
      staleSignatureRef.current = null
      return
    }
    if (staleSignatureRef.current === null) {
      staleSignatureRef.current = detailSignature
      return
    }
    if (staleSignatureRef.current !== detailSignature) {
      staleSignatureRef.current = null
      setStaleNotice(false)
      setErrorMessage(null)
    }
  }, [detailSignature, staleNotice])

  useEffect(() => {
    writeDraft(draftKey, instruction)
  }, [draftKey, instruction])

  // 刷新/轮询后保留仍有效的勾选，自动取消失效项并提示
  useEffect(() => {
    const result = reconcileSelection(detail, selection)
    const changed =
      result.selection.checkRunIds.length !== selection.checkRunIds.length ||
      result.selection.reviewThreadIds.length !== selection.reviewThreadIds.length ||
      result.selection.checkRunIds.some((id, index) => selection.checkRunIds[index] !== id) ||
      result.selection.reviewThreadIds.some((id, index) => selection.reviewThreadIds[index] !== id)
    if (changed) onSelectionChange(result.selection)
    if (result.removedCount > 0) {
      setRemovedNotice(`已自动取消 ${result.removedCount} 项已失效或已解决的勾选`)
    }
  }, [detail, selection, onSelectionChange])

  const selectableCheckIds = useMemo(
    () => detail.checkRuns.filter((run) => isSelectableCheckRun(run)).map((run) => run.id),
    [detail.checkRuns],
  )
  const selectableThreadIds = useMemo(
    () => detail.reviewThreads.filter((thread) => isSelectableReviewThread(thread)).map((thread) => thread.id),
    [detail.reviewThreads],
  )
  const allSelectableSelected =
    selectableCheckIds.length + selectableThreadIds.length > 0 &&
    selectableCheckIds.every((id) => selection.checkRunIds.includes(id)) &&
    selectableThreadIds.every((id) => selection.reviewThreadIds.includes(id))
  const selectedCount = selection.checkRunIds.length + selection.reviewThreadIds.length
  const trimmedInstruction = instruction.trim()
  const hasFeedback = selectedCount > 0 || trimmedInstruction.length > 0
  const busy = deliveryBusy || submittingMode !== null
  const targetLoadFailed = showTargetSelector && Boolean(targetSessionsError)
  const noTargetSessions = showTargetSelector && !targetLoadFailed && targetSessions.length === 0
  const missingTarget = showTargetSelector && !targetLoadFailed && !targetSessionId
  const disabled =
    Boolean(readOnlyReason) || !hasFeedback || noTargetSessions || missingTarget || targetLoadFailed || busy
  const disabledReason = readOnlyReason
    ? readOnlyReason
    : targetLoadFailed
      ? '目标会话加载失败，请重试'
      : noTargetSessions
        ? '请先打开与 PR 分支匹配的会话，或从 Issue 创建会话'
        : missingTarget
          ? '请选择目标会话'
          : !hasFeedback
            ? '请至少选择一项反馈或填写补充说明'
            : null

  const handleSelectAll = () => {
    if (allSelectableSelected) {
      onSelectionChange({ checkRunIds: [], reviewThreadIds: [] })
      return
    }
    onSelectionChange({ checkRunIds: selectableCheckIds, reviewThreadIds: selectableThreadIds })
  }

  const handleDispatch = useCallback(
    async (deliveryMode: 'QUEUE' | 'STEER') => {
      if (disabled) return
      setSubmittingMode(deliveryMode)
      setErrorMessage(null)
      setErrorManagementUrl(null)
      setStaleNotice(false)
      try {
        await onDispatch({
          deliveryMode,
          customInstruction: trimmedInstruction || null,
          checkRunIds: [...selection.checkRunIds],
          reviewThreadIds: [...selection.reviewThreadIds],
        })
        toast.success(deliveryMode === 'STEER' ? '已立即纠偏并发送反馈' : '已加入队列并发送反馈')
        onSelectionChange({ checkRunIds: [], reviewThreadIds: [] })
        setInstruction('')
        writeDraft(draftKey, '')
        setRemovedNotice(null)
        onSuccess?.(deliveryMode)
      } catch (error) {
        const info = extractGitHubTrackerError(error)
        if (info.code === 'GITHUB_FEEDBACK_STALE' || info.rawMessage === 'GITHUB_FEEDBACK_STALE') {
          setStaleNotice(true)
          setErrorMessage(githubTrackerErrorMessage('GITHUB_FEEDBACK_STALE'))
          setErrorManagementUrl(null)
          toast.error(githubTrackerErrorMessage('GITHUB_FEEDBACK_STALE'))
          void onRefresh?.()
        } else {
          setErrorMessage(info.message)
          if (info.code === 'GITHUB_SCOPE_INSUFFICIENT') {
            setErrorManagementUrl(
              resolveGitHubManagementUrl(
                info,
                managementUrlFallback
                  ? [{ installations: [{ managementUrl: managementUrlFallback }] }]
                  : undefined,
              ) ?? null,
            )
          } else {
            setErrorManagementUrl(null)
          }
          toast.error(info.message)
        }
      } finally {
        setSubmittingMode(null)
      }
    },
    [
      disabled,
      draftKey,
      managementUrlFallback,
      onDispatch,
      onRefresh,
      onSelectionChange,
      onSuccess,
      selection,
      trimmedInstruction,
    ],
  )

  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="pr-feedback-selector">
      {readOnlyReason && (
        <div
          className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-text wrap-anywhere"
          data-testid="pr-feedback-readonly-reason"
        >
          {readOnlyReason}
        </div>
      )}
      {staleNotice && (
        <div
          className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-text"
          data-testid="pr-feedback-stale-notice"
        >
          所选反馈已更新或已解决，正在刷新 PR 详情，请重新选择。
        </div>
      )}
      {removedNotice && (
        <div
          className="rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-text"
          data-testid="pr-feedback-removed-notice"
        >
          {removedNotice}
        </div>
      )}
      {errorMessage && !staleNotice && (
        <div
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive-text wrap-anywhere"
          role="alert"
          data-testid="pr-feedback-error"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">{errorMessage}</span>
          {errorManagementUrl && (
            <a
              href={errorManagementUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1 text-info-text underline"
              data-testid="pr-feedback-management-link"
            >
              前往更新 GitHub 授权
            </a>
          )}
        </div>
      )}

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleSelectAll}
          disabled={Boolean(readOnlyReason) || busy || selectableCheckIds.length + selectableThreadIds.length === 0}
          data-testid="pr-feedback-select-all"
        >
          <CheckSquare className="size-3.5" aria-hidden />
          {allSelectableSelected ? '取消全选' : '全选未解决反馈'}
        </Button>
        <span className="text-xs text-muted-foreground tabular-nums" data-testid="pr-feedback-selected-count">
          已选 {selectedCount} 项
        </span>
        {onRefresh && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void onRefresh()}
            disabled={busy}
            aria-label="刷新 PR 反馈"
            data-testid="pr-feedback-refresh"
            className="ml-auto"
          >
            <RotateCw className="size-3.5" aria-hidden />
            刷新
          </Button>
        )}
      </div>

      {showTargetSelector && (
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor="pr-feedback-target-session" className="text-xs font-medium text-foreground">
            目标会话
          </label>
          <select
            id="pr-feedback-target-session"
            data-testid="pr-feedback-target-session"
            className="h-8 min-w-0 w-full rounded-md border border-input bg-card px-2 text-sm text-foreground"
            value={targetSessionId ?? ''}
            onChange={(event) => onTargetSessionChange?.(event.target.value)}
            disabled={busy || targetLoadFailed || targetSessions.length === 0}
          >
            <option value="">选择目标会话</option>
            {targetSessions.map((session) => (
              <option key={session.id} value={session.id}>
                {session.title || '未命名会话'} · {session.worktreeBranch || '默认分支'} · {prTargetSessionStatusLabel(session.status)}
              </option>
            ))}
          </select>
          {targetLoadFailed && (
            <div
              className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive-text"
              role="alert"
              data-testid="pr-feedback-target-error"
            >
              <span className="min-w-0 flex-1 wrap-anywhere">{targetSessionsError}</span>
              {onRefreshTargetSessions && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void onRefreshTargetSessions()}
                  data-testid="pr-feedback-target-retry"
                >
                  重试
                </Button>
              )}
            </div>
          )}
          {noTargetSessions && (
            <p className="text-xs text-muted-foreground" data-testid="pr-feedback-target-empty">
              请先打开与 PR 分支匹配的会话，或从 Issue 创建会话
            </p>
          )}
        </div>
      )}

      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="pr-feedback-instruction" className="text-xs font-medium text-foreground">
            补充说明（可选）
          </label>
          <span className="text-xs text-muted-foreground tabular-nums" data-testid="pr-feedback-instruction-count">
            {instruction.length}/{PR_FEEDBACK_MAX_INSTRUCTION_LENGTH}
          </span>
        </div>
        <Textarea
          id="pr-feedback-instruction"
          data-testid="pr-feedback-instruction"
          value={instruction}
          maxLength={PR_FEEDBACK_MAX_INSTRUCTION_LENGTH}
          rows={2}
          placeholder="补充修复要求（最多 2000 字符），刷新或切换页签不会丢失"
          onChange={(event) => setInstruction(event.target.value)}
          disabled={busy}
          className="min-h-14 resize-y"
        />
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">
          「加入队列」在当前回合结束后按序处理；「立即纠偏」会中断当前生成并优先处理本次反馈。
        </p>
        <Button
          type="button"
          size="sm"
          onClick={() => void handleDispatch('QUEUE')}
          disabled={disabled}
          title={disabledReason ?? undefined}
          data-testid="pr-feedback-queue"
        >
          {submittingMode === 'QUEUE' ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <Send className="size-3.5" aria-hidden />
          )}
          加入队列
        </Button>
        <Button
          type="button"
          size="sm"
          variant="warning"
          onClick={() => void handleDispatch('STEER')}
          disabled={disabled}
          title={disabledReason ?? undefined}
          data-testid="pr-feedback-steer"
        >
          {submittingMode === 'STEER' ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <Send className="size-3.5" aria-hidden />
          )}
          立即纠偏
        </Button>
      </div>
      {disabledReason && !readOnlyReason && (
        <p className="text-xs text-muted-foreground" data-testid="pr-feedback-disabled-reason">
          {disabledReason}
        </p>
      )}
    </div>
  )
}
