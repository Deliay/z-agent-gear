import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import WorkflowsIndexPage from '../WorkflowsIndexPage'
import type { WorkflowInstanceSummaryData } from '@/graphql/workflow'

const h = vi.hoisted(() => ({
  useHomeOverview: vi.fn(),
  navigate: vi.fn(),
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
    workspaceId: 'ws-1',
    currentNodeNames: [],
    lastNodeName: null,
    lastNodeStatus: null,
    archived: false,
    unavailableReason: null,
    workspace: { id: 'ws-1', name: '仓库' },
    controller: { id: 'ctrl-1', name: '主机' },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    nodes: [],
    ...overrides,
  }
}

function setupHome(overrides: {
  workflowInstances?: WorkflowInstanceSummaryData[]
  controllers?: Array<{ id: string; name: string; status: string }>
  loading?: boolean
  error?: Error
  data?: boolean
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
  return { refetch }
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

  it('卡片展示不可用徽标与相对更新时间（title 为完整时间）', () => {
    setupHome({
      workflowInstances: [
        makeInstance({
          id: 'wf-unavailable',
          name: '离线实例',
          unavailableReason: 'CONTROLLER_OFFLINE',
          updatedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        }),
      ],
      controllers: [{ id: 'ctrl-online', name: '在线主机', status: 'online' }],
    })
    render(<WorkflowsIndexPage />)

    expect(screen.getByTestId('workflow-index-unavailable')).toHaveTextContent('控制器离线')
    const relative = screen.getByText('5m')
    expect(relative).toHaveAttribute('title', expect.stringContaining('2026'))
  })
})
