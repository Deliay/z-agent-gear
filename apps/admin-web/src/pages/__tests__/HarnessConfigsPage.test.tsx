import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import HarnessConfigsPage from '../HarnessConfigsPage'
import {
  COMMAND_SHELL_METACHARACTER_MESSAGE,
  TUI_ATTACH_PLACEHOLDER_MESSAGE,
} from '@/lib/harness-config'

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
  protocolMode: 'ACP' | 'PTY_CLI'
  tuiAttachCommand: string[]
  ptyCliCommand: string[]
  hookEnvName: string | null
  updatedAt: string
}

interface MutationArgs {
  variables?: {
    harnessKey?: string
    compactCommand?: string
    runtime?: { tuiAttachCommand?: string[] }
  }
  refetchQueries?: unknown[]
}

const UPDATED_AT = '2026-11-15T08:00:00.000Z'

function configRow(overrides: Partial<ConfigRow> = {}): ConfigRow {
  return {
    harnessKey: 'opencode',
    displayName: 'OpenCode',
    source: 'BUILTIN',
    compactCommand: '/compact',
    protocolMode: 'ACP',
    tuiAttachCommand: [],
    ptyCliCommand: [],
    hookEnvName: null,
    updatedAt: UPDATED_AT,
    ...overrides,
  }
}

const BUILTIN_ROWS: ConfigRow[] = [
  configRow(),
  configRow({ harnessKey: 'kimi_code', displayName: 'Kimi Code' }),
  configRow({ harnessKey: 'deepseek_harness', displayName: 'DeepSeek Harness' }),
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
      configRow({
        harnessKey: 'my_agent',
        displayName: 'My Agent',
        source: 'CUSTOM',
        compactCommand: '/ctx-compact',
      }),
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
    expect(call!.variables).toEqual({
      harnessKey: 'kimi_code',
      compactCommand: '/summarize',
      runtime: { tuiAttachCommand: [] },
    })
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

  it('T-HC-PAGE3 展示内置+保留内置+自定义的运行形态徽标与接管支持标记', () => {
    mockQuery([
      configRow({
        harnessKey: 'claude_code',
        displayName: 'Claude Code',
        source: 'BUILTIN',
        tuiAttachCommand: ['claude-agent-acp', '--cwd={{cwd}}'],
      }),
      configRow({
        harnessKey: 'fake_cli',
        displayName: 'Fake CLI',
        source: 'CUSTOM',
        protocolMode: 'PTY_CLI',
        ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'],
        hookEnvName: 'CLI_HOOK',
      }),
      configRow({ harnessKey: 'deepseek_harness', displayName: 'DeepSeek Harness' }),
    ])
    render(<HarnessConfigsPage />)

    expect(screen.getByText('Claude Code')).toBeDefined()
    expect(screen.getByText('Fake CLI')).toBeDefined()
    expect(screen.getByText('DeepSeek Harness')).toBeDefined()
    expect(screen.getAllByText('结构化会话')).toHaveLength(2)
    expect(screen.getAllByText('终端 CLI')).toHaveLength(1)
    expect(screen.getAllByText('支持终端接管')).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: /^保存 / })).toHaveLength(3)
  })

  it('T-HC-PAGE3 编辑并保存原生终端接管命令（传 runtime.tuiAttachCommand）', async () => {
    mockQuery([
      configRow({
        harnessKey: 'claude_code',
        displayName: 'Claude Code',
        tuiAttachCommand: ['claude-agent-acp', '--resume={{acpSessionId}}'],
      }),
    ])
    render(<HarnessConfigsPage />)

    expect(
      (screen.getByLabelText('Claude Code 原生终端接管命令 第 1 项') as HTMLInputElement).value,
    ).toBe('claude-agent-acp')
    expect(
      (screen.getByLabelText('Claude Code 原生终端接管命令 第 2 项') as HTMLInputElement).value,
    ).toBe('--resume={{acpSessionId}}')

    fireEvent.change(screen.getByLabelText('Claude Code 原生终端接管命令 第 2 项'), {
      target: { value: '  --cwd={{cwd}}  ' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存 Claude Code' }))

    await waitFor(() =>
      expect(
        mutationCall((args) => args.variables?.harnessKey === 'claude_code'),
      ).toBeDefined(),
    )
    const call = mutationCall((args) => args.variables?.harnessKey === 'claude_code')
    expect(call!.variables).toEqual({
      harnessKey: 'claude_code',
      compactCommand: '/compact',
      runtime: { tuiAttachCommand: ['claude-agent-acp', '--cwd={{cwd}}'] },
    })
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1)
  })

  it('T-HC-PAGE3 PTY_CLI 形态禁用接管命令编辑器并提交空数组', async () => {
    mockQuery([
      configRow({
        harnessKey: 'fake_cli',
        displayName: 'Fake CLI',
        source: 'CUSTOM',
        protocolMode: 'PTY_CLI',
        tuiAttachCommand: ['stale-should-not-submit'],
        ptyCliCommand: ['fake-cli'],
        hookEnvName: 'CLI_HOOK',
      }),
    ])
    render(<HarnessConfigsPage />)

    expect(screen.getByText('终端 CLI 形态不支持接管命令')).toBeDefined()
    const editor = screen.getByTestId('tui-attach-editor-fake_cli')
    expect(editor.getAttribute('data-disabled')).toBe('true')
    expect(editor.getAttribute('aria-disabled')).toBe('true')
    const addButton = within(editor).getByRole('button', { name: '添加命令项' }) as HTMLButtonElement
    expect(addButton.disabled).toBe(true)
    expect(within(editor).queryByRole('textbox')).toBeNull()
    expect(screen.queryByText('支持终端接管')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '保存 Fake CLI' }))
    await waitFor(() =>
      expect(mutationCall((args) => args.variables?.harnessKey === 'fake_cli')).toBeDefined(),
    )
    const call = mutationCall((args) => args.variables?.harnessKey === 'fake_cli')
    expect(call!.variables).toEqual({
      harnessKey: 'fake_cli',
      compactCommand: '/compact',
      runtime: { tuiAttachCommand: [] },
    })
  })

  it('T-HC-PAGE3 接管命令本地校验：空项/元字符/未知占位符行内提示并禁用保存', () => {
    mockQuery([configRow({ harnessKey: 'opencode', displayName: 'OpenCode' })])
    render(<HarnessConfigsPage />)

    const save = screen.getByRole('button', { name: '保存 OpenCode' })
    expect(save).not.toBeDisabled()

    fireEvent.click(within(screen.getByTestId('tui-attach-editor-opencode')).getByRole('button', {
      name: '添加命令项',
    }))
    expect(screen.getByText(/第 1 项为空/)).toBeDefined()
    expect(save).toBeDisabled()

    const firstInput = screen.getByLabelText('OpenCode 原生终端接管命令 第 1 项')
    fireEvent.change(firstInput, { target: { value: 'a;b' } })
    expect(screen.getByText(COMMAND_SHELL_METACHARACTER_MESSAGE)).toBeDefined()
    expect(save).toBeDisabled()

    fireEvent.change(firstInput, { target: { value: 'node' } })
    fireEvent.click(within(screen.getByTestId('tui-attach-editor-opencode')).getByRole('button', {
      name: '添加命令项',
    }))
    fireEvent.change(screen.getByLabelText('OpenCode 原生终端接管命令 第 2 项'), {
      target: { value: '{{shell}}' },
    })
    expect(screen.getByText(TUI_ATTACH_PLACEHOLDER_MESSAGE)).toBeDefined()
    expect(save).toBeDisabled()

    fireEvent.change(screen.getByLabelText('OpenCode 原生终端接管命令 第 2 项'), {
      target: { value: '--cwd={{cwd}}' },
    })
    expect(save).not.toBeDisabled()
  })

  it('T-HC-PAGE3 服务端接管命令错误映射中文并就地展示', async () => {
    mockQuery([
      configRow({
        harnessKey: 'opencode',
        displayName: 'OpenCode',
        tuiAttachCommand: ['claude-agent-acp'],
      }),
    ])
    render(<HarnessConfigsPage />)

    mocks.mutationImpl = () => Promise.reject(new Error('command contains shell metacharacters'))
    fireEvent.click(screen.getByRole('button', { name: '保存 OpenCode' }))

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(COMMAND_SHELL_METACHARACTER_MESSAGE)
    })
    expect(screen.getByTestId('tui-attach-editor-opencode-error').textContent).toBe(
      COMMAND_SHELL_METACHARACTER_MESSAGE,
    )
  })
})
