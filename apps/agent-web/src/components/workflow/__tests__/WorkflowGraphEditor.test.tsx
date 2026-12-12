import { useState } from 'react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import WorkflowGraphEditor from '../WorkflowGraphEditor'
import { createEmptyNode, type EditableNode } from '../template-validation'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('@/hooks/useAcpServerOptions', () => ({
  useAcpServerOptions: () => ({
    modes: [],
    models: [],
    probing: false,
    refreshing: false,
    refresh: vi.fn().mockResolvedValue(true),
  }),
}))

function makeHuman(uid: string, name: string, nodeKey = 'req'): EditableNode {
  return { ...createEmptyNode('HUMAN'), _uid: uid, nodeKey, name, stage: '需求' }
}

function makeAi(
  uid: string,
  name: string,
  nodeKey = 'impl',
  agentConfig: EditableNode['agentConfig'] = {
    acpServerType: 'opencode',
    modeId: 'code',
    modelId: 'gpt-5',
    initNewWorktree: false,
  },
): EditableNode {
  return {
    ...createEmptyNode('AI'),
    _uid: uid,
    nodeKey,
    name,
    stage: '开发',
    promptsText: '实现功能',
    agentConfig,
  }
}

function ControlledHarness({
  initialNodes,
  ...rest
}: {
  initialNodes: EditableNode[]
  readOnly?: boolean
  showAgentConfig?: boolean
  availableServerTypes?: string[]
  controllerId?: string
  resetKey?: string
}) {
  const [nodes, setNodes] = useState(initialNodes)
  return <WorkflowGraphEditor nodes={nodes} onNodesChange={setNodes} {...rest} />
}

describe('WorkflowGraphEditor 稳定标识与折叠（T-WFE1~8）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('T-WFE1 删除节点后折叠状态跟随 _uid 不串位', () => {
    render(<ControlledHarness initialNodes={[makeHuman('u1', '需求'), makeAi('u2', '实现')]} />)

    // 默认全部折叠
    expect(screen.queryByLabelText('节点 2 标识')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '展开节点 2' }))
    expect(screen.getByLabelText('节点 2 标识')).toHaveValue('impl')

    // 删除前一个节点后，原节点 2 变为节点 1，且保持展开
    fireEvent.click(screen.getByRole('button', { name: '删除节点 1' }))
    expect(screen.getByLabelText('节点 1 标识')).toHaveValue('impl')
    expect(screen.getByRole('button', { name: '折叠节点 1' })).toBeInTheDocument()
  })

  it('T-WFE2 编辑 nodeKey 输入框不失焦、光标不跳位', () => {
    render(<ControlledHarness initialNodes={[makeHuman('u1', '需求')]} />)
    fireEvent.click(screen.getByRole('button', { name: '展开节点 1' }))

    const input = screen.getByLabelText('节点 1 标识') as HTMLInputElement
    input.focus()
    fireEvent.change(input, { target: { value: 'requirement' } })

    expect(input).toHaveFocus()
    expect(input).toHaveValue('requirement')
  })

  it('T-WFE3 只读模式下折叠可展开查看，编辑控件全禁用且无批量工具条', () => {
    render(
      <ControlledHarness
        initialNodes={[makeHuman('u1', '需求'), makeAi('u2', '实现')]}
        readOnly
        showAgentConfig
      />,
    )

    expect(screen.queryByTestId('batch-agent-config-toolbar')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /添加节点/ })).not.toBeInTheDocument()

    const expandButton = screen.getByRole('button', { name: '展开节点 1' })
    expect(expandButton).not.toBeDisabled()
    fireEvent.click(expandButton)

    expect(screen.getByLabelText('节点 1 标识')).toBeDisabled()
    expect(screen.getAllByRole('button', { name: '人类' })[0]).toBeDisabled()
    expect(screen.getByRole('button', { name: '折叠节点 1' })).toBeInTheDocument()
  })

  it('T-WFE4 全部展开 / 全部折叠', () => {
    render(<ControlledHarness initialNodes={[makeHuman('u1', '需求'), makeAi('u2', '实现')]} />)

    fireEvent.click(screen.getByRole('button', { name: '全部展开' }))
    expect(screen.getByLabelText('节点 1 标识')).toBeInTheDocument()
    expect(screen.getByLabelText('节点 2 标识')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '全部折叠' }))
    expect(screen.queryByLabelText('节点 1 标识')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('节点 2 标识')).not.toBeInTheDocument()
  })

  it('T-WFE5 新增节点默认展开', () => {
    render(<ControlledHarness initialNodes={[makeHuman('u1', '需求')]} />)

    fireEvent.click(screen.getByRole('button', { name: /添加节点/ }))
    expect(screen.getByLabelText('节点 2 标识')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '折叠节点 2' })).toBeInTheDocument()
  })

  it('T-WFE6 折叠标题展示 Harness · Model 摘要 / 未配置 / 模板不含 Agent 配置', () => {
    const { rerender } = render(
      <ControlledHarness key="configured" initialNodes={[makeAi('u1', '实现')]} showAgentConfig />,
    )
    expect(screen.getByText('opencode · code · gpt-5')).toBeInTheDocument()

    rerender(
      <ControlledHarness
        key="empty"
        initialNodes={[makeAi('u1', '实现', 'impl', { acpServerType: '', modeId: '', modelId: '', initNewWorktree: false })]}
        showAgentConfig
      />,
    )
    expect(screen.getByText('未配置')).toBeInTheDocument()

    rerender(<ControlledHarness key="template" initialNodes={[makeAi('u1', '实现')]} readOnly />)
    expect(screen.getByText('模板不含 Agent 配置')).toBeInTheDocument()
  })

  it('T-WFE7 单节点切换 Harness 立即清空 Mode / Model', async () => {
    render(
      <ControlledHarness
        initialNodes={[makeAi('u1', '实现')]}
        showAgentConfig
        availableServerTypes={['opencode', 'kimi_code']}
        controllerId="ctrl-1"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '展开节点 1' }))

    expect(screen.getByLabelText('实现 Mode')).toHaveValue('code')
    expect(screen.getByLabelText('实现 模型')).toHaveValue('gpt-5')

    fireEvent.click(screen.getByLabelText('实现 Harness 工具'))
    const kimiOption = await screen.findByText('kimi_code')
    fireEvent.pointerDown(kimiOption, { pointerType: 'mouse' })
    fireEvent.click(kimiOption)

    await waitFor(() => expect(screen.getByLabelText('实现 Mode')).toHaveValue(''))
    expect(screen.getByLabelText('实现 模型')).toHaveValue('')
  })

  it('T-WFE8 刷新按钮位于「Agent 配置」标题行', () => {
    render(
      <ControlledHarness
        initialNodes={[makeAi('u1', '实现')]}
        showAgentConfig
        controllerId="ctrl-1"
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '展开节点 1' }))

    const title = screen.getByText('Agent 配置')
    const refresh = screen.getByRole('button', { name: '实现 刷新选项' })
    expect(title.parentElement).toContainElement(refresh)
  })
})

function ReorderHarness({ initialNodes }: { initialNodes: EditableNode[] }) {
  const [nodes, setNodes] = useState(initialNodes)
  return (
    <>
      <button type="button" onClick={() => setNodes([...nodes].reverse())}>
        外部重排
      </button>
      <WorkflowGraphEditor nodes={nodes} onNodesChange={setNodes} />
    </>
  )
}

describe('WorkflowGraphEditor 外部重排折叠跟随（T-WFE1b）', () => {
  it('外部重排节点顺序后折叠状态仍跟随 _uid，不串位', () => {
    render(<ReorderHarness initialNodes={[makeHuman('u1', '需求'), makeAi('u2', '实现')]} />)

    fireEvent.click(screen.getByRole('button', { name: '展开节点 2' }))
    expect(screen.getByLabelText('节点 2 标识')).toHaveValue('impl')

    fireEvent.click(screen.getByRole('button', { name: '外部重排' }))

    // AI 节点移动为首个节点，展开态随 _uid 保留
    expect(screen.getByLabelText('节点 1 标识')).toHaveValue('impl')
    expect(screen.getByRole('button', { name: '折叠节点 1' })).toBeInTheDocument()
    // 人类节点移动到第二位且保持折叠
    expect(screen.queryByLabelText('节点 2 标识')).not.toBeInTheDocument()
  })
})
