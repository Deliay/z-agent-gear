import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import NodeDetailDrawer from '../NodeDetailDrawer'
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow'

vi.mock('@/components/session/MarkdownContent', () => ({
  default: ({ content }: { content: string }) => <div data-testid="markdown-content">{content}</div>,
}))

vi.mock('@apollo/client/react', () => ({
  useMutation: () => [vi.fn(), { loading: false }],
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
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
    prompts: ['按方案实现', '补充测试'],
    artifactTitles: null,
    agentConfig: {
      acpServerType: 'opencode',
      modeId: null,
      modelId: 'claude-sonnet',
      initNewWorktree: true,
    },
    requiresWorktree: true,
    linkUpstreamPullRequest: false,
    sortOrder: null,
    dependsOn: [],
    createdAt: '2026-11-27T00:00:00Z',
    startedAt: null,
    reworkedAt: '2026-11-27T03:00:00Z',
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
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }
}

function renderDrawer({
  nodeOverrides = {},
  onEditNode,
  unavailable = false,
}: {
  nodeOverrides?: Partial<WorkflowNodeData>
  onEditNode?: (node: WorkflowNodeData) => void
  unavailable?: boolean
} = {}) {
  const editMock = vi.fn(onEditNode)
  render(
    <NodeDetailDrawer
      open
      onOpenChange={() => {}}
      instance={instance({ nodes: [node(nodeOverrides)] })}
      target={{ type: 'node', nodeId: 'n1' }}
      unavailable={unavailable}
      onEditNode={editMock}
    />,
  )
  return { onEditNode: editMock }
}

describe('NodeDetailDrawer 编辑入口与提示词配置（T-WFUX7）', () => {
  it('未开始节点（READY 且 startedAt=null）展示「编辑节点」并回调', () => {
    const { onEditNode } = renderDrawer()
    fireEvent.click(screen.getByRole('button', { name: '编辑节点' }))
    expect(onEditNode).toHaveBeenCalledTimes(1)
    expect(onEditNode.mock.calls[0][0]).toMatchObject({ id: 'n1', status: 'READY' })
  })

  it('已开始节点不展示编辑入口', () => {
    render(
      <NodeDetailDrawer
        open
        onOpenChange={() => {}}
        instance={instance({
          nodes: [node({ status: 'RUNNING', startedAt: '2026-11-27T01:00:00Z' })],
        })}
        target={{ type: 'node', nodeId: 'n1' }}
        onEditNode={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: '编辑节点' })).not.toBeInTheDocument()
  })

  it('实例不可用时编辑入口禁用并说明原因', () => {
    renderDrawer({ unavailable: true })
    const button = screen.getByRole('button', { name: '编辑节点' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', '实例不可用，请先接续')
  })

  it('提示词与 Agent 配置默认折叠，展开后展示提示词/Harness 友好名/模型', () => {
    renderDrawer()
    const toggle = screen.getByRole('button', { name: /展开 提示词与 Agent 配置/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('按方案实现')).not.toBeInTheDocument()

    fireEvent.click(toggle)
    expect(screen.getByText('按方案实现')).toBeInTheDocument()
    expect(screen.getByText('补充测试')).toBeInTheDocument()
    expect(screen.getByText('OpenCode')).toBeInTheDocument()
    expect(screen.getByText('claude-sonnet')).toBeInTheDocument()
  })

  it('抽屉桌面端放宽至 sm:max-w-lg，时间字段格式化为易读时间并保留 ISO tooltip', () => {
    renderDrawer({ nodeOverrides: { status: 'RUNNING', startedAt: '2026-11-27T01:00:00Z' } })
    expect(screen.getByTestId('node-detail-drawer').className).toContain('sm:max-w-lg')
    expect(
      screen
        .getAllByText(/^\d{2}-\d{2} \d{2}:\d{2}$/, { selector: '[title]' })
        .map((element) => element.getAttribute('title')),
    ).toContain('2026-11-27T01:00:00Z')
  })

  it('QUEUED 节点详情展示排队信息与等待原因，无编辑/重启/失败入口', () => {
    const queuedAt = new Date(2026, 11, 23, 8, 30).toISOString()
    renderDrawer({
      nodeOverrides: { type: 'AI', status: 'QUEUED', queuedAt, queuePosition: 1 },
    })
    expect(screen.getByTestId('drawer-node-status')).toHaveTextContent('排队中 · 第 1 位')
    expect(screen.getByTestId('drawer-queue-section')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '编辑节点' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重启节点' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '立即失败' })).not.toBeInTheDocument()
  })
})
