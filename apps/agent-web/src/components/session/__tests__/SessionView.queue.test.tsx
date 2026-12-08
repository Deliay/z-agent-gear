import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_CONTROLLERS, GET_SESSION } from '../../../graphql/queries';
import {
  ENQUEUE_SESSION_PROMPT,
  REMOVE_QUEUED_PROMPT,
  DISPATCH_QUEUED_PROMPT,
  STEER_SESSION,
  UPDATE_QUEUED_PROMPT,
} from '../../../graphql/mutations';
import { toast } from 'sonner';
import type { ControllerData, SessionData, QueuedPromptData } from '../../../graphql/types';

const mockUseQuery = vi.fn();
const enqueueMock = vi.fn();
const removeMock = vi.fn();
const dispatchMock = vi.fn();
const steerMock = vi.fn();
const updateMock = vi.fn();
const clientQueryMock = vi.fn();
const cacheUpdateMock = vi.fn();
const refetchSessionMock = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (mutation: unknown) => {
    if (mutation === ENQUEUE_SESSION_PROMPT) return [enqueueMock];
    if (mutation === REMOVE_QUEUED_PROMPT) return [removeMock];
    if (mutation === DISPATCH_QUEUED_PROMPT) return [dispatchMock];
    if (mutation === STEER_SESSION) return [steerMock];
    if (mutation === UPDATE_QUEUED_PROMPT) return [updateMock];
    return [vi.fn().mockResolvedValue({ data: {} })];
  },
  useApolloClient: () => ({
    query: clientQueryMock,
    cache: { updateQuery: cacheUpdateMock },
  }),
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));

vi.mock('../MessageList', () => ({
  default: () => <div data-testid="message-list">历史消息</div>,
}));

vi.mock('../InputBox', () => ({
  default: ({ onEnqueue }: { onEnqueue?: (parts: unknown[]) => Promise<boolean> }) => (
    <button
      type="button"
      data-testid="mock-enqueue"
      onClick={() => void onEnqueue?.([{ id: 'p1', type: 'text', text: '排队内容' }])}
    >
      加入队列
    </button>
  ),
}));

vi.mock('../ResumeConfirmDialog', () => ({ default: () => null }));

vi.mock('../QueuedPromptEditDialog', () => ({
  default: ({ open, onSave }: {
    open: boolean;
    onSave: (content: string, parts: unknown[] | undefined) => Promise<boolean>;
  }) => (open ? (
    <div data-testid="edit-dialog">
      <button type="button" data-testid="save-keep-parts" onClick={() => void onSave('新内容', undefined)}>keep</button>
      <button type="button" data-testid="save-clear-parts" onClick={() => void onSave('新内容', [])}>clear</button>
    </div>
  ) : null),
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

vi.stubGlobal('EventSource', MockEventSource);

function emit(payload: unknown) {
  const source = MockEventSource.instances[MockEventSource.instances.length - 1];
  expect(source).toBeDefined();
  act(() => {
    source.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  });
}

function makeQueuedPrompt(id: string, overrides: Partial<QueuedPromptData> = {}): QueuedPromptData {
  return {
    id,
    sessionId: 'session-1',
    content: `队列内容 ${id}`,
    parts: [{ type: 'text', text: `队列内容 ${id}` }],
    mode: 'QUEUE',
    status: 'PENDING',
    error: null,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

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
    queuedPrompts: [],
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
    if (query === GET_SESSION) return { data: { session }, loading: false, refetch: refetchSessionMock };
    if (query === GET_CONTROLLERS) return { data: { controllers: [makeController()] }, loading: false };
    return { data: null, loading: false };
  });
}

function expectQueueCount(count: number) {
  const bar = screen.getByTestId('queued-prompt-bar');
  expect(bar.textContent).toContain(`待发 ${count} 条`);
}

describe('SessionView 待发队列接线（T-PQW1/7/8）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    MockEventSource.instances = [];
    enqueueMock.mockResolvedValue({ data: {} });
    removeMock.mockResolvedValue({ data: { removeQueuedPrompt: true } });
    dispatchMock.mockResolvedValue({ data: { dispatchQueuedPrompt: null } });
    steerMock.mockResolvedValue({ data: {} });
    updateMock.mockResolvedValue({ data: {} });
    clientQueryMock.mockReset().mockResolvedValue({ data: null });
    cacheUpdateMock.mockReset();
    refetchSessionMock.mockReset().mockResolvedValue({ data: null });
  });

  it('T-PQW1: GraphQL 初始化队列，SSE queue:changed 全量覆盖', () => {
    mockQueries(makeSession({ queuedPrompts: [makeQueuedPrompt('a')] }));
    render(<SessionView sessionId="session-1" />);

    expect(screen.getByTestId('queued-prompt-bar')).toBeDefined();
    expectQueueCount(1);

    emit({ type: 'queue:changed', data: { sessionId: 'session-1', queuedPrompts: [makeQueuedPrompt('b'), makeQueuedPrompt('c')] } });
    expectQueueCount(2);

    emit({ type: 'queue:changed', data: { sessionId: 'session-1', queuedPrompts: [] } });
    expect(screen.queryByTestId('queued-prompt-bar')).toBeNull();
  });

  it('T-PQW7: queue:error 按 kind 弹 toast，不写配置项错误链路', () => {
    mockQueries(makeSession({ queuedPrompts: [makeQueuedPrompt('a')] }));
    render(<SessionView sessionId="session-1" />);

    emit({
      type: 'queue:error',
      data: {
        sessionId: 'session-1',
        queuedPromptId: 'a',
        kind: 'steer_timeout',
        message: '未能安全中断当前生成，纠偏内容已保留在队首',
      },
    });

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('未能安全中断当前生成，纠偏内容已保留在队首');
    expect(screen.getByTestId('queued-prompt-error').textContent).toContain('随本轮结束优先发送');
    expect(screen.queryByText(/设置配置项失败/)).toBeNull();

    // dispatch_failed 不得覆盖仍在队列中的 steer_timeout 提示
    emit({
      type: 'queue:error',
      data: { sessionId: 'session-1', queuedPromptId: 'b', kind: 'dispatch_failed', message: '派发失败，已取消该条' },
    });
    expect(screen.getByTestId('queued-prompt-error').textContent).toContain('随本轮结束优先发送');

    // 对应 STEER 项离队后提示自动清除
    emit({ type: 'queue:changed', data: { sessionId: 'session-1', queuedPrompts: [makeQueuedPrompt('b')] } });
    expect(screen.queryByTestId('queued-prompt-error')).toBeNull();
  });

  it('T-PQW4~6: 队列条删除 / 立即纠偏调用对应 Mutation', async () => {
    mockQueries(makeSession({ queuedPrompts: [makeQueuedPrompt('a')] }));
    render(<SessionView sessionId="session-1" />);

    fireEvent.click(screen.getByTestId('queued-prompt-toggle'));
    fireEvent.click(screen.getByTestId('queued-prompt-remove'));
    await waitFor(() =>
      expect(removeMock).toHaveBeenCalledWith({ variables: { sessionId: 'session-1', queuedPromptId: 'a' } }),
    );

    fireEvent.click(screen.getByTestId('queued-prompt-steer'));
    await waitFor(() =>
      expect(steerMock).toHaveBeenCalledWith({ variables: { sessionId: 'session-1', queuedPromptId: 'a' } }),
    );
  });

  it('T-PQW1/8: 运行中入队调用 enqueue，恢复提示「继续发送」调用 dispatch', async () => {
    mockQueries(makeSession({ status: 'running', queuedPrompts: [makeQueuedPrompt('a')] }));
    render(<SessionView sessionId="session-1" />);

    fireEvent.click(screen.getByTestId('mock-enqueue'));
    await waitFor(() =>
      expect(enqueueMock).toHaveBeenCalledWith({
        variables: {
          sessionId: 'session-1',
          content: '排队内容',
          parts: [{ type: 'text', text: '排队内容' }],
        },
      }),
    );

    fireEvent.click(screen.getByTestId('queued-prompt-toggle'));
    fireEvent.click(screen.getByTestId('queued-prompt-send-next'));
    await waitFor(() =>
      expect(dispatchMock).toHaveBeenCalledWith({ variables: { sessionId: 'session-1' } }),
    );
  });

  it('T-PQW3: QUEUE_FULL 时提示上限并保留输入（入队失败返回 false）', async () => {
    enqueueMock.mockRejectedValueOnce(new Error('queue is full'));
    mockQueries(makeSession({ status: 'running', queuedPrompts: [] }));
    // InputBox 被 mock 为按钮；此处验证错误映射 toast，UI 输入保留由 InputBox 单测覆盖
    render(<SessionView sessionId="session-1" />);
    fireEvent.click(screen.getByTestId('mock-enqueue'));
    await waitFor(() =>
      expect(vi.mocked(toast.error)).toHaveBeenCalledWith('待发队列已满（最多 20 条），请先删除部分消息或等待发送。'),
    );
  });

  it('P1 回归：SSE 队列快照不被 Apollo 旧缓存（title:changed spread）回写覆盖', () => {
    const stale = makeQueuedPrompt('a');
    const staleList = [stale];
    const session = makeSession({ queuedPrompts: staleList });
    mockQueries(session);
    const { rerender } = render(<SessionView sessionId="session-1" />);
    expectQueueCount(1);

    emit({ type: 'queue:changed', data: { sessionId: 'session-1', queuedPrompts: [makeQueuedPrompt('b'), makeQueuedPrompt('c')] } });
    expectQueueCount(2);

    // 模拟 title:changed / status 等 updateQuery：只 spread 新 session 对象，queuedPrompts 仍是加载期旧数组
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === GET_SESSION) {
        return { data: { session: { ...session, title: '新标题', queuedPrompts: staleList } }, loading: false, refetch: refetchSessionMock };
      }
      if (query === GET_CONTROLLERS) return { data: { controllers: [makeController()] }, loading: false };
      return { data: null, loading: false };
    });
    rerender(<SessionView sessionId="session-1" />);

    expectQueueCount(2);
  });

  it('P1 回归：恢复时队列为空 → 之后入队不得出现恢复确认条', async () => {
    mockQueries(makeSession({ status: 'ended', queuedPrompts: [] }));
    render(<SessionView sessionId="session-1" />);

    fireEvent.click(screen.getAllByRole('button', { name: '继续' })[0]!);
    await waitFor(() => expect(screen.getByRole('button', { name: /继续中/ })).toBeTruthy());

    emit({ type: 'queue:changed', data: { sessionId: 'session-1', queuedPrompts: [makeQueuedPrompt('a')] } });
    expectQueueCount(1);
    expect(screen.queryByTestId('queued-prompt-resume-hint')).toBeNull();

    fireEvent.click(screen.getByTestId('mock-enqueue'));
    await waitFor(() => expect(enqueueMock).toHaveBeenCalled());
    expect(screen.queryByTestId('queued-prompt-resume-hint')).toBeNull();
  });

  it('P1 回归：恢复时队列非空才高亮确认条；dispatch 返回 null 连点静默保留，成功才收起', async () => {
    mockQueries(makeSession({ status: 'ended', queuedPrompts: [makeQueuedPrompt('a')] }));
    render(<SessionView sessionId="session-1" />);

    fireEvent.click(screen.getAllByRole('button', { name: '继续' })[0]!);
    await waitFor(() => expect(screen.getByTestId('queued-prompt-resume-hint')).toBeDefined());

    fireEvent.click(screen.getByTestId('queued-prompt-continue'));
    await waitFor(() => expect(dispatchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('queued-prompt-resume-hint')).toBeDefined();

    fireEvent.click(screen.getByTestId('queued-prompt-continue'));
    await waitFor(() => expect(dispatchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('queued-prompt-resume-hint')).toBeDefined();

    dispatchMock.mockResolvedValueOnce({ data: { dispatchQueuedPrompt: makeQueuedPrompt('a', { status: 'DISPATCHING' }) } });
    fireEvent.click(screen.getByTestId('queued-prompt-continue'));
    await waitFor(() => expect(screen.queryByTestId('queued-prompt-resume-hint')).toBeNull());
  });

  it('T-PQW7: QUEUED_PROMPT_NOT_FOUND 冲突时刷新队列快照', async () => {
    removeMock.mockRejectedValueOnce(new Error('queued prompt not found or already dispatched'));
    mockQueries(makeSession({ queuedPrompts: [makeQueuedPrompt('a')] }));
    clientQueryMock.mockResolvedValueOnce({
      data: { session: makeSession({ queuedPrompts: [makeQueuedPrompt('b')] }) },
    });
    render(<SessionView sessionId="session-1" />);

    fireEvent.click(screen.getByTestId('queued-prompt-toggle'));
    fireEvent.click(screen.getByTestId('queued-prompt-remove'));

    await waitFor(() => expect(clientQueryMock).toHaveBeenCalledWith(
      expect.objectContaining({ query: GET_SESSION, variables: { id: 'session-1' }, fetchPolicy: 'no-cache' }),
    ));
    await waitFor(() => {
      const items = screen.getAllByTestId('queued-prompt-item');
      expect(items).toHaveLength(1);
      expect(items[0]?.getAttribute('data-prompt-id')).toBe('b');
    });
    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('该消息已被发送或删除，队列已刷新。');
  });

  it('P2 回归：cache-and-network refetch（loading=true 且有 data）不卸载输入区', () => {
    const session = makeSession({ queuedPrompts: [makeQueuedPrompt('a')] });
    mockUseQuery.mockImplementation((query: unknown) => {
      if (query === GET_SESSION) return { data: { session }, loading: true, refetch: refetchSessionMock };
      if (query === GET_CONTROLLERS) return { data: { controllers: [makeController()] }, loading: false };
      return { data: null, loading: false };
    });
    render(<SessionView sessionId="session-1" />);
    expect(screen.getByTestId('mock-enqueue')).toBeInTheDocument();
    expect(screen.getByTestId('queued-prompt-bar')).toBeInTheDocument();
  });

  it('P3 返工: 编辑保存接线——parts 缺省不传、显式 [] 原样传（D15）', async () => {
    mockQueries(makeSession({ queuedPrompts: [makeQueuedPrompt('a')] }));
    render(<SessionView sessionId="session-1" />);

    fireEvent.click(screen.getByTestId('queued-prompt-toggle'));
    fireEvent.click(screen.getByTestId('queued-prompt-edit'));
    expect(screen.getByTestId('edit-dialog')).toBeDefined();

    fireEvent.click(screen.getByTestId('save-keep-parts'));
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith({
      variables: { sessionId: 'session-1', queuedPromptId: 'a', content: '新内容' },
    }));
    expect(updateMock.mock.calls[0]?.[0].variables).not.toHaveProperty('parts');

    fireEvent.click(screen.getByTestId('save-clear-parts'));
    await waitFor(() => expect(updateMock).toHaveBeenCalledWith({
      variables: { sessionId: 'session-1', queuedPromptId: 'a', content: '新内容', parts: [] },
    }));
  });

  it('P2 返工: steer_timeout 真实载荷（id=null）展示常驻提示，STEER 项离队后自动清除', () => {
    mockQueries(makeSession({ queuedPrompts: [makeQueuedPrompt('steer-1', { mode: 'STEER' })] }));
    render(<SessionView sessionId="session-1" />);

    emit({
      type: 'queue:error',
      data: { sessionId: 'session-1', queuedPromptId: null, kind: 'steer_timeout', message: '纠偏超时' },
    });
    expect(screen.getByTestId('queued-prompt-error').textContent).toContain('随本轮结束优先发送');

    emit({ type: 'queue:changed', data: { sessionId: 'session-1', queuedPrompts: [makeQueuedPrompt('q-1')] } });
    expect(screen.queryByTestId('queued-prompt-error')).toBeNull();
  });

  it('P3 返工: 未知/遮蔽错误统一中文兜底，不透出 internal error', async () => {
    enqueueMock.mockRejectedValueOnce(new Error('internal error'));
    mockQueries(makeSession({ status: 'running', queuedPrompts: [] }));
    render(<SessionView sessionId="session-1" />);
    fireEvent.click(screen.getByTestId('mock-enqueue'));
    await waitFor(() => expect(vi.mocked(toast.error)).toHaveBeenCalledWith('操作失败，请重试'));
  });

  it('P3 返工: 编辑目标已被派发/删除时刷新快照并关闭弹窗', async () => {
    updateMock.mockRejectedValueOnce(new Error('queued prompt not found or already dispatched'));
    mockQueries(makeSession({ queuedPrompts: [makeQueuedPrompt('a')] }));
    clientQueryMock.mockResolvedValueOnce({ data: { session: makeSession({ queuedPrompts: [] }) } });
    render(<SessionView sessionId="session-1" />);

    fireEvent.click(screen.getByTestId('queued-prompt-toggle'));
    fireEvent.click(screen.getByTestId('queued-prompt-edit'));
    expect(screen.getByTestId('edit-dialog')).toBeDefined();
    fireEvent.click(screen.getByTestId('save-keep-parts'));

    await waitFor(() => expect(screen.queryByTestId('edit-dialog')).toBeNull());
    expect(clientQueryMock).toHaveBeenCalled();
  });
});
