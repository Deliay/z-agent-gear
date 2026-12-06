import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import SessionView from '../SessionView';
import {
  GET_CONTROLLERS,
  GET_SESSION,
  GET_SESSION_INTERACTIONS,
  GET_SESSION_SUBAGENTS,
} from '../../../graphql/queries';
import type { ControllerData, SessionData, SubagentNodeData } from '../../../graphql/types';

const mockUseQuery = vi.fn();
const mockClient = { query: vi.fn(), cache: { updateQuery: vi.fn() } };

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn().mockResolvedValue({ data: {} })],
  useApolloClient: () => mockClient,
}));

vi.mock('../MessageList', () => ({
  default: ({
    messages,
    subagentNodes,
  }: {
    messages: Array<{ id: string }>;
    subagentNodes?: SubagentNodeData[];
  }) => (
    <div>
      <div data-testid="main-message-ids">{messages.map((message) => message.id).join(',')}</div>
      <div data-testid="native-node-jsons">
        {JSON.stringify((subagentNodes ?? []).map((node) => [node.subagentId, node.state]))}
      </div>
    </div>
  ),
}));

vi.mock('../InputBox', () => ({
  default: () => <textarea data-testid="input-box" />,
}));

vi.mock('../ResumeConfirmDialog', () => ({
  default: () => null,
}));

vi.mock('../SubagentDrilldownPanel', () => ({
  default: ({
    nodes,
    liveMessages,
    activeSubagentId,
  }: {
    nodes: SubagentNodeData[];
    liveMessages?: Record<string, unknown[]>;
    activeSubagentId: string | null;
  }) => (
    <div
      data-testid="subagent-drilldown"
      data-node-count={nodes.length}
      data-active={activeSubagentId ?? ''}
      data-live-keys={Object.keys(liveMessages ?? {}).sort().join(',')}
      data-live-count={String(
        Object.values(liveMessages ?? {}).reduce((total, list) => total + list.length, 0),
      )}
    />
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
    status: 'running',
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
    createdAt: '2026-12-06T00:00:00Z',
    updatedAt: '2026-12-06T00:00:00Z',
    cloudHost: null,
  };
}

function subagentNode(overrides: Partial<SubagentNodeData> = {}): SubagentNodeData {
  return {
    id: 'row-1',
    sessionId: 'session-1',
    subagentId: 'sub-1',
    parentSubagentId: null,
    path: ['sub-1'],
    title: '代码审查',
    description: null,
    state: 'running',
    stopReason: null,
    cancelSupported: false,
    toolCallId: 'tc-1',
    startedAt: '2026-12-06T00:00:00.000Z',
    endedAt: null,
    updatedAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

function emit(event: unknown) {
  const source = MockEventSource.instances[MockEventSource.instances.length - 1];
  expect(source).toBeDefined();
  act(() => {
    source.onmessage?.({ data: JSON.stringify(event) } as MessageEvent);
  });
}

function message(id: string, subagentId: string | null = null) {
  return {
    id,
    sessionId: 'session-1',
    direction: 'output',
    type: 'text',
    content: JSON.stringify({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: id },
    }),
    metadata: null,
    subagentId,
    subagentPath: subagentId ? [subagentId] : [],
    createdAt: '2026-12-06T00:00:01.000Z',
  };
}

function installQueryMocks(sessionSubagents: SubagentNodeData[] = []) {
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === GET_SESSION) return { data: { session: makeSession() }, loading: false, refetch: vi.fn() };
    if (query === GET_CONTROLLERS) return { data: { controllers: [makeController()] }, loading: false };
    if (query === GET_SESSION_INTERACTIONS) return { data: { sessionInteractions: [] }, loading: false, refetch: vi.fn() };
    if (query === GET_SESSION_SUBAGENTS) return { data: { sessionSubagents }, loading: false };
    return { data: null, loading: false };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  MockEventSource.instances = [];
  installQueryMocks();
});

describe('SessionView 原生子会话 SSE 与数据隔离（T-SAGW-S1）', () => {
  it('subagents 初态整组替换、subagent 增量 upsert，树节点同步到主列表与钻取面板', async () => {
    render(<SessionView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('native-node-jsons')).toBeInTheDocument());

    emit({ type: 'subagents', data: [subagentNode()] });
    await waitFor(() =>
      expect(screen.getByTestId('subagent-drilldown').getAttribute('data-node-count')).toBe('1'),
    );
    expect(screen.getByTestId('native-node-jsons').textContent).toContain('sub-1');

    emit({ type: 'subagent', data: subagentNode({ state: 'idle', stopReason: 'end_turn' }) });
    await waitFor(() =>
      expect(screen.getByTestId('native-node-jsons').textContent).toContain('idle'),
    );
  });

  it('子会话消息按 subagentId 归档，不混入主对话流', async () => {
    render(<SessionView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('main-message-ids')).toBeInTheDocument());

    emit({ type: 'message', data: message('main-1') });
    emit({ type: 'message', data: message('sub-msg-1', 'sub-1') });
    emit({ type: 'message', data: message('sub-msg-2', 'sub-1') });

    await waitFor(() => {
      expect(screen.getByTestId('main-message-ids').textContent).toBe('main-1');
      const panel = screen.getByTestId('subagent-drilldown');
      expect(panel.getAttribute('data-live-keys')).toBe('sub-1');
      expect(panel.getAttribute('data-live-count')).toBe('2');
    });
  });

  it('T-SAGW11: 刷新/重连经 GraphQL 兜底还原树+状态，SSE 快照/增量与消息幂等去重', async () => {
    installQueryMocks([
      subagentNode({ state: 'idle', stopReason: 'end_turn' }),
    ]);
    render(<SessionView sessionId="session-1" />);

    // GraphQL 初态兜底：未收到 SSE 前即已还原树与终态
    await waitFor(() => {
      expect(screen.getByTestId('native-node-jsons').textContent).toContain('idle');
      expect(screen.getByTestId('subagent-drilldown').getAttribute('data-node-count')).toBe('1');
    });

    // SSE history 还原主消息（整组替换）
    emit({ type: 'history', data: [message('main-1')] });
    await waitFor(() => expect(screen.getByTestId('main-message-ids').textContent).toBe('main-1'));

    // SSE 全量快照与增量均按 subagentId upsert，不产生重复树节点
    emit({ type: 'subagents', data: [subagentNode({ state: 'idle', stopReason: 'end_turn' })] });
    await waitFor(() =>
      expect(screen.getByTestId('subagent-drilldown').getAttribute('data-node-count')).toBe('1'),
    );
    emit({ type: 'subagent', data: subagentNode({ state: 'running', stopReason: null }) });
    await waitFor(() => expect(screen.getByTestId('native-node-jsons').textContent).toContain('running'));
    expect(screen.getByTestId('subagent-drilldown').getAttribute('data-node-count')).toBe('1');

    // 主消息 / 子会话消息重复投递按消息 id 去重
    emit({ type: 'message', data: message('main-1') });
    emit({ type: 'message', data: message('main-2') });
    emit({ type: 'message', data: message('sub-msg-1', 'sub-1') });
    emit({ type: 'message', data: message('sub-msg-1', 'sub-1') });
    await waitFor(() => {
      expect(screen.getByTestId('main-message-ids').textContent).toBe('main-1,main-2');
      const panel = screen.getByTestId('subagent-drilldown');
      expect(panel.getAttribute('data-live-keys')).toBe('sub-1');
      expect(panel.getAttribute('data-live-count')).toBe('1');
    });
  });

  it('空 subagents 快照表示无原生子会话（启发式降级依据），节点清空', async () => {
    render(<SessionView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('native-node-jsons')).toBeInTheDocument());
    emit({ type: 'subagents', data: [subagentNode()] });
    await waitFor(() =>
      expect(screen.getByTestId('native-node-jsons').textContent).toContain('sub-1'),
    );
    emit({ type: 'subagents', data: [] });
    await waitFor(() =>
      expect(screen.getByTestId('subagent-drilldown').getAttribute('data-node-count')).toBe('0'),
    );
  });
});
