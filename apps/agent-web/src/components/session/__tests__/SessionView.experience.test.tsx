import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_CONTROLLERS, GET_SESSION, GET_SESSIONS } from '../../../graphql/queries';
import { HOME_OVERVIEW } from '../../../graphql/home';
import type { ControllerData, SessionData } from '../../../graphql/types';
import { toast } from 'sonner';

const mockUseQuery = vi.fn();
const mockCacheUpdateQuery = vi.fn();
const mockMutation = vi.fn();

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [mockMutation],
  useApolloClient: () => ({
    query: vi.fn(),
    cache: { updateQuery: mockCacheUpdateQuery },
  }),
}));

vi.mock('../MessageList', () => ({
  default: ({ plans }: { plans?: Array<{ planId: string }> }) => (
    <div data-testid="plan-list">{(plans ?? []).map((plan) => plan.planId).join(',')}</div>
  ),
}));

vi.mock('../InputBox', () => ({
  default: () => <textarea data-testid="input-box" />,
}));

vi.mock('../ResumeConfirmDialog', () => ({
  default: () => null,
}));

vi.mock('../HandoffSessionDialog', () => ({
  default: ({
    onHandoff,
    onClose,
    submitting,
  }: {
    onHandoff: (input: Record<string, unknown>) => Promise<void>;
    onClose: () => void;
    submitting?: boolean;
  }) => (
    <div data-testid="handoff-dialog-stub">
      <button
        type="button"
        data-testid="handoff-stub-submit"
        disabled={submitting}
        onClick={() => {
          void onHandoff({
            sourceSessionId: 'session-1',
            targetAcpServerType: 'codex',
            strategy: 'HYBRID',
            includeGitDiff: true,
          }).then(onClose).catch(() => undefined);
        }}
      >
        提交交接
      </button>
    </div>
  ),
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

vi.stubGlobal('EventSource', MockEventSource);

function makeSession(overrides: Partial<SessionData> = {}): SessionData {
  return {
    id: 'session-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: '主机 A',
    controllerType: 'local',
    cloudHost: null,
    acpServerType: 'opencode',
    status: 'idling',
    title: '原始标题',
    externalSessionId: null,
    cwd: '/root/workspace',
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    plans: [
      {
        planId: 'default',
        planType: 'ITEMS',
        entries: [{ content: '初始任务', priority: 'high', status: 'in_progress' }],
        content: null,
        path: null,
        updatedAt: '2026-12-01T00:00:00Z',
      },
    ],
    features: [
      { id: 'session.fork', status: 'supported', detail: null },
      { id: 'session.setTitle', status: 'supported', detail: null },
    ],
    agentCapabilities: { protocolVersion: 2, agentInfo: null, features: [] },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    endedAt: null,
    ...overrides,
  };
}

function makeController(overrides: Partial<ControllerData> = {}): ControllerData {
  return {
    id: 'ctrl-1',
    name: '主机 A',
    hostname: 'host-a',
    type: 'local',
    status: 'online',
    keyId: 'key-1',
    version: '1.0.0',
    lastHeartbeatAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function mockQueries(session: SessionData) {
  mockUseQuery.mockImplementation((query: unknown, options?: { variables?: { id?: string | null } }) => {
    if (query === GET_SESSION) {
      // 分叉来源查询：源会话不可读场景返回 null
      if (options?.variables?.id === 'source-1') {
        return { data: { session: null }, loading: false, error: new Error('Session not found') };
      }
      return { data: { session }, loading: false };
    }
    if (query === GET_CONTROLLERS) {
      return { data: { controllers: [makeController()] }, loading: false };
    }
    return { data: null, loading: false };
  });
}

function emitSSE(payload: Record<string, unknown>) {
  const es = eventSources.at(-1);
  if (!es?.onmessage) throw new Error('EventSource not ready');
  act(() => {
    es.onmessage!({ data: JSON.stringify(payload) } as MessageEvent);
  });
}

describe('SessionView - 多计划实时收敛（T-SXPW-SSE）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventSources.length = 0;
  });

  it('T-SXPW-SSE1 计划初始化来自 Session.plans（刷新直读）', () => {
    const session = makeSession({
      plans: [
        {
          planId: 'default',
          planType: 'ITEMS',
          entries: [{ content: 'a', priority: 'high', status: 'pending' }],
          content: null,
          path: null,
          updatedAt: '2026-12-01T00:00:00Z',
        },
        {
          planId: 'phase-2',
          planType: 'ITEMS',
          entries: [{ content: 'b', priority: 'high', status: 'pending' }],
          content: null,
          path: null,
          updatedAt: '2026-12-02T00:00:00Z',
        },
      ],
    });
    mockQueries(session);

    render(<SessionView sessionId="session-1" />);

    expect(screen.getByTestId('plan-list').textContent).toBe('default,phase-2');
  });

  it('T-SXPW-SSE2 plan:changed 原位替换，plan:removed 幂等收敛', () => {
    mockQueries(makeSession());

    render(<SessionView sessionId="session-1" />);
    expect(screen.getByTestId('plan-list').textContent).toBe('default');

    emitSSE({
      type: 'plan:changed',
      data: {
        sessionId: 'session-1',
        plan: {
          planId: 'default',
          planType: 'ITEMS',
          entries: [{ content: '更新后任务', priority: 'high', status: 'completed' }],
          content: null,
          path: null,
          updatedAt: '2026-12-03T00:00:00Z',
        },
      },
    });
    expect(screen.getByTestId('plan-list').textContent).toBe('default');

    emitSSE({
      type: 'plan:changed',
      data: {
        sessionId: 'session-1',
        plan: {
          planId: 'hotfix',
          planType: 'ITEMS',
          entries: [{ content: '热修', priority: 'high', status: 'pending' }],
          content: null,
          path: null,
          updatedAt: '2026-12-04T00:00:00Z',
        },
      },
    });
    expect(screen.getByTestId('plan-list').textContent).toBe('default,hotfix');

    emitSSE({ type: 'plan:removed', data: { sessionId: 'session-1', planId: 'hotfix' } });
    expect(screen.getByTestId('plan-list').textContent).toBe('default');

    // 幂等：移除未知 planId 无副作用
    emitSSE({ type: 'plan:removed', data: { sessionId: 'session-1', planId: 'missing' } });
    expect(screen.getByTestId('plan-list').textContent).toBe('default');
  });
});

describe('SessionView - 分叉与标题收敛（T-SXPW-SSE/TTL）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventSources.length = 0;
  });

  it('T-SXPW-FORK1 分叉成功跳转新会话并刷新首页聚合列表', async () => {
    mockQueries(makeSession());
    mockMutation.mockResolvedValue({ data: { forkSession: { session: { id: 'forked-session' } } } });
    const onForked = vi.fn();

    render(<SessionView sessionId="session-1" onForked={onForked} />);

    fireEvent.click(screen.getByTestId('session-fork'));
    await waitFor(() => expect(onForked).toHaveBeenCalledWith('forked-session'));
    expect(mockMutation).toHaveBeenCalledWith(expect.objectContaining({
      variables: { input: { sessionId: 'session-1' } },
      refetchQueries: expect.arrayContaining([{ query: HOME_OVERVIEW }]),
    }));
    expect(toast.success).toHaveBeenCalled();
  });

  it('T-SXPW-FORK2 分叉失败映射为中文提示且不跳转', async () => {
    mockQueries(makeSession());
    const onForked = vi.fn();

    mockMutation.mockRejectedValue(new Error('FORK_UNSUPPORTED'));
    const { unmount } = render(<SessionView sessionId="session-1" onForked={onForked} />);
    fireEvent.click(screen.getByTestId('session-fork'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('当前 Agent 不支持会话分叉'));
    unmount();

    mockMutation.mockRejectedValue(new Error('FORK_SOURCE_UNAVAILABLE'));
    render(<SessionView sessionId="session-1" onForked={onForked} />);
    fireEvent.click(screen.getByTestId('session-fork'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('分叉源会话不可用，请重试'));

    expect(onForked).not.toHaveBeenCalled();
  });

  it('T-SXPW-TTL1 改名以 Agent 归一化标题收敛到 Apollo cache 并刷新首页聚合列表', async () => {
    mockQueries(makeSession());
    mockMutation.mockResolvedValue({
      data: {
        updateSessionTitle: {
          session: { id: 'session-1', title: '归一化标题' },
          syncedToAgent: true,
        },
      },
    });
    mockCacheUpdateQuery.mockImplementation((_options, updater) => (
      updater({ session: makeSession() })
    ));

    render(<SessionView sessionId="session-1" />);

    fireEvent.click(screen.getByText('原始标题'));
    fireEvent.change(screen.getByTestId('session-title-input'), { target: { value: '  新标题  ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(mockMutation).toHaveBeenCalledWith(expect.objectContaining({
      variables: { input: { sessionId: 'session-1', title: '新标题' } },
      refetchQueries: expect.arrayContaining([
        { query: HOME_OVERVIEW },
        { query: GET_SESSIONS },
      ]),
    })));
    await waitFor(() => expect(mockCacheUpdateQuery).toHaveBeenCalled());
    const updated = mockCacheUpdateQuery.mock.results[0].value;
    expect(updated.session.title).toBe('归一化标题');
  });

  it('T-SXPW-FORK3 分叉来源不可读时展示降级徽标', () => {
    mockQueries(makeSession({
      forkedFromSessionId: 'source-1',
      title: '分叉会话标题',
    }));

    render(<SessionView sessionId="session-1" />);

    expect(screen.getByTestId('session-forked-from').textContent).toContain('分叉自 会话');
  });

  it('T-SXPW-RO1 只读会话隐藏改名与分叉写入口', () => {
    mockQueries(makeSession({ readOnlyReason: 'WORKSPACE_MISSING' }));

    render(<SessionView sessionId="session-1" />);

    expect(screen.queryByTestId('session-fork')).toBeNull();
    expect(screen.queryByTestId('session-handoff')).toBeNull();
    fireEvent.click(screen.getByText('原始标题'));
    expect(screen.queryByTestId('session-title-input')).toBeNull();
  });

  it('T-HOFW4 交接成功跳转新会话并刷新首页聚合列表', async () => {
    mockQueries(makeSession());
    mockMutation.mockResolvedValue({ data: { handoffSession: { session: { id: 'handoff-session' } } } });
    const onHandedOff = vi.fn();

    render(<SessionView sessionId="session-1" onHandedOff={onHandedOff} />);

    fireEvent.click(screen.getByTestId('session-handoff'));
    expect(screen.getByTestId('handoff-dialog-stub')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('handoff-stub-submit'));

    await waitFor(() => expect(onHandedOff).toHaveBeenCalledWith('handoff-session'));
    expect(mockMutation).toHaveBeenCalledWith(expect.objectContaining({
      variables: {
        input: {
          sourceSessionId: 'session-1',
          targetAcpServerType: 'codex',
          strategy: 'HYBRID',
          includeGitDiff: true,
        },
      },
      refetchQueries: expect.arrayContaining([{ query: HOME_OVERVIEW }, { query: GET_SESSIONS }]),
    }));
    expect(toast.success).toHaveBeenCalledWith('已交接到其他 Agent');
  });

  it('T-HOFW4 交接失败映射中文提示、不跳转且弹窗保留', async () => {
    mockQueries(makeSession());
    mockMutation.mockRejectedValue(new Error('HANDOFF_TARGET_UNAVAILABLE'));
    const onHandedOff = vi.fn();

    render(<SessionView sessionId="session-1" onHandedOff={onHandedOff} />);

    fireEvent.click(screen.getByTestId('session-handoff'));
    fireEvent.click(screen.getByTestId('handoff-stub-submit'));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('目标 Agent 当前不可用，请刷新后重试'));
    expect(onHandedOff).not.toHaveBeenCalled();
    expect(screen.getByTestId('handoff-dialog-stub')).toBeInTheDocument();
  });

  it('T-HOFW3 工作流节点会话与工作组角色会话隐藏交接入口', () => {
    mockQueries(makeSession({ workflowInstanceId: 'wf-1' }));
    const workflow = render(<SessionView sessionId="session-1" />);
    expect(screen.queryByTestId('session-handoff')).toBeNull();
    workflow.unmount();

    mockQueries(makeSession({ workgroupInstanceId: 'wg-1' }));
    render(<SessionView sessionId="session-1" />);
    expect(screen.queryByTestId('session-handoff')).toBeNull();
  });

  it('T-HOFW3 接力徽章点击回跳源会话', () => {
    mockQueries(makeSession({
      handedOffFromSessionId: 'source-1',
      title: '接力会话标题',
    }));
    const onOpenSession = vi.fn();

    render(<SessionView sessionId="session-1" onOpenSession={onOpenSession} />);

    fireEvent.click(screen.getByTestId('session-handed-off-from'));
    expect(onOpenSession).toHaveBeenCalledWith('source-1');
  });
});
