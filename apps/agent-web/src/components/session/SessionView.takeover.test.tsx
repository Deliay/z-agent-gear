// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SessionView from './SessionView';
import { GET_SESSION, GET_CONTROLLERS } from '../../graphql/queries';
import { GET_SESSION_REVIEWS } from '../../graphql/preview';
import { destroyPreviewStore } from '../../stores/preview';

const mockUseQuery = vi.fn();
const mocks = vi.hoisted(() => ({
  begin: vi.fn(),
  end: vi.fn(),
  createToken: vi.fn(),
  other: vi.fn(() => Promise.resolve({ data: {} })),
  terminalExit: null as null | ((event: { exitCode: number | null; signal: string | null; reason: string | null }) => void),
  terminalError: null as null | ((code: string) => void),
}));

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (document: unknown) => {
    const name = (document as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value;
    if (name === 'BeginSessionTerminalTakeover') return [mocks.begin, { loading: false }];
    if (name === 'EndSessionTerminalTakeover') return [mocks.end, { loading: false }];
    if (name === 'CreateSessionPtyToken') return [mocks.createToken, { loading: false }];
    return [mocks.other, { loading: false }];
  },
  useApolloClient: () => ({ query: vi.fn(), cache: { updateQuery: vi.fn() } }),
}));

vi.mock('./MessageList', () => ({ default: () => <div data-testid="message-list" /> }));
vi.mock('./InputBox', () => ({
  default: ({ locked, lockedReason }: { locked?: boolean; lockedReason?: string }) => (
    <div data-testid="input-box" data-locked={String(Boolean(locked))}>
      {locked ? lockedReason : 'chat-input'}
    </div>
  ),
}));
vi.mock('./ResumeConfirmDialog', () => ({ default: () => null }));
vi.mock('./InteractiveTerminalPanel', () => ({
  InteractiveTerminalPanel: (props: {
    ptyId: string;
    launchMode?: string;
    attach?: boolean;
    onExit?: (event: { exitCode: number | null; signal: string | null; reason: string | null }) => void;
    onErrorCode?: (code: string) => void;
  }) => {
    mocks.terminalExit = props.onExit ?? null;
    mocks.terminalError = props.onErrorCode ?? null;
    return (
      <div
        data-testid="mock-interactive-terminal"
        data-pty-id={props.ptyId}
        data-launch-mode={props.launchMode}
        data-attach={String(props.attach)}
      >
        <button type="button" data-testid="mock-exit" onClick={() => props.onExit?.({ exitCode: 0, signal: null, reason: 'user_close' })}>exit</button>
        <button type="button" data-testid="mock-error" onClick={() => props.onErrorCode?.('TAKEOVER_NOT_ACTIVE')}>error</button>
      </div>
    );
  },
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

const sessionBase = {
  id: 'sess-a',
  userId: 'u1',
  controllerId: 'c1',
  controllerName: 'ctrl',
  acpServerType: 'opencode',
  runtimeKind: 'ACP_CONTROLLER',
  status: 'idling',
  protocolMode: 'ACP',
  title: 's',
  externalSessionId: 'ext-1',
  cwd: '/ws',
  worktreePath: null,
  worktreeBranch: null,
  archived: false,
  readOnlyReason: null,
  ptyAvailable: true,
  terminalTakeoverActive: false,
  tuiAttachAvailable: true,
  cliAttentionActive: false,
  cliAttentionMessage: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  endedAt: null,
  promptCapabilities: null,
};

function installQueryMock(overrides: Record<string, unknown> = {}) {
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === GET_SESSION) {
      return { data: { session: { ...sessionBase, ...overrides } }, loading: false, error: undefined, networkStatus: 7, refetch: vi.fn().mockResolvedValue({}) };
    }
    if (query === GET_CONTROLLERS) {
      return {
        data: {
          controllers: [{
            id: 'c1',
            name: 'ctrl',
            status: 'online',
            ptyAvailable: true,
            ptyFeatures: { tuiAttach: true, ptyCliHook: true },
          }],
        },
        loading: false,
      };
    }
    if (query === GET_SESSION_REVIEWS) return { data: { sessionReviews: [] }, loading: false, refetch: vi.fn() };
    return { data: undefined, loading: false, refetch: vi.fn() };
  });
}

const ptyToken = {
  token: 'tk-tui',
  endpoint: 'http://controller.local',
  ptyId: 'sess-a:pty-tui',
  sessionId: 'sess-a',
  controllerId: 'c1',
  cwd: '/ws',
  expiresAt: '2026-01-01T00:01:00Z',
  launchMode: 'TUI_ATTACH',
  attach: false,
};

describe('SessionView 轨道 A 终端接管', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/sessions/sess-a');
    destroyPreviewStore('sess-a');
    mocks.terminalExit = null;
    mocks.terminalError = null;
    mocks.begin.mockResolvedValue({ data: { beginSessionTerminalTakeover: { session: { ...sessionBase, terminalTakeoverActive: true, tuiAttachAvailable: false }, ptyToken } } });
    mocks.end.mockResolvedValue({ data: { endSessionTerminalTakeover: { success: true, resumed: true, error: null, session: { ...sessionBase } } } });
    mocks.createToken.mockResolvedValue({
      data: {
        createSessionPtyToken: {
          token: 'tk-shell',
          endpoint: 'http://controller.local',
          ptyId: 'sess-a:pty-shell',
          sessionId: 'sess-a',
          controllerId: 'c1',
          cwd: '/ws',
          expiresAt: '2026-01-01T00:01:00Z',
          launchMode: 'SHELL',
          attach: false,
        },
      },
    });
    installQueryMock();
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      configurable: true,
    });
  });

  it('开始接管：展示 TUI 视图与接管横幅，Chat 输入锁定并提示', async () => {
    render(<MemoryRouter><SessionView sessionId="sess-a" /></MemoryRouter>);
    fireEvent.click(screen.getByTestId('session-terminal-takeover'));
    await waitFor(() => expect(mocks.begin).toHaveBeenCalledWith({ variables: { sessionId: 'sess-a' } }));
    await waitFor(() => expect(screen.getByTestId('terminal-takeover-view')).toBeTruthy());
    expect(screen.getByTestId('takeover-terminal-area')).toBeTruthy();
    const terminal = screen.getByTestId('mock-interactive-terminal');
    expect(terminal).toHaveAttribute('data-pty-id', 'sess-a:pty-tui');
    expect(terminal).toHaveAttribute('data-launch-mode', 'TUI_ATTACH');
    expect(terminal).toHaveAttribute('data-attach', 'false');
    expect(screen.getByTestId('input-box')).toHaveAttribute('data-locked', 'true');
    expect(screen.getByTestId('input-box')).toHaveTextContent('终端接管中，返回 Chat 后可继续对话');
    expect(screen.getByTestId('session-takeover-active-badge')).toBeTruthy();
  });

  it('点击返回 Chat：调用结束接管，成功后退出接管视图并恢复 Chat', async () => {
    render(<MemoryRouter><SessionView sessionId="sess-a" /></MemoryRouter>);
    fireEvent.click(screen.getByTestId('session-terminal-takeover'));
    await waitFor(() => expect(screen.getByTestId('terminal-takeover-view')).toBeTruthy());
    fireEvent.click(screen.getByTestId('takeover-return-chat'));
    await waitFor(() => expect(mocks.end).toHaveBeenCalledWith({ variables: { sessionId: 'sess-a' } }));
    await waitFor(() => expect(screen.queryByTestId('terminal-takeover-view')).toBeNull());
    expect(screen.getByTestId('message-list')).toBeTruthy();
    expect(screen.getByTestId('input-box')).toHaveAttribute('data-locked', 'false');
  });

  it('结束失败展示清理超时错误并允许重试', async () => {
    mocks.end.mockResolvedValueOnce({ data: { endSessionTerminalTakeover: { success: false, resumed: false, error: 'TAKEOVER_CLEANUP_TIMEOUT', session: null } } });
    render(<MemoryRouter><SessionView sessionId="sess-a" /></MemoryRouter>);
    fireEvent.click(screen.getByTestId('session-terminal-takeover'));
    await waitFor(() => expect(screen.getByTestId('takeover-return-chat')).toBeTruthy());
    fireEvent.click(screen.getByTestId('takeover-return-chat'));
    await waitFor(() => expect(screen.getByTestId('takeover-end-error')).toHaveTextContent('终端清理超时'));
    fireEvent.click(screen.getByTestId('takeover-retry-end'));
    await waitFor(() => expect(mocks.end).toHaveBeenCalledTimes(2));
  });

  it('终端自动退出触发结束接管；TAKEOVER_NOT_ACTIVE 自动退出接管视图', async () => {
    render(<MemoryRouter><SessionView sessionId="sess-a" /></MemoryRouter>);
    fireEvent.click(screen.getByTestId('session-terminal-takeover'));
    await waitFor(() => expect(screen.getByTestId('terminal-takeover-view')).toBeTruthy());
    fireEvent.click(screen.getByTestId('mock-exit'));
    await waitFor(() => expect(mocks.end).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('terminal-takeover-view')).toBeNull());

    // 再次进入接管后收到 TAKEOVER_NOT_ACTIVE：直接回 Chat
    fireEvent.click(screen.getByTestId('session-terminal-takeover'));
    await waitFor(() => expect(screen.getByTestId('terminal-takeover-view')).toBeTruthy());
    fireEvent.click(screen.getByTestId('mock-error'));
    await waitFor(() => expect(screen.queryByTestId('terminal-takeover-view')).toBeNull());
  });

  it('不满足准入（tuiAttachAvailable=false 或只读）：入口置灰并说明原因', () => {
    installQueryMock({ tuiAttachAvailable: false });
    const { rerender } = render(<MemoryRouter><SessionView sessionId="sess-a" /></MemoryRouter>);
    let button = screen.getByTestId('session-terminal-takeover');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button.getAttribute('title')).toContain('当前会话暂不可终端接管');
    fireEvent.click(button);
    expect(mocks.begin).not.toHaveBeenCalled();

    installQueryMock({ readOnlyReason: 'CLOUD_HOST_DESTROYED' });
    rerender(<MemoryRouter><SessionView sessionId="sess-a" /></MemoryRouter>);
    button = screen.getByTestId('session-terminal-takeover');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button.getAttribute('title')).toContain('会话无写权限');
  });

  it('幂等结束（success=false, error=null）退出接管视图并提示，不显示失败重试', async () => {
    mocks.end.mockResolvedValueOnce({
      data: { endSessionTerminalTakeover: { success: false, resumed: false, error: null, session: null } },
    });
    render(<MemoryRouter><SessionView sessionId="sess-a" /></MemoryRouter>);
    fireEvent.click(screen.getByTestId('session-terminal-takeover'));
    await waitFor(() => expect(screen.getByTestId('terminal-takeover-view')).toBeTruthy());
    fireEvent.click(screen.getByTestId('takeover-return-chat'));
    await waitFor(() => expect(mocks.end).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('terminal-takeover-view')).toBeNull());
    expect(screen.queryByTestId('takeover-end-error')).toBeNull();
    expect(screen.getByTestId('input-box')).toHaveAttribute('data-locked', 'false');
  });

  it('接管期间严格互斥：已有分屏终端被关闭，普通终端入口与新建入口不可用', async () => {
    render(<MemoryRouter><SessionView sessionId="sess-a" /></MemoryRouter>);
    fireEvent.click(screen.getByTestId('session-terminal'));
    await waitFor(() => expect(screen.getAllByTestId('preview-terminal-tab').length).toBe(1));
    expect(screen.getByTestId('preview-new-terminal')).toBeTruthy();

    fireEvent.click(screen.getByTestId('session-terminal-takeover'));
    await waitFor(() => expect(screen.getByTestId('terminal-takeover-view')).toBeTruthy());
    expect(screen.queryByTestId('preview-terminal-tab')).toBeNull();
    expect(screen.queryByTestId('preview-new-terminal')).toBeNull();
    expect(screen.queryByTestId('session-terminal')).toBeNull();
  });
});
