import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import HarnessConfigsPage from '../HarnessConfigsPage'

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  mutations: [] as Array<{ fn: ReturnType<typeof vi.fn>; options: unknown }>,
  /** 每次渲染都会重新构造 mutation fn，失败场景用该 impl 让所有实例共享同一行为。 */
  mutationImpl: undefined as undefined | (() => Promise<unknown>),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('@apollo/client', () => ({ gql: vi.fn(() => '') }))
vi.mock('@apollo/client/react', () => ({
  useQuery: mocks.useQuery,
  useMutation: vi.fn((_doc: unknown, options?: unknown) => {
    const fn = vi.fn(() =>
      mocks.mutationImpl ? mocks.mutationImpl() : Promise.resolve({ data: {} }),
    )
    mocks.mutations.push({ fn, options })
    return [fn, { loading: false }]
  }),
}))
vi.mock('sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, message: vi.fn() },
}))

interface ConfigRow {
  harnessKey: string
  displayName: string
  source: 'BUILTIN' | 'CUSTOM'
  compactCommand: string
  updatedAt: string
}

interface MutationArgs {
  variables?: { harnessKey?: string; compactCommand?: string }
  refetchQueries?: unknown[]
}

const UPDATED_AT = '2026-11-15T08:00:00.000Z'

const BUILTIN_ROWS: ConfigRow[] = [
  {
    harnessKey: 'opencode',
    displayName: 'OpenCode',
    source: 'BUILTIN',
    compactCommand: '/compact',
    updatedAt: UPDATED_AT,
  },
  {
    harnessKey: 'kimi_code',
    displayName: 'Kimi Code',
    source: 'BUILTIN',
    compactCommand: '/compact',
    updatedAt: UPDATED_AT,
  },
  {
    harnessKey: 'deepseek_harness',
    displayName: 'DeepSeek Harness',
    source: 'BUILTIN',
    compactCommand: '/compact',
    updatedAt: UPDATED_AT,
  },
]

function mockQuery(configs?: ConfigRow[], overrides: Partial<{ loading: boolean; error?: Error }> = {}) {
  mocks.useQuery.mockReturnValue({
    data: configs ? { adminHarnessConfigs: configs } : undefined,
    loading: overrides.loading ?? false,
    error: overrides.error,
    refetch: vi.fn(),
  })
}

function mutationCall(predicate: (args: MutationArgs) => boolean) {
  const entry = mocks.mutations.find(({ fn }) =>
    fn.mock.calls.some((call) => predicate(call[0] as MutationArgs)),
  )
  return entry ? (entry.fn.mock.calls[0][0] as MutationArgs) : undefined
}

describe('HarnessConfigsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.mutations.length = 0
    mocks.mutationImpl = undefined
  })

  // T-HC-PAGE1：动态渲染内置 + 自定义，默认 /compact 回显、来源徽标、加载/错误分支
  it('T-HC-PAGE1 动态渲染内置与自定义 Harness，回显压缩指令与来源徽标', () => {
    mockQuery([
      ...BUILTIN_ROWS.slice(0, 2),
      {
        harnessKey: 'my_agent',
        displayName: 'My Agent',
        source: 'CUSTOM',
        compactCommand: '/ctx-compact',
        updatedAt: UPDATED_AT,
      },
    ])
    render(<HarnessConfigsPage />)

    expect(screen.getByText('OpenCode')).toBeDefined()
    expect(screen.getByText('Kimi Code')).toBeDefined()
    expect(screen.getByText('My Agent')).toBeDefined()
    expect(screen.getByText(/^opencode/)).toBeDefined()
    expect(screen.getByText(/^my_agent/)).toBeDefined()
    expect(screen.getAllByText('内置')).toHaveLength(2)
    expect(screen.getByText('自定义')).toBeDefined()

    expect((screen.getByLabelText('OpenCode 压缩指令') as HTMLInputElement).value).toBe('/compact')
    expect((screen.getByLabelText('My Agent 压缩指令') as HTMLInputElement).value).toBe(
      '/ctx-compact',
    )
    expect(screen.getAllByRole('button', { name: /^保存 / })).toHaveLength(3)
  })

  it('T-HC-PAGE1 空列表提示「暂无可用 Harness」', () => {
    mockQuery([])
    render(<HarnessConfigsPage />)

    expect(screen.getByText('暂无可用 Harness')).toBeDefined()
    expect(screen.queryByRole('button', { name: /^保存 / })).toBeNull()
  })

  it('T-HC-PAGE1 首次加载分支为 loading && !data', () => {
    mockQuery(undefined, { loading: true })
    render(<HarnessConfigsPage />)

    expect(screen.getByText('加载中...')).toBeDefined()
    expect(screen.queryByLabelText('OpenCode 压缩指令')).toBeNull()
  })

  it('T-HC-PAGE1 首次加载失败展示错误态并可重试', () => {
    mockQuery(undefined, { error: new Error('boom') })
    render(<HarnessConfigsPage />)

    expect(screen.getByText('数据加载失败')).toBeDefined()
    expect(screen.getByText('boom')).toBeDefined()
    expect(screen.getByRole('button', { name: '重试' })).toBeDefined()
  })

  // T-HC-PAGE2：逐行保存按 harnessKey upsert + 成功 refetch
  it('T-HC-PAGE2 逐行保存提交 harnessKey/compactCommand 并 refetch', async () => {
    mockQuery(BUILTIN_ROWS)
    render(<HarnessConfigsPage />)

    fireEvent.change(screen.getByLabelText('Kimi Code 压缩指令'), {
      target: { value: '  /summarize  ' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存 Kimi Code' }))

    await waitFor(() => {
      expect(screen.getByLabelText('Kimi Code 压缩指令')).toHaveValue('/summarize')
    })

    const call = mutationCall((args) => args.variables?.harnessKey === 'kimi_code')
    expect(call).toBeDefined()
    expect(call!.variables).toEqual({ harnessKey: 'kimi_code', compactCommand: '/summarize' })
    expect(call!.refetchQueries).toHaveLength(1)
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1)
    // 逐行保存：只提交当前行
    expect(mocks.mutations.every(({ fn }) => fn.mock.calls.length <= 1)).toBe(true)
    expect(mocks.mutations.filter(({ fn }) => fn.mock.calls.length > 0)).toHaveLength(1)
  })

  it('T-HC-PAGE2 非法输入禁用保存并给出提示', () => {
    mockQuery([BUILTIN_ROWS[0]])
    render(<HarnessConfigsPage />)

    const input = screen.getByLabelText('OpenCode 压缩指令')
    const save = screen.getByRole('button', { name: '保存 OpenCode' })

    fireEvent.change(input, { target: { value: '' } })
    expect(save).toBeDisabled()
    expect(screen.getByText('指令需以 / 开头且长度 1~64')).toBeDefined()

    fireEvent.change(input, { target: { value: 'compact' } })
    expect(save).toBeDisabled()
    expect(screen.getByText('指令需以 / 开头且长度 1~64')).toBeDefined()

    fireEvent.change(input, { target: { value: `/${'a'.repeat(64)}` } })
    expect(save).toBeDisabled()

    fireEvent.change(input, { target: { value: '/compact' } })
    expect(save).not.toBeDisabled()
    expect(screen.queryByText('指令需以 / 开头且长度 1~64')).toBeNull()
  })

  it('T-HC-PAGE2 服务端 invalid compact command 映射为中文提示', async () => {
    mockQuery([BUILTIN_ROWS[0]])
    render(<HarnessConfigsPage />)

    mocks.mutationImpl = () => Promise.reject(new Error('invalid compact command'))
    fireEvent.change(screen.getByLabelText('OpenCode 压缩指令'), { target: { value: '/ctx' } })
    fireEvent.click(screen.getByRole('button', { name: '保存 OpenCode' }))

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith('指令需以 / 开头且长度 1~64')
    })
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('T-HC-PAGE2 服务端 invalid harness key 映射为中文提示', async () => {
    mockQuery([BUILTIN_ROWS[0]])
    render(<HarnessConfigsPage />)

    mocks.mutationImpl = () => Promise.reject(new Error('invalid harness key'))
    fireEvent.click(screen.getByRole('button', { name: '保存 OpenCode' }))

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith('Harness 标识无效或不存在')
    })
  })

  it('T-HC-PAGE2 其他服务端错误原样透出', async () => {
    mockQuery([BUILTIN_ROWS[0]])
    render(<HarnessConfigsPage />)

    mocks.mutationImpl = () => Promise.reject(new Error('Not authenticated'))
    fireEvent.click(screen.getByRole('button', { name: '保存 OpenCode' }))

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith('Not authenticated')
    })
  })
})
