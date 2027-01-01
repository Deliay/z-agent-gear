import { useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import InstantiateWorkflowDialog from '../InstantiateWorkflowDialog'
import type { ConfiguredWorkflowData, WorkflowIsolationPreference } from '@/graphql/workflow'

const h = vi.hoisted(() => ({
  useQuery: vi.fn(),
  useMutation: vi.fn(),
  instantiate: vi.fn(),
  createWorkflow: vi.fn(),
  home: vi.fn(),
  navigate: vi.fn(),
  refetchHome: vi.fn(),
  refetchWorkingDirectories: vi.fn(),
}))

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => h.useQuery(...args),
  useMutation: (...args: unknown[]) => h.useMutation(...args),
}))

vi.mock('react-router-dom', () => ({
  useNavigate: () => h.navigate,
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

vi.mock('@/stores/homeOverview', () => ({
  useHomeOverview: () => h.home(),
}))

import { HOME_OVERVIEW } from '@/graphql/home'
import { CREATE_WORKFLOW_FROM_ISSUE } from '@/graphql/workflow'

vi.mock('@/hooks/useAcpServerOptions', () => ({
  useAcpServerOptions: () => ({
    modes: [],
    models: [],
    probing: false,
    refreshing: false,
    refresh: vi.fn().mockResolvedValue(true),
  }),
}))

const WORKSPACES = [
  {
    id: 'ws-1',
    controllerId: 'ctrl-1',
    name: '研发工作区',
    path: '/home/user/dev',
    isEnabled: true,
    isGitRepo: true,
    createdAt: '',
    updatedAt: '',
  },
]

function aiNode(nodeKey: string, name: string, acpServerType = 'opencode') {
  return {
    nodeKey,
    type: 'AI' as const,
    name,
    stage: '开发',
    description: null,
    prompts: ['实现功能'],
    artifactTitles: null,
    dependsOn: ['req'],
    requiresWorktree: false,
    linkUpstreamPullRequest: false,
    agentConfig: {
      acpServerType,
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    },
    sortOrder: null,
  }
}

function humanNode(nodeKey = 'req', name = '需求') {
  return {
    nodeKey,
    type: 'HUMAN' as const,
    name,
    stage: '需求',
    description: null,
    prompts: null,
    artifactTitles: null,
    dependsOn: [],
    requiresWorktree: false,
    linkUpstreamPullRequest: false,
    agentConfig: null,
    sortOrder: null,
  }
}

const CONFIGURED: ConfiguredWorkflowData[] = [
  {
    id: 'cw-1',
    name: '工作流一',
    controllerId: 'ctrl-1',
    preferredIsolationMode: 'SUB_WORKER_PREFERRED',
    sourceTemplateId: null,
    sourceTemplateVersion: null,
    sourceKind: 'PLATFORM',
    sourceRepoPath: null,
    sourceWorkingDirectoryId: null,
    createdBy: 'AI',
    createdAt: '',
    updatedAt: '',
    nodes: [humanNode(), aiNode('impl', '实现'), aiNode('review', '评审')],
  },
  {
    id: 'cw-2',
    name: '工作流二',
    controllerId: 'ctrl-1',
    preferredIsolationMode: 'SUB_WORKER_PREFERRED',
    sourceTemplateId: null,
    sourceTemplateVersion: null,
    sourceKind: 'PLATFORM',
    sourceRepoPath: null,
    sourceWorkingDirectoryId: null,
    createdBy: 'AI',
    createdAt: '',
    updatedAt: '',
    nodes: [humanNode()],
  },
]

const TEMPLATES = [
  {
    id: 'tpl-1',
    name: '需求模板',
    description: null,
    version: 1,
    isBuiltin: false,
    createdBy: 'AI',
    createdAt: '',
    updatedAt: '',
    nodes: [humanNode()],
  },
  {
    id: 'tpl-ai',
    name: '实现模板',
    description: null,
    version: 1,
    isBuiltin: false,
    createdBy: 'AI',
    createdAt: '',
    updatedAt: '',
    nodes: [humanNode(), aiNode('impl', '实现')],
  },
]

function queryName(query: unknown): string {
  const definitions = (query as { definitions?: Array<{ name?: { value?: string } }> }).definitions ?? []
  return definitions[0]?.name?.value ?? ''
}

function setup(options: {
  gitIsRepo?: boolean
  configuredWorkflows?: typeof CONFIGURED
  capabilities?: Array<{ type: string; available: boolean }>
  workingDirectories?: typeof WORKSPACES
  templates?: typeof TEMPLATES
  controllers?: Array<Record<string, unknown>>
} = {}) {
  const {
    gitIsRepo = true,
    configuredWorkflows = CONFIGURED,
    capabilities = [
      { type: 'opencode', available: true },
      { type: 'kimi_code', available: true },
    ],
    workingDirectories = WORKSPACES,
    templates = TEMPLATES,
    controllers = [],
  } = options
  h.home.mockReturnValue({
    data: {
      configuredWorkflows,
      workflowTemplates: templates,
      controllers,
      workingDirectories: [],
    },
    loading: false,
    refetch: h.refetchHome,
  })
  h.useQuery.mockImplementation((doc: unknown, queryOptions?: { skip?: boolean }) => {
    if (queryOptions?.skip) return { data: undefined, loading: false }
    const name = queryName(doc)
    if (name === 'GetVisibleWorkingDirectories') return { data: { visibleWorkingDirectories: workingDirectories }, refetch: h.refetchWorkingDirectories }
    if (name === 'DetectGitRepo') return { data: { detectGitRepo: { isGitRepo: gitIsRepo } } }
    if (name === 'GetAcpCapabilities') return { data: { acpCapabilities: capabilities }, loading: false }
    return { data: undefined, loading: false }
  })
}

function renderDialog(props: Partial<Parameters<typeof InstantiateWorkflowDialog>[0]> = {}) {
  return render(
    <InstantiateWorkflowDialog
      open
      onOpenChange={vi.fn()}
      controllerId="ctrl-1"
      workingDirectoryId="ws-1"
      {...props}
    />,
  )
}

async function selectConfigured(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
  await waitFor(() => expect(screen.getByTestId('instantiate-summary')).toBeInTheDocument())
}

async function selectHarness(value: string) {
  fireEvent.click(screen.getByLabelText('批量 Harness 工具'))
  const option = await screen.findByText(value)
  fireEvent.pointerDown(option, { pointerType: 'mouse' })
  fireEvent.click(option)
}

describe('InstantiateWorkflowDialog 工作区 Select', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setup({ configuredWorkflows: [] })
    h.useMutation.mockReturnValue([h.instantiate, { loading: false }])
    h.instantiate.mockResolvedValue({ data: { instantiateWorkflow: { id: 'inst-1' } } })
  })

  it('选中工作区后触发器显示名称', () => {
    renderDialog()

    const trigger = screen.getByRole('combobox')
    expect(trigger).toBeInTheDocument()
    expect(trigger.textContent).toContain('研发工作区')
  })
})

describe('InstantiateWorkflowDialog 一步直达与状态保持（T-WFI1~8）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setup()
    h.useMutation.mockReturnValue([h.instantiate, { loading: false }])
    h.instantiate.mockResolvedValue({ data: { instantiateWorkflow: { id: 'inst-1' } } })
  })

  it('T-WFI1 CONFIGURED 一屏摘要 + 立即实例化，无「下一步」', async () => {
    renderDialog()
    await selectConfigured('工作流一')

    const summary = screen.getByTestId('instantiate-summary')
    expect(summary).toHaveTextContent('节点总数 3')
    expect(summary).toHaveTextContent('AI 2')
    expect(summary).toHaveTextContent('人类 1')
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '下一步' })).not.toBeInTheDocument()
    expect(screen.queryByText('实例化前配置')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    await waitFor(() => expect(h.instantiate).toHaveBeenCalledTimes(1))
    expect(h.instantiate.mock.calls[0][0].variables.input).toMatchObject({
      source: 'CONFIGURED',
      configuredWorkflowId: 'cw-1',
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
      name: '工作流一',
    })
    expect(h.navigate).toHaveBeenCalledWith('/workflows/inst-1')
  })

  it('T-WFI2 TEMPLATE / BLANK 保留两步，第二步才有编辑器与批量工具条', async () => {
    const { unmount } = renderDialog()

    // 模板：第一步不出现编辑器
    fireEvent.click(screen.getByRole('button', { name: /从模板实例化/ }))
    expect(screen.queryByTestId('batch-agent-config-toolbar')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /需求模板/ }))
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.getByText('实例化前配置')).toBeInTheDocument()
    expect(screen.getByTestId('batch-agent-config-toolbar')).toBeInTheDocument()
    unmount()

    // 空白：同样两步
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /从零搭建节点图/ }))
    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: '空白实例' } })
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.getByText('实例化前配置')).toBeInTheDocument()
    expect(screen.getByTestId('batch-agent-config-toolbar')).toBeInTheDocument()
  })

  it('T-WFI3 上一步 / 下一步往返保留节点修改，不静默重载', async () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /从模板实例化/ }))
    fireEvent.click(screen.getByRole('button', { name: /需求模板/ }))
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))

    fireEvent.click(screen.getByRole('button', { name: '展开节点 1' }))
    fireEvent.change(screen.getByLabelText('节点 1 名称'), { target: { value: '改过的需求' } })

    fireEvent.click(screen.getByRole('button', { name: '上一步' }))
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    fireEvent.click(screen.getByRole('button', { name: '展开节点 1' }))
    expect(screen.getByLabelText('节点 1 名称')).toHaveValue('改过的需求')
  })

  it('T-WFI4 自动命名仅在未手输时跟随来源，手输后不被覆盖', async () => {
    renderDialog()
    await selectConfigured('工作流一')
    const nameInput = screen.getByLabelText('实例名称')
    expect(nameInput).toHaveValue('工作流一')

    fireEvent.change(nameInput, { target: { value: '我的实例' } })
    fireEvent.click(screen.getByRole('button', { name: '工作流二' }))
    expect(screen.getByLabelText('实例名称')).toHaveValue('我的实例')
  })

  it('T-WFI5 Worktree 默认值每次打开按 Git 探测重算，不继承上次取消', async () => {
    const { rerender } = renderDialog()
    await selectConfigured('工作流一')
    const checkbox = screen.getByRole('checkbox')
    expect(checkbox).toBeChecked()
    fireEvent.click(checkbox)
    expect(checkbox).not.toBeChecked()

    rerender(
      <InstantiateWorkflowDialog
        open={false}
        onOpenChange={vi.fn()}
        controllerId="ctrl-1"
        workingDirectoryId="ws-1"
      />,
    )
    rerender(
      <InstantiateWorkflowDialog
        open
        onOpenChange={vi.fn()}
        controllerId="ctrl-1"
        workingDirectoryId="ws-1"
      />,
    )
    await selectConfigured('工作流一')
    expect(screen.getByRole('checkbox')).toBeChecked()
  })

  it('T-WFI5b 非 Git + 需要 Worktree 时摘要阻断且主按钮禁用', async () => {
    setup({
      gitIsRepo: false,
      configuredWorkflows: [
        {
          ...CONFIGURED[0],
          nodes: [
            humanNode(),
            {
              ...aiNode('impl', '实现'),
              requiresWorktree: true,
              agentConfig: {
                acpServerType: 'opencode',
                modeId: null,
                modelId: null,
                initNewWorktree: true,
              },
            },
          ],
        },
      ],
    })
    renderDialog()
    await selectConfigured('工作流一')

    expect(screen.getByText('当前工作目录不支持 Git，无法实例化需要 Worktree 的工作流')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeDisabled()
  })

  it('T-WFI6 名称超过 64 字符即时提示并阻止提交', async () => {
    renderDialog()
    await selectConfigured('工作流一')
    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: 'a'.repeat(65) } })

    expect(screen.getByText('名称最多 64 个字符')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    expect(h.instantiate).not.toHaveBeenCalled()
  })

  it('T-WFI7 高级展开时隐藏外层快速覆盖栏，收起后恢复', async () => {
    renderDialog()
    await selectConfigured('工作流一')
    expect(screen.getAllByTestId('batch-agent-config-toolbar')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '高级：微调节点配置' }))
    // 编辑器内批量工具条仍为 1 个，外层快速覆盖栏隐藏，避免同屏双栏
    expect(screen.getAllByTestId('batch-agent-config-toolbar')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '高级：微调节点配置' }))
    expect(screen.getAllByTestId('batch-agent-config-toolbar')).toHaveLength(1)
  })

  it('T-WFI8 快速覆盖只影响草稿并提示数量，提交携带新配置', async () => {
    renderDialog()
    await selectConfigured('工作流一')

    await selectHarness('kimi_code')
    fireEvent.click(screen.getByRole('button', { name: '应用到全部 AI 节点' }))
    await waitFor(() => expect(screen.getByTestId('instantiate-summary')).toHaveTextContent('kimi_code ×2'))

    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    await waitFor(() => expect(h.instantiate).toHaveBeenCalledTimes(1))
    const nodes = h.instantiate.mock.calls[0][0].variables.input.nodes as Array<{
      type: string
      agentConfig: { acpServerType: string } | null
    }>
    expect(nodes.filter((node) => node.type === 'AI').map((node) => node.agentConfig?.acpServerType)).toEqual([
      'kimi_code',
      'kimi_code',
    ])
    expect(nodes.find((node) => node.type === 'HUMAN')?.agentConfig).toBeNull()
  })
})

describe('InstantiateWorkflowDialog 以受控开关验证每次打开重置', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setup()
    h.useMutation.mockReturnValue([h.instantiate, { loading: false }])
  })

  it('关闭再打开时来源与名称回到初始状态', async () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            打开实例化
          </button>
          <InstantiateWorkflowDialog
            open={open}
            onOpenChange={setOpen}
            controllerId="ctrl-1"
            workingDirectoryId="ws-1"
          />
        </>
      )
    }
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: '打开实例化' }))
    await selectConfigured('工作流一')
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    fireEvent.click(screen.getByRole('button', { name: '打开实例化' }))
    expect(screen.getByLabelText('实例名称')).toHaveValue('')
  })
})

describe('InstantiateWorkflowDialog 摘要阻断主按钮（T-WFI9~11）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setup()
    h.useMutation.mockReturnValue([h.instantiate, { loading: false }])
    h.instantiate.mockResolvedValue({ data: { instantiateWorkflow: { id: 'inst-1' } } })
  })

  it('T-WFI9 缺 Harness 时摘要给出原因并禁用主按钮，快速覆盖后恢复可用', async () => {
    setup({
      configuredWorkflows: [
        {
          ...CONFIGURED[0],
          nodes: [
            humanNode(),
            { ...aiNode('impl', '实现'), agentConfig: null },
            { ...aiNode('review', '评审'), agentConfig: null },
          ],
        },
      ] as unknown as typeof CONFIGURED,
    })
    renderDialog()
    await selectConfigured('工作流一')

    const summary = screen.getByTestId('instantiate-summary')
    expect(summary).toHaveTextContent('以下 AI 节点缺少 Harness：实现、评审')
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeDisabled()

    await selectHarness('opencode')
    fireEvent.click(screen.getByRole('button', { name: '应用到全部 AI 节点' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '立即实例化' })).toBeEnabled(),
    )
  })

  it('T-WFI10 Harness 在当前控制器不可用时摘要给出原因并禁用主按钮', async () => {
    setup({
      capabilities: [{ type: 'opencode', available: true }],
      configuredWorkflows: [
        {
          ...CONFIGURED[0],
          nodes: [humanNode(), aiNode('impl', '实现', 'cursor')],
        },
      ] as unknown as typeof CONFIGURED,
    })
    renderDialog()
    await selectConfigured('工作流一')

    expect(screen.getByTestId('instantiate-summary')).toHaveTextContent(
      '以下 AI 节点的 Harness 在当前控制器不可用：实现',
    )
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeDisabled()
  })

  it('T-WFI11 名称清空 / 未选工作区时主按钮禁用并给出原因', async () => {
    renderDialog()
    await selectConfigured('工作流一')

    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: '   ' } })
    expect(screen.getByTestId('instantiate-summary')).toHaveTextContent('实例名称不能为空')
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: '合法实例' } })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '立即实例化' })).toBeEnabled(),
    )
  })

  it('T-WFI11b 未选工作区时主按钮禁用并给出原因', async () => {
    setup({ workingDirectories: [] })
    renderDialog({ workingDirectoryId: '' })
    await selectConfigured('工作流一')

    expect(screen.getByTestId('instantiate-summary')).toHaveTextContent('请选择一个工作目录')
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeDisabled()
  })
})

describe('InstantiateWorkflowDialog 模板第二步阻断原因可见（T-WFI12）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setup()
    h.useMutation.mockReturnValue([h.instantiate, { loading: false }])
    h.instantiate.mockResolvedValue({ data: { instantiateWorkflow: { id: 'inst-1' } } })
  })

  it('缺 Harness 时「确认实例化」禁用且展示原因，补齐后恢复可用', async () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /从模板实例化/ }))
    fireEvent.click(screen.getByRole('button', { name: /实现模板/ }))
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))

    expect(screen.getByText('实例化前配置')).toBeInTheDocument()
    const blocked = screen.getByTestId('instantiate-blocked-reason')
    expect(blocked).toHaveTextContent('以下 AI 节点缺少 Harness：实现')
    const confirm = screen.getByRole('button', { name: '确认实例化' })
    expect(confirm).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: '展开节点 2' }))
    fireEvent.click(screen.getByLabelText('实现 Harness 工具'))
    const option = await screen.findByText('opencode')
    fireEvent.pointerDown(option, { pointerType: 'mouse' })
    fireEvent.click(option)

    await waitFor(() => expect(screen.getByRole('button', { name: '确认实例化' })).toBeEnabled())
    expect(screen.queryByTestId('instantiate-blocked-reason')).not.toBeInTheDocument()
  })
})

describe('InstantiateWorkflowDialog 执行模式选择与能力降级（T-WFRS-WEB3）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.useMutation.mockReturnValue([h.instantiate, { loading: false }])
    h.instantiate.mockResolvedValue({ data: { instantiateWorkflow: { id: 'inst-1' } } })
  })

  const cloudSupported = {
    id: 'ctrl-1',
    name: '云容器',
    type: 'cloud',
    status: 'online',
    resourceScopeCapabilities: {
      supported: true,
      cgroupV2: true,
      dockerProxy: true,
      platform: 'linux',
    },
  }

  const cloudUnsupported = {
    ...cloudSupported,
    resourceScopeCapabilities: {
      supported: false,
      cgroupV2: false,
      dockerProxy: false,
      platform: 'linux',
    },
  }

  it('云容器优先子工作隔离且未手动切换时提交省略 isolationMode', async () => {
    setup({ controllers: [cloudSupported] })
    renderDialog()
    await selectConfigured('工作流一')

    expect(screen.getByRole('radio', { name: '子工作隔离模式' })).toBeChecked()
    expect(screen.getByTestId('instantiate-isolation-resolution-hint')).toHaveTextContent(
      '当前控制器支持子工作隔离，已按优先执行模式自动选择子工作隔离模式',
    )
    expect(screen.queryByTestId('instantiate-resource-scope-degrade-hint')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    await waitFor(() => expect(h.instantiate).toHaveBeenCalledTimes(1))
    const input = h.instantiate.mock.calls[0][0].variables.input
    expect(input.source).toBe('CONFIGURED')
    expect(Object.hasOwn(input, 'isolationMode')).toBe(false)
  })

  it('可手动切换普通共享模式并提交 SHARED', async () => {
    setup({ controllers: [cloudSupported] })
    renderDialog()
    await selectConfigured('工作流一')

    fireEvent.click(screen.getByRole('radio', { name: '普通共享模式' }))
    expect(screen.getByRole('radio', { name: '普通共享模式' })).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    await waitFor(() => expect(h.instantiate).toHaveBeenCalledTimes(1))
    expect(h.instantiate.mock.calls[0][0].variables.input.isolationMode).toBe('SHARED')
  })

  it('本地控制器不支持子工作隔离时按优先模式自动选中普通共享模式', async () => {
    setup({
      controllers: [
        {
          ...cloudUnsupported,
          type: 'local',
          name: '本地主机',
        },
      ],
    })
    renderDialog()
    await selectConfigured('工作流一')
    expect(screen.getByRole('radio', { name: '普通共享模式' })).toBeChecked()
  })

  it('控制器不支持时手动选择子工作隔离展示降级提示但不阻断提交', async () => {
    setup({ controllers: [cloudUnsupported] })
    const { unmount } = renderDialog()
    await selectConfigured('工作流一')
    expect(screen.queryByTestId('instantiate-resource-scope-degrade-hint')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: '子工作隔离模式' }))
    expect(screen.getByTestId('instantiate-resource-scope-degrade-hint')).toHaveTextContent(
      '当前控制器不支持进程域隔离，仅回收平台侧资源（会话 / 端口映射）',
    )
    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    await waitFor(() => expect(h.instantiate).toHaveBeenCalledTimes(1))
    expect(h.instantiate.mock.calls[0][0].variables.input.isolationMode).toBe('SUB_WORKER')
    unmount()

    h.instantiate.mockClear()
    setup({ controllers: [{ ...cloudUnsupported, resourceScopeCapabilities: undefined }] })
    renderDialog()
    await selectConfigured('工作流一')
    expect(screen.queryByTestId('instantiate-resource-scope-degrade-hint')).not.toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '普通共享模式' })).toBeChecked()
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeEnabled()
  })
})

describe('InstantiateWorkflowDialog 已配置工作流优先执行模式（T-WCIP-WEB3）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.useMutation.mockReturnValue([h.instantiate, { loading: false }])
    h.instantiate.mockResolvedValue({ data: { instantiateWorkflow: { id: 'inst-1' } } })
  })

  const cloudSupported = {
    id: 'ctrl-1',
    name: '云容器',
    type: 'cloud',
    status: 'online',
    resourceScopeCapabilities: {
      supported: true,
      cgroupV2: true,
      dockerProxy: true,
      platform: 'linux',
    },
  }

  const cloudUnsupported = {
    ...cloudSupported,
    resourceScopeCapabilities: {
      supported: false,
      cgroupV2: false,
      dockerProxy: false,
      platform: 'linux',
    },
  }

  const cloudMissingCapability = {
    ...cloudSupported,
    resourceScopeCapabilities: null,
  }

  function configuredWithPreference(preference: WorkflowIsolationPreference): ConfiguredWorkflowData[] {
    return [{ ...CONFIGURED[0], preferredIsolationMode: preference }]
  }

  it('按偏好与控制器能力自动预选并展示说明，不展示误导性降级警告', async () => {
    const cases: Array<{
      preference: WorkflowIsolationPreference
      controller: Record<string, unknown>
      expectedMode: 'SUB_WORKER' | 'SHARED'
      explanation: string
    }> = [
      {
        preference: 'SUB_WORKER_PREFERRED',
        controller: cloudSupported,
        expectedMode: 'SUB_WORKER',
        explanation: '当前控制器支持子工作隔离，已按优先执行模式自动选择子工作隔离模式',
      },
      {
        preference: 'SUB_WORKER_PREFERRED',
        controller: cloudUnsupported,
        expectedMode: 'SHARED',
        explanation: '当前控制器不支持子工作隔离，已按优先执行模式自动使用普通共享模式',
      },
      {
        preference: 'SUB_WORKER_PREFERRED',
        controller: cloudMissingCapability,
        expectedMode: 'SHARED',
        explanation: '当前控制器不支持子工作隔离，已按优先执行模式自动使用普通共享模式',
      },
      {
        preference: 'SHARED',
        controller: cloudSupported,
        expectedMode: 'SHARED',
        explanation: '该已配置工作流优先使用普通共享模式',
      },
    ]

    for (const testCase of cases) {
      setup({
        configuredWorkflows: configuredWithPreference(testCase.preference),
        controllers: [testCase.controller],
      })
      const { unmount } = renderDialog()
      await selectConfigured('工作流一')

      const expectedLabel =
        testCase.expectedMode === 'SUB_WORKER' ? '子工作隔离模式' : '普通共享模式'
      expect(screen.getByRole('radio', { name: expectedLabel })).toBeChecked()
      expect(screen.getByTestId('instantiate-isolation-resolution-hint')).toHaveTextContent(
        testCase.explanation,
      )
      expect(screen.queryByTestId('instantiate-resource-scope-degrade-hint')).not.toBeInTheDocument()
      // 未手动切换：提交省略 isolationMode 字段
      fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
      await waitFor(() => expect(h.instantiate).toHaveBeenCalledTimes(1))
      const input = h.instantiate.mock.calls[0][0].variables.input
      expect(Object.hasOwn(input, 'isolationMode')).toBe(false)
      h.instantiate.mockClear()
      unmount()
    }
  })

  it('手动切换仅本次生效并显式提交；不支持控制器上手动选子工作隔离重新展示降级警告', async () => {
    setup({
      configuredWorkflows: configuredWithPreference('SHARED'),
      controllers: [cloudSupported],
    })
    const { unmount } = renderDialog()
    await selectConfigured('工作流一')

    expect(screen.getByRole('radio', { name: '普通共享模式' })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: '子工作隔离模式' }))
    expect(screen.getByRole('radio', { name: '子工作隔离模式' })).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    await waitFor(() => expect(h.instantiate).toHaveBeenCalledTimes(1))
    expect(h.instantiate.mock.calls[0][0].variables.input.isolationMode).toBe('SUB_WORKER')

    h.instantiate.mockClear()
    unmount()
    setup({
      configuredWorkflows: configuredWithPreference('SUB_WORKER_PREFERRED'),
      controllers: [cloudUnsupported],
    })
    renderDialog()
    await selectConfigured('工作流一')
    expect(screen.getByRole('radio', { name: '普通共享模式' })).toBeChecked()
    expect(screen.queryByTestId('instantiate-resource-scope-degrade-hint')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: '子工作隔离模式' }))
    expect(screen.getByTestId('instantiate-resource-scope-degrade-hint')).toBeInTheDocument()
  })

  it('切换已配置工作流时重置手动切换状态并按新配置自动预选', async () => {
    setup({
      configuredWorkflows: [
        { ...CONFIGURED[0], preferredIsolationMode: 'SUB_WORKER_PREFERRED' },
        { ...CONFIGURED[1], preferredIsolationMode: 'SUB_WORKER_PREFERRED' },
      ],
      controllers: [cloudSupported],
    })
    renderDialog()
    await selectConfigured('工作流一')
    expect(screen.getByRole('radio', { name: '子工作隔离模式' })).toBeChecked()

    fireEvent.click(screen.getByRole('radio', { name: '普通共享模式' }))
    expect(screen.getByRole('radio', { name: '普通共享模式' })).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: '工作流二' }))
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: '子工作隔离模式' })).toBeChecked(),
    )
  })

  it('再次打开弹窗后恢复按配置自动预选，不继承上次手动选择', async () => {
    setup({
      configuredWorkflows: configuredWithPreference('SUB_WORKER_PREFERRED'),
      controllers: [cloudSupported],
    })
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            打开实例化
          </button>
          <InstantiateWorkflowDialog
            open={open}
            onOpenChange={setOpen}
            controllerId="ctrl-1"
            workingDirectoryId="ws-1"
          />
        </>
      )
    }
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: '打开实例化' }))
    await selectConfigured('工作流一')
    fireEvent.click(screen.getByRole('radio', { name: '普通共享模式' }))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))

    fireEvent.click(screen.getByRole('button', { name: '打开实例化' }))
    await selectConfigured('工作流一')
    expect(screen.getByRole('radio', { name: '子工作隔离模式' })).toBeChecked()
  })

  it('TEMPLATE / BLANK 维持既有默认与显式提交口径且不展示自动解析说明', async () => {
    setup({ configuredWorkflows: [], controllers: [cloudSupported] })
    const { unmount } = renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /从模板实例化/ }))
    fireEvent.click(screen.getByRole('button', { name: /需求模板/ }))
    expect(screen.queryByTestId('instantiate-isolation-resolution-hint')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    fireEvent.click(screen.getByRole('button', { name: '确认实例化' }))
    await waitFor(() => expect(h.instantiate).toHaveBeenCalledTimes(1))
    const templateInput = h.instantiate.mock.calls[0][0].variables.input
    expect(templateInput.source).toBe('TEMPLATE')
    expect(templateInput.isolationMode).toBe('SUB_WORKER')
    unmount()

    h.instantiate.mockClear()
    setup({
      configuredWorkflows: [],
      controllers: [{ ...cloudUnsupported, type: 'local', name: '本地主机' }],
    })
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /从零搭建节点图/ }))
    expect(screen.getByRole('radio', { name: '普通共享模式' })).toBeChecked()
    expect(screen.queryByTestId('instantiate-isolation-resolution-hint')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: '空白实例' } })
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.getByText('实例化前配置')).toBeInTheDocument()
    expect(screen.getByText(/执行模式：普通共享模式/)).toBeInTheDocument()
    expect(screen.queryByTestId('instantiate-isolation-resolution-hint')).not.toBeInTheDocument()
  })
})

describe('InstantiateWorkflowDialog Issue 模式', () => {
  const ISSUE_CONTEXT = { repoFullName: 'owner/repo', issueNumber: 42, title: '  修复登录问题  ' }
  const ONLINE_LOCAL = { id: 'ctrl-1', name: '本机在线', type: 'local', status: 'online' }
  const ONLINE_CLOUD_RUNNING = {
    id: 'ctrl-cloud-run',
    name: '运行中的云容器',
    type: 'cloud',
    status: 'online',
    cloudHost: { status: 'RUNNING', deletedAt: null },
  }
  const ONLINE_CLOUD_STOPPED = {
    id: 'ctrl-cloud-stop',
    name: '停止的云容器',
    type: 'cloud',
    status: 'online',
    cloudHost: { status: 'STOPPED', deletedAt: null },
  }
  const OFFLINE = { id: 'ctrl-offline', name: '离线主机', type: 'local', status: 'offline' }

  beforeEach(() => {
    vi.clearAllMocks()
    h.createWorkflow.mockReset().mockResolvedValue({
      data: { createWorkflowFromIssue: { id: 'inst-issue-1', name: '修复登录问题' } },
    })
    h.instantiate.mockReset()
    h.useMutation.mockImplementation((doc: unknown) => [
      doc === CREATE_WORKFLOW_FROM_ISSUE ? h.createWorkflow : h.instantiate,
      { loading: false },
    ])
  })

  it('默认名称取 Issue 标题派生，切换来源/选定定义/模板不覆盖，用户手改后以输入为准', async () => {
    setup({ controllers: [ONLINE_LOCAL] })
    renderDialog({ issueContext: ISSUE_CONTEXT, controllerId: 'ctrl-1', workingDirectoryId: 'ws-1' })

    expect(screen.getByTestId('instantiate-issue-context')).toHaveTextContent('owner/repo#42')
    expect(screen.getByTestId('instantiate-issue-context')).toHaveTextContent('修复登录问题')
    const nameInput = screen.getByLabelText('实例名称')
    expect(nameInput).toHaveValue('修复登录问题')

    await selectConfigured('工作流一')
    expect(nameInput).toHaveValue('修复登录问题')

    fireEvent.click(screen.getByRole('button', { name: /从模板实例化/ }))
    expect(nameInput).toHaveValue('修复登录问题')
    fireEvent.click(screen.getByRole('button', { name: /需求模板/ }))
    expect(nameInput).toHaveValue('修复登录问题')

    fireEvent.change(nameInput, { target: { value: '自定义名称' } })
    fireEvent.click(screen.getByRole('button', { name: /从已配置的副本实例化/ }))
    fireEvent.click(screen.getByRole('button', { name: '工作流二' }))
    expect(nameInput).toHaveValue('自定义名称')
  })

  it('空白标题回退为 仓库名#Issue 序号；超长标题截断为前 64 字符', () => {
    setup({ controllers: [ONLINE_LOCAL] })
    const { unmount } = renderDialog({
      issueContext: { ...ISSUE_CONTEXT, title: '   ' },
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
    })
    expect(screen.getByLabelText('实例名称')).toHaveValue('owner/repo#42')
    unmount()

    renderDialog({
      issueContext: { ...ISSUE_CONTEXT, title: 'a'.repeat(65) },
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
    })
    expect(screen.getByLabelText('实例名称')).toHaveValue('a'.repeat(64))
  })

  it('用户清空或输入超长名称时校验失败并禁用提交，不回落派生名称', async () => {
    setup({ controllers: [ONLINE_LOCAL] })
    renderDialog({ issueContext: ISSUE_CONTEXT, controllerId: 'ctrl-1', workingDirectoryId: 'ws-1' })
    await selectConfigured('工作流一')

    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: '   ' } })
    expect(screen.getByTestId('instantiate-summary')).toHaveTextContent('实例名称不能为空')
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeDisabled()

    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: 'a'.repeat(65) } })
    expect(screen.getByText('名称最多 64 个字符')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    expect(h.createWorkflow).not.toHaveBeenCalled()
  })

  it('控制器仅展示在线且云容器运行中的选项；切换后刷新目录/来源并更新查询参数', async () => {
    const controllers = [ONLINE_LOCAL, OFFLINE, ONLINE_CLOUD_STOPPED, ONLINE_CLOUD_RUNNING]
    const dirs = [
      ...WORKSPACES,
      { id: 'ws-2', controllerId: 'ctrl-cloud-run', name: '云容器目录', path: '/cloud', isEnabled: true, isGitRepo: true, createdAt: '', updatedAt: '' },
      { id: 'ws-disabled', controllerId: 'ctrl-cloud-run', name: '禁用目录', path: '/disabled', isEnabled: false, isGitRepo: true, createdAt: '', updatedAt: '' },
    ]
    const configured = [
      ...CONFIGURED,
      { ...CONFIGURED[0], id: 'cw-cloud', name: '云容器工作流', controllerId: 'ctrl-cloud-run' },
    ]
    setup({
      controllers,
      workingDirectories: dirs,
      configuredWorkflows: configured,
    })
    renderDialog({
      issueContext: ISSUE_CONTEXT,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
    })

    const controllerSelect = screen.getByRole('combobox', { name: '控制器' })
    expect(controllerSelect).toHaveTextContent('本机在线')
    await selectConfigured('工作流一')
    expect(screen.getByRole('combobox', { name: '工作目录' })).toHaveTextContent('研发工作区')

    fireEvent.click(controllerSelect)
    expect(screen.queryByText('离线主机')).not.toBeInTheDocument()
    expect(screen.queryByText('停止的云容器')).not.toBeInTheDocument()
    const runningOption = await screen.findByText('运行中的云容器')
    fireEvent.pointerDown(runningOption, { pointerType: 'mouse' })
    fireEvent.click(runningOption)

    await waitFor(() => expect(screen.getByRole('combobox', { name: '控制器' })).toHaveTextContent('运行中的云容器'))
    expect(screen.getByRole('combobox', { name: '工作目录' })).toHaveTextContent('云容器目录')
    expect(screen.getByRole('button', { name: '云容器工作流' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '工作流一' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeDisabled()
    expect(screen.getByLabelText('实例名称')).toHaveValue('修复登录问题')

    const detectCall = h.useQuery.mock.calls.filter(([doc]) => queryName(doc) === 'DetectGitRepo').at(-1)
    expect(detectCall?.[1]?.variables).toEqual({ controllerId: 'ctrl-cloud-run', workingDirectoryId: 'ws-2' })
    const capCall = h.useQuery.mock.calls.filter(([doc]) => queryName(doc) === 'GetAcpCapabilities').at(-1)
    expect(capCall?.[1]?.variables).toEqual({ controllerId: 'ctrl-cloud-run' })

    await selectConfigured('云容器工作流')
    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    await waitFor(() => expect(h.createWorkflow).toHaveBeenCalledTimes(1))
    expect(h.createWorkflow.mock.calls[0][0].variables.input).toMatchObject({
      controllerId: 'ctrl-cloud-run',
      workingDirectoryId: 'ws-2',
      configuredWorkflowId: 'cw-cloud',
    })
  })

  it('第二步切换控制器回到第一步，清空模板来源选择与已编辑节点草稿', async () => {
    const dirs = [
      ...WORKSPACES,
      {
        id: 'ws-2',
        controllerId: 'ctrl-cloud-run',
        name: '云容器目录',
        path: '/cloud',
        isEnabled: true,
        isGitRepo: true,
        createdAt: '',
        updatedAt: '',
      },
    ]
    setup({
      controllers: [ONLINE_LOCAL, ONLINE_CLOUD_RUNNING],
      workingDirectories: dirs,
      configuredWorkflows: [],
    })
    renderDialog({
      issueContext: ISSUE_CONTEXT,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
    })

    fireEvent.click(screen.getByRole('button', { name: /从模板实例化/ }))
    fireEvent.click(screen.getByRole('button', { name: /需求模板/ }))
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.getByText('实例化前配置')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '展开节点 1' }))
    fireEvent.change(screen.getByLabelText('节点 1 名称'), { target: { value: '旧模板节点' } })

    fireEvent.click(screen.getByRole('combobox', { name: '控制器' }))
    const runningOption = await screen.findByText('运行中的云容器')
    fireEvent.pointerDown(runningOption, { pointerType: 'mouse' })
    fireEvent.click(runningOption)

    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: '控制器' })).toHaveTextContent('运行中的云容器'),
    )
    expect(screen.queryByText('实例化前配置')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下一步' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /从模板实例化/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /需求模板/ })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('combobox', { name: '工作目录' })).toHaveTextContent('云容器目录')

    // 重新选择模板进入第二步时，旧控制器下编辑过的节点草稿不应残留
    fireEvent.click(screen.getByRole('button', { name: /需求模板/ }))
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    fireEvent.click(screen.getByRole('button', { name: '展开节点 1' }))
    expect(screen.getByLabelText('节点 1 名称')).toHaveValue('需求')
  })

  it('第二步切换控制器回到第一步，空白图不保留旧节点编辑', async () => {
    const dirs = [
      ...WORKSPACES,
      {
        id: 'ws-2',
        controllerId: 'ctrl-cloud-run',
        name: '云容器目录',
        path: '/cloud',
        isEnabled: true,
        isGitRepo: true,
        createdAt: '',
        updatedAt: '',
      },
    ]
    setup({
      controllers: [ONLINE_LOCAL, ONLINE_CLOUD_RUNNING],
      workingDirectories: dirs,
      configuredWorkflows: [],
    })
    renderDialog({
      issueContext: ISSUE_CONTEXT,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
    })

    fireEvent.click(screen.getByRole('button', { name: /从零搭建节点图/ }))
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    fireEvent.click(screen.getByRole('button', { name: '展开节点 1' }))
    fireEvent.change(screen.getByLabelText('节点 1 名称'), { target: { value: '旧空白节点' } })

    fireEvent.click(screen.getByRole('combobox', { name: '控制器' }))
    const runningOption = await screen.findByText('运行中的云容器')
    fireEvent.pointerDown(runningOption, { pointerType: 'mouse' })
    fireEvent.click(runningOption)

    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: '控制器' })).toHaveTextContent('运行中的云容器'),
    )
    expect(screen.queryByText('实例化前配置')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /从零搭建节点图/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '下一步' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    fireEvent.click(screen.getByRole('button', { name: '展开节点 1' }))
    expect(screen.getByLabelText('节点 1 名称')).toHaveValue('')
  })

  it('配置模式高级微调展开时切换控制器收起高级并清空旧来源', async () => {
    const dirs = [
      ...WORKSPACES,
      {
        id: 'ws-2',
        controllerId: 'ctrl-cloud-run',
        name: '云容器目录',
        path: '/cloud',
        isEnabled: true,
        isGitRepo: true,
        createdAt: '',
        updatedAt: '',
      },
    ]
    setup({
      controllers: [ONLINE_LOCAL, ONLINE_CLOUD_RUNNING],
      workingDirectories: dirs,
      configuredWorkflows: [
        ...CONFIGURED,
        { ...CONFIGURED[0], id: 'cw-cloud', name: '云容器工作流', controllerId: 'ctrl-cloud-run' },
      ],
    })
    renderDialog({
      issueContext: ISSUE_CONTEXT,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
    })

    await selectConfigured('工作流一')
    fireEvent.click(screen.getByRole('button', { name: '高级：微调节点配置' }))
    expect(screen.getByRole('button', { name: /工作流一/ })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.click(screen.getByRole('combobox', { name: '控制器' }))
    const runningOption = await screen.findByText('运行中的云容器')
    fireEvent.pointerDown(runningOption, { pointerType: 'mouse' })
    fireEvent.click(runningOption)

    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: '控制器' })).toHaveTextContent('运行中的云容器'),
    )
    expect(screen.queryByRole('button', { name: '高级：微调节点配置' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /云容器工作流/ })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeDisabled()
  })

  it('无可用控制器/工作目录时展示原因并禁用提交', async () => {
    setup({ controllers: [], configuredWorkflows: [] })
    const { unmount } = renderDialog({
      issueContext: ISSUE_CONTEXT,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
    })
    expect(screen.getByTestId('instantiate-controller-empty')).toHaveTextContent('暂无可用控制器')
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeDisabled()
    unmount()

    setup({ controllers: [ONLINE_LOCAL], workingDirectories: [] })
    renderDialog({ issueContext: ISSUE_CONTEXT, controllerId: 'ctrl-1', workingDirectoryId: 'ws-1' })
    await selectConfigured('工作流一')
    expect(screen.getByTestId('instantiate-workdir-empty')).toHaveTextContent('当前控制器暂无可用的工作目录')
    expect(screen.getByTestId('instantiate-summary')).toHaveTextContent('请选择一个工作目录')
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeDisabled()
  })

  it('提交调用 createWorkflowFromIssue 而非 instantiateWorkflow，携带 Issue 键/派生名称并刷新首页聚合', async () => {
    setup({ controllers: [ONLINE_LOCAL] })
    const onCreated = vi.fn()
    renderDialog({
      issueContext: ISSUE_CONTEXT,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
      onCreated,
    })
    await selectConfigured('工作流一')
    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    await waitFor(() => expect(h.createWorkflow).toHaveBeenCalledTimes(1))
    expect(h.instantiate).not.toHaveBeenCalled()
    const call = h.createWorkflow.mock.calls[0][0]
    expect(call.variables.input).toMatchObject({
      repoFullName: 'owner/repo',
      issueNumber: 42,
      source: 'CONFIGURED',
      configuredWorkflowId: 'cw-1',
      templateId: null,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
      name: '修复登录问题',
    })
    expect(call.variables.input.nodes).toHaveLength(3)
    expect(call.refetchQueries).toEqual([{ query: HOME_OVERVIEW }])
    expect(onCreated).toHaveBeenCalledWith({ id: 'inst-issue-1' })
    expect(h.navigate).not.toHaveBeenCalled()
  })

  it('模板/空白来源 Issue 模式同样调用 createWorkflowFromIssue', async () => {
    setup({ controllers: [ONLINE_LOCAL], configuredWorkflows: [] })
    const { unmount } = renderDialog({
      issueContext: ISSUE_CONTEXT,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
    })
    fireEvent.click(screen.getByRole('button', { name: /从模板实例化/ }))
    fireEvent.click(screen.getByRole('button', { name: /需求模板/ }))
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    fireEvent.click(screen.getByRole('button', { name: '确认实例化' }))
    await waitFor(() => expect(h.createWorkflow).toHaveBeenCalledTimes(1))
    expect(h.createWorkflow.mock.calls[0][0].variables.input).toMatchObject({
      repoFullName: 'owner/repo',
      issueNumber: 42,
      source: 'TEMPLATE',
      templateId: 'tpl-1',
      name: '修复登录问题',
    })
    unmount()

    h.createWorkflow.mockClear()
    renderDialog({ issueContext: ISSUE_CONTEXT, controllerId: 'ctrl-1', workingDirectoryId: 'ws-1' })
    fireEvent.click(screen.getByRole('button', { name: /从零搭建节点图/ }))
    fireEvent.click(screen.getByRole('button', { name: '下一步' }))
    fireEvent.click(screen.getByRole('button', { name: '展开节点 1' }))
    fireEvent.change(screen.getByLabelText('节点 1 标识'), { target: { value: 'req' } })
    fireEvent.change(screen.getByLabelText('节点 1 名称'), { target: { value: '需求' } })
    fireEvent.change(screen.getByLabelText('节点 1 阶段'), { target: { value: '需求' } })
    fireEvent.click(screen.getByRole('button', { name: '确认实例化' }))
    await waitFor(() => expect(h.createWorkflow).toHaveBeenCalledTimes(1))
    expect(h.createWorkflow.mock.calls[0][0].variables.input).toMatchObject({
      source: 'BLANK',
      configuredWorkflowId: null,
      templateId: null,
      name: '修复登录问题',
    })
  })

  it('失败时保留已填配置并安全映射错误/授权链接/限流提示', async () => {
    setup({ controllers: [ONLINE_LOCAL] })
    const fallbackManagementUrl = 'https://github.com/settings/installations/123'
    renderDialog({
      issueContext: ISSUE_CONTEXT,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
      fallbackManagementUrl,
    })
    await selectConfigured('工作流一')
    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: '自定义名称' } })

    h.createWorkflow.mockRejectedValueOnce({
      graphQLErrors: [
        { message: 'scope insufficient', extensions: { code: 'GITHUB_SCOPE_INSUFFICIENT' } },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    expect(await screen.findByTestId('instantiate-error')).toHaveTextContent('GitHub 授权权限不足')
    expect(screen.getByTestId('instantiate-error-management-link')).toHaveAttribute(
      'href',
      fallbackManagementUrl,
    )
    expect(screen.getByLabelText('实例名称')).toHaveValue('自定义名称')
    expect(screen.getByRole('button', { name: '立即实例化' })).toBeEnabled()

    h.createWorkflow.mockRejectedValueOnce({
      graphQLErrors: [
        { message: 'rate', extensions: { code: 'GITHUB_RATE_LIMITED', retryAfterSeconds: 17 } },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    await waitFor(() =>
      expect(screen.getByTestId('instantiate-error')).toHaveTextContent('17'),
    )
    expect(screen.queryByTestId('instantiate-error-management-link')).not.toBeInTheDocument()

    h.createWorkflow.mockRejectedValueOnce(
      new Error('工作目录不存在、无权限或不属于该控制器'),
    )
    fireEvent.click(screen.getByRole('button', { name: '立即实例化' }))
    await waitFor(() =>
      expect(screen.getByTestId('instantiate-error')).toHaveTextContent(
        '工作目录不存在、无权限或不属于该控制器',
      ),
    )
    expect(h.navigate).not.toHaveBeenCalled()
  })
})
