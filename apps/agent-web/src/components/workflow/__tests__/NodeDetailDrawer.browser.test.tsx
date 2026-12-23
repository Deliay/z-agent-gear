import { describe, expect, it, vi } from 'vitest'
import NodeDetailDrawer from '../NodeDetailDrawer'
import {
  expectElementWithinViewport,
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser'
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow'

vi.mock('@/components/session/MarkdownContent', () => ({
  default: ({ content }: { content: string }) => <div>{content}</div>,
}))

vi.mock('@apollo/client/react', () => ({
  useMutation: () => [vi.fn(), { loading: false }],
}))

vi.mock('@/hooks/useHumanNodeActions', () => ({
  useHumanNodeActions: () => ({
    input: '',
    setInput: vi.fn(),
    rejectOpen: false,
    setRejectOpen: vi.fn(),
    reason: '',
    setReason: vi.fn(),
    submitting: false,
    handleComplete: vi.fn(),
    handleReject: vi.fn(),
    canReject: false,
  }),
}))

vi.mock('sonner', () => ({
  Toaster: () => null,
  toast: { success: vi.fn(), error: vi.fn() },
}))

function node(): WorkflowNodeData {
  return {
    id: 'n1',
    nodeKey: 'implement',
    type: 'AI',
    name: '代码实现',
    description: '很长的说明'.repeat(40),
    status: 'READY',
    stage: '开发',
    sessionId: null,
    prompts: ['提示词'.repeat(60)],
    artifactTitles: null,
    agentConfig: {
      acpServerType: 'opencode',
      modeId: null,
      modelId: 'claude-sonnet-very-long-model-identifier-without-whitespace',
      initNewWorktree: true,
    },
    requiresWorktree: true,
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
    queuedAt: null,
    queuePosition: null,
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

describe('NodeDetailDrawer 抽屉宽度与溢出（T-WFUXB3）', () => {
  it('桌面端抽屉使用 sm:max-w-lg，长内容无横向溢出', async () => {
    await setViewport('DESKTOP')
    const screen = await renderWithProviders(
      <NodeDetailDrawer
        open
        onOpenChange={() => {}}
        instance={instance()}
        target={{ type: 'node', nodeId: 'n1' }}
        onEditNode={vi.fn()}
      />,
      { withToaster: false },
    )

    await screen.getByRole('button', { name: /展开 提示词与 Agent 配置/ }).click()
    const drawer = screen.getByTestId('node-detail-drawer').element() as HTMLElement
    expect(drawer.className).toContain('sm:max-w-lg')
    expect(drawer.getBoundingClientRect().width).toBeLessThanOrEqual(512 + 2)
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('窄屏抽屉全宽且不溢出', async () => {
    await setViewport({ width: 375, height: 812 })
    const screen = await renderWithProviders(
      <NodeDetailDrawer
        open
        onOpenChange={() => {}}
        instance={instance()}
        target={{ type: 'node', nodeId: 'n1' }}
        onEditNode={vi.fn()}
      />,
      { withToaster: false },
    )
    await screen.getByRole('button', { name: /展开 提示词与 Agent 配置/ }).click()
    const drawer = screen.getByTestId('node-detail-drawer').element() as HTMLElement
    expectElementWithinViewport(drawer)
    expectNoHorizontalOverflow(document.documentElement)
  })
})
