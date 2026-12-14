// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';

const submitReview = vi.fn().mockResolvedValue({ data: {} });
const cancelReview = vi.fn().mockResolvedValue({ data: {} });
const refetchReview = vi.fn();
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const reviewQueryOptions: Array<Record<string, unknown>> = [];

const state = vi.hoisted(() => ({
  reviewRow: null as Record<string, unknown> | null,
  file: {
    status: 'ready' as 'ready' | 'loading' | 'error',
    content: '# 标题\n\n正文',
    truncated: false,
    error: null as Error | null,
    retry: vi.fn(),
  },
  markdownAnnotate: undefined as boolean | undefined,
}));

vi.mock('sonner', () => ({ toast }));

vi.mock('@apollo/client/react', () => ({
  useQuery: (_query: unknown, options: Record<string, unknown> = {}) => {
    reviewQueryOptions.push(options);
    return { data: { sessionReview: state.reviewRow }, loading: false, refetch: refetchReview };
  },
  useMutation: (document: unknown) => {
    const label = String((document as { loc?: { source?: { body?: string } } })?.loc?.source?.body ?? '');
    if (label.includes('CancelSessionReview')) return [cancelReview, { loading: false }];
    return [submitReview, { loading: false }];
  },
}));

vi.mock('../useSessionFileContent', () => ({
  useSessionFileContent: () => ({
    status: state.file.status,
    content: state.file.content,
    truncated: state.file.truncated,
    error: state.file.error,
    retry: state.file.retry,
  }),
}));

vi.mock('../../MarkdownContent', () => ({
  default: (props: { content: string; annotate?: boolean }) => {
    state.markdownAnnotate = props.annotate;
    return <div data-testid="mock-markdown-content">{props.content}</div>;
  },
}));

vi.mock('../../../ui/confirm-dialog', () => ({
  ConfirmDialog: (props: { open: boolean; description: string; onConfirm: () => void }) =>
    props.open ? (
      <div data-testid="mock-confirm-dialog">
        <p>{props.description}</p>
        <button type="button" data-testid="mock-confirm-ok" onClick={() => props.onConfirm()}>
          确认
        </button>
      </div>
    ) : null,
}));

import { MobileReviewView } from '../MobileReviewView';

function pendingReview() {
  return {
    id: 'rev-1',
    sessionId: 'sess-1',
    files: ['docs/a.md', 'src/b.ts'],
    summary: '本次修改了鉴权与说明文档',
    status: 'PENDING',
    fileReviews: null,
    comment: null,
    cancelReason: null,
    createdAt: '2026-12-14T00:00:00Z',
    resolvedAt: null,
  };
}

describe('MobileReviewView（T-RXP-WEB13）', () => {
  beforeEach(() => {
    cleanup();
    submitReview.mockClear();
    cancelReview.mockClear();
    refetchReview.mockClear();
    toast.success.mockClear();
    toast.error.mockClear();
    reviewQueryOptions.length = 0;
    state.reviewRow = pendingReview();
    state.file = { status: 'ready', content: '# 标题\n\n正文', truncated: false, error: null, retry: vi.fn() };
    state.markdownAnnotate = undefined;
  });

  it('展示返回、状态与评审背景；Markdown 只读（annotate=false）且明确桌面端批注提示', () => {
    const onBack = vi.fn();
    render(<MobileReviewView reviewId="rev-1" sessionId="sess-1" onBack={onBack} />);

    expect(screen.getByTestId('mobile-review-status').textContent).toBe('待审查');
    expect(screen.getByTestId('mobile-review-background').textContent).toContain('本次修改了鉴权与说明文档');
    expect(screen.getByTestId('mobile-review-annotation-hint').textContent).toContain('逐行批注请在桌面端进行');
    expect(screen.getByLabelText('总体评审意见')).toBe(screen.getByTestId('mobile-review-comment'));
    expect(screen.getByTestId('mock-markdown-content').textContent).toBe('# 标题\n\n正文');
    expect(state.markdownAnnotate).toBe(false);
    expect(screen.queryByTestId('md-annotate-toggle')).toBeNull();

    fireEvent.click(screen.getByTestId('mobile-review-back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('文件下拉切换；代码/HTML 使用只读 pre 且三态共享截断提示', () => {
    state.file = { ...state.file, truncated: true, content: 'const a = 1;' };
    render(<MobileReviewView reviewId="rev-1" sessionId="sess-1" onBack={vi.fn()} />);

    expect(screen.getByTestId('mobile-review-truncated').textContent).toContain('内容已截断');
    fireEvent.change(screen.getByTestId('mobile-review-file-select'), { target: { value: 'src/b.ts' } });
    expect((screen.getByTestId('mobile-review-file-select') as HTMLSelectElement).value).toBe('src/b.ts');
    expect(screen.getByTestId('mobile-review-truncated')).toBeTruthy();
    expect(screen.getByText('const a = 1;')).toBeTruthy();
  });

  it('空意见时驳回/仅评论禁用且提示；填写后可提交；通过始终可用', async () => {
    render(<MobileReviewView reviewId="rev-1" sessionId="sess-1" onBack={vi.fn()} />);

    expect(screen.getByTestId('mobile-review-reject')).toBeDisabled();
    expect(screen.getByTestId('mobile-review-comment-action')).toBeDisabled();
    expect(screen.getByTestId('mobile-review-approve')).not.toBeDisabled();
    expect(screen.getByTestId('mobile-review-empty-hint').textContent).toContain('请至少填写总体评审意见');

    // 通过不受限
    await act(async () => {
      fireEvent.click(screen.getByTestId('mobile-review-approve'));
    });
    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(1));
    expect(submitReview.mock.calls[0][0].variables.input).toMatchObject({ status: 'approve', comment: null });

    // 填写意见后驳回可用
    fireEvent.change(screen.getByTestId('mobile-review-comment'), { target: { value: '请补充测试' } });
    expect(screen.getByTestId('mobile-review-reject')).not.toBeDisabled();
    await act(async () => {
      fireEvent.click(screen.getByTestId('mobile-review-reject'));
    });
    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(2));
    expect(submitReview.mock.calls[1][0].variables.input).toMatchObject({
      status: 'reject',
      comment: '请补充测试',
      fileReviews: {},
    });
  });

  it('取消评审二次确认与终态展示', async () => {
    const { rerender } = render(<MobileReviewView reviewId="rev-1" sessionId="sess-1" onBack={vi.fn()} />);
    fireEvent.click(screen.getByTestId('mobile-review-cancel'));
    expect(screen.getByTestId('mock-confirm-dialog').textContent).toContain('本次批注不会提交');
    await act(async () => {
      fireEvent.click(screen.getByTestId('mock-confirm-ok'));
    });
    await waitFor(() => expect(cancelReview).toHaveBeenCalledWith({ variables: { id: 'rev-1' } }));

    state.reviewRow = {
      ...pendingReview(),
      status: 'CANCELLED',
      cancelReason: 'user_cancelled',
      resolvedAt: '2026-12-14T01:00:00Z',
    };
    rerender(<MobileReviewView reviewId="rev-1" sessionId="sess-1" onBack={vi.fn()} />);
    expect(screen.getByTestId('mobile-review-resolved').textContent).toContain('用户取消');
    expect(screen.queryByTestId('mobile-review-approve')).toBeNull();
  });

  it('终态停止轮询', async () => {
    const { rerender } = render(<MobileReviewView reviewId="rev-1" sessionId="sess-1" onBack={vi.fn()} />);
    expect(reviewQueryOptions[reviewQueryOptions.length - 1]?.pollInterval).toBe(15000);
    state.reviewRow = { ...pendingReview(), status: 'APPROVED', resolvedAt: '2026-12-14T01:00:00Z' };
    rerender(<MobileReviewView reviewId="rev-1" sessionId="sess-1" onBack={vi.fn()} />);
    await waitFor(() => expect(reviewQueryOptions[reviewQueryOptions.length - 1]?.pollInterval).toBe(0));
  });

  it('P2 提交失败后刷新服务端终态', async () => {
    submitReview.mockRejectedValueOnce(new Error('Review not found or already resolved'));
    render(<MobileReviewView reviewId="rev-1" sessionId="sess-1" onBack={vi.fn()} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('mobile-review-approve'));
    });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(refetchReview).toHaveBeenCalled();
  });
});
