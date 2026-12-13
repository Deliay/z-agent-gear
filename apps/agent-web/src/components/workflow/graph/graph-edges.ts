import { MarkerType, type Edge } from '@xyflow/react'
import type { WorkflowInstanceData, WorkflowNodeStatus } from '@/graphql/workflow'

/** 未开始 / 等待路径的中性连线色（新增语义 token，替代语义不匹配的 --color-border） */
export const GRAPH_EDGE_NEUTRAL = 'var(--color-graph-edge)'

/**
 * 目标节点状态 → 连线语义色（单源映射，提案 §5.5）：
 * DONE=成功、RUNNING=信息、REWORK/REJECT=警告、FAILED/RETRY_FAILED=危险、其余=中性。
 * 未知状态回退中性色，保证旧服务端/新状态也不出现不可见连线。
 */
export function edgeColorVarForStatus(status: WorkflowNodeStatus | string): string {
  switch (status) {
    case 'DONE':
      return 'var(--color-success)'
    case 'RUNNING':
      return 'var(--color-info)'
    case 'REWORK':
    case 'REJECT':
      return 'var(--color-warning)'
    case 'FAILED':
    case 'RETRY_FAILED':
      return 'var(--color-destructive)'
    default:
      return GRAPH_EDGE_NEUTRAL
  }
}

/** 仅「执行中 / 返工中」流动；打回（REJECT）为静态，避免被误读为仍在执行 */
export function isEdgeAnimated(status: WorkflowNodeStatus | string): boolean {
  return status === 'RUNNING' || status === 'REWORK'
}

/**
 * 构建依赖连线：smoothstep 路由 + 2px 线宽 + 16×16 闭合箭头，箭头色与连线同色。
 * 未知依赖（指向不存在的节点）跳过，不阻断画布渲染。
 */
export function buildGraphEdges(instance: WorkflowInstanceData): Edge[] {
  const known = new Set(instance.nodes.map((node) => node.id))
  const edges: Edge[] = []
  for (const node of instance.nodes) {
    for (const dependency of node.dependsOn) {
      if (!known.has(dependency)) continue
      const color = edgeColorVarForStatus(node.status)
      edges.push({
        id: `${dependency}->${node.id}`,
        source: dependency,
        target: node.id,
        type: 'smoothstep',
        animated: isEdgeAnimated(node.status),
        style: { stroke: color, strokeWidth: 2 },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 16,
          height: 16,
          color,
        },
      })
    }
  }
  return edges
}
