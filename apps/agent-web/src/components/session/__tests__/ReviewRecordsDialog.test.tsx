// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const refetch = vi.fn();
const optionsList: Array<Record<string, unknown>> = [];
let queryData: Record<string, unknown> | undefined;
let queryLoading = false;
let queryError: Error | undefined;

vi.mock('@apollo/client/react', () => ({
  useQuery: (_query: unknown, options: Record<string, unknown>) => {
    optionsList.push(options);
    return { data: queryData, loading: queryLoading, error: queryError, refetch };
  },
}));

import ReviewRecordsDialog from '../ReviewRecordsDialog';
import { emitSessionReviewRefresh } from '../../sidebar/review-refresh';

function pending() {
  return {
    id: 'rev-1',
    sessionId: 'sess-1',
    sessionTitle: '会话一',
    files: ['src/a.ts', 'src/b.ts'],
    status: 'PENDING',
    createdAt: '2026-12-14T00:00:00Z',
  };
}

function history() {
  return {
    id: 'rev-2',
    sessionId: 'sess-1',
    sessionTitle: '会话一',
    files: ['src/a.ts'],
    status: 'REJECTED',
    createdAt: '2026-12-13T00:00:00Z',
    resolvedAt: '2026-12-13T01:00:00Z',
    cancelReason: null,
  };
}

beforeEach(() => {
  cleanup();
  optionsList.length = 0;
  queryData = undefined;
  queryLoading = false;
  queryError = undefined;
  refetch.mockClear();
});

describe('ReviewRecordsDialog（T-RVDP36~37）', () => {
  it('关闭时不请求（skip）；打开时带 sessionId 且 cache-and-network / 不因轮询卸载', () => {
    const { rerender } = render(
      <ReviewRecordsDialog open={false} onOpenChange={vi.fn()} sessionId="sess-1" onOpenReview={vi.fn()} />,
    );
    expect(optionsList[optionsList.length - 1]?.skip).toBe(true);

    rerender(<ReviewRecordsDialog open onOpenChange={vi.fn()} sessionId="sess-1" onOpenReview={vi.fn()} />);
    const options = optionsList[optionsList.length - 1];
    expect(options?.skip).toBe(false);
    expect(options?.variables).toEqual({ sessionId: 'sess-1' });
    expect(options?.fetchPolicy).toBe('cache-and-network');
    expect(options?.notifyOnNetworkStatusChange).toBe(false);
  });

  it('双分区：待审 / 历史各自渲染状态、文件数、时间与取消原因', () => {
    queryData = {
      pending: [pending()],
      history: [
        history(),
        {
          ...history(),
          id: 'rev-3',
          status: 'CANCELLED',
          cancelReason: 'legacy_reason',
          resolvedAt: '2026-12-13T02:00:00Z',
        },
      ],
    };
    render(<ReviewRecordsDialog open onOpenChange={vi.fn()} sessionId="sess-1" onOpenReview={vi.fn()} />);
    expect(screen.getByTestId('review-records-pending').textContent).toContain('待审查');
    expect(screen.getByTestId('review-records-pending').textContent).toContain('2 个文件');
    expect(screen.getByTestId('review-records-history').textContent).toContain('已驳回');
    expect(screen.getByTestId('review-records-history').textContent).toContain('其他原因');
    const rows = screen.getAllByTestId('review-records-item');
    expect(rows).toHaveLength(3);
  });

  it('空分区文案', () => {
    queryData = { pending: [], history: [] };
    render(<ReviewRecordsDialog open onOpenChange={vi.fn()} sessionId="sess-1" onOpenReview={vi.fn()} />);
    expect(screen.getByTestId('review-records-pending-empty').textContent).toContain('暂无待审查评审');
    expect(screen.getByTestId('review-records-history-empty').textContent).toContain('暂无历史评审');
  });

  it('加载失败就地重试', () => {
    queryError = new Error('boom');
    render(<ReviewRecordsDialog open onOpenChange={vi.fn()} sessionId="sess-1" onOpenReview={vi.fn()} />);
    expect(screen.getByTestId('review-records-error').textContent).toContain('加载失败');
    fireEvent.click(screen.getByTestId('review-records-retry'));
    expect(refetch).toHaveBeenCalled();
  });

  it('点击记录回传 reviewId 并关闭弹层', () => {
    queryData = { pending: [pending()], history: [] };
    const onOpenReview = vi.fn();
    const onOpenChange = vi.fn();
    render(<ReviewRecordsDialog open onOpenChange={onOpenChange} sessionId="sess-1" onOpenReview={onOpenReview} />);
    fireEvent.click(screen.getAllByTestId('review-records-item')[0]);
    expect(onOpenReview).toHaveBeenCalledWith('rev-1');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('打开期间本会话 SSE 触发 refetch；他会话事件不触发', () => {
    queryData = { pending: [], history: [] };
    render(<ReviewRecordsDialog open onOpenChange={vi.fn()} sessionId="sess-1" onOpenReview={vi.fn()} />);
    act(() => emitSessionReviewRefresh({ reviewId: 'r-other', sessionId: 'sess-2', status: 'PENDING' }));
    expect(refetch).not.toHaveBeenCalled();
    act(() => emitSessionReviewRefresh({ reviewId: 'r-current', sessionId: 'sess-1', status: 'PENDING' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
