import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_CONTROLLERS, GET_SESSION } from '../../../graphql/queries';
import {
  REVERT_SESSION_TO_CHECKPOINT,
  UNDO_CHECKPOINT_REVERT,
} from '../../../graphql/mutations';
import { toast } from 'sonner';
import type { ControllerData, SessionData } from '../../../graphql/types';

const mockUseQuery = vi.fn();
const revertMock = vi.fn();
const undoMock = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (mutation: unknown) => {
    if (mutation === REVERT_SESSION_TO_CHECKPOINT) return [revertMock];
    if (mutation === UNDO_CHECKPOINT_REVERT) return [undoMock];
    return [vi.fn().mockResolvedValue({ data: {} })];
  },
  useApolloClient: () => ({
    query: vi.fn().mockResolvedValue({ data: null }),
    cache: { updateQuery: vi.fn() },
  }),
}));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));

interface MockMessage {
  id: string;
  checkpointId?: string | null;
  reverted?: boolean;
}

vi.mock('../MessageList', () => ({
  default: ({ messages, onRevertTurn }: {
    messages: MockMessage[];
    onRevertTurn?: (message: MockMessage) => void;
  }) => (
    <div data-testid="message-list">
      {messages.map((message) => (
        <div
          key={message.id}
          data-testid={`msg-${message.id}`}
          data-checkpoint-id={message.checkpointId ?? ''}
          data-reverted={message.reverted ? 'true' : 'false'}
        />
      ))}
      <button
        type="button"
        data-testid="mock-revert-trigger"
        onClick={() => { if (messages[0]) onRevertTurn?.(messages[0]); }}
      >
        回滚
      </button>
    </div>
  ),
}));

vi.mock('../InputBox', () => ({
  default: () => <div data-testid="mock-input-box" />,
}));

vi.mock('../ResumeConfirmDialog', () => ({ default: () => null }));

vi.mock('../RevertConfirmDialog', () => ({
  default: ({ open, checkpointId, onConfirm }: {
    open: boolean;
    checkpointId: string | null;
    onConfirm: (mode: string) => void | Promise<void>;
  }) => (open ? (
    <div data-testid="revert-dialog" data-checkpoint-id={checkpointId ?? ''}>
      <button type="button" data-testid="confirm-revert" onClick={() => void onConfirm('CODE_ONLY')}>
        确认
      </button>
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
    if (query === GET_SESSION) return { data: { session }, loading: false, refetch: vi.fn() };
    if (query === GET_CONTROLLERS) return { data: { controllers: [makeController()] }, loading: false };
    return { data: null, loading: false };
  });
}

function makeMessage(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    sessionId: 'session-1',
    direction: 'input',
    type: 'text',
    content: '第一轮需求',
    metadata: null,
    createdAt: '2026-12-08T10:00:00.000Z',
    ...overrides,
  };
}

describe('SessionView 轮次快照与回滚接线（#721）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    MockEventSource.instances = [];
    revertMock.mockResolvedValue({
      data: {
        revertSessionToCheckpoint: {
          success: true,
          preRevertCheckpointId: 'pre-1',
          restoredPromptText: '第一轮需求',
          error: null,
        },
      },
    });
    undoMock.mockResolvedValue({ data: { undoCheckpointRevert: true } });
  });

  it('T-CKW6 created 事件先于消息到达时缓存补丁，消息到达后免刷新出现入口（幂等）', async () => {
    mockQueries(makeSession());
    render(<SessionView sessionId="session-1" />);

    emit({
      type: 'checkpoint:changed',
      data: { sessionId: 'session-1', event: 'created', checkpoint: { id: 'ck-1', turnMessageId: 'm-1', turnSeq: 1 } },
    });
    expect(screen.queryByTestId('msg-m-1')).toBeNull();

    emit({ type: 'history', data: [makeMessage('m-1')] });
    await waitFor(() => {
      expect(screen.getByTestId('msg-m-1').getAttribute('data-checkpoint-id')).toBe('ck-1');
    });

    // 重复 created 事件幂等：不改变既有补丁
    emit({
      type: 'checkpoint:changed',
      data: { sessionId: 'session-1', event: 'created', checkpoint: { id: 'ck-1', turnMessageId: 'm-1', turnSeq: 1 } },
    });
    expect(screen.getByTestId('msg-m-1').getAttribute('data-checkpoint-id')).toBe('ck-1');
  });

  it('T-CKW6 reverted 事件按 revertedMessageIds 局部 patch 折叠标记', async () => {
    mockQueries(makeSession());
    render(<SessionView sessionId="session-1" />);

    emit({ type: 'history', data: [makeMessage('m-1'), makeMessage('m-2', { direction: 'output' })] });
    expect(screen.getByTestId('msg-m-1').getAttribute('data-reverted')).toBe('false');

    emit({
      type: 'checkpoint:changed',
      data: { sessionId: 'session-1', event: 'reverted', revertedMessageIds: ['m-1', 'm-2'] },
    });

    await waitFor(() => {
      expect(screen.getByTestId('msg-m-1').getAttribute('data-reverted')).toBe('true');
      expect(screen.getByTestId('msg-m-2').getAttribute('data-reverted')).toBe('true');
    });
  });

  it('T-CKW6 仅回滚代码成功 Toast 提供「撤销回滚」action，点击调用 undo Mutation', async () => {
    mockQueries(makeSession());
    render(<SessionView sessionId="session-1" />);

    emit({ type: 'history', data: [makeMessage('m-1', { checkpointId: 'ck-1' })] });
    await waitFor(() => {
      expect(screen.getByTestId('msg-m-1').getAttribute('data-checkpoint-id')).toBe('ck-1');
    });

    fireEvent.click(screen.getByTestId('mock-revert-trigger'));
    expect(screen.getByTestId('revert-dialog').getAttribute('data-checkpoint-id')).toBe('ck-1');

    fireEvent.click(screen.getByTestId('confirm-revert'));
    await waitFor(() => {
      expect(revertMock).toHaveBeenCalledWith({
        variables: { sessionId: 'session-1', checkpointId: 'ck-1', mode: 'CODE_ONLY' },
      });
    });

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('已回滚到该轮次代码', expect.objectContaining({
        action: expect.objectContaining({ label: '撤销回滚' }),
      }));
    });
    // 成功后弹窗关闭
    expect(screen.queryByTestId('revert-dialog')).toBeNull();

    const successCall = vi.mocked(toast.success).mock.calls.find((call) => call[0] === '已回滚到该轮次代码');
    const action = (successCall?.[1] as { action?: { onClick: () => void } } | undefined)?.action;
    expect(action).toBeDefined();
    await act(async () => { action?.onClick(); });

    await waitFor(() => {
      expect(undoMock).toHaveBeenCalledWith({
        variables: { sessionId: 'session-1', preRevertCheckpointId: 'pre-1' },
      });
    });
  });

  it('T-CKW6 rebuild-failed 事件提示失败原因且不宣称成功', async () => {
    mockQueries(makeSession());
    render(<SessionView sessionId="session-1" />);

    emit({
      type: 'checkpoint:changed',
      data: { sessionId: 'session-1', event: 'rebuild-failed', error: 'ACP 运行时重建失败' },
    });

    expect(vi.mocked(toast.error)).toHaveBeenCalledWith('ACP 运行时重建失败');
    expect(toast.success).not.toHaveBeenCalled();
  });
});
