import { useCallback, useEffect, useRef, useState } from 'react';
import { useApolloClient } from '@apollo/client/react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, Inbox, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import type { NeedsYouItemData } from '../graphql/types';
import { useNeedsYouInbox } from '../hooks/useNeedsYouInbox';
import { useWorkspaceStore } from '../stores/workspace';
import { useHomeOverview } from '../stores/homeOverview';
import {
  canSwitchWorkspaceForFocus,
  findFocusItem,
  nextFocusKey,
  parseNeedsYouDeepLink,
} from '../lib/needs-you';
import { Button } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import { PermissionCard } from '../components/needs-you/PermissionCard';
import { ElicitationCard } from '../components/needs-you/ElicitationCard';
import { SessionReviewCard } from '../components/needs-you/SessionReviewCard';
import { WorkflowHumanNodeCard } from '../components/needs-you/WorkflowHumanNodeCard';
import { WorkgroupStalledCard } from '../components/needs-you/WorkgroupStalledCard';
import type { NeedsYouResolvedHandler } from '../components/needs-you/NeedsYouCard';

const FOCUS_NOT_FOUND_MESSAGE = '当前工作区未找到该待办（可能已处理、已过期或位于其他工作区）';
const REMOVE_ANIMATION_MS = 180;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function NeedsYouCardForItem({
  item,
  focused,
  removing,
  onResolved,
}: {
  item: NeedsYouItemData;
  focused: boolean;
  removing: boolean;
  onResolved: NeedsYouResolvedHandler;
}) {
  switch (item.kind) {
    case 'PERMISSION':
      return <PermissionCard item={item} focused={focused} removing={removing} onResolved={onResolved} />;
    case 'ELICITATION':
      return <ElicitationCard item={item} focused={focused} removing={removing} onResolved={onResolved} />;
    case 'SESSION_REVIEW':
      return <SessionReviewCard item={item} focused={focused} removing={removing} onResolved={onResolved} />;
    case 'WORKFLOW_HUMAN_NODE':
      return <WorkflowHumanNodeCard item={item} focused={focused} removing={removing} onResolved={onResolved} />;
    case 'WORKGROUP_STALLED':
      return <WorkgroupStalledCard item={item} focused={focused} removing={removing} onResolved={onResolved} />;
  }
}

/**
 * `/needs-you` 聚合收件箱页（提案 §5.3 / 实现方案 F22）：
 * 五类待办同屏、倒计时、连续消解与焦点管理、Web Push 深链聚焦/工作区切换、
 * 360px 单列无横向溢出与减少动效适配。
 */
export default function NeedsYouPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const client = useApolloClient();
  const { current, myWorkspaces, select } = useWorkspaceStore();
  const { refetch: refetchHomeOverview } = useHomeOverview();
  const { items, totalCount, truncated, partial, loading, error, refetch, removeItem } =
    useNeedsYouInbox({ limit: 50 });
  const [focusTarget, setFocusTarget] = useState<ReturnType<typeof parseNeedsYouDeepLink> | null>(() => parseNeedsYouDeepLink(location.search));
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [focusNotice, setFocusNotice] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [workspaceSwitching, setWorkspaceSwitching] = useState(false);
  const focusProcessedRef = useRef<string | null>(null);
  const workspaceAttemptRef = useRef<string | null>(null);
  const lastDeepLinkKeyRef = useRef<string | null>(null);
  const resolvingRef = useRef<Set<string>>(new Set());
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const rafCancelRef = useRef<(() => void) | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      rafCancelRef.current?.();
      rafCancelRef.current = null;
    };
  }, []);

  // 深链参数消费：捕获 focus/workspaceId 后立即清理 query 参数，只对每个新 deep-link 消费一次
  useEffect(() => {
    const parsed = parseNeedsYouDeepLink(location.search);
    if (!parsed.focus) {
      lastDeepLinkKeyRef.current = null;
      return;
    }
    const key = `${parsed.focus}|${parsed.workspaceId ?? ''}`;
    if (lastDeepLinkKeyRef.current === key) return;
    lastDeepLinkKeyRef.current = key;
    setFocusTarget(parsed);
    focusProcessedRef.current = null;
    workspaceAttemptRef.current = null;
    setFocusNotice(null);
    navigate('/needs-you', { replace: true });
  }, [location.search, navigate]);

  // 深链工作区切换 + focus 定位（不泄露不可见工作区；消费后不因用户手动切工作区被拉回）
  useEffect(() => {
    const target = focusTarget;
    if (!target || !target.focus) return;
    const currentId = current?.id ?? null;
    if (target.workspaceId && target.workspaceId !== currentId) {
      if (canSwitchWorkspaceForFocus(target.workspaceId, currentId, myWorkspaces)) {
        if (workspaceSwitching) return;
        const attemptKey = `${target.focus}|${target.workspaceId}|${currentId}`;
        if (workspaceAttemptRef.current === attemptKey) return;
        workspaceAttemptRef.current = attemptKey;
        if (select(target.workspaceId)) {
          setWorkspaceSwitching(true);
          setFocusNotice(null);
          setFocusedKey(null);
          // 沿用 WorkspaceSwitcher 切换链路：selectWorkspace + resetStore 清理跨工作区缓存，并刷新首页聚合与 inbox 后定位
          const resetStore = (client as { resetStore?: () => Promise<unknown> }).resetStore;
          const resetPromise = typeof resetStore === 'function'
            ? Promise.resolve(resetStore()).catch(() => undefined)
            : Promise.resolve();
          void resetPromise
            .then(() => Promise.all([Promise.resolve(refetchHomeOverview()), Promise.resolve(refetch())]))
            .catch(() => undefined)
            .finally(() => setWorkspaceSwitching(false));
        }
        return;
      }
      // loading / 首屏错误未就绪时不 finalize，等列表到达后再定位首项
      if (loading || (Boolean(error) && items.length === 0)) return;
      const marker = `denied|${target.focus}|${target.workspaceId}|${currentId}`;
      if (focusProcessedRef.current === marker) return;
      focusProcessedRef.current = marker;
      setFocusNotice(FOCUS_NOT_FOUND_MESSAGE);
      setFocusedKey(items[0]?.key ?? null);
      setFocusTarget(null);
      return;
    }
    if (workspaceSwitching || loading) return;
    if (Boolean(error) && items.length === 0) return;
    const marker = `${target.focus}|${target.workspaceId ?? ''}|${currentId}`;
    if (focusProcessedRef.current === marker) return;
    focusProcessedRef.current = marker;
    const hit = findFocusItem(items, target.focus);
    if (hit) {
      setFocusedKey(hit.key);
      setFocusNotice(null);
    } else {
      setFocusNotice(FOCUS_NOT_FOUND_MESSAGE);
      setFocusedKey(items[0]?.key ?? null);
      setAnnouncement(items.length > 0 ? '该待办已消解，已定位到下一条' : '该待办已消解');
    }
    setFocusTarget(null);
  }, [focusTarget, current?.id, myWorkspaces, select, loading, error, items, workspaceSwitching, client, refetch, refetchHomeOverview]);

  // 聚焦项滚动只随 focusedKey 变化触发；轮询刷新 items 新数组不打断用户滚动/输入
  useEffect(() => {
    if (!focusedKey || typeof document === 'undefined') return;
    const element = document.getElementById(`needs-you-card-${focusedKey}`);
    element?.scrollIntoView?.({ block: 'center' });
  }, [focusedKey]);

  const scheduleFocus = useCallback((nextKey: string | null) => {
    if (typeof document === 'undefined') return;
    rafCancelRef.current?.();
    let cancelled = false;
    const run = () => {
      if (cancelled) return;
      const targetElement = nextKey
        ? document.getElementById(`needs-you-card-${nextKey}`)
        : (listRef.current && listRef.current.isConnected ? listRef.current : pageRef.current);
      targetElement?.focus?.();
    };
    if (typeof requestAnimationFrame === 'function') {
      const frameId = requestAnimationFrame(run);
      rafCancelRef.current = () => {
        cancelled = true;
        cancelAnimationFrame(frameId);
      };
    } else {
      const timeoutId = setTimeout(run, 0);
      rafCancelRef.current = () => {
        cancelled = true;
        clearTimeout(timeoutId);
      };
    }
  }, []);

  const handleResolved = useCallback<NeedsYouResolvedHandler>(
    (key, info) => {
      if (resolvingRef.current.has(key)) return;
      resolvingRef.current.add(key);
      const remaining = items.filter((item) => item.key !== key);
      const next = nextFocusKey(remaining, focusedKey ?? key);
      setRemovingKey(key);
      setAnnouncement(
        info?.alreadyResolved
          ? '该待办已处理或已过期，已自动消解'
          : next
            ? '已处理，已切换到下一条待办'
            : '已全部处理',
      );
      if (info?.alreadyResolved) {
        toast.info('该待办已处理或已过期，已自动消解');
      } else {
        toast.success('已处理');
      }
      const delay = prefersReducedMotion() ? 0 : REMOVE_ANIMATION_MS;
      const timer = setTimeout(() => {
        timersRef.current.delete(timer);
        removeItem(key);
        setRemovingKey(null);
        setFocusedKey(next);
        resolvingRef.current.delete(key);
        scheduleFocus(next);
      }, delay);
      timersRef.current.add(timer);
    },
    [focusedKey, items, removeItem, scheduleFocus],
  );

  const displayLoading = loading || workspaceSwitching;
  const showFullError = Boolean(error) && items.length === 0 && !displayLoading;
  const showInlineError = Boolean(error) && items.length > 0 && !workspaceSwitching;

  return (
    <div
      ref={pageRef}
      tabIndex={-1}
      data-testid="needs-you-page"
      className="mx-auto flex min-h-0 w-full min-w-0 max-w-3xl flex-col gap-4 overflow-x-hidden px-3 py-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:px-6 focus-visible:outline-none"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border pb-3">
        <button
          type="button"
          onClick={() => navigate('/')}
          data-testid="needs-you-back"
          className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          返回
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-warning/15 text-warning-text">
            <Inbox className="size-4" aria-hidden="true" />
          </span>
          <h1 className="min-w-0 truncate text-lg font-semibold text-foreground">待处理（Needs You）</h1>
          <span
            data-testid="needs-you-total-count"
            className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-text tabular-nums"
          >
            {totalCount} 项
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11 shrink-0"
          data-testid="needs-you-refresh"
          onClick={() => void refetch()}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          刷新
        </Button>
      </header>

      <div aria-live="polite" className="sr-only" data-testid="needs-you-announcement">
        {announcement}
      </div>

      {focusNotice && (
        <div
          role="status"
          data-testid="needs-you-focus-notice"
          className="min-w-0 break-words rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning-text"
        >
          {focusNotice}
        </div>
      )}
      {partial && (
        <div
          role="status"
          data-testid="needs-you-partial-notice"
          className="min-w-0 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-text"
        >
          部分来源暂不可用，当前结果可能不完整，可点击刷新重试。
        </div>
      )}
      {truncated && (
        <div
          role="status"
          data-testid="needs-you-truncated-notice"
          className="min-w-0 break-words rounded-md border border-info/30 bg-info/10 px-3 py-2 text-xs text-info-text"
        >
          仅显示前 {items.length} 条，请先处理高优项或稍后刷新。
        </div>
      )}
      {showInlineError && (
        <div
          role="alert"
          className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
        >
          <span className="min-w-0 flex-1 break-words">刷新失败，已显示最近加载的数据。</span>
          <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => void refetch()}>
            重试
          </Button>
        </div>
      )}

      {displayLoading ? (
        <div className="space-y-3" data-testid="needs-you-loading">
          <Skeleton className="h-28 w-full rounded-lg" />
          <Skeleton className="h-28 w-full rounded-lg" />
          <Skeleton className="h-28 w-full rounded-lg" />
        </div>
      ) : showFullError ? (
        <div
          role="alert"
          data-testid="needs-you-error"
          className="flex flex-col items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/10 p-6 text-center"
        >
          <p className="text-sm font-medium text-destructive-text">待处理列表加载失败</p>
          <p className="max-w-full break-words text-xs text-muted-foreground">{error?.message}</p>
          <Button type="button" className="min-h-11" onClick={() => void refetch()}>
            重试
          </Button>
        </div>
      ) : items.length === 0 ? (
        <div
          data-testid="needs-you-empty"
          className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-card px-4 py-10 text-center"
        >
          <span className="inline-flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Inbox className="size-5" aria-hidden="true" />
          </span>
          <p className="text-sm font-medium text-foreground">暂无待处理</p>
          <p className="text-xs text-muted-foreground">新的权限审批、问询、评审或工作流节点会出现在这里。</p>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => navigate('/sessions')}>
            回到会话
          </Button>
        </div>
      ) : (
        <div ref={listRef} tabIndex={-1} className="flex min-w-0 flex-col gap-3 focus-visible:outline-none" data-testid="needs-you-list">
          {items.map((item) => (
            <NeedsYouCardForItem
              key={item.key}
              item={item}
              focused={focusedKey === item.key}
              removing={removingKey === item.key}
              onResolved={handleResolved}
            />
          ))}
        </div>
      )}
    </div>
  );
}
