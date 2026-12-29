import type { ReactNode } from 'react';
import { Clock } from 'lucide-react';
import type { NeedsYouItemData } from '../../graphql/types';
import { Badge } from '../ui/badge';
import {
  formatCountdown,
  formatWaitDuration,
  isExpired,
  needsYouKindLabel,
  needsYouSourceContext,
} from '../../lib/needs-you';
import { useNowTick } from '../../hooks/useNowTick';

export interface NeedsYouCardProps {
  item: NeedsYouItemData;
  children: ReactNode;
  /** 是否处于深链聚焦高亮态 */
  focused?: boolean;
  /** 消解过渡中（≤180ms，减少动效偏好直接即时） */
  removing?: boolean;
  /** 卡片级错误（保留草稿与卡片，可重试） */
  error?: string | null;
  onRetry?: () => void;
  /** 卡片顶部额外操作（如跳转上下文） */
  headerAction?: ReactNode;
  /** 过期覆盖（默认按服务端 expiresAt 本地计算） */
  expiredOverride?: boolean;
  /** 外部已由卡片持有定时器时注入当前时间，避免同卡双 1s 定时器 */
  now?: number;
}

/**
 * Needs You 卡片统一壳（提案 §5.3 / 实现方案 F21）：
 * 来源标签、标题/副信息、倒计时（tabular-nums，仅 expiresAt 驱动）或等待时长、
 * 卡片级错误提示；输入区由具体卡片按 key 常驻，轮询刷新不卸载草稿。
 */
export function NeedsYouCard({
  item,
  children,
  focused = false,
  removing = false,
  error = null,
  onRetry,
  headerAction,
  expiredOverride,
  now: injectedNow,
}: NeedsYouCardProps) {
  // 有 expiresAt 由具体卡片注入 now（单定时器）；无 expiresAt 时仍需慢 tick 推进「已等待」时长
  const internalNow = useNowTick(
    item.expiresAt ? 1000 : 30_000,
    injectedNow === undefined,
  );
  const now = injectedNow ?? internalNow;
  const expired = expiredOverride ?? isExpired(item.expiresAt, now);
  const countdown = formatCountdown(item.expiresAt, now);
  const wait = formatWaitDuration(item.createdAt, now);
  const source = needsYouSourceContext(item);

  return (
    <article
      id={`needs-you-card-${item.key}`}
      data-testid={`needs-you-card-${item.key}`}
      data-kind={item.kind}
      data-focused={focused}
      data-expired={expired}
      tabIndex={-1}
      aria-current={focused ? 'true' : undefined}
      className={`min-w-0 rounded-lg border bg-card p-4 text-card-foreground shadow-sm transition-all duration-150 motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        focused ? 'border-primary ring-2 ring-primary/30' : 'border-border'
      } ${expired ? 'opacity-70' : ''} ${
        removing ? 'pointer-events-none translate-y-1 opacity-0 motion-reduce:translate-y-0' : ''
      }`}
    >
      <header className="flex min-w-0 flex-wrap items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <Badge variant="warning" size="sm">
            {needsYouKindLabel(item.kind)}
          </Badge>
          {expired && (
            <Badge variant="outline" size="sm">
              已过期
            </Badge>
          )}
          {item.expiresAt ? (
            <span
              data-testid="needs-you-countdown"
              role="timer"
              aria-live="off"
              className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-xs tabular-nums ${
                expired
                  ? 'border-destructive/30 bg-destructive/10 text-destructive-text'
                  : 'border-warning/30 bg-warning/15 text-warning-text'
              }`}
            >
              <Clock className="size-3 shrink-0" aria-hidden="true" />
              {expired ? '00:00' : countdown ?? '--:--'}
            </span>
          ) : (
            <span
              data-testid="needs-you-wait-duration"
              className="shrink-0 text-xs tabular-nums text-muted-foreground"
            >
              {wait}
            </span>
          )}
        </div>
        {headerAction}
      </header>

      <div className="mt-2 min-w-0">
        <h3 className="min-w-0 break-words text-base font-semibold text-foreground">{item.title}</h3>
        {source && (
          <p className="mt-0.5 min-w-0 break-words text-xs text-muted-foreground">{source}</p>
        )}
      </div>

      <div className="mt-3 min-w-0">{children}</div>

      {error && (
        <div
          role="alert"
          data-testid="needs-you-card-error"
          className="mt-3 flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
        >
          <span className="min-w-0 flex-1 break-words">{error}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="min-h-11 shrink-0 rounded-md border border-input px-2.5 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              重试
            </button>
          )}
        </div>
      )}
    </article>
  );
}

export interface NeedsYouResolvedPayload {
  alreadyResolved?: boolean;
}

export type NeedsYouResolvedHandler = (key: string, info?: NeedsYouResolvedPayload) => void;
