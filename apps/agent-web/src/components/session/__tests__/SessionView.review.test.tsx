// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_SESSION, GET_CONTROLLERS } from '../../../graphql/queries';
import { GET_SESSION_REVIEWS } from '../../../graphql/preview';
import { getPreviewStore, destroyPreviewStore } from '../../../stores/preview';
import { emitUserEvent } from '../../../lib/user-event-bus';

const mockUseQuery = vi.fn();

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn().mockResolvedValue({ data: {} }), { loading: false }],
  useApolloClient: () => ({ query: vi.fn() }),
}));

vi.mock('../MessageList', () => ({ default: () => <div data-testid="message-list" /> }));
vi.mock('../InputBox', () => ({ default: () => <textarea data-testid="input-box" /> }));
vi.mock('../ResumeConfirmDialog', () => ({ default: () => null }));
vi.mock('../../MobileBackButton', () => ({ default: () => <div data-testid="mock-mobile-back" /> }));
vi.mock('../ReviewRecordsDialog', () => ({
  default: (props: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onOpenReview: (reviewId: string) => void;
  }) =>
    props.open ? (
      <div data-testid="mock-records-dialog">
        <button type="button" data-testid="mock-records-open" onClick={() => props.onOpenReview('rev-hist')}>
          打开历史评审
        </button>
        <button type="button" data-testid="mock-records-close" onClick={() => props.onOpenChange(false)}>
          关闭
        </button>
      </div>
    ) : null,
}));

vi.mock('../preview/MobileReviewView', () => ({
  MobileReviewView: (props: { reviewId: string; onBack: () => void }) => (
    <div data-testid="mock-mobile-review" data-review-id={props.reviewId}>
      <button type="button" data-testid="mock-mobile-review-back" onClick={props.onBack}>
        返回会话
      </button>
    </div>
  ),
}));

class MockEventSource {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  url: string;
  constructor(url: string) {
    this.url = url;
  }
}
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

let reviewRows: Array<Record<string, unknown>> = [];

function installQueryMock(sessionId: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试 mock 复用任意 Apollo 选项
  mockUseQuery.mockImplementation((query: unknown, _options: Record<string, any> = {}) => {
    if (query === GET_SESSION) {
      return { data: { session: sessionData(sessionId) }, loading: false, error: undefined };
    }
    if (query === GET_CONTROLLERS) {
      return { data: { controllers: [] }, loading: false };
    }
    if (query === GET_SESSION_REVIEWS) {
      return { data: { sessionReviews: reviewRows }, loading: false, refetch: vi.fn() };
    }
    return { data: undefined, loading: false };
  });
}

function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'matchMedia', {
    value: (query: string) => {
      const minWidth = /min-width:\s*(\d+)px/.exec(query);
      return {
        matches: minWidth ? width >= Number(minWidth[1]) : false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
    },
    configurable: true,
  });
}

describe('SessionView · Review 触达与移动端接管（T-RXP-WEB11/12）', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    reviewRows = [];
    window.history.replaceState({}, '', '/sessions/sess-a');
    destroyPreviewStore('sess-a');
  });

  it('T-RXP-WEB11 当前会话 PENDING：桌面自动开标签 + 引导条；非当前会话不打开；稍后处理不丢入口', async () => {
    setViewport(1280);
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);

    act(() => {
      emitUserEvent('session-review', {
        reviewId: 'rev-new',
        sessionId: 'sess-a',
        status: 'PENDING',
        files: ['src/a.ts', 'src/b.ts'],
      });
    });

    await waitFor(() => expect(screen.getByTestId('review-nudge-bar')).toBeTruthy());
    expect(screen.getByTestId('review-nudge-text').textContent).toContain('2 个文件');
    expect(screen.getByTestId('session-split-root').getAttribute('data-split-mode')).not.toBe('chat');
    expect(
      getPreviewStore('sess-a')
        .getSnapshot()
        .tabs.some((tab) => tab.kind === 'review' && tab.reviewId === 'rev-new'),
    ).toBe(true);

    // 稍后处理：仅隐藏当前条
    fireEvent.click(screen.getByTestId('review-nudge-dismiss'));
    expect(screen.queryByTestId('review-nudge-bar')).toBeNull();

    // 再次触达同一 PENDING：入口恢复可见
    act(() => {
      emitUserEvent('session-review', {
        reviewId: 'rev-new',
        sessionId: 'sess-a',
        status: 'PENDING',
        files: ['src/a.ts', 'src/b.ts'],
      });
    });
    await waitFor(() => expect(screen.getByTestId('review-nudge-bar')).toBeTruthy());

    // 桌面点击「查看评审」打开/激活标签后引导条隐藏
    fireEvent.click(screen.getByTestId('review-nudge-view'));
    expect(screen.queryByTestId('review-nudge-bar')).toBeNull();
    expect(
      getPreviewStore('sess-a')
        .getSnapshot()
        .tabs.some((tab) => tab.kind === 'review' && tab.reviewId === 'rev-new'),
    ).toBe(true);

    // 非当前会话：不打开标签
    act(() => {
      emitUserEvent('session-review', {
        reviewId: 'rev-other',
        sessionId: 'sess-b',
        status: 'PENDING',
        files: ['src/x.ts'],
      });
    });
    expect(
      getPreviewStore('sess-a')
        .getSnapshot()
        .tabs.some((tab) => tab.kind === 'review' && tab.reviewId === 'rev-other'),
    ).toBe(false);
  });

  it('T-RXP-WEB12 移动端当前会话仅引导条、不自动分屏；查看进入单屏并返回恢复对话', async () => {
    setViewport(375);
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);

    act(() => {
      emitUserEvent('session-review', {
        reviewId: 'rev-mobile',
        sessionId: 'sess-a',
        status: 'PENDING',
        files: ['src/a.ts'],
      });
    });

    await waitFor(() => expect(screen.getByTestId('review-nudge-bar')).toBeTruthy());
    expect(screen.getByTestId('session-split-root').getAttribute('data-split-mode')).toBe('chat');
    expect(screen.queryByTestId('mobile-review-takeover')).toBeNull();
    expect(
      getPreviewStore('sess-a')
        .getSnapshot()
        .tabs.some((tab) => tab.kind === 'review'),
    ).toBe(false);

    fireEvent.click(screen.getByTestId('review-nudge-view'));
    expect(screen.getByTestId('mobile-review-takeover')).toBeTruthy();
    expect(screen.getByTestId('mock-mobile-review').getAttribute('data-review-id')).toBe('rev-mobile');
    expect(screen.queryByTestId('session-split-body')).toBeNull();
    // 打开评审后引导条隐藏（PRD 功能点 1）
    expect(screen.queryByTestId('review-nudge-bar')).toBeNull();

    fireEvent.click(screen.getByTestId('mock-mobile-review-back'));
    expect(screen.queryByTestId('mobile-review-takeover')).toBeNull();
    expect(screen.getByTestId('session-split-body')).toBeTruthy();
    expect(screen.getByTestId('input-box')).toBeTruthy();
  });

  it('T-RXP-WEB12 移动端 ?review= 深链直接单屏，不产生 3:7 分屏；消费后清参', async () => {
    setViewport(375);
    window.history.replaceState({}, '', '/sessions/sess-a?review=rev-dl');
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);

    await waitFor(() => expect(screen.getByTestId('mobile-review-takeover')).toBeTruthy());
    expect(screen.getByTestId('mock-mobile-review').getAttribute('data-review-id')).toBe('rev-dl');
    expect(screen.queryByTestId('session-split-body')).toBeNull();
    expect(window.location.search).toBe('');

    fireEvent.click(screen.getByTestId('mock-mobile-review-back'));
    expect(screen.getByTestId('session-split-body')).toBeTruthy();
    expect(screen.getByTestId('session-split-root').getAttribute('data-split-mode')).toBe('chat');
  });
});


describe('SessionView · 评审记录入口与接线（T-RVDP39）', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    reviewRows = [];
    window.history.replaceState({}, '', '/sessions/sess-a');
    destroyPreviewStore('sess-a');
  });

  it('入口可见性 / 待审计数由 data 派生（无 onCompleted）：任意状态存在即显示，待审清零后仍在', async () => {
    setViewport(1280);
    reviewRows = [
      { id: 'rev-p', sessionId: 'sess-a', files: ['a.ts'], status: 'PENDING' },
      { id: 'rev-h', sessionId: 'sess-a', files: ['b.ts'], status: 'APPROVED' },
    ];
    installQueryMock('sess-a');
    const { rerender } = render(<SessionView sessionId="sess-a" />);

    expect(screen.getByTestId('session-review-records-badge').textContent).toBe('1');
    expect(screen.getByTestId('session-review-records')).toBeTruthy();

    reviewRows = [
      { id: 'rev-p', sessionId: 'sess-a', files: ['a.ts'], status: 'APPROVED' },
      { id: 'rev-h', sessionId: 'sess-a', files: ['b.ts'], status: 'APPROVED' },
    ];
    rerender(<SessionView sessionId="sess-a" />);
    await waitFor(() => expect(screen.queryByTestId('session-review-records-badge')).toBeNull());
    expect(screen.getByTestId('session-review-records')).toBeTruthy();
  });

  it('无评审记录不渲染入口', () => {
    setViewport(1280);
    reviewRows = [];
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);
    expect(screen.queryByTestId('session-review-records')).toBeNull();
  });

  it('跨会话 SSE 不污染当前会话入口与计数', async () => {
    setViewport(1280);
    reviewRows = [{ id: 'rev-h', sessionId: 'sess-a', files: ['b.ts'], status: 'APPROVED' }];
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);
    expect(screen.queryByTestId('session-review-records-badge')).toBeNull();

    act(() => {
      emitUserEvent('session-review', {
        reviewId: 'rev-other',
        sessionId: 'sess-b',
        status: 'PENDING',
        files: ['x.ts'],
      });
    });
    expect(screen.queryByTestId('session-review-records-badge')).toBeNull();

    act(() => {
      emitUserEvent('session-review', {
        reviewId: 'rev-current',
        sessionId: 'sess-a',
        status: 'PENDING',
        files: ['y.ts'],
      });
    });
    await waitFor(() => expect(screen.getByTestId('session-review-records-badge').textContent).toBe('1'));
  });

  it('评审标签已打开但处于 chat 态：从记录弹层打开仍会临时分屏展示评审区域', async () => {
    setViewport(1280);
    reviewRows = [{ id: 'rev-hist', sessionId: 'sess-a', files: ['b.ts'], status: 'APPROVED' }];
    installQueryMock('sess-a');
    getPreviewStore('sess-a').openReview('rev-hist');
    render(<SessionView sessionId="sess-a" />);
    expect(screen.getByTestId('session-preview-column').getAttribute('data-collapsed')).toBe('true');

    fireEvent.click(screen.getByTestId('session-review-records'));
    await screen.findByTestId('mock-records-dialog');
    fireEvent.click(screen.getByTestId('mock-records-open'));
    await waitFor(() =>
      expect(screen.getByTestId('session-preview-column').getAttribute('data-collapsed')).toBe('false'),
    );
  });

  it('从记录弹层打开评审：打开评审标签并临时分屏；关闭评审回到原布局', async () => {
    setViewport(1280);
    reviewRows = [{ id: 'rev-h', sessionId: 'sess-a', files: ['b.ts'], status: 'APPROVED' }];
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);

    fireEvent.click(screen.getByTestId('session-review-records'));
    await screen.findByTestId('mock-records-dialog');
    fireEvent.click(screen.getByTestId('mock-records-open'));

    await waitFor(() => {
      const tabs = getPreviewStore('sess-a').getSnapshot().tabs;
      expect(tabs.some((tab) => tab.kind === 'review' && tab.reviewId === 'rev-hist')).toBe(true);
    });
    expect(screen.getByTestId('session-preview-column').getAttribute('data-collapsed')).toBe('false');

    // 关闭评审标签后回退 chat（临时分屏不写偏好）
    act(() => {
      const store = getPreviewStore('sess-a');
      const tab = store.getSnapshot().tabs.find((item) => item.kind === 'review' && item.reviewId === 'rev-hist');
      if (tab) store.closeTab(tab.id);
    });
    await waitFor(() =>
      expect(screen.getByTestId('session-preview-column').getAttribute('data-collapsed')).toBe('true'),
    );
  });
});
