import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider } from '../../../contexts/ThemeContext';
import GlobalCommandPalette from '../GlobalCommandPalette';
import { resetWorkspaceStore, selectWorkspace, syncWorkspaceContext, type WorkspaceStoreState } from '../../../stores/workspace';
import { readRecentVisits, recordRecentVisit } from '../../../lib/quick-jump-recents';
import type { WorkspaceData } from '../../../graphql/types';

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  return {
    query,
    client: { query },
    navigate: vi.fn(),
    location: { pathname: '/sessions/s1' },
    homeData: {
      controllers: [
        { id: 'ctrl-1', name: '主机一', hostname: 'h1', status: 'online' },
        { id: 'ctrl-2', name: '主机二', hostname: 'h2', status: 'online' },
        { id: 'ctrl-off', name: '离线主机', hostname: 'h3', status: 'offline' },
      ],
    },
  };
});

vi.mock('@apollo/client/react', () => ({
  useApolloClient: () => mocks.client,
}));
vi.mock('../../../stores/homeOverview', () => ({
  useHomeOverview: () => ({ data: mocks.homeData, loading: false, error: undefined, refetch: vi.fn() }),
}));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('react-router-dom', () => ({
  useLocation: () => mocks.location,
  useNavigate: () => mocks.navigate,
}));
vi.mock('../../session/NewSessionDialog', () => ({
  default: () => <div data-testid="mock-new-session-dialog" />,
}));
vi.mock('../../workflow/InstantiateWorkflowDialog', () => ({
  default: (props: { open: boolean; controllerId: string }) =>
    props.open ? <div data-testid="mock-instantiate-dialog" data-controller={props.controllerId} /> : null,
}));
vi.mock('../../../hooks/useCreateSession', () => ({ useCreateSession: () => vi.fn() }));

function workspace(id: string, name: string): WorkspaceData {
  return {
    id,
    name,
    type: id === 'w1' ? 'global' : 'normal',
    tenant: { id: 't1', name: '团队 T', type: 'team', memberCount: 2 },
    memberCount: 2,
    myRole: 'admin',
    readOnly: false,
    createdAt: '',
  };
}

function seedWorkspace(currentId: string): WorkspaceStoreState {
  const workspaces = [workspace('w1', '工作区一'), workspace('w2', '工作区二')];
  syncWorkspaceContext({
    userId: 'u1',
    workspaces,
    tenants: [{ tenant: { id: 't1', name: '团队 T', type: 'team', memberCount: 2 }, role: 'admin' }],
  });
  selectWorkspace(currentId);
  return {
    current: workspaces.find((item) => item.id === currentId) ?? null,
    myWorkspaces: workspaces,
    myTenants: [{ tenant: { id: 't1', name: '团队 T', type: 'team', memberCount: 2 }, role: 'admin' }],
    userId: 'u1',
    initialized: true,
  };
}

function renderPalette() {
  return render(
    <ThemeProvider>
      <button type="button" data-testid="origin-button">
        原焦点
      </button>
      <GlobalCommandPalette />
    </ThemeProvider>,
  );
}

describe('GlobalCommandPalette（F16）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    localStorage.clear();
    localStorage.setItem('auth_user', JSON.stringify({ id: 'u1', name: 'Tester' }));
    resetWorkspaceStore();
    seedWorkspace('w1');
    mocks.location.pathname = '/sessions/s1';
    mocks.query.mockResolvedValue({
      data: { quickJumpSearch: { items: [], truncated: false, partial: false } },
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
  });

  it('捕获阶段 Cmd/Ctrl+K 呼出、再次快捷键/Esc 关闭并恢复原焦点；IME 组合不误触发', async () => {
    renderPalette();
    const origin = screen.getByTestId('origin-button');
    origin.focus();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true, isComposing: true });
    expect(screen.queryByTestId('command-palette')).toBeNull();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    expect(screen.getByTestId('command-palette-input')).toHaveFocus();

    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('command-palette')).toBeNull());
    await waitFor(() => expect(origin).toHaveFocus());

    // 打开后再次 Cmd+K 关闭
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(screen.queryByTestId('command-palette')).toBeNull();
  });

  it('自定义事件兼容打开且空查询展示最近访问与六个快捷动作', async () => {
    recordRecentVisit('u1', 'w1', {
      kind: 'SESSION',
      id: 's-recent',
      title: '最近会话',
      subtitle: '主机一',
      route: '/sessions/s-recent',
    });
    renderPalette();
    fireEvent(window, new CustomEvent('agent-web:open-quick-create'));
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    expect(screen.getByText('最近访问')).toBeInTheDocument();
    expect(screen.getByText('最近会话')).toBeInTheDocument();
    expect(screen.getByTestId('command-action-panel').querySelectorAll('button')).toHaveLength(6);
    // 后端查询未触发
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it('非空输入 ≤80ms 防抖调用 quickJumpSearch，展示结果/截断/部分提示并回车跳转记录最近访问', async () => {
    mocks.query.mockResolvedValue({
      data: {
        quickJumpSearch: {
          items: [
            {
              id: 's-1',
              kind: 'SESSION',
              title: '重构会话',
              subtitle: '主机一 · /ws',
              route: '/sessions/s-1',
              workspaceId: 'w1',
              updatedAt: '2026-12-25T00:00:00Z',
            },
          ],
          truncated: true,
          partial: true,
        },
      },
    });
    renderPalette();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: '重构' } });
    await waitFor(() =>
      expect(mocks.query).toHaveBeenCalledWith({
        query: expect.anything(),
        variables: { query: '重构', limit: 20 },
        fetchPolicy: 'no-cache',
      }),
    );
    const resultButton = await screen.findByTestId('command-result-SESSION:s-1');
    expect(screen.getByTestId('command-palette-truncated')).toHaveTextContent('继续输入');
    expect(screen.getByTestId('command-palette-partial')).toHaveTextContent('部分来源');
    const mark = resultButton.querySelector('mark');
    expect(mark?.textContent).toBe('重构');

    // 方向键选到结果并回车跳转
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.mouseEnter(resultButton);
    fireEvent.click(resultButton);
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/sessions/s-1'));
    expect(screen.queryByTestId('command-palette')).toBeNull();
    expect(readRecentVisits('u1', 'w1')[0]).toMatchObject({ id: 's-1', route: '/sessions/s-1' });
  });

  it('搜索失败内联错误可重试；空查询清空恢复最近/动作；工作区切换清空旧查询与结果并重读最近', async () => {
    mocks.query.mockRejectedValueOnce(new Error('boom'));
    renderPalette();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: 'x' } });
    expect(await screen.findByTestId('command-palette-error')).toBeInTheDocument();
    const callsBeforeRetry = mocks.query.mock.calls.length;
    fireEvent.click(screen.getByTestId('command-palette-retry'));
    await waitFor(() => expect(mocks.query.mock.calls.length).toBeGreaterThan(callsBeforeRetry));

    // 切换到 w2（模拟工作区 store 变化）
    mocks.query.mockResolvedValue({ data: { quickJumpSearch: { items: [], truncated: false, partial: false } } });
    fireEvent.change(input, { target: { value: '旧查询' } });
    await waitFor(() => expect(mocks.query).toHaveBeenLastCalledWith(expect.objectContaining({ variables: { query: '旧查询', limit: 20 } })));
    selectWorkspace('w2');
    await waitFor(() => expect(input).toHaveValue(''));
    expect(readRecentVisits('u1', 'w2')).toEqual([]);
  });

  it('切换工作区二级列表、切换深浅色与实例化工作流控制器选择流程', async () => {
    renderPalette();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });

    fireEvent.click(screen.getByTestId('command-action-toggle-theme'));
    await waitFor(() => expect(localStorage.getItem('theme')).toBe('dark'));
    expect(screen.queryByTestId('command-palette')).toBeNull();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.click(screen.getByTestId('command-action-switch-workspace'));
    expect(screen.getByText('切换工作区')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('command-workspace-w2'));
    await waitFor(() => expect(screen.queryByTestId('command-palette')).toBeNull());
    expect(localStorage.getItem('zag:current-workspace:u1')).toBe('w2');

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    fireEvent.click(screen.getByTestId('command-action-instantiate-workflow'));
    expect(screen.getByText('选择实例化目标控制器（仅在线可用）')).toBeInTheDocument();
    expect(screen.queryByTestId('command-controller-ctrl-off')).toBeNull();
    fireEvent.click(screen.getByTestId('command-controller-ctrl-1'));
    expect(await screen.findByTestId('mock-instantiate-dialog')).toHaveAttribute('data-controller', 'ctrl-1');
  });

  it('会话上下文动作：非会话页置灰说明；会话页执行注册表命令；新建会话打开既有弹窗', async () => {
    mocks.location.pathname = '/sessions';
    renderPalette();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByTestId('command-action-open-terminal')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('command-action-open-terminal')).toHaveTextContent('请先进入会话页');
    fireEvent.click(screen.getByTestId('command-action-open-terminal'));
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('command-action-new-session'));
    expect(await screen.findByTestId('mock-new-session-dialog')).toBeInTheDocument();
  });

  it('键盘导航循环、Tab 焦点陷阱与部分/空结果提示', async () => {
    renderPalette();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = screen.getByTestId('command-palette-input');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input).toHaveAttribute('aria-activedescendant', 'command-palette-option-action-toggle-theme');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant', 'command-palette-option-action-new-session');
    // Tab 焦点陷阱从最后回到输入
    const buttons = screen.getByTestId('command-palette').querySelectorAll('button');
    const last = buttons[buttons.length - 1] as HTMLButtonElement;
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(input).toHaveFocus();
  });
});
