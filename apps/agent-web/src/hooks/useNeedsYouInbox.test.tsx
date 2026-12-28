import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  updateQuery: vi.fn(),
  refetch: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
  useApolloClient: () => ({ cache: { updateQuery: mocks.updateQuery, evict: vi.fn(), gc: vi.fn() } }),
}));

import { useNeedsYouInbox, NEEDS_YOU_POLL_INTERVAL_MS } from './useNeedsYouInbox';
import { emitUserEvent } from '../lib/user-event-bus';
import { HOME_OVERVIEW, NEEDS_YOU_INBOX } from '../graphql/home';
import { resetWorkspaceStore, selectWorkspace, syncWorkspaceContext } from '../stores/workspace';
import type { WorkspaceData } from '../graphql/types';

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('useNeedsYouInbox（F20）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.refetch.mockReset();
    mocks.refetch.mockResolvedValue(undefined);
    resetWorkspaceStore();
    setVisibility('visible');
    mocks.useQuery.mockReturnValue({
      data: {
        needsYouInbox: {
          items: [
            { key: 'permission:p1', kind: 'PERMISSION', sourceId: 'i1', title: '审批', subtitle: null, route: '/sessions/s1', createdAt: '2026-12-25T00:00:00Z', expiresAt: null, sessionId: 's1', permission: { requestId: 'p1', toolCall: null, options: [] }, elicitation: null, review: null, workflowHumanNode: null, workgroupStalled: null },
            { key: 'review:r1', kind: 'SESSION_REVIEW', sourceId: 'r1', title: '评审', subtitle: null, route: '/sessions/s1?review=r1', createdAt: '2026-12-25T00:00:00Z', expiresAt: null, sessionId: 's1', permission: null, elicitation: null, review: { reviewId: 'r1', files: ['a.ts'], summary: null }, workflowHumanNode: null, workgroupStalled: null },
          ],
          totalCount: 2,
          truncated: false,
          partial: false,
        },
      },
      loading: false,
      error: undefined,
      refetch: mocks.refetch,
    });
  });

  it('页面可见时 5s 轮询；隐藏暂停、恢复可见立即 refetch；loading && !data 才返回 loading', async () => {
    const { result, rerender } = renderHook(() => useNeedsYouInbox({ limit: 20 }));
    expect(mocks.useQuery).toHaveBeenCalledWith(
      NEEDS_YOU_INBOX,
      expect.objectContaining({
        variables: { limit: 20 },
        fetchPolicy: 'network-only',
        pollInterval: NEEDS_YOU_POLL_INTERVAL_MS,
        skip: false,
      }),
    );
    expect(result.current.items).toHaveLength(2);
    expect(result.current.totalCount).toBe(2);
    expect(result.current.loading).toBe(false);

    act(() => setVisibility('hidden'));
    rerender();
    await waitFor(() =>
      expect(mocks.useQuery).toHaveBeenLastCalledWith(
        NEEDS_YOU_INBOX,
        expect.objectContaining({ pollInterval: 0, skip: false }),
      ),
    );
    mocks.refetch.mockClear();
    act(() => setVisibility('visible'));
    rerender();
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));

    // 轮询 loading=true 但已有 data 不视为首屏 loading
    mocks.useQuery.mockReturnValue({
      data: { needsYouInbox: { items: [], totalCount: 0, truncated: false, partial: false } },
      loading: true,
      error: undefined,
      refetch: mocks.refetch,
    });
    const polling = renderHook(() => useNeedsYouInbox());
    expect(polling.result.current.loading).toBe(false);
    // 首次加载无 data 才返回 loading
    mocks.useQuery.mockReturnValue({ data: undefined, loading: true, error: undefined, refetch: mocks.refetch });
    const initial = renderHook(() => useNeedsYouInbox());
    expect(initial.result.current.loading).toBe(true);
  });

  it('SSE 失效事件触发 refetch', async () => {
    renderHook(() => useNeedsYouInbox());
    mocks.refetch.mockClear();
    act(() => emitUserEvent('needs-you-invalidate', { reason: 'interaction' }));
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
    mocks.refetch.mockClear();
    act(() => emitUserEvent('session-review', { reviewId: 'r1', status: 'PENDING' }));
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
  });

  it('removeItem 按 key 本地收敛（items/totalCount/truncated）并同步 HOME_OVERVIEW.needsYouCount', () => {
    const { result } = renderHook(() => useNeedsYouInbox({ limit: 50 }));
    mocks.updateQuery.mockImplementation((options, updater) => {
      if (options.query === NEEDS_YOU_INBOX) {
        const existing = {
          needsYouInbox: {
            items: [
              { key: 'permission:p1' },
              { key: 'review:r1' },
            ],
            totalCount: 2,
            truncated: false,
            partial: false,
          },
        };
        return updater(existing);
      }
      if (options.query === HOME_OVERVIEW) {
        return updater({ homeOverview: { needsYouCount: 2 } });
      }
      return undefined;
    });
    act(() => result.current.removeItem('permission:p1'));
    const inboxCall = mocks.updateQuery.mock.calls.find(([options]) => options.query === NEEDS_YOU_INBOX);
    const homeCall = mocks.updateQuery.mock.calls.find(([options]) => options.query === HOME_OVERVIEW);
    expect(inboxCall).toBeTruthy();
    expect(homeCall).toBeTruthy();
    const inboxResult = inboxCall![1]({
      needsYouInbox: {
        items: [{ key: 'permission:p1' }, { key: 'review:r1' }],
        totalCount: 2,
        truncated: false,
        partial: false,
      },
    });
    expect(inboxResult.needsYouInbox.items.map((item: { key: string }) => item.key)).toEqual(['review:r1']);
    expect(inboxResult.needsYouInbox.totalCount).toBe(1);
    const homeResult = homeCall![1]({ homeOverview: { needsYouCount: 2 } });
    expect(homeResult.homeOverview.needsYouCount).toBe(1);
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    // 同一 key 重复消解不重复扣减
    mocks.updateQuery.mockClear();
    act(() => result.current.removeItem('permission:p1'));
    expect(mocks.updateQuery).not.toHaveBeenCalled();
  });

  it('错误状态透出 error 对象且不丢失已有 items', () => {
    mocks.useQuery.mockReturnValue({
      data: { needsYouInbox: { items: [{ key: 'k' }], totalCount: 1, truncated: false, partial: true } },
      loading: false,
      error: new Error('network'),
      refetch: mocks.refetch,
    });
    const { result } = renderHook(() => useNeedsYouInbox());
    expect(result.current.error?.message).toBe('network');
    expect(result.current.items).toHaveLength(1);
    expect(result.current.partial).toBe(true);
  });

  it('enabled=false 时 skip 查询且 loading=false；不发起首次请求', () => {
    mocks.useQuery.mockReturnValue({ data: undefined, loading: false, error: undefined, refetch: mocks.refetch });
    const { result } = renderHook(() => useNeedsYouInbox({ enabled: false }));
    expect(mocks.useQuery).toHaveBeenCalledWith(
      NEEDS_YOU_INBOX,
      expect.objectContaining({ skip: true, pollInterval: 0, fetchPolicy: 'network-only' }),
    );
    expect(result.current.loading).toBe(false);
    expect(result.current.items).toEqual([]);
  });

  it('工作区切换立即隐藏旧结果、清空 inbox 缓存并等待新请求完成后恢复；跨工作区不泄露旧列表', async () => {
    let resolveRefetch!: () => void;
    const pendingRefetch = new Promise<void>((resolve) => {
      resolveRefetch = resolve;
    });
    const workspace = (id: string): WorkspaceData => ({
      id,
      name: id,
      type: 'normal',
      tenant: { id: 't1', name: 'T', type: 'team', memberCount: 2 },
      memberCount: 2,
      myRole: 'admin',
      readOnly: false,
      createdAt: '',
    });
    syncWorkspaceContext({
      userId: 'u1',
      workspaces: [workspace('w1'), workspace('w2')],
      tenants: [{ tenant: { id: 't1', name: 'T', type: 'team', memberCount: 2 }, role: 'admin' }],
    });
    selectWorkspace('w1');
    const w1Payload = {
      needsYouInbox: {
        items: [
          { key: 'permission:w1', kind: 'PERMISSION' as const, sourceId: 'w1', title: '旧工作区', subtitle: null, route: '/sessions/s1', createdAt: '2026-12-25T00:00:00Z', expiresAt: null, sessionId: 's1', permission: { requestId: 'p', toolCall: null, options: [] }, elicitation: null, review: null, workflowHumanNode: null, workgroupStalled: null },
        ],
        totalCount: 1,
        truncated: false,
        partial: false,
      },
    };
    const w2Payload = {
      needsYouInbox: {
        items: [
          { key: 'review:w2', kind: 'SESSION_REVIEW' as const, sourceId: 'w2', title: '新工作区', subtitle: null, route: '/sessions/s2?review=r', createdAt: '2026-12-25T00:00:00Z', expiresAt: null, sessionId: 's2', permission: null, elicitation: null, review: { reviewId: 'r', files: [], summary: null }, workflowHumanNode: null, workgroupStalled: null },
        ],
        totalCount: 1,
        truncated: false,
        partial: false,
      },
    };
    mocks.useQuery.mockReturnValue({ data: w1Payload, loading: false, error: undefined, refetch: mocks.refetch });
    mocks.refetch.mockReturnValueOnce(pendingRefetch);
    const { result, rerender } = renderHook(() => useNeedsYouInbox());
    expect(result.current.items[0]?.title).toBe('旧工作区');
    act(() => {
      selectWorkspace('w2');
    });
    rerender();
    await waitFor(() => expect(result.current.items).toEqual([]));
    expect(result.current.loading).toBe(true);
    expect(mocks.updateQuery).not.toHaveBeenCalled();
    mocks.useQuery.mockReturnValue({ data: w2Payload, loading: false, error: undefined, refetch: mocks.refetch });
    await act(async () => {
      resolveRefetch();
      await pendingRefetch;
    });
    rerender();
    await waitFor(() => expect(result.current.items[0]?.title).toBe('新工作区'));
    expect(result.current.items.some((item) => item.key === 'permission:w1')).toBe(false);
    expect(result.current.loading).toBe(false);
  });

  it('已消散/复发 key 收敛：不存在项不扣减不刷新；key 离开结果后复发可再次消解', async () => {
    const baseItem = (key: string) => ({
      key,
      kind: 'PERMISSION' as const,
      sourceId: key,
      title: key,
      subtitle: null,
      route: '/sessions/s1',
      createdAt: '2026-12-25T00:00:00Z',
      expiresAt: null,
      sessionId: 's1',
      permission: { requestId: key, toolCall: null, options: [] },
      elicitation: null,
      review: null,
      workflowHumanNode: null,
      workgroupStalled: null,
    });
    mocks.useQuery.mockReturnValue({
      data: { needsYouInbox: { items: [baseItem('permission:stable')], totalCount: 1, truncated: false, partial: false } },
      loading: false,
      error: undefined,
      refetch: mocks.refetch,
    });
    mocks.updateQuery.mockImplementation((options, updater) => {
      if (options.query === NEEDS_YOU_INBOX) {
        return updater({ needsYouInbox: { items: [baseItem('permission:stable')], totalCount: 1, truncated: false, partial: false } });
      }
      if (options.query === HOME_OVERVIEW) return updater({ homeOverview: { needsYouCount: 1 } });
      return undefined;
    });
    const { result, rerender } = renderHook(() => useNeedsYouInbox());
    act(() => result.current.removeItem('permission:missing'));
    expect(mocks.updateQuery).not.toHaveBeenCalled();
    expect(mocks.refetch).not.toHaveBeenCalled();

    mocks.updateQuery.mockClear();
    mocks.refetch.mockClear();
    act(() => result.current.removeItem('permission:stable'));
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    mocks.useQuery.mockReturnValue({
      data: { needsYouInbox: { items: [], totalCount: 0, truncated: false, partial: false } },
      loading: false,
      error: undefined,
      refetch: mocks.refetch,
    });
    rerender();
    await waitFor(() => expect(result.current.items).toEqual([]));
    mocks.useQuery.mockReturnValue({
      data: { needsYouInbox: { items: [baseItem('permission:stable')], totalCount: 1, truncated: false, partial: false } },
      loading: false,
      error: undefined,
      refetch: mocks.refetch,
    });
    rerender();
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    mocks.updateQuery.mockClear();
    mocks.refetch.mockClear();
    act(() => result.current.removeItem('permission:stable'));
    expect(mocks.updateQuery).toHaveBeenCalled();
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
  });

});
