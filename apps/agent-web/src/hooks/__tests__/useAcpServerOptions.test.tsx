import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'

const h = vi.hoisted(() => ({
  useQuery: vi.fn(),
  useMutation: vi.fn(),
  refreshOptions: vi.fn(),
  refetch: vi.fn(),
}))

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => h.useQuery(...args),
  useMutation: (...args: unknown[]) => h.useMutation(...args),
}))

import { useAcpServerOptions } from '../useAcpServerOptions'

describe('useAcpServerOptions（T-WFH1~2）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.useMutation.mockReturnValue([h.refreshOptions, { loading: false }])
    h.refetch.mockResolvedValue({ data: {} })
    h.useQuery.mockImplementation((_doc: unknown, options?: { skip?: boolean }) => {
      if (options?.skip) return { data: undefined, loading: false, refetch: h.refetch }
      return {
        data: {
          acpServerOptions: {
            modes: [{ id: 'code', name: 'Code' }],
            models: [{ id: 'gpt-5', name: 'GPT-5' }],
            currentModeId: null,
            currentModelId: null,
            probedAt: null,
          },
        },
        loading: false,
        refetch: h.refetch,
      }
    })
  })

  it('T-WFH1 controllerId / Harness 任一为空时跳过查询且不进入探测态', () => {
    const { result } = renderHook(() => useAcpServerOptions('', 'opencode'))
    expect(h.useQuery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ skip: true }),
    )
    expect(result.current.modes).toEqual([])
    expect(result.current.models).toEqual([])
    expect(result.current.probing).toBe(false)

    renderHook(() => useAcpServerOptions('ctrl-1', ''))
    expect(h.useQuery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ skip: true }),
    )
  })

  it('T-WFH1b 探测中返回 probing 与选项', () => {
    h.useQuery.mockReturnValue({
      data: undefined,
      loading: true,
      refetch: h.refetch,
    })
    const { result } = renderHook(() => useAcpServerOptions('ctrl-1', 'opencode'))
    expect(result.current.probing).toBe(true)
    expect(result.current.modes).toEqual([])
  })

  it('T-WFH2 刷新成功调用 mutation 并 refetch 返回 true', async () => {
    h.refreshOptions.mockResolvedValue({ data: {} })
    const { result } = renderHook(() => useAcpServerOptions('ctrl-1', 'opencode'))

    let ok = false
    await act(async () => {
      ok = await result.current.refresh()
    })
    expect(ok).toBe(true)
    expect(h.refreshOptions).toHaveBeenCalledWith({
      variables: { controllerId: 'ctrl-1', acpServerType: 'opencode' },
    })
    expect(h.refetch).toHaveBeenCalled()
  })

  it('T-WFH2b 刷新失败返回 false，不抛错、不阻断字段编辑', async () => {
    h.refreshOptions.mockRejectedValue(new Error('boom'))
    const { result } = renderHook(() => useAcpServerOptions('ctrl-1', 'opencode'))

    let ok = true
    await act(async () => {
      ok = await result.current.refresh()
    })
    expect(ok).toBe(false)
    await waitFor(() => expect(result.current.modes).toHaveLength(1))

    // 未选 Harness 时刷新直接返回 false 且不调用 mutation
    const empty = renderHook(() => useAcpServerOptions('ctrl-1', ''))
    await act(async () => {
      expect(await empty.result.current.refresh()).toBe(false)
    })
    expect(h.refreshOptions).toHaveBeenCalledTimes(1)
  })
})
