// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';

const submitReview = vi.fn().mockResolvedValue({ data: {} });
const cancelReview = vi.fn().mockResolvedValue({ data: {} });
const refetchReview = vi.fn();
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
let reviewRow: Record<string, unknown> | null = null;
let commentSeq = 0;
const reviewQueryOptions: Array<Record<string, unknown>> = [];

const fileQuery = vi.hoisted(() => ({
  data: {
    sessionFileContent: { path: 'src/a.ts', content: 'line1\nline2\n', truncated: false, sizeBytes: 11 },
  } as
    | { sessionFileContent?: { path: string; content: string; truncated: boolean; sizeBytes: number } }
    | undefined,
  loading: false,
  error: undefined as Error | undefined,
  refetch: vi.fn(),
}));

vi.mock('sonner', () => ({ toast }));

vi.mock('@apollo/client/react', () => ({
  useQuery: (query: unknown, options: Record<string, unknown> = {}) => {
    const label = String((query as { loc?: { source?: { body?: string } } })?.loc?.source?.body ?? '');
    if (label.includes('SessionFileContent')) {
      return { data: fileQuery.data, loading: fileQuery.loading, error: fileQuery.error, refetch: fileQuery.refetch };
    }
    reviewQueryOptions.push(options);
    return { data: { sessionReview: reviewRow }, loading: false, refetch: refetchReview };
  },
  useMutation: (document: unknown) => {
    const label = String((document as { loc?: { source?: { body?: string } } })?.loc?.source?.body ?? '');
    if (label.includes('CancelSessionReview')) return [cancelReview, { loading: false }];
    return [submitReview, { loading: false }];
  },
}));

vi.mock('../../../ui/confirm-dialog', () => ({
  ConfirmDialog: (props: {
    open: boolean;
    title: string;
    description: string;
    onConfirm: () => void;
    onOpenChange: (open: boolean) => void;
  }) =>
    props.open ? (
      <div data-testid="mock-confirm-dialog">
        <p>{props.description}</p>
        <button type="button" data-testid="mock-confirm-ok" onClick={() => props.onConfirm()}>
          确认
        </button>
        <button type="button" data-testid="mock-confirm-cancel" onClick={() => props.onOpenChange(false)}>
          返回
        </button>
      </div>
    ) : null,
}));

// 内容组件 seam：可注入批注（锚定自身 filePath，用于 A2 隔离断言）
vi.mock('../CodePreview', () => ({
  CodePreview: (props: { filePath: string; truncated?: boolean; onConfirm: (batch: unknown) => void }) => (
    <div data-testid={`mock-code-${props.filePath}`} data-truncated={String(props.truncated)}>
      <button
        type="button"
        data-testid="mock-annotate"
        onClick={() =>
          props.onConfirm({
            target: { source: 'code', filePath: props.filePath },
            comments: [
              {
                id: `c-${props.filePath}-${(commentSeq += 1)}`,
                anchor: { kind: 'code', filePath: props.filePath, startLine: 1, endLine: 1 },
                body: `issue in ${props.filePath} #${commentSeq}`,
                createdAt: '2026-11-06T00:00:00Z',
              },
            ],
          })
        }
      >
        mock-annotate
      </button>
    </div>
  ),
}));
vi.mock('../HtmlPreview', () => ({
  HtmlPreview: (props: { truncated?: boolean }) => <div data-testid="mock-html" data-truncated={String(props.truncated)} />,
}));
vi.mock('../MarkdownPreview', () => ({
  MarkdownPreview: (props: { truncated?: boolean }) => <div data-testid="mock-md" data-truncated={String(props.truncated)} />,
}));

import { ReviewPanel } from '../ReviewPanel';
import { emitSessionReviewRefresh } from '../../../sidebar/review-refresh';

function pendingReview() {
  return {
    id: 'rev-1',
    sessionId: 'sess-1',
    files: ['src/a.ts', 'src/b.ts'],
    summary: null,
    status: 'PENDING',
    fileReviews: null,
    comment: null,
    cancelReason: null,
    createdAt: '2026-11-06T00:00:00Z',
    resolvedAt: null,
  };
}

describe('ReviewPanel（B4 提交三态/只读化；A2 跨文件批注隔离）', () => {
  beforeEach(() => {
    cleanup();
    submitReview.mockClear();
    cancelReview.mockClear();
    refetchReview.mockClear();
    toast.success.mockClear();
    toast.error.mockClear();
    reviewQueryOptions.length = 0;
    reviewRow = pendingReview();
    fileQuery.data = {
      sessionFileContent: { path: 'src/a.ts', content: 'line1\nline2\n', truncated: false, sizeBytes: 11 },
    };
    fileQuery.loading = false;
    fileQuery.error = undefined;
    fileQuery.refetch.mockClear();
  });

  it('B4 提交三态：approve/reject/comment 携带 fileReviews/comment/status', async () => {
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    fireEvent.change(screen.getByTestId('review-summary'), { target: { value: 'lgtm' } });

    fireEvent.click(screen.getByTestId('review-approve'));
    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(1));
    expect(submitReview.mock.calls[0][0].variables).toMatchObject({
      id: 'rev-1',
      input: { comment: 'lgtm', status: 'approve' },
    });

    fireEvent.click(screen.getByTestId('review-reject'));
    expect(submitReview.mock.calls[1][0].variables.input.status).toBe('reject');

    fireEvent.click(screen.getByTestId('review-comment'));
    expect(submitReview.mock.calls[2][0].variables.input.status).toBe('comment');
  });

  it('B4 只读化：非 PENDING 展示结论徽标与只读块，无提交按钮', () => {
    reviewRow = { ...pendingReview(), status: 'APPROVED', comment: 'ok', resolvedAt: '2026-11-06T01:00:00Z' };
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('review-status-badge').textContent).toContain('已通过');
    expect(screen.getByTestId('review-resolved')).toBeTruthy();
    expect(screen.queryByTestId('review-approve')).toBeNull();
    expect(screen.queryByTestId('review-reject')).toBeNull();
    expect(screen.queryByTestId('review-comment')).toBeNull();
  });

  it('A2 跨文件批注隔离：切文件 key 重建，file_reviews 按文件正确聚合不串文件', async () => {
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    // a.ts 批注（进入 fileReviews['src/a.ts']）
    fireEvent.click(screen.getByTestId('mock-annotate'));
    await waitFor(() => expect(screen.getByTestId('mock-code-src/a.ts')).toBeTruthy());

    // 切到 b.ts：key 重建（a 的组件实例销毁，未确认批注不残留到 b）
    fireEvent.click(screen.getAllByTestId('review-file-item')[1]);
    await waitFor(() => expect(screen.getByTestId('mock-code-src/b.ts')).toBeTruthy());
    expect(screen.queryByTestId('mock-code-src/a.ts')).toBeNull();

    // b.ts 批注后提交：两文件各自聚合、互不串扰、无重复
    fireEvent.click(screen.getByTestId('mock-annotate'));
    fireEvent.click(screen.getByTestId('review-approve'));
    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(1));
    const fileReviews = submitReview.mock.calls[0][0].variables.input.fileReviews as Record<string, unknown[]>;
    expect(Object.keys(fileReviews).sort()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(fileReviews['src/a.ts']).toHaveLength(1);
    expect(fileReviews['src/b.ts']).toHaveLength(1);
    expect((fileReviews['src/a.ts'][0] as { body: string }).body).toContain('issue in src/a.ts');
    expect((fileReviews['src/b.ts'][0] as { body: string }).body).toContain('issue in src/b.ts');
  });

  it('A1 同文件多轮批注聚合不丢失（确认后清空 + 合并追加）', async () => {
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    // 第一轮 c1
    fireEvent.click(screen.getByTestId('mock-annotate'));
    // 第二轮 c2（组件确认后清空，ReviewPanel 合并追加）
    fireEvent.click(screen.getByTestId('mock-annotate'));
    fireEvent.click(screen.getByTestId('review-approve'));
    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(1));
    const fileReviews = submitReview.mock.calls[0][0].variables.input.fileReviews as Record<string, unknown[]>;
    expect(fileReviews['src/a.ts']).toHaveLength(2);
    const bodies = fileReviews['src/a.ts'].map((comment) => (comment as { body: string }).body);
    expect(new Set(bodies).size).toBe(2);
  });

  it('A1 切文件往返后继续批注聚合（key 重建不丢既有批注）', async () => {
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    fireEvent.click(screen.getByTestId('mock-annotate')); // a.ts 第 1 条
    // 往返切换（key 重建）
    fireEvent.click(screen.getAllByTestId('review-file-item')[1]);
    await waitFor(() => expect(screen.getByTestId('mock-code-src/b.ts')).toBeTruthy());
    fireEvent.click(screen.getAllByTestId('review-file-item')[0]);
    await waitFor(() => expect(screen.getByTestId('mock-code-src/a.ts')).toBeTruthy());
    fireEvent.click(screen.getByTestId('mock-annotate')); // a.ts 第 2 条（往返后）

    fireEvent.click(screen.getByTestId('review-approve'));
    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(1));
    const fileReviews = submitReview.mock.calls[0][0].variables.input.fileReviews as Record<string, unknown[]>;
    expect(fileReviews['src/a.ts']).toHaveLength(2);
  });

  it('Review 场景批注不回传输入区（B5-1）', async () => {
    const onAnnotation = vi.fn();
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" onAnnotation={onAnnotation} />);
    fireEvent.click(screen.getByTestId('mock-annotate'));
    fireEvent.click(screen.getByTestId('review-approve'));
    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(1));
    expect(onAnnotation).not.toHaveBeenCalled();
  });

  it('文件内容加载失败展示错误态与重试（不再无限骨架）', () => {
    fileQuery.data = undefined;
    fileQuery.loading = false;
    fileQuery.error = new Error('Controller offline or file read timeout');
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);

    expect(screen.queryByTestId('review-file-skeleton')).toBeNull();
    const error = screen.getByTestId('review-file-error');
    expect(error.textContent).toContain('加载失败');
    fireEvent.click(screen.getByTestId('review-file-retry'));
    expect(fileQuery.refetch).toHaveBeenCalledTimes(1);
  });

  it('文件内容空响应也按失败处理，不无限骨架', () => {
    fileQuery.data = undefined;
    fileQuery.loading = false;
    fileQuery.error = undefined;
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);

    expect(screen.queryByTestId('review-file-skeleton')).toBeNull();
    expect(screen.getByTestId('review-file-error')).toBeTruthy();
  });

  it('T-RLH-WEB5 取消原因中文：generation_cancelled/timeout/session_closed', () => {
    reviewRow = { ...pendingReview(), status: 'CANCELLED', cancelReason: 'generation_cancelled', resolvedAt: '2026-11-06T01:00:00Z' };
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('review-cancel-reason').textContent).toContain('已停止生成');

    cleanup();
    reviewRow = { ...pendingReview(), status: 'CANCELLED', cancelReason: 'timeout', resolvedAt: '2026-11-06T01:00:00Z' };
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('review-cancel-reason').textContent).toContain('等待超时');

    cleanup();
    reviewRow = { ...pendingReview(), status: 'CANCELLED', cancelReason: 'session_closed', resolvedAt: '2026-11-06T01:00:00Z' };
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('review-cancel-reason').textContent).toContain('会话已关闭');
  });

  it('T-RLH-WEB5 未知取消原因仅展示「已取消」徽标，不透出英文枚举', () => {
    reviewRow = { ...pendingReview(), status: 'CANCELLED', cancelReason: 'legacy_reason', resolvedAt: '2026-11-06T01:00:00Z' };
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);

    expect(screen.getByTestId('review-status-badge').textContent).toContain('已取消');
    expect(screen.queryByTestId('review-cancel-reason')).toBeNull();
    expect(screen.getByTestId('review-panel').textContent).not.toContain('legacy_reason');
  });

  it('T-RLH-WEB6 非空评审回调 onStatusChange（获得状态与状态变化），review=null 不回调', async () => {
    const onStatusChange = vi.fn();
    reviewRow = pendingReview();
    const { rerender } = render(
      <ReviewPanel reviewId="rev-1" sessionId="sess-1" onStatusChange={onStatusChange} />,
    );
    await waitFor(() => expect(onStatusChange).toHaveBeenCalledWith('rev-1', 'PENDING'));

    reviewRow = { ...pendingReview(), status: 'APPROVED', comment: 'ok', resolvedAt: '2026-11-06T01:00:00Z' };
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" onStatusChange={onStatusChange} />);
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('rev-1', 'APPROVED'));

    cleanup();
    onStatusChange.mockClear();
    reviewRow = null;
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" onStatusChange={onStatusChange} />);
    expect(onStatusChange).not.toHaveBeenCalled();
  });
});

describe('ReviewPanel · Review 体验打磨（T-RXP-WEB4~9）', () => {
  beforeEach(() => {
    cleanup();
    submitReview.mockClear();
    cancelReview.mockClear();
    refetchReview.mockClear();
    toast.success.mockClear();
    toast.error.mockClear();
    reviewQueryOptions.length = 0;
    reviewRow = pendingReview();
    fileQuery.data = {
      sessionFileContent: { path: 'src/a.ts', content: 'line1\nline2\n', truncated: false, sizeBytes: 11 },
    };
    fileQuery.loading = false;
    fileQuery.error = undefined;
    fileQuery.refetch.mockClear();
  });

  it('T-RXP-WEB4 评审背景默认展开、完整展示、可折叠；空白不渲染', () => {
    const summary = '本次修改了鉴权中间件与错误码，\n请重点看 token 刷新路径。<b>纯文本</b>';
    reviewRow = { ...pendingReview(), summary };
    const { rerender } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);

    expect(screen.getByTestId('review-background-content').textContent).toBe(summary);
    expect(screen.getByTestId('review-background-toggle').getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(screen.getByTestId('review-background-toggle'));
    expect(screen.queryByTestId('review-background-content')).toBeNull();
    expect(screen.getByTestId('review-background-toggle').getAttribute('aria-expanded')).toBe('false');

    reviewRow = { ...pendingReview(), summary: '   \n  ' };
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.queryByTestId('review-background')).toBeNull();
  });

  it('T-RXP-WEB5 空反馈防呆 + 批注汇总实时更新；通过不受限', () => {
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);

    expect(screen.getByTestId('review-reject')).toBeDisabled();
    expect(screen.getByTestId('review-comment')).toBeDisabled();
    expect(screen.getByTestId('review-approve')).not.toBeDisabled();
    expect(screen.getByTestId('review-empty-feedback-hint').textContent).toContain('请至少添加一条批注或填写总体评审意见');
    expect(screen.getByTestId('review-annotation-count').textContent).toContain('已批注 0 个文件 · 共 0 条批注');

    // 填写总体意见后恢复
    fireEvent.change(screen.getByTestId('review-summary'), { target: { value: 'ok' } });
    expect(screen.getByTestId('review-reject')).not.toBeDisabled();
    expect(screen.getByTestId('review-comment')).not.toBeDisabled();
    expect(screen.queryByTestId('review-empty-feedback-hint')).toBeNull();

    // 清空意见 + 添加一条批注后仍可用，汇总 N/M 与 fileReviews 一致
    fireEvent.change(screen.getByTestId('review-summary'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('mock-annotate'));
    expect(screen.getByTestId('review-annotation-count').textContent).toContain('已批注 1 个文件 · 共 1 条批注');
    expect(screen.getByTestId('review-reject')).not.toBeDisabled();
  });

  it('T-RXP-WEB6 取消评审：PENDING 展示入口，确认后调用 mutation；终态无入口且中文原因', async () => {
    const { rerender } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    fireEvent.click(screen.getByTestId('review-cancel'));
    expect(screen.getByTestId('mock-confirm-dialog').textContent).toContain('本次批注不会提交');
    await act(async () => {
      fireEvent.click(screen.getByTestId('mock-confirm-ok'));
    });
    await waitFor(() => expect(cancelReview).toHaveBeenCalledWith({ variables: { id: 'rev-1' } }));
    expect(refetchReview).toHaveBeenCalled();

    reviewRow = {
      ...pendingReview(),
      status: 'CANCELLED',
      cancelReason: 'user_cancelled',
      resolvedAt: '2026-11-06T02:00:00Z',
    };
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.queryByTestId('review-cancel')).toBeNull();
    expect(screen.getByTestId('review-resolved').textContent).toContain('用户取消');
  });

  it('T-RXP-WEB6 取消失败提示可重试并刷新，状态保持原状', async () => {
    cancelReview.mockRejectedValueOnce(new Error('Review not found or already resolved'));
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    fireEvent.click(screen.getByTestId('review-cancel'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('mock-confirm-ok'));
    });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(toast.error.mock.calls[0][0])).toContain('请重试');
    expect(refetchReview).toHaveBeenCalled();
    expect(screen.getByTestId('review-status-badge').textContent).toBe('待审查');
  });

  it('T-RXP-WEB7 PENDING 轮询 15s，终态停止轮询；按 reviewId 精准刷新', async () => {
    const { rerender } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(reviewQueryOptions[reviewQueryOptions.length - 1]?.pollInterval).toBe(15000);

    reviewRow = { ...pendingReview(), status: 'APPROVED', resolvedAt: '2026-11-06T02:00:00Z' };
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    await waitFor(() =>
      expect(reviewQueryOptions[reviewQueryOptions.length - 1]?.pollInterval).toBe(0),
    );

    refetchReview.mockClear();
    act(() => emitSessionReviewRefresh({ reviewId: 'rev-other', status: 'PENDING' }));
    expect(refetchReview).not.toHaveBeenCalled();
    act(() => emitSessionReviewRefresh({ reviewId: 'rev-1', status: 'APPROVED' }));
    expect(refetchReview).toHaveBeenCalledTimes(1);
  });

  it('T-RXP-WEB8 Markdown/HTML/Code 三态均透传截断并渲染提示', () => {
    reviewRow = { ...pendingReview(), files: ['src/a.md'] };
    fileQuery.data = {
      sessionFileContent: { path: 'src/a.md', content: '# t', truncated: true, sizeBytes: 99 },
    };
    const { rerender } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('mock-md').getAttribute('data-truncated')).toBe('true');

    reviewRow = { ...pendingReview(), files: ['a.html'] };
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('mock-html').getAttribute('data-truncated')).toBe('true');

    reviewRow = { ...pendingReview(), files: ['src/a.ts'] };
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('mock-code-src/a.ts').getAttribute('data-truncated')).toBe('true');
  });

  it('T-RXP-WEB9 文件树可折叠/恢复，文件项 title 为完整路径', () => {
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    const firstFile = screen.getAllByTestId('review-file-item')[0];
    expect(firstFile.getAttribute('title')).toBe('src/a.ts');

    fireEvent.click(screen.getByTestId('review-file-tree-toggle'));
    expect(screen.queryByTestId('review-file-tree')).toBeNull();
    expect(screen.getByTestId('review-file-tree-expand').getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(screen.getByTestId('review-file-tree-expand'));
    expect(screen.getByTestId('review-file-tree')).toBeTruthy();
    expect(screen.getAllByTestId('review-file-item')).toHaveLength(2);
  });

  it('P1 切换 reviewId 时清空批注/选中文件/总体意见，提交负载不串评审', async () => {
    const { rerender } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    fireEvent.click(screen.getByTestId('mock-annotate'));
    expect(screen.getByTestId('review-annotation-count').textContent).toContain('共 1 条批注');

    // 切到 rev-2（文件完全不同）：本地批注态必须重置
    reviewRow = {
      ...pendingReview(),
      id: 'rev-2',
      files: ['docs/other.md'],
      summary: '另一个评审',
    };
    rerender(<ReviewPanel reviewId="rev-2" sessionId="sess-1" />);

    await waitFor(() =>
      expect(screen.getByTestId('review-annotation-count').textContent).toContain('已批注 0 个文件 · 共 0 条批注'),
    );
    expect(screen.queryByTestId('review-file-count')).toBeNull();
    expect(screen.getByTestId('review-reject')).toBeDisabled();

    fireEvent.click(screen.getByTestId('review-approve'));
    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(1));
    expect(submitReview.mock.calls[0][0].variables).toMatchObject({
      id: 'rev-2',
      input: { fileReviews: {} },
    });
  });

  it('P2 提交失败后刷新服务端终态（评审已被超时/取消收敛）', async () => {
    submitReview.mockRejectedValueOnce(new Error('Review not found or already resolved'));
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('review-approve'));
    });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(refetchReview).toHaveBeenCalled();
  });
});

