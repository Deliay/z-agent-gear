import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MockedProvider } from '@apollo/client/testing/react'
import WorkflowsIndexPage from '../WorkflowsIndexPage'
import { createAgentGearCache } from '@/lib/apollo-cache'
import { GET_WORKFLOW_INSTANCES } from '@/graphql/workflow'

const h = vi.hoisted(() => ({
  useHomeOverview: vi.fn(),
  navigate: vi.fn(),
}))

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>()
  return { ...actual, useNavigate: () => h.navigate }
})

vi.mock('@/stores/homeOverview', () => ({
  useHomeOverview: () => h.useHomeOverview(),
}))

vi.mock('@/stores/auth', () => ({
  useAuth: () => ({ user: { name: 'Tester' } }),
}))

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => false,
}))

vi.mock('@/components/Sidebar', () => ({
  default: () => null,
}))

vi.mock('@/components/workflow/InstantiateWorkflowDialog', () => ({
  default: () => null,
}))

function instance(id: string, name: string, updatedAt = '2026-12-12T03:00:00Z') {
  return {
    __typename: 'WorkflowInstance',
    id,
    configuredWorkflowId: null,
    controllerId: 'ctrl-1',
    workingDirectoryId: 'ws-1',
    resourceWorkspaceId: 'org-1',
    name,
    currentNodeNames: [],
    lastNodeName: '实现',
    lastNodeStatus: 'DONE',
    archived: false,
    unavailableReason: null,
    resourceScopeRelation: null,
    isolationMode: null,
    resourceUnreleased: false,
    workingDirectory: { __typename: 'WorkingDirectory', id: 'ws-1', name: '仓库' },
    controller: { __typename: 'Controller', id: 'ctrl-1', name: '主机' },
    nodes: [{ __typename: 'WorkflowNode', id: 'n1', type: 'AI', status: 'DONE' }],
    createdAt: updatedAt,
    updatedAt,
  }
}

function connection(
  items: ReturnType<typeof instance>[],
  nextCursor: string | null,
  hasNextPage: boolean,
) {
  return {
    __typename: 'WorkflowInstanceConnection',
    items,
    nextCursor,
    hasNextPage,
  }
}

function mocks() {
  const firstPage = [instance('wf-1', '实例一'), instance('wf-2', '实例二')]
  const secondPage = [instance('wf-3', '实例三')]
  return {
    firstPage,
    secondPage,
    mocks: [
      {
        request: { query: GET_WORKFLOW_INSTANCES, variables: { first: 20 } },
        result: { data: { workflowInstances: connection(firstPage, 'c1', true) } },
      },
      {
        request: {
          query: GET_WORKFLOW_INSTANCES,
          variables: { first: 20, after: 'c1' },
        },
        result: { data: { workflowInstances: connection(secondPage, null, false) } },
      },
    ],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.useHomeOverview.mockReturnValue({
    data: {
      controllers: [{ id: 'ctrl-1', name: '在线主机', status: 'online' }],
      workflowInstances: [],
    },
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  })
})

describe('WorkflowsIndexPage 分页缓存回归（真实 Apollo InMemoryCache）', () => {
  it('筛选只作用于已加载连接项，切换筛选不触发额外请求', async () => {
    const cache = createAgentGearCache()
    const { mocks: apolloMocks } = mocks()
    render(
      <MockedProvider mocks={apolloMocks} cache={cache}>
        <WorkflowsIndexPage />
      </MockedProvider>,
    )

    await screen.findByText('实例一')
    fireEvent.click(screen.getByRole('radio', { name: /待审批（人类节点待办）/ }))
    expect(screen.queryByText('实例一')).not.toBeInTheDocument()
    expect(screen.getByText('当前筛选下暂无实例')).toBeInTheDocument()
  })

  it('加载更多后更新第一页实例字段，追加页仍在且无重复、顺序稳定', async () => {
    const cache = createAgentGearCache()
    const { mocks: apolloMocks } = mocks()
    render(
      <MockedProvider mocks={apolloMocks} cache={cache}>
        <WorkflowsIndexPage />
      </MockedProvider>,
    )

    await screen.findByText('实例一')
    await screen.findByText('实例二')
    screen.getByRole('button', { name: '加载更多' }).click()

    await screen.findByText('实例三')
    expect(screen.getAllByText('实例三')).toHaveLength(1)

    // 模拟 HOME_OVERVIEW 轮询更新第一页实例实体，触发连接重新读取
    act(() => {
      cache.modify({
        id: 'WorkflowInstance:wf-1',
        fields: {
          updatedAt: () => '2026-12-12T04:00:00Z',
          currentNodeNames: () => ['新阶段'],
        },
      })
    })

    await waitFor(() => expect(screen.getAllByText('实例三')).toHaveLength(1))
    expect(screen.getAllByText('实例一')).toHaveLength(1)
    expect(screen.getAllByText('实例二')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument()

    const ordered = ['实例一', '实例二', '实例三'].map((name) => screen.getByText(name))
    expect(ordered[0].compareDocumentPosition(ordered[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(ordered[1].compareDocumentPosition(ordered[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
