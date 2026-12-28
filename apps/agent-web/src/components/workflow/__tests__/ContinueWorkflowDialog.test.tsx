import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import ContinueWorkflowDialog from '../ContinueWorkflowDialog'
import type { WorkflowInstanceData } from '@/graphql/workflow'
import { harnessLabel } from '@/lib/harness-labels'

const mockUseQuery = vi.fn()
const mockContinueWorkflowInstance = vi.fn()
const mockCreateWorkingDirectory = vi.fn()

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (mutation: unknown) => {
    const name = (mutation as { definitions?: Array<{ name?: { value?: string } }> }).definitions?.[0]?.name?.value
    return [name === 'ContinueWorkflowInstance' ? mockContinueWorkflowInstance : mockCreateWorkingDirectory]
  },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('@/components/settings/AddWorkingDirectoryDialog', () => ({
  default: ({ open, onSelect }: { open: boolean; onSelect: (path: string) => void }) =>
    open ? (
      <button type="button" onClick={() => onSelect('/new/path')}>
        选择目录
      </button>
    ) : null,
}))

function queryName(query: unknown): string {
  const definitions = (query as { definitions?: Array<{ name?: { value?: string } }> }).definitions ?? []
  return definitions[0]?.name?.value ?? ''
}

function makeInstance(overrides: Partial<WorkflowInstanceData> = {}): WorkflowInstanceData {
  return {
    id: 'inst-1',
    configuredWorkflowId: null,
    controllerId: 'old-ctrl',
    workingDirectoryId: 'old-ws',
    name: '示例工作流',
    currentNodeNames: [],
    lastNodeName: null,
    lastNodeStatus: null,
    archived: false,
    unavailableReason: 'CONTROLLER_OFFLINE',
    workingDirectory: { id: 'old-ws', name: '旧工作目录' },
    controller: { id: 'old-ctrl', name: '旧主机' },
    workflowWorktreePath: null,
    workflowWorktreeBranch: null,
    nodes: [
      {
        id: 'n-ai-1',
        nodeKey: 'n1',
        type: 'AI',
        name: '方案',
        description: null,
        status: 'RUNNING',
        stage: '阶段',
        sessionId: null,
        prompts: null,
        artifactTitles: null,
        agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
        requiresWorktree: false,
        dependsOn: [],
        linkUpstreamPullRequest: false,
        sortOrder: null,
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
      },
      {
        id: 'n-ai-2',
        nodeKey: 'n2',
        type: 'AI',
        name: '实现',
        description: null,
        status: 'REWORK',
        stage: '阶段',
        sessionId: null,
        prompts: null,
        artifactTitles: null,
        agentConfig: { acpServerType: 'kimi_code', modeId: null, modelId: null, initNewWorktree: false },
        requiresWorktree: false,
        dependsOn: [],
        linkUpstreamPullRequest: false,
        sortOrder: null,
        createdAt: '',
        startedAt: null,
        reworkedAt: null,
        reworkCount: 1,
        retryCount: 0,
        nextRetryAt: null,
        rejectInfo: null,
        failInfo: null,
        tokenUsage: null,
        queuedAt: null,
        queuePosition: null,
      },
      {
        id: 'n-ai-done',
        nodeKey: 'n3',
        type: 'AI',
        name: '已完成',
        description: null,
        status: 'DONE',
        stage: '阶段',
        sessionId: null,
        prompts: null,
        artifactTitles: null,
        agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
        requiresWorktree: false,
        dependsOn: [],
        linkUpstreamPullRequest: false,
        sortOrder: null,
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
      },
      {
        id: 'n-human',
        nodeKey: 'n4',
        type: 'HUMAN',
        name: '验收',
        description: null,
        status: 'READY',
        stage: '阶段',
        sessionId: null,
        prompts: null,
        artifactTitles: null,
        agentConfig: null,
        requiresWorktree: false,
        dependsOn: [],
        linkUpstreamPullRequest: false,
        sortOrder: null,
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
      },
    ],
    blackboard: [],
    blackboardTrash: [],
    additionalPrompts: [],
    pullRequestLinks: [],
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }
}

interface QueryFixtures {
  controllers?: Array<{ id: string; name: string; status: string }>
  workingDirectories?: Array<Record<string, unknown>>
  capabilities?: Array<{ type: string; available: boolean }>
  git?: { isGitRepo: boolean }
  gitLoading?: boolean
  refetchWorkingDirectories?: () => Promise<unknown>
}

function mockQueries(fixtures: QueryFixtures = {}) {
  const {
    controllers = [
      { id: 'ctrl-a', name: '新主机A', status: 'online' },
      { id: 'ctrl-c', name: '新主机C', status: 'online' },
      { id: 'old-ctrl', name: '旧主机', status: 'offline' },
    ],
    workingDirectories = [
      { id: 'ws-a', controllerId: 'ctrl-a', name: '目标工作目录', path: '/repo/a', isEnabled: true },
      { id: 'ws-c', controllerId: 'ctrl-c', name: 'C 工作目录', path: '/repo/c', isEnabled: true },
      { id: 'ws-disabled', controllerId: 'ctrl-a', name: '禁用工作目录', path: '/repo/x', isEnabled: false },
    ],
    capabilities = [
      { type: 'opencode', available: true },
      { type: 'kimi_code', available: true },
      { type: 'cursor', available: false },
    ],
    git = { isGitRepo: true },
    gitLoading = false,
    refetchWorkingDirectories = vi.fn().mockResolvedValue(undefined),
  } = fixtures

  mockUseQuery.mockImplementation((query: unknown, options?: { skip?: boolean }) => {
    if (options?.skip) return { data: undefined }
    const name = queryName(query)
    if (name === 'GetControllers') return { data: { controllers } }
    if (name === 'GetVisibleWorkingDirectories') return { data: { visibleWorkingDirectories: workingDirectories }, refetch: refetchWorkingDirectories }
    if (name === 'GetAcpCapabilities') return { data: { acpCapabilities: capabilities } }
    if (name === 'DetectGitRepo') return { data: { detectGitRepo: git }, loading: gitLoading }
    return { data: undefined }
  })
  return { refetchWorkingDirectories }
}

function renderDialog(instance = makeInstance()) {
  return render(<ContinueWorkflowDialog open onOpenChange={vi.fn()} instance={instance} />)
}

async function selectWorkspaceOption(name: string) {
  fireEvent.click(screen.getByRole('combobox', { name: '工作目录' }))
  const option = await screen.findByRole('option', { name })
  fireEvent.pointerDown(option, { pointerType: 'mouse' })
  fireEvent.click(option)
}

describe('ContinueWorkflowDialog（T-WEB2/3/4）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockContinueWorkflowInstance.mockResolvedValue({ data: { continueWorkflowInstance: { id: 'inst-1', unavailableReason: null } } })
    mockCreateWorkingDirectory.mockResolvedValue({ data: { createWorkingDirectory: { id: 'ws-new' } } })
  })

  it('T-WEB2a 默认值：Worktree 勾选、只列出未完成 AI 节点并默认沿用原 Harness', async () => {
    mockQueries()
    renderDialog()

    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: '新控制器' })).toHaveTextContent('新主机A'),
    )
    await selectWorkspaceOption('目标工作目录')
    expect(screen.getByRole('switch', { name: '创建新 Worktree' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('harness-mapping-n-ai-1')).toBeInTheDocument()
    expect(screen.getByTestId('harness-mapping-n-ai-2')).toBeInTheDocument()
    expect(screen.queryByTestId('harness-mapping-n-ai-done')).not.toBeInTheDocument()
    expect(screen.queryByTestId('harness-mapping-n-human')).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '方案 Harness' })).toHaveTextContent('OpenCode')
    expect(screen.getByRole('combobox', { name: '实现 Harness' })).toHaveTextContent('Kimi Code')
  })

  it('T-WEB2b 原 Harness 不在能力清单：留空并提示改选', async () => {
    mockQueries({ capabilities: [{ type: 'opencode', available: true }] })
    renderDialog()

    expect(screen.getByRole('combobox', { name: '实现 Harness' })).toHaveTextContent('请选择 Harness')
    expect(screen.getByText('原 Harness 不可用，请改选')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认接续' })).toBeDisabled()
  })

  it('T-WEB3 门控：未选工作目录禁用；非 Git 勾选 Worktree 禁用并提示；就绪后提交映射', async () => {
    mockQueries()
    renderDialog()

    await waitFor(() => expect(screen.getByRole('combobox', { name: '新控制器' })).toHaveTextContent('新主机A'))
    expect(screen.getByRole('button', { name: '确认接续' })).toBeDisabled()

    await selectWorkspaceOption('目标工作目录')
    expect(screen.getByRole('button', { name: '确认接续' })).not.toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: '确认接续' }))
    await waitFor(() => expect(mockContinueWorkflowInstance).toHaveBeenCalledTimes(1))
    expect(mockContinueWorkflowInstance.mock.calls[0][0]).toMatchObject({
      variables: {
        id: 'inst-1',
        input: {
          controllerId: 'ctrl-a',
          workingDirectoryId: 'ws-a',
          createWorkflowWorktree: true,
          harnessMappings: [
            { nodeId: 'n-ai-1', acpServerType: 'opencode' },
            { nodeId: 'n-ai-2', acpServerType: 'kimi_code' },
          ],
        },
      },
    })
  })

  it('T-WEB3b 非 Git 工作目录：勾选框置灰未勾选 + 提示，且允许不创建 Worktree 继续接续', async () => {
    mockQueries({ git: { isGitRepo: false } })
    renderDialog()

    await waitFor(() => expect(screen.getByRole('combobox', { name: '新控制器' })).toHaveTextContent('新主机A'))
    await selectWorkspaceOption('目标工作目录')

    const checkbox = screen.getByRole('switch', { name: '创建新 Worktree' })
    expect(checkbox).toHaveAttribute('aria-disabled', 'true')
    expect(checkbox).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByText('目标工作目录不是 Git 仓库，将不创建 Worktree 继续接续')).toBeInTheDocument()
    const confirm = screen.getByRole('button', { name: '确认接续' })
    expect(confirm).not.toBeDisabled()

    fireEvent.click(confirm)
    await waitFor(() => expect(mockContinueWorkflowInstance).toHaveBeenCalledTimes(1))
    expect(mockContinueWorkflowInstance.mock.calls[0][0]).toMatchObject({
      variables: {
        input: {
          controllerId: 'ctrl-a',
          workingDirectoryId: 'ws-a',
          createWorkflowWorktree: false,
          harnessMappings: [
            { nodeId: 'n-ai-1', acpServerType: 'opencode' },
            { nodeId: 'n-ai-2', acpServerType: 'kimi_code' },
          ],
        },
      },
    })
  })

  it('T-WEB4 浏览目录新建工作目录：调用 CREATE_WORKING_DIRECTORY 并选中新工作目录；切换控制器重置', async () => {
    const { refetchWorkingDirectories } = mockQueries()
    renderDialog()

    await waitFor(() => expect(screen.getByRole('combobox', { name: '新控制器' })).toHaveTextContent('新主机A'))
    await selectWorkspaceOption('目标工作目录')

    fireEvent.click(screen.getByRole('button', { name: '浏览目录新建…' }))
    fireEvent.click(screen.getByRole('button', { name: '选择目录' }))

    await waitFor(() =>
      expect(mockCreateWorkingDirectory).toHaveBeenCalledWith({
        variables: { input: { controllerId: 'ctrl-a', path: '/new/path' } },
      }),
    )
    expect(refetchWorkingDirectories).toHaveBeenCalled()

    // 切换控制器：工作目录与 Harness 覆盖重置
    fireEvent.click(screen.getByRole('combobox', { name: '新控制器' }))
    const option = await screen.findByRole('option', { name: '新主机C' })
    fireEvent.pointerDown(option, { pointerType: 'mouse' })
    fireEvent.click(option)

    expect(screen.getByRole('combobox', { name: '工作目录' })).toHaveTextContent('选择工作目录')
    expect(screen.getByRole('combobox', { name: '方案 Harness' })).toHaveTextContent('OpenCode')
  })
})

describe('ContinueWorkflowDialog 弹窗布局契约（T-WFUX12）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('固定头尾 + 主体滚动；下拉补齐 SelectIcon；加载期不闪现「不是 Git 仓库」', async () => {
    mockQueries({ gitLoading: true })
    renderDialog()

    const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement
    expect(content.className).toContain('flex')
    expect(content.className).toContain('max-h-app-viewport-inset')
    expect(content.className).toContain('flex-col')
    expect(content.className).toContain('overflow-hidden')
    expect(content.querySelector('.overflow-y-auto')).toBeTruthy()
    expect(
      screen.getByRole('combobox', { name: '新控制器' }).querySelector('[data-slot="select-icon"]'),
    ).toBeTruthy()

    await waitFor(() => expect(screen.getByRole('combobox', { name: '新控制器' })).toHaveTextContent('新主机A'))
    await selectWorkspaceOption('目标工作目录')
    expect(screen.queryByText('目标工作目录不是 Git 仓库，将不创建 Worktree 继续接续')).not.toBeInTheDocument()
  })

  it('有未保存改动时关闭弹出确认；无改动直接关闭', async () => {
    const onOpenChange = vi.fn()
    mockQueries()
    render(<ContinueWorkflowDialog open onOpenChange={onOpenChange} instance={makeInstance()} />)

    await waitFor(() => expect(screen.getByRole('combobox', { name: '新控制器' })).toHaveTextContent('新主机A'))
    await selectWorkspaceOption('目标工作目录')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))

    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByText('放弃未保存的改动？')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '放弃并关闭' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe('ContinueWorkflowDialog 三元组映射（T-WFCO1~6）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockContinueWorkflowInstance.mockResolvedValue({ data: { continueWorkflowInstance: { id: 'inst-1', unavailableReason: null } } })
    mockCreateWorkingDirectory.mockResolvedValue({ data: { createWorkingDirectory: { id: 'ws-new' } } })
  })

  function instanceWithModes(overrides: Partial<WorkflowInstanceData> = {}) {
    const base = makeInstance()
    return makeInstance({
      nodes: base.nodes.map((node) => {
        if (node.id === 'n-ai-1') {
          return {
            ...node,
            agentConfig: { acpServerType: 'opencode', modeId: 'code', modelId: 'gpt-5', initNewWorktree: false },
          }
        }
        if (node.id === 'n-ai-2') {
          return {
            ...node,
            agentConfig: { acpServerType: 'cursor', modeId: 'legacy', modelId: 'legacy-model', initNewWorktree: false },
          }
        }
        return node
      }),
      ...overrides,
    })
  }

  async function selectRowHarness(nodeName: string, value: string) {
    fireEvent.click(screen.getByRole('combobox', { name: `${nodeName} Harness` }))
    const option = await screen.findByRole('option', { name: harnessLabel(value) })
    fireEvent.pointerDown(option, { pointerType: 'mouse' })
    fireEvent.click(option)
  }

  async function selectBatchHarness(value: string) {
    fireEvent.click(screen.getByRole('combobox', { name: '批量 Harness 工具' }))
    const option = await screen.findByRole('option', { name: value })
    fireEvent.pointerDown(option, { pointerType: 'mouse' })
    fireEvent.click(option)
  }

  it('T-WFCO1 默认沿用可用原 Harness + 原 Mode/Model；不可用整体清空', async () => {
    mockQueries({ capabilities: [{ type: 'opencode', available: true }, { type: 'kimi_code', available: true }] })
    renderDialog(instanceWithModes())

    expect(screen.getByLabelText('方案 Mode')).toHaveValue('code')
    expect(screen.getByLabelText('方案 模型')).toHaveValue('gpt-5')
    // n-ai-2 原 Harness cursor 不在能力清单 → 整体清空待改选
    expect(screen.getByLabelText('实现 Mode')).toHaveValue('')
    expect(screen.getByLabelText('实现 模型')).toHaveValue('')
  })

  it('T-WFCO2 切换 Harness 原子清空该行 Mode/Model', async () => {
    mockQueries({ capabilities: [{ type: 'opencode', available: true }, { type: 'kimi_code', available: true }] })
    renderDialog(instanceWithModes())

    expect(screen.getByLabelText('方案 Mode')).toHaveValue('code')
    await selectRowHarness('方案', 'kimi_code')
    await waitFor(() => expect(screen.getByLabelText('方案 Mode')).toHaveValue(''))
    expect(screen.getByLabelText('方案 模型')).toHaveValue('')
  })

  it('T-WFCO3 批量应用全部未完成 AI 节点，并随确认提交', async () => {
    mockQueries({ capabilities: [{ type: 'opencode', available: true }, { type: 'kimi_code', available: true }] })
    renderDialog(instanceWithModes())
    await selectWorkspaceOption('目标工作目录')

    await selectBatchHarness('kimi_code')
    fireEvent.click(screen.getByRole('button', { name: '应用到全部 AI 节点' }))

    fireEvent.click(screen.getByRole('button', { name: '确认接续' }))
    await waitFor(() => expect(mockContinueWorkflowInstance).toHaveBeenCalledTimes(1))
    const mappings = mockContinueWorkflowInstance.mock.calls[0][0].variables.input.harnessMappings
    expect(mappings).toEqual([
      { nodeId: 'n-ai-1', acpServerType: 'kimi_code', modeId: null, modelId: null },
      { nodeId: 'n-ai-2', acpServerType: 'kimi_code', modeId: null, modelId: null },
    ])
  })

  it('T-WFCO4 onlyUnconfigured 只补空，不覆盖已有映射', async () => {
    mockQueries({ capabilities: [{ type: 'opencode', available: true }, { type: 'kimi_code', available: true }] })
    renderDialog(instanceWithModes())
    await selectWorkspaceOption('目标工作目录')

    fireEvent.click(screen.getByRole('switch', { name: '仅填充未配置的 AI 节点' }))
    await selectBatchHarness('opencode')
    fireEvent.click(screen.getByRole('button', { name: '应用到未配置的 AI 节点' }))

    fireEvent.click(screen.getByRole('button', { name: '确认接续' }))
    await waitFor(() => expect(mockContinueWorkflowInstance).toHaveBeenCalledTimes(1))
    const mappings = mockContinueWorkflowInstance.mock.calls[0][0].variables.input.harnessMappings
    // 方案已有 opencode + mode/model 保留；实现原 Harness 不可用被补齐
    expect(mappings[0]).toEqual({
      nodeId: 'n-ai-1',
      acpServerType: 'opencode',
      modeId: 'code',
      modelId: 'gpt-5',
    })
    expect(mappings[1]).toEqual({
      nodeId: 'n-ai-2',
      acpServerType: 'opencode',
      modeId: null,
      modelId: null,
    })
  })

  it('T-WFCO5 提交显式携带 modeId/modelId（空值为 null，清空用 null）', async () => {
    mockQueries()
    renderDialog(makeInstance())
    await selectWorkspaceOption('目标工作目录')

    fireEvent.click(screen.getByRole('button', { name: '确认接续' }))
    await waitFor(() => expect(mockContinueWorkflowInstance).toHaveBeenCalledTimes(1))
    const mappings = mockContinueWorkflowInstance.mock.calls[0][0].variables.input.harnessMappings
    expect(mappings).toEqual([
      { nodeId: 'n-ai-1', acpServerType: 'opencode', modeId: null, modelId: null },
      { nodeId: 'n-ai-2', acpServerType: 'kimi_code', modeId: null, modelId: null },
    ])
  })

  it('T-WFCO6 切换控制器清空 mappings 并按新控制器能力重新初始化', async () => {
    mockQueries()
    renderDialog(instanceWithModes())

    expect(screen.getByLabelText('方案 Mode')).toHaveValue('code')
    await selectRowHarness('方案', 'kimi_code')
    expect(screen.getByRole('combobox', { name: '方案 Harness' })).toHaveTextContent('Kimi Code')

    fireEvent.click(screen.getByRole('combobox', { name: '新控制器' }))
    const option = await screen.findByRole('option', { name: '新主机C' })
    fireEvent.pointerDown(option, { pointerType: 'mouse' })
    fireEvent.click(option)

    // 映射覆盖清空，回到原 Harness 默认值
    expect(screen.getByRole('combobox', { name: '方案 Harness' })).toHaveTextContent('OpenCode')
    expect(screen.getByLabelText('方案 Mode')).toHaveValue('code')
  })
})
