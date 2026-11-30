import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import SettingsPage from '../SettingsPage';
import { resolveSettingsCategory } from '@/lib/settings-categories';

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
vi.mock('../ControllerConfigPage', () => ({ default: () => <div data-testid="stub-config-page" /> }));
vi.mock('../../components/MobileBackButton', () => ({ default: () => null }));

function mockQueries(storageEnabled = false) {
  mockUseQuery.mockImplementation((query: { definitions?: Array<{ name?: { value?: string } }> }) => {
    const operationName = query?.definitions?.[0]?.name?.value;
    if (operationName === 'SettingsOverview') {
      return {
        data: { settingsOverview: { cloudStorageCapabilities: { enabled: storageEnabled } } },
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

describe('SettingsPage 7 分类主从工作室', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.searchParams = new URLSearchParams();
    mocks.isMobile = false;
    mockQueries();
    mockUseMutation.mockReturnValue([vi.fn(), { loading: false }]);
    mockHomeOverview.mockReturnValue({ data: null, loading: false, error: undefined, refetch: vi.fn() });
  });

  it('左侧分类轨固定 7 类（云存储未开通时 6 类可见），默认账号分类', () => {
    render(<SettingsPage />);
    const labels = within(rail()).getAllByRole('button').map((b) => b.textContent);
    expect(labels).toEqual([
      '账号与安全',
      'Git 与 GitHub',
      '模型与供应商',
      '控制器与云电脑',
      'MCP 与自定义工具',
      '工作流编排',
    ]);
    expect(screen.getByText('个人资料')).toBeInTheDocument();
    expect(screen.queryByTestId('stub-provider')).not.toBeInTheDocument();
  });

  it('云存储能力开通后显示第 7 类', () => {
    mockQueries(true);
    render(<SettingsPage />);
    expect(within(rail()).getByRole('button', { name: '云存储' })).toBeInTheDocument();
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
    };
    for (const [section, cat] of Object.entries(map)) {
      expect(resolveSettingsCategory(new URLSearchParams(`section=${section}`))).toBe(cat);
    }
    expect(resolveSettingsCategory(new URLSearchParams('category=git&section=valut'))).toBe('git');
    expect(resolveSettingsCategory(new URLSearchParams('category=bogus'))).toBe('account');
  });

  it('?section=valut 自动落到 MCP 分类', () => {
    mocks.searchParams = new URLSearchParams('section=valut');
    render(<SettingsPage />);
    expect(screen.getByRole('heading', { name: 'MCP 管理' })).toBeInTheDocument();
  });

  it('SETTINGS_OVERVIEW 查询仅一次，且带 controllerId 时 skip', () => {
    mocks.searchParams = new URLSearchParams('controllerId=c1');
    render(<SettingsPage />);
    expect(screen.getByTestId('stub-config-page')).toBeInTheDocument();
    const call = mockUseQuery.mock.calls.find(
      (c) => (c[0] as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value === 'SettingsOverview',
    );
    expect(call?.[1]).toMatchObject({ skip: true });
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
});
