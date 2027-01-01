import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  workflowNodeDraftKey,
  workflowNodeDrafts,
  workflowNodePrefillSeenKey,
} from '../workflow-node-drafts'

describe('workflowNodeDrafts（T-GC-U15 共享草稿存储）', () => {
  beforeEach(() => {
    workflowNodeDrafts.resetForTests()
    localStorage.clear()
  })

  it('写入同步持久化，键格式沿用 workflow-node-draft:{instanceId}:{nodeId}', () => {
    workflowNodeDrafts.setDraft('inst-1', 'n1', '已填内容')
    expect(localStorage.getItem(workflowNodeDraftKey('inst-1', 'n1'))).toBe('已填内容')
    expect(workflowNodeDraftKey('inst-1', 'n1')).toBe('workflow-node-draft:inst-1:n1')
    expect(workflowNodeDrafts.getSnapshot('inst-1', 'n1')).toBe('已填内容')
  })

  it('首读从 localStorage 恢复（重挂/刷新后不丢草稿）', () => {
    localStorage.setItem('workflow-node-draft:inst-1:n1', '恢复内容')
    expect(workflowNodeDrafts.getSnapshot('inst-1', 'n1')).toBe('恢复内容')
  })

  it('同一 key 的双订阅同步通知，不同节点隔离', () => {
    const first = vi.fn()
    const second = vi.fn()
    const other = vi.fn()
    const unsubFirst = workflowNodeDrafts.subscribe('inst-1', 'n1', first)
    workflowNodeDrafts.subscribe('inst-1', 'n1', second)
    workflowNodeDrafts.subscribe('inst-1', 'n2', other)

    workflowNodeDrafts.setDraft('inst-1', 'n1', 'a')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    expect(other).not.toHaveBeenCalled()
    expect(workflowNodeDrafts.getSnapshot('inst-1', 'n2')).toBe('')

    unsubFirst()
    workflowNodeDrafts.setDraft('inst-1', 'n1', 'b')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
  })

  it('相同值重复写入不触发通知', () => {
    const listener = vi.fn()
    workflowNodeDrafts.subscribe('inst-1', 'n1', listener)
    workflowNodeDrafts.setDraft('inst-1', 'n1', 'same')
    workflowNodeDrafts.setDraft('inst-1', 'n1', 'same')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('clearDraft 清空内存与 localStorage 并通知', () => {
    const listener = vi.fn()
    workflowNodeDrafts.subscribe('inst-1', 'n1', listener)
    workflowNodeDrafts.setDraft('inst-1', 'n1', '内容')
    listener.mockClear()

    workflowNodeDrafts.clearDraft('inst-1', 'n1')
    expect(workflowNodeDrafts.getSnapshot('inst-1', 'n1')).toBe('')
    expect(localStorage.getItem('workflow-node-draft:inst-1:n1')).toBeNull()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('预填已水合标记键格式为 workflow-node-prefill-seen:{instanceId}:{nodeId}，读写幂等且按节点隔离', () => {
    expect(workflowNodePrefillSeenKey('inst-1', 'n1')).toBe('workflow-node-prefill-seen:inst-1:n1')
    expect(workflowNodeDrafts.hasPrefillSeen('inst-1', 'n1')).toBe(false)
    workflowNodeDrafts.markPrefillSeen('inst-1', 'n1')
    expect(workflowNodeDrafts.hasPrefillSeen('inst-1', 'n1')).toBe(true)
    expect(workflowNodeDrafts.hasPrefillSeen('inst-1', 'n2')).toBe(false)
    expect(localStorage.getItem('workflow-node-prefill-seen:inst-1:n1')).toBe('1')

    workflowNodeDrafts.clearPrefillSeen('inst-1', 'n1')
    expect(workflowNodeDrafts.hasPrefillSeen('inst-1', 'n1')).toBe(false)
    expect(localStorage.getItem('workflow-node-prefill-seen:inst-1:n1')).toBeNull()
  })

  it('clearPrefillSeen 不清除草稿；clearDraftAndPrefillSeen 一并清除草稿与标记', () => {
    workflowNodeDrafts.setDraft('inst-1', 'n1', '草稿')
    workflowNodeDrafts.markPrefillSeen('inst-1', 'n1')

    workflowNodeDrafts.clearPrefillSeen('inst-1', 'n1')
    expect(workflowNodeDrafts.getSnapshot('inst-1', 'n1')).toBe('草稿')
    expect(localStorage.getItem('workflow-node-draft:inst-1:n1')).toBe('草稿')

    workflowNodeDrafts.markPrefillSeen('inst-1', 'n1')
    workflowNodeDrafts.clearDraftAndPrefillSeen('inst-1', 'n1')
    expect(workflowNodeDrafts.getSnapshot('inst-1', 'n1')).toBe('')
    expect(localStorage.getItem('workflow-node-draft:inst-1:n1')).toBeNull()
    expect(workflowNodeDrafts.hasPrefillSeen('inst-1', 'n1')).toBe(false)
  })
})
