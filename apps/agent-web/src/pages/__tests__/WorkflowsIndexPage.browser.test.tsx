import { beforeEach, describe, expect, it, vi } from 'vitest'
import WorkflowsIndexPage from '../WorkflowsIndexPage'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'
import type { GetWorkflowInstancesQuery, WorkflowInstanceSummaryData } from '@/graphql/workflow'

const h = vi.hoisted(() => ({
  useHomeOverview: vi.fn(),
  useQuery: vi.fn(),
  fetchMore: vi.fn(),
  connection: null as GetWorkflowInstancesQuery['workflowInstances'] | null,
  navigate: vi.fn(),
}))

vi.mock('@apollo/client/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@apollo/client/react')>()
  return {
    ...actual,
    useQuery: () => h.useQuery(),
  }
})

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>()
  return {
    ...actual,
    useNavigate: () => h.navigate,
  }
})

vi.mock('@/stores/homeOverview', () => ({
  useHomeOverview: () => h.useHomeOverview(),
}))

vi.mock('@/stores/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/auth')>()
  return {
    ...actual,
    useAuth: () => ({ user: { name: 'Tester' } }),
  }
})

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => false,
}))

vi.mock('@/components/Sidebar', () => ({
  default: () => null,
}))

function instance(
  id: string,
  name: string,
  overrides: Partial<WorkflowInstanceSummaryData> = {},
): WorkflowInstanceSummaryData {
  return {
    id,
    configuredWorkflowId: null,
    controllerId: 'ctrl-1',
    workingDirectoryId: 'ws-1',
    name,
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

function connection(
  items: WorkflowInstanceSummaryData[],
  nextCursor: string | null,
  hasNextPage: boolean,
): GetWorkflowInstancesQuery['workflowInstances'] {
  return { items, nextCursor, hasNextPage }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('WorkflowsIndexPage 窄视口布局与分页（T-WCLP-B1）', () => {
  it('375px 单列无溢出；筛选可切换；真实点击加载更多且无横向溢出', async () => {
    await setViewport({ width: 375, height: 812 })
    h.useHomeOverview.mockReturnValue({
      data: {
        controllers: [{ id: 'ctrl-offline', name: '离线主机', status: 'offline' }],
        workflowInstances: [],
      },
      loading: false,
      error: undefined,
      refetch: vi.fn(),
    })

    const longName = `超长无空格实例名称${'x'.repeat(120)}`
    const firstPage = [
      instance('wf-1', longName, {
        resourceUnreleased: true,
        nodes: [{ id: 'n1', name: '人工评审', type: 'HUMAN', status: 'READY' }],
        lastNodeName: '人工评审',
        lastNodeStatus: 'READY',
      }),
      ...Array.from({ length: 19 }, (_, index) =>
        instance(`wf-${index + 2}`, `已完成实例 ${index + 2}`, {
          nodes: [{ id: 'n1', name: '实现', type: 'AI', status: 'DONE' }],
          lastNodeName: '实现',
          lastNodeStatus: 'DONE',
        }),
      ),
    ]
    const secondPage = [
      instance('wf-21', '第二页长名称实例', {
        nodes: [{ id: 'n1', name: '实现', type: 'AI', status: 'DONE' }],
        lastNodeName: '实现',
        lastNodeStatus: 'DONE',
      }),
    ]

    h.connection = connection(firstPage, 'cursor-1', true)
    h.useQuery.mockImplementation(() => ({
      data: h.connection ? { workflowInstances: h.connection } : undefined,
      loading: false,
      error: undefined,
      fetchMore: h.fetchMore,
      refetch: vi.fn(),
    }))
    // 模拟 Apollo 分页缓存 merge：追加页按 id 合并
    h.fetchMore.mockImplementation(async () => {
      if (!h.connection) return { data: undefined }
      h.connection = connection([...h.connection.items, ...secondPage], null, false)
      return { data: { workflowInstances: h.connection } }
    })

    const screen = await renderWithProviders(<WorkflowsIndexPage />, { withToaster: false })

    await expect.element(screen.getByText(longName)).toBeVisible()
    expect(document.querySelector('[data-testid="workflow-index-resource-unreleased"]')).toBeNull()
    expect(document.body.textContent).not.toContain('资源未释放')
    expectNoHorizontalOverflow(document.documentElement)
    const card = screen.getByText(longName).element().closest('button') as HTMLElement | null
    expect(card).not.toBeNull()
    expectNoHorizontalOverflow(card)

    const button = screen.getByRole('button', { name: /实例化工作流/ })
    expect(button.element()).toBeDisabled()
    await expect.element(screen.getByTestId('workflows-no-online-controller')).toBeVisible()

    await screen.getByRole('button', { name: '加载更多' }).click()
    await expect.element(screen.getByText('第二页长名称实例')).toBeVisible()
    expectNoHorizontalOverflow(document.documentElement)

    await screen.getByRole('radio', { name: /待审批（人类节点待办）/ }).click()
    await expect.poll(() => document.body.textContent).not.toContain('已完成实例 2')
    await expect.element(screen.getByText(longName)).toBeVisible()
    expectNoHorizontalOverflow(document.documentElement)

    await screen.getByRole('radio', { name: '展示全部实例' }).click()
    await expect.element(screen.getByText('第二页长名称实例')).toBeVisible()
    expectNoHorizontalOverflow(document.documentElement)
  })

})

describe('WorkflowsIndexPage 排队中实例窄视口（T-WFQ-INDEX-BROWSER）', () => {
  it('375px 长节点名/排队摘要卡片无横向溢出，执行中筛选包含 QUEUED 实例', async () => {
    await setViewport({ width: 375, height: 812 })
    const longNodeName = `超长无空格排队节点名称${'n'.repeat(120)}`
    const longInstanceName = `排队长名称实例${'i'.repeat(80)}`
    const queued = instance('wf-queued-long', longInstanceName, {
      nodes: [{ id: 'n1', name: longNodeName, type: 'AI', status: 'QUEUED' }],
      lastNodeName: longNodeName,
      lastNodeStatus: 'QUEUED',
      currentNodeNames: [],
    })
    h.useHomeOverview.mockReturnValue({
      data: {
        controllers: [{ id: 'ctrl-online', name: '在线主机', status: 'online' }],
        workflowInstances: [queued],
      },
      loading: false,
      error: undefined,
      refetch: vi.fn(),
    })
    h.connection = connection([queued], null, false)
    h.useQuery.mockImplementation(() => ({
      data: h.connection ? { workflowInstances: h.connection } : undefined,
      loading: false,
      error: undefined,
      fetchMore: h.fetchMore,
      refetch: vi.fn(),
    }))

    const screen = await renderWithProviders(<WorkflowsIndexPage />, { withToaster: false })

    await expect.element(screen.getByText(longInstanceName)).toBeVisible()
    const badge = screen.getByTestId('workflow-index-status')
    await expect.element(badge).toHaveTextContent('排队中')
    expect(badge.element()).toHaveAttribute('data-status', 'QUEUED')
    expectNoHorizontalOverflow(document.documentElement)
    const card = screen.getByText(longInstanceName).element().closest('button') as HTMLElement | null
    expect(card).not.toBeNull()
    expectNoHorizontalOverflow(card)

    await screen.getByRole('radio', { name: /存在执行中或返工中的节点/ }).click()
    await expect.element(screen.getByText(longInstanceName)).toBeVisible()
    expectNoHorizontalOverflow(document.documentElement)
  })
})
