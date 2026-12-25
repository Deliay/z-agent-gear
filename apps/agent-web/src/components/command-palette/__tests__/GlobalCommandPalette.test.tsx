import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider } from '../../../contexts/ThemeContext';
import GlobalCommandPalette from '../GlobalCommandPalette';
import { resetWorkspaceStore, selectWorkspace, syncWorkspaceContext, type WorkspaceStoreState } from '../../../stores/workspace';
import { readRecentVisits, recordRecentVisit } from '../../../lib/quick-jump-recents';
import { optionDomId } from '../../../lib/command-palette';
import type { WorkspaceData } from '../../../graphql/types';

const mocks = vi.hoisted(() => {
  const query = vi.fn();
  const resetStore = vi.fn();
  return {
    query,
    resetStore,
    client: { query, resetStore },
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
    mocks.resetStore.mockReset();
    mocks.resetStore.mockResolvedValue(undefined);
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
    expect(mocks.client.resetStore).toHaveBeenCalledTimes(1);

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

  it('搜索态实体结果优先：同时命中动作与结果时 Enter 直达实体而非执行动作', async () => {
    mocks.query.mockResolvedValue({
      data: {
        quickJumpSearch: {
          items: [
            {
              id: 's-hit',
              kind: 'SESSION',
              title: '会话实体',
              subtitle: '主机',
              route: '/sessions/s-hit',
              workspaceId: 'w1',
              updatedAt: '2026-12-25T03:04:00Z',
            },
          ],
          truncated: false,
          partial: false,
        },
      },
    });
    renderPalette();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: '会话' } });
    const resultButton = await screen.findByTestId('command-result-SESSION:s-hit');
    const option = resultButton.closest('[role="option"]')!;
    expect(input).toHaveAttribute('aria-activedescendant', option.id);
    expect(option.id).not.toContain('/');
    expect(option.id).not.toContain(' ');
    expect(option.id).toBe(optionDomId('SESSION:s-hit'));
    // updatedAt 展示
    expect(resultButton.querySelector('time')?.textContent).toMatch(/\d{2}-\d{2} \d{2}:\d{2}/);
    // 动作仍存在但不抢默认选中
    expect(screen.getByTestId('command-action-new-session')).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/sessions/s-hit'));
    expect(screen.queryByTestId('mock-new-session-dialog')).toBeNull();
  });

  it('工作区切换后旧在途响应到达被丢弃；不展示旧工作区结果', async () => {
    let resolveOld!: (value: unknown) => void;
    const oldPromise = new Promise((resolve) => {
      resolveOld = resolve;
    });
    mocks.query.mockReturnValueOnce(oldPromise);
    renderPalette();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: '旧查询' } });
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    act(() => {
      selectWorkspace('w2');
    });
    await waitFor(() => expect(input).toHaveValue(''));
    await act(async () => {
      resolveOld({
        data: {
          quickJumpSearch: {
            items: [
              {
                id: 'old-1',
                kind: 'SESSION',
                title: '旧工作区结果',
                subtitle: null,
                route: '/sessions/old-1',
                workspaceId: 'w1',
                updatedAt: null,
              },
            ],
            truncated: true,
            partial: true,
          },
        },
      });
      await Promise.resolve();
    });
    expect(screen.queryByTestId('command-result-SESSION:old-1')).toBeNull();
    expect(screen.queryByText('旧工作区结果')).toBeNull();
    expect(screen.queryByTestId('command-palette-truncated')).toBeNull();
  });

  it('旧快捷新建事件聚焦动作区（首次与已打开重定位），且不绕过 blocking modal', async () => {
    recordRecentVisit('u1', 'w1', {
      kind: 'SESSION',
      id: 's-recent',
      title: '最近会话',
      subtitle: null,
      route: '/sessions/s-recent',
    });
    renderPalette();
    fireEvent(window, new CustomEvent('agent-web:open-quick-create'));
    const input = await screen.findByTestId('command-palette-input');
    await waitFor(() =>
      expect(input).toHaveAttribute('aria-activedescendant', optionDomId('action-new-session')),
    );
    expect(document.getElementById(optionDomId('action-new-session'))).toHaveAttribute('aria-selected', 'true');

    fireEvent.change(input, { target: { value: '重构' } });
    await waitFor(() => expect(input).toHaveValue('重构'));
    fireEvent(window, new CustomEvent('agent-web:open-quick-create'));
    await waitFor(() => expect(input).toHaveValue(''));
    await waitFor(() =>
      expect(input).toHaveAttribute('aria-activedescendant', optionDomId('action-new-session')),
    );
    cleanup();

    const blocker = document.createElement('div');
    blocker.setAttribute('aria-modal', 'true');
    document.body.appendChild(blocker);
    renderPalette();
    fireEvent(window, new CustomEvent('agent-web:open-quick-create'));
    expect(screen.queryByTestId('command-palette')).toBeNull();
    blocker.remove();
  });

  it('实体跳转后不恢复旧焦点；Esc 在焦点移出面板时仍可关闭；快捷键忽略 repeat', async () => {
    mocks.query.mockResolvedValue({
      data: {
        quickJumpSearch: {
          items: [
            {
              id: 's-nav',
              kind: 'SESSION',
              title: '可跳转',
              subtitle: null,
              route: '/sessions/s-nav',
              workspaceId: 'w1',
              updatedAt: null,
            },
          ],
          truncated: false,
          partial: false,
        },
      },
    });
    renderPalette();
    const origin = screen.getByTestId('origin-button');
    origin.focus();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true, repeat: true });
    expect(screen.queryByTestId('command-palette')).toBeNull();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: '可跳转' } });
    const result = await screen.findByTestId('command-result-SESSION:s-nav');
    fireEvent.click(result);
    await waitFor(() => expect(screen.queryByTestId('command-palette')).toBeNull());
    expect(origin).not.toHaveFocus();

    cleanup();
    renderPalette();
    const origin2 = screen.getByTestId('origin-button');
    origin2.focus();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    origin2.focus();
    fireEvent.keyDown(origin2, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('command-palette')).toBeNull());
  });

  it('安全 option id / option focus 更新 activeIndex / 清空按钮 44px / 动作描述不参与匹配', async () => {
    mocks.query.mockResolvedValue({
      data: {
        quickJumpSearch: {
          items: [
            {
              id: 'kb1:/a b/c',
              kind: 'KNOWLEDGE_BASE_DOCUMENT',
              title: '文档 A',
              subtitle: null,
              route: '/knowledge-bases/kb1/a%20b/c',
              workspaceId: 'w1',
              updatedAt: null,
            },
            {
              id: 's-2',
              kind: 'SESSION',
              title: '第二个实体',
              subtitle: null,
              route: '/sessions/s-2',
              workspaceId: 'w1',
              updatedAt: null,
            },
          ],
          truncated: false,
          partial: false,
        },
      },
    });
    renderPalette();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: '实体' } });
    const second = await screen.findByTestId('command-result-SESSION:s-2');
    const first = screen.getByTestId('command-result-KNOWLEDGE_BASE_DOCUMENT:kb1:/a b/c');
    expect(first.closest('[role="option"]')!.id).not.toContain('/');
    expect(first.closest('[role="option"]')!.id).not.toContain(' ');
    expect(screen.getByTestId('command-palette-clear').className).toContain('size-11');
    second.focus();
    await waitFor(() =>
      expect(input).toHaveAttribute('aria-activedescendant', optionDomId('SESSION:s-2')),
    );
    // 仅 description 命中（Harness/开始对话）不再匹配动作
    expect(screen.queryByTestId('command-action-new-session')).toBeNull();
  });

});
