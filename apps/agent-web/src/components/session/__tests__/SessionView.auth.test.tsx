import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_CONTROLLERS, GET_SESSION } from '../../../graphql/queries';
import { AUTHENTICATE_ACP_SESSION, LOGOUT_ACP_SESSION } from '../../../graphql/mutations';
import { toast } from 'sonner';
import type { ControllerData, SessionData } from '../../../graphql/types';

const mockUseQuery = vi.fn();
const mockAuthenticate = vi.fn();
const mockLogout = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (mutation: unknown) => {
    if (mutation === AUTHENTICATE_ACP_SESSION) return [mockAuthenticate];
    if (mutation === LOGOUT_ACP_SESSION) return [mockLogout];
    return [vi.fn()];
  },
  useApolloClient: () => ({ query: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock('../MessageList', () => ({
  default: () => <div data-testid="message-list">历史消息</div>,
}));

vi.mock('../InputBox', () => ({
  default: () => <textarea data-testid="input-box" />,
}));

vi.mock('../ResumeConfirmDialog', () => ({
  default: () => null,
}));

const eventSources: MockEventSource[] = [];

class MockEventSource {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  url: string;
  constructor(url: string) {
    this.url = url;
    eventSources.push(this);
  }
}

function lastSource(): MockEventSource | null {
  return eventSources.at(-1) ?? null;
}
vi.stubGlobal('EventSource', MockEventSource);

function makeSession(overrides: Partial<SessionData> = {}): SessionData {
  return {
    id: 'session-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: '本机',
    controllerType: 'local',
    cloudHost: null,
    acpServerType: 'opencode',
    status: 'idling',
    title: '会话一',
    externalSessionId: null,
    cwd: '/home/user/project',
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    readOnlyReason: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    endedAt: null,
    ...overrides,
  };
}

function makeController(): ControllerData {
  return {
    id: 'ctrl-1',
    name: '本机',
    hostname: 'host-a',
    type: 'local',
    status: 'online',
    keyId: 'key-1',
    version: '1.0.0',
    lastHeartbeatAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    cloudHost: null,
  };
}

function mockQueries(session: SessionData) {
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === GET_SESSION) return { data: { session }, loading: false };
    if (query === GET_CONTROLLERS) return { data: { controllers: [makeController()] }, loading: false };
    return { data: null, loading: false };
  });
}

function emitSse(type: string, data: Record<string, unknown>) {
  lastSource()?.onmessage?.({ data: JSON.stringify({ type, data }) } as MessageEvent);
}

function hoverBadge() {
  fireEvent.pointerEnter(screen.getByTestId('session-auth-status-badge'), { pointerType: 'mouse' });
}

const authMethods = [
  { id: 'env', kind: 'env_var', name: '环境变量', description: '填写 API Key' },
];

describe('SessionView ACP 认证交互（T-HAO-WEB1/6/7）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    eventSources.length = 0;
    mockAuthenticate.mockResolvedValue({ data: { authenticateAcpSession: { success: true, authRequired: false } } });
    mockLogout.mockResolvedValue({ data: { logoutAcpSession: true } });
  });

  it('T-HAO-WEB1: 初态 authRequired=true 不自动弹出，仅徽标「未登录」；悬停后弹出', () => {
    mockQueries(makeSession({ authRequired: true, authMethods }));
    render(<SessionView sessionId="session-1" />);

    const badge = screen.getByTestId('session-auth-status-badge');
    expect(badge).toHaveTextContent('未登录');
    expect(badge).toHaveAttribute('data-auth-required', 'true');
    expect(screen.queryByTestId('session-auth-card')).toBeNull();
    expect(screen.queryByTestId('session-auth-popover')).toBeNull();

    hoverBadge();
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();
    expect(screen.getByTestId('session-auth-card')).toBeInTheDocument();
  });

  it('T-HAO-WEB1b: 悬停浮层内完成认证 → 徽标「已认证」+ 浮层收起 + toast', async () => {
    mockQueries(makeSession({ authRequired: true, authMethods }));
    render(<SessionView sessionId="session-1" />);

    hoverBadge();
    const input = screen.getByTestId('session-auth-input-env') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'sk-secret' } });
    fireEvent.click(screen.getByTestId('session-auth-submit-env'));

    await waitFor(() =>
      expect(mockAuthenticate).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: { sessionId: 'session-1', methodId: 'env', input: { value: 'sk-secret' } },
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByTestId('session-auth-card')).toBeNull());
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已认证');
    const badge = screen.getByTestId('session-auth-status-badge');
    expect(badge).toHaveAttribute('data-auth-required', 'false');
    expect(badge).toHaveTextContent('已认证');
  });

  it('T-HAO-WEB1c: 认证失败展示原因并保留浮层（可重试），收起后重开仍可见', async () => {
    mockAuthenticate.mockResolvedValue({
      data: { authenticateAcpSession: { success: false, authRequired: true, error: 'bad credentials' } },
    });
    mockQueries(makeSession({ authRequired: true, authMethods }));
    render(<SessionView sessionId="session-1" />);

    hoverBadge();
    fireEvent.change(screen.getByTestId('session-auth-input-env'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByTestId('session-auth-submit-env'));

    await waitFor(() => expect(screen.getByTestId('session-auth-error')).toHaveTextContent('bad credentials'));
    expect(screen.getByTestId('session-auth-card')).toBeInTheDocument();

    // 移出徽标与浮层后收起，重新悬停仍可见失败原因
    fireEvent.pointerLeave(screen.getByTestId('session-auth-status-badge'), { pointerType: 'mouse' });
    await waitFor(() => expect(screen.queryByTestId('session-auth-card')).toBeNull());
    hoverBadge();
    expect(screen.getByTestId('session-auth-error')).toHaveTextContent('bad credentials');
  });

  it('T-HAO-WEB1d: SSE auth:required 只翻徽标不自动弹出，auth:changed(false) 翻「已认证」并收起', async () => {
    mockQueries(makeSession());
    render(<SessionView sessionId="session-1" />);
    expect(screen.queryByTestId('session-auth-status-badge')).toBeNull();

    emitSse('auth:required', { sessionId: 'session-1', authMethods });
    await waitFor(() =>
      expect(screen.getByTestId('session-auth-status-badge')).toHaveTextContent('未登录'),
    );
    expect(screen.queryByTestId('session-auth-card')).toBeNull();

    hoverBadge();
    expect(screen.getByTestId('session-auth-card')).toBeInTheDocument();

    emitSse('auth:changed', { sessionId: 'session-1', authRequired: false });
    await waitFor(() => expect(screen.queryByTestId('session-auth-card')).toBeNull());
    await waitFor(() =>
      expect(screen.getByTestId('session-auth-status-badge')).toHaveAttribute('data-auth-required', 'false'),
    );
  });

  it('T-HAO-WEB1e: SSE auth:changed(authRequired:true, error) 展示失败原因', async () => {
    mockQueries(makeSession());
    render(<SessionView sessionId="session-1" />);

    emitSse('auth:required', { sessionId: 'session-1', authMethods });
    await waitFor(() => expect(screen.getByTestId('session-auth-status-badge')).toBeInTheDocument());
    hoverBadge();
    expect(screen.getByTestId('session-auth-card')).toBeInTheDocument();

    emitSse('auth:changed', { sessionId: 'session-1', authRequired: true, error: 'authorization denied' });
    await waitFor(() =>
      expect(screen.getByTestId('session-auth-error')).toHaveTextContent('authorization denied'),
    );
  });

  it('T-HAO-WEB8: 无认证能力会话零新增展示（无徽标、无浮层、无登出入口）', () => {
    mockQueries(makeSession());
    render(<SessionView sessionId="session-1" />);

    expect(screen.queryByTestId('session-auth-card')).toBeNull();
    expect(screen.queryByTestId('session-auth-status-badge')).toBeNull();
    expect(screen.queryByTestId('session-auth-popover')).toBeNull();
    expect(screen.queryByTestId('session-header-logout')).toBeNull();
    expect(screen.queryByTestId('overflow-logout')).toBeNull();
  });

  it('T-HAO-WEB7: 登出成功回到「未登录」不自动弹出，悬停可再认证', async () => {
    mockQueries(makeSession({ authMethods }));
    render(<SessionView sessionId="session-1" />);

    expect(screen.getByTestId('session-auth-status-badge')).toHaveTextContent('已认证');

    fireEvent.click(screen.getByTestId('session-header-desktop-more'));
    fireEvent.click(await screen.findByTestId('session-header-logout'));
    fireEvent.click(await screen.findByRole('button', { name: '确认登出' }));

    await waitFor(() =>
      expect(mockLogout).toHaveBeenCalledWith(expect.objectContaining({ variables: { sessionId: 'session-1' } })),
    );
    await waitFor(() =>
      expect(screen.getByTestId('session-auth-status-badge')).toHaveTextContent('未登录'),
    );
    expect(screen.queryByTestId('session-auth-card')).toBeNull();

    hoverBadge();
    expect(screen.getByTestId('session-auth-card')).toBeInTheDocument();
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已登出');
  });
});
