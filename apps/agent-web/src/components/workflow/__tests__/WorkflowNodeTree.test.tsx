import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import WorkflowNodeTree from '../WorkflowNodeTree'
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow'

vi.mock('@/components/session/MarkdownContent', () => ({
  default: ({ content }: { content: string }) => <div>{content}</div>,
}))

vi.mock('@apollo/client/react', () => ({
  useQuery: () => ({ data: undefined, loading: false }),
}))

function node(overrides: Partial<WorkflowNodeData> = {}): WorkflowNodeData {
  return {
    id: 'n1',
    nodeKey: 'implement',
    type: 'AI',
    name: '代码实现',
    description: null,
    status: 'READY',
    stage: '开发',
    sessionId: null,
    prompts: null,
    artifactTitles: null,
    agentConfig: {
      acpServerType: 'opencode',
      modeId: null,
      modelId: 'claude-sonnet',
      initNewWorktree: false,
    },
    requiresWorktree: false,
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

describe('WorkflowNodeTree 编辑能力单点与 Harness 友好名（T-WFUX）', () => {
  it('展示 Harness 友好名称与模型，不暴露原始枚举', () => {
    render(
      <WorkflowNodeTree
        instance={instance([node()])}
        onOpenSession={vi.fn()}
        onEditNode={vi.fn()}
      />,
    )
    expect(screen.getByText('OpenCode')).toBeInTheDocument()
    expect(screen.queryByText('opencode')).not.toBeInTheDocument()
    expect(screen.getByText('claude-sonnet')).toBeInTheDocument()
  })

  it('编辑/重启入口仅在实例页下发回调时渲染', () => {
    const { unmount } = render(
      <WorkflowNodeTree instance={instance([node()])} onOpenSession={vi.fn()} />,
    )
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument()
    unmount()

    const onEditNode = vi.fn()
    render(
      <WorkflowNodeTree
        instance={instance([node()])}
        onOpenSession={vi.fn()}
        onEditNode={onEditNode}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    expect(onEditNode.mock.calls[0][0]).toMatchObject({ id: 'n1' })
    expect(onEditNode.mock.calls[0][1]).toBeUndefined()
  })

  it('AI 运行中节点重启入口携带 restartMode 回调', () => {
    const onEditNode = vi.fn()
    render(
      <WorkflowNodeTree
        instance={instance([node({ status: 'RUNNING', startedAt: '2026-11-27T00:00:00Z' })])}
        onOpenSession={vi.fn()}
        onEditNode={onEditNode}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '重启' }))
    expect(onEditNode).toHaveBeenCalledWith(expect.objectContaining({ id: 'n1' }), true)
  })
})
