import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_CONTROLLERS, GET_SESSION } from '../../../graphql/queries';
import type { ControllerData, SessionData } from '../../../graphql/types';
import { toast } from 'sonner';

const mockUseQuery = vi.fn();
const mockCacheUpdateQuery = vi.fn();

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
  },
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn().mockResolvedValue({ data: {} })],
  useApolloClient: () => ({
    query: vi.fn(),
    cache: { updateQuery: mockCacheUpdateQuery },
  }),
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
    title: '会话一',
    externalSessionId: null,
    cwd: '/root/workspace',
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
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
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === GET_SESSION) {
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

function warningMessages(): string[] {
  return vi.mocked(toast.warning).mock.calls.map((call) => String(call[0]));
}

describe('SessionView 模型接入方式（T-PRVW-TOAST）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    eventSources.length = 0;
  });

  it('SSE 下发 providerAccessMode=fallback 时一次性提示回退，并写回会话缓存', () => {
    mockQueries(makeSession({ modelAccessMode: 'PROTOCOL' }));
    render(<SessionView sessionId="session-1" />);

    emitSSE({
      type: 'status',
      data: { sessionId: 'session-1', status: 'idling', providerAccessMode: 'fallback' },
    });

    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(warningMessages()[0]).toContain('回退');
    expect(warningMessages()[0]).toContain('传统配置同步');

    // 接入方式写回 GET_SESSION 缓存，能力清单标识同步更新
    expect(mockCacheUpdateQuery).toHaveBeenCalled();
    const [, updater] = mockCacheUpdateQuery.mock.calls.at(-1) as [unknown, (prev: unknown) => unknown];
    const next = updater({ session: makeSession({ modelAccessMode: 'PROTOCOL' }) }) as {
      session: SessionData;
    };
    expect(next.session.modelAccessMode).toBe('FALLBACK');
  });

  it('同一回退态跨无关 re-render 不重复提示', () => {
    mockQueries(makeSession({ modelAccessMode: 'FALLBACK' }));
    render(<SessionView sessionId="session-1" />);
    expect(toast.warning).toHaveBeenCalledTimes(1);

    // 无关状态刷新（title/status 变化，不改变接入方式）触发 re-render
    emitSSE({
      type: 'status',
      data: { sessionId: 'session-1', status: 'running', title: '新标题' },
    });
    emitSSE({
      type: 'status',
      data: { sessionId: 'session-1', status: 'idling' },
    });

    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it('回退 → 恢复 → 再次回退时重新提示（去重只在同一回退态内生效）', () => {
    mockQueries(makeSession({ modelAccessMode: 'PROTOCOL' }));
    render(<SessionView sessionId="session-1" />);

    emitSSE({
      type: 'status',
      data: { sessionId: 'session-1', status: 'idling', providerAccessMode: 'fallback' },
    });
    expect(toast.warning).toHaveBeenCalledTimes(1);

    emitSSE({
      type: 'status',
      data: { sessionId: 'session-1', status: 'idling', providerAccessMode: 'protocol' },
    });
    expect(toast.warning).toHaveBeenCalledTimes(1);

    emitSSE({
      type: 'status',
      data: { sessionId: 'session-1', status: 'idling', providerAccessMode: 'fallback' },
    });
    expect(toast.warning).toHaveBeenCalledTimes(2);
  });

  it('protocol / file-sync 不触发回退提示', () => {
    mockQueries(makeSession({ modelAccessMode: 'PROTOCOL' }));
    render(<SessionView sessionId="session-1" />);

    emitSSE({
      type: 'status',
      data: { sessionId: 'session-1', status: 'idling', providerAccessMode: 'file-sync' },
    });
    emitSSE({
      type: 'status',
      data: { sessionId: 'session-1', status: 'idling', providerAccessMode: 'protocol' },
    });

    expect(toast.warning).not.toHaveBeenCalled();
  });

  it('重复下发同一回退事件不重复提示（状态未变化不重跑 effect）', () => {
    mockQueries(makeSession({ modelAccessMode: 'PROTOCOL' }));
    render(<SessionView sessionId="session-1" />);

    const payload = {
      type: 'status',
      data: { sessionId: 'session-1', status: 'idling', providerAccessMode: 'fallback' },
    };
    emitSSE(payload);
    emitSSE(payload);
    emitSSE(payload);

    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it('首屏即已回退（GET_SESSION.modelAccessMode=FALLBACK）时提示一次', () => {
    mockQueries(makeSession({ modelAccessMode: 'FALLBACK' }));
    render(<SessionView sessionId="session-1" />);

    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(warningMessages()[0]).toContain('已回退');
  });
});
