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
  createToken: vi.fn(),
  resume: vi.fn(),
  other: vi.fn(() => Promise.resolve({ data: {} })),
  sendInput: vi.fn(),
}));

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (document: unknown) => {
    const name = (document as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value;
    if (name === 'CreateSessionPtyToken') return [mocks.createToken, { loading: false }];
    if (name === 'ResumeSession') return [mocks.resume, { loading: false }];
    return [mocks.other, { loading: false }];
  },
  useApolloClient: () => ({ query: vi.fn(), cache: { updateQuery: vi.fn() } }),
}));

vi.mock('./MessageList', () => ({ default: () => <div data-testid="message-list" /> }));
vi.mock('./InputBox', () => ({ default: () => <div data-testid="input-box" /> }));
vi.mock('./ResumeConfirmDialog', () => ({ default: () => null }));
vi.mock('./InteractiveTerminalPanel', () => ({
  InteractiveTerminalPanel: (props: {
    ptyId: string;
    launchMode?: string;
    attach?: boolean;
    onConnectionReady?: (handle: { sendInput: (text: string) => void; connected: boolean }) => void;
    onErrorCode?: (code: string) => void;
  }) => (
    <div
      data-testid="mock-pty-cli-terminal"
      data-pty-id={props.ptyId}
      data-launch-mode={props.launchMode}
      data-attach={String(props.attach)}
    >
      <button
        type="button"
        data-testid="mock-pty-cli-ready"
        onClick={() => props.onConnectionReady?.({ sendInput: mocks.sendInput, connected: true })}
      >
        ready
      </button>
      <button type="button" data-testid="mock-pty-cli-not-running" onClick={() => props.onErrorCode?.('CLI_SESSION_NOT_RUNNING')}>
        not-running
      </button>
    </div>
  ),
}));

class MockEventSource {
  static instances: MockEventSource[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  url: string;
  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }
}

function emitSse(payload: unknown) {
  const source = MockEventSource.instances[MockEventSource.instances.length - 1];
  source?.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
}
vi.stubGlobal('EventSource', MockEventSource);

const ptyCliSession = {
  id: 'sess-cli',
  userId: 'u1',
  controllerId: 'c1',
  controllerName: 'ctrl',
  acpServerType: 'my_cli',
  runtimeKind: 'ACP_CONTROLLER',
  status: 'idling',
  protocolMode: 'PTY_CLI',
  title: 'CLI 会话',
  externalSessionId: null,
  cwd: '/ws',
  worktreePath: null,
  worktreeBranch: null,
  archived: false,
  readOnlyReason: null,
  ptyAvailable: true,
  terminalTakeoverActive: false,
  tuiAttachAvailable: false,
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
      return { data: { session: { ...ptyCliSession, ...overrides } }, loading: false, error: undefined, networkStatus: 7, refetch: vi.fn().mockResolvedValue({}) };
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

const cliToken = {
  token: 'tk-cli',
  endpoint: 'http://controller.local',
  ptyId: 'sess-cli:active-pty',
  sessionId: 'sess-cli',
  controllerId: 'c1',
  cwd: '/ws',
  expiresAt: '2026-01-01T00:01:00Z',
  launchMode: 'PTY_CLI',
  attach: true,
};

describe('SessionView 轨道 B PTY_CLI 全屏终端', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    MockEventSource.instances = [];
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/sessions/sess-cli');
    destroyPreviewStore('sess-cli');
    mocks.createToken.mockResolvedValue({ data: { createSessionPtyToken: cliToken } });
    mocks.resume.mockResolvedValue({ data: { resumeSession: { success: true, status: 'connecting', error: null } } });
    installQueryMock();
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      configurable: true,
    });
  });

  it('PTY_CLI 会话渲染全屏终端（不渲染消息流/Chat 输入），保留轮次快照空态并申请 attach 令牌', async () => {
    render(<MemoryRouter><SessionView sessionId="sess-cli" /></MemoryRouter>);
    await waitFor(() => expect(mocks.createToken).toHaveBeenCalledWith({ variables: { sessionId: 'sess-cli' } }));
    await waitFor(() => expect(screen.getByTestId('mock-pty-cli-terminal')).toBeTruthy());
    const terminal = screen.getByTestId('mock-pty-cli-terminal');
    expect(terminal).toHaveAttribute('data-pty-id', 'sess-cli:active-pty');
    expect(terminal).toHaveAttribute('data-launch-mode', 'PTY_CLI');
    expect(terminal).toHaveAttribute('data-attach', 'true');
    expect(screen.queryByTestId('message-list')).toBeNull();
    expect(screen.queryByTestId('input-box')).toBeNull();
    expect(screen.getByTestId('session-checkpoints')).toBeTruthy();
    expect(screen.getByTestId('quick-prompt-bar')).toBeTruthy();
  });

  it('快捷提示词输入栏发送 text+回车到终端（不进入消息流/队列）', async () => {
    render(<MemoryRouter><SessionView sessionId="sess-cli" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('mock-pty-cli-terminal')).toBeTruthy());
    fireEvent.click(screen.getByTestId('mock-pty-cli-ready'));
    const input = screen.getByTestId('quick-prompt-input');
    fireEvent.change(input, { target: { value: '运行测试\n全部' } });
    fireEvent.click(screen.getByTestId('quick-prompt-send'));
    expect(mocks.sendInput).toHaveBeenCalledWith('运行测试\n全部\r');
    expect(mocks.other).not.toHaveBeenCalled();
  });

  it('cliAttentionActive 展示需要关注状态与摘要', async () => {
    installQueryMock({ cliAttentionActive: true, cliAttentionMessage: '需要确认部署' });
    render(<MemoryRouter><SessionView sessionId="sess-cli" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('mock-pty-cli-terminal')).toBeTruthy());
    expect(screen.getByTestId('session-status-badge')).toHaveTextContent('需要关注');
    expect(screen.getByTestId('session-cli-attention-message')).toHaveTextContent('需要确认部署');
  });

  it('connecting 阶段展示终端会话启动中，不提前申请令牌', () => {
    installQueryMock({ status: 'connecting' });
    render(<MemoryRouter><SessionView sessionId="sess-cli" /></MemoryRouter>);
    expect(screen.getByTestId('pty-cli-starting')).toHaveTextContent('终端会话启动中');
    expect(mocks.createToken).not.toHaveBeenCalled();
  });

  it('令牌签发失败展示错误与重试入口（非未就绪错误）', async () => {
    mocks.createToken.mockRejectedValueOnce(new Error('pty is not available on controller'));
    render(<MemoryRouter><SessionView sessionId="sess-cli" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('pty-cli-retry')).toBeTruthy());
    expect(screen.getByTestId('pty-cli-starting')).toHaveTextContent('控制器不支持交互式终端');
  });

  it('CLI_SESSION_NOT_RUNNING 错误保留终端视图与最后输出，不卸载面板', async () => {
    render(<MemoryRouter><SessionView sessionId="sess-cli" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('mock-pty-cli-terminal')).toBeTruthy());
    fireEvent.click(screen.getByTestId('mock-pty-cli-not-running'));
    await waitFor(() => expect(screen.getByTestId('mock-pty-cli-terminal')).toBeTruthy());
    expect(screen.queryByTestId('pty-cli-starting')).toBeNull();
  });

  it('SSE status=ended 不清空令牌/不卸载终端，保留最后输出并禁用快捷输入', async () => {
    render(<MemoryRouter><SessionView sessionId="sess-cli" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('mock-pty-cli-terminal')).toBeTruthy());
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    emitSse({ type: 'status', data: { sessionId: 'sess-cli', status: 'ended' } });
    await waitFor(() => expect(screen.getByTestId('session-status-badge')).toHaveTextContent('已结束'));
    expect(screen.getByTestId('mock-pty-cli-terminal')).toBeTruthy();
    expect(screen.queryByTestId('pty-cli-starting')).toBeNull();
    expect(screen.getByTestId('quick-prompt-disabled-reason')).toHaveTextContent('终端会话已结束');
    expect(screen.getByTestId('quick-prompt-input')).toBeDisabled();
  });

  it('永久错误停止自动重试，保留手动重试入口；点击重试仅再请求一次', async () => {
    mocks.createToken.mockRejectedValue(new Error('pty cli hook is not supported by controller'));
    render(<MemoryRouter><SessionView sessionId="sess-cli" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('pty-cli-retry')).toBeTruthy());
    expect(mocks.createToken).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(mocks.createToken).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('pty-cli-retry'));
    await waitFor(() => expect(mocks.createToken).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(mocks.createToken).toHaveBeenCalledTimes(2);
  });

  it('ended 后点击「继续」并 SSE connecting→idling：重新申请新 ptyId 令牌并恢复快捷栏', async () => {
    const newToken = {
      ...cliToken,
      token: 'tk-cli-2',
      ptyId: 'sess-cli:new-pty',
      attach: true,
    };
    mocks.createToken.mockReset();
    mocks.createToken
      .mockResolvedValueOnce({ data: { createSessionPtyToken: cliToken } })
      .mockResolvedValueOnce({ data: { createSessionPtyToken: newToken } });
    render(<MemoryRouter><SessionView sessionId="sess-cli" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('mock-pty-cli-terminal')).toHaveAttribute('data-pty-id', 'sess-cli:active-pty'));
    emitSse({ type: 'status', data: { sessionId: 'sess-cli', status: 'ended' } });
    await waitFor(() => expect(screen.getByTestId('session-status-badge')).toHaveTextContent('已结束'));
    expect(screen.getByTestId('mock-pty-cli-terminal')).toHaveAttribute('data-pty-id', 'sess-cli:active-pty');

    fireEvent.click(screen.getByRole('button', { name: '继续' }));
    await waitFor(() => expect(mocks.resume).toHaveBeenCalledTimes(1));
    emitSse({ type: 'status', data: { sessionId: 'sess-cli', status: 'connecting' } });
    emitSse({ type: 'status', data: { sessionId: 'sess-cli', status: 'idling' } });
    await waitFor(() => expect(mocks.createToken).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('mock-pty-cli-terminal')).toHaveAttribute('data-pty-id', 'sess-cli:new-pty'));
    fireEvent.click(screen.getByTestId('mock-pty-cli-ready'));
    const input = screen.getByTestId('quick-prompt-input');
    expect(input).not.toBeDisabled();
    fireEvent.change(input, { target: { value: '恢复后发送' } });
    fireEvent.click(screen.getByTestId('quick-prompt-send'));
    expect(mocks.sendInput).toHaveBeenCalledWith('恢复后发送\r');
  });

  it('SSE 从 ended 直接进入 connecting→idling 时同样清理旧令牌并重新申请', async () => {
    const newToken = { ...cliToken, token: 'tk-cli-sse', ptyId: 'sess-cli:sse-new', attach: true };
    mocks.createToken.mockReset();
    mocks.createToken
      .mockResolvedValueOnce({ data: { createSessionPtyToken: cliToken } })
      .mockResolvedValueOnce({ data: { createSessionPtyToken: newToken } });
    render(<MemoryRouter><SessionView sessionId="sess-cli" /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('mock-pty-cli-terminal')).toBeTruthy());
    emitSse({ type: 'status', data: { sessionId: 'sess-cli', status: 'ended' } });
    await waitFor(() => expect(screen.getByTestId('session-status-badge')).toHaveTextContent('已结束'));
    emitSse({ type: 'status', data: { sessionId: 'sess-cli', status: 'connecting' } });
    emitSse({ type: 'status', data: { sessionId: 'sess-cli', status: 'idling' } });
    await waitFor(() => expect(mocks.createToken).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('mock-pty-cli-terminal')).toHaveAttribute('data-pty-id', 'sess-cli:sse-new'));
  });

  it('请求未返回时切换 sessionId：旧会话响应不写入新会话', async () => {
    let resolveOld: (value: unknown) => void = () => {};
    const oldPromise = new Promise((resolve) => { resolveOld = resolve; });
    const newToken = { ...cliToken, token: 'tk-b', ptyId: 'sess-b:pty-new', sessionId: 'sess-b', attach: true };
    mocks.createToken.mockReset();
    mocks.createToken.mockReturnValueOnce(oldPromise).mockResolvedValueOnce({ data: { createSessionPtyToken: newToken } });
    const sessionFor = (sessionId: string) => ({ ...ptyCliSession, id: sessionId, title: sessionId });
    mockUseQuery.mockImplementation((query: unknown, options?: { variables?: { id?: string } }) => {
      if (query === GET_SESSION) {
        return { data: { session: sessionFor(options?.variables?.id ?? 'sess-a') }, loading: false, error: undefined, networkStatus: 7, refetch: vi.fn().mockResolvedValue({}) };
      }
      if (query === GET_CONTROLLERS) {
        return { data: { controllers: [{ id: 'c1', name: 'ctrl', status: 'online', ptyAvailable: true, ptyFeatures: { tuiAttach: true, ptyCliHook: true } }] }, loading: false };
      }
      if (query === GET_SESSION_REVIEWS) return { data: { sessionReviews: [] }, loading: false, refetch: vi.fn() };
      return { data: undefined, loading: false, refetch: vi.fn() };
    });
    const view = render(<MemoryRouter><SessionView sessionId="sess-a" /></MemoryRouter>);
    await waitFor(() => expect(mocks.createToken).toHaveBeenCalledTimes(1));
    view.rerender(<MemoryRouter><SessionView sessionId="sess-b" /></MemoryRouter>);
    await waitFor(() => expect(mocks.createToken).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('mock-pty-cli-terminal')).toHaveAttribute('data-pty-id', 'sess-b:pty-new'));
    resolveOld({ data: { createSessionPtyToken: { ...cliToken, sessionId: 'sess-a', ptyId: 'sess-a:pty-old', token: 'tk-old' } } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByTestId('mock-pty-cli-terminal')).toHaveAttribute('data-pty-id', 'sess-b:pty-new');
    expect(screen.queryByText('sess-a:pty-old')).toBeNull();
  });
});
