import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import WorkflowAlertBanners from '../WorkflowAlertBanners'
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow'

function node(overrides: Partial<WorkflowNodeData> = {}): WorkflowNodeData {
  return {
    id: 'n1',
    nodeKey: 'implement',
    type: 'AI',
    name: '代码实现',
    description: null,
    status: 'FAILED',
    stage: '开发',
    sessionId: 'sess-1',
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
    tokenUsage: null,
    queuedAt: null,
    queuePosition: null,
    rejectInfo: null,
    failInfo: { reason: '测试失败', source: 'LLM_REPORTED', at: '' },
    ...overrides,
  }
}

function instance(): WorkflowInstanceData {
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
    createdAt: '',
    updatedAt: '',
  }
}

function renderBanner(onRestartNode?: (node: WorkflowNodeData) => void) {
  render(
    <WorkflowAlertBanners
      instance={instance()}
      blockedNodes={[node()]}
      onOpenContinue={vi.fn()}
      onSelectNode={vi.fn()}
      onOpenSession={vi.fn()}
      onRestartNode={onRestartNode}
    />,
  )
}

describe('WorkflowAlertBanners 失败节点一键重启（T-WFUX8）', () => {
  it('失败节点行提供「重启节点」并回调节点', () => {
    const onRestartNode = vi.fn()
    renderBanner(onRestartNode)

    fireEvent.click(screen.getByRole('button', { name: '重启节点' }))
    expect(onRestartNode).toHaveBeenCalledTimes(1)
    expect(onRestartNode.mock.calls[0][0]).toMatchObject({ id: 'n1', status: 'FAILED' })
  })

  it('未下发重启回调（实例不可用）时按钮禁用并说明原因', () => {
    renderBanner(undefined)
    const button = screen.getByRole('button', { name: '重启节点' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', '实例不可用，请先接续')
  })
})
