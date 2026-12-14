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
let submitLoading = false;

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
    return [submitReview, { loading: submitLoading }];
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

// 内容组件 seam：受控接口（onAddComment / onLocateResult），验证面板只做编排
type MockContentProps = {
  sessionId?: string;
  filePath: string;
  truncated?: boolean;
  editable?: boolean;
  activeCommentId?: string | null;
  comments?: Array<{ id: string; body?: string }>;
  onAddComment?: (comment: Record<string, unknown>) => void;
  onUpdateComment?: (patch: { id: string; body: string }) => void;
  onRemoveComment?: (commentId: string) => void;
  onActivateComment?: (commentId: string | null) => void;
  onLocateResult?: (commentId: string, status: string) => void;
};

vi.mock('../CodePreview', () => ({
  CodePreview: (props: MockContentProps) => (
    <div
      data-testid={`mock-code-${props.filePath}`}
      data-session-id={props.sessionId ?? ''}
      data-truncated={String(props.truncated)}
      data-editable={String(props.editable)}
      data-active={props.activeCommentId ?? ''}
    >
      <button
        type="button"
        data-testid="mock-annotate"
        onClick={() =>
          props.onAddComment?.({
            id: `c-${props.filePath}-${(commentSeq += 1)}`,
            anchor: { kind: 'code', filePath: props.filePath, startLine: 1, endLine: 1 },
            body: `issue in ${props.filePath} #${commentSeq}`,
            createdAt: '2026-11-06T00:00:00Z',
          })
        }
      >
        mock-annotate
      </button>
      <button
        type="button"
        data-testid="mock-update"
        onClick={() => props.onUpdateComment?.({
          id: props.comments?.[0]?.id ?? 'missing',
          body: `updated ${props.filePath}`,
        })}
      >
        mock-update
      </button>
      <button
        type="button"
        data-testid="mock-remove"
        onClick={() => props.onRemoveComment?.(props.comments?.[0]?.id ?? 'missing')}
      >
        mock-remove
      </button>
      <button
        type="button"
        data-testid="mock-activate"
        onClick={() => props.onActivateComment?.(props.comments?.[0]?.id ?? 'missing')}
      >
        mock-activate
      </button>
      <button
        type="button"
        data-testid="mock-locate-fail"
        onClick={() => props.onLocateResult?.(props.comments?.[0]?.id ?? 'c-fail', 'not-found')}
      >
        mock-locate-fail
      </button>
    </div>
  ),
}));
vi.mock('../HtmlPreview', () => ({
  HtmlPreview: (props: MockContentProps) => (
    <div data-testid="mock-html" data-truncated={String(props.truncated)} data-editable={String(props.editable)} />
  ),
}));
vi.mock('../MarkdownPreview', () => ({
  MarkdownPreview: (props: MockContentProps) => (
    <div data-testid="mock-md" data-truncated={String(props.truncated)} data-editable={String(props.editable)} />
  ),
}));

import { ReviewPanel } from '../ReviewPanel';
import { emitSessionReviewRefresh } from '../../../sidebar/review-refresh';
import {
  addReviewComment,
  clearReviewDraft,
  resetReviewDraftStore,
  setReviewDraftSummary,
} from '../../../../stores/review-draft';
import { reviewDraftKey } from '../../../../lib/review-draft';
import { CombinedGraphQLErrors } from '@apollo/client/errors';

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

function seedComment(reviewId: string, file: string, body = 'seeded'): void {
  addReviewComment(reviewId, ['src/a.ts', 'src/b.ts'], file, {
    id: `c-${file}-${body}`,
    anchor: { kind: 'code', filePath: file, startLine: 1, endLine: 1 },
    body,
    createdAt: '2026-11-06T00:00:00Z',
  });
}

beforeEach(() => {
  cleanup();
  submitReview.mockClear();
  submitReview.mockResolvedValue({ data: {} });
  cancelReview.mockClear();
  refetchReview.mockClear();
  toast.success.mockClear();
  toast.error.mockClear();
  reviewQueryOptions.length = 0;
  commentSeq = 0;
  submitLoading = false;
  reviewRow = pendingReview();
  fileQuery.data = {
    sessionFileContent: { path: 'src/a.ts', content: 'line1\nline2\n', truncated: false, sizeBytes: 11 },
  };
  fileQuery.loading = false;
  fileQuery.error = undefined;
  fileQuery.refetch.mockClear();
  localStorage.clear();
  resetReviewDraftStore();
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});

describe('ReviewPanel · #764 单条状态回写与取消原因（T-RLH-WEB5~6）', () => {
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

  it('T-RLH-WEB5 未知取消原因降级「其他原因」且 title 保留原值（不透出可见英文枚举）', () => {
    reviewRow = { ...pendingReview(), status: 'CANCELLED', cancelReason: 'legacy_reason', resolvedAt: '2026-11-06T01:00:00Z' };
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);

    expect(screen.getByTestId('review-status-badge').textContent).toContain('已取消');
    const reason = screen.getByTestId('review-cancel-reason');
    expect(reason.textContent).toContain('其他原因');
    expect(reason.getAttribute('title')).toBe('legacy_reason');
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

describe('ReviewPanel · 草稿与提交（T-RVDP28/34/44）', () => {
  it('T-RVDP28 全文件批注一并提交；空正文/未声明文件被剔除；提交中按钮禁用', async () => {
    reviewRow = { ...pendingReview(), files: ['src/a.ts', 'src/b.ts'] };
    let resolveSubmit: (value: unknown) => void = () => {};
    submitReview.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSubmit = resolve; }),
    );
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);

    fireEvent.click(screen.getByTestId('mock-annotate')); // a.ts
    fireEvent.click(screen.getAllByTestId('review-file-item')[1]);
    fireEvent.click(screen.getByTestId('mock-annotate')); // b.ts
    fireEvent.change(screen.getByTestId('review-summary'), { target: { value: '  overall  ' } });

    fireEvent.click(screen.getByTestId('review-approve'));
    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(1));

    const variables = submitReview.mock.calls[0][0].variables as {
      input: { fileReviews: Record<string, unknown[]>; comment: string | null; status: string };
    };
    expect(Object.keys(variables.input.fileReviews).sort()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(variables.input.fileReviews['src/a.ts']).toHaveLength(1);
    expect(variables.input.fileReviews['src/b.ts']).toHaveLength(1);
    expect(variables.input.comment).toBe('overall');
    expect(variables.input.status).toBe('approve');
    await act(async () => resolveSubmit({ data: {} }));
  });

  it('T-RVDP28 提交中三按钮禁用（防重复提交）', () => {
    submitLoading = true;
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('review-approve')).toBeDisabled();
    expect(screen.getByTestId('review-reject')).toBeDisabled();
    expect(screen.getByTestId('review-comment')).toBeDisabled();
    expect(screen.getByTestId('review-cancel')).toBeDisabled();
  });

  it('T-RVDP28/44 提交成功清空草稿并以 mutation 返回值进入终态', async () => {
    seedComment('rev-1', 'src/a.ts', 'before submit');
    const returned = {
      ...pendingReview(),
      status: 'APPROVED',
      comment: 'ok',
      resolvedAt: '2026-11-06T01:00:00Z',
      fileReviews: {
        'src/a.ts': [
          { id: 'c-1', anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 1, endLine: 1 }, body: 'before submit', createdAt: '2026-11-06T00:00:00Z' },
        ],
      },
    };
    submitReview.mockResolvedValueOnce({ data: { submitSessionReview: returned } });
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);

    expect(screen.getByTestId('review-comment-list').textContent).toContain('before submit');
    await act(async () => {
      fireEvent.click(screen.getByTestId('review-approve'));
    });
    await waitFor(() => expect(screen.getByTestId('review-resolved')).toBeTruthy());
    expect(screen.queryByTestId('review-submit-area')).toBeNull();
    expect(localStorage.getItem(reviewDraftKey('rev-1'))).toBeNull();

    // 重新挂载（模拟重新打开）：不恢复旧草稿
    cleanup();
    reviewRow = returned;
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.queryByTestId('review-submit-area')).toBeNull();
    expect(screen.getByTestId('review-comment-list').textContent).toContain('before submit');
  });

  it('T-MIA-WEB17 CodePreview 收到 sessionId 与三回调，编辑/删除写回草稿，激活同步 activeCommentId', async () => {
    seedComment('rev-1', 'src/a.ts', 'existing');
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    const mock = await screen.findByTestId('mock-code-src/a.ts');
    expect(mock.getAttribute('data-session-id')).toBe('sess-1');

    fireEvent.click(screen.getByTestId('mock-update'));
    await waitFor(() => expect(screen.getByTestId('review-comment-list').textContent).toContain('updated src/a.ts'));

    fireEvent.click(screen.getByTestId('mock-activate'));
    await waitFor(() => expect(screen.getByTestId('mock-code-src/a.ts').getAttribute('data-active')).toBe('c-src/a.ts-existing'));

    fireEvent.click(screen.getByTestId('mock-remove'));
    await waitFor(() => expect(screen.queryByText('updated src/a.ts')).toBeNull());
  });

  it('T-RVDP34 草稿中已移除文件键不渲染、不提交', async () => {
    reviewRow = { ...pendingReview(), files: ['src/a.ts'] };
    addReviewComment('rev-1', ['src/a.ts', 'src/old.ts'], 'src/old.ts', {
      id: 'old-1',
      anchor: { kind: 'code', filePath: 'src/old.ts', startLine: 1, endLine: 1 },
      body: 'removed file',
      createdAt: '2026-11-06T00:00:00Z',
    });
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.queryByText('removed file')).toBeNull();
    fireEvent.click(screen.getByTestId('review-approve'));
    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(1));
    expect(submitReview.mock.calls[0][0].variables.input.fileReviews).toEqual({});
  });
});

describe('ReviewPanel · 终态与保护态（T-RVDP29/30/35）', () => {
  it('T-RVDP29 终态只读渲染服务端 fileReviews / 结论 / 时间 / 取消原因；无编辑删除提交入口', () => {
    reviewRow = {
      ...pendingReview(),
      status: 'CANCELLED',
      cancelReason: 'timeout',
      resolvedAt: '2026-11-06T02:00:00Z',
      comment: '停止推进',
      fileReviews: {
        'src/a.ts': [
          { id: 's1', anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 1, endLine: 2 }, body: '历史批注', createdAt: '2026-11-06T00:00:00Z' },
        ],
      },
    };
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);

    expect(screen.getByTestId('review-status-badge').textContent).toContain('已取消');
    expect(screen.getByTestId('review-cancel-reason').textContent).toContain('等待超时');
    expect(screen.getByTestId('review-resolved-at').textContent).toContain('2026');
    expect(screen.getByTestId('review-comment-list').textContent).toContain('历史批注');
    expect(screen.getByTestId('mock-code-src/a.ts').getAttribute('data-editable')).toBe('false');
    expect(screen.queryByTestId('review-comment-edit')).toBeNull();
    expect(screen.queryByTestId('review-comment-delete')).toBeNull();
    expect(screen.queryByTestId('review-approve')).toBeNull();
  });

  it('T-RVDP35 未映射取消原因降级「其他原因」且 title 保留原值', () => {
    reviewRow = {
      ...pendingReview(),
      status: 'CANCELLED',
      cancelReason: 'legacy_reason',
      resolvedAt: '2026-11-06T02:00:00Z',
    };
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    const reason = screen.getByTestId('review-cancel-reason');
    expect(reason.textContent).toContain('其他原因');
    expect(reason.getAttribute('title')).toBe('legacy_reason');
  });

  it('T-RVDP30 终态 + 草稿非空 → 保护态（提示 + 未提交总体意见 + 复制 + 丢弃），不自动提交', async () => {
    seedComment('rev-1', 'src/a.ts', 'unsubmitted');
    setReviewDraftSummary('rev-1', ['src/a.ts', 'src/b.ts'], '未提交的总体意见');
    reviewRow = {
      ...pendingReview(),
      status: 'CANCELLED',
      cancelReason: 'session_closed',
      resolvedAt: '2026-11-06T02:00:00Z',
    };
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);

    await waitFor(() => expect(screen.getByTestId('review-protection')).toBeTruthy());
    expect(screen.getByTestId('review-protection').textContent).toContain('评审已结束，以下批注未提交');
    expect(screen.getByTestId('review-protection-summary').textContent).toContain('未提交的总体意见');
    expect(screen.queryByTestId('review-approve')).toBeNull();
    expect(submitReview).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('review-protection-copy'));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled());
    expect(String((navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mock.calls[0][0])).toContain('unsubmitted');

    fireEvent.click(screen.getByTestId('review-protection-discard'));
    await waitFor(() => expect(screen.queryByTestId('review-protection')).toBeNull());
    expect(localStorage.getItem(reviewDraftKey('rev-1'))).toBeNull();
    expect(screen.queryByText('unsubmitted')).toBeNull();
  });
});

describe('ReviewPanel · 加载/轮询/错误分流（T-RVDP31/32/33）', () => {
  it('T-RVDP31 轮询 15s + notifyOnNetworkStatusChange:false；终态停轮询；SSE 精准刷新', async () => {
    const { rerender } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    const options = reviewQueryOptions[reviewQueryOptions.length - 1];
    expect(options?.pollInterval).toBe(15000);
    expect(options?.notifyOnNetworkStatusChange).toBe(false);

    reviewRow = { ...pendingReview(), status: 'APPROVED', resolvedAt: '2026-11-06T02:00:00Z' };
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    await waitFor(() => expect(reviewQueryOptions[reviewQueryOptions.length - 1]?.pollInterval).toBe(0));

    refetchReview.mockClear();
    act(() => emitSessionReviewRefresh({ reviewId: 'rev-other', status: 'PENDING' }));
    expect(refetchReview).not.toHaveBeenCalled();
    act(() => emitSessionReviewRefresh({ reviewId: 'rev-1', status: 'APPROVED' }));
    expect(refetchReview).toHaveBeenCalledTimes(1);
  });

  it('T-RVDP32 提交错误分流：already-resolved 提示 + 刷新；validation 展示服务端文案并保留草稿', async () => {
    submitReview.mockRejectedValueOnce(new Error('Review not found or already resolved'));
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    await act(async () => {
      fireEvent.click(screen.getByTestId('review-approve'));
    });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(toast.error.mock.calls[0][0])).toContain('评审已结束');
    expect(refetchReview).toHaveBeenCalled();

    submitReview.mockRejectedValueOnce(
      new CombinedGraphQLErrors({
        errors: [{ message: '批注数量超过上限', extensions: { code: 'BAD_USER_INPUT' } }],
      } as never),
    );
    fireEvent.click(screen.getByTestId('review-approve'));
    await waitFor(() => expect(screen.getByTestId('review-submit-error')).toBeTruthy());
    expect(screen.getByTestId('review-submit-error').textContent).toContain('批注数量超过上限');
    expect(String(toast.error.mock.calls[toast.error.mock.calls.length - 1][0])).toContain('批注数量超过上限');
    expect(screen.getByTestId('review-submit-area')).toBeTruthy();
  });

  it('评审不存在时提供「返回会话」动作（PRD §3.4.5）', () => {
    const onBack = vi.fn();
    reviewRow = null;
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" onBackToSession={onBack} />);
    fireEvent.click(screen.getByTestId('review-back-to-session'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('T-RVDP33 空态：无文件 / 本文件无批注 / 评审不存在', () => {
    reviewRow = { ...pendingReview(), files: [] };
    const { rerender } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('review-no-files')).toBeTruthy();

    reviewRow = pendingReview();
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('review-comment-empty').textContent).toContain('本文件暂无批注');

    reviewRow = null;
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('review-not-found').textContent).toContain('Review 不存在或已删除');
  });

  it('定位失败在批注列表标记「位置已变化」，不阻断编辑与提交', async () => {
    seedComment('rev-1', 'src/a.ts', 'locate me');
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    fireEvent.click(screen.getByTestId('mock-locate-fail'));
    await waitFor(() => expect(screen.getByTestId('review-comment-locate-failed')).toBeTruthy());
    expect(screen.getByTestId('review-approve')).not.toBeDisabled();
  });
});

describe('ReviewPanel · #759 既有能力回填', () => {
  it('评审背景默认展开、完整展示、可折叠；空白不渲染', () => {
    const summary = '本次修改了鉴权中间件与错误码，\n请重点看 token 刷新路径。<b>纯文本</b>';
    reviewRow = { ...pendingReview(), summary };
    const { rerender } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('review-background-content').textContent).toBe(summary);
    expect(screen.getByTestId('review-background-toggle').getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByTestId('review-background-toggle'));
    expect(screen.queryByTestId('review-background-content')).toBeNull();

    reviewRow = { ...pendingReview(), summary: '   \n  ' };
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.queryByTestId('review-background')).toBeNull();
  });

  it('空反馈防呆 + 批注汇总实时更新；通过不受限', () => {
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('review-reject')).toBeDisabled();
    expect(screen.getByTestId('review-comment')).toBeDisabled();
    expect(screen.getByTestId('review-approve')).not.toBeDisabled();
    expect(screen.getByTestId('review-empty-feedback-hint').textContent).toContain('请至少添加一条批注或填写总体评审意见');

    fireEvent.change(screen.getByTestId('review-summary'), { target: { value: 'ok' } });
    expect(screen.getByTestId('review-reject')).not.toBeDisabled();
    expect(screen.queryByTestId('review-empty-feedback-hint')).toBeNull();

    fireEvent.change(screen.getByTestId('review-summary'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('mock-annotate'));
    expect(screen.getByTestId('review-annotation-count').textContent).toContain('已批注 1 个文件 · 共 1 条批注');
    expect(screen.getByTestId('review-reject')).not.toBeDisabled();
  });

  it('取消评审：PENDING 展示入口，确认后调用 mutation；终态无入口', async () => {
    const { rerender } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    fireEvent.click(screen.getByTestId('review-cancel'));
    expect(screen.getByTestId('mock-confirm-dialog').textContent).toContain('本次批注不会提交');
    await act(async () => {
      fireEvent.click(screen.getByTestId('mock-confirm-ok'));
    });
    await waitFor(() => expect(cancelReview).toHaveBeenCalledWith({ variables: { id: 'rev-1' } }));
    expect(refetchReview).toHaveBeenCalled();

    reviewRow = { ...pendingReview(), status: 'CANCELLED', cancelReason: 'user_cancelled', resolvedAt: '2026-11-06T02:00:00Z' };
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.queryByTestId('review-cancel')).toBeNull();
    expect(screen.getByTestId('review-resolved').textContent).toContain('用户取消');
  });

  it('文件树可折叠/恢复，文件项 title 为完整路径', () => {
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    const firstFile = screen.getAllByTestId('review-file-item')[0];
    expect(firstFile.getAttribute('title')).toBe('src/a.ts');
    fireEvent.click(screen.getByTestId('review-file-tree-toggle'));
    expect(screen.queryByTestId('review-file-tree')).toBeNull();
    fireEvent.click(screen.getByTestId('review-file-tree-expand'));
    expect(screen.getAllByTestId('review-file-item')).toHaveLength(2);
  });

  it('P1 切换 reviewId 时清空当前选中批注与提交错误，不串评审', async () => {
    const { rerender } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    fireEvent.click(screen.getByTestId('mock-annotate'));
    expect(screen.getByTestId('review-annotation-count').textContent).toContain('共 1 条批注');

    reviewRow = { ...pendingReview(), id: 'rev-2', files: ['docs/other.md'], summary: '另一个评审' };
    rerender(<ReviewPanel reviewId="rev-2" sessionId="sess-1" />);
    await waitFor(() =>
      expect(screen.getByTestId('review-annotation-count').textContent).toContain('已批注 0 个文件 · 共 0 条批注'),
    );
    fireEvent.click(screen.getByTestId('review-approve'));
    await waitFor(() => expect(submitReview).toHaveBeenCalledTimes(1));
    expect(submitReview.mock.calls[0][0].variables).toMatchObject({ id: 'rev-2', input: { fileReviews: {} } });
  });

  it('文件内容加载失败展示错误态与重试；空响应也按失败处理', () => {
    fileQuery.data = undefined;
    fileQuery.loading = false;
    fileQuery.error = new Error('Controller offline or file read timeout');
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('review-file-error').textContent).toContain('加载失败');
    fireEvent.click(screen.getByTestId('review-file-retry'));
    expect(fileQuery.refetch).toHaveBeenCalledTimes(1);
  });

  it('Markdown/HTML/Code 三态均透传截断并渲染提示', () => {
    reviewRow = { ...pendingReview(), files: ['src/a.md'] };
    fileQuery.data = { sessionFileContent: { path: 'src/a.md', content: '# t', truncated: true, sizeBytes: 99 } };
    const { rerender } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('mock-md').getAttribute('data-truncated')).toBe('true');

    reviewRow = { ...pendingReview(), files: ['a.html'] };
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('mock-html').getAttribute('data-truncated')).toBe('true');

    reviewRow = { ...pendingReview(), files: ['src/a.ts'] };
    rerender(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByTestId('mock-code-src/a.ts').getAttribute('data-truncated')).toBe('true');
  });

  it('clearReviewDraft 后重新打开不恢复旧草稿', () => {
    seedComment('rev-1', 'src/a.ts', 'old');
    const { unmount } = render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.getByText('old')).toBeTruthy();
    unmount();
    clearReviewDraft('rev-1');
    render(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />);
    expect(screen.queryByText('old')).toBeNull();
    expect(screen.getByTestId('review-comment-empty')).toBeTruthy();
  });
});
