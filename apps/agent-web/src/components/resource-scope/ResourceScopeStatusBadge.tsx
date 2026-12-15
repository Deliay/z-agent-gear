import { cn } from '@/lib/utils';
import { resourceScopeStatusBadge } from '@/lib/resource-scope';
import type { ResourceScopeStatus } from '@/graphql/workflow';

export interface ResourceScopeStatusBadgeProps {
  status?: ResourceScopeStatus | string | null;
  className?: string;
  testId?: string;
}

/** 通用进程域状态徽标：语义 token、text-xs 底线、圆点非 Emoji 图标 */
export default function ResourceScopeStatusBadge({
  status,
  className,
  testId = 'resource-scope-status-badge',
}: ResourceScopeStatusBadgeProps) {
  const visual = resourceScopeStatusBadge(status);
  return (
    <span
      data-testid={testId}
      data-status={status ?? ''}
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium',
        visual.badge,
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', visual.dot)} />
      <span className="whitespace-nowrap">{visual.label || '未知状态'}</span>
    </span>
  );
}
