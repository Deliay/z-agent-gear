import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import WorkflowNodeCard, { type WorkflowNodeCardNode } from '../WorkflowNodeCard'
import type { WorkflowGraphNodeData } from '../graph-layout'

const mockActivity = vi.hoisted(() => ({
  value: { activity: null as null | { kind: 'thinking' | 'tool_call' | 'text'; text: string }, tokenUsage: null as number | null },
}))
const mockHandleComplete = vi.fn()
const mockSetRejectOpen = vi.fn()

vi.mock('@/hooks/useNodeSessionActivity', () => ({
  useNodeSessionActivity: () => mockActivity.value,
}))

vi.mock('@/hooks/useHumanNodeActions', () => ({
  useHumanNodeActions: () => ({
    input: '',
    setInput: vi.fn(),
    rejectOpen: false,
    setRejectOpen: mockSetRejectOpen,
    reason: '',
    setReason: vi.fn(),
    submitting: false,
    handleComplete: mockHandleComplete,
    handleReject: vi.fn(),
    canReject: false,
  }),
}))

function data(overrides: Partial<WorkflowGraphNodeData> = {}): WorkflowGraphNodeData {
  return {
    instanceId: 'inst-1',
    nodeId: 'n1',
    name: '实现',
    type: 'AI',
    status: 'RUNNING',
    stage: '实现阶段',
    description: null,
    harness: 'OpenCode',
    model: 'gpt-4o',
    sessionId: 's1',
    reworkCount: 0,
    prLinks: [],
    hasCheckRun: false,
    resources: [],
    moreResources: 0,
    actionable: false,
    onOpenDetail: vi.fn(),
    onOpenResource: vi.fn(),
    ...overrides,
  }
}

// 卡片含 React Flow Handle（连线锚点），需要 provider 上下文
function card(props: unknown) {
  return (
    <ReactFlowProvider>
      <WorkflowNodeCard {...(props as NodeProps<WorkflowNodeCardNode>)} />
    </ReactFlowProvider>
  )
}

function renderCard(overrides: Partial<WorkflowGraphNodeData> = {}) {
  const props = {
    id: 'n1',
    data: data(overrides),
  } as unknown as NodeProps<WorkflowNodeCardNode>
  return render(card(props))
}

beforeEach(() => {
  mockActivity.value = { activity: null, tokenUsage: null }
  mockHandleComplete.mockClear()
  mockSetRejectOpen.mockClear()
})

describe('WorkflowNodeCard', () => {
  it('T-WF-NC: bg-card 不透明 + 顶部/左侧语义色脊 + ResourceChip + 静态动态行', () => {
    const { container } = renderCard({
      status: 'REWORK',
      reworkCount: 2,
      resources: [{
        id: 'r1',
        kind: 'blackboard',
        title: '产物 A',
        value: 'v',
        url: null,
        checkRunUrl: null,
        pullRequestId: null,
        nodeId: 'n1',
      }],
    })

    const cardEl = screen.getByTestId('workflow-node-card-n1')
    expect(cardEl.className).toContain('bg-card')
    expect(cardEl.className).not.toMatch(/bg-card\/\d+/)
    const spine = screen.getByTestId('node-status-spine')
    expect(spine.className).toContain('bg-warning')
    expect(spine.className).toContain('inset-y-0')
    // 资源小卡片（ResourceChip 族）
    expect(container.textContent).toContain('产物 A')
    // 进行中静态动态行
    expect(screen.getByText('思考中...')).toBeInTheDocument()
  })

  it('T-WF-NC: 人类节点静态展示类型徽标与状态徽标（READY=待审批）', () => {
    renderCard({ type: 'HUMAN', status: 'READY', sessionId: null, actionable: true })
    expect(screen.getByText('人类')).toBeInTheDocument()
    expect(screen.getByTestId('node-status-badge-n1')).toHaveTextContent('待审批')
    expect(screen.getByTestId('node-status-badge-n1').className).toContain('warning')
    expect(screen.getByTestId('node-status-spine').className).toContain('warning')
  });

  it('T-D09-NC: READY 的非人类节点保持中性「待开始」（不误报待审批）', () => {
    renderCard({ type: 'AI', status: 'READY', sessionId: null, actionable: false })
    expect(screen.getByTestId('node-status-badge-n1')).toHaveTextContent('待开始')
    expect(screen.getByTestId('node-status-badge-n1').className).toContain('muted')
  });

  it('T-D08-NC1 运行中节点 meta 行展示耗时 chip（真实 startedAt 派生）', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T10:02:14Z'))
    try {
      renderCard({ status: 'RUNNING', startedAt: '2026-11-30T10:00:00Z' })
      const duration = screen.getByTestId('node-duration-n1')
      expect(duration).toHaveTextContent('2m 14s')
    } finally {
      vi.useRealTimers()
    }
  })

  it('T-D08-NC2 无 startedAt 时不渲染耗时 chip（降级，不造假）', () => {
    renderCard({ status: 'RUNNING', startedAt: null })
    expect(screen.queryByTestId('node-duration-n1')).not.toBeInTheDocument()
  })

  it('T-D08-NC3 有黑板产物时 meta 行展示产物计数徽标', () => {
    renderCard({
      status: 'DONE',
      resources: [
        { id: 'r1', kind: 'blackboard', title: '设计方案.md', value: 'v', url: null, checkRunUrl: null, pullRequestId: null, nodeId: 'n1' },
        { id: 'r2', kind: 'blackboard', title: '布局策略.md', value: 'v', url: null, checkRunUrl: null, pullRequestId: null, nodeId: 'n1' },
      ],
    })
    expect(screen.getByTestId('node-artifact-count-n1')).toHaveTextContent('产物 2')
  })

  it('T-D08-NC4 无黑板产物时不渲染产物计数徽标', () => {
    renderCard({ status: 'DONE', resources: [] })
    expect(screen.queryByTestId('node-artifact-count-n1')).not.toBeInTheDocument()
  });

  it('T-UI4-NC1 七态渲染状态徽标与状态色脊', () => {
    const { rerender } = renderCard({ status: 'RUNNING' })
    expect(screen.getByTestId('node-status-badge-n1')).toHaveTextContent('执行中')
    expect(screen.getByTestId('node-status-badge-n1')).toHaveAttribute('data-status', 'RUNNING')
    expect(screen.getByTestId('node-status-spine').className).toContain('bg-info')

    const props = { id: 'n1', data: data({ status: 'FAILED' }) } as unknown as NodeProps<WorkflowNodeCardNode>
    rerender(card(props))
    expect(screen.getByTestId('node-status-badge-n1')).toHaveTextContent('失败')
    expect(screen.getByTestId('node-status-spine').className).toContain('bg-destructive')
  })

  it('T-UI4-NC2 AI 节点展示 Harness 与模型', () => {
    renderCard()
    expect(screen.getByText('OpenCode')).toBeInTheDocument()
    expect(screen.getByText('gpt-4o')).toBeInTheDocument()
  })

  it('T-WFI-NC1 运行中动态行按活动类型展示提示，不泄露注入正文', () => {
    mockActivity.value = { activity: { kind: 'thinking', text: '…思考结尾' }, tokenUsage: null }
    const { rerender } = renderCard({ status: 'RUNNING' })
    const row = screen.getByTestId('node-live-activity-n1')
    expect(row).toHaveTextContent('思考中...')
    expect(row).not.toHaveTextContent('思考结尾')

    mockActivity.value = { activity: { kind: 'tool_call', text: '执行测试' }, tokenUsage: null }
    rerender(card({ id: 'n1', data: data({ status: 'RUNNING' }) } as unknown as NodeProps<WorkflowNodeCardNode>))
    const toolRow = screen.getByTestId('node-live-activity-n1')
    expect(toolRow).toHaveTextContent('执行中: 执行测试')

    mockActivity.value = { activity: { kind: 'text', text: '…秘密正文' }, tokenUsage: null }
    rerender(card({ id: 'n1', data: data({ status: 'REWORK' }) } as unknown as NodeProps<WorkflowNodeCardNode>))
    const textRow = screen.getByTestId('node-live-activity-n1')
    expect(textRow).toHaveTextContent('正在汇总结果…')
    expect(textRow).not.toHaveTextContent('秘密正文')
  })

  it('T-WFI-NC1b 尚无活动时动态行默认显示「思考中...」', () => {
    mockActivity.value = { activity: null, tokenUsage: null }
    renderCard({ status: 'RUNNING' })
    expect(screen.getByTestId('node-live-activity-n1')).toHaveTextContent('思考中...')
  })

  it('T-WFI-NC2 完成态 token 行：「已完成 · N tokens」且不含「消耗」并带说明 title', () => {
    mockActivity.value = { activity: null, tokenUsage: 3210 }
    const { rerender } = renderCard({ status: 'DONE' })
    const result = screen.getByTestId('node-result-n1')
    expect(result).toHaveTextContent('已完成 · 3210 tokens')
    expect(result).not.toHaveTextContent('消耗')
    expect(result).toHaveAttribute('title', '该数值为会话当前上下文长度')
    expect(screen.queryByTestId('node-live-activity-n1')).not.toBeInTheDocument()

    mockActivity.value = { activity: null, tokenUsage: null }
    rerender(card({ id: 'n1', data: data({ status: 'DONE' }) } as unknown as NodeProps<WorkflowNodeCardNode>))
    expect(screen.getByTestId('node-result-n1')).toHaveTextContent(/^已完成$/)
  })

  it('T-WFI-NC3 渲染 target(上)/source(下) Handle 且不拦截点击', () => {
    const { container } = renderCard()
    const target = container.querySelector('.react-flow__handle-top')
    const source = container.querySelector('.react-flow__handle-bottom')
    expect(target).toBeTruthy()
    expect(source).toBeTruthy()
    expect(target!.className).toContain('pointer-events-none')
    expect(source!.className).toContain('pointer-events-none')
  })

  it('T-UI4-NC5 PR / 检查项 / 返工徽标按有无信息显隐', () => {
    renderCard({ reworkCount: 2 })
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.queryByText('PR')).not.toBeInTheDocument()

    const link = {
      pullRequestId: 'acme/repo#1',
      prUrl: 'https://github.com/acme/repo/pull/1',
      nodeId: 'n1',
      nodeName: '实现',
      registeredAt: '',
      checkRunUrl: 'https://checks/1',
      lastSyncedCommitSha: 'abcdef123',
      lastSyncAt: '',
      lastSyncError: null,
    }
    const { container } = render(
      card({ id: 'n1', data: data({ status: 'DONE', prLinks: [link], hasCheckRun: true }) } as unknown as NodeProps<WorkflowNodeCardNode>),
    )
    expect(container.querySelector('a[href="https://github.com/acme/repo/pull/1"]')).toBeTruthy()
    expect(screen.getByText('检查项')).toBeInTheDocument()
  })

  it('T-UI4-NC6 人类节点可操作时展示输入与完成/打回，操作不冒泡', () => {
    renderCard({ type: 'HUMAN', actionable: true, harness: null, model: null })
    const textarea = screen.getByLabelText('实现 完成输入')
    expect(textarea.className).toContain('nodrag')
    expect(screen.getByText('完成').closest('div')?.className).toContain('nodrag')
    fireEvent.click(screen.getByText('完成'))
    expect(mockHandleComplete).toHaveBeenCalled()
    fireEvent.click(screen.getByText('打回'))
    expect(mockSetRejectOpen).toHaveBeenCalledWith(true)
  })

  it('T-UI4-NC7 头部点击打开节点详情抽屉', () => {
    const onOpenDetail = vi.fn()
    renderCard({ onOpenDetail })
    fireEvent.click(screen.getByRole('button', { name: '实现 详情' }))
    expect(onOpenDetail).toHaveBeenCalledWith('n1')
  })

  it('T-UI4-NC8 资源小卡片横排渲染并点击回调', () => {
    const onOpenResource = vi.fn()
    renderCard({
      status: 'DONE',
      resources: [
        { id: 'r1', kind: 'blackboard', title: '评审报告', value: 'v', url: null, checkRunUrl: null, pullRequestId: null, nodeId: 'n1' },
      ],
      onOpenResource,
    })
    expect(screen.getByTestId('resource-row').className).not.toContain('flex-wrap')
    fireEvent.click(screen.getByText('评审报告'))
    expect(onOpenResource).toHaveBeenCalledTimes(1)
  })
})

describe('待处理交互感叹号（T-WFP 图形视图）', () => {
  it('T-WFP5: hasPendingInteraction 渲染感叹号并点击打开会话', () => {
    const onOpenSession = vi.fn()
    render(card({ data: data({ hasPendingInteraction: true, onOpenSession }) }))

    const badge = screen.getByTestId('node-pending-interaction-n1')
    expect(badge).toBeDefined()
    expect(badge.getAttribute('aria-label')).toBe('有待处理的提问或审批')

    fireEvent.click(badge)
    expect(onOpenSession).toHaveBeenCalledWith('s1')
  })

  it('T-WFP6: 无 pending 或忽略节点不渲染感叹号', () => {
    render(card({ data: data({ hasPendingInteraction: false }) }))
    expect(screen.queryByTestId('node-pending-interaction-n1')).toBeNull()
  })
})
