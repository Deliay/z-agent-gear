import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import BotsPanel from '../BotsPanel';
import type { BotData } from '@/graphql/types';

const { mockNavigate, workspaceAccess } = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  workspaceAccess: { readOnly: false },
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  NavLink: ({ children, to, ...rest }: { children: React.ReactNode; to: string; [key: string]: unknown }) => (
    <a href={to} {...rest}>{children}</a>
  ),
}));

vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => ({
    workspace: null,
    tenant: null,
    role: 'developer',
    isAdmin: false,
    isDeveloper: true,
    isGlobal: false,
    isTeamTenant: false,
    readOnly: workspaceAccess.readOnly,
    tenantId: null,
  }),
}));

const mockUseQuery = vi.fn();
vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
}));

function bot(overrides: Partial<BotData> = {}): BotData {
  return {
    id: 'bot-1',
    workspaceId: 'ws-1',
    scope: 'WORKSPACE',
    slug: 'ops-bot',
    name: '运维助手',
    description: '工作区管家',
    avatar: null,
    soulMarkdown: '',
    runtimeMode: 'HOSTED',
    controllerId: null,
    workingDirectoryId: null,
    controllerName: null,
    workingDirectoryName: null,
    controllerOnline: null,
    soulSyncedAt: null,
    memorySyncedAt: null,
    defaultHarnessKey: null,
    defaultModelId: null,
    defaultModeId: null,
    enabledToolGroups: [],
    autoDistillMemory: false,
    autoWakeCloudHost: false,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T01:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  workspaceAccess.readOnly = false;
  mockUseQuery.mockReturnValue({
    data: {
      bots: [
        bot({ id: 'bot-1', name: '运维助手', updatedAt: '2026-12-24T01:00:00Z' }),
        bot({ id: 'bot-2', name: '发布助手', slug: 'release-bot', updatedAt: '2026-12-24T03:00:00Z', runtimeMode: 'CONTROLLER', controllerName: '开发机', workingDirectoryName: '主仓库' }),
        bot({ id: 'bot-3', name: '发布助手', slug: 'release-bot-2', updatedAt: '2026-12-24T03:00:00Z' }),
      ],
    },
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  });
});

describe('BotsPanel', () => {
  it('两栏切换（工作区/项目）、列表排序 stable、项目绑定与运行方式徽标', async () => {
    render(<BotsPanel />);
    expect(mockUseQuery.mock.calls[0][1]).toMatchObject({ variables: { scope: 'WORKSPACE' } });
    // updatedAt 倒序 + id tie-break
    const items = screen.getAllByTestId(/bot-list-item-/);
    expect(items.map((item) => item.getAttribute('data-testid'))).toEqual([
      'bot-list-item-bot-2',
      'bot-list-item-bot-3',
      'bot-list-item-bot-1',
    ]);
    expect(screen.getByTestId('bot-list-item-bot-2')).toHaveTextContent('控制器');
    expect(screen.getByTestId('bot-list-item-bot-2')).toHaveTextContent('开发机 · 主仓库');
    expect(screen.getByTestId('bot-list-item-bot-1')).toHaveTextContent('托管');
    expect(screen.getByTestId('bot-list-item-bot-1')).toHaveTextContent('@ops-bot');

    mockUseQuery.mockReturnValue({
      data: {
        bots: [
          bot({
            id: 'p-1',
            scope: 'PROJECT',
            slug: 'proj-bot',
            name: '项目助手',
            runtimeMode: 'CONTROLLER',
            controllerId: 'ctrl-1',
            workingDirectoryId: 'wd-1',
            controllerName: '开发机',
            workingDirectoryName: '主仓库',
            controllerOnline: false,
            soulSyncedAt: '2026-12-24T03:00:00Z',
            memorySyncedAt: '2026-12-24T03:30:00Z',
          }),
        ],
      },
      loading: false,
      refetch: vi.fn(),
    });
    fireEvent.click(screen.getByRole('radio', { name: '项目 Bot' }));
    await waitFor(() =>
      expect(mockUseQuery).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ variables: { scope: 'PROJECT' } })),
    );
    expect(await screen.findByTestId('bot-list-item-p-1')).toHaveTextContent('@proj-bot');
    expect(screen.getByTestId('bot-list-item-p-1')).toHaveTextContent('项目');
    expect(screen.getByTestId('bot-list-item-p-1')).toHaveTextContent('离线');
    expect(screen.getByTestId('bot-sync-p-1')).toHaveTextContent('同步');
    expect(screen.getByTestId('bot-sync-p-1')).not.toHaveTextContent('未同步');
  });

  it('搜索本地过滤与空态/清空筛选', () => {
    mockUseQuery.mockReturnValue({
      data: {
        bots: [
          bot({ id: 'bot-1', name: '运维助手', slug: 'ops-bot' }),
          bot({ id: 'bot-2', name: '发布助手', slug: 'release-helper' }),
        ],
      },
      loading: false,
      refetch: vi.fn(),
    });
    render(<BotsPanel />);
    fireEvent.change(screen.getByTestId('bot-list-search'), { target: { value: 'release' } });
    expect(screen.getByTestId('bot-list-item-bot-2')).toBeInTheDocument();
    expect(screen.queryByTestId('bot-list-item-bot-1')).toBeNull();

    fireEvent.change(screen.getByTestId('bot-list-search'), { target: { value: '不存在' } });
    expect(screen.getByText('未找到匹配的 Bot')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清空筛选' }));
    expect(screen.getByTestId('bot-list-item-bot-1')).toBeInTheDocument();
  });

  it('空态分别提示工作区 Bot / 项目 Bot，且加载分支用 loading && !data', () => {
    mockUseQuery.mockReturnValue({ data: undefined, loading: true, refetch: vi.fn() });
    const { unmount } = render(<BotsPanel />);
    expect(screen.queryByTestId('bot-list-empty')).toBeNull();
    expect(screen.getByText('加载中…')).toBeInTheDocument();
    unmount();

    mockUseQuery.mockReturnValue({ data: { bots: [] }, loading: false, refetch: vi.fn() });
    render(<BotsPanel />);
    expect(screen.getByTestId('bot-list-empty')).toHaveTextContent('还没有工作区 Bot');
    fireEvent.click(screen.getByRole('radio', { name: '项目 Bot' }));
    expect(screen.getByTestId('bot-list-empty')).toHaveTextContent('还没有项目 Bot');
  });

  it('全局只读态隐藏新建按钮并展示只读提示', () => {
    workspaceAccess.readOnly = true;
    mockUseQuery.mockReturnValue({ data: { bots: [] }, loading: false, refetch: vi.fn() });
    render(<BotsPanel />);
    expect(screen.queryByTestId('bot-create-button')).toBeNull();
    expect(screen.getByTestId('bot-list-readonly-notice')).toHaveTextContent('只读');
    fireEvent.click(screen.getByRole('radio', { name: '项目 Bot' }));
    expect(screen.queryByRole('button', { name: /创建第一个/ })).toBeNull();
  });
});
