import { useContext } from 'react';
import { getApolloContext } from '@apollo/client/react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Inbox } from 'lucide-react';
import { useHomeOverview } from '../../stores/homeOverview';
import { useNeedsYouInbox } from '../../hooks/useNeedsYouInbox';
import { needsYouKindLabel } from '../../lib/needs-you';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Skeleton } from '../ui/skeleton';

function HomeCardView({
  totalCount,
  items,
  loading,
  error,
  onOpenAll,
}: {
  totalCount: number;
  items: Array<{ key: string; kind: import('../../graphql/types').NeedsYouKind; title: string; subtitle?: string | null }>;
  loading: boolean;
  error: boolean;
  onOpenAll: (focusKey?: string) => void;
}) {
  return (
    <section
      data-testid="home-needs-you-card"
      aria-label="待处理（Needs You）"
      className="min-w-0 rounded-lg border border-warning/30 bg-card p-4 shadow-sm"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-warning/15 text-warning-text">
            <Inbox className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">待处理（Needs You）</h2>
            <p className="text-xs text-muted-foreground">权限审批、问询、变更评审、工作流节点与停滞升级</p>
          </div>
          <span
            data-testid="home-needs-you-count"
            className="ml-1 shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-text tabular-nums"
          >
            {totalCount} 项
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11"
          data-testid="home-needs-you-view-all"
          onClick={() => onOpenAll()}
        >
          查看全部
          <ArrowRight className="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      <div className="mt-3 min-w-0">
        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : totalCount === 0 && !error ? (
          <p className="py-2 text-sm text-muted-foreground" data-testid="home-needs-you-empty">
            暂无待处理
          </p>
        ) : error && items.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground" data-testid="home-needs-you-degraded">
            暂无法加载待处理摘要，点击「查看全部」进入收件箱。
          </p>
        ) : items.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground" data-testid="home-needs-you-empty">
            暂无待处理
          </p>
        ) : (
          <ul className="space-y-1.5" data-testid="home-needs-you-list">
            {items.slice(0, 3).map((item) => (
              <li key={item.key} className="min-w-0">
                <button
                  type="button"
                  onClick={() => onOpenAll(item.key)}
                  className="flex min-h-11 w-full min-w-0 items-start gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Badge variant="warning" size="sm" className="mt-0.5 shrink-0">
                    {needsYouKindLabel(item.kind)}
                  </Badge>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">{item.title}</span>
                    {item.subtitle && (
                      <span className="block truncate text-xs text-muted-foreground">{item.subtitle}</span>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function NeedsYouHomeCardWithApollo({
  count,
  navigate,
}: {
  count: number;
  navigate: ReturnType<typeof useNavigate>;
}) {
  const { items, totalCount, loading, error } = useNeedsYouInbox({
    limit: 3,
    pollIntervalMs: 0,
  });
  const displayCount = count > 0 ? count : totalCount;
  return (
    <HomeCardView
      totalCount={displayCount}
      items={items}
      loading={loading && count === 0}
      error={Boolean(error)}
      onOpenAll={(focusKey) =>
        navigate(focusKey ? `/needs-you?focus=${encodeURIComponent(focusKey)}` : '/needs-you')
      }
    />
  );
}

/**
 * 首页 Needs You 聚合入口（提案 §5.3 / 实现方案 F23）：
 * 总数来自 HOME_OVERVIEW.needsYouCount，最紧急 2~3 条摘要按需拉取 NEEDS_YOU_INBOX(limit:3)；
 * 无 Apollo 上下文（隔离单测）时仅展示总数与入口，不改动既有首页查询契约。
 */
export function NeedsYouHomeCard() {
  const navigate = useNavigate();
  const { data, loading } = useHomeOverview();
  const count = data?.needsYouCount ?? 0;
  const apolloContext = useContext(getApolloContext());
  if (!apolloContext?.client) {
    return (
      <HomeCardView
        totalCount={count}
        items={[]}
        loading={loading && !data}
        error={false}
        onOpenAll={() => navigate('/needs-you')}
      />
    );
  }
  return <NeedsYouHomeCardWithApollo count={count} navigate={navigate} />;
}
