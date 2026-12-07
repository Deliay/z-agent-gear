import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import SessionView from '../SessionView';
import {
  GET_CONTROLLERS,
  GET_SESSION,
  GET_SESSION_INTERACTIONS,
  GET_SESSION_SUBAGENTS,
  GET_SESSION_TERMINALS,
} from '../../../graphql/queries';

const mockUseQuery = vi.fn();
const mockTerminalRefetch = vi.fn();
const mockClient = { query: vi.fn(), cache: { updateQuery: vi.fn() } };

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn().mockResolvedValue({ data: {} })],
  useApolloClient: () => mockClient,
}));

vi.mock('../MessageList', () => ({ default: () => null }));
vi.mock('../InputBox', () => ({ default: () => <textarea data-testid="input-box" /> }));
vi.mock('../ResumeConfirmDialog', () => ({ default: () => null }));

class MockEventSource {
  static instances: MockEventSource[] = [];
  onopen: (() => void) | null = null;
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

function makeSession() {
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
    createdAt: '2026-12-06T00:00:00Z',
    updatedAt: '2026-12-06T00:00:00Z',
    endedAt: null,
  };
}

function installQueryMocks() {
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === GET_SESSION) {
      return { data: { session: makeSession() }, loading: false, refetch: vi.fn() };
    }
    if (query === GET_CONTROLLERS) return { data: { controllers: [] }, loading: false };
    if (query === GET_SESSION_INTERACTIONS) {
      return { data: { sessionInteractions: [] }, loading: false, refetch: vi.fn() };
    }
    if (query === GET_SESSION_SUBAGENTS) {
      return { data: { sessionSubagents: [] }, loading: false };
    }
    if (query === GET_SESSION_TERMINALS) {
      return { data: { sessionTerminals: [] }, loading: false, refetch: mockTerminalRefetch };
    }
    return { data: null, loading: false };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  MockEventSource.instances = [];
  installQueryMocks();
});

describe('SessionView 只读终端断线重连基线对齐（T-TSW-RC）', () => {
  it('T-TSW-RC1 首次连接不重复查询，重连后以服务端快照重新对齐', async () => {
    render(<SessionView sessionId="session-1" />);
    await waitFor(() => expect(MockEventSource.instances.length).toBeGreaterThan(0));
    const source = MockEventSource.instances[MockEventSource.instances.length - 1];

    act(() => source.onopen?.());
    expect(mockTerminalRefetch).not.toHaveBeenCalled();

    // 断线 → EventSource 自动重连并再次 onopen：显式拉取终端基线
    act(() => source.onerror?.());
    act(() => source.onopen?.());
    expect(mockTerminalRefetch).toHaveBeenCalledTimes(1);
  });
});
