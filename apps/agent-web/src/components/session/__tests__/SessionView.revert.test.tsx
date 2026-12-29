import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_CONTROLLERS, GET_SESSION } from '../../../graphql/queries';
import {
  REVERT_SESSION_TO_CHECKPOINT,
  UNDO_CHECKPOINT_REVERT,
  SEND_SESSION_MESSAGE,
} from '../../../graphql/mutations';
import { toast } from 'sonner';
import { getPromptComposer } from '../../../stores/prompt-composer';
import type { ControllerData, SessionData } from '../../../graphql/types';

const mockUseQuery = vi.fn();
const revertMock = vi.fn();
const undoMock = vi.fn();
const sendMock = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (mutation: unknown) => {
    if (mutation === REVERT_SESSION_TO_CHECKPOINT) return [revertMock];
    if (mutation === UNDO_CHECKPOINT_REVERT) return [undoMock];
    if (mutation === SEND_SESSION_MESSAGE) return [sendMock];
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
      <div data-testid="revert-handler" data-enabled={onRevertTurn ? 'true' : 'false'} />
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

vi.mock('../ResumeConfirmDialog', () => ({ default: () => null }));

vi.mock('../RevertConfirmDialog', () => ({
  default: ({ open, checkpointId, onConfirm }: {
    open: boolean;
    checkpointId: string | null;
    onConfirm: (mode: string) => void | Promise<void>;
  }) => (open ? (
    <div data-testid="revert-dialog" data-checkpoint-id={checkpointId ?? ''}>
      <button type="button" data-testid="confirm-revert" onClick={() => void onConfirm('CODE_ONLY')}>
        确认仅代码
      </button>
      <button
        type="button"
        data-testid="confirm-revert-conversation"
        onClick={() => void onConfirm('CODE_AND_CONVERSATION')}
      >
        确认代码与对话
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

async function openRevertDialog() {
  emit({ type: 'history', data: [makeMessage('m-1', { checkpointId: 'ck-1' })] });
  await waitFor(() => {
    expect(screen.getByTestId('msg-m-1').getAttribute('data-checkpoint-id')).toBe('ck-1');
  });
  fireEvent.click(screen.getByTestId('mock-revert-trigger'));
  expect(screen.getByTestId('revert-dialog').getAttribute('data-checkpoint-id')).toBe('ck-1');
}

describe('SessionView 轮次快照与回滚接线（#721）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    MockEventSource.instances = [];
    sendMock.mockResolvedValue({ data: {} });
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
    await openRevertDialog();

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

  it('T-CKW6 CODE_AND_CONVERSATION 成功将 restoredPromptText 回填 InputBox；缺失原文给 warning', async () => {
    mockQueries(makeSession());
    render(<SessionView sessionId="session-1" />);
    await openRevertDialog();

    fireEvent.click(screen.getByTestId('confirm-revert-conversation'));
    await waitFor(() => {
      expect((screen.getByPlaceholderText(/输入消息/) as HTMLTextAreaElement).value).toBe('第一轮需求');
    });
    expect(vi.mocked(toast.success)).toHaveBeenCalledWith('已回滚代码与对话');

    // 目标轮次原文缺失：不覆盖输入框，明确提示手动输入
    revertMock.mockResolvedValue({
      data: {
        revertSessionToCheckpoint: {
          success: true,
          preRevertCheckpointId: 'pre-2',
          restoredPromptText: null,
          error: null,
        },
      },
    });
    fireEvent.change(screen.getByPlaceholderText(/输入消息/), { target: { value: '' } });
    await openRevertDialog();
    fireEvent.click(screen.getByTestId('confirm-revert-conversation'));
    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalledWith('未找到该轮原消息，可手动输入后重新发送');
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

  it('T-CKW6 undone 事件为显式 no-op（notice 由消息流刷新），不误报错误', () => {
    mockQueries(makeSession());
    render(<SessionView sessionId="session-1" />);

    emit({
      type: 'checkpoint:changed',
      data: { sessionId: 'session-1', event: 'undone', preRevertCheckpointId: 'pre-1' },
    });

    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('T-CKW7 回滚在途发送失败：提示中文、恢复 textarea 与 composer 片段、不清空草稿', async () => {
    mockQueries(makeSession());
    sendMock.mockRejectedValue(new Error('revert in progress'));
    render(<SessionView sessionId="session-1" />);

    const textarea = screen.getByPlaceholderText(/输入消息/) as HTMLTextAreaElement;
    const composer = getPromptComposer('session-1');
    // 默认折叠：先聚焦展开再输入/发送
    fireEvent.focus(textarea);
    fireEvent.change(textarea, { target: { value: '回滚期间发送的消息' } });
    act(() => {
      composer.appendPart({ id: 'img-1', type: 'image', data: 'AAAA', mimeType: 'image/png', name: 'one.png' });
    });

    await waitFor(() => {
      expect((screen.getByTestId('input-send') as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(screen.getByTestId('input-send'));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('当前会话正在回滚，请稍候再试。');
    });
    expect(textarea.value).toBe('回滚期间发送的消息');
    expect(composer.getSnapshot().parts.map((part) => part.id)).toEqual(['img-1']);
  });

  it('T-CKW7 回滚 Mutation 白名单错误映射中文；未知英文回落中文兜底', async () => {
    mockQueries(makeSession());
    revertMock.mockRejectedValue(new Error('checkpoint has no turn message'));
    render(<SessionView sessionId="session-1" />);
    await openRevertDialog();

    fireEvent.click(screen.getByTestId('confirm-revert'));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('该轮次缺少原始消息，无法回填；可手动输入后重新发送。');
    });

    revertMock.mockRejectedValue(new Error('internal error'));
    fireEvent.click(screen.getByTestId('confirm-revert'));
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('回滚失败，请稍后重试。');
    });
  });

  it('T-CKW7 payload.success=false 与 SSE rebuild-failed 同因只提示一次（去重）', async () => {
    mockQueries(makeSession());
    revertMock.mockResolvedValue({
      data: {
        revertSessionToCheckpoint: {
          success: false,
          preRevertCheckpointId: null,
          restoredPromptText: null,
          error: 'acp rebuild failed',
        },
      },
    });
    render(<SessionView sessionId="session-1" />);
    await openRevertDialog();

    fireEvent.click(screen.getByTestId('confirm-revert'));
    const message = '回滚失败，代码已自动恢复到回滚前状态。';
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(message);
    });

    emit({
      type: 'checkpoint:changed',
      data: { sessionId: 'session-1', event: 'rebuild-failed', error: 'acp rebuild failed' },
    });

    const failureToasts = vi.mocked(toast.error).mock.calls.filter((call) => call[0] === message);
    expect(failureToasts).toHaveLength(1);
  });

  it('T-CKW1 只读会话不提供回滚入口（onRevertTurn 不挂载）', () => {
    mockQueries(makeSession({ readOnlyReason: 'WORKSPACE_MISSING' }));
    render(<SessionView sessionId="session-1" />);

    expect(screen.getByTestId('revert-handler').getAttribute('data-enabled')).toBe('false');
  });
});
