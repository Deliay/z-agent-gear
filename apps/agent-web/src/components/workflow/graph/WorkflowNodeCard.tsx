import { useEffect, useState } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { Loader2, RotateCcw, AlertCircle, Clock, FileText, GitPullRequest } from 'lucide-react'
import HumanNodeActions from '../HumanNodeActions'
import { nodeStatusLabel, nodeStatusVisual } from '../WorkflowNodeTreeConstants'
import { StatusDot } from '@/components/ui/status-badge'
import { useNodeSessionActivity, type NodeLiveActivity } from '@/hooks/useNodeSessionActivity'
import { ResourceChips } from './ResourceChip'
import { nodeDurationText } from './node-duration'
import type { WorkflowGraphNode } from './graph-layout'

export type WorkflowNodeCardNode = WorkflowGraphNode

/**
 * 工作流图表自定义节点卡片（PRD 功能点 9）：
 * 状态色左脊 + 名称 + 类型/返工徽标 + 元信息（Harness/模型）+ 进行中静态指示 +
 * 完成态 token 行 + PR/检查项徽标 + 资源小卡片 + 人类节点就地操作。
 *
 * 动态行按活动类型展示：思考「思考中...」、工具调用「执行中: {工具标题}」、
 * 文本输出「正在汇总结果…」；不渲染正文（避免长文本撑高卡片）。
 * 人类交互与拖拽隔离：交互元素统一 `nodrag` + `stopPropagation`。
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

export default function WorkflowNodeCard({ data }: NodeProps<WorkflowNodeCardNode>) {
  const visual = nodeStatusVisual(data.status, data.type)
  const isAiRunning =
    data.type === 'AI' && (data.status === 'RUNNING' || data.status === 'REWORK')
  const isWaitingApproval =
    data.actionable || data.hasPendingInteraction || data.status === 'REJECT' || data.status === 'REWORK'
  const startedTime = formatStartedTime(data.startedAt)
  // 运行中耗时为实时派生：1s 心跳仅在执行中节点上开启，结束时立即停表
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!isAiRunning && data.status !== 'RUNNING' && data.status !== 'REWORK') return
    if (!data.startedAt) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [isAiRunning, data.status, data.startedAt])
  const duration = nodeDurationText(data.status, data.startedAt, new Date(now))
  const artifactCount = data.resources.filter((resource) => resource.kind === 'blackboard').length
  const hasMetaRow =
    (data.type === 'AI' && Boolean(data.harness || data.model || startedTime)) ||
    duration != null ||
    artifactCount > 0
  // 首屏即为 DONE 的 AI 节点：短连一次拉 history 补 token；运行中完成的节点沿用已捕获用量
  const [doneOnMount] = useState(() => data.type === 'AI' && data.status === 'DONE')
  const { activity, tokenUsage } = useNodeSessionActivity({
    sessionId: data.sessionId,
    active: isAiRunning,
    snapshot: doneOnMount && data.status === 'DONE',
  })
  const activityLabel = liveActivityLabel(activity)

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
      className={`relative flex flex-col gap-1.5 rounded-[10px] border ${borderClass} ${visual.tint} p-2.5 pl-3.5 text-card-foreground shadow-sm transition-shadow`}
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

      <button
        type="button"
        className="flex min-w-0 items-center gap-1.5 text-left"
        onClick={() => data.onOpenDetail(data.nodeId)}
        aria-label={`${data.name} 详情`}
      >
        {(isAiRunning || data.actionable || data.hasPendingInteraction) && (
          <StatusDot
            domain="workflowNode"
            status={data.actionable || data.hasPendingInteraction ? 'WAITING_HUMAN' : data.status}
          />
        )}
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
          {data.name}
        </span>
        {data.reworkCount > 0 && (
          <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/15 px-1 text-xs tabular-nums text-warning-text">
            <RotateCcw className="size-2.5" />
            {data.reworkCount}
          </span>
        )}
        <span className="shrink-0 rounded bg-muted px-1 text-xs text-muted-foreground">
          {data.type === 'AI' ? 'AI' : data.type === 'HUMAN' ? '人类' : '旗帜'}
        </span>
        <span
          data-testid={`node-status-badge-${data.nodeId}`}
          data-status={data.status}
          className={`shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium ${visual.badge}`}
        >
          {nodeStatusLabel(data.status, data.type)}
        </span>
      </button>

      {data.hasPendingInteraction && data.sessionId && data.onOpenSession && (
        <button
          type="button"
          data-testid={`node-pending-interaction-${data.nodeId}`}
          aria-label="有待处理的提问或审批"
          title="有待处理的提问或审批"
          className="nodrag flex w-fit items-center gap-1 rounded bg-warning/10 px-1.5 py-0.5 text-xs font-medium text-warning-text hover:bg-warning/20"
          onClick={(event) => {
            event.stopPropagation();
            data.onOpenSession?.(data.sessionId!);
          }}
        >
          <AlertCircle className="size-3" />
          待处理
        </button>
      )}

      {hasMetaRow && (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {data.type === 'AI' && data.harness && (
            <span className="rounded-md bg-primary/10 px-1.5 py-0.5 font-mono text-xs font-medium text-primary">
              {data.harness}
            </span>
          )}
          {data.type === 'AI' && data.model && (
            <span
              className="max-w-40 truncate rounded-md border border-border/60 bg-muted/60 px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
              title={data.model}
            >
              {data.model}
            </span>
          )}
          {artifactCount > 0 && (
            <span
              data-testid={`node-artifact-count-${data.nodeId}`}
              title="本节点黑板产物数量"
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/60 bg-muted/60 px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground"
            >
              <FileText className="size-3 shrink-0" />
              产物 {artifactCount}
            </span>
          )}
          {duration != null ? (
            <span
              data-testid={`node-duration-${data.nodeId}`}
              title="已耗时"
              className="ml-auto inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums text-muted-foreground"
            >
              <Clock className="size-3 shrink-0" />
              {duration}
            </span>
          ) : (
            startedTime && (
              <span
                title="开始时间"
                className="ml-auto inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums text-muted-foreground"
              >
                <Clock className="size-3 shrink-0" />
                {startedTime}
              </span>
            )
          )}
        </div>
      )}

      {isAiRunning && (
        <div
          data-testid={`node-live-activity-${data.nodeId}`}
          className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
        >
          <Loader2 className="size-3 shrink-0 animate-spin" />
          <span className="min-w-0 truncate" title={activityLabel}>{activityLabel}</span>
        </div>
      )}

      {data.type === 'AI' && data.status === 'DONE' && (
        <div
          data-testid={`node-result-${data.nodeId}`}
          title="该数值为会话当前上下文长度"
          className="min-w-0 truncate text-xs tabular-nums text-success-text"
        >
          {tokenUsage != null ? `已完成 · ${tokenUsage} tokens` : '已完成'}
        </div>
      )}

      {(data.prLinks.length > 0 || data.hasCheckRun) && (
        <div className="nodrag flex min-w-0 flex-wrap items-center gap-1">
          {data.prLinks.map((link) =>
            link.prUrl ? (
              <a
                key={`pr-${link.pullRequestId}`}
                href={link.prUrl}
                target="_blank"
                rel="noreferrer"
                title={link.pullRequestId}
                className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 font-mono text-xs text-primary hover:underline"
                onClick={(event) => event.stopPropagation()}
              >
                <GitPullRequest className="size-3 shrink-0" />
                PR
              </a>
            ) : (
              <span
                key={`pr-${link.pullRequestId}`}
                title={link.pullRequestId}
                className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 font-mono text-xs text-primary"
              >
                <GitPullRequest className="size-3 shrink-0" />
                PR
              </span>
            ),
          )}
          {data.prLinks
            .filter((link) => link.checkRunUrl)
            .map((link) => (
              <a
                key={`check-${link.pullRequestId}`}
                href={link.checkRunUrl!}
                target="_blank"
                rel="noreferrer"
                title={link.lastSyncedCommitSha ? `检查项 · commit ${link.lastSyncedCommitSha.slice(0, 7)}` : '检查项'}
                className="rounded bg-success/15 px-1 py-0.5 text-xs text-success-text hover:underline"
                onClick={(event) => event.stopPropagation()}
              >
                检查项
              </a>
            ))}
        </div>
      )}

      <ResourceChips
        resources={data.resources}
        moreResources={data.moreResources}
        onOpen={data.onOpenResource}
        onOpenMore={() => data.onOpenDetail(data.nodeId)}
      />

      {data.actionable && (
        <HumanNodeActions instanceId={data.instanceId} node={{ id: data.nodeId, name: data.name }} compact />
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
