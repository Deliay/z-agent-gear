import type { WorkflowNodeStatus } from '@/graphql/workflow'

/**
 * 节点耗时展示（D-08）：
 * 运行中 / 返工中节点按 `startedAt` 实时派生「已耗时」；
 * 已结束节点缺少完成时间字段（契约无 `finishedAt`），按数据缺失降级返回 null，
 * 绝不臆造耗时。
 */
export function formatElapsed(ms: number): string | null {
  if (!Number.isFinite(ms) || ms < 0) return null
  const totalSeconds = Math.floor(ms / 1000)
  if (totalSeconds < 60) return `${totalSeconds}s`
  const totalMinutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (totalMinutes < 60) {
    return seconds > 0 ? `${totalMinutes}m ${String(seconds).padStart(2, '0')}s` : `${totalMinutes}m`
  }
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
}

const ACTIVE_STATUSES: WorkflowNodeStatus[] = ['RUNNING', 'REWORK']

/** 节点耗时文案；非执行中或缺少 startedAt 时返回 null（调用方不渲染 chip） */
export function nodeDurationText(
  status: WorkflowNodeStatus | string,
  startedAt: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!startedAt) return null
  if (!ACTIVE_STATUSES.includes(status as WorkflowNodeStatus)) return null
  const started = new Date(startedAt)
  if (Number.isNaN(started.getTime())) return null
  return formatElapsed(now.getTime() - started.getTime())
}
