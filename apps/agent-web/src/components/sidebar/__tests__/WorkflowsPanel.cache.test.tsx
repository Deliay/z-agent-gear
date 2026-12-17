import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MockedProvider } from '@apollo/client/testing/react'
import WorkflowsPanel from '../WorkflowsPanel'
import { createAgentGearCache } from '@/lib/apollo-cache'
import { GET_WORKFLOW_INSTANCES } from '@/graphql/workflow'

vi.mock('react-router-dom', () => ({
  NavLink: ({ children, to, title }: { children: ReactNode; to: string; title?: string }) => (
    <a href={to} title={title}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
}))

function instance(id: string, name: string) {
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
    archived: true,
    unavailableReason: null,
    resourceScopeRelation: null,
    isolationMode: null,
    resourceUnreleased: false,
    workingDirectory: { __typename: 'WorkingDirectory', id: 'ws-1', name: '仓库' },
    controller: { __typename: 'Controller', id: 'ctrl-1', name: '主机' },
    nodes: [{ __typename: 'WorkflowNode', id: 'n1', type: 'AI', status: 'DONE' }],
    createdAt: '2026-12-12T03:00:00Z',
    updatedAt: '2026-12-12T03:00:00Z',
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
  return [
    {
      request: {
        query: GET_WORKFLOW_INSTANCES,
        variables: { archived: true, first: 20 },
      },
      result: {
        data: {
          workflowInstances: connection([instance('wf-1', '归档实例一')], 'c1', true),
        },
      },
    },
    {
      request: {
        query: GET_WORKFLOW_INSTANCES,
        variables: { archived: true, first: 20, after: 'c1' },
      },
      result: {
        data: {
          workflowInstances: connection([instance('wf-2', '归档实例二')], null, false),
        },
      },
    },
  ]
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('WorkflowsPanel 归档分页缓存回归（真实 Apollo InMemoryCache）', () => {
  it('加载更多后更新第一页实例字段，归档追加页仍在且无重复', async () => {
    const cache = createAgentGearCache()
    render(
      <MockedProvider mocks={mocks()} cache={cache}>
        <WorkflowsPanel workflowInstances={[]} filterQuery="" onClearFilter={vi.fn()} />
      </MockedProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: '已归档' }))
    await screen.findByText('归档实例一')
    fireEvent.click(screen.getByTestId('sidebar-archived-load-more'))

    await screen.findByText('归档实例二')
    expect(screen.getAllByText('归档实例二')).toHaveLength(1)

    act(() => {
      cache.modify({
        id: 'WorkflowInstance:wf-1',
        fields: {
          updatedAt: () => '2026-12-12T04:00:00Z',
          currentNodeNames: () => ['新阶段'],
        },
      })
    })

    await waitFor(() => expect(screen.getAllByText('归档实例二')).toHaveLength(1))
    expect(screen.getAllByText('归档实例一')).toHaveLength(1)
    expect(screen.queryByTestId('sidebar-archived-load-more')).not.toBeInTheDocument()
  })
})
