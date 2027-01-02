import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import CloudHostWorkloadsSection from '../CloudHostWorkloadsSection'
import type { CloudHostData, CloudHostWorkloadItemData } from '../../../graphql/types'

const mockUseQuery = vi.fn()
const mockInstallWorkload = vi.fn()

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [mockInstallWorkload],
}))

vi.mock('../GithubSetupProgressDialog', () => ({
  default: ({ open, operationId }: { open: boolean; operationId: string | null }) =>
    open ? <div data-testid="setup-progress-dialog" data-operation-id={operationId ?? ''} /> : null,
}))

const cloudHost: Pick<CloudHostData, 'id' | 'name' | 'status' | 'deletedAt' | 'workloadInstalling'> = {
  id: 'cloud-1',
  name: '云容器 A',
  status: 'RUNNING',
  deletedAt: null,
  workloadInstalling: null,
}

const workloads: CloudHostWorkloadItemData[] = [
  {
    workloadId: 'wl-github',
    name: 'Github',
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: true,
    installed: true,
    installedAt: '2026-01-01T00:00:00Z',
    source: 'start',
  },
  {
    workloadId: 'wl-node',
    name: 'Node.js',
    paramSchema: [
      { key: 'version', label: '版本', type: 'select', options: ['20', '22'], defaultValue: '22' },
      { key: 'packages', label: '软件包', type: 'multi_select', options: ['pnpm', 'yarn'], defaultValue: ['pnpm'] },
      { key: 'debug', label: '调试', type: 'boolean', defaultValue: true },
      { key: 'name', label: '名称', type: 'text', defaultValue: 'demo' },
    ],
    dependsOnWorkloadIds: [],
    isPreset: false,
    installed: false,
  },
]

function mockWorkloads(items: CloudHostWorkloadItemData[] = workloads, options: { loading?: boolean } = {}) {
  mockUseQuery.mockReturnValue({
    data: options.loading ? null : { cloudHostWorkloads: items },
    loading: Boolean(options.loading),
    refetch: vi.fn(),
  })
}

function renderSection(overrides: Partial<typeof cloudHost> = {}) {
  return render(
    <CloudHostWorkloadsSection
      controllerId="ctrl-1"
      cloudHost={{ ...cloudHost, ...overrides }}
    />,
  )
}

describe('CloudHostWorkloadsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWorkloads()
    mockInstallWorkload.mockResolvedValue({
      data: {
        installCloudHostWorkload: {
          id: 'op-install-1',
          kind: 'INSTALL_WORKLOAD',
          status: 'RUNNING',
          steps: [{ key: 'workload', status: 'RUNNING', detail: 'Node.js' }],
          sessionId: null,
          error: null,
          createdAt: '',
          updatedAt: '',
        },
      },
    })
  })

  it('T-AW-G12 展示列表/预制/已安装徽标，已安装项禁用且无卸载入口', () => {
    renderSection()

    expect(screen.getByText('Github')).toBeInTheDocument()
    expect(screen.getByText('Node.js')).toBeInTheDocument()
    expect(screen.getAllByText('预制')).toHaveLength(1)
    expect(screen.getByText('已安装')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '安装 Github' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '安装 Node.js' })).not.toBeDisabled()
    expect(screen.queryByText(/卸载/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /卸载/ })).not.toBeInTheDocument()
  })

  it('T-AW-G12 参数表单按类型渲染并使用默认值', async () => {
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: '安装 Node.js' }))

    expect(screen.getByLabelText('版本')).toHaveValue('22')
    expect(screen.getByLabelText('软件包 pnpm')).toBeChecked()
    expect(screen.getByLabelText('软件包 yarn')).not.toBeChecked()
    expect(screen.getByLabelText('调试')).toBeChecked()
    expect(screen.getByLabelText('名称')).toHaveValue('demo')
  })

  it('T-AW-G12 安装提交默认参数并打开单步进度对话框', async () => {
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: '安装 Node.js' }))
    fireEvent.click(screen.getByRole('button', { name: '开始安装' }))

    await waitFor(() => {
      expect(mockInstallWorkload).toHaveBeenCalledWith({
        variables: {
          input: {
            controllerId: 'ctrl-1',
            workloadId: 'wl-node',
            params: {
              version: '22',
              packages: ['pnpm'],
              debug: true,
              name: 'demo',
            },
          },
        },
      })
    })

    const dialog = await screen.findByTestId('setup-progress-dialog')
    expect(dialog).toHaveAttribute('data-operation-id', 'op-install-1')
  })

  it('T-AW-G13 非 RUNNING 主机安装按钮禁用并提示', () => {
    renderSection({ status: 'STOPPED' })

    expect(screen.getByText('等待云容器运行中')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '安装 Node.js' })).toBeDisabled()
  })

  it('展示正在安装的工作负载名', () => {
    renderSection({ workloadInstalling: 'Node.js' })

    expect(screen.getByTestId('workload-installing')).toHaveTextContent('安装中：Node.js')
  })

  it('安装失败时展示服务端错误', async () => {
    mockInstallWorkload.mockRejectedValueOnce(new Error('CONTAINER_BUSY'))
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: '安装 Node.js' }))
    fireEvent.click(screen.getByRole('button', { name: '开始安装' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('CONTAINER_BUSY')
  })

  it('查询加载期间展示加载态', () => {
    mockWorkloads([], { loading: true })
    renderSection()

    expect(screen.getByText('正在加载工作负载...')).toBeInTheDocument()
  })

  it('T-WEB-W1/W2: 按 workloadKind 分组展示并显示依赖名称', () => {
    mockWorkloads([
      {
        workloadId: 'wl-docker',
        name: 'Docker',
        workloadKind: 'STANDARD',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        isPreset: false,
        installed: false,
      },
      {
        workloadId: 'wl-dotnet',
        name: '.NET',
        workloadKind: 'STANDARD',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        isPreset: false,
        installed: false,
      },
      {
        workloadId: 'wl-aspire',
        name: 'Aspire',
        workloadKind: 'STANDARD',
        paramSchema: [],
        dependsOnWorkloadIds: ['wl-docker', 'wl-dotnet'],
        dependsOnWorkloads: [
          { workloadId: 'wl-docker', name: 'Docker', displayName: 'Docker', workloadKind: 'STANDARD' },
          { workloadId: 'wl-dotnet', name: '.NET', displayName: '.NET', workloadKind: 'STANDARD' },
        ],
        isPreset: false,
        installed: false,
      },
    ])
    renderSection()

    expect(screen.getByText('运行环境 / 工具')).toBeInTheDocument()
    expect(screen.queryByText('云容器（Harness）')).not.toBeInTheDocument()
    expect(screen.getByText('依赖：Docker、.NET')).toBeInTheDocument()
  })

  it('T-WEB-W3/T-WEB-DEP1: 仅消费 dependsOnWorkloads 可读名称，旧 ID 不渲染依赖行且不泄露原始 ID', () => {
    mockWorkloads([
      {
        workloadId: 'wl-only-ids',
        name: 'Only Ids',
        workloadKind: 'STANDARD',
        paramSchema: [],
        dependsOnWorkloadIds: ['6954a8b1c2d3e4f5a6b7c8d9', 'wl-container'],
        isPreset: false,
        installed: false,
      },
      {
        workloadId: 'wl-empty-deps',
        name: 'Empty Deps',
        workloadKind: 'STANDARD',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        dependsOnWorkloads: [],
        isPreset: false,
        installed: false,
      },
      {
        workloadId: 'wl-display-dep',
        name: 'Display Dep',
        workloadKind: 'STANDARD',
        paramSchema: [],
        dependsOnWorkloadIds: ['wl-docker'],
        dependsOnWorkloads: [
          {
            workloadId: 'wl-docker',
            name: 'docker',
            displayName: 'Docker Desktop',
            workloadKind: 'STANDARD',
          },
        ],
        isPreset: false,
        installed: false,
      },
    ])
    renderSection()

    expect(screen.getByText('依赖：Docker Desktop')).toBeInTheDocument()
    expect(screen.getAllByText(/^依赖：/)).toHaveLength(1)
    const text = document.body.textContent ?? ''
    expect(text).not.toContain('6954a8b1c2d3e4f5a6b7c8d9')
    expect(text).not.toContain('wl-container')
  })

  it('T-WEB1/T-WEB2: harness 分组标题与「可选」徽标并列，安装按钮禁用口径不变', async () => {
    mockWorkloads([
      {
        workloadId: 'wl-opencode',
        name: 'OpenCode（Harness）',
        workloadKind: 'HARNESS',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        isPreset: true,
        installed: true,
      },
      {
        workloadId: 'wl-kimi',
        name: 'Kimi Code（Harness）',
        workloadKind: 'HARNESS',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        isPreset: true,
        installed: false,
      },
      {
        workloadId: 'wl-docker',
        name: 'Docker',
        workloadKind: 'STANDARD',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        isPreset: true,
        installed: false,
      },
    ])
    renderSection()

    expect(screen.getByText('云容器（Harness）')).toBeInTheDocument()
    expect(screen.getByText('运行环境 / 工具')).toBeInTheDocument()
    // harness 条目带「可选」徽标（两条），standard 条目不带
    expect(screen.getAllByText('可选')).toHaveLength(2)
    const kimiItem = screen.getByTestId('workload-item-wl-kimi')
    expect(kimiItem).toHaveTextContent('可选')
    expect(kimiItem).toHaveTextContent('预制')
    expect(screen.getByTestId('workload-item-wl-docker')).not.toHaveTextContent('可选')

    // 已安装禁用；未安装且运行中可发起安装；无卸载入口
    expect(screen.getByRole('button', { name: '安装 OpenCode（Harness）' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '安装 Kimi Code（Harness）' })).not.toBeDisabled()
    expect(screen.queryByRole('button', { name: /卸载/ })).not.toBeInTheDocument()

    // 非运行态禁用
    renderSection({ status: 'STOPPED' })
    expect(screen.getAllByRole('button', { name: '安装 Kimi Code（Harness）' })[1]).toBeDisabled()
  })

  it('T-WEB2: harness 安装提交走同一 installCloudHostWorkload', async () => {
    mockWorkloads([
      {
        workloadId: 'wl-opencode',
        name: 'OpenCode（Harness）',
        workloadKind: 'HARNESS',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        isPreset: true,
        installed: false,
      },
    ])
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: '安装 OpenCode（Harness）' }))
    fireEvent.click(screen.getByRole('button', { name: '开始安装' }))

    await waitFor(() => {
      expect(mockInstallWorkload).toHaveBeenCalledWith({
        variables: {
          input: {
            controllerId: 'ctrl-1',
            workloadId: 'wl-opencode',
            params: {},
          },
        },
      })
    })
  })

  it('T-WL-SECTION1: Harness 项展示 displayName 与 harnessKey；已安装隐藏项仍展示', () => {
    mockWorkloads([
      {
        workloadId: 'wl-custom',
        name: 'my-agent-workload',
        displayName: 'My Agent',
        workloadKind: 'HARNESS',
        harnessKey: 'my_agent',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        isPreset: false,
        installed: true,
      },
    ])
    renderSection()

    const item = screen.getByTestId('workload-item-wl-custom')
    expect(item).toHaveTextContent('My Agent')
    expect(item).toHaveTextContent('my_agent')
    expect(item).toHaveTextContent('已安装')
    expect(screen.getByRole('button', { name: '安装 My Agent' })).toBeDisabled()
  })

  it('T-WL-SECTION2: 不可见安装统一映射为可理解错误', async () => {
    mockInstallWorkload.mockRejectedValueOnce(new Error('Workload not found'))
    renderSection()

    fireEvent.click(screen.getByRole('button', { name: '安装 Node.js' }))
    fireEvent.click(screen.getByRole('button', { name: '开始安装' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '工作负载不存在或当前租户不可用',
    )
  })
})
