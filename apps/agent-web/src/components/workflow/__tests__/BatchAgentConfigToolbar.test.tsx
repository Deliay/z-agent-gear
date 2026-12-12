import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import BatchAgentConfigToolbar from '../BatchAgentConfigToolbar'

const mockOnApply = vi.fn()
const mockToast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }))

vi.mock('sonner', () => ({ toast: mockToast }))
vi.mock('@/hooks/useAcpServerOptions', () => ({
  useAcpServerOptions: () => ({
    modes: [],
    models: [],
    probing: false,
    refreshing: false,
    refresh: vi.fn(),
  }),
}))

const AVAILABLE = ['opencode', 'kimi_code']

function renderToolbar(props: Partial<Parameters<typeof BatchAgentConfigToolbar>[0]> = {}) {
  return render(
    <BatchAgentConfigToolbar
      controllerId="ctrl-1"
      availableServerTypes={AVAILABLE}
      targetCount={2}
      onApply={mockOnApply}
      {...props}
    />,
  )
}

async function selectHarness(value: string) {
  fireEvent.click(screen.getByLabelText('批量 Harness 工具'))
  const option = await screen.findByText(value)
  fireEvent.pointerDown(option, { pointerType: 'mouse' })
  fireEvent.click(option)
}

describe('BatchAgentConfigToolbar（T-WFBAT1~4）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockOnApply.mockReturnValue(2)
  })

  it('T-WFBAT1 无 AI 节点 / 未选 Harness / 无可用 Harness 时应用按钮禁用', () => {
    const { rerender } = renderToolbar({ targetCount: 0 })
    expect(screen.getByRole('button', { name: '应用到全部 AI 节点' })).toBeDisabled()
    expect(screen.getByText('当前没有可配置的 AI 节点')).toBeInTheDocument()

    rerender(
      <BatchAgentConfigToolbar
        controllerId="ctrl-1"
        availableServerTypes={AVAILABLE}
        targetCount={1}
        onApply={mockOnApply}
      />,
    )
    expect(screen.getByRole('button', { name: '应用到全部 AI 节点' })).toBeDisabled()

    rerender(
      <BatchAgentConfigToolbar
        controllerId="ctrl-1"
        availableServerTypes={[]}
        targetCount={1}
        onApply={mockOnApply}
      />,
    )
    expect(screen.getByRole('button', { name: '应用到全部 AI 节点' })).toBeDisabled()
    expect(screen.getByText('该控制器暂无可用 Harness')).toBeInTheDocument()
  })

  it('T-WFBAT2 选择 Harness 后应用全部 AI 节点并提示覆盖数量', async () => {
    renderToolbar()
    await selectHarness('opencode')

    fireEvent.click(screen.getByRole('button', { name: '应用到全部 AI 节点' }))

    expect(mockOnApply).toHaveBeenCalledWith(
      { acpServerType: 'opencode', modeId: '', modelId: '' },
      { onlyUnconfigured: false },
    )
    expect(mockToast.success).toHaveBeenCalledWith('已应用到 2 个 AI 节点')
  })

  it('T-WFBAT3 onlyUnconfigured 语义；0 覆盖时提示无需填充', async () => {
    mockOnApply.mockReturnValue(0)
    renderToolbar()
    await selectHarness('opencode')
    fireEvent.click(screen.getByRole('switch', { name: '仅填充未配置的 AI 节点' }))
    fireEvent.click(screen.getByRole('button', { name: '应用到未配置的 AI 节点' }))

    expect(mockOnApply).toHaveBeenCalledWith(
      { acpServerType: 'opencode', modeId: '', modelId: '' },
      { onlyUnconfigured: true },
    )
    expect(mockToast.info).toHaveBeenCalledWith('没有需要填充的 AI 节点')
  })

  it('T-WFBAT4 切换 Harness 原子清空 Mode / Model', async () => {
    renderToolbar()
    await selectHarness('opencode')

    const modeInput = screen.getByLabelText('批量 Mode')
    const modelInput = screen.getByLabelText('批量模型')
    fireEvent.change(modeInput, { target: { value: 'code' } })
    fireEvent.change(modelInput, { target: { value: 'gpt-5' } })
    expect(modeInput).toHaveValue('code')

    await selectHarness('kimi_code')
    await waitFor(() => expect(screen.getByLabelText('批量 Mode')).toHaveValue(''))
    expect(screen.getByLabelText('批量模型')).toHaveValue('')

    fireEvent.click(screen.getByRole('button', { name: '应用到全部 AI 节点' }))
    expect(mockOnApply).toHaveBeenCalledWith(
      { acpServerType: 'kimi_code', modeId: '', modelId: '' },
      { onlyUnconfigured: false },
    )
  })
})

describe('BatchAgentConfigToolbar 能力加载态（T-WFBAT5）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('能力查询加载中展示「正在获取能力清单…」，不误报无可用 Harness', () => {
    renderToolbar({ availableServerTypes: [], capabilitiesLoading: true })

    expect(screen.getByText('正在获取能力清单…')).toBeInTheDocument()
    expect(screen.queryByText('该控制器暂无可用 Harness')).not.toBeInTheDocument()
    expect(screen.getByLabelText('批量 Harness 工具')).toBeDisabled()
    expect(screen.getByRole('button', { name: '应用到全部 AI 节点' })).toBeDisabled()
  })
})
