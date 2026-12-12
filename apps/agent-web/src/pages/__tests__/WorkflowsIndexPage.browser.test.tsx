import { beforeEach, describe, expect, it, vi } from 'vitest'
import WorkflowsIndexPage from '../WorkflowsIndexPage'
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'
import type { WorkflowInstanceSummaryData } from '@/graphql/workflow'

const h = vi.hoisted(() => ({
  useHomeOverview: vi.fn(),
  navigate: vi.fn(),
}))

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

beforeEach(() => {
  vi.clearAllMocks()
})

describe('WorkflowsIndexPage 窄视口布局（T-WFUXB2）', () => {
  it('375px 单列无溢出；筛选可切换；无在线控制器时禁用按钮有可访问名称与引导', async () => {
    await setViewport({ width: 375, height: 812 })
    h.useHomeOverview.mockReturnValue({
      data: {
        controllers: [{ id: 'ctrl-offline', name: '离线主机', status: 'offline' }],
        workflowInstances: [
          instance('wf-1', '待审批实例', {
            nodes: [{ id: 'n1', name: '人工评审', type: 'HUMAN', status: 'READY' }],
            lastNodeName: '人工评审',
            lastNodeStatus: 'READY',
          }),
          instance('wf-2', '已完成实例', {
            nodes: [{ id: 'n1', name: '实现', type: 'AI', status: 'DONE' }],
            lastNodeName: '实现',
            lastNodeStatus: 'DONE',
          }),
        ],
      },
      loading: false,
      error: undefined,
      refetch: vi.fn(),
    })

    const screen = await renderWithProviders(<WorkflowsIndexPage />, { withToaster: false })
    await expect.element(screen.getByText('待审批实例')).toBeVisible()

    const button = screen.getByRole('button', { name: /实例化工作流/ })
    expect(button.element()).toBeDisabled()
    await expect.element(screen.getByTestId('workflows-no-online-controller')).toBeVisible()

    await screen.getByRole('radio', { name: /待审批（人类节点待办）/ }).click()
    expect(document.body.textContent).not.toContain('已完成实例')

    expectNoHorizontalOverflow(document.documentElement)
  })
})
