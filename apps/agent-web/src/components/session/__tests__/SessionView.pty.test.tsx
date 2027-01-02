// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SessionView from '../SessionView';
import { GET_SESSION, GET_CONTROLLERS } from '../../../graphql/queries';
import { GET_SESSION_REVIEWS } from '../../../graphql/preview';
import { destroyPreviewStore } from '../../../stores/preview';

const mockUseQuery = vi.fn();
const ptyMocks = vi.hoisted(() => ({
  createToken: vi.fn(),
  otherMutation: vi.fn(() => Promise.resolve({ data: {} })),
  mobile: false,
}));

vi.mock('../../../hooks/useIsMobile', () => ({
  useIsMobile: () => ptyMocks.mobile,
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (document: unknown) => {
    const name = (document as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value;
    if (name === 'CreateSessionPtyToken') return [ptyMocks.createToken, { loading: false }];
    return [ptyMocks.otherMutation, { loading: false }];
  },
  useApolloClient: () => ({ query: vi.fn() }),
}));

vi.mock('../MessageList', () => ({ default: () => <div data-testid="message-list" /> }));
vi.mock('../InputBox', () => ({ default: () => <textarea data-testid="input-box" /> }));
vi.mock('../ResumeConfirmDialog', () => ({ default: () => null }));
vi.mock('../InteractiveTerminalPanel', () => ({
  InteractiveTerminalPanel: (props: { ptyId: string; cwd: string }) => (
    <div data-testid="mock-interactive-terminal" data-pty-id={props.ptyId}>
      {props.cwd}
    </div>
  ),
}));

class MockEventSource {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  url: string;
  constructor(url: string) {
    this.url = url;
  }
}
vi.stubGlobal('EventSource', MockEventSource);

function sessionData(id: string, ptyAvailable: boolean) {
  return {
    id,
    userId: 'u1',
    controllerId: 'c1',
    controllerName: 'ctrl',
    acpServerType: 'opencode',
    status: 'idling',
    title: 's',
    externalSessionId: null,
    cwd: '/ws',
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    readOnlyReason: null,
    ptyAvailable,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    endedAt: null,
    promptCapabilities: null,
  };
}

function installQueryMock(sessionId: string, ptyAvailable: boolean) {
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === GET_SESSION) {
      return { data: { session: sessionData(sessionId, ptyAvailable) }, loading: false, error: undefined };
    }
    if (query === GET_CONTROLLERS) {
      return { data: { controllers: [] }, loading: false };
    }
    if (query === GET_SESSION_REVIEWS) {
      return { data: { sessionReviews: [] }, loading: false, refetch: vi.fn() };
    }
    return { data: undefined, loading: false, refetch: vi.fn() };
  });
}

function token(ptyId: string, sessionId = 'sess-a') {
  return {
    data: {
      createSessionPtyToken: {
        token: `tk-${ptyId}`,
        endpoint: 'http://controller.local',
        ptyId,
        sessionId,
        controllerId: 'c1',
        cwd: '/ws',
        expiresAt: '2026-01-01T00:01:00Z',
      },
    },
  };
}

describe('SessionView 交互式终端（T-PTYW3 入口与多标签）', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    ptyMocks.mobile = false;
    window.history.replaceState({}, '', '/sessions/sess-a');
    for (const id of ['sess-a']) destroyPreviewStore(id);
    ptyMocks.createToken.mockReset();
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({
        matches: true,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      configurable: true,
    });
  });

  it('ptyAvailable=false：终端入口 aria-disabled 且不申请令牌', () => {
    installQueryMock('sess-a', false);
    render(<SessionView sessionId="sess-a" />);
    const button = screen.getByTestId('session-terminal');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(ptyMocks.createToken).not.toHaveBeenCalled();
  });

  it('点击终端：申请一次令牌 → 打开终端 Tab 并分屏', async () => {
    installQueryMock('sess-a', true);
    ptyMocks.createToken.mockResolvedValueOnce(token('sess-a:pty-1'));
    render(<SessionView sessionId="sess-a" />);

    fireEvent.click(screen.getByTestId('session-terminal'));
    await waitFor(() => expect(ptyMocks.createToken).toHaveBeenCalledTimes(1));
    expect(ptyMocks.createToken.mock.calls[0][0]).toMatchObject({ variables: { sessionId: 'sess-a' } });

    await waitFor(() => expect(screen.getByTestId('preview-pane')).toBeTruthy());
    expect(screen.getByTestId('session-preview-column').getAttribute('data-collapsed')).toBe('false');
    expect(screen.getByTestId('preview-tab').getAttribute('data-tab-kind')).toBe('terminal');
    expect(screen.getByTestId('preview-tab').textContent).toContain('终端 1');
    await waitFor(() =>
      expect(screen.getByTestId('mock-interactive-terminal').getAttribute('data-pty-id')).toBe('sess-a:pty-1'),
    );
  });

  it('头部入口复用：再次点击激活同一终端（不新建/不重复申请令牌）；Tab 栏「+」才新建第二个', async () => {
    installQueryMock('sess-a', true);
    ptyMocks.createToken
      .mockResolvedValueOnce(token('sess-a:pty-1'))
      .mockResolvedValueOnce(token('sess-a:pty-2'));
    render(<SessionView sessionId="sess-a" />);

    fireEvent.click(screen.getByTestId('session-terminal'));
    await waitFor(() => expect(screen.getAllByTestId('preview-terminal-tab')).toHaveLength(1));

    // 再次点击头部入口：仅激活复用，不新增 Tab、不申请新令牌
    fireEvent.click(screen.getByTestId('session-terminal'));
    await waitFor(() => expect(screen.getAllByTestId('preview-terminal-tab')).toHaveLength(1));
    expect(ptyMocks.createToken).toHaveBeenCalledTimes(1);

    // Tab 栏「+」新建第二个终端（各自独立令牌/ptyId）
    fireEvent.click(screen.getByTestId('preview-new-terminal'));
    await waitFor(() => expect(screen.getAllByTestId('preview-terminal-tab')).toHaveLength(2));
    expect(ptyMocks.createToken).toHaveBeenCalledTimes(2);

    const panels = await waitFor(() => screen.getAllByTestId('mock-interactive-terminal'));
    expect(panels.map((node) => node.getAttribute('data-pty-id'))).toEqual(['sess-a:pty-1', 'sess-a:pty-2']);
    expect(screen.getAllByTestId('preview-tab').map((node) => node.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('终端 1'), expect.stringContaining('终端 2')]),
    );

    // 达上限：Tab 栏新建入口 aria-disabled，点击不再申请令牌；头部入口仍可激活既有终端
    const newTerminal = screen.getByTestId('preview-new-terminal');
    expect(newTerminal).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(newTerminal);
    expect(ptyMocks.createToken).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId('session-terminal'));
    expect(ptyMocks.createToken).toHaveBeenCalledTimes(2);
  });

  it('分屏折叠不回收终端：切 chat 后终端仍挂载，再次点终端恢复同一 Tab/连接', async () => {
    installQueryMock('sess-a', true);
    ptyMocks.createToken.mockResolvedValueOnce(token('sess-a:pty-1'));
    render(<SessionView sessionId="sess-a" />);

    fireEvent.click(screen.getByTestId('session-terminal'));
    await waitFor(() => expect(screen.getByTestId('mock-interactive-terminal')).toBeTruthy());
    const panelBefore = screen.getByTestId('mock-interactive-terminal');

    // 切「仅会话」：预览列仅隐藏，终端面板不卸载（连接不被回收）
    fireEvent.click(screen.getByTestId('split-mode-chat'));
    await waitFor(() => expect(screen.getByTestId('session-preview-column').getAttribute('data-collapsed')).toBe('true'));
    expect(screen.getByTestId('session-preview-column').className).toContain('hidden');
    expect(screen.getByTestId('mock-interactive-terminal')).toBe(panelBefore);
    expect(screen.getAllByTestId('preview-terminal-tab')).toHaveLength(1);

    // 再次点终端：恢复分屏并复用既有 Tab（不新建、不重复申请令牌）
    fireEvent.click(screen.getByTestId('session-terminal'));
    await waitFor(() => expect(screen.getByTestId('session-preview-column').getAttribute('data-collapsed')).toBe('false'));
    expect(screen.getByTestId('mock-interactive-terminal')).toBe(panelBefore);
    expect(screen.getAllByTestId('preview-terminal-tab')).toHaveLength(1);
    expect(ptyMocks.createToken).toHaveBeenCalledTimes(1);
  });

  it('关闭最后一个终端 Tab：终端回收且临时分屏回落 chat', async () => {
    installQueryMock('sess-a', true);
    ptyMocks.createToken.mockResolvedValueOnce(token('sess-a:pty-1'));
    render(<SessionView sessionId="sess-a" />);

    fireEvent.click(screen.getByTestId('session-terminal'));
    await waitFor(() => expect(screen.getByTestId('preview-pane')).toBeTruthy());

    fireEvent.click(screen.getByTestId('preview-tab-close'));
    await waitFor(() => expect(screen.queryAllByTestId('preview-terminal-tab')).toHaveLength(0));
    await waitFor(() => expect(screen.getByTestId('session-preview-column').getAttribute('data-collapsed')).toBe('true'));
    expect(screen.queryByTestId('mock-interactive-terminal')).toBeNull();
  });

  it('移动端：溢出菜单不提供终端入口，不产生终端 Tab 与令牌（T-PTYW3 返工）', async () => {
    ptyMocks.mobile = true;
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      installQueryMock('sess-a', true);
      render(
        <MemoryRouter>
          <SessionView sessionId="sess-a" />
        </MemoryRouter>,
      );

      fireEvent.click(screen.getByTestId('session-header-overflow'));
      const menu = await screen.findByTestId('session-header-overflow-menu');
      expect(within(menu).queryByText('终端')).toBeNull();
      expect(screen.queryByTestId('preview-terminal-tab')).toBeNull();
      expect(ptyMocks.createToken).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });
});
