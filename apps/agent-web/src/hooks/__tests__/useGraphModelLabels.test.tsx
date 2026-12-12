import { describe, expect, it, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { useGraphModelLabels } from '../useGraphModelLabels'

const { mockQuery, mockClient } = vi.hoisted(() => {
  const query = vi.fn()
  return { mockQuery: query, mockClient: { query } }
})

vi.mock('@apollo/client/react', () => ({
  useApolloClient: () => mockClient,
}))

function optionsResponse(models: Array<{ id: string; name: string; provider: string }>) {
  return {
    data: {
      acpServerOptions: {
        modes: [],
        models,
        currentModeId: null,
        currentModelId: null,
        probedAt: null,
      },
    },
  }
}

beforeEach(() => {
  mockQuery.mockReset()
})

describe('useGraphModelLabels（T-GC-U13 / U14 多 Harness 模型名解析）', () => {
  it('T-GC-U13 按节点自身 Harness 分别解析模型展示名', async () => {
    mockQuery.mockImplementation(({ variables }: { variables: { acpServerType: string } }) => {
      if (variables.acpServerType === 'opencode') {
        return Promise.resolve(optionsResponse([{ id: 'gpt-4o', name: 'GPT-4o', provider: 'openai' }]))
      }
      return Promise.resolve(optionsResponse([{ id: 'sonnet', name: 'Claude Sonnet', provider: 'anthropic' }]))
    })

    const { result } = renderHook(() =>
      useGraphModelLabels('ctrl-1', ['opencode', 'claude_code']),
    )

    await waitFor(() => {
      expect(result.current.opencode?.['gpt-4o']).toBe('GPT-4o')
    })
    expect(result.current.claude_code?.sonnet).toBe('Claude Sonnet')
  })

  it('T-GC-U14 同 Harness N 节点仅 1 次请求；跨 Harness 请求数=去重 Harness 数', async () => {
    mockQuery.mockResolvedValue(optionsResponse([{ id: 'm', name: 'Model', provider: 'p' }]))
    const mixed = ['opencode', 'opencode', 'opencode', 'claude_code', null, undefined]

    const { result } = renderHook(() => useGraphModelLabels('ctrl-1', mixed))
    await waitFor(() => expect(result.current.opencode?.m).toBe('Model'))

    expect(mockQuery).toHaveBeenCalledTimes(2)
    const types = mockQuery.mock.calls
      .map(([options]) => (options as { variables: { acpServerType: string } }).variables.acpServerType)
      .sort()
    expect(types).toEqual(['claude_code', 'opencode'])
    for (const [options] of mockQuery.mock.calls) {
      expect(options).toMatchObject({
        fetchPolicy: 'cache-first',
        variables: { controllerId: 'ctrl-1' },
      })
    }
  })

  it('T-GC-U13 单个 Harness 查询失败静默降级（返回空映射，由 VM 回退 modelId）', async () => {
    mockQuery.mockImplementation(({ variables }: { variables: { acpServerType: string } }) => {
      if (variables.acpServerType === 'opencode') {
        return Promise.resolve(optionsResponse([{ id: 'gpt-4o', name: 'GPT-4o', provider: 'openai' }]))
      }
      return Promise.reject(new Error('probe failed'))
    })

    const { result } = renderHook(() =>
      useGraphModelLabels('ctrl-1', ['opencode', 'claude_code']),
    )
    await waitFor(() => expect(result.current.opencode?.['gpt-4o']).toBe('GPT-4o'))
    expect(result.current.claude_code).toEqual({})
  })

  it('无 controllerId / 无 Harness 时不发请求', async () => {
    const { result } = renderHook(() => useGraphModelLabels(null, ['opencode']))
    await waitFor(() => expect(result.current).toEqual({}))
    expect(mockQuery).not.toHaveBeenCalled()
  })
})
