import { memo, useEffect, useState } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import {
  AlertCircle,
  Bot,
  Clock,
  Flag,
  GitPullRequest,
  Loader2,
  MessageSquare,
  RotateCcw,
  ShieldAlert,
  User,
} from 'lucide-react'
import {
  formatQueuedAt,
  nodeStatusLabel,
  nodeStatusVisual,
  workflowNodeQueueText,
} from '../WorkflowNodeTreeConstants'
import { useNodeSessionActivity, type NodeLiveActivity } from '@/hooks/useNodeSessionActivity'
import { ResourceChips } from './ResourceChip'
import { nodeDurationText } from './node-duration'
import { MAX_NODE_PULL_REQUESTS, type WorkflowGraphNode } from './graph-layout'

export type WorkflowNodeCardNode = WorkflowGraphNode

const TYPE_ICON = {
  AI: Bot,
  HUMAN: User,
  FLAG: Flag,
} as const

const TYPE_LABEL = {
  AI: 'AI 节点',
  HUMAN: '人类节点',
  FLAG: '旗帜节点',
} as const

/**
 * 动态活动行：思考「思考中...」、工具调用「执行中: {工具标题}」、文本输出「正在汇总结果…」；
 * 不渲染正文（避免长文本撑高卡片）。运行中实时反馈必须保留（PR #776 评审提示 1）。
 */
function liveActivityLabel(activity: NodeLiveActivity | null): string {
  if (activity?.kind === 'tool_call') {
    return activity.text ? `执行中: ${activity.text}` : '执行中'
  }
  if (activity?.kind === 'text') return '正在汇总结果…'
  return '思考中...'
}

function formatStartedTime(startedAt: string | null | undefined): string | null {
  if (!startedAt) return null
  const date = new Date(startedAt)
  if (Number.isNaN(date.getTime())) return null
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/**
 * 工作流图表节点卡片（三段式信息架构）：
 * 1. 顶栏：类型图标（title 类型名）+ 标题（最多 2 行，完整 title）+ 返工计数 + 状态胶囊 + 打开会话；
 * 2. 元信息行：Harness · 模型（AI）或阶段名（人类/旗帜）；右值为耗时 / Token（等宽数字）；
 * 3. 按需底栏：待处理入口 → 运行中动态行 → PR（唯一来源，上限 2 + 「+N」）→ 产物条目 → 单一「去审批」入口。
 *
 * 卡片不内嵌审批输入、不提供「一键通过」，裁决统一在详情抽屉完成（D-05）；
 * 交互元素统一 `nodrag` + `stopPropagation`，避免与画布 onNodeClick 重复打开详情。
 */
function WorkflowNodeCard({ data }: NodeProps<WorkflowNodeCardNode>) {
  const visual = nodeStatusVisual(data.status, data.type)
  const TypeIcon = TYPE_ICON[data.type]
  const isAiRunning =
    data.type === 'AI' && (data.status === 'RUNNING' || data.status === 'REWORK')
  const isWaitingApproval =
    data.approvalPending ||
    data.hasPendingInteraction ||
    data.status === 'REJECT' ||
    data.status === 'REWORK'
  const startedTime = formatStartedTime(data.startedAt)
  const queueText = workflowNodeQueueText({
    status: data.status,
    type: data.type,
    queuePosition: data.queuePosition,
  })
  const queuedAtText = data.status === 'QUEUED' ? formatQueuedAt(data.queuedAt) : null
  // 运行中耗时为实时派生：1s 心跳仅在执行中节点上开启，结束时立即停表
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!isAiRunning && data.status !== 'RUNNING' && data.status !== 'REWORK') return
    if (!data.startedAt) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [isAiRunning, data.status, data.startedAt])
  const duration = nodeDurationText(data.status, data.startedAt, new Date(now))
  // 已完成节点只读取实例详情摘要（不建连）；运行中节点才建立实时连接
  const { activity, tokenUsage: liveTokenUsage } = useNodeSessionActivity({
    sessionId: data.sessionId,
    active: isAiRunning,
  })
  const activityLabel = liveActivityLabel(activity)

  const metaLeft =
    data.type === 'AI'
      ? [data.harness, data.model].filter((value): value is string => Boolean(value)).join(' · ')
      : data.stage
  // Token 口径：DONE 用详情摘要优先、已捕获值兜底；运行中/其他沿用实时捕获值
  const tokenUsage =
    data.type === 'AI' && data.status === 'DONE'
      ? (data.tokenUsage ?? liveTokenUsage)
      : liveTokenUsage
  const tokenText = tokenUsage != null ? `${tokenUsage} tokens` : null
  const rightValue = duration ?? tokenText ?? startedTime
  const hasMetaRow = Boolean(metaLeft) || rightValue != null

  const visiblePrs = data.prLinks.slice(0, MAX_NODE_PULL_REQUESTS)
  const morePrs = Math.max(0, data.prLinks.length - visiblePrs.length)

  const borderClass = data.selected
    ? 'border-primary ring-2 ring-primary/40'
    : isWaitingApproval
      ? 'border-warning/60 ring-1 ring-warning/40 shadow-[0_0_16px_-4px_color-mix(in_oklch,var(--color-warning)_30%,transparent)]'
      : 'border-border'

  return (
    <div
      data-testid={`workflow-node-card-${data.nodeId}`}
      data-status={data.status}
      data-selected={data.selected ? 'true' : 'false'}
      className={`relative flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-[10px] border ${borderClass} ${visual.tint} p-3 pl-4 text-card-foreground shadow-sm transition-shadow hover:shadow-md ${data.selected ? '' : 'hover:border-primary/50'}`}
      style={{ width: '100%' }}
    >
      {/* 依赖连线连接点：视觉隐藏但保留几何尺寸，不拦截卡片点击（缺 Handle 会导致边不渲染） */}
      <Handle
        type="target"
        position={Position.Top}
        isConnectable={false}
        className="pointer-events-none !size-1 !min-h-0 !min-w-0 !border-0 !bg-transparent"
      />
      {/* 状态色左脊（4px） */}
      <span
        aria-hidden
        data-testid="node-status-spine"
        className={`absolute inset-y-0 left-0 w-1 rounded-l-[10px] ${visual.spine}`}
      />

      {/* 1. 顶栏 */}
      <div className="flex min-w-0 items-start gap-1.5">
        <span aria-hidden title={TYPE_LABEL[data.type]} className="mt-0.5 shrink-0">
          <TypeIcon className="size-3.5 text-muted-foreground" />
        </span>
        <button
          type="button"
          data-testid={`node-title-${data.nodeId}`}
          title={data.name}
          aria-label={`${data.name} 详情`}
          className="line-clamp-2 min-w-0 flex-1 text-left text-sm font-semibold leading-snug text-foreground"
          onClick={(event) => {
            event.stopPropagation()
            data.onOpenDetail(data.nodeId)
          }}
        >
          {data.name}
        </button>
        {data.reworkCount > 0 && (
          <span
            title={`返工 ${data.reworkCount} 次`}
            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/15 px-1 text-xs tabular-nums text-warning-text"
          >
            <RotateCcw className="size-3" />
            {data.reworkCount}
          </span>
        )}
        <span
          data-testid={`node-status-badge-${data.nodeId}`}
          data-status={data.status}
          className={`shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium ${visual.badge}`}
        >
          {nodeStatusLabel(data.status, data.type)}
        </span>
        {data.sessionId && data.onOpenSession && (
          <button
            type="button"
            data-testid={`node-open-session-${data.nodeId}`}
            aria-label="打开会话"
            title="打开会话"
            className="nodrag shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation()
              data.onOpenSession?.(data.sessionId!)
            }}
          >
            <MessageSquare className="size-3.5" />
          </button>
        )}
      </div>

      {/* 2. 元信息行 */}
      {hasMetaRow && (
        <div className="flex min-w-0 items-center gap-2">
          {metaLeft && (
            <span
              data-testid={`node-meta-${data.nodeId}`}
              title={metaLeft}
              className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
            >
              {metaLeft}
            </span>
          )}
          {rightValue != null && (
            <span
              data-testid={
                duration != null ? `node-duration-${data.nodeId}` : `node-result-${data.nodeId}`
              }
              title={
                duration != null
                  ? '已耗时'
                  : tokenText != null
                    ? '该数值为会话当前上下文长度'
                    : '开始时间'
              }
              className="ml-auto inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums text-muted-foreground"
            >
              <Clock className="size-3 shrink-0" />
              {rightValue}
            </span>
          )}
        </div>
      )}

      {/* 3. 按需底栏：排队中状态（静态视觉，不建连/无审批入口） */}
      {data.status === 'QUEUED' && (
        <div
          data-testid={`node-queue-row-${data.nodeId}`}
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs"
        >
          <span
            data-testid={`node-queue-text-${data.nodeId}`}
            className="inline-flex min-w-0 max-w-full items-center gap-1 text-info-text"
          >
            <Clock className="size-3 shrink-0" />
            <span className="min-w-0 truncate" title={queueText}>
              {queueText}
            </span>
          </span>
          {queuedAtText && (
            <span
              data-testid={`node-queue-at-${data.nodeId}`}
              className="shrink-0 tabular-nums text-muted-foreground"
              title={data.queuedAt ?? undefined}
            >
              进入排队 {queuedAtText}
            </span>
          )}
        </div>
      )}

      {/* 3. 按需底栏：待处理入口 */}
      {data.hasPendingInteraction && data.sessionId && data.onOpenSession && (
        <button
          type="button"
          data-testid={`node-pending-interaction-${data.nodeId}`}
          aria-label="有待处理的提问或审批"
          title="有待处理的提问或审批"
          className="nodrag flex w-fit items-center gap-1 rounded bg-warning/10 px-1.5 py-0.5 text-xs font-medium text-warning-text hover:bg-warning/20"
          onClick={(event) => {
            event.stopPropagation()
            data.onOpenSession?.(data.sessionId!)
          }}
        >
          <AlertCircle className="size-3" />
          待处理
        </button>
      )}

      {/* 3. 按需底栏：运行中动态活动行（不可丢失） */}
      {isAiRunning && (
        <div
          data-testid={`node-live-activity-${data.nodeId}`}
          className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
        >
          <Loader2 className="size-3 shrink-0 animate-spin" />
          <span className="min-w-0 truncate" title={activityLabel}>
            {activityLabel}
          </span>
        </div>
      )}

      {/* 3. 按需底栏：PR 与检查项（唯一渲染源） */}
      {data.prLinks.length > 0 && (
        <div
          data-testid={`node-pr-section-${data.nodeId}`}
          className="nodrag flex min-w-0 flex-wrap items-center gap-1"
        >
          {visiblePrs.map((link) =>
            link.prUrl ? (
              <a
                key={`pr-${link.pullRequestId}`}
                href={link.prUrl}
                target="_blank"
                rel="noreferrer"
                title={link.pullRequestId}
                className="inline-flex max-w-36 min-w-0 items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 font-mono text-xs text-primary hover:underline"
                onClick={(event) => event.stopPropagation()}
              >
                <GitPullRequest className="size-3 shrink-0" />
                <span className="truncate">{link.pullRequestId}</span>
              </a>
            ) : (
              <span
                key={`pr-${link.pullRequestId}`}
                title={link.pullRequestId}
                className="inline-flex max-w-36 min-w-0 items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 font-mono text-xs text-primary"
              >
                <GitPullRequest className="size-3 shrink-0" />
                <span className="truncate">{link.pullRequestId}</span>
              </span>
            ),
          )}
          {visiblePrs
            .filter((link) => link.checkRunUrl)
            .map((link) => (
              <a
                key={`check-${link.pullRequestId}`}
                href={link.checkRunUrl!}
                target="_blank"
                rel="noreferrer"
                title={
                  link.lastSyncedCommitSha
                    ? `检查项 · commit ${link.lastSyncedCommitSha.slice(0, 7)}`
                    : '检查项'
                }
                className="shrink-0 rounded bg-success/15 px-1 py-0.5 text-xs text-success-text hover:underline"
                onClick={(event) => event.stopPropagation()}
              >
                检查项
              </a>
            ))}
          {morePrs > 0 && (
            <button
              type="button"
              data-testid={`node-pr-more-${data.nodeId}`}
              title="查看全部关联 Pull Request"
              aria-label="查看全部关联 Pull Request"
              className="nodrag inline-flex shrink-0 items-center gap-0.5 rounded border bg-background/80 px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground hover:bg-muted"
              onClick={(event) => {
                event.stopPropagation()
                data.onOpenDetail(data.nodeId)
              }}
            >
              +{morePrs}
            </button>
          )}
        </div>
      )}

      {/* 3. 按需底栏：产物条目与「+N」 */}
      <ResourceChips
        resources={data.resources}
        moreResources={data.moreResources}
        onOpen={data.onOpenResource}
        onOpenMore={() => data.onOpenDetail(data.nodeId)}
      />

      {/* 3. 按需底栏：单一「去审批」入口（不提供一键通过，防空结论误推进） */}
      {data.approvalPending && (
        <button
          type="button"
          data-testid={`node-approval-entry-${data.nodeId}`}
          disabled={data.unavailable}
          title={data.unavailable ? '实例不可用，请先接续' : '在详情中完成裁决'}
          className="nodrag inline-flex w-fit items-center gap-1 rounded bg-warning/15 px-1.5 py-0.5 text-xs font-medium text-warning-text transition-colors hover:bg-warning/25 disabled:cursor-not-allowed disabled:opacity-60"
          onClick={(event) => {
            event.stopPropagation()
            if (data.unavailable) return
            data.onOpenApproval(data.nodeId)
          }}
        >
          <ShieldAlert className="size-3" />
          去审批
        </button>
      )}

      <Handle
        type="source"
        position={Position.Bottom}
        isConnectable={false}
        className="pointer-events-none !size-1 !min-h-0 !min-w-0 !border-0 !bg-transparent"
      />
    </div>
  )
}

export default memo(WorkflowNodeCard)
