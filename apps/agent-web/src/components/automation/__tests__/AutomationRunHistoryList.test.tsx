import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CombinedGraphQLErrors } from '@apollo/client/errors';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GET_AUTOMATION_RUNS } from '@/graphql/automation';
import { makeRun } from './fixtures';

const h = vi.hoisted(() => ({
  useQuery: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => h.useQuery(...args),
}));

import AutomationRunHistoryList from '../AutomationRunHistoryList';

const fetchMore = vi.fn();
const refetch = vi.fn();

function renderList(props: Partial<React.ComponentProps<typeof AutomationRunHistoryList>> = {}) {
  return render(
    <MemoryRouter>
      <AutomationRunHistoryList triggerId="webhook-1" {...props} />
    </MemoryRouter>,
  );
}

function connection(
  items: ReturnType<typeof makeRun>[],
  nextCursor: string | null = null,
  hasNextPage = false,
) {
  return { items, nextCursor, hasNextPage };
}

describe('AutomationRunHistoryList 执行历史列表', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMore.mockResolvedValue({ data: undefined });
    refetch.mockResolvedValue({ data: undefined });
  });

  it('首次加载展示骨架，错误态展示重试并在点击后重新拉取', () => {
    h.useQuery.mockReturnValue({
      data: undefined,
      loading: true,
      error: undefined,
      fetchMore,
      refetch,
    });
    const { rerender } = renderList();
    expect(screen.getByTestId('automation-runs-skeleton')).toBeInTheDocument();

    h.useQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: new CombinedGraphQLErrors({
        errors: [{ message: 'offline', extensions: { code: 'TARGET_CONTROLLER_OFFLINE' } }],
      } as never),
      fetchMore,
      refetch,
    });
    rerender(
      <MemoryRouter>
        <AutomationRunHistoryList triggerId="webhook-1" />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('automation-runs-error')).toHaveTextContent(
      '目标控制器离线或已删除',
    );
    fireEvent.click(screen.getByTestId('automation-runs-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('空历史展示空态', () => {
    h.useQuery.mockReturnValue({
      data: { automationRuns: connection([]) },
      loading: false,
      error: undefined,
      fetchMore,
      refetch,
    });
    renderList();
    expect(screen.getByTestId('automation-runs-empty')).toHaveTextContent('暂无执行历史');
    expect(h.useQuery).toHaveBeenCalledWith(
      GET_AUTOMATION_RUNS,
      expect.objectContaining({
        variables: { triggerId: 'webhook-1', first: 20 },
        notifyOnNetworkStatusChange: false,
      }),
    );
  });

  it('展示状态语义徽标、来源、去重键、耗时、失败原因与直达产出资源链接', () => {
    const success = makeRun({
      id: 'run-ok',
      status: 'SUCCEEDED',
      sourceSummary: 'Webhook 事件：GitLab MR',
      createdResourceType: 'WORKFLOW_INSTANCE',
      createdResourceId: 'wf-inst-1',
    });
    const failed = makeRun({
      id: 'run-fail',
      status: 'FAILED',
      source: 'CRON',
      sourceSummary: '定时计划 2026-12-25T01:00:00Z',
      dedupeKey: null,
      createdResourceType: null,
      createdResourceId: null,
      errorCode: 'TARGET_RESOURCE_NOT_FOUND',
      error: '目标资源不存在或已归档',
      durationMs: 18,
    });
    const skipped = makeRun({
      id: 'run-skip',
      status: 'SKIPPED_RATE_LIMITED',
      source: 'WEBHOOK',
      sourceSummary: '限流采样',
      dedupeKey: null,
      createdResourceType: null,
      createdResourceId: null,
      errorCode: null,
      error: null,
      durationMs: null,
    });
    h.useQuery.mockReturnValue({
      data: { automationRuns: connection([success, failed, skipped]) },
      loading: false,
      error: undefined,
      fetchMore,
      refetch,
    });
    renderList({ highlightRunId: 'run-fail' });

    expect(screen.getByTestId('automation-run-run-ok')).toHaveTextContent('成功');
    expect(screen.getByTestId('automation-run-run-ok')).toHaveTextContent('Webhook');
    expect(screen.getByTestId('automation-run-run-ok')).toHaveTextContent('耗时 420 ms');
    expect(screen.getByTestId('automation-run-run-ok')).toHaveTextContent('gitlab:merge_request:42:7:open');
    expect(screen.getByTestId('automation-run-resource-link-run-ok')).toHaveAttribute(
      'href',
      '/workflows/wf-inst-1',
    );

    const failedRow = screen.getByTestId('automation-run-run-fail');
    expect(failedRow).toHaveTextContent('失败');
    expect(failedRow).toHaveTextContent('目标资源不存在或已归档');
    expect(failedRow).toHaveAttribute('data-highlighted', 'true');
    expect(failedRow).toHaveTextContent('当前定位');

    expect(screen.getByTestId('automation-run-run-skip')).toHaveTextContent('已限流');
    expect(screen.getByTestId('automation-run-run-skip')).not.toHaveTextContent('耗时');
  });

  it('游标分页点击加载更多调用 fetchMore 并回显加载更多失败', async () => {
    const first = makeRun({ id: 'run-1' });
    h.useQuery.mockReturnValue({
      data: { automationRuns: connection([first], 'cursor-1', true) },
      loading: false,
      error: undefined,
      fetchMore,
      refetch,
    });
    fetchMore.mockRejectedValueOnce({ message: 'boom' });
    renderList();

    fireEvent.click(screen.getByTestId('automation-runs-load-more'));
    await waitFor(() => expect(fetchMore).toHaveBeenCalledTimes(1));
    expect(fetchMore).toHaveBeenCalledWith({
      variables: { triggerId: 'webhook-1', first: 20, after: 'cursor-1' },
    });
    await waitFor(() =>
      expect(screen.getByTestId('automation-runs-load-more')).toHaveTextContent(
        '重试加载更多',
      ),
    );
    expect(screen.getByText('加载更多失败，请重试')).toBeInTheDocument();
  });

  it('深链 runId 不在首页且游标不变时同一游标仅自动补拉一次（防死循环）', () => {
    const first = makeRun({ id: 'run-1' });
    h.useQuery.mockReturnValue({
      data: { automationRuns: connection([first], 'cursor-1', true) },
      loading: false,
      error: undefined,
      fetchMore,
      refetch,
    });
    renderList({ highlightRunId: 'run-2' });

    expect(fetchMore).toHaveBeenCalledTimes(1);
    expect(fetchMore).toHaveBeenCalledWith({
      variables: { triggerId: 'webhook-1', first: 20, after: 'cursor-1' },
    });
  });

  it('深链 runId 位于第 3 页时按游标连续补拉直至命中高亮并滚动定位', async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      value: scrollIntoView,
      configurable: true,
    });
    const page1 = [makeRun({ id: 'run-1' })];
    const page2 = [makeRun({ id: 'run-2' })];
    const page3 = [makeRun({ id: 'target-run', status: 'FAILED', error: '失败原因' })];

    let current = connection([...page1], 'cursor-1', true);
    let forceRerender: () => void = () => {};
    const fetchPage = vi.fn(async ({ variables }: { variables?: { after?: string } }) => {
      if (variables?.after === 'cursor-1') {
        current = connection([...page1, ...page2], 'cursor-2', true);
        forceRerender();
      } else if (variables?.after === 'cursor-2') {
        current = connection([...page1, ...page2, ...page3], null, false);
        forceRerender();
      }
      return { data: { automationRuns: current } };
    });

    function Harness() {
      const [, setTick] = useState(0);
      forceRerender = () => setTick((tick) => tick + 1);
      return (
        <MemoryRouter>
          <AutomationRunHistoryList triggerId="webhook-1" highlightRunId="target-run" />
        </MemoryRouter>
      );
    }

    h.useQuery.mockImplementation(() => ({
      data: { automationRuns: current },
      loading: false,
      error: undefined,
      fetchMore: fetchPage,
      refetch,
    }));

    render(<Harness />);

    await waitFor(() =>
      expect(screen.getByTestId('automation-run-target-run')).toHaveAttribute(
        'data-highlighted',
        'true',
      ),
    );
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(fetchPage.mock.calls.map(([arg]) => arg.variables?.after)).toEqual([
      'cursor-1',
      'cursor-2',
    ]);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

    // 分页耗尽后不再补拉
    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
  });

  it('深链 runId 在分页耗尽后仍不存在时停止补拉，不循环请求', async () => {
    const page1 = [makeRun({ id: 'run-1' })];
    let current = connection([...page1], 'cursor-1', true);
    let forceRerender: () => void = () => {};
    const fetchPage = vi.fn(async () => {
      current = connection([...page1], null, false);
      forceRerender();
      return { data: { automationRuns: current } };
    });

    function Harness() {
      const [, setTick] = useState(0);
      forceRerender = () => setTick((tick) => tick + 1);
      return (
        <MemoryRouter>
          <AutomationRunHistoryList triggerId="webhook-1" highlightRunId="missing-run" />
        </MemoryRouter>
      );
    }

    h.useQuery.mockImplementation(() => ({
      data: { automationRuns: current },
      loading: false,
      error: undefined,
      fetchMore: fetchPage,
      refetch,
    }));

    render(<Harness />);

    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('automation-run-missing-run')).not.toBeInTheDocument();
  });

  it('refreshToken 递增时触发 refetch（初始不额外请求）', () => {
    h.useQuery.mockReturnValue({
      data: { automationRuns: connection([makeRun()]) },
      loading: false,
      error: undefined,
      fetchMore,
      refetch,
    });
    const { rerender } = renderList({ refreshToken: 0 });
    expect(refetch).not.toHaveBeenCalled();

    rerender(
      <MemoryRouter>
        <AutomationRunHistoryList triggerId="webhook-1" refreshToken={1} />
      </MemoryRouter>,
    );
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
