import { describe, expect, it } from 'vitest'
import {
  NODE_STATUS_BADGE,
  NODE_STATUS_COLOR_VAR,
  NODE_STATUS_LABELS,
  NODE_STATUS_VISUAL,
  failSourceText,
  formatQueuedAt,
  instanceStatusText,
  nodeStatusColorVar,
  retryProgressText,
  workflowNodeQueueText,
} from '../WorkflowNodeTreeConstants'
import type { WorkflowNodeStatus } from '@/graphql/workflow'

const STATUSES: WorkflowNodeStatus[] = [
  'INITIALIZING',
  'READY',
  'QUEUED',
  'RUNNING',
  'DONE',
  'REJECT',
  'REWORK',
  'FAILED',
  'RETRY_FAILED',
]

describe('NODE_STATUS_VISUAL', () => {
  it('T-UI4-TC1 七态映射齐全且三段色均非空', () => {
    for (const status of STATUSES) {
      const visual = NODE_STATUS_VISUAL[status]
      expect(visual.spine).toBeTruthy()
      expect(visual.tint).toBeTruthy()
      expect(visual.badge).toBeTruthy()
      expect(NODE_STATUS_LABELS[status]).toBeTruthy()
      expect(NODE_STATUS_COLOR_VAR[status]).toMatch(/^var\(--color-/)
    }
  })

  it('T-UI4-TC2 REJECT 与 FAILED 色类不同（可一眼区分）', () => {
    expect(NODE_STATUS_VISUAL.REJECT.spine).not.toBe(NODE_STATUS_VISUAL.FAILED.spine)
    expect(NODE_STATUS_VISUAL.REJECT.badge).not.toBe(NODE_STATUS_VISUAL.FAILED.badge)
    expect(NODE_STATUS_VISUAL.REJECT.badge).toContain('warning')
    expect(NODE_STATUS_VISUAL.FAILED.badge).toContain('destructive')
  })

  it('T-UI4-TC3 REWORK 含脉冲动效，REJECT 为静态', () => {
    expect(NODE_STATUS_VISUAL.REWORK.badge).toContain('animate-pulse')
    expect(NODE_STATUS_VISUAL.REWORK.spine).toContain('animate-pulse')
    expect(NODE_STATUS_VISUAL.REJECT.badge).not.toContain('animate-pulse')
  })

  it('T-UI4-TC4 NODE_STATUS_BADGE 导出兼容（取自 badge 段）', () => {
    for (const status of STATUSES) {
      expect(NODE_STATUS_BADGE[status]).toBe(NODE_STATUS_VISUAL[status].badge)
    }
  })

  it('T-WFI-TC1 七态 tint 统一不透明 bg-card（无透明度后缀）', () => {
    for (const status of STATUSES) {
      expect(NODE_STATUS_VISUAL[status].tint).toBe('bg-card')
      expect(NODE_STATUS_VISUAL[status].tint).not.toMatch(/\/\d+/)
    }
  })

  it('六态主色互异（INITIALIZING/READY 为中性色域）', () => {
    const primary = [
      NODE_STATUS_VISUAL.RUNNING.spine,
      NODE_STATUS_VISUAL.DONE.spine,
      NODE_STATUS_VISUAL.REJECT.spine,
      NODE_STATUS_VISUAL.FAILED.spine,
    ]
    expect(new Set(primary).size).toBe(primary.length)
  })
})

describe('类型感知取色（T-GC-U19 MiniMap 取色）', () => {
  it('AI READY → 中性；HUMAN READY → 琥珀 warning', () => {
    expect(nodeStatusColorVar('READY', 'AI')).toBe('var(--color-muted-foreground)')
    expect(nodeStatusColorVar('READY', 'FLAG')).toBe('var(--color-muted-foreground)')
    expect(nodeStatusColorVar('READY', 'HUMAN')).toBe('var(--color-warning)')
  })

  it('其余状态沿用状态矩阵；未知状态回退中性连线色', () => {
    expect(nodeStatusColorVar('DONE', 'AI')).toBe(NODE_STATUS_COLOR_VAR.DONE)
    expect(nodeStatusColorVar('RUNNING', 'AI')).toBe(NODE_STATUS_COLOR_VAR.RUNNING)
    expect(nodeStatusColorVar('QUEUED', 'AI')).toBe('var(--color-queued)')
    expect(nodeStatusColorVar('SOMETHING_NEW' as WorkflowNodeStatus, 'AI')).toBe(
      'var(--color-graph-edge)',
    )
  })
})

describe('QUEUED 排队文案与时间（T-WFQ）', () => {
  it('workflowNodeQueueText：排位 / 无排位 / 非法排位 / 非排队回退', () => {
    expect(workflowNodeQueueText({ status: 'QUEUED', queuePosition: 3 })).toBe('排队中 · 第 3 位')
    expect(workflowNodeQueueText({ status: 'QUEUED', queuePosition: null })).toBe('排队中')
    expect(workflowNodeQueueText({ status: 'QUEUED', queuePosition: 0 })).toBe('排队中')
    expect(workflowNodeQueueText({ status: 'QUEUED', queuePosition: Number.NaN })).toBe('排队中')
    expect(workflowNodeQueueText({ status: 'RUNNING', queuePosition: 2 })).toBe('执行中')
    expect(workflowNodeQueueText({ status: 'READY', type: 'HUMAN' })).toBe('待审批')
    expect(workflowNodeQueueText({ status: 'READY', type: 'AI' })).toBe('待开始')
  })

  it('formatQueuedAt：本地短时间格式化与空/非法容错', () => {
    const iso = new Date(2026, 11, 23, 9, 5).toISOString()
    expect(formatQueuedAt(iso)).toBe('12-23 09:05')
    expect(formatQueuedAt(null)).toBeNull()
    expect(formatQueuedAt(undefined)).toBeNull()
    expect(formatQueuedAt('not-a-date')).toBeNull()
  })

  it('instanceStatusText：排队中摘要含节点名与排位，无排位/旧数据兼容', () => {
    const base = {
      currentNodeNames: [],
      lastNodeName: '实现',
      lastNodeStatus: 'QUEUED' as WorkflowNodeStatus,
      nodes: [{ name: '实现', type: 'AI' as const, status: 'QUEUED' as const, queuePosition: 2 }],
    }
    expect(instanceStatusText(base)).toBe('实现 · 排队中 · 第 2 位')
    expect(instanceStatusText({ ...base, nodes: undefined })).toBe('实现 · 排队中')
    expect(
      instanceStatusText({
        currentNodeNames: ['实现'],
        lastNodeName: '实现',
        lastNodeStatus: 'QUEUED',
        nodes: base.nodes,
      }),
    ).toBe('执行中：实现')
    expect(
      instanceStatusText({
        currentNodeNames: [],
        lastNodeName: '实现',
        lastNodeStatus: 'RUNNING',
        nodes: [{ name: '实现', type: 'AI', status: 'RUNNING' }],
      }),
    ).toBe('实现 · 执行中')
  })
})

describe('RETRY_FAILED 与自动重试进度（T-FE1）', () => {  it('T-FE1a: 标签「重试失败」，三张映射全覆盖且徽标派生不缺失', () => {
    expect(NODE_STATUS_LABELS.RETRY_FAILED).toBe('重试失败')
    for (const mapping of [NODE_STATUS_VISUAL, NODE_STATUS_COLOR_VAR, NODE_STATUS_BADGE, NODE_STATUS_LABELS]) {
      expect(mapping.RETRY_FAILED).toBeTruthy()
    }
    expect(NODE_STATUS_VISUAL.RETRY_FAILED.badge).toContain('destructive')
    expect(NODE_STATUS_COLOR_VAR.RETRY_FAILED).toBe('var(--color-destructive)')
  })

  it('T-FE1b: retryProgressText 三态：无排期不展示 / 未来 HH:mm / 已过期恢复中', () => {
    expect(retryProgressText({ retryCount: 2, nextRetryAt: null })).toBeNull()

    const now = new Date('2026-11-03T10:00:00')
    expect(
      retryProgressText({ retryCount: 2, nextRetryAt: new Date('2026-11-03T10:01:00').toISOString() }, now),
    ).toBe('自动重试 2/10 · 下次 10:01')
    expect(
      retryProgressText({ retryCount: 3, nextRetryAt: new Date('2026-11-03T09:59:00').toISOString() }, now),
    ).toBe('自动重试 3/10 · 正在恢复会话')
  })

  it('T-FE1c: 非法时间串不展示', () => {
    expect(retryProgressText({ retryCount: 1, nextRetryAt: 'not-a-date' })).toBeNull()
  })
})

describe('失败来源映射（T-MNF-W3）', () => {
  it('六来源中文映射（含 MANUAL→人工标记），未知值原样返回', () => {
    expect(failSourceText('SESSION_STUCK')).toBe('会话停滞')
    expect(failSourceText('LLM_REPORTED')).toBe('AI 主动标记')
    expect(failSourceText('SESSION_START_FAILED')).toBe('会话启动失败')
    expect(failSourceText('RETRY_EXHAUSTED')).toBe('中断重试用尽')
    expect(failSourceText('CONTROLLER_UNAVAILABLE')).toBe('控制器不可用')
    expect(failSourceText('MANUAL')).toBe('人工标记')
    expect(failSourceText('UNKNOWN_SOURCE')).toBe('UNKNOWN_SOURCE')
  })
})
