// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const mockNavigate = vi.fn();
const mockUseQuery = vi.fn();

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
}));

import ReviewCollapseGroup from '../ReviewCollapseGroup';
import { emitSessionReviewRefresh } from '../review-refresh';
import type { SessionReviewSummaryData } from '@/graphql/types';
import type { SidebarSessionReviewItem } from '@/graphql/preview';

function makeReview(overrides: Partial<SessionReviewSummaryData> = {}): SessionReviewSummaryData {
  return {
    id: 'rev-p1',
    sessionId: 'sess-11111111',
    sessionTitle: '重构会话列表',
    files: ['src/app.ts'],
    status: 'PENDING',
    fileReviews: null,
    comment: null,
    cancelReason: null,
    createdAt: '2026-11-30T00:00:00Z',
    resolvedAt: null,
    ...overrides,
  };
}

function makeItem(overrides: Partial<SidebarSessionReviewItem> = {}): SidebarSessionReviewItem {
  return {
    id: 'rev-p1',
    sessionId: 'sess-11111111',
    sessionTitle: '重构会话列表',
    files: ['src/app.ts'],
    status: 'PENDING',
    createdAt: '2026-11-30T00:00:00Z',
    cancelReason: null,
    resolvedAt: null,
    ...overrides,
  };
}

interface QueryResult {
  data?: { pending: SidebarSessionReviewItem[]; history: SidebarSessionReviewItem[] };
  loading?: boolean;
  error?: Error;
  refetch?: () => Promise<unknown>;
}

let queryResult: QueryResult;

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  queryResult = {
    data: {
      pending: [makeItem()],
      history: [
        makeItem({ id: 'rev-a', sessionId: 'sess-22222222', sessionTitle: '接口联调', files: ['a.ts', 'b.ts'], status: 'APPROVED', resolvedAt: '2026-11-30T01:00:00Z' }),
        makeItem({ id: 'rev-r', sessionId: 'sess-33333333', sessionTitle: '样式修复', files: ['c.ts'], status: 'REJECTED', resolvedAt: '2026-11-30T02:00:00Z' }),
        makeItem({ id: 'rev-c', sessionId: 'sess-44444444', sessionTitle: '批注会话', files: ['d.ts'], status: 'COMMENTED', resolvedAt: '2026-11-30T03:00:00Z' }),
        makeItem({ id: 'rev-x', sessionId: 'sess-55555555', sessionTitle: '取消会话', files: ['e.ts'], status: 'CANCELLED', cancelReason: 'timeout', resolvedAt: '2026-11-30T04:00:00Z' }),
      ],
    },
    loading: false,
    refetch: vi.fn().mockResolvedValue({}),
  };
  mockUseQuery.mockImplementation(() => queryResult);
});

describe('ReviewCollapseGroup（T-RSEC1\'~6\'）', () => {
  it("T-RSEC1' 待审查存在时渲染收纳行且默认收起、无数量徽标", () => {
    render(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);

    const row = screen.getByTestId('review-collapse-row');
    expect(row.textContent).toBe('Review');
    expect(row.getAttribute('aria-expanded')).toBe('false');

    // 默认收起：不渲染展开面板
    expect(screen.queryByTestId('review-collapse-panel')).toBeNull();

    // 折叠态懒加载：skip 为 true
    expect(mockUseQuery).toHaveBeenCalled();
    expect(mockUseQuery.mock.calls[0][1]).toMatchObject({ skip: true });
  });

  it("T-RSEC2' 待审查为 0（含仅历史）整体不渲染；来单即出现、清零即消失", () => {
    const { rerender } = render(
      <ReviewCollapseGroup sessionReviews={[makeReview({ id: 'rev-h', status: 'APPROVED', resolvedAt: '2026-11-30T01:00:00Z' })]} />,
    );
    expect(screen.queryByTestId('review-collapse-row')).toBeNull();

    rerender(<ReviewCollapseGroup sessionReviews={[]} />);
    expect(screen.queryByTestId('review-collapse-row')).toBeNull();

    rerender(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);
    expect(screen.getByTestId('review-collapse-row')).toBeTruthy();

    rerender(<ReviewCollapseGroup sessionReviews={[makeReview({ status: 'CANCELLED', resolvedAt: '2026-11-30T01:00:00Z' })]} />);
    expect(screen.queryByTestId('review-collapse-row')).toBeNull();
  });

  it("T-RSEC3' 展开懒加载（skip true→false）+ 两组列表 + 已审查默认收起 + 状态词/状态色映射", () => {
    render(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);
    expect(mockUseQuery.mock.calls[0][1]).toMatchObject({ skip: true, fetchPolicy: 'cache-and-network' });

    fireEvent.click(screen.getByTestId('review-collapse-row'));
    expect(screen.getByTestId('review-collapse-row').getAttribute('aria-expanded')).toBe('true');
    expect(mockUseQuery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ skip: false, fetchPolicy: 'cache-and-network' }),
    );

    const pendingList = screen.getByTestId('review-pending-list');
    expect(pendingList.textContent).toContain('待审查');
    expect(pendingList.textContent).toContain('重构会话列表');
    expect(pendingList.textContent).toContain('等待审查 · 1 个文件');

    // 已审查内层折叠默认收起且无计数
    const historyToggle = screen.getByTestId('review-history-toggle');
    expect(historyToggle.textContent).toBe('已审查');
    expect(screen.queryByTestId('review-history-list')).toBeNull();

    fireEvent.click(historyToggle);
    const historyList = screen.getByTestId('review-history-list');
    expect(historyList.textContent).toContain('已通过');
    expect(historyList.textContent).toContain('已驳回');
    expect(historyList.textContent).toContain('仅评论');
    expect(historyList.textContent).toContain('已取消');

    const statusOf = (id: string) => screen.getByTestId(`review-collapse-item-${id}`);
    expect(statusOf('rev-a').getAttribute('data-review-status')).toBe('APPROVED');
    expect(statusOf('rev-a').className).toContain('text-success-text');
    expect(statusOf('rev-r').className).toContain('text-destructive-text');
    expect(statusOf('rev-c').className).toContain('text-muted-foreground');
    expect(statusOf('rev-x').className).toContain('text-muted-foreground');
    expect(statusOf('rev-x').className).toContain('italic');
    // 取消原因中文标注
    expect(statusOf('rev-x').textContent).toContain('等待超时');
  });

  it("T-RSEC4' 点击条目深链 ?review=（待审查/已审查两态）", () => {
    render(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);
    fireEvent.click(screen.getByTestId('review-collapse-row'));

    fireEvent.click(screen.getByTestId('review-collapse-item-rev-p1'));
    expect(mockNavigate).toHaveBeenLastCalledWith('/sessions/sess-11111111?review=rev-p1');

    fireEvent.click(screen.getByTestId('review-history-toggle'));
    fireEvent.click(screen.getByTestId('review-collapse-item-rev-a'));
    expect(mockNavigate).toHaveBeenLastCalledWith('/sessions/sess-22222222?review=rev-a');
  });

  it("T-RSEC5' 加载失败 +「重试」内联；loading && !data 展示加载态且刷新期间不卸载", () => {
    queryResult = { data: undefined, loading: true, refetch: vi.fn().mockResolvedValue({}) };
    const { rerender } = render(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);
    fireEvent.click(screen.getByTestId('review-collapse-row'));
    expect(screen.getByTestId('review-collapse-loading').textContent).toContain('加载中…');

    // 已有数据但后台刷新：不回到加载态
    queryResult = { data: queryResult.data, loading: false, refetch: vi.fn().mockResolvedValue({}) };
    rerender(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);
    expect(screen.queryByTestId('review-collapse-loading')).toBeNull();

    const refetch = vi.fn().mockResolvedValue({});
    queryResult = { data: undefined, loading: false, error: new Error('boom'), refetch };
    rerender(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);
    expect(screen.getByTestId('review-collapse-error').textContent).toContain('加载失败');
    fireEvent.click(screen.getByTestId('review-collapse-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("T-RSEC6' SSE session_review_* 信号驱动面板刷新（仅展开时）", () => {
    const refetch = vi.fn().mockResolvedValue({});
    queryResult = { ...queryResult, refetch };
    render(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);

    // 收起态不触发面板刷新（可见性由 HOME_OVERVIEW 聚合驱动）
    emitSessionReviewRefresh();
    expect(refetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('review-collapse-row'));
    emitSessionReviewRefresh();
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
