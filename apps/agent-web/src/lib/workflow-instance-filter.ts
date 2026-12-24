import type { WorkflowInstanceSummaryData } from '@/graphql/workflow'

/**
 * 工作流索引页状态筛选（PRD 功能点 10 / 技术提案 §5.6）。
 *
 * 四档互斥分桶，优先级：异常 > 待审批 > 执行中 > 其他。
 * 数据源为首页聚合选择集 `nodes { id type status }`；旧数据缺 `nodes` 时按摘要字段退化，
 * 且**不推断待审批**（READY 按节点类型区分是领域不变量）。
 */

export type WorkflowInstanceFilterKey = 'all' | 'pending' | 'running' | 'abnormal' | 'other'

export type WorkflowInstanceBucket = 'abnormal' | 'pending' | 'running' | 'other'

export interface WorkflowInstanceFilterOption {
  key: WorkflowInstanceFilterKey
  label: string
  /** 准确口径说明（如「待审批」仅覆盖人类节点待办） */
  description: string
}

export const WORKFLOW_INSTANCE_FILTERS: WorkflowInstanceFilterOption[] = [
  { key: 'all', label: '全部', description: '展示全部实例' },
  { key: 'pending', label: '待审批', description: '待审批（人类节点待办）' },
  { key: 'running', label: '执行中', description: '存在执行中或返工中的节点（含排队中节点）' },
  { key: 'abnormal', label: '异常', description: '控制器不可用或存在失败/重试用尽节点' },
  { key: 'other', label: '其他', description: '其他（未开始、已完成等）' },
]

export function instanceFilterBucket(instance: WorkflowInstanceSummaryData): WorkflowInstanceBucket {
  const nodes = instance.nodes

  // 1. 异常：实例不可用，或存在失败/重试用尽节点
  if (instance.unavailableReason) return 'abnormal'
  if (nodes) {
    if (nodes.some((node) => node.status === 'FAILED' || node.status === 'RETRY_FAILED')) {
      return 'abnormal'
    }
  } else if (
    instance.lastNodeStatus === 'FAILED' ||
    instance.lastNodeStatus === 'RETRY_FAILED'
  ) {
    return 'abnormal'
  }

  // 2. 待审批：非异常，且存在待审批的人类节点（仅覆盖人类节点待办）
  if (nodes?.some((node) => node.type === 'HUMAN' && node.status === 'READY')) {
    return 'pending'
  }

  // 3. 执行中：非异常且非待审批，且存在运行/返工/排队链路信号
  if (instance.currentNodeNames.length > 0) return 'running'
  if (
    nodes?.some(
      (node) =>
        node.status === 'RUNNING' ||
        node.status === 'REWORK' ||
        node.status === 'REJECT' ||
        node.status === 'QUEUED',
    )
  ) {
    return 'running'
  }
  if (!nodes && instance.lastNodeStatus === 'QUEUED') return 'running'

  return 'other'
}
