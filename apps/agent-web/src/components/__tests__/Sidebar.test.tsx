import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import Sidebar from '../Sidebar';
import { logger } from '../../lib/logger';
import type { CloudHostData, HomeOverviewData, HomeOverviewControllerData, HomeOverviewWorkingDirectoryData, SessionData } from '../../graphql/types';
import type { WorkflowInstanceSummaryData } from '../../graphql/workflow';

const mockUseMutation = vi.fn();
const mockUseQuery = vi.fn();
const mockUseHomeOverview = vi.fn();
const mockNavigate = vi.fn();
const mockRefetch = vi.fn();

vi.mock('@apollo/client/react', () => ({
  // 知识库分区（CreateKnowledgeBaseDialog / KnowledgeBaseSection）解构第二项 loading
  useMutation: () => [mockUseMutation, { loading: false }],
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useApolloClient: () => ({ resetStore: vi.fn() }),
}));

vi.mock('../../stores/homeOverview', () => ({
  useHomeOverview: () => mockUseHomeOverview(),
}));

vi.mock('react-router-dom', () => ({
  NavLink: ({ children, to, className, title }: { children: React.ReactNode; to: string; className?: string | ((state: { isActive: boolean; isPending: boolean }) => string); title?: string }) => (
    <a href={to} title={title} className={typeof className === 'function' ? className({ isActive: false, isPending: false }) : className}>
      {children}
    </a>
  ),
  useParams: () => ({}),
  useNavigate: () => mockNavigate,
}));

const newSessionDialogProps = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock('../session/NewSessionDialog', () => ({
  default: (props: Record<string, unknown>) => {
    newSessionDialogProps.current = props;
    return <div data-testid="new-session-dialog" />;
  },
}));

vi.mock('../cloud-host/NewCloudHostDialog', () => ({
  default: ({ open, onCreated, onClose }: {
    open: boolean;
    onCreated: (cloudHost: CloudHostData) => void;
    onClose: () => void;
  }) => open ? (
    <div data-testid="new-cloud-host-dialog">
      <button
        type="button"
        onClick={() => onCreated({
          id: 'cloud-host-new',
          name: '新云容器',
          controllerId: 'ctrl-cloud-new',
          status: 'STARTING',
          harnessTypes: ['OPENCODE'],
          defaultSessionId: null,
          activeSessionCount: 0,
          failureReason: null,
          deletedAt: null,
        })}
      >
        提交云容器
      </button>
      <button type="button" onClick={onClose}>关闭云容器对话框</button>
    </div>
  ) : null,
}));

vi.mock('../cloud-host/GithubProjectSetupDialog', () => ({
  default: ({ open, controllerId, cloudHost, onClose }: {
    open: boolean;
    controllerId: string;
    cloudHost: CloudHostData;
    onClose: () => void;
  }) => open ? (
    <div data-testid="github-setup-dialog" data-controller-id={controllerId}>
      <span>{cloudHost.name}</span>
      <span data-testid="github-setup-host-default-workspace">{cloudHost.defaultWorkingDirectory}</span>
      <button type="button" onClick={onClose}>关闭 Github 对话框</button>
    </div>
  ) : null,
}));

vi.mock('../workflow/InstantiateWorkflowDialog', () => ({
  default: ({ open }: { open: boolean }) => open ? <div data-testid="instantiate-workflow-dialog" /> : null,
}));

vi.mock('../TodoListPanel', () => ({
  TodoListPanel: () => <div data-testid="todo-list-panel" />,
}));

vi.mock('../ThemeToggle', () => ({
  default: () => <div data-testid="theme-toggle" />,
}));

vi.mock('../GatewayDialog', () => ({
  default: ({ onClose }: { onClose: () => void }) => (
    <div data-testid="gateway-dialog">
      <button onClick={onClose}>关闭</button>
    </div>
  ),
}));

vi.mock('../GatewayItem', () => ({
  default: ({ gateway }: { gateway: { name: string } }) => (
    <li data-testid="gateway-item">{gateway.name}</li>
  ),
}));

function makeController(overrides: Partial<HomeOverviewControllerData> = {}): HomeOverviewControllerData {
  return {
    id: 'ctrl-1',
    name: '测试控制器',
    hostname: 'localhost',
    type: 'local',
    status: 'online',
    keyId: 'key-1',
    version: '1.0.0',
    lastHeartbeatAt: null,
    createdAt: '',
    updatedAt: '',
    gateways: { gateways: [], total: 0, limit: 0 },
    ...overrides,
  };
}

function makeWorkspace(overrides: Partial<HomeOverviewWorkingDirectoryData> = {}): HomeOverviewWorkingDirectoryData {
  return {
    id: 'ws-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    name: 'project',
    path: '/home/user/project',
    isEnabled: true,
    isGitRepo: false,
    createdAt: '',
    updatedAt: '',
    worktrees: [],
    ...overrides,
  };
}

function makeSession(overrides: Partial<SessionData> = {}): SessionData {
  return {
    id: 'session-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: '测试控制器',
    acpServerType: 'opencode',
    status: 'active',
    title: '会话',
    externalSessionId: null,
    cwd: null,
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    createdAt: '',
    updatedAt: '',
    endedAt: null,
    ...overrides,
  };
}

function makeInstance(overrides: Partial<WorkflowInstanceSummaryData> = {}): WorkflowInstanceSummaryData {  return {
    id: 'inst-1',
    configuredWorkflowId: null,
    controllerId: 'ctrl-1',
    workingDirectoryId: 'ws-1',
    name: '需求A开发',
    currentNodeNames: [],
    lastNodeName: null,
    lastNodeStatus: null,
    archived: false,
    workingDirectory: { id: 'ws-1', name: 'project' },
    controller: { id: 'ctrl-1', name: '测试控制器' },
    createdAt: '',
    updatedAt: '',
    ...overrides,
  };
}

function makeCloudHost(overrides: Partial<CloudHostData> = {}): CloudHostData {
  return {
    id: 'cloud-host-1',
    name: '云容器',
    controllerId: 'ctrl-1',
    status: 'RUNNING',
    harnessTypes: ['OPENCODE'],
    defaultSessionId: null,
    activeSessionCount: 0,
    failureReason: null,
    deletedAt: null,
    hasDefaultWorkingDirectory: true,
    ...overrides,
  };
}

/** 归档按需查询数据（展开「已归档」时才由 useQuery 返回） */
let archivedWorkflowFixtures: WorkflowInstanceSummaryData[] = [];
let archivedSessionFixtures: SessionData[] = [];
const archivedFetchMore = vi.fn();
/** 连接对象保持同一引用，避免测试 mock 每次渲染新建对象导致分页状态被重置 */
let archivedWorkflowConnection: {
  items: WorkflowInstanceSummaryData[];
  nextCursor: string | null;
  hasNextPage: boolean;
} = { items: [], nextCursor: null, hasNextPage: false };

function mockArchived(options: {
  workflows?: WorkflowInstanceSummaryData[];
  sessions?: SessionData[];
  nextCursor?: string | null;
  hasNextPage?: boolean;
} = {}) {
  archivedWorkflowFixtures = options.workflows ?? [];
  archivedSessionFixtures = options.sessions ?? [];
  archivedWorkflowConnection = {
    items: archivedWorkflowFixtures,
    nextCursor: options.nextCursor ?? null,
    hasNextPage: options.hasNextPage ?? false,
  };
}

/** 默认空数据；测试通过 mockHome 覆盖 */
function mockHome(overrides: Partial<HomeOverviewData> = {}) {
  const data: HomeOverviewData = {
    controllers: [makeController()],
    sessions: [],
    sessionTotalCount: 0,
      needsYouCount: 0,
    workingDirectories: [],
    workflowInstances: [],
    todos: [],
    unreadTodoCount: 0,
    sessionReviews: [],
    configuredWorkflows: [],
    workflowTemplates: [],
    workspaceContext: { myWorkspaces: [], myTenants: [] },
    ...overrides,
  };
  mockUseHomeOverview.mockReturnValue({ data, loading: false, error: undefined, refetch: mockRefetch });
  return data;
}

function mockCapabilities(enabled = true, supportedHarnesses: CloudHostData['harnessTypes'] = ['OPENCODE']) {
  mockUseQuery.mockImplementation((query: { definitions?: Array<{ name?: { value?: string } }> }) => {
    const operationName = query?.definitions?.[0]?.name?.value;
    if (operationName === 'GetWorkflowInstances') {
      return {
        data: { workflowInstances: archivedWorkflowConnection },
        loading: false,
        error: undefined,
        fetchMore: archivedFetchMore,
        refetch: vi.fn(),
      };
    }
    if (operationName === 'GetArchivedSessions') {
      return {
        data: { sessions: archivedSessionFixtures },
        loading: false,
        error: undefined,
        refetch: vi.fn(),
      };
    }
    return { data: { cloudHostCapabilities: { enabled, supportedHarnesses } }, loading: false };
  });
}

/** 渲染侧边栏（默认聚焦「主机」领域以覆盖存量主机/云容器/网关用例，其余用例按需传入 activeDomain） */
function renderSidebar(props: { mobile?: boolean; activeDomain?: 'sessions' | 'workflows' | 'knowledgeBases' | 'hosts' } = {}) {
  const { activeDomain = 'hosts', ...rest } = props;
  return render(<Sidebar name="testuser" activeDomain={activeDomain} {...rest} />);
}

describe('Sidebar 集成测试', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNavigate.mockReset();
    localStorage.clear();
    document.body.className = '';
    mockArchived();
    mockCapabilities();
    mockHome();
  });

  it('U-5: Sidebar 的新建会话回调 10 参映射到 CreateSessionInput', async () => {
    mockHome({
      workingDirectories: [makeWorkspace()],
    });
    renderSidebar();

    const newSessionButtons = screen.getAllByLabelText('新建会话');
    fireEvent.click(newSessionButtons[0]);

    const props = newSessionDialogProps.current as {
      onCreate: (...args: unknown[]) => Promise<void>;
    };
    expect(props).toBeTruthy();
    mockUseMutation.mockResolvedValue({ data: { createSession: { session: { id: 'sess-new' } } } });

    await props.onCreate(
      'ctrl-1',
      'opencode',
      'ws-1',
      false,
      'feat-x',
      ['mcp-1'],
      '/repo/.worktrees/feat-a',
      'mode-1',
      'model-1',
      ['cmcp-1'],
    );

    expect(mockUseMutation).toHaveBeenCalledWith({
      variables: {
        input: expect.objectContaining({
          modeId: 'mode-1',
          modelId: 'model-1',
          existingWorktreePath: '/repo/.worktrees/feat-a',
          customMcpServerIds: ['cmcp-1'],
        }),
      },
      refetchQueries: expect.any(Array),
    });

    // 未传第 10 参：报文保持旧形状（不含 customMcpServerIds 键）
    await props.onCreate('ctrl-1', 'opencode', 'ws-1');
    const calls = mockUseMutation.mock.calls;
    const lastCall = calls[calls.length - 1];
    const input = lastCall?.[0]?.variables?.input as Record<string, unknown>;
    expect(input).not.toHaveProperty('customMcpServerIds');
  });

  describe('① 领域聚焦渲染（终结手风琴堆叠）', () => {
    it('按 activeDomain 聚焦渲染主机/工作流/会话/知识库，且主机领域保留工作区与网关分组', () => {
      const { rerender } = renderSidebar({ activeDomain: 'hosts' });
      expect(screen.getByTestId('context-panel-domain-hosts')).toBeInTheDocument();
      expect(screen.getByText('工作目录')).toBeInTheDocument();
      expect(screen.getByTestId('hosts-gateway-subsection')).toBeInTheDocument();
      expect(screen.queryByTestId('context-panel-domain-sessions')).not.toBeInTheDocument();

      rerender(<Sidebar name="testuser" activeDomain="workflows" />);
      expect(screen.getByTestId('context-panel-domain-workflows')).toBeInTheDocument();

      rerender(<Sidebar name="testuser" activeDomain="sessions" />);
      expect(screen.getByTestId('context-panel-domain-sessions')).toBeInTheDocument();

      rerender(<Sidebar name="testuser" activeDomain="knowledgeBases" />);
      expect(screen.getByTestId('context-panel-domain-knowledgeBases')).toBeInTheDocument();
    });
  });

  describe('② 网关 Plus 打开 GatewayDialog', () => {
    it('主机领域网关子区点击「新增网关」选择主机后打开 GatewayDialog 且弹窗不在 hidden 容器内', () => {
      renderSidebar({ activeDomain: 'hosts' });

      fireEvent.click(screen.getByRole('button', { name: '新增网关' }));
      fireEvent.click(screen.getByRole('menuitem', { name: '测试控制器' }));

      const dialog = screen.getByTestId('gateway-dialog');
      expect(dialog).toBeInTheDocument();
      expect(dialog.closest('.hidden')).toBeNull();
    });

    it('显示下传的网关列表（纯展示）', () => {
      mockHome({
        controllers: [
          makeController({
            gateways: {
              gateways: [{ id: 'gw-1', controllerId: 'ctrl-1', name: 'my-api', port: 3000, status: 'active', createdAt: '' }],
              total: 1,
              limit: 10,
            },
          }),
        ],
      });

      renderSidebar({ activeDomain: 'hosts' });

      expect(screen.getByText('my-api')).toBeInTheDocument();
    });
  });

  describe('③ 会话 cwd 最长前缀匹配', () => {
    it('显示最深匹配的工作区名', () => {
      mockHome({
        sessions: [makeSession({ id: 'session-1', title: '深层会话', cwd: '/home/user/project/sub/deep' })],
        workingDirectories: [
          makeWorkspace({ id: 'ws-1', name: 'project', path: '/home/user/project' }),
          makeWorkspace({ id: 'ws-2', name: 'project-sub', path: '/home/user/project/sub' }),
        ],
      });

      renderSidebar({ activeDomain: 'sessions' });

      expect(screen.getByText('深层会话')).toBeInTheDocument();
      expect(screen.getByText('project-sub')).toBeInTheDocument();
    });

    it('不匹配任何工作区时显示未知工作区', () => {
      mockHome({
        sessions: [makeSession({ id: 'session-1', title: '孤立会话', cwd: '/unknown/path' })],
        workingDirectories: [makeWorkspace({ id: 'ws-1', name: 'project', path: '/home/user' })],
      });

      renderSidebar({ activeDomain: 'sessions' });

      expect(screen.getByText('孤立会话')).toBeInTheDocument();
      expect(screen.getByText('未知工作目录')).toBeInTheDocument();
    });
  });

  describe('④ 工作流集中列表', () => {
    it('无工作流实例时展示空态并常驻可展开的已归档分组', () => {
      renderSidebar({ activeDomain: 'workflows' });
      expect(screen.queryByText('无工作流实例')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: '已归档' })).toBeInTheDocument();
    });

    it('集中平铺展示全部实例并标注所属工作区与状态（不按工作区分组）', () => {
      mockHome({
        workingDirectories: [makeWorkspace({ id: 'ws-1', name: 'project' })],
        workflowInstances: [
          makeInstance({ id: 'inst-1', name: '实例一', workingDirectory: { id: 'ws-1', name: 'project' } }),
          makeInstance({ id: 'inst-2', name: '实例二', workingDirectoryId: 'ws-deleted', workingDirectory: null }),
        ],
      });

      renderSidebar({ activeDomain: 'workflows' });

      expect(screen.queryByText('无工作流实例')).not.toBeInTheDocument();
      expect(screen.getByText('实例一')).toBeInTheDocument();
      expect(screen.getByText('实例二')).toBeInTheDocument();
      const cards = screen.getAllByTestId('workflow-instance-card');
      expect(cards[0]).toHaveTextContent('project');
      expect(cards[0]).not.toHaveTextContent('测试控制器');
      expect(screen.getByText('未知工作目录')).toBeInTheDocument();
      expect(screen.getByText('实例一').closest('a')?.getAttribute('href')).toBe('/workflows/inst-1');
    });

    it('实例上报后从空态切换为列表', () => {
      const { rerender } = renderSidebar({ activeDomain: 'workflows' });
      expect(screen.queryByTestId('sidebar-workflow-list')).not.toBeInTheDocument();

      mockHome({ workflowInstances: [makeInstance()] });
      rerender(<Sidebar name="testuser" activeDomain="workflows" />);

      expect(screen.getByText('需求A开发')).toBeInTheDocument();
    });
  });

  describe('⑤ 无限渲染循环回归', () => {
    it('render 后正常完成，无 React 报错', () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      renderSidebar();
      const loggerSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
      expect(consoleSpy).not.toHaveBeenCalled();
      expect(loggerSpy).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
      loggerSpy.mockRestore();
    });
  });

  describe('⑥ 空态收敛', () => {
    it('无会话时不显示旧占位「无会话」，底部常驻已归档分组', () => {
      renderSidebar({ activeDomain: 'sessions' });
      expect(screen.queryByText('无会话')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: '已归档' })).toBeInTheDocument();
    });

    it('无工作区时不显示「无工作区」，工作区分组仍可展开为空', () => {
      renderSidebar({ activeDomain: 'hosts' });
      expect(screen.queryByText('无工作区')).not.toBeInTheDocument();
      expect(screen.getByText('工作目录')).toBeInTheDocument();
    });
  });

  describe('已归档工作流实例折叠（按需拉取、无计数）', () => {
    it('默认收起，展开后才拉取并展示归档实例', () => {
      mockHome({
        workflowInstances: [makeInstance({ id: 'inst-active', name: '活跃实例' })],
      });
      mockArchived({
        workflows: [makeInstance({ id: 'inst-archived', name: '已归档实例', archived: true })],
      });

      renderSidebar({ activeDomain: 'workflows' });

      expect(screen.queryByText('已归档实例')).not.toBeInTheDocument();
      expect(screen.getByText('活跃实例')).toBeInTheDocument();
      const archiveButton = screen.getByRole('button', { name: '已归档' });
      expect(archiveButton).toHaveAttribute('aria-expanded', 'false');

      fireEvent.click(archiveButton);

      expect(screen.getByText('已归档实例')).toBeInTheDocument();
      expect(archiveButton).toHaveAttribute('aria-expanded', 'true');
      expect(screen.queryByText(/已归档（/)).not.toBeInTheDocument();
    });

    it('T-BDG1 活动与已归档并存时工作流领域 badge 仅显示活动数量', () => {
      mockHome({
        workflowInstances: [makeInstance({ id: 'inst-active', name: '活跃实例' })],
      });
      mockArchived({
        workflows: [makeInstance({ id: 'inst-archived', name: '已归档实例', archived: true })],
      });

      renderSidebar({ activeDomain: 'workflows' });

      expect(screen.getByTestId('context-panel-count')).toHaveTextContent('1');
      expect(screen.getByRole('button', { name: '已归档' })).toBeInTheDocument();
    });

    it('T-BDG2 仅已归档无活动时工作流领域 badge 显示 0', () => {
      mockArchived({
        workflows: [
          makeInstance({ id: 'inst-archived-1', name: '归档实例一', archived: true }),
          makeInstance({ id: 'inst-archived-2', name: '归档实例二', archived: true }),
        ],
      });

      renderSidebar({ activeDomain: 'workflows' });

      expect(screen.getByTestId('context-panel-count')).toHaveTextContent('0');
      const archiveGroup = screen.getByRole('button', { name: '已归档' });
      expect(archiveGroup).toHaveAttribute('aria-expanded', 'false');
    });

    it('T-WCLP-ARCH1 首次展开按 first:20 取一页，有更多时展示加载更多', () => {
      mockArchived({
        workflows: [makeInstance({ id: 'inst-archived', name: '已归档实例', archived: true })],
        nextCursor: 'cursor-1',
        hasNextPage: true,
      });

      renderSidebar({ activeDomain: 'workflows' });
      fireEvent.click(screen.getByRole('button', { name: '已归档' }));

      expect(screen.getByText('已归档实例')).toBeInTheDocument();
      expect(screen.getByTestId('sidebar-archived-load-more')).toBeInTheDocument();
    });

    it('T-WCLP-ARCH2 加载更多追加去重，收起再展开重新取首页且不重复堆叠', async () => {
      const archivedFirst = makeInstance({ id: 'inst-archived-1', name: '归档实例一', archived: true });
      const archivedSecond = makeInstance({ id: 'inst-archived-2', name: '归档实例二', archived: true });
      mockArchived({
        workflows: [archivedFirst],
        nextCursor: 'cursor-1',
        hasNextPage: true,
      });
      archivedFetchMore.mockImplementation(async () => {
        // 模拟 Apollo 分页缓存 merge：保留首页并按 id 去重追加
        const seen = new Set(archivedWorkflowConnection.items.map((item) => item.id));
        const items = [...archivedWorkflowConnection.items];
        if (!seen.has(archivedSecond.id)) items.push(archivedSecond);
        archivedWorkflowConnection = { items, nextCursor: null, hasNextPage: false };
        return { data: { workflowInstances: archivedWorkflowConnection } };
      });

      renderSidebar({ activeDomain: 'workflows' });
      const archiveButton = screen.getByRole('button', { name: '已归档' });
      fireEvent.click(archiveButton);
      fireEvent.click(screen.getByTestId('sidebar-archived-load-more'));

      await waitFor(() => expect(screen.getByText('归档实例二')).toBeInTheDocument());
      expect(screen.getAllByText('归档实例一')).toHaveLength(1);
      expect(archivedFetchMore).toHaveBeenCalledWith({
        variables: { archived: true, first: 20, after: 'cursor-1' },
      });

      // 收起后再展开：服务端返回新的首页对象，追加页应被重置为首页
      fireEvent.click(archiveButton);
      archivedWorkflowConnection = {
        items: [archivedFirst],
        nextCursor: 'cursor-1',
        hasNextPage: true,
      };
      fireEvent.click(archiveButton);

      await waitFor(() => expect(screen.queryByText('归档实例二')).not.toBeInTheDocument());
      expect(screen.getAllByText('归档实例一')).toHaveLength(1);

      // 重新展开后仍可再次加载下一页，且不重复堆叠
      fireEvent.click(screen.getByTestId('sidebar-archived-load-more'));
      await waitFor(() => expect(screen.getByText('归档实例二')).toBeInTheDocument());
      expect(screen.getAllByText('归档实例一')).toHaveLength(1);
      expect(screen.getAllByText('归档实例二')).toHaveLength(1);
    });

    it('T-WCLP-ARCH3 加载更多失败保留已加载归档项并提示重试', async () => {
      mockArchived({
        workflows: [makeInstance({ id: 'inst-archived', name: '已归档实例', archived: true })],
        nextCursor: 'cursor-1',
        hasNextPage: true,
      });
      archivedFetchMore.mockRejectedValue(new Error('boom'));

      renderSidebar({ activeDomain: 'workflows' });
      fireEvent.click(screen.getByRole('button', { name: '已归档' }));
      fireEvent.click(screen.getByTestId('sidebar-archived-load-more'));

      await waitFor(() =>
        expect(screen.getByTestId('sidebar-archived-load-more-error')).toHaveTextContent('加载更多失败'),
      );
      expect(screen.getByText('已归档实例')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '重试加载更多' })).toBeInTheDocument();
    });
  });

  describe('跨环境聚合与排序稳定性', () => {
    it('T-UI4-AGG1 两个主机的会话聚合在同一列表且点击行为不变', () => {
      mockHome({
        controllers: [
          makeController({ id: 'ctrl-1', name: '主机一' }),
          makeController({ id: 'ctrl-2', name: '主机二', hostname: '主机二' }),
        ],
        sessions: [
          makeSession({ id: 's1', controllerId: 'ctrl-1', title: '会话一', updatedAt: '2026-01-01T00:00:00Z' }),
          makeSession({
            id: 's2',
            controllerId: 'ctrl-2',
            controllerName: '主机二',
            title: '会话二',
            updatedAt: '2026-01-02T00:00:00Z',
          }),
        ],
      });
      render(<Sidebar name="testuser" activeDomain="sessions" />);

      const list = screen.getByTestId('sidebar-session-list');
      expect(within(list).getByText('会话一')).toBeInTheDocument();
      expect(within(list).getByText('会话二')).toBeInTheDocument();
      expect(within(list).getByText('会话二').closest('a')).toHaveAttribute('href', '/sessions/s2');
      expect(within(list).getByText('会话二').closest('a')?.getAttribute('title')).toContain('主机二');
    });

    it('T-UI4-AGG2 两个主机的工作流聚合在同一列表（含已归档分组）', () => {
      mockHome({
        controllers: [
          makeController({ id: 'ctrl-1', name: '主机一' }),
          makeController({ id: 'ctrl-2', name: '主机二', hostname: '主机二' }),
        ],
        workflowInstances: [
          makeInstance({ id: 'w1', controllerId: 'ctrl-1', name: '主机一实例' }),
          makeInstance({ id: 'w2', controllerId: 'ctrl-2', name: '主机二实例' }),
        ],
      });
      mockArchived({ workflows: [makeInstance({ id: 'w3', name: '归档实例', archived: true })] });
      render(<Sidebar name="testuser" activeDomain="workflows" />);

      const list = screen.getByTestId('sidebar-workflow-list');
      expect(within(list).getByText('主机一实例')).toBeInTheDocument();
      expect(within(list).getByText('主机二实例')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '已归档' })).toBeInTheDocument();
    });

    it('T-UI4-AGG3 排序稳定：updatedAt 倒序 + id tie-break（轮询不跳动）', () => {
      mockHome({
        sessions: [
          makeSession({ id: 'b', title: 'B', updatedAt: '2026-01-01T00:00:00Z' }),
          makeSession({ id: 'a', title: 'A', updatedAt: '2026-01-01T00:00:00Z' }),
          makeSession({ id: 'c', title: 'C', updatedAt: '2026-01-03T00:00:00Z' }),
        ],
      });
      render(<Sidebar name="testuser" activeDomain="sessions" />);

      const links = within(screen.getByTestId('sidebar-session-list')).getAllByRole('link');
      expect(links.map((link) => link.getAttribute('href'))).toEqual([
        '/sessions/c',
        '/sessions/a',
        '/sessions/b',
      ]);
    });

    it('T-UI4-AGG4 网关子区聚合在线主机的网关暴露（离线主机不渲染）', () => {
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-1',
            name: '主机一',
            gateways: {
              gateways: [{ id: 'gw-1', controllerId: 'ctrl-1', name: 'api-one', port: 3000, status: 'active', createdAt: '' }],
              total: 1,
              limit: 10,
            },
          }),
          makeController({
            id: 'ctrl-2',
            name: '主机二',
            gateways: {
              gateways: [{ id: 'gw-2', controllerId: 'ctrl-2', name: 'api-two', port: 3001, status: 'active', createdAt: '' }],
              total: 1,
              limit: 10,
            },
          }),
          makeController({
            id: 'ctrl-offline',
            name: '离线主机',
            status: 'offline',
            hostname: 'offline-host',
            gateways: {
              gateways: [{ id: 'gw-3', controllerId: 'ctrl-offline', name: 'api-offline', port: 3002, status: 'active', createdAt: '' }],
              total: 1,
              limit: 10,
            },
          }),
        ],
      });
      render(<Sidebar name="testuser" activeDomain="hosts" />);

      const list = screen.getByTestId('sidebar-gateway-list');
      expect(within(list).getByText('api-one')).toBeInTheDocument();
      expect(within(list).getByText('api-two')).toBeInTheDocument();
      expect(within(list).queryByText('api-offline')).not.toBeInTheDocument();
    });
  });

  describe('云容器体验（Phase 8）', () => {
    it('T-AW1 云容器显示云图标，普通主机不显示', () => {
      mockHome({
        controllers: [
          makeController({ id: 'ctrl-cloud', type: 'cloud', cloudHost: makeCloudHost() }),
          makeController({ id: 'ctrl-local', type: 'local' }),
        ],
      });

      renderSidebar();

      expect(screen.getAllByTestId('cloud-host-icon')).toHaveLength(1);
    });

    it.each([
      ['STARTING', '启动中'],
      ['RUNNING', '运行中'],
      ['STOPPING', '停止中'],
      ['STOPPED', '已停止'],
      ['FAILED', '失败'],
    ] as const)('T-AW6 %s 映射为「%s」且已停止仍可进入', (status, label) => {
      mockHome({
        controllers: [
          makeController({ id: 'ctrl-cloud', type: 'cloud', cloudHost: makeCloudHost({ status }) }),
        ],
      });

      renderSidebar();

      expect(screen.getByTestId('cloud-host-status')).toHaveTextContent(label);
      fireEvent.click(screen.getByTitle('控制器配置'));
      expect(mockNavigate).toHaveBeenCalledWith('/settings?controllerId=ctrl-cloud');
    });

    it('FAILED 状态展示失败原因', () => {
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({ status: 'FAILED', failureReason: 'container exited' }),
          }),
        ],
      });

      renderSidebar();

      expect(screen.getByTestId('cloud-host-status')).toHaveTextContent('失败 · container exited');
    });

    it('T-AW2 capabilities.enabled=false 时隐藏新建云容器入口', () => {
      mockCapabilities(false, []);
      renderSidebar();

      expect(screen.queryByLabelText('新建云容器')).not.toBeInTheDocument();
    });

    it('T-AW2 无活跃云容器时显示新建入口并可打开对话框', () => {
      renderSidebar();

      const entry = screen.getByLabelText('新建云容器');
      expect(entry).not.toBeDisabled();
      fireEvent.click(entry);

      expect(screen.getByTestId('new-cloud-host-dialog')).toBeInTheDocument();
    });

    it('T-AW2 已有 RUNNING 云容器时入口仍可点击并打开对话框', () => {
      mockHome({
        controllers: [
          makeController({ id: 'ctrl-cloud', type: 'cloud', cloudHost: makeCloudHost({ status: 'RUNNING' }) }),
        ],
      });

      renderSidebar();

      const entry = screen.getByLabelText('新建云容器');
      expect(entry).not.toBeDisabled();
      expect(entry).toHaveAttribute('title', '新建云容器');
      fireEvent.click(entry);
      expect(screen.getByTestId('new-cloud-host-dialog')).toBeInTheDocument();
    });

    it.each(['STARTING', 'STOPPING'] as const)('%s 状态不再禁用新建入口', (status) => {
      mockHome({
        controllers: [
          makeController({ id: 'ctrl-cloud', type: 'cloud', cloudHost: makeCloudHost({ status }) }),
        ],
      });

      renderSidebar();

      expect(screen.getByLabelText('新建云容器')).not.toBeDisabled();
    });

    it('T-AW4 新建成功后 refetch HOME_OVERVIEW 并进入主机配置页', () => {
      renderSidebar();

      fireEvent.click(screen.getByLabelText('新建云容器'));
      fireEvent.click(screen.getByText('提交云容器'));

      expect(mockRefetch).toHaveBeenCalled();
      expect(mockNavigate).toHaveBeenCalledWith('/settings?controllerId=ctrl-cloud-new');
      expect(screen.queryByTestId('new-cloud-host-dialog')).not.toBeInTheDocument();
    });

    it('T-AW14 mobile Sidebar 同样可达新建云容器入口', () => {
      renderSidebar({ mobile: true });

      expect(screen.getByLabelText('新建云容器')).toBeInTheDocument();
    });

    it('已停止条目置灰但仍可进入', () => {
      mockHome({
        controllers: [
          makeController({ id: 'ctrl-cloud', type: 'cloud', cloudHost: makeCloudHost({ status: 'STOPPED' }) }),
        ],
      });

      renderSidebar();

      const row = screen.getByTestId('cloud-host-status').closest('div');
      expect(row).toHaveClass('opacity-50');
      expect(screen.getByTitle('控制器配置')).toBeInTheDocument();
    });

    it('D-2 RUNNING 且单一 Harness 但无默认会话时提示可手动创建会话', () => {
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({ status: 'RUNNING', defaultSessionId: null }),
          }),
        ],
      });

      renderSidebar();

      expect(screen.getByTestId('cloud-host-default-session-hint')).toHaveTextContent(
        '默认会话创建失败，可手动创建会话',
      );
    });

    it('D-2 默认会话已创建或多 Harness 时不展示失败提示', () => {
      const { rerender } = renderSidebar();
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({ status: 'RUNNING', defaultSessionId: 'sess-1' }),
          }),
        ],
      });
      rerender(<Sidebar name="testuser" />);
      expect(screen.queryByTestId('cloud-host-default-session-hint')).not.toBeInTheDocument();

      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({
              status: 'RUNNING',
              defaultSessionId: null,
              harnessTypes: ['OPENCODE', 'CLAUDE_CODE'] as CloudHostData['harnessTypes'],
            }),
          }),
        ],
      });
      rerender(<Sidebar name="testuser" />);
      expect(screen.queryByTestId('cloud-host-default-session-hint')).not.toBeInTheDocument();
    });

    it('D-2 内置 + 自定义双 Harness（harnessTypes 仅投影内置）不误报默认会话失败', () => {
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({
              status: 'RUNNING',
              defaultSessionId: null,
              harnessKeys: ['opencode', 'my_agent'],
              harnessTypes: ['OPENCODE'],
            }),
          }),
        ],
      });

      renderSidebar();

      expect(screen.queryByTestId('cloud-host-default-session-hint')).not.toBeInTheDocument();
    });

    it('D-2 单一自定义 Harness 且无默认会话时展示失败提示', () => {
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({
              status: 'RUNNING',
              defaultSessionId: null,
              harnessKeys: ['my_agent'],
              harnessTypes: [],
            }),
          }),
        ],
      });

      renderSidebar();

      expect(screen.getByTestId('cloud-host-default-session-hint')).toHaveTextContent(
        '默认会话创建失败，可手动创建会话',
      );
    });

    it('无默认工作区的 RUNNING 云容器展示无工作区提示且不展示默认会话失败', () => {
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({
              status: 'RUNNING',
              defaultSessionId: null,
              hasDefaultWorkingDirectory: false,
            }),
          }),
        ],
      });

      renderSidebar();

      expect(screen.getByTestId('cloud-host-no-workspace-hint')).toHaveTextContent(
        '未创建默认工作目录，请先创建或绑定工作目录',
      );
      expect(screen.queryByTestId('cloud-host-default-session-hint')).not.toBeInTheDocument();
    });

    it('无默认工作区但控制器已有工作区时不再展示无工作区提示', () => {
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({
              status: 'RUNNING',
              defaultSessionId: null,
              hasDefaultWorkingDirectory: false,
            }),
          }),
        ],
        workingDirectories: [
          makeWorkspace({ id: 'ws-1', controllerId: 'ctrl-cloud', name: 'workspace', path: '/root/workspace' }),
        ],
      });

      renderSidebar();

      expect(screen.queryByTestId('cloud-host-no-workspace-hint')).not.toBeInTheDocument();
      expect(screen.queryByTestId('cloud-host-default-session-hint')).not.toBeInTheDocument();
    });

    it('无默认工作区时展示 Github 入口与新建工作目录入口并跳转设置页', () => {
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({ status: 'RUNNING', hasDefaultWorkingDirectory: false }),
          }),
        ],
      });

      const { rerender } = renderSidebar();

      expect(screen.getByLabelText('Github 项目设置')).toBeInTheDocument();
      fireEvent.click(screen.getByLabelText('新建工作目录'));
      expect(mockNavigate).toHaveBeenCalledWith('/settings?controllerId=ctrl-cloud');

      // 有工作区时不展示「新建工作目录」入口（避免与已建工作区语义冲突）
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({ status: 'RUNNING', hasDefaultWorkingDirectory: true }),
          }),
        ],
      });
      rerender(<Sidebar name="testuser" />);
      expect(screen.queryByLabelText('新建工作目录')).not.toBeInTheDocument();
    });

    it('多 Harness 且无默认会话时不展示任何失败/无工作区提示', () => {
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({
              status: 'RUNNING',
              defaultSessionId: null,
              harnessTypes: ['OPENCODE', 'CLAUDE_CODE'] as CloudHostData['harnessTypes'],
            }),
          }),
        ],
      });

      renderSidebar();

      expect(screen.queryByTestId('cloud-host-no-workspace-hint')).not.toBeInTheDocument();
      expect(screen.queryByTestId('cloud-host-default-session-hint')).not.toBeInTheDocument();
    });

    it('云容器未运行时禁用新建会话入口并提示', () => {
      mockHome({
        controllers: [
          makeController({ id: 'ctrl-cloud', type: 'cloud', cloudHost: makeCloudHost({ status: 'STOPPED' }) }),
        ],
      });

      renderSidebar();

      const buttons = screen.getAllByLabelText('新建会话');
      const sectionButton = buttons.find((button) => button.getAttribute('title') === '云容器未运行，无法创建会话');
      expect(sectionButton).toBeDefined();
      expect(sectionButton).toBeDisabled();
    });

    it('T-AW-G1 仅 RUNNING 云容器的工作区展示 Github 入口，local/STOPPED 不展示', () => {
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({ defaultWorkingDirectory: '/root/workspace' }),
          }),
          makeController({ id: 'ctrl-local', type: 'local' }),
          makeController({
            id: 'ctrl-stopped',
            type: 'cloud',
            cloudHost: makeCloudHost({ id: 'cloud-stopped', status: 'STOPPED' }),
          }),
        ],
      });

      renderSidebar();

      expect(screen.getAllByLabelText('Github 项目设置')).toHaveLength(1);
    });

    it('T-AW-G2 点击 Github 入口打开设置弹窗并固定当前云容器', () => {
      mockHome({
        controllers: [
          makeController({
            id: 'ctrl-cloud',
            type: 'cloud',
            cloudHost: makeCloudHost({ defaultWorkingDirectory: '/root/workspace' }),
          }),
        ],
      });

      renderSidebar();

      fireEvent.click(screen.getByLabelText('Github 项目设置'));

      const dialog = screen.getByTestId('github-setup-dialog');
      expect(dialog).toHaveAttribute('data-controller-id', 'ctrl-cloud');
      expect(screen.getByTestId('github-setup-host-default-workspace')).toHaveTextContent('/root/workspace');
    });

    it('T-AW-G1 mobile Sidebar 同样可达 Github 入口', () => {
      mockHome({
        controllers: [
          makeController({ id: 'ctrl-cloud', type: 'cloud', cloudHost: makeCloudHost() }),
        ],
      });

      renderSidebar({ mobile: true });

      expect(screen.getByLabelText('Github 项目设置')).toBeInTheDocument();
    });
  });

  describe('已归档会话分组（T-WEB2：按需拉取、无计数）', () => {
    it('T-WEB-ARCH2 未展开时 skip 归档查询，展开后才发起（不随首页轮询）', () => {
      mockHome({ sessions: [makeSession({ id: 's-active', title: '活跃会话' })] });
      mockArchived({ sessions: [makeSession({ id: 's-archived', title: '归档会话', archived: true })] });

      renderSidebar({ activeDomain: 'sessions' });

      const callsFor = (operation: string) =>
        mockUseQuery.mock.calls.filter(
          ([doc]) =>
            (doc as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name
              ?.value === operation,
        );

      expect(callsFor('GetArchivedSessions').at(-1)?.[1]).toMatchObject({ skip: true });

      fireEvent.click(screen.getByRole('button', { name: '已归档' }));

      expect(callsFor('GetArchivedSessions').at(-1)?.[1]).toMatchObject({ skip: false });
      expect(screen.getByText('归档会话')).toBeInTheDocument();
    });

    it('T-WEB2 默认折叠、无数量、展开后才拉取且条目可打开', () => {
      mockHome({
        sessions: [
          makeSession({ id: 's-active', title: '活跃会话', updatedAt: '2026-01-02T00:00:00Z' }),
        ],
      });
      mockArchived({
        sessions: [
          makeSession({ id: 's-archived', title: '归档会话', archived: true, updatedAt: '2026-01-01T00:00:00Z' }),
        ],
      });

      render(<Sidebar name="testuser" activeDomain="sessions" />);

      const groupButton = screen.getByRole('button', { name: '已归档' });
      expect(groupButton).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByText(/已归档（/)).not.toBeInTheDocument();
      expect(screen.queryByText('归档会话')).not.toBeInTheDocument();
      expect(screen.getByText('活跃会话')).toBeInTheDocument();

      const activeLinks = within(screen.getByTestId('sidebar-session-list'))
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'));
      expect(activeLinks).toEqual(['/sessions/s-active']);

      fireEvent.click(groupButton);

      expect(groupButton).toHaveAttribute('aria-expanded', 'true');
      const archivedList = screen.getByTestId('sidebar-archived-session-list');
      const archivedLink = within(archivedList).getByText('归档会话').closest('a');
      expect(archivedLink).toHaveAttribute('href', '/sessions/s-archived');
      // 展开后归档条目只出现在归档分组内，不混入活跃列表
      expect(screen.getByTestId('sidebar-session-list').querySelectorAll(':scope > li')).toHaveLength(1);
    });

    it('T-WEB2 无已归档会话时分组仍常驻，展开展示空态「暂无归档」', () => {
      mockHome({ sessions: [makeSession({ id: 's-active', title: '活跃会话' })] });

      render(<Sidebar name="testuser" activeDomain="sessions" />);

      const groupButton = screen.getByRole('button', { name: '已归档' });
      expect(groupButton).toBeInTheDocument();
      fireEvent.click(groupButton);
      expect(screen.getByText('暂无归档')).toBeInTheDocument();
      expect(screen.getByText('活跃会话')).toBeInTheDocument();
    });
  });

  describe('⑨ /sessions?workingDirectoryId= 筛选', () => {
    it('优先按 session.workingDirectoryId 精确筛选，旧数据回退 cwd 路径匹配；展示筛选标签并可清除', () => {
      const ws1 = makeWorkspace({ id: 'ws-1', name: 'project', path: '/home/user/project', controllerId: 'ctrl-1' });
      const ws2 = makeWorkspace({ id: 'ws-2', name: 'other', path: '/home/user/other', controllerId: 'ctrl-1' });
      mockHome({
        workingDirectories: [ws1, ws2],
        sessions: [
          makeSession({ id: 's1', title: '目录会话一', workingDirectoryId: 'ws-1', cwd: '/home/user/project' }),
          makeSession({ id: 's2', title: '目录会话二', workingDirectoryId: 'ws-2', cwd: '/home/user/other' }),
          makeSession({ id: 's3', title: '旧会话', cwd: '/home/user/project/sub' }),
        ],
      });
      window.history.replaceState({}, '', '/sessions?workingDirectoryId=ws-1');
      mockNavigate.mockImplementation((to: string) => {
        if (typeof to === 'string') window.history.replaceState({}, '', to);
      });
      render(<Sidebar name="testuser" activeDomain="sessions" />);
      expect(screen.getByTestId('working-directory-filter-chip')).toHaveTextContent('project');
      const links = within(screen.getByTestId('sidebar-session-list'))
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'));
      expect(links).toEqual(expect.arrayContaining(['/sessions/s1', '/sessions/s3']));
      expect(links).not.toContain('/sessions/s2');

      fireEvent.click(screen.getByTestId('working-directory-filter-clear'));
      expect(window.location.search).not.toContain('workingDirectoryId');
      expect(within(screen.getByTestId('sidebar-session-list')).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(
        expect.arrayContaining(['/sessions/s1', '/sessions/s2', '/sessions/s3']),
      );
      window.history.replaceState({}, '', '/');
    });

    it('无效/不可见/已删除目录参数自动清空并回退完整列表，不报错', async () => {
      mockHome({
        workingDirectories: [makeWorkspace({ id: 'ws-1' })],
        sessions: [
          makeSession({ id: 's1', title: '目录会话一', workingDirectoryId: 'ws-1' }),
          makeSession({ id: 's2', title: '其他会话', workingDirectoryId: 'ws-2' }),
        ],
      });
      window.history.replaceState({}, '', '/sessions?workingDirectoryId=missing-dir');
      mockNavigate.mockImplementation((to: string) => {
        if (typeof to === 'string') window.history.replaceState({}, '', to);
      });
      render(<Sidebar name="testuser" activeDomain="sessions" />);
      await waitFor(() => expect(window.location.search).not.toContain('workingDirectoryId'));
      expect(screen.queryByTestId('working-directory-filter-chip')).toBeNull();
      expect(screen.getByText('其他会话')).toBeInTheDocument();
      window.history.replaceState({}, '', '/');
    });
  });

  it('外壳高度约定：桌面与移动侧栏均以 h-full min-h-0 填充父外壳，不重复声明静态视口高度', () => {
    const desktop = renderSidebar({ mobile: false });
    const desktopNav = desktop.getByLabelText('侧边栏导航');
    expect(desktopNav.className).toContain('h-full');
    expect(desktopNav.className).toContain('min-h-0');
    expect(desktopNav.className).not.toContain(['h', '-screen'].join(''));
    desktop.unmount();

    const mobile = renderSidebar({ mobile: true });
    const mobileNav = mobile.getByLabelText('侧边栏导航');
    expect(mobileNav.className).toContain('h-full');
    expect(mobileNav.className).toContain('min-h-0');
    expect(mobileNav.className).not.toContain(['h', '-screen'].join(''));
  });
});
