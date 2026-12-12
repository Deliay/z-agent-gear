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

function instance(id: string, name: string, overrides: Partial<WorkflowInstanceSummaryData> = {}): WorkflowInstanceSummaryData {
  return {
    id,
    configuredWorkflowId: null,
    controllerId: 'ctrl-1',
    workspaceId: 'ws-1',
    name,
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

function connectionData(
  items: WorkflowInstanceSummaryData[],
  nextCursor: string | null,
  hasNextPage: boolean,
): GetWorkflowInstancesQuery {
  return { workflowInstances: { items, nextCursor, hasNextPage } }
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

    h.useQuery.mockReturnValue({
      data: connectionData(firstPage, 'cursor-1', true),
      loading: false,
      error: undefined,
      fetchMore: h.fetchMore,
      refetch: vi.fn(),
    })
    h.fetchMore.mockResolvedValue({ data: connectionData(secondPage, null, false) })

    const screen = await renderWithProviders(<WorkflowsIndexPage />, { withToaster: false })

    await expect.element(screen.getByText(longName)).toBeVisible()
    expectNoHorizontalOverflow(document.documentElement)

    const button = screen.getByRole('button', { name: /实例化工作流/ })
    expect(button.element()).toBeDisabled()
    await expect.element(screen.getByTestId('workflows-no-online-controller')).toBeVisible()

    await screen.getByRole('radio', { name: /待审批（人类节点待办）/ }).click()
    expect(document.body.textContent).not.toContain('已完成实例 2')
    expectNoHorizontalOverflow(document.documentElement)

    await screen.getByRole('radio', { name: '展示全部实例' }).click()
    await screen.getByRole('button', { name: '加载更多' }).click()
    await expect.element(screen.getByText('第二页长名称实例')).toBeVisible()
    expect(h.fetchMore).toHaveBeenCalledWith({
      variables: { first: 20, after: 'cursor-1' },
    })
    expectNoHorizontalOverflow(document.documentElement)
  })
})
