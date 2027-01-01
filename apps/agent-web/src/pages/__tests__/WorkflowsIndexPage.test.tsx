import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import WorkflowsIndexPage from '../WorkflowsIndexPage'
import type { GetWorkflowInstancesQuery, WorkflowInstanceSummaryData } from '@/graphql/workflow'

const h = vi.hoisted(() => ({
  useHomeOverview: vi.fn(),
  useQuery: vi.fn(),
  fetchMore: vi.fn(),
  refetchList: vi.fn(),
  navigate: vi.fn(),
}))

vi.mock('@apollo/client/react', () => ({
  useQuery: () => h.useQuery(),
}))

vi.mock('react-router-dom', () => ({
  useNavigate: () => h.navigate,
}))

vi.mock('@/stores/homeOverview', () => ({
  useHomeOverview: () => h.useHomeOverview(),
}))

vi.mock('@/stores/auth', () => ({
  useAuth: () => ({ user: { name: 'Tester' } }),
}))

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => false,
}))

vi.mock('../../components/Sidebar', () => ({
  default: () => null,
}))

vi.mock('../../components/workflow/InstantiateWorkflowDialog', () => ({
  default: ({ controllerId }: { controllerId: string }) => (
    <div data-testid="instantiate-dialog">{controllerId}</div>
  ),
}))

function makeInstance(
  overrides: Partial<WorkflowInstanceSummaryData> & { id: string; name: string },
): WorkflowInstanceSummaryData {
  return {
    configuredWorkflowId: null,
    controllerId: 'ctrl-1',
    workingDirectoryId: 'ws-1',
    currentNodeNames: [],
    lastNodeName: null,
    lastNodeStatus: null,
    archived: false,
    unavailableReason: null,
    workingDirectory: { id: 'ws-1', name: '仓库' },
    controller: { id: 'ctrl-1', name: '主机' },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    nodes: [],
    ...overrides,
  }
}

let currentListConnection: GetWorkflowInstancesQuery['workflowInstances'] | null = null

function setupList(overrides: {
  items?: WorkflowInstanceSummaryData[]
  nextCursor?: string | null
  hasNextPage?: boolean
  loading?: boolean
  error?: Error
  data?: boolean
} = {}) {
  const hasData = overrides.data ?? true
  currentListConnection = hasData
    ? {
        items: overrides.items ?? [],
        nextCursor: overrides.nextCursor ?? null,
        hasNextPage: overrides.hasNextPage ?? false,
      }
    : null
  h.useQuery.mockImplementation(() => ({
    data: currentListConnection ? { workflowInstances: currentListConnection } : undefined,
    loading: overrides.loading ?? false,
    error: overrides.error,
    fetchMore: h.fetchMore,
    refetch: h.refetchList,
  }))
}

function setupHome(overrides: {
  workflowInstances?: WorkflowInstanceSummaryData[]
  controllers?: Array<{ id: string; name: string; status: string }>
  loading?: boolean
  error?: Error
  data?: boolean
  list?: Parameters<typeof setupList>[0]
}) {
  const refetch = vi.fn()
  const hasData = overrides.data ?? true
  h.useHomeOverview.mockReturnValue({
    data: hasData
      ? {
          workflowInstances: overrides.workflowInstances ?? [],
          controllers: overrides.controllers ?? [],
        }
      : null,
    loading: overrides.loading ?? false,
    error: overrides.error,
    refetch,
  })
  setupList({
    items: overrides.workflowInstances ?? [],
    data: hasData,
    loading: overrides.loading ?? false,
    error: overrides.error,
    ...overrides.list,
  })
  return { refetch, refetchList: h.refetchList }
}

describe('WorkflowsIndexPage 在线控制器门禁与错误态（T-WFUX11）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('无在线控制器时实例化入口禁用并引导，不回退离线控制器', () => {
    setupHome({
      controllers: [{ id: 'ctrl-offline', name: '离线主机', status: 'offline' }],
    })
    render(<WorkflowsIndexPage />)

    const buttons = screen.getAllByRole('button', { name: /实例化工作流/ })
    expect(buttons).toHaveLength(2)
    for (const button of buttons) {
      expect(button).toBeDisabled()
      expect(button).toHaveAttribute('title', '暂无在线控制器，请先在主机页确认环境在线')
    }
    expect(screen.getByTestId('workflows-no-online-controller')).toBeInTheDocument()

    fireEvent.click(buttons[0])
    expect(screen.queryByTestId('instantiate-dialog')).not.toBeInTheDocument()
  })

  it('存在在线控制器时使用该控制器打开实例化弹窗', () => {
    setupHome({
      controllers: [
        { id: 'ctrl-offline', name: '离线主机', status: 'offline' },
        { id: 'ctrl-online', name: '在线主机', status: 'online' },
      ],
    })
    render(<WorkflowsIndexPage />)

    fireEvent.click(screen.getAllByRole('button', { name: '实例化工作流' })[0])
    expect(screen.getByTestId('instantiate-dialog')).toHaveTextContent('ctrl-online')
  })

  it('查询失败展示错误与重试，不展示暂无实例空态', () => {
    const { refetch } = setupHome({ data: false, error: new Error('boom') })
    render(<WorkflowsIndexPage />)

    expect(screen.getByTestId('workflows-index-error')).toHaveTextContent('加载失败')
    expect(screen.queryByText('暂无活跃工作流实例')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /重试/ }))
    expect(refetch).toHaveBeenCalled()
  })
})

describe('WorkflowsIndexPage 四档互斥筛选与卡片信息（T-WFUX11）', () => {
  const pending = makeInstance({
    id: 'wf-pending',
    name: '待审批实例',
    nodes: [{ id: 'n1', name: '人工评审', type: 'HUMAN', status: 'READY' }],
    lastNodeName: '人工评审',
    lastNodeStatus: 'READY',
  })
  const abnormal = makeInstance({
    id: 'wf-abnormal',
    name: '异常实例',
    nodes: [{ id: 'n1', name: '实现', type: 'AI', status: 'FAILED' }],
    lastNodeName: '实现',
    lastNodeStatus: 'FAILED',
  })
  const running = makeInstance({
    id: 'wf-running',
    name: '执行中实例',
    currentNodeNames: ['实现'],
    nodes: [{ id: 'n1', name: '实现', type: 'AI', status: 'RUNNING' }],
  })
  const other = makeInstance({
    id: 'wf-other',
    name: '已完成实例',
    nodes: [{ id: 'n1', name: '实现', type: 'AI', status: 'DONE' }],
    lastNodeName: '实现',
    lastNodeStatus: 'DONE',
  })

  beforeEach(() => {
    setupHome({
      workflowInstances: [pending, abnormal, running, other],
      controllers: [{ id: 'ctrl-online', name: '在线主机', status: 'online' }],
    })
  })

  it('每个实例只归属一个档位：异常 > 待审批 > 执行中 > 其他', () => {
    render(<WorkflowsIndexPage />)
    expect(screen.getAllByTestId('workflow-index-status').length).toBe(4)

    const expectOnly = (filterLabel: RegExp, visible: string) => {
      fireEvent.click(screen.getByRole('radio', { name: filterLabel }))
      expect(screen.getByText(visible)).toBeInTheDocument()
      for (const name of ['待审批实例', '异常实例', '执行中实例', '已完成实例']) {
        if (name !== visible) expect(screen.queryByText(name)).not.toBeInTheDocument()
      }
    }

    expectOnly(/待审批（人类节点待办）/, '待审批实例')
    expectOnly(/控制器不可用或存在失败/, '异常实例')
    expectOnly(/存在执行中或返工中的节点/, '执行中实例')
    expectOnly(/其他（未开始、已完成等）/, '已完成实例')
    fireEvent.click(screen.getByRole('radio', { name: '展示全部实例' }))
    expect(screen.getByText('待审批实例')).toBeInTheDocument()
    expect(screen.getByText('异常实例')).toBeInTheDocument()
    expect(screen.getByText('执行中实例')).toBeInTheDocument()
    expect(screen.getByText('已完成实例')).toBeInTheDocument()
  })

  it('筛选无结果时展示空态并可清除筛选', () => {
    setupHome({
      workflowInstances: [other],
      controllers: [{ id: 'ctrl-online', name: '在线主机', status: 'online' }],
    })
    render(<WorkflowsIndexPage />)

    fireEvent.click(screen.getByRole('radio', { name: /待审批（人类节点待办）/ }))
    expect(screen.getByText('当前筛选下暂无实例')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(screen.getByText('已完成实例')).toBeInTheDocument()
  })

  it('T-WCLP-LIST5 筛选只作用于已加载项，切换筛选不发起额外请求', () => {
    setupHome({
      workflowInstances: [
        makeInstance({ id: 'wf-pending', name: '待审批实例', nodes: [{ id: 'n1', name: '人工评审', type: 'HUMAN', status: 'READY' }] }),
        makeInstance({ id: 'wf-done', name: '已完成实例', lastNodeStatus: 'DONE' }),
      ],
      controllers: [{ id: 'ctrl-online', name: '在线主机', status: 'online' }],
    })
    render(<WorkflowsIndexPage />)

    fireEvent.click(screen.getByRole('radio', { name: /待审批（人类节点待办）/ }))
    expect(screen.getByText('待审批实例')).toBeInTheDocument()
    expect(screen.queryByText('已完成实例')).not.toBeInTheDocument()
    expect(h.fetchMore).not.toHaveBeenCalled()
  })

  it('卡片展示不可用徽标与相对更新时间（title 为完整时间）', () => {
    const updatedAt = new Date(Date.now() - 5 * 60_000)
    setupHome({
      workflowInstances: [
        makeInstance({
          id: 'wf-unavailable',
          name: '离线实例',
          unavailableReason: 'CONTROLLER_OFFLINE',
          updatedAt: updatedAt.toISOString(),
        }),
      ],
      controllers: [{ id: 'ctrl-online', name: '在线主机', status: 'online' }],
    })
    render(<WorkflowsIndexPage />)

    expect(screen.getByTestId('workflow-index-unavailable')).toHaveTextContent('控制器离线')
    const relative = screen.getByText('5m')
    expect(relative).toHaveAttribute('title', expect.stringContaining(String(updatedAt.getFullYear())))
  })
})

describe('WorkflowsIndexPage 实例列表分页（T-WCLP-LIST1~4）', () => {
  const firstPage = [
    makeInstance({ id: 'wf-1', name: '实例一', createdAt: '2026-12-12T03:00:00Z', updatedAt: '2026-12-12T03:00:00Z' }),
    makeInstance({ id: 'wf-2', name: '实例二', createdAt: '2026-12-12T02:00:00Z', updatedAt: '2026-12-12T02:00:00Z' }),
  ]

  beforeEach(() => {
    setupHome({
      controllers: [{ id: 'ctrl-online', name: '在线主机', status: 'online' }],
      list: { items: firstPage, nextCursor: 'cursor-1', hasNextPage: true },
    })
  })

  it('T-WCLP-LIST1 首屏只渲染第一页，存在更多时展示加载更多', () => {
    render(<WorkflowsIndexPage />)
    expect(screen.getByText('实例一')).toBeInTheDocument()
    expect(screen.getByText('实例二')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '加载更多' })).toBeInTheDocument()
  })

  it('T-WCLP-LIST2 加载更多按 id 去重并保持服务端顺序', async () => {
    h.fetchMore.mockImplementation(async () => {
      // 模拟 Apollo 分页缓存 merge：保留首页并按 id 去重追加
      const existing = currentListConnection!.items
      const incoming = [firstPage[1], makeInstance({ id: 'wf-3', name: '实例三' })]
      const seen = new Set(existing.map((item) => item.id))
      const items = [...existing]
      for (const item of incoming) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        items.push(item)
      }
      currentListConnection = { items, nextCursor: null, hasNextPage: false }
      return { data: { workflowInstances: currentListConnection } }
    })
    render(<WorkflowsIndexPage />)

    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))

    await waitFor(() => expect(screen.getByText('实例三')).toBeInTheDocument())
    expect(h.fetchMore).toHaveBeenCalledWith({
      variables: { first: 20, after: 'cursor-1' },
    })
    expect(screen.getAllByText('实例二')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument()
    const names = ['实例一', '实例二', '实例三'].map((name) => screen.getByText(name))
    expect(names[0].compareDocumentPosition(names[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(names[1].compareDocumentPosition(names[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('T-WCLP-LIST3 hasNextPage=false 或 nextCursor=null 时隐藏入口', () => {
    setupHome({
      controllers: [{ id: 'ctrl-online', name: '在线主机', status: 'online' }],
      list: { items: firstPage, nextCursor: null, hasNextPage: true },
    })
    render(<WorkflowsIndexPage />)
    expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument()
  })

  it('T-WCLP-LIST4 加载更多失败保留已加载项并提供重试', async () => {
    h.fetchMore.mockRejectedValue(new Error('boom'))
    render(<WorkflowsIndexPage />)

    fireEvent.click(screen.getByRole('button', { name: '加载更多' }))

    await waitFor(() =>
      expect(screen.getByTestId('workflows-load-more-error')).toHaveTextContent('加载更多失败'),
    )
    expect(screen.getByText('实例一')).toBeInTheDocument()
    expect(screen.getByText('实例二')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试加载更多' })).toBeInTheDocument()
  })
})

describe('WorkflowsIndexPage 不再展示资源未释放角标（T-WFNR-WEB8）', () => {
  it('resourceUnreleased=true/false 均不渲染角标且不新增请求', () => {
    setupHome({
      controllers: [{ id: 'ctrl-online', name: '在线主机', status: 'online' }],
      workflowInstances: [
        makeInstance({ id: 'wf-unreleased', name: '仍有资源实例', resourceUnreleased: true }),
        makeInstance({ id: 'wf-clean', name: '已释放实例', resourceUnreleased: false }),
      ],
    });
    h.useQuery.mockClear();
    render(<WorkflowsIndexPage />);

    expect(screen.queryByTestId('workflow-index-resource-unreleased')).not.toBeInTheDocument();
    expect(screen.queryByText('资源未释放')).not.toBeInTheDocument();
    expect(screen.getByText('仍有资源实例')).toBeInTheDocument();
    expect(screen.getByText('已释放实例')).toBeInTheDocument();
    // 列表只依赖既有 list 查询，不新增首屏请求
    expect(h.useQuery).toHaveBeenCalledTimes(1);
  });
});

describe('WorkflowsIndexPage 排队中实例（QUEUED）', () => {
  const queued = makeInstance({
    id: 'wf-queued',
    name: '排队实例',
    nodes: [{ id: 'n1', name: '实现', type: 'AI', status: 'QUEUED' }],
    lastNodeName: '实现',
    lastNodeStatus: 'QUEUED',
  })

  beforeEach(() => {
    setupHome({
      workflowInstances: [queued],
      controllers: [{ id: 'ctrl-online', name: '在线主机', status: 'online' }],
    })
  })

  it('卡片展示排队中徽标与摘要，归入执行中筛选且不进入异常/其他', () => {
    render(<WorkflowsIndexPage />)
    const badge = screen.getByTestId('workflow-index-status')
    expect(badge).toHaveAttribute('data-status', 'QUEUED')
    expect(badge).toHaveTextContent('排队中')
    expect(badge.className).toContain('border-dashed')
    expect(screen.getByText(/实现 · 排队中/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: /存在执行中或返工中的节点/ }))
    expect(screen.getByText('排队实例')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: /控制器不可用或存在失败/ }))
    expect(screen.queryByText('排队实例')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: /其他（未开始、已完成等）/ }))
    expect(screen.queryByText('排队实例')).not.toBeInTheDocument()
  })
})
