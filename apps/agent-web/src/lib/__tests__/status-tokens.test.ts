import { describe, expect, it } from 'vitest'
import {
  STATUS_TOKENS,
  WORKFLOW_NODE_STATUS,
  resolveStatus,
} from '../status-tokens'

describe('status-tokens 工作流节点排队态（QUEUED）', () => {
  it('WORKFLOW_NODE_STATUS.QUEUED 为 info 静态「排队中」，无强制脉冲', () => {
    expect(WORKFLOW_NODE_STATUS.QUEUED).toEqual({ key: 'info', label: '排队中' })
    expect(WORKFLOW_NODE_STATUS.QUEUED.pulse).toBeUndefined()
  })

  it('resolveStatus 命中排队中而非未知，视觉为静态 info', () => {
    const queued = resolveStatus('workflowNode', 'QUEUED')
    expect(queued.key).toBe('info')
    expect(queued.label).toBe('排队中')
    expect(queued.label).not.toBe('未知')
    expect(queued.dot).toBe(STATUS_TOKENS.info.dot)
    expect(queued.dot).not.toContain('animate-pulse')
    expect(queued.animation).toBe('')

    const running = resolveStatus('workflowNode', 'RUNNING')
    expect(running.key).toBe('active')
    expect(running.label).toBe('运行中')
    expect(running.animation).toContain('animate-pulse')
  })

  it('未知节点状态仍回退中性「未知」', () => {
    const unknown = resolveStatus('workflowNode', 'NOT_A_STATUS')
    expect(unknown.key).toBe('neutral')
    expect(unknown.label).toBe('未知')
  })
})
