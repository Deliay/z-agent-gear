import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApolloClient, useQuery } from '@apollo/client/react';
import { HOME_OVERVIEW, NEEDS_YOU_INBOX } from '../graphql/home';
import type {
  HomeOverviewData,
  HomeOverviewQuery,
  NeedsYouInboxData,
  NeedsYouInboxQuery,
  NeedsYouInboxQueryVariables,
} from '../graphql/types';
import { emitUserEvent, subscribeUserEvent } from '../lib/user-event-bus';

/**
 * Needs You 收件箱查询与本地收敛（提案 §5.3.2 / 实现方案 F20）。
 *
 * - 页面可见时 5s 轮询；隐藏暂停，恢复可见立即 refetch；
 * - 订阅 SSE 失效事件与本地 `needs-you-invalidate`；
 * - 卡片动作成功/已消解后按 key 本地移除、totalCount-1，并同步
 *   HOME_OVERVIEW.needsYouCount，不触发整页 loading；
 * - `loading && !data` 才视为首屏骨架，后台轮询不卸载列表/输入。
 */

export const NEEDS_YOU_POLL_INTERVAL_MS = 5000;

export interface UseNeedsYouInboxOptions {
  limit?: number;
  enabled?: boolean;
  pollIntervalMs?: number;
}

export interface UseNeedsYouInboxResult {
  items: NeedsYouInboxData['items'];
  totalCount: number;
  truncated: boolean;
  partial: boolean;
  loading: boolean;
  error: Error | null;
  refetch: () => Promise<unknown>;
  removeItem: (key: string) => void;
  markResolved: (key: string) => void;
}

function initialVisibility(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState !== 'hidden';
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(initialVisibility);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onChange = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}

export function useNeedsYouInbox(options: UseNeedsYouInboxOptions = {}): UseNeedsYouInboxResult {
  const { limit = 50, enabled = true, pollIntervalMs = NEEDS_YOU_POLL_INTERVAL_MS } = options;
  const client = useApolloClient();
  const visible = useDocumentVisible();
  const variables = useMemo<NeedsYouInboxQueryVariables>(() => ({ limit }), [limit]);
  const pollInterval = enabled && visible ? pollIntervalMs : 0;

  const { data, loading, error, refetch } = useQuery<
    NeedsYouInboxQuery,
    NeedsYouInboxQueryVariables
  >(NEEDS_YOU_INBOX, {
    variables,
    fetchPolicy: 'cache-and-network',
    nextFetchPolicy: 'cache-first',
    notifyOnNetworkStatusChange: false,
    pollInterval,
  });

  const refetchRef = useRef(refetch);
  useEffect(() => {
    refetchRef.current = refetch;
  }, [refetch]);

  const safeRefetch = useCallback(async () => {
    try {
      await refetchRef.current();
    } catch {
      // 轮询/事件失效失败由 GraphQL error 状态呈现，不产生未处理拒绝
    }
  }, []);

  // 页面由隐藏恢复可见：立即刷新
  const previousVisibleRef = useRef(visible);
  useEffect(() => {
    if (!enabled) return;
    const wasVisible = previousVisibleRef.current;
    previousVisibleRef.current = visible;
    if (!wasVisible && visible) void safeRefetch();
  }, [visible, enabled, safeRefetch]);

  // 用户级 SSE 失效事件（MainLayout 广播）
  useEffect(() => {
    if (!enabled) return;
    const unsubscribeInvalidate = subscribeUserEvent('needs-you-invalidate', () => {
      void safeRefetch();
    });
    const unsubscribeReview = subscribeUserEvent('session-review', () => {
      void safeRefetch();
    });
    const unsubscribeInteraction = subscribeUserEvent('session-interaction', () => {
      void safeRefetch();
    });
    return () => {
      unsubscribeInvalidate();
      unsubscribeReview();
      unsubscribeInteraction();
    };
  }, [enabled, safeRefetch]);

  const removedKeysRef = useRef<Set<string>>(new Set());

  const removeItem = useCallback(
    (key: string) => {
      if (!key || removedKeysRef.current.has(key)) return;
      removedKeysRef.current.add(key);

      client.cache.updateQuery<NeedsYouInboxQuery, NeedsYouInboxQueryVariables>(
        { query: NEEDS_YOU_INBOX, variables },
        (existing) => {
          if (!existing?.needsYouInbox) return existing;
          const current = existing.needsYouInbox;
          const exists = current.items.some((item) => item.key === key);
          if (!exists && current.totalCount <= 0) return existing;
          const items = current.items.filter((item) => item.key !== key);
          const totalCount = Math.max(0, current.totalCount - (exists ? 1 : 0));
          return {
            ...existing,
            needsYouInbox: {
              ...current,
              items,
              totalCount,
              truncated: totalCount > items.length,
            },
          };
        },
      );

      // 同步首页/移动端概览徽标计数（不触发整页 loading）
      client.cache.updateQuery<HomeOverviewQuery>({ query: HOME_OVERVIEW }, (existing) => {
        if (!existing?.homeOverview) return existing;
        const current = existing.homeOverview as HomeOverviewData;
        return {
          ...existing,
          homeOverview: {
            ...current,
            needsYouCount: Math.max(0, (current.needsYouCount ?? 0) - 1),
          },
        };
      });

      emitUserEvent('needs-you-invalidate', { reason: 'local-resolve' });
      void safeRefetch();
    },
    [client, safeRefetch, variables],
  );

  const inbox = data?.needsYouInbox;
  return {
    items: inbox?.items ?? [],
    totalCount: inbox?.totalCount ?? 0,
    truncated: inbox?.truncated ?? false,
    partial: inbox?.partial ?? false,
    loading: loading && !data,
    error: (error as Error | undefined) ?? null,
    refetch: safeRefetch,
    removeItem,
    markResolved: removeItem,
  };
}
