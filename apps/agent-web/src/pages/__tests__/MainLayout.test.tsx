import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import MainLayout from '../MainLayout';
import { HOME_OVERVIEW } from '../../graphql/home';
import { persistWorkspaceId, readPersistedWorkspaceId, resetWorkspaceStore } from '../../stores/workspace';
import { readRecentVisits } from '../../lib/quick-jump-recents';
import { subscribeSessionReviewRefresh } from '../../components/sidebar/review-refresh';
import { subscribeUserEvent } from '../../lib/user-event-bus';

const mockUseQuery = vi.fn();
const mockRefetch = vi.fn();
const mockNavigate = vi.fn();

const { sseOptions, sseCallCount, mockToast, mockOpenHarnessLogin } = vi.hoisted(() => ({
  sseOptions: {} as {
    enabled?: boolean;
    onHarnessLoginRequired?: (data: unknown) => void;
    onHarnessLoginResolved?: (data: unknown) => void;
    onConnectionChange?: (state: 'open' | 'closed') => void;
    onSessionReview?: (data: unknown) => void;
    onSessionInteraction?: (data: unknown) => void;
  },
  sseCallCount: { value: 0 },
  mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
  mockOpenHarnessLogin: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: mockToast }));

vi.mock('../../hooks/useUserEventStream', () => ({
  useUserEventStream: (options: typeof sseOptions) => {
    sseCallCount.value += 1;
    Object.assign(sseOptions, options);
  },
}));

const { presenceOptions } = vi.hoisted(() => ({
  presenceOptions: {} as { connected?: boolean; enabled?: boolean },
}));

vi.mock('../../hooks/useNotificationPresence', () => ({
  useNotificationPresence: (options: typeof presenceOptions) => {
    Object.assign(presenceOptions, options);
  },
}));

vi.mock('../../stores/harnessLoginDialog', () => ({
  openHarnessLoginDialog: mockOpenHarnessLogin,
  resolveHarnessLoginDialog: vi.fn(() => true),
}));

vi.mock('../../components/harness/HarnessLoginDialog', () => ({
  HarnessLoginDialog: () => <div data-testid="harness-login-dialog" />,
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useApolloClient: () => ({ resetStore: vi.fn() }),
}));

const { mockPathname } = vi.hoisted(() => ({ mockPathname: { value: '/' } }));

vi.mock('react-router-dom', () => ({
  Outlet: () => <div data-testid="outlet" />,
  NavLink: ({ children, to }: { children: React.ReactNode; to: string }) => <a href={to}>{children}</a>,
  useLocation: () => ({ pathname: mockPathname.value }),
  useNavigate: () => mockNavigate,
}));

vi.mock('../../stores/auth', () => ({
  useAuth: () => ({ user: { id: 'user-1', name: 'tester' }, loading: false }),
}));

const { mockIsMobile } = vi.hoisted(() => ({ mockIsMobile: { value: false } }));

vi.mock('../../hooks/useIsMobile', () => ({
  useIsMobile: () => mockIsMobile.value,
}));

const sidebarProps = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));
vi.mock('../../components/Sidebar', () => ({
  default: (props: Record<string, unknown>) => {
    sidebarProps.value = props;
    return <div data-testid="sidebar" />;
  },
}));

vi.mock('../../components/ThemeToggle', () => ({
  default: () => <div data-testid="theme-toggle" />,
}));

vi.mock('../../components/TodoListPanel', () => ({
  TodoListPanel: () => <div data-testid="todo-list-panel" />,
}));

const homeData = {
  homeOverview: {
    controllers: [],
    sessions: [],
    sessionTotalCount: 0,
    workspaces: [],
    workflowInstances: [],
    todos: [],
    unreadTodoCount: 0,
  },
};

function homeWithCloudHost(
  status: 'STARTING' | 'RUNNING' | 'STOPPING' | 'STOPPED' | 'FAILED',
  defaultSessionId: string | null,
) {
  return {
    homeOverview: {
      controllers: [
        {
          id: 'ctrl-cloud',
          name: '云容器 A',
          hostname: 'cloud-host-1',
          type: 'cloud',
          status: 'online',
          keyId: 'key-1',
          version: '1.0.0',
          lastHeartbeatAt: null,
          createdAt: '',
          updatedAt: '',
          gateways: { gateways: [], total: 0, limit: 0 },
          cloudHost: {
            id: 'host-1',
            name: '云容器 A',
            controllerId: 'ctrl-cloud',
            status,
            harnessTypes: ['OPENCODE'],
            defaultSessionId,
            activeSessionCount: 0,
            failureReason: null,
            deletedAt: null,
          },
        },
      ],
      sessions: [],
      sessionTotalCount: 0,
      workspaces: [],
      workflowInstances: [],
      todos: [],
      unreadTodoCount: 0,
    },
  };
}

describe('MainLayout 首页聚合查询', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockIsMobile.value = false;
    mockPathname.value = '/';
  });

  it('P1 持久化工作区失效时错误页仍执行清理并 refetch（不死锁）', () => {
    persistWorkspaceId('user-1', 'ws-deleted');
    mockUseQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: new Error('workspace not found'),
      refetch: mockRefetch,
    });

    render(<MainLayout />);

    expect(screen.getByText('首页数据加载失败')).toBeInTheDocument();
    expect(screen.getByRole('alert').className).toContain('h-app-viewport');
    expect(screen.getByRole('alert').className).toContain('min-h-app-viewport');
    // 错误页也挂载同步桥：清理非法持久化选择并立即重取
    expect(readPersistedWorkspaceId('user-1')).toBeNull();
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('T-UI4-RES6 桌面端挂载侧边栏拖拽热区，宽度走 CSS 变量（默认 17.5rem/280px）', () => {
    mockUseQuery.mockReturnValue({ data: homeData, loading: false, error: undefined, refetch: mockRefetch });
    const { container } = render(<MainLayout />);

    expect(screen.getByTestId('sidebar-resizer')).toBeInTheDocument();
    const grid = container.querySelector('.grid') as HTMLElement;
    expect(grid.className).toContain('var(--sidebar-width,17.5rem)_minmax(0,1fr)');
    expect(grid.className).toContain('h-app-viewport');
    expect(grid.className).toContain('min-h-0');
    expect(grid.style.getPropertyValue('--sidebar-width')).toBe('280px');
    expect(document.documentElement.classList.contains('app-shell-scroll-locked')).toBe(true);
  });

  it('T-UIUX-SHELL1 / T-SIDEBAR-3: 桌面端挂载三层工作区外壳 ActivityRail，支持一键收起/展开二级列表栏、Ctrl/Cmd+B 快捷键与折叠态持久化', () => {
    mockUseQuery.mockReturnValue({ data: homeData, loading: false, error: undefined, refetch: mockRefetch });
    render(<MainLayout />);

    expect(screen.getByTestId('activity-rail')).toBeInTheDocument();
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();

    // 点击一级导航轨的折叠按钮收起二级列表栏并持久化
    fireEvent.click(screen.getByTestId('rail-toggle-sidebar'));
    expect(screen.queryByTestId('sidebar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sidebar-resizer')).not.toBeInTheDocument();
    expect(localStorage.getItem('sidebar-collapsed')).toBe('1');

    // Ctrl+B 快捷键重新展开二级列表栏并更新持久化
    fireEvent.keyDown(window, { key: 'b', ctrlKey: true });
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();
    expect(localStorage.getItem('sidebar-collapsed')).toBe('0');

    // 收起后点击任意领域图标自动展开列表栏
    fireEvent.click(screen.getByTestId('rail-toggle-sidebar'));
    expect(screen.queryByTestId('sidebar')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('rail-item-workflows'));
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();
    expect(localStorage.getItem('sidebar-active-domain')).toBe('workflows');
  });

  it('T-UI4-RES7 移动端不渲染拖拽热区，/ 渲染 HomePage，底部仅有 4 Tab 且详情页隐藏底栏', () => {
    mockIsMobile.value = true;
    mockPathname.value = '/';
    mockUseQuery.mockReturnValue({ data: homeData, loading: false, error: undefined, refetch: mockRefetch });
    const { rerender } = render(<MainLayout />);

    expect(screen.queryByTestId('sidebar-resizer')).not.toBeInTheDocument();
    // / 在移动端渲染 Outlet（HomePage），不再被 Sidebar 拦截
    expect(screen.getByTestId('outlet')).toBeInTheDocument();
    expect(screen.queryByTestId('sidebar')).not.toBeInTheDocument();
    expect(document.getElementById('main-content')).toBeInTheDocument();

    // 移动端唯一 4-Tab 底部导航：概览 / 会话 / 工作流 / 设置
    const bottomNav = screen.getByTestId('mobile-bottom-nav');
    expect(bottomNav.className).toContain('min-h-14');
    expect(bottomNav.className).toContain('pb-[env(safe-area-inset-bottom)]');
    expect(document.querySelector('.app-viewport-frame')).not.toBeNull();
    expect(bottomNav).toHaveTextContent('概览');
    expect(bottomNav).toHaveTextContent('会话');
    expect(bottomNav).toHaveTextContent('工作流');
    expect(bottomNav).toHaveTextContent('设置');
    expect(bottomNav).not.toHaveTextContent('费用');
    expect(bottomNav.querySelectorAll('svg').length).toBe(4);

    fireEvent.click(screen.getByTestId('mobile-nav-workflows'));
    expect(localStorage.getItem('sidebar-active-domain')).toBe('workflows');
    expect(mockNavigate).toHaveBeenCalledWith('/workflows');

    // /sessions 在移动端渲染 Sidebar 列表视图且保留底栏
    mockPathname.value = '/sessions';
    rerender(<MainLayout />);
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-bottom-nav')).toBeInTheDocument();

    // /sessions/:id 对话详情页自动隐藏底部导航栏
    mockPathname.value = '/sessions/s1';
    rerender(<MainLayout />);
    expect(screen.getByTestId('outlet')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-bottom-nav')).not.toBeInTheDocument();
  });

  it('桌面端 <main> 挂载 id="main-content" 供 Skip Link 跳转', () => {
    mockUseQuery.mockReturnValue({ data: homeData, loading: false, error: undefined, refetch: mockRefetch });
    render(<MainLayout />);
    const main = document.querySelector('main#main-content');
    expect(main).toBeInTheDocument();
  });

  it('仅挂载一次 HOME_OVERVIEW 查询且 pollInterval 为 15000（T-F1）', () => {
    mockUseQuery.mockReturnValue({ data: homeData, loading: false, error: undefined, refetch: mockRefetch });

    render(<MainLayout />);

    // 工作区上下文查询（myWorkspaces/myTenants）与 HOME_OVERVIEW 各一次
    expect(mockUseQuery).toHaveBeenCalledWith(HOME_OVERVIEW, { pollInterval: 15000 });
    const homeCalls = mockUseQuery.mock.calls.filter(([query]) => query === HOME_OVERVIEW);
    expect(homeCalls).toHaveLength(1);
  });

  it('轮询期间 loading=true 但已有数据时不卸载子页面（T-F2）', () => {
    mockUseQuery.mockReturnValue({ data: homeData, loading: true, error: undefined, refetch: mockRefetch });

    render(<MainLayout />);

    // 子页面仍在渲染，未替换成整页 spinner
    expect(screen.getByTestId('outlet')).toBeInTheDocument();
    expect(screen.getByTestId('sidebar')).toBeInTheDocument();
    expect(screen.queryByLabelText('加载中…')).toBeNull();
  });

  it('整体加载失败展示错误与重试入口，重试发起一次请求（T-F3）', () => {
    mockUseQuery.mockReturnValue({ data: undefined, loading: false, error: new Error('网络错误'), refetch: mockRefetch });

    render(<MainLayout />);

    expect(screen.getByText('首页数据加载失败')).toBeInTheDocument();
    fireEvent.click(screen.getByText('重试'));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('全局挂载登录引导弹窗且启用用户级 SSE', () => {
    mockUseQuery.mockReturnValue({ data: homeData, loading: false, error: undefined, refetch: mockRefetch });

    render(<MainLayout />);

    expect(screen.getByTestId('harness-login-dialog')).toBeInTheDocument();
    expect(sseOptions.enabled).toBe(true);
    expect(typeof sseOptions.onHarnessLoginRequired).toBe('function');
    expect(typeof sseOptions.onHarnessLoginResolved).toBe('function');
    expect(typeof sseOptions.onConnectionChange).toBe('function');
    expect(presenceOptions.enabled).toBe(true);
    expect(presenceOptions.connected).toBe(false);
  });

  it('SSE 连接态驱动在线活跃心跳（open → connected=true，closed → false）', () => {
    mockUseQuery.mockReturnValue({ data: homeData, loading: false, error: undefined, refetch: mockRefetch });
    render(<MainLayout />);

    act(() => sseOptions.onConnectionChange?.('open'));
    expect(presenceOptions.connected).toBe(true);

    act(() => sseOptions.onConnectionChange?.('closed'));
    expect(presenceOptions.connected).toBe(false);
  });

  it('SSE required 打开单例弹窗；resolved 关闭并 toast', () => {
    mockUseQuery.mockReturnValue({ data: homeData, loading: false, error: undefined, refetch: mockRefetch });
    render(<MainLayout />);

    const request = {
      requestId: 'hl-1',
      controllerId: 'ctrl-1',
      serverType: 'kimi_code',
      trigger: 'probe-options',
      url: 'https://www.kimi.com/code/authorize_device?user_code=4CQ4-0XIG',
      userCode: '4CQ4-0XIG',
      expiresAt: '2026-10-25T12:30:00.000Z',
    };
    sseOptions.onHarnessLoginRequired?.(request);
    expect(mockOpenHarnessLogin).toHaveBeenCalledWith(request);

    sseOptions.onHarnessLoginResolved?.({ requestId: 'hl-1', result: 'succeeded' });
    expect(mockToast.success).toHaveBeenCalledWith('Kimi Code 已登录');

    sseOptions.onHarnessLoginResolved?.({ requestId: 'hl-1', result: 'cancelled' });
    expect(mockToast.info).toHaveBeenCalledWith('Kimi Code 未登录');

    sseOptions.onHarnessLoginResolved?.({ requestId: 'hl-1', result: 'expired' });
    expect(mockToast.info).toHaveBeenCalledWith('登录未完成，可重试');

    sseOptions.onHarnessLoginResolved?.({ requestId: 'hl-1', result: 'failed', error: 'boom' });
    expect(mockToast.error).toHaveBeenCalledWith('boom');
  });

  describe('D-2 默认会话就绪后自动进入', () => {
    it('STARTING→RUNNING 且 defaultSessionId 非空时导航一次', () => {
      mockUseQuery.mockReturnValue({
        data: homeWithCloudHost('STARTING', null),
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      });

      const { rerender } = render(<MainLayout />);
      expect(mockNavigate).not.toHaveBeenCalled();

      mockUseQuery.mockReturnValue({
        data: homeWithCloudHost('RUNNING', 'sess-default-1'),
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      });
      rerender(<MainLayout />);

      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith('/sessions/sess-default-1');
    });

    it('后续轮询保持 RUNNING 时不重复导航', () => {
      mockUseQuery.mockReturnValue({
        data: homeWithCloudHost('STARTING', null),
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      });

      const { rerender } = render(<MainLayout />);

      mockUseQuery.mockReturnValue({
        data: homeWithCloudHost('RUNNING', 'sess-default-1'),
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      });
      rerender(<MainLayout />);

      mockUseQuery.mockReturnValue({
        data: homeWithCloudHost('RUNNING', 'sess-default-1'),
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      });
      rerender(<MainLayout />);

      expect(mockNavigate).toHaveBeenCalledTimes(1);
    });

    it('R2-5: STARTING→RUNNING(无 session)→RUNNING(有 session) 仍补跳一次', () => {
      mockUseQuery.mockReturnValue({
        data: homeWithCloudHost('STARTING', null),
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      });

      const { rerender } = render(<MainLayout />);

      mockUseQuery.mockReturnValue({
        data: homeWithCloudHost('RUNNING', null),
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      });
      rerender(<MainLayout />);
      expect(mockNavigate).not.toHaveBeenCalled();

      mockUseQuery.mockReturnValue({
        data: homeWithCloudHost('RUNNING', 'sess-late'),
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      });
      rerender(<MainLayout />);

      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith('/sessions/sess-late');
    });

    it('首次加载即为 RUNNING 的旧主机不强制跳转', () => {
      mockUseQuery.mockReturnValue({
        data: homeWithCloudHost('RUNNING', 'sess-old'),
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      });

      render(<MainLayout />);

      expect(mockNavigate).not.toHaveBeenCalled();
    });

    it('STARTING→RUNNING 但 defaultSessionId 为空时不导航', () => {
      mockUseQuery.mockReturnValue({
        data: homeWithCloudHost('STARTING', null),
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      });

      const { rerender } = render(<MainLayout />);

      mockUseQuery.mockReturnValue({
        data: homeWithCloudHost('RUNNING', null),
        loading: false,
        error: undefined,
        refetch: mockRefetch,
      });
      rerender(<MainLayout />);

      expect(mockNavigate).not.toHaveBeenCalled();
    });
  });
});

describe('MainLayout · 用户级 SSE 收口（T-RXP-WEB17）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mockIsMobile.value = false;
    mockPathname.value = '/';
    sseCallCount.value = 0;
    mockUseQuery.mockReturnValue({
      data: homeData,
      loading: false,
      error: undefined,
      refetch: mockRefetch,
    });
  });

  it('仅调用一次 useUserEventStream；review 事件广播 + refetch；interaction 事件广播', () => {
    const reviewEvents: unknown[] = [];
    const interactionEvents: unknown[] = [];
    const unsubReview = subscribeSessionReviewRefresh((payload) => reviewEvents.push(payload));
    const unsubInteraction = subscribeUserEvent('session-interaction', (payload) => interactionEvents.push(payload));

    render(<MainLayout />);
    expect(sseCallCount.value).toBe(1);
    expect(typeof sseOptions.onSessionReview).toBe('function');
    expect(typeof sseOptions.onSessionInteraction).toBe('function');

    act(() => {
      sseOptions.onSessionReview?.({
        review: {
          id: 'rev-1',
          sessionId: 'sess-1',
          status: 'PENDING',
          files: ['src/a.ts'],
          summary: '背景',
        },
      });
    });
    expect(mockRefetch).toHaveBeenCalled();
    expect(reviewEvents[0]).toMatchObject({
      reviewId: 'rev-1',
      sessionId: 'sess-1',
      status: 'PENDING',
      files: ['src/a.ts'],
      summary: '背景',
    });

    act(() => {
      sseOptions.onSessionInteraction?.({
        sessionId: 'sess-1',
        interactionId: 'req-1',
        kind: 'PERMISSION',
        status: 'PENDING',
      });
    });
    expect(interactionEvents[0]).toMatchObject({ sessionId: 'sess-1', interactionId: 'req-1' });

    // 缺 review 载荷不抛错，仍广播兜底刷新
    reviewEvents.length = 0;
    expect(() => act(() => sseOptions.onSessionReview?.({}))).not.toThrow();
    expect(reviewEvents).toHaveLength(1);

    unsubReview();
    unsubInteraction();
  });

  it('移动端 /bots 展示 Bot 列表（Sidebar activeDomain=bots）且保留四项底部导航，可进入对话页', () => {
    mockIsMobile.value = true;
    mockPathname.value = '/bots';
    sidebarProps.value = null;
    mockUseQuery.mockReturnValue({ data: homeData, loading: false, error: undefined, refetch: mockRefetch });
    const { rerender } = render(<MainLayout />);

    expect(screen.getByTestId('mobile-bots-list-route')).toBeInTheDocument();
    expect(sidebarProps.value).toMatchObject({ mobile: true, activeDomain: 'bots' });
    const bottomNav = screen.getByTestId('mobile-bottom-nav');
    expect(bottomNav.querySelectorAll('svg').length).toBe(4);
    expect(screen.getByTestId('mobile-nav-sessions')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('mobile-nav-home')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-nav-workflows')).toBeInTheDocument();
    expect(screen.getByTestId('mobile-nav-settings')).toBeInTheDocument();

    mockPathname.value = '/bots/bot-1/chat';
    rerender(<MainLayout />);
    expect(screen.getByTestId('outlet')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-bottom-nav')).not.toBeInTheDocument();
  });

  it('SSE interaction 事件触发 HOME_OVERVIEW refetch 并广播 needs-you-invalidate', () => {
    mockUseQuery.mockReturnValue({ data: homeData, loading: false, error: undefined, refetch: mockRefetch });
    const invalidations: unknown[] = [];
    const unsubscribe = subscribeUserEvent('needs-you-invalidate', (payload) => invalidations.push(payload));
    render(<MainLayout />);
    mockRefetch.mockClear();
    act(() => {
      sseOptions.onSessionInteraction?.({
        sessionId: 'sess-1',
        interactionId: 'req-1',
        kind: 'PERMISSION',
        status: 'PENDING',
      });
    });
    expect(mockRefetch).toHaveBeenCalledTimes(1);
    expect(invalidations).toContainEqual({ reason: 'interaction' });
    invalidations.length = 0;
    act(() => {
      sseOptions.onSessionReview?.({ review: { id: 'rev-1', sessionId: 's', status: 'PENDING', files: [] } });
    });
    expect(invalidations).toContainEqual({ reason: 'review' });
    unsubscribe();
  });

  it('移动端 /needs-you 保持四项底部导航并显示概览待处理徽标（>99 显示 99+，aria-label 含数量）', () => {
    mockIsMobile.value = true;
    mockPathname.value = '/needs-you';
    mockUseQuery.mockReturnValue({
      data: { homeOverview: { ...homeData.homeOverview, needsYouCount: 120 } },
      loading: false,
      error: undefined,
      refetch: mockRefetch,
    });
    render(<MainLayout />);
    const bottomNav = screen.getByTestId('mobile-bottom-nav');
    expect(bottomNav.querySelectorAll('svg').length).toBe(4);
    expect(screen.getByTestId('mobile-nav-home')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('mobile-nav-home')).toHaveAttribute('aria-label', '概览，120 项待处理');
    expect(screen.getByTestId('mobile-nav-needs-you-badge')).toHaveTextContent('99+');
    expect(screen.getByTestId('mobile-nav-needs-you-badge').className).toContain('tabular-nums');
  });

  it('移动端待处理数为 0 时隐藏徽标；桌面端首页聚合包含 needsYouCount 字段', () => {
    mockIsMobile.value = true;
    mockPathname.value = '/';
    mockUseQuery.mockReturnValue({
      data: { homeOverview: { ...homeData.homeOverview, needsYouCount: 0 } },
      loading: false,
      error: undefined,
      refetch: mockRefetch,
    });
    const { rerender } = render(<MainLayout />);
    expect(screen.queryByTestId('mobile-nav-needs-you-badge')).toBeNull();
    expect(screen.getByTestId('mobile-nav-home')).toHaveAttribute('aria-label', '概览');
    mockIsMobile.value = false;
    mockPathname.value = '/';
    mockUseQuery.mockReturnValue({ data: homeData, loading: false, error: undefined, refetch: mockRefetch });
    rerender(<MainLayout />);
    expect(screen.getByTestId('activity-rail')).toBeInTheDocument();
    expect(screen.queryByTestId('mobile-bottom-nav')).toBeNull();
  });


  it('详情路由补记最近访问：MainLayout 依据 HOME_OVERVIEW 标题写入当前用户+工作区', async () => {
    resetWorkspaceStore();
    mockPathname.value = '/sessions/s1';
    const workspace = {
      id: 'w1',
      name: '默认工作区',
      type: 'global',
      tenant: { id: 't1', name: '个人', type: 'personal', memberCount: 1 },
      memberCount: 1,
      myRole: 'admin',
      readOnly: false,
      createdAt: '',
    };
    mockUseQuery.mockReturnValue({
      data: {
        homeOverview: {
          ...homeData.homeOverview,
          needsYouCount: 0,
          sessions: [
            {
              id: 's1',
              title: '真实会话标题',
              controllerName: '主控机',
              cwd: '/ws',
            },
          ],
          workspaceContext: {
            myWorkspaces: [workspace],
            myTenants: [{ tenant: workspace.tenant, role: 'admin' }],
          },
        },
      },
      loading: false,
      error: undefined,
      refetch: mockRefetch,
    });
    render(<MainLayout />);
    await waitFor(() => expect(readRecentVisits('user-1', 'w1')).toHaveLength(1));
    expect(readRecentVisits('user-1', 'w1')[0]).toMatchObject({
      kind: 'SESSION',
      id: 's1',
      title: '真实会话标题',
      route: '/sessions/s1',
    });
  });

  it('加载失败早期返回仍挂载全局命令面板（桌面 Ctrl+K 可唤起）', async () => {
    mockUseQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: new Error('boom'),
      refetch: mockRefetch,
    });
    render(<MainLayout />);
    expect(screen.getByText('首页数据加载失败')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(await screen.findByTestId('command-palette')).toBeInTheDocument();
  });

});
