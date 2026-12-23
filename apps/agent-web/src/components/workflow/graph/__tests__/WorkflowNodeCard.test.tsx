import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import WorkflowNodeCard, { type WorkflowNodeCardNode } from '../WorkflowNodeCard'
import type { WorkflowGraphNodeData } from '../graph-layout'

const mockActivity = vi.hoisted(() => ({
  value: { activity: null as null | { kind: 'thinking' | 'tool_call' | 'text'; text: string }, tokenUsage: null as number | null },
  args: [] as Array<{ sessionId?: string | null; active: boolean; [key: string]: unknown }>,
}))

vi.mock('@/hooks/useNodeSessionActivity', () => ({
  useNodeSessionActivity: (options: { sessionId?: string | null; active: boolean; [key: string]: unknown }) => {
    mockActivity.args.push(options)
    return mockActivity.value
  },
}))

function prLink(id: string, withCheck = true) {
  return {
    pullRequestId: `acme/repo#${id}`,
    prUrl: `https://github.com/acme/repo/pull/${id}`,
    nodeId: 'n1',
    nodeName: '实现',
    registeredAt: '',
    checkRunUrl: withCheck ? `https://checks/${id}` : null,
    lastSyncedCommitSha: withCheck ? 'abcdef123' : null,
    lastSyncAt: '',
    lastSyncError: null,
  }
}

function resource(id: string, title = `产物 ${id}`) {
  return {
    id,
    kind: 'blackboard' as const,
    title,
    value: 'v',
    url: null,
    checkRunUrl: null,
    pullRequestId: null,
    nodeId: 'n1',
  }
}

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
    tokenUsage: null,
    queuedAt: null,
    queuePosition: null,
    reworkCount: 0,
    prLinks: [],
    hasCheckRun: false,
    resources: [],
    moreResources: 0,
    approvalPending: false,
    hasPendingInteraction: false,
    onOpenDetail: vi.fn(),
    onOpenResource: vi.fn(),
    onOpenApproval: vi.fn(),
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
  const props = { id: 'n1', data: data(overrides) } as unknown as NodeProps<WorkflowNodeCardNode>
  return render(card(props))
}

beforeEach(() => {
  mockActivity.value = { activity: null, tokenUsage: null }
  mockActivity.args.length = 0
})

describe('三段式信息架构（T-GC-C01 / C02 / C03）', () => {
  it('T-GC-C01 类型仅图标（带 title），完成态只有一处「已完成」（状态胶囊）', () => {
    const { container } = renderCard({ status: 'DONE', sessionId: null })
    // 类型文字徽标已由图标替代
    expect(screen.queryByText('AI')).not.toBeInTheDocument()
    expect(screen.getByTitle('AI 节点')).toBeInTheDocument()
    expect(screen.getByTestId('node-status-badge-n1')).toHaveTextContent('已完成')
    expect((container.textContent?.match(/已完成/g) ?? []).length).toBe(1)
    // 状态胶囊唯一
    expect(screen.getAllByTestId('node-status-badge-n1')).toHaveLength(1)
  })

  it('T-GC-C01 人类/旗帜节点类型图标带 title', () => {
    renderCard({ type: 'HUMAN', status: 'READY', sessionId: null, approvalPending: true })
    expect(screen.getByTitle('人类节点')).toBeInTheDocument()
    renderCard({ type: 'FLAG', status: 'READY', sessionId: null })
    expect(screen.getByTitle('旗帜节点')).toBeInTheDocument()
  })

  it('T-GC-C02 长标题 2 行截断且保留完整 title', () => {
    const longName = '这是一个非常长的工作流节点名称用于验证标题截断与完整提示是否正确'
    renderCard({ name: longName, type: 'AI', status: 'RUNNING' })
    const titleButton = screen.getByTestId('node-title-n1')
    expect(titleButton.className).toContain('line-clamp-2')
    expect(titleButton).toHaveAttribute('title', longName)
    expect(titleButton).toHaveTextContent(longName)
  })

  it('T-GC-C03 元信息行：AI 展示 Harness · 模型', () => {
    renderCard({ status: 'DONE' })
    expect(screen.getByTestId('node-meta-n1')).toHaveTextContent('OpenCode · gpt-4o')
  })

  it('T-GC-C03 人类节点元信息行展示阶段名', () => {
    renderCard({ type: 'HUMAN', status: 'DONE', harness: null, model: null, stage: '评审阶段' })
    expect(screen.getByTestId('node-meta-n1')).toHaveTextContent('评审阶段')
  })

  it('T-GC-C03 完成态 Token 作为元信息右值（tabular-nums + 说明 title）', () => {
    mockActivity.value = { activity: null, tokenUsage: 3210 }
    renderCard({ status: 'DONE' })
    const token = screen.getByTestId('node-result-n1')
    expect(token).toHaveTextContent('3210 tokens')
    expect(token.className).toContain('tabular-nums')
    expect(token).toHaveAttribute('title', '该数值为会话当前上下文长度')
    expect(token.textContent).not.toContain('已完成')
  })

  it('T-D08-NC1 运行中元信息右值展示实时耗时', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T10:02:14Z'))
    try {
      renderCard({ status: 'RUNNING', startedAt: '2026-11-30T10:00:00Z' })
      expect(screen.getByTestId('node-duration-n1')).toHaveTextContent('2m 14s')
    } finally {
      vi.useRealTimers()
    }
  })

  it('T-D08-NC2 无 startedAt 时不渲染耗时（降级，不造假）', () => {
    renderCard({ status: 'RUNNING', startedAt: null, sessionId: null })
    expect(screen.queryByTestId('node-duration-n1')).not.toBeInTheDocument()
  })

  it('返工计数使用 tabular-nums', () => {
    renderCard({ status: 'REWORK', reworkCount: 2 })
    const badge = screen.getByTitle('返工 2 次')
    expect(badge.className).toContain('tabular-nums')
    expect(badge).toHaveTextContent('2')
  })

  it('QUEUED 节点展示静态排队中/排位/进入时间，不建连且无活动行', () => {
    const queuedAt = new Date(2026, 11, 23, 8, 30).toISOString()
    const { container } = renderCard({
      status: 'QUEUED',
      sessionId: 's-stale',
      queuedAt,
      queuePosition: 2,
      approvalPending: false,
      hasPendingInteraction: false,
    })
    const root = container.querySelector('[data-testid="workflow-node-card-n1"]') as HTMLElement
    expect(root).toHaveAttribute('data-status', 'QUEUED')
    const badge = screen.getByTestId('node-status-badge-n1')
    expect(badge).toHaveTextContent('排队中')
    expect(badge.className).toContain('border-dashed')
    expect(badge.className).not.toContain('animate-pulse')
    expect(screen.getByTestId('node-status-spine').className).toContain('bg-info/40')
    expect(screen.getByTestId('node-status-spine').className).not.toContain('animate-pulse')
    expect(screen.getByTestId('node-queue-text-n1')).toHaveTextContent('排队中 · 第 2 位')
    expect(screen.getByTestId('node-queue-at-n1')).toHaveTextContent('进入排队 12-23 08:30')
    expect(screen.queryByTestId('node-live-activity-n1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('node-pending-interaction-n1')).not.toBeInTheDocument()
    expect(mockActivity.args.at(-1)).toEqual({ sessionId: 's-stale', active: false })
  })

  it('状态徽标与状态色脊仍按七态渲染', () => {
    renderCard({ status: 'FAILED' })
    expect(screen.getByTestId('node-status-badge-n1')).toHaveTextContent('失败')
    expect(screen.getByTestId('node-status-spine').className).toContain('bg-destructive')
  })
})

describe('已完成节点 Token 摘要与连接策略（T-WCLP-CARD1/2/3）', () => {
  it('T-WCLP-CARD1 DONE 优先展示详情 tokenUsage 摘要', () => {
    mockActivity.value = { activity: null, tokenUsage: 3210 }
    renderCard({ status: 'DONE', tokenUsage: 900 })
    expect(screen.getByTestId('node-result-n1')).toHaveTextContent('900 tokens')
  })

  it('T-WCLP-CARD1 摘要缺失时回退已捕获用量', () => {
    mockActivity.value = { activity: null, tokenUsage: 3210 }
    renderCard({ status: 'DONE', tokenUsage: null })
    expect(screen.getByTestId('node-result-n1')).toHaveTextContent('3210 tokens')
  })

  it('T-WCLP-CARD2 无摘要无捕获值不渲染 0 tokens，回退开始时间', () => {
    mockActivity.value = { activity: null, tokenUsage: null }
    renderCard({ status: 'DONE', tokenUsage: null, startedAt: '2026-11-30T10:00:00Z' })
    const right = screen.getByTestId('node-result-n1')
    expect(right).not.toHaveTextContent('0 tokens')
    expect(right).toHaveAttribute('title', '开始时间')
  })

  it('T-WCLP-CARD3 DONE 不传 snapshot 且 active=false（不建连）', () => {
    renderCard({ status: 'DONE' })
    expect(mockActivity.args.at(-1)).toEqual({ sessionId: 's1', active: false })
    expect(mockActivity.args.at(-1)).not.toHaveProperty('snapshot')
  })

  it('T-WCLP-CARD3 运行中节点 active=true', () => {
    renderCard({ status: 'RUNNING' })
    expect(mockActivity.args.at(-1)).toEqual({ sessionId: 's1', active: true })
  })
})

describe('运行中动态活动行（T-GC-C04，PR #776 评审提示 1）', () => {
  it('三态文案不泄露正文', () => {
    mockActivity.value = { activity: { kind: 'thinking', text: '…思考结尾' }, tokenUsage: null }
    const { rerender } = renderCard({ status: 'RUNNING' })
    expect(screen.getByTestId('node-live-activity-n1')).toHaveTextContent('思考中...')
    expect(screen.getByTestId('node-live-activity-n1')).not.toHaveTextContent('思考结尾')

    mockActivity.value = { activity: { kind: 'tool_call', text: '执行测试' }, tokenUsage: null }
    rerender(card({ id: 'n1', data: data({ status: 'RUNNING' }) } as unknown as NodeProps<WorkflowNodeCardNode>))
    expect(screen.getByTestId('node-live-activity-n1')).toHaveTextContent('执行中: 执行测试')

    mockActivity.value = { activity: { kind: 'text', text: '…秘密正文' }, tokenUsage: null }
    rerender(card({ id: 'n1', data: data({ status: 'REWORK' }) } as unknown as NodeProps<WorkflowNodeCardNode>))
    expect(screen.getByTestId('node-live-activity-n1')).toHaveTextContent('正在汇总结果…')
    expect(screen.getByTestId('node-live-activity-n1')).not.toHaveTextContent('秘密正文')
  })

  it('DONE 不渲染动态行', () => {
    renderCard({ status: 'DONE' })
    expect(screen.queryByTestId('node-live-activity-n1')).not.toBeInTheDocument()
  })
})

describe('PR 单源与产物 +N（T-GC-C05 / C06）', () => {
  it('T-GC-C05 2 个 PR → 2 个 PR 条目 + 2 个检查项，且只出现一处', () => {
    const { container } = renderCard({
      status: 'DONE',
      prLinks: [prLink('1'), prLink('2')],
      hasCheckRun: true,
    })
    const section = screen.getByTestId('node-pr-section-n1')
    expect(section.querySelectorAll('a[href*="/pull/"]')).toHaveLength(2)
    expect(section.querySelectorAll('a[href*="/checks/"]')).toHaveLength(2)
    expect(screen.getAllByText('检查项')).toHaveLength(2)
    expect(container.querySelector('[data-testid="resource-chip-pr"]')).toBeNull()
  })

  it('T-GC-C05 无 PR 时不渲染 PR 区', () => {
    renderCard({ status: 'DONE' })
    expect(screen.queryByTestId('node-pr-section-n1')).not.toBeInTheDocument()
  })

  it('T-GC-C06 4 个产物 → 可见 2 条 + 「+2」，点击打开详情', () => {
    const onOpenDetail = vi.fn()
    renderCard({
      status: 'DONE',
      resources: [resource('r1'), resource('r2')],
      moreResources: 2,
      onOpenDetail,
    })
    const row = screen.getByTestId('resource-row')
    expect(row.textContent).toContain('产物 r1')
    expect(row.textContent).toContain('产物 r2')
    const more = screen.getByTestId('resource-more')
    expect(more).toHaveTextContent('2')
    fireEvent.click(more)
    expect(onOpenDetail).toHaveBeenCalledWith('n1')
  })

  it('T-GC-C06 PR 超过上限折叠为「+N」并可打开详情', () => {
    const onOpenDetail = vi.fn()
    renderCard({
      status: 'DONE',
      prLinks: [prLink('1'), prLink('2'), prLink('3')],
      onOpenDetail,
    })
    const more = screen.getByTestId('node-pr-more-n1')
    expect(more).toHaveTextContent('+1')
    fireEvent.click(more)
    expect(onOpenDetail).toHaveBeenCalledWith('n1')
  })
})

describe('审批单入口（T-GC-C07 / C08 / C09，D-05）', () => {
  it('T-GC-C07 人类待裁决卡片无输入框，仅「去审批」入口', () => {
    const onOpenApproval = vi.fn()
    const onOpenDetail = vi.fn()
    renderCard({
      type: 'HUMAN',
      status: 'READY',
      sessionId: null,
      harness: null,
      model: null,
      approvalPending: true,
      onOpenApproval,
      onOpenDetail,
    })
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByText('完成')).not.toBeInTheDocument()
    const entry = screen.getByTestId('node-approval-entry-n1')
    fireEvent.click(entry)
    expect(onOpenApproval).toHaveBeenCalledWith('n1')
    // 审批入口不触发详情打开（由 onOpenApproval 单独承接 focus）
    expect(onOpenDetail).not.toHaveBeenCalled()
    // 待裁决高亮保留
    expect(screen.getByTestId('workflow-node-card-n1').className).toContain('border-warning')
  })

  it('T-GC-C07 实例不可用时「去审批」禁用并说明原因', () => {
    const onOpenApproval = vi.fn()
    renderCard({
      type: 'HUMAN',
      status: 'READY',
      sessionId: null,
      approvalPending: true,
      unavailable: true,
      onOpenApproval,
    })
    const entry = screen.getByTestId('node-approval-entry-n1')
    expect(entry).toBeDisabled()
    expect(entry).toHaveAttribute('title', '实例不可用，请先接续')
    fireEvent.click(entry)
    expect(onOpenApproval).not.toHaveBeenCalled()
  })

  it('T-GC-C08 标题点击只回调一次详情并阻止冒泡', () => {
    const onOpenDetail = vi.fn()
    const parentClick = vi.fn()
    render(
      <div onClick={parentClick}>
        {card({ id: 'n1', data: data({ status: 'DONE', onOpenDetail }) } as unknown as NodeProps<WorkflowNodeCardNode>)}
      </div>,
    )
    fireEvent.click(screen.getByTestId('node-title-n1'))
    expect(onOpenDetail).toHaveBeenCalledTimes(1)
    expect(onOpenDetail).toHaveBeenCalledWith('n1')
    expect(parentClick).not.toHaveBeenCalled()
  })

  it('T-GC-C08 PR / 产物 / 会话 / 审批入口不触发详情', () => {
    const onOpenDetail = vi.fn()
    const onOpenResource = vi.fn()
    const onOpenSession = vi.fn()
    const onOpenApproval = vi.fn()
    renderCard({
      status: 'DONE',
      prLinks: [prLink('1')],
      resources: [resource('r1')],
      approvalPending: true,
      onOpenDetail,
      onOpenResource,
      onOpenSession,
      onOpenApproval,
    })
    fireEvent.click(screen.getByTestId('resource-chip-blackboard'))
    fireEvent.click(screen.getByTestId('node-open-session-n1'))
    fireEvent.click(screen.getByTestId('node-approval-entry-n1'))
    expect(onOpenDetail).not.toHaveBeenCalled()
    expect(onOpenResource).toHaveBeenCalledTimes(1)
    expect(onOpenSession).toHaveBeenCalledWith('s1')
    expect(onOpenApproval).toHaveBeenCalledWith('n1')
  })

  it('T-GC-C09 仅有 sessionId 且有 onOpenSession 时显示打开会话图标', () => {
    const onOpenSession = vi.fn()
    const { rerender } = renderCard({ sessionId: 's1', onOpenSession })
    fireEvent.click(screen.getByTestId('node-open-session-n1'))
    expect(onOpenSession).toHaveBeenCalledWith('s1')

    rerender(card({ id: 'n1', data: data({ sessionId: null, onOpenSession }) } as unknown as NodeProps<WorkflowNodeCardNode>))
    expect(screen.queryByTestId('node-open-session-n1')).not.toBeInTheDocument()
  })
})

describe('待处理交互入口', () => {
  it('hasPendingInteraction 渲染「待处理」并点击打开会话', () => {
    const onOpenSession = vi.fn()
    render(card({ data: data({ hasPendingInteraction: true, onOpenSession }) }))
    const badge = screen.getByTestId('node-pending-interaction-n1')
    expect(badge).toHaveAttribute('aria-label', '有待处理的提问或审批')
    fireEvent.click(badge)
    expect(onOpenSession).toHaveBeenCalledWith('s1')
  })

  it('无待处理交互时不渲染', () => {
    renderCard({ hasPendingInteraction: false })
    expect(screen.queryByTestId('node-pending-interaction-n1')).toBeNull()
  })
})

describe('卡片视觉与几何', () => {
  it('bg-card 不透明 + 状态色左脊 + 上下 Handle 不拦截点击', () => {
    const { container } = renderCard({ status: 'REWORK' })
    const cardEl = screen.getByTestId('workflow-node-card-n1')
    expect(cardEl.className).toContain('bg-card')
    expect(cardEl.className).not.toMatch(/bg-card\/\d+/)
    expect(screen.getByTestId('node-status-spine').className).toContain('bg-warning')
    const target = container.querySelector('.react-flow__handle-top')
    const source = container.querySelector('.react-flow__handle-bottom')
    expect(target?.className).toContain('pointer-events-none')
    expect(source?.className).toContain('pointer-events-none')
  })
})
