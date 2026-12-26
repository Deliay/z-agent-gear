import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import SettingsPage from '../SettingsPage';
import { resolveSettingsCategory } from '@/lib/settings-categories';
import { IM_BINDING_REFRESH_EVENT } from '@/lib/im-events';

const mocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  setSearchParams: vi.fn(),
  navigate: vi.fn(),
  isMobile: false,
}));

const mockUseQuery = vi.fn();
const mockUseMutation = vi.fn();
const mockHomeOverview = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}));

vi.mock('@/stores/homeOverview', () => ({
  useHomeOverview: () => mockHomeOverview(),
}));

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => mocks.isMobile,
}));

vi.mock('react-router-dom', () => ({
  useSearchParams: () => [mocks.searchParams, mocks.setSearchParams],
  useNavigate: () => mocks.navigate,
}));

vi.mock('@/stores/auth', () => ({
  useAuth: () => ({ user: { name: 'tester' }, logout: vi.fn() }),
}));

vi.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: 'system', setTheme: vi.fn(), resolvedTheme: 'light' }),
}));

// 重的既有区块打桩，聚焦设置页装配
vi.mock('@/components/settings/ProviderSection', () => ({
  default: () => <div data-testid="stub-provider" />,
}));
vi.mock('@/components/settings/ModelSection', () => ({
  default: () => <div data-testid="stub-model" />,
}));
vi.mock('@/components/settings/ControllerListSection', () => ({
  default: () => <div data-testid="stub-controller" />,
}));
vi.mock('@/components/settings/GithubBindingSection', () => ({
  default: () => <div data-testid="stub-github" />,
}));
vi.mock('@/components/settings/GitSettingsSection', () => ({
  default: () => <div data-testid="stub-git" />,
}));
vi.mock('@/components/settings/WorkflowSection', () => ({
  default: () => <div data-testid="stub-workflow" />,
}));
vi.mock('@/components/settings/CloudStorageSection', () => ({
  default: () => <div data-testid="stub-storage" />,
}));
vi.mock('@/components/settings/ImIntegrationSection', () => ({
  default: () => <div data-testid="stub-im-integration" />,
}));
vi.mock('../ControllerConfigPage', () => ({ default: () => <div data-testid="stub-config-page" /> }));
vi.mock('../../components/MobileBackButton', () => ({ default: () => null }));
vi.mock('@/components/cloud-host/NewCloudHostDialog', () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="stub-new-cloud-host-dialog" /> : null,
}));

interface QueryMockOptions {
  storageEnabled?: boolean;
  cloudHostEnabled?: boolean;
  withHubData?: boolean;
}

function mockQueries(options: boolean | QueryMockOptions = false) {
  const storageEnabled = typeof options === 'boolean' ? options : (options.storageEnabled ?? false);
  const cloudHostEnabled = typeof options === 'boolean' ? false : (options.cloudHostEnabled ?? false);
  const withHubData = typeof options === 'boolean' ? false : (options.withHubData ?? false);
  mockUseQuery.mockImplementation((query: { definitions?: Array<{ name?: { value?: string } }> }) => {
    const operationName = query?.definitions?.[0]?.name?.value;
    if (operationName === 'SettingsOverview') {
      return {
        data: {
          settingsOverview: {
            cloudStorageCapabilities: { enabled: storageEnabled },
            providers: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }],
            models: Array.from({ length: 14 }, (_, i) => ({ id: `m${i}` })),
            mcpServers: withHubData
              ? ['mcp1', 'mcp2', 'mcp3'].map((id, index) => ({
                  id,
                  name: id,
                  transport: 'stdio',
                  source: 'manual',
                  enabled: index < 2,
                  systemAutoInjected: false,
                  command: null,
                  url: null,
                  hostname: null,
                  status: 'active',
                  tools: [],
                  lastHeartbeatAt: null,
                  createdAt: '2026-01-01T00:00:00Z',
                  updatedAt: '2026-01-01T00:00:00Z',
                }))
              : [],
            valutEntries: withHubData
              ? [
                  {
                    namespace: { name: 'manual', displayName: '手动', managed: false },
                    entries: ['v1', 'v2'].map((id) => ({
                      id,
                      namespace: 'manual',
                      namespaceDisplayName: '手动',
                      key: `KEY_${id}`,
                      editable: true,
                      deletable: true,
                      refs: [],
                      createdBy: 'tester',
                      createdAt: '2026-01-01T00:00:00Z',
                      updatedAt: '2026-01-01T00:00:00Z',
                    })),
                  },
                ]
              : [],
          },
        },
        loading: false,
      };
    }
    if (operationName === 'CloudHostCapabilities') {
      return {
        data: {
          cloudHostCapabilities: {
            enabled: cloudHostEnabled,
            supportedHarnesses: ['OPENCODE'],
          },
        },
        loading: false,
      };
    }
    if (operationName === 'CloudStorageCapabilities') {
      return { data: { cloudStorageCapabilities: { enabled: storageEnabled } }, loading: false };
    }
    if (operationName === 'GetMcpServers') return { data: { mcpServers: [] }, loading: false };
    if (operationName === 'GetValutEntries') return { data: { valutEntries: [] }, loading: false };
    if (operationName === 'GetValutManualOptions') return { data: { valutManualOptions: [] }, loading: false };
    if (operationName === 'GetCustomMcpServers') return { data: { customMcpServers: [] }, loading: false };
    return { data: undefined, loading: false };
  });
}

const rail = () => screen.getByRole('navigation', { name: '设置导航' });

describe('SettingsPage 9 分类主从工作室', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.searchParams = new URLSearchParams();
    mocks.isMobile = false;
    mockQueries();
    mockUseMutation.mockReturnValue([vi.fn(), { loading: false }]);
    mockHomeOverview.mockReturnValue({ data: null, loading: false, error: undefined, refetch: vi.fn() });
  });

  it('左侧分类轨固定 9 类（云存储未开通时 8 类可见），默认账号分类', () => {
    render(<SettingsPage />);
    const labels = within(rail()).getAllByRole('button').map((b) => b.textContent);
    expect(labels).toEqual([
      '账号与安全',
      'Git 与 GitHub',
      '模型与供应商',
      '控制器与云容器',
      'MCP 与自定义工具',
      '工作流编排',
      '通知',
      'IM 集成',
    ]);
    expect(screen.getByText('个人资料')).toBeInTheDocument();
    expect(screen.queryByTestId('stub-provider')).not.toBeInTheDocument();
  });

  it('云存储能力开通后显示云存储分类', () => {
    mockQueries(true);
    render(<SettingsPage />);
    expect(within(rail()).getByRole('button', { name: '云存储' })).toBeInTheDocument();
  });

  it('?category=im 与 ?section=im-section 渲染 IM 集成区块', () => {
    mocks.searchParams = new URLSearchParams('category=im');
    const { unmount } = render(<SettingsPage />);
    expect(screen.getByTestId('stub-im-integration')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'IM 集成' })).toBeInTheDocument();
    unmount();

    mocks.searchParams = new URLSearchParams('section=im-section');
    render(<SettingsPage />);
    expect(screen.getByTestId('stub-im-integration')).toBeInTheDocument();
  });

  it('点击分类仅渲染该分类并同步 ?category=', () => {
    render(<SettingsPage />);
    fireEvent.click(within(rail()).getByRole('button', { name: '模型与供应商' }));
    expect(mocks.setSearchParams).toHaveBeenCalledWith({ category: 'models' });
  });

  it('?category=models 渲染供应商与模型区块，且不渲染其它分类', () => {
    mocks.searchParams = new URLSearchParams('category=models');
    render(<SettingsPage />);
    expect(screen.getByTestId('stub-provider')).toBeInTheDocument();
    expect(screen.getByTestId('stub-model')).toBeInTheDocument();
    expect(screen.queryByText('个人资料')).not.toBeInTheDocument();
    expect(within(rail()).getByRole('button', { name: '模型与供应商' })).toHaveAttribute('data-active', 'true');
  });

  it('?category=mcp 渲染 MCP 管理、Valut、自定义 MCP', () => {
    mocks.searchParams = new URLSearchParams('category=mcp');
    render(<SettingsPage />);
    expect(screen.getByRole('heading', { name: 'MCP 管理' })).toBeInTheDocument();
    expect(screen.getByText('暂无已注册的 MCP 服务')).toBeInTheDocument();
    expect(screen.queryByText('MCP 代理')).not.toBeInTheDocument();
  });

  it('?category=git / controllers / workflows 分别渲染对应区块', () => {
    for (const [cat, testId] of [
      ['git', 'stub-github'],
      ['controllers', 'stub-controller'],
      ['workflows', 'stub-workflow'],
    ]) {
      mocks.searchParams = new URLSearchParams(`category=${cat}`);
      const { unmount } = render(<SettingsPage />);
      expect(screen.getByTestId(testId)).toBeInTheDocument();
      unmount();
    }
  });

  it('旧版 ?section= 深链映射到分类', () => {
    const map: Record<string, string> = {
      'harness-login': 'account',
      valut: 'mcp',
      github: 'git',
      providers: 'models',
      models: 'models',
      controllers: 'controllers',
      workflows: 'workflows',
      'cloud-storage': 'storage',
      notification: 'notifications',
      'im-section': 'im',
      'im-integration': 'im',
    };
    for (const [section, cat] of Object.entries(map)) {
      expect(resolveSettingsCategory(new URLSearchParams(`section=${section}`))).toBe(cat);
    }
    expect(resolveSettingsCategory(new URLSearchParams('category=git&section=valut'))).toBe('git');
    expect(resolveSettingsCategory(new URLSearchParams('category=bogus'))).toBe('account');
  });

  it('IM OAuth 回调成功：展示 IM 绑定成功提示、清理 imBind 参数并通知成员绑定刷新', () => {
    mocks.searchParams = new URLSearchParams('category=im&imBind=success');
    const refreshListener = vi.fn();
    window.addEventListener(IM_BINDING_REFRESH_EVENT, refreshListener);
    try {
      render(<SettingsPage />);
      expect(screen.getByRole('status')).toHaveTextContent('IM 账号绑定成功');
      const updated = mocks.setSearchParams.mock.calls[0]?.[0] as URLSearchParams;
      expect(updated).toBeInstanceOf(URLSearchParams);
      expect(updated.get('category')).toBe('im');
      expect(updated.has('imBind')).toBe(false);
      expect(updated.has('imError')).toBe(false);
      expect(mocks.setSearchParams).toHaveBeenCalledWith(updated, { replace: true });
      expect(refreshListener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(IM_BINDING_REFRESH_EVENT, refreshListener);
    }
  });

  it('IM OAuth 回调失败：imError 映射中文提示并清理 imBind/imError 参数', () => {
    mocks.searchParams = new URLSearchParams(
      'category=im&imBind=error&imError=IM_BINDING_CONFLICT',
    );
    render(<SettingsPage />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'IM 账号绑定失败：该 IM 账号已绑定其他用户',
    );
    const updated = mocks.setSearchParams.mock.calls[0]?.[0] as URLSearchParams;
    expect(updated.get('category')).toBe('im');
    expect(updated.has('imBind')).toBe(false);
    expect(updated.has('imError')).toBe(false);
  });

  it('?section=valut 自动落到 MCP 分类', () => {
    mocks.searchParams = new URLSearchParams('section=valut');
    render(<SettingsPage />);
    expect(screen.getByRole('heading', { name: 'MCP 管理' })).toBeInTheDocument();
  });

  it('SETTINGS_OVERVIEW 查询仅一次，且带 controllerId 时 skip、绝不轮询', () => {
    mocks.searchParams = new URLSearchParams('controllerId=c1');
    render(<SettingsPage />);
    expect(screen.getByTestId('stub-config-page')).toBeInTheDocument();
    const call = mockUseQuery.mock.calls.find(
      (c) => (c[0] as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value === 'SettingsOverview',
    );
    expect(call?.[1]).toMatchObject({ skip: true });
    expect(call?.[1]).not.toHaveProperty('pollInterval');
  });

  it('T-UIR-SET1 设置聚合永不轮询；移动端云存储折叠态不挂载区块，展开后挂载', () => {
    mockQueries({ storageEnabled: true });
    render(<SettingsPage />);
    const overviewCall = mockUseQuery.mock.calls.find(
      (c) => (c[0] as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value === 'SettingsOverview',
    );
    expect(overviewCall?.[1]).not.toHaveProperty('pollInterval');
    expect(overviewCall?.[1]).toMatchObject({ fetchPolicy: 'cache-and-network' });

    mocks.isMobile = true;
    mocks.searchParams = new URLSearchParams('category=storage');
    const { unmount } = render(<SettingsPage />);
    expect(screen.getByTestId('settings-mobile-guidance')).toBeInTheDocument();
    expect(screen.queryByTestId('stub-storage')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /仍要在此查看/ }));
    expect(screen.getByTestId('stub-storage')).toBeInTheDocument();
    unmount();
  });

  it('移动端：重型分类折叠为桌面端引导，可展开', () => {
    mocks.isMobile = true;
    mocks.searchParams = new URLSearchParams('category=models');
    render(<SettingsPage />);
    expect(screen.getByTestId('settings-mobile-guidance')).toBeInTheDocument();
    expect(screen.queryByTestId('stub-provider')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /仍要在此查看/ }));
    expect(screen.getByTestId('stub-provider')).toBeInTheDocument();
  });

  it('移动端：账号分类直接展示核心项（含外观主题切换）', () => {
    mocks.isMobile = true;
    render(<SettingsPage />);
    expect(screen.queryByTestId('settings-mobile-guidance')).not.toBeInTheDocument();
    expect(screen.getByText('个人资料')).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: '外观主题' })).toBeInTheDocument();
  });

  it('D-10：controllers 分类主视图标题旁展示 ACP Mesh 胶囊与长描述', () => {
    mocks.searchParams = new URLSearchParams('category=controllers');
    render(<SettingsPage />);

    expect(screen.getByRole('heading', { name: '控制器与云容器' })).toBeInTheDocument();
    expect(screen.getByText('ACP Mesh')).toBeInTheDocument();
    expect(
      screen.getByText('管理本地开发机控制器与云端隔离执行环境，为 Agent 协同提供双向加密的安全运行容器。'),
    ).toBeInTheDocument();
    // 不再污染左侧分类轨「设置中心」H1
    expect(within(rail()).queryByText('ACP Mesh')).toBeNull();
    expect(
      within(rail()).queryByText('管理本地开发机控制器与云端隔离执行环境，为 Agent 协同提供双向加密的安全运行容器。'),
    ).toBeNull();
  });

  it('D-10：仅 controllers 分类展示「+ 新建云容器」，能力开启时打开创建对话框', () => {
    mocks.searchParams = new URLSearchParams('category=controllers');
    mockQueries({ cloudHostEnabled: true });
    const { unmount } = render(<SettingsPage />);
    const entry = screen.getByRole('button', { name: '新建云容器' });
    expect(entry).toBeInTheDocument();
    fireEvent.click(entry);
    expect(screen.getByTestId('stub-new-cloud-host-dialog')).toBeInTheDocument();
    unmount();

    // controllers + 能力关闭：隐藏
    mockQueries({ cloudHostEnabled: false });
    const { unmount: unmountDisabled } = render(<SettingsPage />);
    expect(screen.queryByRole('button', { name: '新建云容器' })).not.toBeInTheDocument();
    unmountDisabled();

    // 非 controllers 分类：即使能力开启也不展示
    mocks.searchParams = new URLSearchParams('category=account');
    mockQueries({ cloudHostEnabled: true });
    render(<SettingsPage />);
    expect(screen.queryByRole('button', { name: '新建云容器' })).not.toBeInTheDocument();
  });

  it('D-10：仅 controllers 分类底部展示快捷枢纽双卡与安全声明条，卡片可切换分类', () => {
    mocks.searchParams = new URLSearchParams('category=controllers');
    mockQueries({ withHubData: true });
    const { unmount } = render(<SettingsPage />);

    expect(screen.getByText('关联合同与基础设施快捷枢纽')).toBeInTheDocument();
    expect(screen.getByText('LLM 供应商与模型')).toBeInTheDocument();
    expect(screen.getByText('MCP 服务与 Valut')).toBeInTheDocument();
    expect(screen.getByText(/3 个已配置供应商/)).toBeInTheDocument();
    expect(screen.getByText(/14 个可用模型/)).toBeInTheDocument();
    expect(screen.getByText(/2 个已启用 MCP/)).toBeInTheDocument();
    expect(
      screen.getByText(/所有运行在控制器上的自动化 Agent 代码执行均受 Human-in-the-Loop 策略限制与审计日志追踪。/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /LLM 供应商与模型/ }));
    expect(mocks.setSearchParams).toHaveBeenCalledWith({ category: 'models' });
    unmount();

    // 非 controllers 分类不得出现快捷枢纽/安全声明
    mocks.searchParams = new URLSearchParams('category=account');
    mockQueries({ withHubData: true });
    render(<SettingsPage />);
    expect(screen.queryByTestId('settings-quick-hub')).not.toBeInTheDocument();
    expect(screen.queryByText('关联合同与基础设施快捷枢纽')).not.toBeInTheDocument();
    expect(
      screen.queryByText(/所有运行在控制器上的自动化 Agent 代码执行均受 Human-in-the-Loop 策略限制与审计日志追踪。/),
    ).not.toBeInTheDocument();
  });
});
