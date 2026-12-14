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
        makeItem({ id: 'rev-g', sessionId: 'sess-66666666', sessionTitle: '停止生成会话', files: ['f.ts'], status: 'CANCELLED', cancelReason: 'generation_cancelled', resolvedAt: '2026-11-30T05:00:00Z' }),
        makeItem({ id: 'rev-u', sessionId: 'sess-77777777', sessionTitle: '历史数据会话', files: ['g.ts'], status: 'CANCELLED', cancelReason: 'legacy_reason', resolvedAt: '2026-11-30T06:00:00Z' }),
      ],
    },
    loading: false,
    refetch: vi.fn().mockResolvedValue({}),
  };
  mockUseQuery.mockImplementation(() => queryResult);
});

describe('ReviewCollapseGroup（T-RSEC1\'~6\'）', () => {
  it("T-RSEC1' 待审查存在时渲染收纳行且默认收起、展示待审数量徽标", () => {
    render(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);

    const row = screen.getByTestId('review-collapse-row');
    expect(row.textContent).toContain('Review');
    expect(screen.getByTestId('review-pending-badge').textContent).toBe('1');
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
    expect(pendingList.textContent).toContain('待审查 · 1 个文件');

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
    // 停止生成取消原因中文化
    expect(statusOf('rev-g').textContent).toContain('已停止生成');
    // 未知历史原因降级为仅「已取消」徽标，不透出原始英文枚举
    expect(statusOf('rev-u').textContent).toContain('已取消');
    expect(statusOf('rev-u').textContent).not.toContain('legacy_reason');
  });

  it('T-RVDP35 未映射取消原因在侧边栏收纳行降级「其他原因」（单一来源）', () => {
    queryResult = {
      data: {
        pending: [makeItem()],
        history: [
          makeItem({
            id: 'rev-legacy',
            sessionId: 'sess-66666666',
            sessionTitle: '未知原因',
            files: ['f.ts'],
            status: 'CANCELLED',
            cancelReason: 'legacy_reason',
            resolvedAt: '2026-11-30T05:00:00Z',
          }),
        ],
      },
      loading: false,
      refetch: vi.fn().mockResolvedValue({}),
    };
    render(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);
    fireEvent.click(screen.getByTestId('review-collapse-row'));
    fireEvent.click(screen.getByTestId('review-history-toggle'));
    expect(screen.getByTestId('review-collapse-item-rev-legacy').textContent).toContain('其他原因');
    expect(screen.getByTestId('review-collapse-item-rev-legacy').textContent).not.toContain('legacy_reason');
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

  it("T-RSEC7' 待审查清零复位：行消失、隐藏期间 skip 为 true 且 SSE 不刷新、再现时默认收起且内层仍折叠", () => {
    const refetch = vi.fn().mockResolvedValue({});
    queryResult = { ...queryResult, refetch };
    const { rerender } = render(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);

    // 展开外层 +「已审查」内层
    fireEvent.click(screen.getByTestId('review-collapse-row'));
    fireEvent.click(screen.getByTestId('review-history-toggle'));
    expect(screen.getByTestId('review-history-list')).toBeTruthy();
    expect(screen.getByTestId('review-collapse-row').getAttribute('aria-controls')).toBe(
      screen.getByTestId('review-collapse-panel').id,
    );

    // 处理完最后一条待审查：仅剩终态 → 收纳行整体消失
    rerender(
      <ReviewCollapseGroup
        sessionReviews={[makeReview({ id: 'rev-h', status: 'APPROVED', resolvedAt: '2026-11-30T01:00:00Z' })]}
      />,
    );
    expect(screen.queryByTestId('review-collapse-row')).toBeNull();
    expect(screen.queryByTestId('review-collapse-panel')).toBeNull();

    // 隐藏期间查询保持 skip:true，SSE 信号不触发面板刷新
    expect(mockUseQuery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ skip: true }),
    );
    refetch.mockClear();
    emitSessionReviewRefresh();
    expect(refetch).not.toHaveBeenCalled();

    // 新 Review 到达：默认收起（上一次展开态已复位）
    rerender(<ReviewCollapseGroup sessionReviews={[makeReview({ id: 'rev-new' })]} />);
    const row = screen.getByTestId('review-collapse-row');
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('review-collapse-panel')).toBeNull();
    expect(mockUseQuery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ skip: true }),
    );

    // 再次展开：skip 才解除；内层「已审查」恢复默认折叠
    fireEvent.click(row);
    expect(mockUseQuery).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ skip: false }),
    );
    const historyToggle = screen.getByTestId('review-history-toggle');
    expect(historyToggle.getAttribute('aria-expanded')).toBe('false');
    expect(historyToggle.getAttribute('aria-controls')).toBeNull();
    expect(screen.queryByTestId('review-history-list')).toBeNull();
  });
});

describe('ReviewCollapseGroup · 待审数量徽标（T-RXP-WEB14）', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    queryResult = { data: { pending: [makeItem()], history: [] }, loading: false, refetch: vi.fn().mockResolvedValue({}) };
    mockUseQuery.mockImplementation(() => queryResult);
  });

  it('PENDING 数量徽标；达到服务端上限 20 展示 20+ 且 aria-label 说明上限', () => {
    const twenty = Array.from({ length: 20 }, (_, index) => makeReview({ id: `rev-${index}` }));
    render(<ReviewCollapseGroup sessionReviews={twenty} />);
    const badge = screen.getByTestId('review-pending-badge');
    expect(badge.textContent).toBe('20+');
    expect(badge.getAttribute('aria-label')).toContain('最多展示 20 条');

    cleanup();
    const three = Array.from({ length: 3 }, (_, index) => makeReview({ id: `rev-${index}` }));
    render(<ReviewCollapseGroup sessionReviews={three} />);
    expect(screen.getByTestId('review-pending-badge').textContent).toBe('3');
  });

  it('PENDING 副标题统一「待审查」', () => {
    render(<ReviewCollapseGroup sessionReviews={[makeReview()]} />);
    fireEvent.click(screen.getByTestId('review-collapse-row'));
    expect(screen.getByTestId('review-pending-list').textContent).toContain('待审查 · 1 个文件');
  });
});
