import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import SettingsPage from '../SettingsPage';

const mocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
  setSearchParams: vi.fn(),
  navigate: vi.fn(),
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

vi.mock('react-router-dom', () => ({
  useSearchParams: () => [mocks.searchParams, mocks.setSearchParams],
  useNavigate: () => mocks.navigate,
}));

vi.mock('@/stores/auth', () => ({
  useAuth: () => ({ user: { name: 'tester' }, logout: vi.fn() }),
}));

// 重的既有区块打桩，聚焦设置页装配（D5 代理入口移除 + 新增两区块）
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
vi.mock('../ControllerConfigPage', () => ({ default: () => null }));
vi.mock('../../components/MobileBackButton', () => ({ default: () => null }));

function mockQueries() {
  mockUseQuery.mockImplementation((query: { definitions?: Array<{ name?: { value?: string } }> }) => {
    const operationName = query?.definitions?.[0]?.name?.value;
    if (operationName === 'CloudStorageCapabilities') {
      return { data: { cloudStorageCapabilities: { enabled: false } }, loading: false };
    }
    if (operationName === 'GetMcpServers') {
      return { data: { mcpServers: [] }, loading: false };
    }
    if (operationName === 'GetValutEntries') {
      return { data: { valutEntries: [] }, loading: false };
    }
    if (operationName === 'GetValutManualOptions') {
      return { data: { valutManualOptions: [] }, loading: false };
    }
    if (operationName === 'GetCustomMcpServers') {
      return { data: { customMcpServers: [] }, loading: false };
    }
    return { data: undefined, loading: false };
  });
}

describe('SettingsPage（D5 代理入口移除 / 新增 Valut 与自定义 MCP）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.searchParams = new URLSearchParams();
    mockQueries();
    mockUseMutation.mockReturnValue([vi.fn(), { loading: false }]);
    mockHomeOverview.mockReturnValue({ data: null, loading: false, error: undefined, refetch: vi.fn() });
  });

  it('T-WEB3：「MCP 代理」三处入口全部消失，区块标题改为「MCP 管理」', () => {
    render(<SettingsPage />);

    // 1) 区块标题；2) NAV 组 label；3) Proxy Key 区块（组件已删除）
    expect(screen.queryByText('MCP 代理')).not.toBeInTheDocument();
    expect(screen.queryByText(/MCP proxy key/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/使用 MCP 代理密钥注册/)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'MCP 管理' })).toBeInTheDocument();
    // MCP 目录空态为中性文案（D5）
    expect(screen.getByText('暂无已注册的 MCP 服务')).toBeInTheDocument();
  });

  it('T-WEB3：NAV 组名为「MCP」，组内含「MCP 管理」「Valut」「自定义 MCP」', () => {
    render(<SettingsPage />);

    expect(screen.getByText('MCP')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'MCP 管理' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Valut' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: '自定义 MCP' }).length).toBeGreaterThan(0);
  });

  it('T-WEB3：Valut 与自定义 MCP 区块紧随 #mcp-section 挂载', () => {
    render(<SettingsPage />);

    const mcp = document.getElementById('mcp-section');
    const valut = document.getElementById('valut-section');
    const custom = document.getElementById('custom-mcp-section');
    expect(mcp).toBeTruthy();
    expect(valut).toBeTruthy();
    expect(custom).toBeTruthy();
    expect(screen.getByTestId('valut-section')).toBeInTheDocument();
    expect(screen.getByTestId('custom-mcp-section')).toBeInTheDocument();

    // 顺序：mcp → valut → custom-mcp
    const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;
    expect((mcp as HTMLElement).compareDocumentPosition(valut as Node) & FOLLOWING).toBeTruthy();
    expect((valut as HTMLElement).compareDocumentPosition(custom as Node) & FOLLOWING).toBeTruthy();
    expect((mcp as HTMLElement).compareDocumentPosition(custom as Node) & FOLLOWING).toBeTruthy();
  });

  it('T-OBO-WEB1：?bind=success → 提示绑定成功并清理 URL 参数', () => {
    mocks.searchParams = new URLSearchParams('bind=success&section=valut');
    render(<SettingsPage />);

    expect(screen.getByRole('status').textContent).toContain('第三方登录绑定成功');
    expect(mocks.setSearchParams).toHaveBeenCalled();
    const next = mocks.setSearchParams.mock.calls[0][0] as URLSearchParams;
    expect(next.get('bind')).toBeNull();
    expect(next.get('section')).toBe('valut');
  });

  it('T-OBO-WEB1：?bind=error&error=... → 映射错误码并清理参数', () => {
    mocks.searchParams = new URLSearchParams('bind=error&error=invalid_bind_ticket');
    render(<SettingsPage />);

    expect(screen.getByRole('alert').textContent).toContain('绑定已过期，请重新发起');
    const next = mocks.setSearchParams.mock.calls[0][0] as URLSearchParams;
    expect(next.get('bind')).toBeNull();
    expect(next.get('error')).toBeNull();
  });

  it('T-OBO-WEB1：帐号区块挂载第三方登录绑定区块（无配置时区块自隐藏）', () => {
    render(<SettingsPage />);
    expect(document.getElementById('account-section')).toBeTruthy();
    // 无 provider/绑定数据时区块不渲染（PRD：未配置第三方登录时设置页与升级前一致）
    expect(screen.queryByTestId('external-login-binding-section')).toBeNull();
  });

  it('T-SET-NAV: 200px 分组导航 + 分组标题 + data-active 激活高亮 + 可见 H1', () => {
    render(<SettingsPage />);

    const nav = screen.getByRole('navigation', { name: '设置导航' });
    expect(nav.parentElement?.className).toContain('md:grid-cols-[200px_1fr]');
    expect(nav.querySelector('h1')).toHaveTextContent('设置');

    // 分组标题（含单项分组）
    for (const label of ['帐号', 'Git', '模型设置', '本地控制器', 'MCP', '工作流']) {
      expect(within(nav).getByText(label, { selector: 'div' })).toBeInTheDocument();
    }

    const modelButtons = within(nav).getAllByRole('button', { name: '可用模型' });
    fireEvent.click(modelButtons[0]);
    expect(modelButtons[0]).toHaveAttribute('data-active', 'true');
    expect(within(nav).getByRole('button', { name: '帐号' })).not.toHaveAttribute('data-active', 'true');
  });

  it('T-UIUX-SET1：设置中心左侧导航支持激活态高亮切换与滚动联动（scroll-spy）', () => {
    render(<SettingsPage />);
    const nav = screen.getByRole('navigation', { name: '设置导航' });
    const modelBtn = within(nav).getByRole('button', { name: '可用模型' });
    fireEvent.click(modelBtn);
    expect(modelBtn).toHaveAttribute('data-active', 'true');

    // 模拟滚动到 #mcp-section 区域，导航高亮应同步切换
    const scrollContainer = screen.getByTestId('settings-scroll-container');
    vi.spyOn(scrollContainer, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 800, left: 0, right: 800, width: 800, height: 800, x: 0, y: 0, toJSON: () => ({}),
    });
    const mcpSection = document.getElementById('mcp-section')!;
    vi.spyOn(mcpSection, 'getBoundingClientRect').mockReturnValue({
      top: 40, bottom: 400, left: 0, right: 800, width: 800, height: 360, x: 0, y: 40, toJSON: () => ({}),
    });
    for (const belowId of ['valut-section', 'custom-mcp-section', 'custom-tool-section', 'workflow-section']) {
      const el = document.getElementById(belowId);
      if (el) {
        vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
          top: 500, bottom: 900, left: 0, right: 800, width: 800, height: 400, x: 0, y: 500, toJSON: () => ({}),
        });
      }
    }

    fireEvent.scroll(scrollContainer);
    expect(within(nav).getByRole('button', { name: 'MCP 管理' })).toHaveAttribute('data-active', 'true');
  });

  it('T-SET-NAV-ORDER：Harness 登录入口按 DOM 顺序插入，滚动联动不错位', () => {
    mockHomeOverview.mockReturnValue({
      data: {
        controllers: [
          {
            id: 'ctrl-kimi',
            name: '本机控制器',
            hostname: 'host',
            type: 'local',
            status: 'online',
            keyId: 'k1',
            version: '2.26.0',
            lastHeartbeatAt: null,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
            defaultMcp: null,
            cloudHost: null,
            agentGearVersion: null,
          },
        ],
      },
      loading: false,
      error: undefined,
      refetch: vi.fn(),
    });
    render(<SettingsPage />);
    const nav = screen.getByRole('navigation', { name: '设置导航' });

    // 导航顺序与 DOM 区块顺序一致：Harness 登录紧随「帐号」、在「GitHub 绑定」之前
    const labels = within(nav)
      .getAllByRole('button')
      .map((button) => button.textContent ?? '');
    expect(labels.indexOf('Harness 登录')).toBe(labels.indexOf('帐号') + 1);
    expect(labels.indexOf('Harness 登录')).toBeLessThan(labels.indexOf('GitHub 绑定'));

    // 滚动到 #mcp-section 时高亮 MCP 管理，而不是位置在上方的 Harness 登录
    const scrollContainer = screen.getByTestId('settings-scroll-container');
    vi.spyOn(scrollContainer, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 800, left: 0, right: 800, width: 800, height: 800, x: 0, y: 0, toJSON: () => ({}),
    });
    const sectionTops: Record<string, number> = {
      'account-section': -600,
      'harness-login-section': -400,
      'github-section': -300,
      'git-section': -250,
      'provider-section': -200,
      'model-section': -150,
      'controller-section': -100,
      'mcp-section': 40,
      'valut-section': 500,
      'custom-mcp-section': 600,
      'custom-tool-section': 700,
      'workflow-section': 800,
    };
    for (const [id, top] of Object.entries(sectionTops)) {
      const el = document.getElementById(id);
      if (!el) continue;
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        top, bottom: top + 300, left: 0, right: 800, width: 800, height: 300, x: 0, y: top, toJSON: () => ({}),
      });
    }
    fireEvent.scroll(scrollContainer);
    expect(within(nav).getByRole('button', { name: 'MCP 管理' })).toHaveAttribute('data-active', 'true');
    expect(within(nav).getByRole('button', { name: 'Harness 登录' })).not.toHaveAttribute('data-active', 'true');
  });
});
