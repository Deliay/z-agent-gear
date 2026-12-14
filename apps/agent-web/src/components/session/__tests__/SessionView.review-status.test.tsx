// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, waitFor, act, fireEvent } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_SESSION, GET_CONTROLLERS } from '../../../graphql/queries';
import { GET_SESSION_REVIEWS } from '../../../graphql/preview';
import { getPreviewStore, destroyPreviewStore } from '../../../stores/preview';

const mockUseQuery = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn().mockResolvedValue({ data: {} }), { loading: false }],
  useApolloClient: () => ({ query: vi.fn() }),
}));

vi.mock('../MessageList', () => ({ default: () => <div data-testid="message-list" /> }));
vi.mock('../InputBox', () => ({ default: () => <textarea data-testid="input-box" /> }));
vi.mock('../ResumeConfirmDialog', () => ({ default: () => null }));

// ReviewPanel 是 PreviewPane 的动态懒加载 seam：注入可触发 onStatusChange 的面板，
// 验证「单条评审状态回写标签状态表」的链路（T-RLH-WEB8）。
vi.mock('@/components/session/preview/ReviewPanel', () => ({
  ReviewPanel: (props: { reviewId: string; onStatusChange?: (reviewId: string, status: string) => void }) => (
    <button
      type="button"
      data-testid="mock-review-panel"
      onClick={() => props.onStatusChange?.(props.reviewId, 'COMMENTED')}
    >
      mock-review-panel
    </button>
  ),
}));

class MockEventSource {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  url: string;
  constructor(url: string) {
    this.url = url;
    eventSources.push(this);
  }
}
const eventSources: MockEventSource[] = [];
vi.stubGlobal('EventSource', MockEventSource);

function sessionData(id: string) {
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
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    endedAt: null,
    promptCapabilities: null,
  };
}

let reviewStatusRows: Array<{ id: string; status: string }> = [];
let reviewOnCompleted: ((data: unknown) => void) | null = null;

function installQueryMock(sessionId: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试 mock 复用任意 Apollo 选项
  mockUseQuery.mockImplementation((query: unknown, options: Record<string, any> = {}) => {
    if (query === GET_SESSION) {
      return { data: { session: sessionData(sessionId) }, loading: false, error: undefined };
    }
    if (query === GET_CONTROLLERS) {
      return { data: { controllers: [] }, loading: false };
    }
    if (query === GET_SESSION_REVIEWS) {
      reviewOnCompleted = options.onCompleted ?? null;
      queueMicrotask(() => reviewOnCompleted?.({ sessionReviews: reviewStatusRows }));
      return { data: { sessionReviews: reviewStatusRows }, loading: false, refetch: vi.fn() };
    }
    return { data: undefined, loading: false };
  });
}

function emitUserEvent(payload: unknown) {
  const source = [...eventSources].reverse().find((item) => item.url.includes('/api/user/stream'));
  if (!source) throw new Error('user event stream not connected');
  act(() => {
    source.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  });
}

describe('SessionView Review 状态单条权威（T-RLH-WEB8~10）', () => {
  beforeEach(() => {
    cleanup();
    eventSources.length = 0;
    localStorage.clear();
    localStorage.setItem('session-split-mode:sess-a', 'horizontal');
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({
        matches: true,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      configurable: true,
    });
    window.history.replaceState({}, '', '/sessions/sess-a');
    for (const id of ['sess-a', 'sess-b']) destroyPreviewStore(id);
    reviewStatusRows = [];
  });

  it('T-RLH-WEB8 列表窗口外的旧评审打开后，面板回调把标签状态纠正为真实终态', async () => {
    reviewStatusRows = []; // 列表窗口（上限/排序）不含 rev-old
    installQueryMock('sess-a');
    getPreviewStore('sess-a').openReview('rev-old');

    render(<SessionView sessionId="sess-a" />);
    await waitFor(() =>
      expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'PENDING'),
    );

    fireEvent.click(await screen.findByTestId('mock-review-panel'));
    await waitFor(() =>
      expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'COMMENTED'),
    );
  });

  it('T-RLH-WEB9 轮询窗口内 PENDING 不覆盖已终态（合并式写入）', async () => {
    reviewStatusRows = [{ id: 'rev-1', status: 'APPROVED' }];
    installQueryMock('sess-a');
    getPreviewStore('sess-a').openReview('rev-1');

    render(<SessionView sessionId="sess-a" />);
    await waitFor(() =>
      expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'APPROVED'),
    );

    await act(async () => {
      reviewOnCompleted?.({ sessionReviews: [{ id: 'rev-1', status: 'PENDING' }] });
    });
    expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'APPROVED');
  });

  it('T-RLH-WEB10 按会话过滤 SSE 事件，切换会话后状态表重置不串会话', async () => {
    reviewStatusRows = [{ id: 'rev-1', status: 'APPROVED' }];
    installQueryMock('sess-a');
    getPreviewStore('sess-a').openReview('rev-1');

    const view = render(<SessionView sessionId="sess-a" />);
    await waitFor(() =>
      expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'APPROVED'),
    );

    // 其它会话的 SSE 事件被忽略（即使 reviewId 相同）
    emitUserEvent({
      type: 'session_review_updated',
      data: { review: { id: 'rev-1', status: 'PENDING', sessionId: 'sess-b' } },
    });
    expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'APPROVED');

    // 本会话事件正常合并
    emitUserEvent({
      type: 'session_review_updated',
      data: { review: { id: 'rev-1', status: 'CANCELLED', sessionId: 'sess-a' } },
    });
    await waitFor(() =>
      expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'CANCELLED'),
    );

    // 切换会话：状态表重置（不保留 sess-a 的终态），同 reviewId 回到缺失兜底 PENDING
    reviewStatusRows = [];
    installQueryMock('sess-b');
    getPreviewStore('sess-b').openReview('rev-1');
    view.rerender(<SessionView sessionId="sess-b" />);

    await waitFor(() =>
      expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'PENDING'),
    );
  });
});
