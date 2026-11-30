import type { WorkflowInstanceData } from '@/graphql/workflow'

export interface PendingApprovalSummary {
  /** 去重后的待人工介入项数量（同一会话的人类节点待办与待处理交互只计一次） */
  count: number
  /** 处于 READY 的人类节点数量（待审批） */
  humanPending: number
  /** 存在待处理交互的会话数量 */
  pendingInteractions: number
}

/**
 * 待人工审批汇总（D-06）：人类 READY 节点 + 会话待处理交互，按会话去重。
 * 非人类节点的 READY（等待上游）不计入，避免误报。
 */
export function pendingApprovalSummary(instance: WorkflowInstanceData): PendingApprovalSummary {
  const humanPendingNodes = instance.nodes.filter(
    (node) => node.type === 'HUMAN' && node.status === 'READY',
  )
  const pendingInteractions = instance.pendingInteractionSessionIds ?? []
  const keys = new Set<string>()
  for (const node of humanPendingNodes) {
    keys.add(node.sessionId ? `session:${node.sessionId}` : `node:${node.id}`)
  }
  for (const sessionId of pendingInteractions) keys.add(`session:${sessionId}`)
  return {
    count: keys.size,
    humanPending: humanPendingNodes.length,
    pendingInteractions: pendingInteractions.length,
  }
}
