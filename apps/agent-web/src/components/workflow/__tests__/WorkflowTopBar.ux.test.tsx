import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import WorkflowTopBar from '../WorkflowTopBar'
import { pendingApprovalSummary } from '../pending-approval'
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow'

const { mobileBackProps } = vi.hoisted(() => ({
  mobileBackProps: { to: '' },
}))

vi.mock('@/components/MobileBackButton', () => ({
  default: (props: { to: string }) => {
    mobileBackProps.to = props.to
    return null
  },
}))

function node(overrides: Partial<WorkflowNodeData> = {}): WorkflowNodeData {
  return {
    id: 'n1',
    nodeKey: 'review',
    type: 'HUMAN',
    name: '人工评审',
    description: null,
    status: 'READY',
    stage: '评审',
    sessionId: null,
    prompts: null,
    artifactTitles: null,
    agentConfig: null,
    requiresWorktree: null,
    linkUpstreamPullRequest: false,
    sortOrder: 1,
    dependsOn: [],
    createdAt: '2026-11-27T00:00:00Z',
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

function instance(overrides: Partial<WorkflowInstanceData> = {}): WorkflowInstanceData {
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
    nodes: [node()],
    blackboard: [],
    blackboardTrash: [],
    additionalPrompts: [],
    pullRequestLinks: [],
    pendingInteractionSessionIds: [],
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }
}

function renderTopBar(overrides: Partial<WorkflowInstanceData> = {}, onOpenPendingApproval = vi.fn()) {
  render(
    <WorkflowTopBar
      instance={instance(overrides)}
      viewMode="list"
      onViewModeChange={vi.fn()}
      onOpenRename={vi.fn()}
      onOpenInspector={vi.fn()}
      onOpenPendingApproval={onOpenPendingApproval}
      onArchive={vi.fn()}
      onOpenDelete={vi.fn()}
    />,
  )
  return { onOpenPendingApproval }
}

describe('WorkflowTopBar 待审批定位与类型语义（T-WFUX9）', () => {
  it('待审批胶囊是按钮，点击触发页面回调', () => {
    const { onOpenPendingApproval } = renderTopBar()
    const capsule = screen.getByTestId('workflow-pending-approval')
    expect(capsule.tagName).toBe('BUTTON')
    fireEvent.click(capsule)
    expect(onOpenPendingApproval).toHaveBeenCalledTimes(1)
  })

  it('人类 READY 的最后节点展示「待审批」琥珀语义', () => {
    renderTopBar({
      lastNodeName: '人工评审',
      lastNodeStatus: 'READY',
      nodes: [node({ type: 'HUMAN', status: 'READY' })],
    })
    const badge = screen.getByTestId('workflow-last-node-status')
    expect(badge).toHaveTextContent('人工评审 · 待审批')
    expect(badge.className).toContain('warning')
  })

  it('非人类 READY 的最后节点展示「待开始」，不误报待审批', () => {
    renderTopBar({
      lastNodeName: '代码实现',
      lastNodeStatus: 'READY',
      nodes: [node({ id: 'n2', name: '代码实现', type: 'AI', status: 'READY' })],
    })
    const badge = screen.getByTestId('workflow-last-node-status')
    expect(badge).toHaveTextContent('代码实现 · 待开始')
    expect(badge).not.toHaveTextContent('待审批')
  })

  it('移动端返回统一回到 /workflows', () => {
    renderTopBar()
    expect(mobileBackProps.to).toBe('/workflows')
  })
})

describe('pendingApprovalSummary 点击目标优先级', () => {
  it('人类 READY 节点优先，其次待处理交互会话', () => {
    const summary = pendingApprovalSummary(
      instance({
        nodes: [
          node({ id: 'n1', type: 'HUMAN', status: 'READY', sessionId: 'sess-human' }),
          node({ id: 'n2', type: 'AI', status: 'RUNNING', sessionId: 'sess-ai' }),
        ],
        pendingInteractionSessionIds: ['sess-ai'],
      }),
    )
    expect(summary.firstNodeId).toBe('n1')
    expect(summary.firstSessionId).toBe('sess-human')

    const onlyInteraction = pendingApprovalSummary(
      instance({
        nodes: [node({ id: 'n2', type: 'AI', status: 'RUNNING', sessionId: 'sess-ai' })],
        pendingInteractionSessionIds: ['sess-ai'],
      }),
    )
    expect(onlyInteraction.firstNodeId).toBeNull()
    expect(onlyInteraction.firstSessionId).toBe('sess-ai')
  })
})
