import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import EditInstanceNodeDialog from '../EditInstanceNodeDialog'
import type { WorkflowNodeData } from '@/graphql/workflow'

const mockUseQuery = vi.fn()
const mockUpdateNode = vi.fn().mockResolvedValue({})
const mockRestartNode = vi.fn().mockResolvedValue({})

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  // 按 mutation 文档名区分：重启走独立 mock，其余为 updateWorkflowNode
  useMutation: (doc: { definitions?: Array<{ name?: { value?: string } }> }) => {
    const name = doc?.definitions?.[0]?.name?.value
    if (name === 'RestartNode') return [mockRestartNode]
    return [mockUpdateNode]
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

function makeNode(patch: Partial<WorkflowNodeData> = {}): WorkflowNodeData {
  return {
    id: 'n2',
    nodeKey: 'exec',
    type: 'AI',
    name: 'AI执行',
    description: null,
    status: 'INITIALIZING',
    stage: '开发',
    sessionId: null,
    prompts: ['实现功能'],
    artifactTitles: null,
    agentConfig: {
      acpServerType: 'opencode',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    },
    requiresWorktree: false,
    linkUpstreamPullRequest: false,
    sortOrder: null,
    dependsOn: [],
    createdAt: '2026-11-15T00:00:00Z',
    startedAt: null,
    reworkedAt: null,
    reworkCount: 0,
    retryCount: 0,
    nextRetryAt: null,
    rejectInfo: null,
    failInfo: null,
    tokenUsage: null,
    queuedAt: null,
    queuePosition: null,
    ...patch,
  }
}

function renderDialog(node: WorkflowNodeData, restartMode = false) {
  return render(
    <EditInstanceNodeDialog
      open
      onOpenChange={vi.fn()}
      instanceId="inst-1"
      node={node}
      controllerId="ctrl-1"
      availableServerTypes={['opencode']}
      restartMode={restartMode}
    />,
  )
}

describe('EditInstanceNodeDialog 会话行为区（T-SB-WEB4）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseQuery.mockReturnValue({
      data: {
        acpServerOptions: {
          modes: [],
          models: [],
          currentModeId: null,
          currentModelId: null,
          probedAt: '2026-11-15T00:00:00Z',
        },
      },
      loading: false,
    })
  })

  it('编辑模式展示会话行为区，并随 UPDATE_WORKFLOW_NODE 提交 4 字段', async () => {
    renderDialog(makeNode())

    expect(screen.getByTestId('session-behavior-fields')).toBeInTheDocument()
    // 实例节点快照缺字段 → 默认「返工时=原始会话 / 打回后=新会话」
    expect(screen.getByLabelText('AI执行 返工时 原始会话')).toBeChecked()
    expect(screen.getByLabelText('AI执行 打回后 新会话')).toBeChecked()

    // 打回后改为原始会话并勾选压缩
    fireEvent.click(screen.getByLabelText('AI执行 打回后 原始会话'))
    fireEvent.click(screen.getByLabelText('AI执行 打回后压缩原始上下文'))
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => expect(mockUpdateNode).toHaveBeenCalled())
    expect(mockUpdateNode.mock.calls[0][0].variables).toMatchObject({
      instanceId: 'inst-1',
      nodeId: 'n2',
      input: {
        reworkSessionBehavior: 'ORIGINAL_SESSION',
        reworkCompactOriginalContext: false,
        resumeSessionBehavior: 'ORIGINAL_SESSION',
        resumeCompactOriginalContext: true,
      },
    })
  })

  it('实例节点快照的会话行为显式值回显（含读取侧归一）', () => {
    renderDialog(
      makeNode({
        reworkSessionBehavior: 'NEW_SESSION',
        reworkCompactOriginalContext: false,
        resumeSessionBehavior: 'ORIGINAL_SESSION',
        resumeCompactOriginalContext: true,
      }),
    )
    expect(screen.getByLabelText('AI执行 返工时 新会话')).toBeChecked()
    expect(screen.queryByLabelText('AI执行 返工时压缩原始上下文')).not.toBeInTheDocument()
    expect(screen.getByLabelText('AI执行 打回后 原始会话')).toBeChecked()
    expect(screen.getByLabelText('AI执行 打回后压缩原始上下文')).toBeChecked()
  })

  it('重启模式不渲染会话行为区，重启报文不带 4 字段', async () => {
    renderDialog(makeNode({ status: 'RETRY_FAILED' }), true)

    expect(screen.queryByTestId('session-behavior-fields')).not.toBeInTheDocument()
    expect(screen.queryByText('会话行为')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '确认重启' }))
    await waitFor(() => expect(mockRestartNode).toHaveBeenCalled())
    const variables = mockRestartNode.mock.calls[0][0].variables
    expect(Object.keys(variables).sort()).toEqual(['agentConfig', 'instanceId', 'nodeId'])
  })

  it('HUMAN 节点编辑模式不渲染会话行为区', () => {
    renderDialog(
      makeNode({
        type: 'HUMAN',
        name: '评审',
        prompts: null,
        agentConfig: null,
        stage: '验收',
      }),
    )

    expect(screen.queryByTestId('session-behavior-fields')).not.toBeInTheDocument()
  })

  it('重启成功时关闭弹窗并提示成功（既有成功路径）', async () => {
    const onOpenChange = vi.fn()
    render(
      <EditInstanceNodeDialog
        open
        onOpenChange={onOpenChange}
        instanceId="inst-1"
        node={makeNode({ status: 'RUNNING' })}
        controllerId="ctrl-1"
        availableServerTypes={['opencode']}
        restartMode
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '确认重启' }))

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(toast.success).toHaveBeenCalledWith('节点「AI执行」已重启')
  })

  it('重启失败（阶段二新会话启动失败抛错）时弹窗保持打开并展示错误，不提示成功', async () => {
    mockRestartNode.mockRejectedValueOnce(new Error('节点会话启动失败'))
    const onOpenChange = vi.fn()
    render(
      <EditInstanceNodeDialog
        open
        onOpenChange={onOpenChange}
        instanceId="inst-1"
        node={makeNode({ status: 'RETRY_FAILED' })}
        controllerId="ctrl-1"
        availableServerTypes={['opencode']}
        restartMode
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '确认重启' }))

    expect(await screen.findByText('节点会话启动失败')).toBeInTheDocument()
    expect(toast.success).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    const submit = screen.getByRole('button', { name: '确认重启' })
    expect(submit).toBeEnabled()
  })
})

describe('EditInstanceNodeDialog 布局与脏检查（T-WFUX12）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseQuery.mockReturnValue({
      data: {
        acpServerOptions: { modes: [], models: [], currentModeId: null, currentModelId: null, probedAt: '' },
      },
      loading: false,
    })
  })

  it('固定头尾 + 主体滚动，错误固定底栏上方', () => {
    renderDialog(makeNode())
    const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    expect(content.className).toContain('flex')
    expect(content.className).toContain('max-h-app-viewport-inset')
    expect(content.className).toContain('flex-col')
    expect(content.className).toContain('overflow-hidden')
    expect(content.querySelector('.overflow-y-auto')).toBeTruthy()
  })

  it('编辑有改动时关闭弹出确认，确认后丢弃改动', () => {
    const onOpenChange = vi.fn()
    render(
      <EditInstanceNodeDialog
        open
        onOpenChange={onOpenChange}
        instanceId="inst-1"
        node={makeNode()}
        controllerId="ctrl-1"
        availableServerTypes={['opencode']}
      />,
    )

    fireEvent.change(screen.getByLabelText('节点名称'), { target: { value: '新节点名' } })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByText('放弃未保存的改动？')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '放弃并关闭' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('重启模式同样受脏检查保护', () => {
    const onOpenChange = vi.fn()
    render(
      <EditInstanceNodeDialog
        open
        onOpenChange={onOpenChange}
        instanceId="inst-1"
        node={makeNode({ status: 'FAILED' })}
        controllerId="ctrl-1"
        availableServerTypes={['opencode']}
        restartMode
      />,
    )

    fireEvent.click(screen.getByRole('switch', { name: 'AI执行 初始化新 Worktree' }))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByText('放弃未保存的改动？')).toBeInTheDocument()
  })
})

describe('EditInstanceNodeDialog 能力加载态（T-WFUX12）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUseQuery.mockReturnValue({
      data: {
        acpServerOptions: { modes: [], models: [], currentModeId: null, currentModelId: null, probedAt: '' },
      },
      loading: false,
    })
  })

  it('加载期展示加载态，不闪现「暂无可用工具」', () => {
    render(
      <EditInstanceNodeDialog
        open
        onOpenChange={vi.fn()}
        instanceId="inst-1"
        node={makeNode()}
        controllerId="ctrl-1"
        availableServerTypes={[]}
        capabilitiesLoading
      />,
    )
    expect(screen.getByText('正在加载可用工具…')).toBeInTheDocument()
    expect(screen.queryByText('该 Controller 暂无可用工具')).not.toBeInTheDocument()
  })
})
