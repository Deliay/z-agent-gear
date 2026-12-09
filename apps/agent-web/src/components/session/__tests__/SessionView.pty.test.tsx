// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_SESSION, GET_CONTROLLERS } from '../../../graphql/queries';
import { GET_SESSION_REVIEWS } from '../../../graphql/preview';
import { destroyPreviewStore } from '../../../stores/preview';

const mockUseQuery = vi.fn();
const ptyMocks = vi.hoisted(() => ({
  createToken: vi.fn(),
  otherMutation: vi.fn(() => Promise.resolve({ data: {} })),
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

  it('ptyAvailable=false：终端入口置灰且不申请令牌', () => {
    installQueryMock('sess-a', false);
    render(<SessionView sessionId="sess-a" />);
    const button = screen.getByTestId('session-terminal');
    expect(button).toBeDisabled();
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
    expect(screen.getByTestId('preview-tab').getAttribute('data-tab-kind')).toBe('terminal');
    expect(screen.getByTestId('preview-tab').textContent).toContain('终端 1');
    await waitFor(() =>
      expect(screen.getByTestId('mock-interactive-terminal').getAttribute('data-pty-id')).toBe('sess-a:pty-1'),
    );
  });

  it('多标签：每个 Tab 各自申请令牌（ptyId 独立），达到 2 个上限后入口置灰', async () => {
    installQueryMock('sess-a', true);
    ptyMocks.createToken
      .mockResolvedValueOnce(token('sess-a:pty-1'))
      .mockResolvedValueOnce(token('sess-a:pty-2'));
    render(<SessionView sessionId="sess-a" />);

    fireEvent.click(screen.getByTestId('session-terminal'));
    await waitFor(() => expect(screen.getAllByTestId('preview-terminal-tab')).toHaveLength(1));

    fireEvent.click(screen.getByTestId('session-terminal'));
    await waitFor(() => expect(screen.getAllByTestId('preview-terminal-tab')).toHaveLength(2));
    expect(ptyMocks.createToken).toHaveBeenCalledTimes(2);

    // 上限：新建入口置灰（第 3 个不申请令牌）
    await waitFor(() => expect(screen.getByTestId('session-terminal')).toBeDisabled());
    fireEvent.click(screen.getByTestId('session-terminal'));
    expect(ptyMocks.createToken).toHaveBeenCalledTimes(2);

    const panels = await waitFor(() => screen.getAllByTestId('mock-interactive-terminal'));
    expect(panels.map((node) => node.getAttribute('data-pty-id'))).toEqual(['sess-a:pty-1', 'sess-a:pty-2']);
    expect(screen.getAllByTestId('preview-tab').map((node) => node.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('终端 1'), expect.stringContaining('终端 2')]),
    );
  });

  it('关闭最后一个终端 Tab：临时分屏回落 chat', async () => {
    installQueryMock('sess-a', true);
    ptyMocks.createToken.mockResolvedValueOnce(token('sess-a:pty-1'));
    render(<SessionView sessionId="sess-a" />);

    fireEvent.click(screen.getByTestId('session-terminal'));
    await waitFor(() => expect(screen.getByTestId('preview-pane')).toBeTruthy());

    fireEvent.click(screen.getByTestId('preview-tab-close'));
    await waitFor(() => expect(screen.queryByTestId('preview-pane')).toBeNull());
  });
});
