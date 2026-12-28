import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow'

/** onInit 交出的实例引用（用于断言 fitView 调用与防抖动） */
const flowApi = vi.hoisted(() => ({
  fitView: vi.fn(),
}))

vi.mock('@apollo/client/react', () => ({
  useQuery: () => ({ data: undefined }),
}))

const EMPTY_LABELS = vi.hoisted(() => ({}))

vi.mock('@/hooks/useGraphModelLabels', () => ({
  useGraphModelLabels: () => EMPTY_LABELS,
}))

vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>()
  const MockReactFlow = (props: {
    onInit?: (instance: unknown) => void
    children?: React.ReactNode
    nodesDraggable?: boolean
    fitViewOptions?: { maxZoom?: number }
    nodes?: Array<{
      id: string
      data?: {
        status?: string
        queuePosition?: number | null
        queuedAt?: string | null
      }
    }>
  }) => {
    useEffect(() => {
      props.onInit?.({
        fitView: flowApi.fitView,
        getNodes: () => [],
        fitBounds: vi.fn(),
      })
      // 仅在挂载时初始化一次，模拟真实 React Flow 的 onInit 语义
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return (
      <div
        data-testid="react-flow-mock"
        data-nodes-draggable={String(props.nodesDraggable)}
        data-max-zoom={String(props.fitViewOptions?.maxZoom)}
      >
        {props.nodes?.map((node) => (
          <div
            key={node.id}
            data-testid={`flow-node-${node.id}`}
            data-status={node.data?.status ?? ''}
            data-queue-position={
              node.data?.queuePosition != null ? String(node.data.queuePosition) : ''
            }
            data-queued-at={node.data?.queuedAt ?? ''}
          />
        ))}
        {props.children}
      </div>
    )
  }
  return {
    ...actual,
    ReactFlow: MockReactFlow,
    Background: () => null,
    Controls: () => null,
    MiniMap: (props: {
      maskColor?: string
      nodeColor?: (node: unknown) => string
    }) => (
      <div
        data-testid="minimap-mock"
        data-mask-color={props.maskColor}
        data-node-color={props.nodeColor?.({ data: { status: 'READY', type: 'AI' } })}
        data-queued-color={props.nodeColor?.({ data: { status: 'QUEUED', type: 'AI' } })}
      />
    ),
    ViewportPortal: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  }
})

import WorkflowGraphView from '../WorkflowGraphView'

function node(overrides: Partial<WorkflowNodeData> & { id: string }): WorkflowNodeData {
  return {
    nodeKey: overrides.id,
    type: 'HUMAN',
    name: overrides.id,
    description: null,
    status: 'READY',
    stage: '阶段',
    sessionId: null,
    prompts: null,
    artifactTitles: null,
    agentConfig: null,
    requiresWorktree: null,
    linkUpstreamPullRequest: false,
    sortOrder: null,
    dependsOn: [],
    createdAt: '',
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
    ...overrides,
  }
}

function instance(nodes: WorkflowNodeData[]): WorkflowInstanceData {
  return {
    id: 'inst-1',
    configuredWorkflowId: null,
    controllerId: 'ctrl-1',
    workingDirectoryId: 'ws-1',
    name: '实例',
    currentNodeNames: [],
    lastNodeName: null,
    lastNodeStatus: null,
    archived: false,
    workingDirectory: null,
    controller: null,
    workflowWorktreePath: null,
    workflowWorktreeBranch: null,
    nodes,
    blackboard: [],
    blackboardTrash: [],
    additionalPrompts: [],
    pullRequestLinks: [],
    createdAt: '',
    updatedAt: '',
  }
}

function chain(statuses: WorkflowNodeData['status'][]): WorkflowNodeData[] {
  return statuses.map((status, index) =>
    node({
      id: `n${index + 1}`,
      status,
      dependsOn: index === 0 ? [] : [`n${index}`],
    }),
  )
}

beforeEach(() => {
  flowApi.fitView.mockClear()
})

describe('WorkflowGraphView 自动定位执行中节点', () => {
  it('T-WFI-V1 有执行中节点时按前后各 2 卡片窗口 fitView（首次 duration 0）', async () => {
    render(
      <WorkflowGraphView
        instance={instance(chain(['DONE', 'DONE', 'DONE', 'RUNNING', 'READY', 'READY', 'READY']))}
      />,
    )

    // fitView 在 requestAnimationFrame 内触发
    await waitFor(() => expect(flowApi.fitView).toHaveBeenCalledTimes(1))
    expect(flowApi.fitView).toHaveBeenCalledWith({
      nodes: [{ id: 'n2' }, { id: 'n3' }, { id: 'n4' }, { id: 'n5' }, { id: 'n6' }],
      padding: 0.2,
      maxZoom: 1,
      duration: 0,
    })
  })

  it('T-WFI-V2 轮询返回新对象但执行中集合不变时不重复 fitView（防抖动）', async () => {
    const view = render(
      <WorkflowGraphView instance={instance(chain(['DONE', 'RUNNING', 'READY', 'READY']))} />,
    )
    await waitFor(() => expect(flowApi.fitView).toHaveBeenCalledTimes(1))

    // 5s 轮询：节点对象全部重建（引用变化），但执行中仍为 n2
    view.rerender(
      <WorkflowGraphView instance={instance(chain(['DONE', 'RUNNING', 'READY', 'READY']))} />,
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(flowApi.fitView).toHaveBeenCalledTimes(1)
  })

  it('T-WFI-V3 执行中节点切换时以 duration 300 重新定位', async () => {
    const view = render(
      <WorkflowGraphView instance={instance(chain(['DONE', 'RUNNING', 'READY', 'READY']))} />,
    )
    await waitFor(() => expect(flowApi.fitView).toHaveBeenCalledTimes(1))

    view.rerender(
      <WorkflowGraphView instance={instance(chain(['DONE', 'DONE', 'RUNNING', 'READY']))} />,
    )

    await waitFor(() => expect(flowApi.fitView).toHaveBeenCalledTimes(2))
    expect(flowApi.fitView).toHaveBeenLastCalledWith(
      expect.objectContaining({ duration: 300, maxZoom: 1 }),
    )
    expect(flowApi.fitView).toHaveBeenLastCalledWith(
      expect.objectContaining({ nodes: [{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }, { id: 'n4' }] }),
    )
  })

  it('T-WFI-V4 无执行中节点时不主动 fitView（保留整图首屏）', async () => {
    render(<WorkflowGraphView instance={instance(chain(['DONE', 'READY', 'READY']))} />)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(flowApi.fitView).not.toHaveBeenCalled()
  })
})

describe('画布 chrome 与交互（T-GC-C13 ~ C16）', () => {
  it('T-WFNR-WEB7 带黑板/PR/追加提示词时画布顶部无实例资源行，仅保留两个画布操作按钮', () => {
    const inst = instance(chain(['DONE', 'READY']))
    inst.blackboard = [{ key: 'legacy-key-without-marker', value: 'v', updatedAt: '' }]
    inst.additionalPrompts = [{ key: 'prompt-1', value: '追加提示' }]
    inst.pullRequestLinks = [
      {
        nodeId: 'ghost-node',
        nodeName: '已删除节点',
        pullRequestId: 'Deliay/z-agent-gear#921',
        prUrl: 'https://github.com/Deliay/z-agent-gear/pull/921',
        registeredAt: '',
        checkRunUrl: null,
        lastSyncAt: null,
        lastSyncedCommitSha: null,
        lastSyncError: null,
      },
    ]
    const { container } = render(<WorkflowGraphView instance={inst} />)

    expect(screen.queryByTestId('instance-resource-row')).not.toBeInTheDocument()
    expect(screen.queryByText('实例资源')).not.toBeInTheDocument()
    expect(screen.queryByText('legacy-key-without-marker')).not.toBeInTheDocument()
    expect(container.querySelector('[data-testid="resource-row"]')).toBeNull()
    expect(screen.getByTestId('graph-fit-view')).toBeInTheDocument()
    expect(screen.getByTestId('graph-focus-active')).toBeDisabled()
    expect(screen.getByTestId('graph-focus-active')).toHaveAttribute('title', '当前没有执行中的节点')
    expect(screen.getByTestId('graph-fit-view').parentElement?.children).toHaveLength(2)
  })

  it('T-GC-C13 有执行中节点时「定位执行中节点」可用', () => {
    render(<WorkflowGraphView instance={instance(chain(['DONE', 'RUNNING']))} />)
    expect(screen.getByTestId('graph-focus-active')).not.toBeDisabled()
  })

  it('T-GC-C14 节点不可拖动（nodesDraggable=false）+ fitView maxZoom=1', () => {
    render(<WorkflowGraphView instance={instance(chain(['DONE']))} />)
    const flow = screen.getByTestId('react-flow-mock')
    expect(flow).toHaveAttribute('data-nodes-draggable', 'false')
    expect(flow).toHaveAttribute('data-max-zoom', '1')
  })

  it('T-GC-C15 多阶段渲染阶段带（负 z-index + pointer-events-none），单阶段不渲染', () => {
    const multi = instance([
      node({ id: 'a', stage: '设计', status: 'DONE' }),
      node({ id: 'b', stage: '实现', status: 'DONE', dependsOn: ['a'] }),
    ])
    const { rerender } = render(<WorkflowGraphView instance={multi} />)

    const band = screen.getByTestId('stage-band-设计')
    expect(band.className).toContain('pointer-events-none')
    expect(band.style.zIndex).toBe('-1')
    expect(screen.getByTestId('stage-band-实现')).toBeInTheDocument()

    rerender(
      <WorkflowGraphView
        instance={instance([
          node({ id: 'a', stage: '设计' }),
          node({ id: 'b', stage: '设计', dependsOn: ['a'] }),
        ])}
      />,
    )
    expect(screen.queryByTestId('stage-band-设计')).not.toBeInTheDocument()
  })

  it('T-GC-C16 MiniMap 遮罩半透明，节点取色类型感知（AI READY=中性）', () => {
    render(<WorkflowGraphView instance={instance(chain(['READY']))} />)
    const mini = screen.getByTestId('minimap-mock')
    expect(mini.getAttribute('data-mask-color')).toContain('70%')
    expect(mini.getAttribute('data-node-color')).toBe('var(--color-muted-foreground)')
  })

  it('T-WFQ-GRAPH QUEUED 节点不开启执行窗口定位，MiniMap 使用 --color-queued', async () => {
    render(
      <WorkflowGraphView
        instance={instance([
          node({ id: 'q1', type: 'AI', status: 'QUEUED', queuePosition: 1 }),
          node({ id: 'r1', type: 'AI', status: 'READY', dependsOn: ['q1'] }),
        ])}
      />,
    )
    expect(screen.getByTestId('minimap-mock').getAttribute('data-queued-color')).toBe(
      'var(--color-queued)',
    )
    expect(screen.getByTestId('graph-focus-active')).toBeDisabled()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(flowApi.fitView).not.toHaveBeenCalled()
  })
})

describe('WorkflowGraphView 轮询合并排队字段（T-WFQ-GRAPH-POLL）', () => {
  it('QUEUED 节点仅排位前移或进入排队时间刷新时，画布节点数据同步更新', async () => {
    const t1 = new Date(2026, 11, 23, 8, 30).toISOString()
    const t2 = new Date(2026, 11, 23, 8, 45).toISOString()
    const makeQueuedInstance = (queuePosition: number, queuedAt: string) =>
      instance([
        node({ id: 'q1', type: 'AI', status: 'QUEUED', queuedAt, queuePosition }),
        node({ id: 'q2', type: 'AI', status: 'QUEUED', queuedAt: t1, queuePosition: 4 }),
      ])

    const view = render(<WorkflowGraphView instance={makeQueuedInstance(3, t1)} />)
    expect(screen.getByTestId('flow-node-q1')).toHaveAttribute('data-queue-position', '3')
    expect(screen.getByTestId('flow-node-q1')).toHaveAttribute('data-queued-at', t1)
    expect(screen.getByTestId('flow-node-q2')).toHaveAttribute('data-queue-position', '4')

    // 5s 轮询：q1 排位 3 → 2，进入排队时间 t1 → t2；q2 未变化
    view.rerender(<WorkflowGraphView instance={makeQueuedInstance(2, t2)} />)

    await waitFor(() => {
      expect(screen.getByTestId('flow-node-q1')).toHaveAttribute('data-queue-position', '2')
      expect(screen.getByTestId('flow-node-q1')).toHaveAttribute('data-queued-at', t2)
    })
    expect(screen.getByTestId('flow-node-q2')).toHaveAttribute('data-queue-position', '4')
    expect(screen.getByTestId('flow-node-q2')).toHaveAttribute('data-queued-at', t1)
  })
})
