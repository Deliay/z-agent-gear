import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ControllerConfigPage from '../ControllerConfigPage';
import type { CloudHostData, ControllerData } from '@/graphql/types';
import { resetRepoWorkflowPrompted } from '@/stores/repo-workflow-prompt';

const mockUseQuery = vi.fn();
const mockClientQuery = vi.fn();
const mockMutate = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
const mockUseApolloClient = vi.fn(() => ({ query: mockClientQuery }));
const mockIsMobile = vi.fn(() => false);
const mockNavigate = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useApolloClient: () => mockUseApolloClient(),
  useMutation: () => [mockMutate, { loading: false }],
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

vi.mock('../../hooks/useIsMobile', () => ({
  useIsMobile: () => mockIsMobile(),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('@/components/settings/WorkingDirectorySection', () => ({
  default: ({ onWorkingDirectoryCreated }: { onWorkingDirectoryCreated?: (w: { id: string }) => void }) => (
    <div data-testid="workspace-section">
      WorkingDirectorySection
      <button type="button" onClick={() => onWorkingDirectoryCreated?.({ id: 'ws-1' })}>
        mock-workspace-created
      </button>
    </div>
  ),
}));

vi.mock('@/components/settings/HarnessToolsSection', () => ({
  default: () => <div data-testid="harness-section">HarnessToolsSection</div>,
}));

vi.mock('@/components/cloud-host/StopCloudHostDialog', () => ({
  default: ({ open }: { open: boolean }) => open ? <div data-testid="stop-cloud-host-dialog" /> : null,
}));

vi.mock('@/components/cloud-host/DeleteCloudHostDialog', () => ({
  default: ({ open }: { open: boolean }) => open ? <div data-testid="delete-cloud-host-dialog" /> : null,
}));

vi.mock('@/components/cloud-host/CloudHostWorkloadsSection', () => ({
  default: ({ controllerId, cloudHost }: { controllerId: string; cloudHost: CloudHostData }) => (
    <div data-testid="cloud-host-workloads-section" data-controller-id={controllerId}>
      {cloudHost.name}
    </div>
  ),
}));

vi.mock('@/components/cloud-host/CloudHostIssuesLinkageSection', () => ({
  default: ({ controllerId }: { controllerId: string }) => (
    <div data-testid="cloud-host-issues-linkage-section" data-controller-id={controllerId} />
  ),
}));

vi.mock('@/components/cloud-host/GithubProjectSetupDialog', () => ({
  default: ({ open, controllerId, cloudHost, onFinished }: {
    open: boolean;
    controllerId: string;
    cloudHost: CloudHostData;
    onFinished?: (operation: { status: string }) => void;
  }) => open ? (
    <div data-testid="github-setup-dialog" data-controller-id={controllerId}>
      {cloudHost.name}
      <button type="button" onClick={() => onFinished?.({ status: 'SUCCEEDED' })}>
        mock-github-finished
      </button>
    </div>
  ) : null,
}));

vi.mock('@/components/settings/McpDefaultSection', () => ({
  default: ({ controller }: { controller: ControllerData }) => (
    <div data-testid="mcp-default-section" data-controller-id={controller.id} />
  ),
}));

vi.mock('@/components/settings/ControllerWorkflowConcurrencySection', () => ({
  default: ({ controllerId, controllerStatus }: { controllerId: string; controllerStatus?: string | null }) => (
    <div
      data-testid="controller-workflow-concurrency-section"
      data-controller-id={controllerId}
      data-controller-status={controllerStatus ?? ''}
    />
  ),
}));

vi.mock('@/components/cloud-host/RepoWorkflowSection', () => ({
  default: ({ controllerId, controllerVersion }: { controllerId: string; controllerVersion?: string | null }) => (
    <div data-testid="repo-workflow-section" data-controller-id={controllerId} data-version={controllerVersion} />
  ),
}));

vi.mock('@/components/cloud-host/RepoWorkflowPromptDialog', () => ({
  default: ({ open, templates }: { open: boolean; templates: unknown[] }) =>
    open ? <div data-testid="repo-workflow-prompt-dialog">{templates.length}</div> : null,
}));

vi.mock('@/components/workflow/ConfigureRepoWorkflowDialog', () => ({
  default: ({ open, template }: { open: boolean; template: { fileName: string } | null }) =>
    open ? <div data-testid="configure-repo-workflow-dialog">{template?.fileName}</div> : null,
}));

function makeCloudHost(overrides: Partial<CloudHostData> = {}): CloudHostData {
  return {
    id: 'cloud-1',
    name: '云容器 A',
    controllerId: 'ctrl-1',
    status: 'RUNNING',
    harnessTypes: ['OPENCODE'],
    defaultSessionId: null,
    activeSessionCount: 0,
    failureReason: null,
    deletedAt: null,
    containerKey: 'ubuntu-container',
    containerDisplayName: 'Ubuntu',
    ...overrides,
  };
}

function makeController(overrides: Partial<ControllerData> = {}): ControllerData {
  return {
    id: 'ctrl-1',
    name: 'My Machine',
    hostname: 'host-1',
    type: 'local',
    status: 'online',
    keyId: 'key-1',
    version: '1.0.0',
    lastHeartbeatAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function mockControllers(controllers: ControllerData[], loading = false) {
  mockUseQuery.mockReturnValue({ data: { controllers }, loading, refetch: vi.fn() });
}

describe('ControllerConfigPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsMobile.mockReturnValue(false);
  });

  const defaultProps = {
    controllerId: 'ctrl-1',
    onBack: vi.fn(),
  };

  it('should render back button', () => {
    mockControllers([]);

    render(<ControllerConfigPage {...defaultProps} />);

    expect(screen.getByTestId('breadcrumb-back-settings')).toBeDefined();
  });

  it('should call onBack when back button clicked', () => {
    const onBack = vi.fn();
    mockControllers([]);

    render(<ControllerConfigPage {...defaultProps} onBack={onBack} />);

    fireEvent.click(screen.getByTestId('breadcrumb-back-settings'));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('T-SET-BC: 面包屑「设置中心 / 控制器与云容器 / 主机名」+ 顶部 Tabs 切换（T-UIUX-CTRL1）', () => {
    mockControllers([makeController({ id: 'ctrl-1', name: '生产主机-01' })]);
    const onBack = vi.fn();

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={onBack} />);

    const breadcrumb = screen.getByTestId('controller-config-breadcrumb');
    expect(breadcrumb).toBeDefined();
    expect(breadcrumb.textContent).toContain('设置中心');
    expect(breadcrumb.textContent).toContain('控制器与云容器');
    expect(breadcrumb.textContent).toContain('生产主机-01');

    fireEvent.click(screen.getByTestId('breadcrumb-back-settings'));
    expect(onBack).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('tab', { name: 'Harness 工具' }));
    expect(screen.getByTestId('harness-section')).toBeInTheDocument();
  });

  it('should show controller name and online status', () => {
    mockControllers([makeController()]);

    render(<ControllerConfigPage {...defaultProps} />);

    expect(screen.getByText('My Machine')).toBeDefined();
  });

  it('should show loading text when controller data loading', () => {
    mockUseQuery.mockReturnValue({ data: null, loading: true, refetch: vi.fn() });

    render(<ControllerConfigPage {...defaultProps} />);

    expect(screen.getByText('加载中...')).toBeDefined();
  });

  it('should render WorkingDirectorySection by default', () => {
    mockControllers([]);

    render(<ControllerConfigPage {...defaultProps} />);

    expect(screen.getByTestId('workspace-section')).toBeDefined();
    expect(screen.queryByTestId('harness-section')).toBeNull();
  });

  it('should switch to HarnessToolsSection when clicking harness nav', () => {
    mockControllers([]);

    render(<ControllerConfigPage {...defaultProps} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Harness 工具' }));

    expect(screen.getByTestId('harness-section')).toBeDefined();
    expect(screen.queryByTestId('workspace-section')).toBeNull();
  });

  it('should switch back to WorkingDirectorySection when clicking workspace nav', () => {
    mockControllers([]);

    render(<ControllerConfigPage {...defaultProps} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Harness 工具' }));
    fireEvent.click(screen.getByRole('tab', { name: '工作目录' }));

    expect(screen.getByTestId('workspace-section')).toBeDefined();
  });

  it('should render section nav buttons', () => {
    mockControllers([]);

    render(<ControllerConfigPage {...defaultProps} />);

    expect(screen.getByRole('tab', { name: '工作目录' })).toBeDefined();
    expect(screen.getByRole('tab', { name: 'Harness 工具' })).toBeDefined();
  });

  describe('云容器配置页', () => {
    it('T-AW6/T-AW12 RUNNING 云容器展示状态、活动会话数、停止按钮，且工作区/Harness 两栏一致', () => {
      mockControllers([
        makeController({
          type: 'cloud',
          cloudHost: makeCloudHost({ status: 'RUNNING', activeSessionCount: 2 }),
        }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      expect(screen.getByTestId('cloud-host-panel')).toBeInTheDocument();
      expect(screen.getByText('运行中')).toBeInTheDocument();
      expect(screen.getByText('2')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '停止云容器' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '删除云容器' })).not.toBeInTheDocument();
      expect(screen.getByTestId('workspace-section')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: 'Harness 工具' }));
      expect(screen.getByTestId('harness-section')).toBeInTheDocument();
    });

    it('T-WEB-BADGE1 云容器详情面板展示基础镜像名称徽标并支持历史回退 Ubuntu', () => {
      mockControllers([
        makeController({
          type: 'cloud',
          cloudHost: makeCloudHost({
            status: 'RUNNING',
            containerKey: 'nixos-container',
            containerDisplayName: 'NixOS',
          }),
        }),
      ]);
      const { unmount } = render(<ControllerConfigPage {...defaultProps} />);
      const badge = screen.getByTestId('cloud-host-container-badge');
      expect(badge).toHaveTextContent('NixOS');
      expect(badge.className).toContain('text-xs');
      unmount();

      mockControllers([
        makeController({
          type: 'cloud',
          cloudHost: makeCloudHost({
            status: 'RUNNING',
            containerKey: undefined,
            containerDisplayName: undefined,
          }),
        }),
      ]);
      render(<ControllerConfigPage {...defaultProps} />);
      expect(screen.getByTestId('cloud-host-container-badge')).toHaveTextContent('Ubuntu');
    });

    it('T-WEB-BADGE1 普通主机不展示基础镜像徽标', () => {
      mockControllers([makeController({ type: 'local' })]);

      render(<ControllerConfigPage {...defaultProps} />);

      expect(screen.queryByTestId('cloud-host-container-badge')).not.toBeInTheDocument();
    });

    it('T-HW-DETAIL1 自定义 Harness 云容器展示 harnessKey 而非空', () => {
      mockControllers([
        makeController({
          type: 'cloud',
          cloudHost: makeCloudHost({
            status: 'RUNNING',
            harnessKeys: ['my_agent'],
            harnessTypes: [],
          }),
        }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      const harnessTerm = screen.getByText('Harness 工具', { selector: 'dt' });
      const harnessValue = harnessTerm.parentElement?.querySelector('dd');
      expect(harnessValue).toHaveTextContent('my_agent');
      expect(harnessValue).not.toHaveTextContent('—');
    });

    it('T-HW-DETAIL2 内置 + 自定义混合 Harness 展示全部 key', () => {
      mockControllers([
        makeController({
          type: 'cloud',
          cloudHost: makeCloudHost({
            status: 'RUNNING',
            harnessKeys: ['opencode', 'my_agent'],
            harnessTypes: ['OPENCODE'],
          }),
        }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      expect(screen.getByText('OpenCode, my_agent')).toBeInTheDocument();
    });

    it('T-AW9 STOPPED 云容器展示删除入口、无停止入口', () => {
      mockControllers([
        makeController({ type: 'cloud', cloudHost: makeCloudHost({ status: 'STOPPED' }) }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      expect(screen.getByText('已停止')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '删除云容器' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '停止云容器' })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '删除云容器' }));
      expect(screen.getByTestId('delete-cloud-host-dialog')).toBeInTheDocument();
    });

    it('FAILED 云容器展示失败原因并可删除', () => {
      mockControllers([
        makeController({
          type: 'cloud',
          cloudHost: makeCloudHost({ status: 'FAILED', failureReason: 'container exited' }),
        }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      expect(screen.getByTestId('cloud-host-failure-reason')).toHaveTextContent('失败原因：container exited');
      expect(screen.getByRole('button', { name: '删除云容器' })).toBeInTheDocument();
    });

    it('T-AW9 RUNNING 无删除入口，点击停止打开停止对话框', () => {
      mockControllers([
        makeController({ type: 'cloud', cloudHost: makeCloudHost({ status: 'RUNNING' }) }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      expect(screen.queryByRole('button', { name: '删除云容器' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '停止云容器' }));
      expect(screen.getByTestId('stop-cloud-host-dialog')).toBeInTheDocument();
    });

    it('T-AW11 普通主机不展示云容器面板/停止/删除', () => {
      mockControllers([makeController({ type: 'local' })]);

      render(<ControllerConfigPage {...defaultProps} />);

      expect(screen.queryByTestId('cloud-host-panel')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '停止云容器' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '删除云容器' })).not.toBeInTheDocument();
    });

    it('RUNNING/STOPPED 云容器展示已挂载云存储并可跳转设置', () => {
      const onOpenStorage = vi.fn();
      mockControllers([
        makeController({
          type: 'cloud',
          cloudHost: makeCloudHost({
            status: 'RUNNING',
            storage: {
              id: 'st-1',
              name: '设计资料',
              sizeGi: 20,
              status: 'ATTACHED',
              usageBytes: 1024,
              hourlyCredits: 15,
            },
          }),
        }),
      ]);

      render(
        <ControllerConfigPage {...defaultProps} onOpenStorage={onOpenStorage} />,
      );

      expect(screen.getByTestId('cloud-host-storage')).toHaveTextContent('设计资料');
      expect(screen.getByTestId('cloud-host-storage')).toHaveTextContent('20Gi');
      expect(screen.getByTestId('cloud-host-storage')).toHaveTextContent('已挂载');
      fireEvent.click(screen.getByRole('button', { name: '查看云存储设置' }));
      expect(onOpenStorage).toHaveBeenCalledOnce();
    });

    it('展示创建时规格快照（规格已删除仍可展示）', () => {
      mockControllers([
        makeController({
          type: 'cloud',
          cloudHost: makeCloudHost({
            status: 'RUNNING',
            spec: {
              id: 'spec-8c',
              name: '8C 16G 20G',
              cpu: 8,
              memoryGi: 16,
              ephemeralStorageGi: 20,
              unlimited: false,
              isPreset: true,
              hourlyCredits: 820,
            },
          }),
        }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);
      const block = screen.getByTestId('cloud-host-spec');
      expect(block).toHaveTextContent('8C 16G 20G');
      expect(block).toHaveTextContent('CPU 8 核');
      expect(block).toHaveTextContent('内存 16 GiB');
      expect(block).toHaveTextContent('临时存储 20 GiB');
      expect(block).toHaveTextContent('820 credits/小时');
    });

    it('STARTING 云容器不展示已挂载云存储', () => {
      mockControllers([
        makeController({
          type: 'cloud',
          cloudHost: makeCloudHost({
            status: 'STARTING',
            storage: {
              id: 'st-1',
              name: '设计资料',
              sizeGi: 20,
              status: 'ATTACHING',
              usageBytes: null,
              hourlyCredits: 15,
            },
          }),
        }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      expect(screen.queryByTestId('cloud-host-storage')).not.toBeInTheDocument();
    });

    it('T-AW-G1/G12 云容器展示工作负载页签与 Github 页签入口', () => {
      mockControllers([
        makeController({ type: 'cloud', cloudHost: makeCloudHost({ status: 'RUNNING' }) }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      fireEvent.click(screen.getByRole('tab', { name: '工作负载' }));
      expect(screen.getByTestId('cloud-host-workloads-section')).toHaveAttribute('data-controller-id', 'ctrl-1');

      fireEvent.click(screen.getByTestId('config-tab-github'));
      const githubButton = screen.getByRole('button', { name: 'GitHub 项目设置' });
      expect(githubButton).not.toBeDisabled();
      fireEvent.click(githubButton);

      expect(screen.getByTestId('github-setup-dialog')).toHaveAttribute('data-controller-id', 'ctrl-1');
    });

    it('T-AW-G13 非 RUNNING 云容器的 Github 入口禁用', () => {
      mockControllers([
        makeController({ type: 'cloud', cloudHost: makeCloudHost({ status: 'STOPPED' }) }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      fireEvent.click(screen.getByTestId('config-tab-github'));
      expect(screen.getByRole('button', { name: 'GitHub 项目设置' })).toBeDisabled();
    });

    it('T-AW-G14 工作负载页签不再出现 Github 入口；Github 页签展示', () => {
      mockControllers([
        makeController({ type: 'cloud', cloudHost: makeCloudHost({ status: 'RUNNING' }) }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      fireEvent.click(screen.getByRole('tab', { name: '工作负载' }));
      expect(screen.queryByRole('button', { name: 'GitHub 项目设置' })).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('config-tab-github'));
      expect(screen.getByRole('button', { name: 'GitHub 项目设置' })).toBeInTheDocument();
    });

    it('普通主机不展示工作负载页签与 Github 入口', () => {
      mockControllers([makeController({ type: 'local' })]);

      render(<ControllerConfigPage {...defaultProps} />);

      expect(screen.queryByRole('button', { name: '工作负载' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'GitHub 项目设置' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('cloud-host-workloads-section')).not.toBeInTheDocument();
    });
  });

  describe('移动端布局（D-10）', () => {
    it('tab 常驻在滚动容器外，两个 tab 均可切换', () => {
      mockIsMobile.mockReturnValue(true);
      mockControllers([
        makeController({ type: 'cloud', cloudHost: makeCloudHost({ status: 'RUNNING' }) }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      const scrollArea = screen.getByTestId('mobile-section-scroll');
      const workspaceTab = screen.getByRole('tab', { name: '工作目录' });
      const harnessTab = screen.getByRole('tab', { name: 'Harness 工具' });

      expect(scrollArea).not.toContainElement(workspaceTab);
      expect(scrollArea).not.toContainElement(harnessTab);

      fireEvent.click(harnessTab);
      expect(screen.getByTestId('harness-section')).toBeInTheDocument();
      expect(scrollArea).toContainElement(screen.getByTestId('harness-section'));

      fireEvent.click(workspaceTab);
      expect(screen.getByTestId('workspace-section')).toBeInTheDocument();
    });

    it('云容器移动端 Github 页签展示设置入口，工作负载页签无入口', () => {
      mockIsMobile.mockReturnValue(true);
      mockControllers([
        makeController({ type: 'cloud', cloudHost: makeCloudHost({ status: 'RUNNING' }) }),
      ]);

      render(<ControllerConfigPage {...defaultProps} />);

      fireEvent.click(screen.getByTestId('config-tab-workloads'));
      expect(screen.queryByRole('button', { name: 'GitHub 项目设置' })).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('config-tab-github'));
      expect(screen.getByRole('button', { name: 'GitHub 项目设置' })).toBeInTheDocument();
    });

    it('普通主机移动端同样渲染 2 个 tab 且不展示云容器面板', () => {
      mockIsMobile.mockReturnValue(true);
      mockControllers([makeController({ type: 'local' })]);

      render(<ControllerConfigPage {...defaultProps} />);

      expect(screen.getByRole('tab', { name: '工作目录' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Harness 工具' })).toBeInTheDocument();
      expect(screen.queryByTestId('cloud-host-panel')).not.toBeInTheDocument();
    });
  });
});

describe('ControllerConfigPage 默认 MCP 页签', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsMobile.mockReturnValue(false);
  });

  it('切换「默认 MCP」页签挂载 McpDefaultSection', () => {
    mockControllers([makeController()]);

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);

    fireEvent.click(screen.getByTestId('config-tab-mcp'));
    expect(screen.getByTestId('mcp-default-section')).toHaveAttribute('data-controller-id', 'ctrl-1');
  });

  it('移动端「默认 MCP」页签常驻滚动容器外', () => {
    mockIsMobile.mockReturnValue(true);
    mockControllers([makeController()]);

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);

    const scrollArea = screen.getByTestId('mobile-section-scroll');
    const mcpTab = screen.getByTestId('config-tab-mcp');
    expect(scrollArea).not.toContainElement(mcpTab);

    fireEvent.click(mcpTab);
    expect(scrollArea).toContainElement(screen.getByTestId('mcp-default-section'));
  });
});

describe('ControllerConfigPage 工作流页签（T-RW-WEB6）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRepoWorkflowPrompted();
    mockIsMobile.mockReturnValue(false);
  });

  it('cloud 主机桌面端渲染 config-tab-workflow 并挂载区块（版本透传）', () => {
    mockControllers([
      makeController({
        type: 'cloud',
        version: '2.18.0',
        cloudHost: makeCloudHost({ status: 'RUNNING' }),
      }),
    ]);

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);

    fireEvent.click(screen.getByTestId('config-tab-workflow'));
    expect(screen.getByTestId('repo-workflow-section')).toHaveAttribute('data-version', '2.18.0');
    expect(screen.getByTestId('repo-workflow-section')).toHaveAttribute('data-controller-id', 'ctrl-1');
  });

  it('cloud 主机移动端渲染 config-tab-workflow，且页签常驻滚动容器外', () => {
    mockIsMobile.mockReturnValue(true);
    mockControllers([
      makeController({ type: 'cloud', cloudHost: makeCloudHost({ status: 'RUNNING' }) }),
    ]);

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);

    const scrollArea = screen.getByTestId('mobile-section-scroll');
    const workflowTab = screen.getByTestId('config-tab-workflow');
    expect(scrollArea).not.toContainElement(workflowTab);

    fireEvent.click(workflowTab);
    expect(scrollArea).toContainElement(screen.getByTestId('repo-workflow-section'));
  });

  it('github 主机不渲染工作流页签；本地控制器渲染（#613）', () => {
    mockControllers([makeController({ type: 'github' })]);
    const { unmount } = render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
    expect(screen.queryByTestId('config-tab-workflow')).not.toBeInTheDocument();
    unmount();

    mockControllers([makeController({ type: 'local', status: 'online' })]);
    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
    expect(screen.getByTestId('config-tab-workflow')).toBeInTheDocument();
  });

  it('手工新增工作目录后检测到合法模板 → 弹出提示（同工作区仅一次）', async () => {
    mockControllers([
      makeController({
        type: 'cloud',
        version: '2.18.0',
        cloudHost: makeCloudHost({
          status: 'RUNNING',
          defaultWorkingDirectory: '/home/worker/workspace/project',
        }),
      }),
    ]);
    mockClientQuery.mockResolvedValue({
      data: {
        repoWorkflowTemplates: [
          { fileName: 'dev.json', name: '开发流程', valid: true, errors: [], nodes: [] },
        ],
      },
    });

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'mock-workspace-created' }));

    await waitFor(() => {
      expect(screen.getByTestId('repo-workflow-prompt-dialog')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'mock-workspace-created' }));
    await waitFor(() => {
      expect(mockClientQuery).toHaveBeenCalledTimes(1);
    });
  });

  it('GitHub 项目设置成功 → 按 defaultWorkingDirectory 定位工作区并检测提示', async () => {
    mockControllers([
      makeController({
        type: 'cloud',
        version: '2.18.0',
        cloudHost: makeCloudHost({
          status: 'RUNNING',
          defaultWorkingDirectory: '/home/worker/workspace/project',
        }),
      }),
    ]);
    mockClientQuery
      .mockResolvedValueOnce({
        data: {
          workingDirectories: [
            { id: 'ws-default', path: '/home/worker/workspace/project' },
          ],
        },
      })
      .mockResolvedValueOnce({
        data: {
          repoWorkflowTemplates: [
            { fileName: 'dev.json', name: '开发流程', valid: true, errors: [], nodes: [] },
          ],
        },
      });

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);

    fireEvent.click(screen.getByTestId('config-tab-github'));
    fireEvent.click(screen.getByRole('button', { name: 'GitHub 项目设置' }));
    fireEvent.click(screen.getByRole('button', { name: 'mock-github-finished' }));

    await waitFor(() => {
      expect(screen.getByTestId('repo-workflow-prompt-dialog')).toBeInTheDocument();
    });
  });
});

describe('ControllerConfigPage 工作组件版本区块（T-UPG-W）', () => {
  const props = { controllerId: 'ctrl-1', onBack: vi.fn() };

  function renderWithHost(host: CloudHostData) {
    mockControllers([makeController({ type: 'cloud', cloudHost: host })]);
    return render(<ControllerConfigPage {...props} />);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockIsMobile.mockReturnValue(false);
    mockMutate.mockReset();
    mockClientQuery.mockReset();
  });

  it('T-UPG-W1: 版本区块三态渲染与自动升级周期小字', () => {
    const { unmount } = renderWithHost(
      makeCloudHost({
        agentGearVersion: {
          currentVersion: '2.20.0',
          latestVersion: '2.20.0',
          upgradeAvailable: false,
          autoUpdateIntervalMinutes: 10,
        },
      }),
    );
    const block = screen.getByTestId('cloud-host-agent-gear-version');
    expect(block).toHaveTextContent('当前版本 2.20.0');
    expect(block).toHaveTextContent('最新版本 2.20.0');
    expect(block).toHaveTextContent('自动升级每 10 分钟检查一次');
    expect(screen.queryByRole('button', { name: '立即升级' })).not.toBeInTheDocument();
    unmount();

    renderWithHost(
      makeCloudHost({
        agentGearVersion: {
          currentVersion: '2.19.0',
          latestVersion: '2.20.0',
          upgradeAvailable: true,
          autoUpdateIntervalMinutes: 5,
        },
      }),
    );
    expect(screen.getByRole('button', { name: '立即升级' })).toBeInTheDocument();
    expect(screen.getByTestId('cloud-host-agent-gear-version')).toHaveTextContent(
      '自动升级每 5 分钟检查一次',
    );
  });

  it('T-UPG-W1b: 版本字段缺失展示 —、无按钮、周期回退默认 10', () => {
    renderWithHost(makeCloudHost());
    const block = screen.getByTestId('cloud-host-agent-gear-version');
    expect(block).toHaveTextContent('当前版本 —');
    expect(block).toHaveTextContent('最新版本 —');
    expect(block).toHaveTextContent('自动升级每 10 分钟检查一次');
    expect(screen.queryByRole('button', { name: '立即升级' })).not.toBeInTheDocument();
  });

  it('T-UPG-W2: 按钮可见性门（非 RUNNING / 已软删 / upgradeAvailable=false 均不渲染）', () => {
    const available = {
      currentVersion: '2.19.0',
      latestVersion: '2.20.0',
      upgradeAvailable: true,
      autoUpdateIntervalMinutes: 10,
    };
    for (const overrides of [
      { status: 'STARTING' as const, agentGearVersion: available },
      { status: 'STOPPED' as const, agentGearVersion: available },
      { status: 'RUNNING' as const, deletedAt: '2026-01-01T00:00:00Z', agentGearVersion: available },
      {
        status: 'RUNNING' as const,
        agentGearVersion: { ...available, upgradeAvailable: false },
      },
    ]) {
      const { unmount } = renderWithHost(makeCloudHost(overrides));
      expect(screen.queryByRole('button', { name: '立即升级' })).not.toBeInTheDocument();
      unmount();
    }
  });

  it('T-UPG-W3: 点击立即升级携带 controllerId、进入升级中态、轮询收敛 toast', async () => {
    let resolveMutation: ((value: unknown) => void) | undefined;
    mockMutate.mockReturnValue(
      new Promise((resolve) => {
        resolveMutation = resolve;
      }),
    );
    mockClientQuery.mockResolvedValue({
      data: {
        cloudHost: {
          agentGearVersion: {
            currentVersion: '2.21.0',
            latestVersion: '2.21.0',
            upgradeAvailable: false,
            autoUpdateIntervalMinutes: 10,
          },
        },
      },
    });
    renderWithHost(
      makeCloudHost({
        agentGearVersion: {
          currentVersion: '2.20.0',
          latestVersion: '2.21.0',
          upgradeAvailable: true,
          autoUpdateIntervalMinutes: 10,
        },
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: '立即升级' }));
    await waitFor(() =>
      expect(mockMutate).toHaveBeenCalledWith({ variables: { controllerId: 'ctrl-1' } }),
    );
    expect(screen.getByRole('button', { name: /升级中/ })).toBeDisabled();

    resolveMutation?.({ data: { upgradeCloudHostAgentGear: { accepted: true } } });
    await waitFor(() =>
      expect(mockToastSuccess).toHaveBeenCalledWith('工作组件已升级到 2.21.0'),
    );
    expect(mockClientQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: { id: 'cloud-1' },
        fetchPolicy: 'network-only',
      }),
    );
  });

  it('T-UPG-W4: 轮询 3 分钟超时 toast；卸载清理定时器', async () => {
    vi.useFakeTimers();
    try {
      mockMutate.mockResolvedValue({ data: { upgradeCloudHostAgentGear: { accepted: true } } });
      mockClientQuery.mockResolvedValue({
        data: {
          cloudHost: {
            agentGearVersion: {
              currentVersion: '2.20.0',
              latestVersion: '2.21.0',
              upgradeAvailable: true,
              autoUpdateIntervalMinutes: 10,
            },
          },
        },
      });
      const { unmount } = renderWithHost(
        makeCloudHost({
          agentGearVersion: {
            currentVersion: '2.20.0',
            latestVersion: '2.21.0',
            upgradeAvailable: true,
            autoUpdateIntervalMinutes: 10,
          },
        }),
      );

      fireEvent.click(screen.getByRole('button', { name: '立即升级' }));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000 + 2000);
      expect(mockToastError).toHaveBeenCalledWith('升级超时，可重试或等待自动升级');
      expect(mockToastError).toHaveBeenCalledTimes(1);
      expect(mockToastSuccess).not.toHaveBeenCalled();

      const callsBeforeUnmount = mockClientQuery.mock.calls.length;
      unmount();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mockClientQuery.mock.calls.length).toBe(callsBeforeUnmount);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-UPG-W5: mutation 失败经 lib 映射为中文 toast，按钮恢复可重试', async () => {
    mockMutate.mockRejectedValue(new Error('container is not online'));
    renderWithHost(
      makeCloudHost({
        agentGearVersion: {
          currentVersion: '2.20.0',
          latestVersion: '2.21.0',
          upgradeAvailable: true,
          autoUpdateIntervalMinutes: 10,
        },
      }),
    );

    fireEvent.click(screen.getByRole('button', { name: '立即升级' }));
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith('云容器未在线，请稍后重试或等待自动升级'),
    );
    expect(screen.getByRole('button', { name: '立即升级' })).toBeEnabled();
  });

  it('T-UIR-CTRL1 慢查询在途 ≤1：上一次结束后才排下一次，推进多个 2s 不并发', async () => {
    vi.useFakeTimers();
    try {
      mockMutate.mockResolvedValue({ data: { upgradeCloudHostAgentGear: { accepted: true } } });
      let inFlight = 0;
      let maxInFlight = 0;
      const resolvers: Array<(value: unknown) => void> = [];
      mockClientQuery.mockImplementation(
        () =>
          new Promise((resolve) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            resolvers.push((value) => {
              inFlight -= 1;
              resolve(value);
            });
          }),
      );
      renderWithHost(
        makeCloudHost({
          agentGearVersion: {
            currentVersion: '2.20.0',
            latestVersion: '2.21.0',
            upgradeAvailable: true,
            autoUpdateIntervalMinutes: 10,
          },
        }),
      );

      fireEvent.click(screen.getByRole('button', { name: '立即升级' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(mockClientQuery).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(6000);
      expect(mockClientQuery).toHaveBeenCalledTimes(1);
      expect(maxInFlight).toBe(1);

      resolvers.shift()?.({
        data: {
          cloudHost: {
            agentGearVersion: {
              currentVersion: '2.20.0',
              latestVersion: '2.21.0',
              upgradeAvailable: true,
              autoUpdateIntervalMinutes: 10,
            },
          },
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(1999);
      expect(mockClientQuery).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(mockClientQuery).toHaveBeenCalledTimes(2);
      expect(maxInFlight).toBe(1);

      resolvers.shift()?.({
        data: {
          cloudHost: {
            agentGearVersion: {
              currentVersion: '2.21.0',
              latestVersion: '2.21.0',
              upgradeAvailable: false,
              autoUpdateIntervalMinutes: 10,
            },
          },
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(mockToastSuccess).toHaveBeenCalledWith('工作组件已升级到 2.21.0');
      expect(mockToastSuccess).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-UIR-CTRL2 版本收敛成功提示仅一次，后续轮询不再触发', async () => {
    vi.useFakeTimers();
    try {
      mockMutate.mockResolvedValue({ data: { upgradeCloudHostAgentGear: { accepted: true } } });
      mockClientQuery.mockResolvedValue({
        data: {
          cloudHost: {
            agentGearVersion: {
              currentVersion: '2.21.0',
              latestVersion: '2.21.0',
              upgradeAvailable: false,
              autoUpdateIntervalMinutes: 10,
            },
          },
        },
      });
      renderWithHost(
        makeCloudHost({
          agentGearVersion: {
            currentVersion: '2.20.0',
            latestVersion: '2.21.0',
            upgradeAvailable: true,
            autoUpdateIntervalMinutes: 10,
          },
        }),
      );
      fireEvent.click(screen.getByRole('button', { name: '立即升级' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(mockToastSuccess).toHaveBeenCalledTimes(1);
      expect(mockToastSuccess).toHaveBeenCalledWith('工作组件已升级到 2.21.0');
      const queryCalls = mockClientQuery.mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(mockClientQuery.mock.calls.length).toBe(queryCalls);
      expect(mockToastSuccess).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-UIR-CTRL4a 升级 mutation 返回前卸载：不启动旧检查、不提示、不写旧状态', async () => {
    let resolveMutation: ((value: unknown) => void) | undefined;
    mockMutate.mockReturnValue(
      new Promise((resolve) => {
        resolveMutation = resolve;
      }),
    );
    const { unmount } = renderWithHost(
      makeCloudHost({
        agentGearVersion: {
          currentVersion: '2.20.0',
          latestVersion: '2.21.0',
          upgradeAvailable: true,
          autoUpdateIntervalMinutes: 10,
        },
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: '立即升级' }));
    await waitFor(() => expect(mockMutate).toHaveBeenCalled());
    unmount();
    resolveMutation?.({ data: { upgradeCloudHostAgentGear: { accepted: true } } });
    await Promise.resolve();
    await Promise.resolve();
    expect(mockClientQuery).not.toHaveBeenCalled();
    expect(mockToastSuccess).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it('T-UIR-CTRL4b 升级 mutation 返回前切换 cloudHost.id：不启动旧主机检查与提示，状态复位', async () => {
    let resolveMutation: ((value: unknown) => void) | undefined;
    mockMutate.mockReturnValue(
      new Promise((resolve) => {
        resolveMutation = resolve;
      }),
    );
    const version = {
      currentVersion: '2.20.0',
      latestVersion: '2.21.0',
      upgradeAvailable: true,
      autoUpdateIntervalMinutes: 10,
    };
    mockControllers([
      makeController({ type: 'cloud', cloudHost: makeCloudHost({ id: 'cloud-1', agentGearVersion: version }) }),
    ]);
    const { rerender } = render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '立即升级' }));
    await waitFor(() => expect(mockMutate).toHaveBeenCalled());

    mockControllers([
      makeController({ type: 'cloud', cloudHost: makeCloudHost({ id: 'cloud-2', agentGearVersion: version }) }),
    ]);
    rerender(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
    resolveMutation?.({ data: { upgradeCloudHostAgentGear: { accepted: true } } });
    await Promise.resolve();
    await Promise.resolve();
    expect(mockClientQuery).not.toHaveBeenCalled();
    expect(mockToastSuccess).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '立即升级' })).toBeEnabled();
  });

  it('T-UIR-CTRL4c 升级 mutation 返回前切换 controllerId：不启动旧检查与提示', async () => {
    let resolveMutation: ((value: unknown) => void) | undefined;
    mockMutate.mockReturnValue(
      new Promise((resolve) => {
        resolveMutation = resolve;
      }),
    );
    const version = {
      currentVersion: '2.20.0',
      latestVersion: '2.21.0',
      upgradeAvailable: true,
      autoUpdateIntervalMinutes: 10,
    };
    const controllers = [
      makeController({
        id: 'ctrl-1',
        type: 'cloud',
        cloudHost: makeCloudHost({ id: 'cloud-1', controllerId: 'ctrl-1', agentGearVersion: version }),
      }),
      makeController({
        id: 'ctrl-2',
        type: 'cloud',
        cloudHost: makeCloudHost({ id: 'cloud-2', controllerId: 'ctrl-2', agentGearVersion: version }),
      }),
    ];
    mockControllers(controllers);
    const { rerender } = render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '立即升级' }));
    await waitFor(() => expect(mockMutate).toHaveBeenCalled());
    rerender(<ControllerConfigPage controllerId="ctrl-2" onBack={vi.fn()} />);
    resolveMutation?.({ data: { upgradeCloudHostAgentGear: { accepted: true } } });
    await Promise.resolve();
    await Promise.resolve();
    expect(mockClientQuery).not.toHaveBeenCalled();
    expect(mockToastSuccess).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it('T-UIR-CTRL5 切换 cloudHost.id 取消旧轮询调度，不再继续请求', async () => {
    vi.useFakeTimers();
    try {
      mockMutate.mockResolvedValue({ data: { upgradeCloudHostAgentGear: { accepted: true } } });
      mockClientQuery.mockResolvedValue({
        data: {
          cloudHost: {
            agentGearVersion: {
              currentVersion: '2.20.0',
              latestVersion: '2.21.0',
              upgradeAvailable: true,
              autoUpdateIntervalMinutes: 10,
            },
          },
        },
      });
      const version = {
        currentVersion: '2.20.0',
        latestVersion: '2.21.0',
        upgradeAvailable: true,
        autoUpdateIntervalMinutes: 10,
      };
      mockControllers([
        makeController({ type: 'cloud', cloudHost: makeCloudHost({ id: 'cloud-1', agentGearVersion: version }) }),
      ]);
      const { rerender } = render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: '立即升级' }));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(2000);
      const callsBeforeSwitch = mockClientQuery.mock.calls.length;
      expect(callsBeforeSwitch).toBeGreaterThanOrEqual(2);

      mockControllers([
        makeController({ type: 'cloud', cloudHost: makeCloudHost({ id: 'cloud-2', agentGearVersion: version }) }),
      ]);
      rerender(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(mockClientQuery.mock.calls.length).toBe(callsBeforeSwitch);
      expect(mockToastSuccess).not.toHaveBeenCalled();
      expect(mockToastError).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-UIR-CTRL6 GET_CONTROLLERS 仅在云容器 STARTING/STOPPING 且未软删时 pollInterval=3000', async () => {
    const cases: Array<{ host: CloudHostData; expected: number }> = [
      { host: makeCloudHost({ status: 'STARTING' }), expected: 3000 },
      { host: makeCloudHost({ status: 'STOPPING' }), expected: 3000 },
      { host: makeCloudHost({ status: 'RUNNING' }), expected: 0 },
      { host: makeCloudHost({ status: 'STOPPED' }), expected: 0 },
      { host: makeCloudHost({ status: 'FAILED' }), expected: 0 },
      {
        host: makeCloudHost({ status: 'STARTING', deletedAt: '2026-01-01T00:00:00Z' }),
        expected: 0,
      },
    ];
    const latestOptions = () => mockUseQuery.mock.calls.at(-1)?.[1] as { pollInterval?: number } | undefined;
    for (const item of cases) {
      mockControllers([
        makeController({ type: 'cloud', cloudHost: item.host }),
      ]);
      const { unmount } = render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
      await waitFor(() => expect(latestOptions()?.pollInterval).toBe(item.expected));
      unmount();
    }

    // 本地控制器不轮询
    mockControllers([
      makeController({ type: 'local', cloudHost: makeCloudHost({ status: 'STARTING' }) }),
    ]);
    const local = render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
    await waitFor(() => expect(latestOptions()?.pollInterval).toBe(0));
    local.unmount();
  });

  it('T-UIR-CTRL7 状态更新为稳定后条件轮询归 0 且最新数据可见', async () => {
    const version = {
      currentVersion: '2.21.0',
      latestVersion: '2.21.0',
      upgradeAvailable: false,
      autoUpdateIntervalMinutes: 10,
    };
    mockControllers([
      makeController({
        type: 'cloud',
        cloudHost: makeCloudHost({
          status: 'STARTING',
          name: '启动中云容器',
          agentGearVersion: version,
        }),
      }),
    ]);
    const { rerender } = render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
    const latestOptions = () => mockUseQuery.mock.calls.at(-1)?.[1] as { pollInterval?: number } | undefined;
    await waitFor(() => expect(latestOptions()?.pollInterval).toBe(3000));
    expect(screen.getByTestId('cloud-host-panel')).toHaveTextContent('启动中');

    mockControllers([
      makeController({
        type: 'cloud',
        cloudHost: makeCloudHost({
          status: 'RUNNING',
          activeSessionCount: 3,
          failureReason: null,
          agentGearVersion: version,
        }),
      }),
    ]);
    rerender(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
    await waitFor(() => expect(latestOptions()?.pollInterval).toBe(0));
    const panel = screen.getByTestId('cloud-host-panel');
    expect(panel).toHaveTextContent('运行中');
    expect(panel).toHaveTextContent('3');
  });
});

describe('ControllerConfigPage 本地控制器能力开放（#613）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRepoWorkflowPrompted();
    mockIsMobile.mockReturnValue(false);
  });

  it('T-LGV-WEB1 本地顶部信息卡：当前/最新版本 + 复制升级命令，无「立即升级」', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    mockControllers([
      makeController({
        type: 'local',
        status: 'online',
        version: '2.23.0',
        agentGearVersion: {
          currentVersion: '2.23.0',
          latestVersion: '2.24.0',
          upgradeAvailable: true,
        },
      }),
    ]);

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);

    const card = screen.getByTestId('local-agent-gear-version');
    expect(card.textContent).toContain('当前版本 2.23.0');
    expect(card.textContent).toContain('最新版本 2.24.0');
    expect(screen.queryByRole('button', { name: '立即升级' })).toBeNull();
    expect(card.textContent).toContain('npm i -g agent-gear@latest');
    expect(screen.getByTestId('local-agent-gear-pnpm-command').textContent).toContain(
      'pnpm add -g agent-gear@latest',
    );

    fireEvent.click(screen.getByRole('button', { name: '复制升级命令' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('npm i -g agent-gear@latest'));
    expect(mockToastSuccess).toHaveBeenCalledWith('已复制升级命令');
  });

  it('T-LGV-WEB2 最新版本不可用 → 仅展示当前版本，不阻塞配置页', () => {
    mockControllers([
      makeController({
        type: 'local',
        agentGearVersion: { currentVersion: '2.23.0', latestVersion: null, upgradeAvailable: false },
      }),
    ]);

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);

    const card = screen.getByTestId('local-agent-gear-version');
    expect(card.textContent).toContain('当前版本 2.23.0');
    expect(card.textContent).not.toContain('· 最新版本');
    expect(screen.getByTestId('workspace-section')).toBeInTheDocument();
  });

  it('T-LIL-WEB1 本地 GitHub tab 仅 Issues 联动、无「GitHub 项目设置」入口', () => {
    mockControllers([makeController({ type: 'local', status: 'online' })]);

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
    fireEvent.click(screen.getByTestId('config-tab-github'));

    expect(screen.getByTestId('cloud-host-issues-linkage-section')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'GitHub 项目设置' })).toBeNull();
  });

  it('T-LIL-WEB3 云容器 GitHub tab 保持「项目设置 + Issues 联动」', () => {
    mockControllers([
      makeController({
        type: 'cloud',
        cloudHost: makeCloudHost({ status: 'RUNNING' }),
      }),
    ]);

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
    fireEvent.click(screen.getByTestId('config-tab-github'));

    expect(screen.getByRole('button', { name: 'GitHub 项目设置' })).toBeInTheDocument();
    expect(screen.getByTestId('cloud-host-issues-linkage-section')).toBeInTheDocument();
  });

  it('T-LRW-WEB2 本地新建工作区后自动检测模板并弹窗（同会话仅一次）', async () => {
    mockControllers([makeController({ type: 'local', status: 'online', version: '2.18.0' })]);
    mockClientQuery.mockResolvedValue({
      data: {
        repoWorkflowTemplates: [
          { fileName: 'dev.json', name: '开发流程', valid: true, errors: [], nodes: [] },
        ],
      },
    });

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);

    fireEvent.click(screen.getByText('mock-workspace-created'));
    await waitFor(() => expect(screen.getByTestId('repo-workflow-prompt-dialog')).toBeInTheDocument());
    expect(mockClientQuery).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('mock-workspace-created'));
    await waitFor(() => expect(mockClientQuery).toHaveBeenCalledTimes(1));
  });
});

describe('ControllerConfigPage 工作流并发页签（T-WFQ-CONFIG）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsMobile.mockReturnValue(false);
  });

  it('本地控制器展示「工作流并发」页签，默认不挂载，切换后按需渲染并发组件', () => {
    mockControllers([makeController({ id: 'ctrl-1', type: 'local' })]);

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);

    const tab = screen.getByTestId('config-tab-concurrency');
    expect(tab).toHaveTextContent('工作流并发');
    expect(screen.queryByTestId('controller-workflow-concurrency-section')).not.toBeInTheDocument();

    fireEvent.click(tab);
    const section = screen.getByTestId('controller-workflow-concurrency-section');
    expect(section).toHaveAttribute('data-controller-id', 'ctrl-1');
    expect(section).toHaveAttribute('data-controller-status', 'online');
  });

  it('云容器展示「工作流并发」页签并挂载并发组件', () => {
    mockControllers([
      makeController({
        id: 'ctrl-cloud',
        type: 'cloud',
        cloudHost: makeCloudHost({ controllerId: 'ctrl-cloud' }),
      }),
    ]);

    render(<ControllerConfigPage controllerId="ctrl-cloud" onBack={vi.fn()} />);

    fireEvent.click(screen.getByTestId('config-tab-concurrency'));
    const section = screen.getByTestId('controller-workflow-concurrency-section');
    expect(section).toHaveAttribute('data-controller-id', 'ctrl-cloud');
    expect(section).toHaveAttribute('data-controller-status', 'online');
  });

  it('其它控制器类型不展示「工作流并发」页签', () => {
    mockControllers([makeController({ id: 'ctrl-1', type: 'github' })]);

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);

    expect(screen.queryByTestId('config-tab-concurrency')).not.toBeInTheDocument();
  });
});

describe('ControllerConfigPage 并发页签透传控制器离线状态', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsMobile.mockReturnValue(false);
  });

  it('控制器离线时向并发设置组件传递 controllerStatus=offline', () => {
    mockControllers([
      makeController({ id: 'ctrl-1', type: 'local', status: 'offline' }),
    ]);

    render(<ControllerConfigPage controllerId="ctrl-1" onBack={vi.fn()} />);
    fireEvent.click(screen.getByTestId('config-tab-concurrency'));

    const section = screen.getByTestId('controller-workflow-concurrency-section');
    expect(section).toHaveAttribute('data-controller-id', 'ctrl-1');
    expect(section).toHaveAttribute('data-controller-status', 'offline');
  });
});
