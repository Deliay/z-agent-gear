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
import { useWorkspaceStore } from '../stores/workspace';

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
  const workspaceId = useWorkspaceStore().current?.id ?? '';
  const variables = useMemo<NeedsYouInboxQueryVariables>(() => ({ limit }), [limit]);
  const pollInterval = enabled && visible ? pollIntervalMs : 0;
  const { data, loading, error, refetch } = useQuery<
    NeedsYouInboxQuery,
    NeedsYouInboxQueryVariables
  >(NEEDS_YOU_INBOX, {
    variables,
    // 待办实时读：禁止 cache-and-network/nextFetchPolicy cache-first 返回陈旧权限数据
    fetchPolicy: 'network-only',
    notifyOnNetworkStatusChange: false,
    pollInterval,
    skip: !enabled,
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

  // 工作区隔离：切换工作区立即隐藏旧工作区结果、清空 inbox 缓存并等待新请求完成后才展示
  const [workspaceState, setWorkspaceState] = useState<{ workspaceId: string; ready: boolean }>({
    workspaceId,
    ready: true,
  });
  const previousWorkspaceRef = useRef(workspaceId);
  const clientRef = useRef(client);
  useEffect(() => {
    clientRef.current = client;
  }, [client]);
  useEffect(() => {
    if (previousWorkspaceRef.current === workspaceId) return;
    previousWorkspaceRef.current = workspaceId;
    let cancelled = false;
    setWorkspaceState({ workspaceId, ready: false });
    try {
      clientRef.current.cache.evict({ fieldName: 'needsYouInbox' });
      clientRef.current.cache.gc?.();
    } catch {
      // 缓存清理失败不阻断重新查询
    }
    void safeRefetch().finally(() => {
      if (!cancelled) setWorkspaceState({ workspaceId, ready: true });
    });
    return () => {
      cancelled = true;
    };
  }, [safeRefetch, workspaceId]);
  const workspaceReady = workspaceState.workspaceId === workspaceId && workspaceState.ready;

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
  const currentItems = useMemo(() => data?.needsYouInbox?.items ?? [], [data?.needsYouInbox?.items]);

  // 已消解 key 在离开当前结果集后清理，允许后续复发（节点返工/成员再次停滞）再次消解
  useEffect(() => {
    if (removedKeysRef.current.size === 0) return;
    const currentKeys = new Set(currentItems.map((item) => item.key));
    for (const key of Array.from(removedKeysRef.current)) {
      if (!currentKeys.has(key)) removedKeysRef.current.delete(key);
    }
  }, [currentItems]);

  const removeItem = useCallback(
    (key: string) => {
      if (!key || removedKeysRef.current.has(key)) return;
      const exists = currentItems.some((item) => item.key === key);
      if (!exists) return;
      removedKeysRef.current.add(key);

      let removedFromInbox = false;
      client.cache.updateQuery<NeedsYouInboxQuery, NeedsYouInboxQueryVariables>(
        { query: NEEDS_YOU_INBOX, variables },
        (existing) => {
          if (!existing?.needsYouInbox) return existing;
          const current = existing.needsYouInbox;
          const currentExists = current.items.some((item) => item.key === key);
          if (!currentExists) return existing;
          removedFromInbox = true;
          const nextItems = current.items.filter((item) => item.key !== key);
          const totalCount = Math.max(0, current.totalCount - 1);
          return {
            ...existing,
            needsYouInbox: {
              ...current,
              items: nextItems,
              totalCount,
              truncated: totalCount > nextItems.length,
            },
          };
        },
      );
      if (!removedFromInbox) {
        removedKeysRef.current.delete(key);
        return;
      }

      // 仅当 inbox 项真实存在并已移除时同步首页/移动端概览计数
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

      // 单一路径刷新：广播失效事件由本 hook 订阅器与页面统一 refetch，避免双倍请求
      emitUserEvent('needs-you-invalidate', { reason: 'local-resolve' });
    },
    [client, currentItems, variables],
  );

  const inbox = workspaceReady ? data?.needsYouInbox : undefined;
  return {
    items: inbox?.items ?? [],
    totalCount: inbox?.totalCount ?? 0,
    truncated: inbox?.truncated ?? false,
    partial: inbox?.partial ?? false,
    loading: enabled && ((loading && !data) || !workspaceReady),
    error: workspaceReady ? (error as Error | undefined) ?? null : null,
    refetch: safeRefetch,
    removeItem,
    markResolved: removeItem,
  };
}
