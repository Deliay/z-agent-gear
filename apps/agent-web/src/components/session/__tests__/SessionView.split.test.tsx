// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StrictMode } from 'react';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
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
      return { data: { sessionReviews: reviewStatusRows }, loading: false, refetch: vi.fn() };
    }
    return { data: undefined, loading: false };
  });
}

describe('SessionView 分屏 / Review 状态 / 会话切换（T-SVIEW / 返工 A2/A4）', () => {
  beforeEach(() => {
    cleanup();
    eventSources.length = 0;
    localStorage.clear();
    // 默认宽视口（≥1024px）
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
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

  it('T-SVIEW1 标题栏独占一行，内容行按偏好切三模式类名', async () => {
    localStorage.setItem('session-split-mode:sess-a', 'horizontal');
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);

    const root = screen.getByTestId('session-split-root');
    const header = screen.getByTestId('session-header');
    const body = screen.getByTestId('session-split-body');
    expect(root.getAttribute('data-split-mode')).toBe('horizontal');
    // 标题栏与内容行是根容器下的兄弟节点：标题栏整行，内容行承载对话 + 预览两栏
    expect(header.parentElement).toBe(root);
    expect(body.parentElement).toBe(root);
    expect(header.contains(body)).toBe(false);
    expect(body.className).toContain('flex-1');
    expect(body.className).toContain('grid-cols-[4fr_6fr]');
    expect(header.className).not.toContain('grid-cols-[4fr_6fr]');

    fireEvent.click(screen.getByTestId('split-mode-vertical'));
    expect(root.getAttribute('data-split-mode')).toBe('vertical');
    expect(body.className).toContain('grid-rows-[3fr_7fr]');
    expect(body.className).not.toContain('grid-cols-[4fr_6fr]');

    fireEvent.click(screen.getByTestId('split-mode-chat'));
    expect(root.getAttribute('data-split-mode')).toBe('chat');
    expect(body.className).toContain('grid-cols-1');
    // 预览列常驻挂载仅隐藏（折叠不得卸载终端/回收 PTY）
    expect(screen.getByTestId('session-preview-column').className).toContain('hidden');
    expect(screen.getByTestId('session-preview-column').getAttribute('data-collapsed')).toBe('true');
  });

  it('T-LIVE-STRICT：StrictMode 双挂载下实况跟随仍写入 PreviewPane 读取的 store', async () => {
    localStorage.setItem('session-split-mode:sess-strict', 'horizontal');
    installQueryMock('sess-strict');
    window.history.replaceState({}, '', '/sessions/sess-strict');

    render(
      <StrictMode>
        <SessionView sessionId="sess-strict" />
      </StrictMode>,
    );

    // 偏好为分屏时实况跟随默认开启（T-LIVE-DEF），无需手动打开
    expect(screen.getByTestId('live-toggle').className).toContain('bg-primary/10');
    expect(screen.getByTestId('preview-empty')).toBeVisible();

    // fake controller 推送 read 工具调用（对齐真实会话 6aed6ae1 的消息形状）
    const stream = eventSources[eventSources.length - 1];
    act(() => {
      stream.onmessage?.({
        data: JSON.stringify({
          type: 'message',
          data: {
            id: 'msg-live-1',
            sessionId: 'sess-strict',
            direction: 'output',
            type: 'tool_call',
            content: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'call_read_1',
              kind: 'read',
              status: 'in_progress',
              title: 'read',
              locations: [{ path: '/ws/apps/demo/package.json' }],
            },
            metadata: null,
            messageId: null,
            createdAt: new Date().toISOString(),
          },
        }),
      } as MessageEvent);
    });

    await waitFor(() => expect(screen.getByTestId('preview-tab')).toBeVisible());
    expect(screen.getByTestId('preview-tab')).toHaveTextContent('package.json');
  });

  it('T-SVIEW2 窄视口偏好 horizontal 渲染 vertical 且不改写偏好', () => {
    localStorage.setItem('session-split-mode:sess-a', 'horizontal');
    installQueryMock('sess-a');
    // 窄容器（容器宽度回退视口）与窄 matchMedia
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      configurable: true,
    });
    render(<SessionView sessionId="sess-a" />);
    expect(screen.getByTestId('session-split-root').getAttribute('data-split-mode')).toBe('vertical');
    expect(localStorage.getItem('session-split-mode:sess-a')).toBe('horizontal');
  });

  it('A2：review 状态色接通（sessionReviews → PreviewTabBar 四态色）', async () => {
    localStorage.setItem('session-split-mode:sess-a', 'horizontal');
    reviewStatusRows = [{ id: 'rev-1', status: 'PENDING' }];
    installQueryMock('sess-a');
    getPreviewStore('sess-a').openReview('rev-1');

    const { rerender } = render(<SessionView sessionId="sess-a" />);
    await waitFor(() =>
      expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'PENDING'),
    );

    // 状态推进（轮询兜底 / SSE 事件后由 data 驱动）→ 标签色跟随
    reviewStatusRows = [{ id: 'rev-1', status: 'APPROVED' }];
    rerender(<SessionView sessionId="sess-a" />);
    await waitFor(() =>
      expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'APPROVED'),
    );

    // T-RLH-WEB9：轮询窗口内迟到的 PENDING 不得把已终态回退为黄色
    reviewStatusRows = [{ id: 'rev-1', status: 'PENDING' }];
    rerender(<SessionView sessionId="sess-a" />);
    await waitFor(() =>
      expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'APPROVED'),
    );
  });

  it('T-DLINK/A4：?review= 深链消费并清参；会话切换（重挂载）重新读取偏好与深链', async () => {
    // 会话 A：深链 review-a
    window.history.replaceState({}, '', '/sessions/sess-a?review=rev-a');
    localStorage.setItem('session-split-mode:sess-a', 'chat');
    installQueryMock('sess-a');
    const first = render(<SessionView sessionId="sess-a" />);
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(getPreviewStore('sess-a').getSnapshot().tabs.some((tab) => tab.kind === 'review')).toBe(true);

    // 切换到会话 B（key 重挂载语义：卸载 + 挂载）：偏好与深链重新读取
    first.unmount();
    destroyPreviewStore('sess-a');
    window.history.replaceState({}, '', '/sessions/sess-b?review=rev-b');
    localStorage.setItem('session-split-mode:sess-b', 'vertical');
    installQueryMock('sess-b');
    render(<SessionView sessionId="sess-b" />);

    await waitFor(() =>
      expect(getPreviewStore('sess-b').getSnapshot().tabs.some((tab) => tab.kind === 'review')).toBe(true),
    );
    expect(screen.getByTestId('session-split-root').getAttribute('data-split-mode')).toBe('vertical');
  });

  it('预设由 SessionView 单点执行并定向窗格：Review 预设打开评审落在 paneA，不落 paneB', async () => {
    localStorage.setItem('session-split-mode:sess-a', 'horizontal');
    reviewStatusRows = [{ id: 'rev-preset', status: 'PENDING' }];
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);
    fireEvent.click(screen.getByTestId('session-preset-review'));
    await waitFor(() => expect(getPreviewStore('sess-a').getSnapshot().panes).toHaveLength(2));
    const snapshot = getPreviewStore('sess-a').getSnapshot();
    expect(snapshot.presetId).toBe('review');
    expect(snapshot.panes[0].tabs.some((tab) => tab.kind === 'review' && tab.reviewId === 'rev-preset')).toBe(true);
    expect(snapshot.panes[1].tabs.some((tab) => tab.kind === 'review')).toBe(false);
    expect(snapshot.panes[1].explicitEmpty).toBe(true);
  });
});

describe('Review 深链响应式消费（返工 A1）', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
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
    destroyPreviewStore('sess-a');
  });

  it('同会话二次深链（不重挂载）打开第二个 Review 标签', async () => {
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);

    // SPA 导航至 ?review=rev-1（同会话、不重挂载）
    window.history.pushState({}, '', '/sessions/sess-a?review=rev-1');
    await waitFor(() =>
      expect(getPreviewStore('sess-a').getSnapshot().tabs.some((tab) => tab.kind === 'review' && (tab as { reviewId: string }).reviewId === 'rev-1')).toBe(true),
    );
    // 消费后清参
    await waitFor(() => expect(window.location.search).toBe(''));

    // 再次导航至 ?review=rev-2：仍应打开第二个 Review 标签
    window.history.pushState({}, '', '/sessions/sess-a?review=rev-2');
    await waitFor(() =>
      expect(getPreviewStore('sess-a').getSnapshot().tabs.some((tab) => tab.kind === 'review' && (tab as { reviewId: string }).reviewId === 'rev-2')).toBe(true),
    );
    const reviewIds = getPreviewStore('sess-a')
      .getSnapshot()
      .tabs.filter((tab) => tab.kind === 'review')
      .map((tab) => (tab as { reviewId: string }).reviewId);
    expect(reviewIds).toEqual(['rev-1', 'rev-2']);
  });
});

describe('开启分栏默认开启实况跟随（T-LIVE-DEF）', () => {
  beforeEach(() => {
    cleanup();
    eventSources.length = 0;
    localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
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
    destroyPreviewStore('sess-a');
  });

  it('T-LIVE-DEF1 chat → 分栏：实况默认开启，read 推送即出预览 tab', async () => {
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);

    fireEvent.click(screen.getByTestId('split-mode-vertical'));
    expect(screen.getByTestId('live-toggle').className).toContain('bg-primary/10');

    // 不点 live-toggle，fake controller 推送 read 即应跟随
    const stream = eventSources[eventSources.length - 1];
    act(() => {
      stream.onmessage?.({
        data: JSON.stringify({
          type: 'message',
          data: {
            id: 'msg-live-def-1',
            sessionId: 'sess-a',
            direction: 'output',
            type: 'tool_call',
            content: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'call_read_def_1',
              kind: 'read',
              status: 'in_progress',
              title: 'read',
              locations: [{ path: '/ws/apps/demo/package.json' }],
            },
            metadata: null,
            messageId: null,
            createdAt: new Date().toISOString(),
          },
        }),
      } as MessageEvent);
    });

    await waitFor(() => expect(screen.getByTestId('preview-tab')).toBeVisible());
    expect(screen.getByTestId('preview-tab')).toHaveTextContent('package.json');
  });

  it('T-LIVE-DEF2 手动关闭实况后点击分栏入口（含互切）重新默认开启', () => {
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);

    fireEvent.click(screen.getByTestId('split-mode-horizontal'));
    expect(screen.getByTestId('live-toggle').className).toContain('bg-primary/10');

    fireEvent.click(screen.getByTestId('live-toggle'));
    expect(screen.getByTestId('live-toggle').className).not.toContain('bg-primary/10');

    // 手动关闭后切换分栏布局：点击分栏入口重新默认开启
    fireEvent.click(screen.getByTestId('split-mode-vertical'));
    expect(screen.getByTestId('live-toggle').className).toContain('bg-primary/10');

    // 重选当前模式同样重新默认开启
    fireEvent.click(screen.getByTestId('live-toggle'));
    expect(screen.getByTestId('live-toggle').className).not.toContain('bg-primary/10');
    fireEvent.click(screen.getByTestId('split-mode-vertical'));
    expect(screen.getByTestId('live-toggle').className).toContain('bg-primary/10');
  });

  it('T-LIVE-DEF3 挂载偏好为分屏默认开启；切回 chat 关闭、再开分栏重新默认开启', () => {
    localStorage.setItem('session-split-mode:sess-a', 'vertical');
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);

    expect(screen.getByTestId('live-toggle').className).toContain('bg-primary/10');

    fireEvent.click(screen.getByTestId('split-mode-chat'));
    expect(screen.queryByTestId('live-toggle')).toBeNull();

    fireEvent.click(screen.getByTestId('split-mode-vertical'));
    expect(screen.getByTestId('live-toggle').className).toContain('bg-primary/10');
  });

  it('T-LIVE-DEF4 Review 深链临时分屏不开实况，点击分栏入口后默认开启', async () => {
    window.history.replaceState({}, '', '/sessions/sess-a?review=rev-live-def');
    installQueryMock('sess-a');
    render(<SessionView sessionId="sess-a" />);

    // 深链临时分屏：分栏已开、实况默认不开（Review 专注场景）
    expect(screen.getByTestId('session-preview-column')).toBeVisible();
    expect(screen.getByTestId('live-toggle').className).not.toContain('bg-primary/10');

    // 点击「左右分栏」（当前模式）→ 实况默认开启
    fireEvent.click(screen.getByTestId('split-mode-horizontal'));
    expect(screen.getByTestId('live-toggle').className).toContain('bg-primary/10');
  });
});
