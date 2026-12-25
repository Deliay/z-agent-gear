import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { ApolloClient, ApolloLink, InMemoryCache, Observable } from '@apollo/client';
import { ApolloProvider } from '@apollo/client/react';
import { NeedsYouHomeCard } from '../../components/needs-you/NeedsYouHomeCard';
import { HomeOverviewContext, type HomeOverviewContextValue } from '../../stores/homeOverview';
import type { HomeOverviewData, NeedsYouItemData } from '../../graphql/types';

const state = vi.hoisted(() => ({
  hook: {
    items: [] as NeedsYouItemData[],
    totalCount: 0,
    truncated: false,
    partial: false,
    loading: false,
    error: null as Error | null,
    refetch: vi.fn(),
    removeItem: vi.fn(),
    markResolved: vi.fn(),
  },
}));

vi.mock('../../hooks/useNeedsYouInbox', () => ({
  useNeedsYouInbox: () => state.hook,
}));

const item = (key: string, kind: NeedsYouItemData['kind'], title: string): NeedsYouItemData => ({
  key,
  kind,
  sourceId: 's',
  title,
  subtitle: '上下文',
  route: '/sessions/s1',
  createdAt: '2026-12-25T00:00:00Z',
  expiresAt: null,
  sessionId: 's1',
  permission: null,
  elicitation: null,
  review: null,
  workflowHumanNode: null,
  workgroupStalled: null,
});

const homeData = (count: number): HomeOverviewData =>
  ({
    controllers: [],
    sessions: [],
    sessionTotalCount: 0,
    needsYouCount: count,
    workingDirectories: [],
    workflowInstances: [],
    todos: [],
    unreadTodoCount: 0,
    sessionReviews: [],
    configuredWorkflows: [],
    workflowTemplates: [],
    workspaceContext: { myWorkspaces: [], myTenants: [] },
  }) as HomeOverviewData;

function context(count: number): HomeOverviewContextValue {
  return {
    data: homeData(count),
    loading: false,
    error: undefined,
    refetch: () => Promise.resolve(),
  };
}

function NeedsYouRouteProbe() {
  const location = useLocation();
  return <div data-testid="needs-you-route">{location.search}</div>;
}

function renderCard(count: number) {
  const client = new ApolloClient({
    cache: new InMemoryCache(),
    link: new ApolloLink(() => new Observable(() => undefined)),
  });
  return render(
    <ApolloProvider client={client}>
      <MemoryRouter initialEntries={['/']}>
        <HomeOverviewContext.Provider value={context(count)}>
          <Routes>
            <Route path="/" element={<NeedsYouHomeCard />} />
            <Route path="/needs-you" element={<NeedsYouRouteProbe />} />
          </Routes>
        </HomeOverviewContext.Provider>
      </MemoryRouter>
    </ApolloProvider>,
  );
}

describe('NeedsYouHomeCard 首页置顶聚合卡（F23）', () => {
  beforeEach(() => {
    cleanup();
    state.hook.items = [];
    state.hook.totalCount = 0;
    state.hook.loading = false;
    state.hook.error = null;
  });

  it('展示总数与最紧急摘要（最多 3 条），点击摘要/查看全部进入 /needs-you 并携带 focus', async () => {
    state.hook.items = [
      item('permission:p1', 'PERMISSION', '权限审批项'),
      item('review:r1', 'SESSION_REVIEW', '评审项'),
      item('workflow:i:n', 'WORKFLOW_HUMAN_NODE', '人类节点项'),
      item('workgroup:g:dev', 'WORKGROUP_STALLED', '第四条不应展示'),
    ];
    state.hook.totalCount = 4;
    renderCard(4);
    expect(screen.getByTestId('home-needs-you-count')).toHaveTextContent('4 项');
    expect(screen.getByTestId('home-needs-you-count').className).toContain('tabular-nums');
    expect(screen.getByText('权限审批项')).toBeInTheDocument();
    expect(screen.getByText('评审项')).toBeInTheDocument();
    expect(screen.getByText('人类节点项')).toBeInTheDocument();
    expect(screen.queryByText('第四条不应展示')).toBeNull();

    fireEvent.click(screen.getByText('权限审批项'));
    await waitFor(() => expect(screen.getByTestId('needs-you-route')).toBeInTheDocument());
    expect(screen.getByTestId('needs-you-route')).toHaveTextContent('focus=permission%3Ap1');
  });

  it('0 项展示「暂无待处理」空态；查看全部进入 /needs-you', async () => {
    renderCard(0);
    expect(screen.getByTestId('home-needs-you-empty')).toHaveTextContent('暂无待处理');
    expect(screen.getByTestId('home-needs-you-count')).toHaveTextContent('0 项');
    fireEvent.click(screen.getByTestId('home-needs-you-view-all'));
    await waitFor(() => expect(screen.getByTestId('needs-you-route')).toBeInTheDocument());
  });

  it('摘要查询失败降级仅展示总数与查看全部入口，不拖垮首页', () => {
    state.hook.totalCount = 2;
    state.hook.error = new Error('boom');
    renderCard(2);
    expect(screen.getByTestId('home-needs-you-degraded')).toHaveTextContent('暂无法加载待处理摘要');
    expect(screen.getByTestId('home-needs-you-count')).toHaveTextContent('2 项');
    expect(screen.getByTestId('home-needs-you-view-all')).toBeInTheDocument();
  });

  it('加载中展示骨架（仅无总数缓存时）', () => {
    state.hook.loading = true;
    renderCard(0);
    expect(screen.getByTestId('home-needs-you-card').querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

  it('已有总数且摘要首次加载时显示骨架而非「暂无待处理」矛盾空态', () => {
    state.hook.totalCount = 3;
    state.hook.loading = true;
    state.hook.items = [];
    renderCard(3);
    expect(screen.getByTestId('home-needs-you-count')).toHaveTextContent('3 项');
    expect(screen.queryByTestId('home-needs-you-empty')).toBeNull();
    expect(screen.getByTestId('home-needs-you-card').querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

});
