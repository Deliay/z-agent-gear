import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useHumanNodeActions } from './useHumanNodeActions'
import { workflowNodeDrafts } from '@/stores/workflow-node-drafts'
import { toast } from 'sonner'

const mockComplete = vi.fn()
const mockReject = vi.fn()

vi.mock('@apollo/client/react', () => ({
  useMutation: (doc: unknown) => {
    const name = JSON.stringify(doc)
    return [name.includes('CompleteHumanNode') ? mockComplete : mockReject]
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

const NODE = { id: 'n1', name: '评审' }
const INSTANCE_ID = 'inst-1'
const DRAFT_KEY = `workflow-node-draft:${INSTANCE_ID}:${NODE.id}`

describe('useHumanNodeActions', () => {
  beforeEach(() => {
    mockComplete.mockReset().mockResolvedValue({})
    mockReject.mockReset().mockResolvedValue({})
    workflowNodeDrafts.resetForTests()
    localStorage.clear()
    vi.mocked(toast.success).mockClear()
    vi.mocked(toast.error).mockClear()
  })

  it('T-UI4-HA1 草稿从 localStorage 回填并随输入保存', async () => {
    localStorage.setItem(DRAFT_KEY, '已填内容')
    const { result } = renderHook(() => useHumanNodeActions({ instanceId: INSTANCE_ID, node: NODE }))
    expect(result.current.input).toBe('已填内容')

    act(() => result.current.setInput('新内容'))
    await waitFor(() => expect(localStorage.getItem(DRAFT_KEY)).toBe('新内容'))
  })

  it('T-UI4-HA2 完成节点传参正确并清空草稿', async () => {
    const { result } = renderHook(() => useHumanNodeActions({ instanceId: INSTANCE_ID, node: NODE }))
    act(() => result.current.setInput(' 通过 '))
    await act(async () => {
      await result.current.handleComplete()
    })
    expect(mockComplete).toHaveBeenCalledWith({
      variables: { instanceId: INSTANCE_ID, nodeId: NODE.id, input: '通过' },
      refetchQueries: [expect.objectContaining({ variables: { id: INSTANCE_ID } })],
    })
    expect(result.current.input).toBe('')
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
    expect(toast.success).toHaveBeenCalledWith('节点已完成')
  })

  it('T-UI4-HA3 空输入完成时 input 传 null', async () => {
    const { result } = renderHook(() => useHumanNodeActions({ instanceId: INSTANCE_ID, node: NODE }))
    await act(async () => {
      await result.current.handleComplete()
    })
    expect(mockComplete.mock.calls[0][0].variables.input).toBeNull()
  })

  it('T-UI4-HA4 打回理由为空不提交；非空按 trim 提交', async () => {
    const { result } = renderHook(() => useHumanNodeActions({ instanceId: INSTANCE_ID, node: NODE }))
    await act(async () => {
      await result.current.handleReject()
    })
    expect(mockReject).not.toHaveBeenCalled()

    act(() => result.current.setReason('  缺少测试  '))
    await act(async () => {
      await result.current.handleReject()
    })
    expect(mockReject).toHaveBeenCalledWith({
      variables: { instanceId: INSTANCE_ID, nodeId: NODE.id, reason: '缺少测试' },
      refetchQueries: [expect.objectContaining({ variables: { id: INSTANCE_ID } })],
    })
    expect(result.current.reason).toBe('')
    expect(result.current.rejectOpen).toBe(false)
  })

  it('T-UI4-HA5 失败映射错误文案，提交态复位', async () => {
    mockComplete.mockRejectedValueOnce(new Error('boom'))
    const { result } = renderHook(() => useHumanNodeActions({ instanceId: INSTANCE_ID, node: NODE }))
    await act(async () => {
      await result.current.handleComplete()
    })
    expect(toast.error).toHaveBeenCalledWith('boom')
    expect(result.current.submitting).toBe(false)
  })

  it('T-GC-C12 双挂载共享草稿：输入同步、提交后清空、重挂从存储恢复', async () => {
    const first = renderHook(() => useHumanNodeActions({ instanceId: INSTANCE_ID, node: NODE }))
    const second = renderHook(() => useHumanNodeActions({ instanceId: INSTANCE_ID, node: NODE }))

    act(() => first.result.current.setInput('共享内容'))
    expect(second.result.current.input).toBe('共享内容')

    await act(async () => {
      await second.result.current.handleComplete()
    })
    expect(first.result.current.input).toBe('')
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull()

    act(() => first.result.current.setInput('重挂恢复'))
    first.unmount()
    const remounted = renderHook(() => useHumanNodeActions({ instanceId: INSTANCE_ID, node: NODE }))
    expect(remounted.result.current.input).toBe('重挂恢复')
  })

  it('T-GC-C12 不同节点草稿互相隔离', () => {
    const first = renderHook(() => useHumanNodeActions({ instanceId: INSTANCE_ID, node: NODE }))
    const other = renderHook(() =>
      useHumanNodeActions({ instanceId: INSTANCE_ID, node: { id: 'n2', name: '实现' } }),
    )
    act(() => first.result.current.setInput('节点一'))
    expect(other.result.current.input).toBe('')
  })

  it('T-GC-C12b 打回成功后清空共享草稿（避免返工带出旧结论）', async () => {
    const { result } = renderHook(() => useHumanNodeActions({ instanceId: INSTANCE_ID, node: NODE }))
    act(() => result.current.setInput('上次的结论'))
    act(() => result.current.setReason('缺少测试'))
    expect(localStorage.getItem(DRAFT_KEY)).toBe('上次的结论')

    await act(async () => {
      await result.current.handleReject()
    })
    expect(result.current.input).toBe('')
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
  })

  it('无草稿时首次水合 prefilledInput 并写入持久化 seen 标记', async () => {
    const { result } = renderHook(() =>
      useHumanNodeActions({
        instanceId: INSTANCE_ID,
        node: { ...NODE, prefilledInput: '来源：GitHub Issue owner/repo#42' },
      }),
    )
    await waitFor(() =>
      expect(result.current.input).toBe('来源：GitHub Issue owner/repo#42'),
    )
    expect(localStorage.getItem(DRAFT_KEY)).toBe('来源：GitHub Issue owner/repo#42')
    expect(localStorage.getItem(`workflow-node-prefill-seen:${INSTANCE_ID}:${NODE.id}`)).toBe('1')
  })

  it('已有本地草稿时草稿优先，不覆盖且只写 seen 标记', async () => {
    localStorage.setItem(DRAFT_KEY, '本地已编辑内容')
    const { result } = renderHook(() =>
      useHumanNodeActions({
        instanceId: INSTANCE_ID,
        node: { ...NODE, prefilledInput: 'Issue 预填' },
      }),
    )
    await waitFor(() =>
      expect(localStorage.getItem(`workflow-node-prefill-seen:${INSTANCE_ID}:${NODE.id}`)).toBe('1'),
    )
    expect(result.current.input).toBe('本地已编辑内容')
    expect(localStorage.getItem(DRAFT_KEY)).toBe('本地已编辑内容')
  })

  it('轮询/重取返回新对象不覆盖用户编辑；主动清空后刷新/重挂不再回填', async () => {
    const prefilledNode: { id: string; name: string; prefilledInput?: string | null } = {
      ...NODE,
      prefilledInput: 'Issue 预填',
    }
    const { result, rerender, unmount } = renderHook(
      ({ node }) => useHumanNodeActions({ instanceId: INSTANCE_ID, node }),
      { initialProps: { node: prefilledNode } },
    )
    await waitFor(() => expect(result.current.input).toBe('Issue 预填'))

    act(() => result.current.setInput('用户编辑'))
    rerender({ node: { ...NODE, prefilledInput: 'Issue 预填' } })
    expect(result.current.input).toBe('用户编辑')

    act(() => result.current.setInput(''))
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
    expect(localStorage.getItem(`workflow-node-prefill-seen:${INSTANCE_ID}:${NODE.id}`)).toBe('1')
    unmount()

    const remounted = renderHook(() =>
      useHumanNodeActions({ instanceId: INSTANCE_ID, node: prefilledNode }),
    )
    expect(remounted.result.current.input).toBe('')
  })

  it('完成/打回成功后一并清理草稿与 seen 标记', async () => {
    const { result } = renderHook(() =>
      useHumanNodeActions({
        instanceId: INSTANCE_ID,
        node: { ...NODE, prefilledInput: 'Issue 预填' },
      }),
    )
    await waitFor(() => expect(result.current.input).toBe('Issue 预填'))
    await act(async () => {
      await result.current.handleComplete()
    })
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
    expect(localStorage.getItem(`workflow-node-prefill-seen:${INSTANCE_ID}:${NODE.id}`)).toBeNull()

    const rejectHook = renderHook(() =>
      useHumanNodeActions({
        instanceId: INSTANCE_ID,
        node: { ...NODE, id: 'n2', prefilledInput: 'Issue 预填 2' },
      }),
    )
    await waitFor(() => expect(rejectHook.result.current.input).toBe('Issue 预填 2'))
    act(() => rejectHook.result.current.setReason('需要补充'))
    await act(async () => {
      await rejectHook.result.current.handleReject()
    })
    expect(localStorage.getItem(`workflow-node-draft:${INSTANCE_ID}:n2`)).toBeNull()
    expect(localStorage.getItem(`workflow-node-prefill-seen:${INSTANCE_ID}:n2`)).toBeNull()
  })

  it('prefilledInput 变为 null 时清理草稿与 seen 标记；不同节点互不影响', async () => {
    const prefilledNode: { id: string; name: string; prefilledInput?: string | null } = {
      ...NODE,
      prefilledInput: 'Issue 预填',
    }
    const { result, rerender } = renderHook(
      ({ node }) => useHumanNodeActions({ instanceId: INSTANCE_ID, node }),
      { initialProps: { node: prefilledNode } },
    )
    await waitFor(() => expect(result.current.input).toBe('Issue 预填'))
    rerender({ node: { ...NODE, prefilledInput: null } })
    await waitFor(() => expect(result.current.input).toBe(''))
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull()
    expect(localStorage.getItem(`workflow-node-prefill-seen:${INSTANCE_ID}:${NODE.id}`)).toBeNull()

    const other = renderHook(() =>
      useHumanNodeActions({
        instanceId: INSTANCE_ID,
        node: { id: 'n3', name: '实现', prefilledInput: '其他预填' },
      }),
    )
    await waitFor(() => expect(other.result.current.input).toBe('其他预填'))
    expect(result.current.input).toBe('')
  })
})
