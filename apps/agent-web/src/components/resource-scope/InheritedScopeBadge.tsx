import { Link } from 'react-router-dom';
import { Layers } from 'lucide-react';
import type { ResourceScopeData } from '@/graphql/workflow';
import { childKindLabel, rootPathForScope } from '@/lib/resource-scope';

export interface InheritedScopeBadgeProps {
  scope?: ResourceScopeData | null;
}

/**
 * 派生子流程/子工作组继承标识：展示「继承自根流程进程域」+ 根流程（最新名称）链接；
 * 不提供任何独立释放/销毁按钮。
 */
export default function InheritedScopeBadge({ scope }: InheritedScopeBadgeProps) {
  if (!scope) return null;
  const rootPath = rootPathForScope(scope.rootKind, scope.rootId);
  return (
    <div
      data-testid="inherited-scope-badge"
      data-root-kind={scope.rootKind}
      data-root-id={scope.rootId}
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-xs text-info-text"
    >
      <span className="inline-flex shrink-0 items-center gap-1.5 font-medium">
        <Layers className="size-3.5" aria-hidden="true" />
        继承自根流程进程域
      </span>
      <Link
        to={rootPath}
        data-testid="inherited-scope-root-link"
        className="min-w-0 max-w-full wrap-anywhere text-foreground underline decoration-border underline-offset-2 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {childKindLabel(scope.rootKind)}：{scope.rootName}
      </Link>
    </div>
  );
}
