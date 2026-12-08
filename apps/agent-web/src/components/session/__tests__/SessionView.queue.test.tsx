import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_CONTROLLERS, GET_SESSION } from '../../../graphql/queries';
import {
  ENQUEUE_SESSION_PROMPT,
  REMOVE_QUEUED_PROMPT,
  DISPATCH_QUEUED_PROMPT,
  STEER_SESSION,
} from '../../../graphql/mutations';
import { toast } from 'sonner';
import type { ControllerData, SessionData, QueuedPromptData } from '../../../graphql/types';

const mockUseQuery = vi.fn();
const enqueueMock = vi.fn();
const removeMock = vi.fn();
const dispatchMock = vi.fn();
const steerMock = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (mutation: unknown) => {
    if (mutation === ENQUEUE_SESSION_PROMPT) return [enqueueMock];
    if (mutation === REMOVE_QUEUED_PROMPT) return [removeMock];
    if (mutation === DISPATCH_QUEUED_PROMPT) return [dispatchMock];
    if (mutation === STEER_SESSION) return [steerMock];
    return [vi.fn().mockResolvedValue({ data: {} })];
  },
  useApolloClient: () => ({ query: vi.fn() }),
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
    if (query === GET_SESSION) return { data: { session }, loading: false };
    if (query === GET_CONTROLLERS) return { data: { controllers: [makeController()] }, loading: false };
    return { data: null, loading: false };
  });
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
  });

  it('T-PQW1: GraphQL 初始化队列，SSE queue:changed 全量覆盖', () => {
    mockQueries(makeSession({ queuedPrompts: [makeQueuedPrompt('a')] }));
    render(<SessionView sessionId="session-1" />);

    expect(screen.getByTestId('queued-prompt-bar')).toBeDefined();
    expect(screen.getByText('待发 1 条')).toBeDefined();

    emit({ type: 'queue:changed', data: { sessionId: 'session-1', queuedPrompts: [makeQueuedPrompt('b'), makeQueuedPrompt('c')] } });
    expect(screen.getByText('待发 2 条')).toBeDefined();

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
    expect(screen.queryByText(/设置配置项失败/)).toBeNull();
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
});
