import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import type { DocumentNode } from 'graphql';
import { useMutation } from '@apollo/client/react';
import { ChevronDown, RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  RELEASE_RESOURCE_SCOPE,
  RETRY_RELEASE_RESOURCE_SCOPE,
  type ReleaseResourceScopeMutation,
  type ResourceScopeData,
  type ResourceScopeRootKind,
  type RetryReleaseResourceScopeMutation,
} from '@/graphql/workflow';
import {
  canRetryStaleBindingsOnly,
  childKindLabel,
  failedStaleBindings,
  isolationModeDescription,
  isolationModeLabel,
  releasedStaleBindings,
  resourceScopeSummary,
  rootPathForScope,
  scopeDegradeReasonText,
  scopeReleaseErrorText,
  shouldShowReleaseResource,
  shouldShowRetryRelease,
  shouldShowUnreleasedBadge,
  staleBindingControllerLabel,
  staleBindingStatusLabel,
} from '@/lib/resource-scope';
import ResourceScopeStatusBadge from './ResourceScopeStatusBadge';

export type ResourceScopePanelVariant = 'full' | 'drawer';

export interface ResourceScopePanelProps {
  rootKind: ResourceScopeRootKind;
  rootId: string;
  scope?: ResourceScopeData | null;
  /** 服务端派生布尔（WorkflowInstance/Workgroup.resourceUnreleased）；缺省回退 scope.resourceUnreleased */
  resourceUnreleased?: boolean | null;
  /** mutation 返回最新 ResourceScope 后回调（页面可 refetch 列表/详情） */
  onScopeUpdated?: (scope: ResourceScopeData) => void;
  /** 释放/重试成功后需要一并刷新的列表/摘要查询（如 HOME_OVERVIEW / GET_WORKFLOW_INSTANCES / GET_WORKGROUP_SUMMARIES） */
  refetchQueries?: DocumentNode[];
  /** 呈现变体：full 保持既有完整面板（工作组/既有页面），drawer 为实例资源抽屉内的紧凑层级 */
  variant?: ResourceScopePanelVariant;
}

type ScopeAction = 'release' | 'retry' | 'retry-stale';

/**
 * 根工作流/根工作组详情资源面板：
 * - 展示状态徽标、降级/失败原因、活跃会话数、关联子流程、端口映射与旧控制器残留；
 * - 按钮完全按服务端派生布尔（canRelease / canRetryRelease）与状态语义展示；
 * - mutation 返回最新 ResourceScope 即时收敛（失败就地提示、保留可重试）；
 * - drawer 变体压缩摘要并将低关注度明细收纳至默认收起、可键盘操作的「资源明细」。
 */
export default function ResourceScopePanel({
  rootKind,
  rootId,
  scope,
  resourceUnreleased,
  onScopeUpdated,
  refetchQueries,
  variant = 'full',
}: ResourceScopePanelProps) {
  const [currentScope, setCurrentScope] = useState<ResourceScopeData | null>(scope ?? null);
  const [resultOverride, setResultOverride] = useState(false);
  const [pendingAction, setPendingAction] = useState<ScopeAction | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const isDrawer = variant === 'drawer';

  const [releaseResourceScope] = useMutation<ReleaseResourceScopeMutation>(
    RELEASE_RESOURCE_SCOPE,
    refetchQueries && refetchQueries.length > 0 ? { refetchQueries } : undefined,
  );
  const [retryReleaseResourceScope] = useMutation<RetryReleaseResourceScopeMutation>(
    RETRY_RELEASE_RESOURCE_SCOPE,
    refetchQueries && refetchQueries.length > 0 ? { refetchQueries } : undefined,
  );

  // 外部轮询/refetch 返回新对象时同步；未返回前保留 mutation 返回的最新结果，避免回退旧状态
  // 仅同步 scope 与结果覆盖标记，不触碰本地明细展开态（轮询不得重置用户展开）。
  useEffect(() => {
    setCurrentScope(scope ?? null);
    setResultOverride(false);
  }, [scope]);

  if (!currentScope) return null;

  const summary = resourceScopeSummary(currentScope);
  const failedBindings = failedStaleBindings(currentScope);
  const releasedBindings = releasedStaleBindings(currentScope);
  // mutation 返回的最新 scope 优先于尚未 refetch 的父级派生布尔（仍以服务端返回值为唯一来源）
  const unreleased = resultOverride
    ? currentScope.resourceUnreleased
    : (resourceUnreleased ?? currentScope.resourceUnreleased);
  const degradeText = scopeDegradeReasonText(currentScope);
  const releaseErrorText = scopeReleaseErrorText(currentScope);
  const isolationLabel = isolationModeLabel(currentScope.isolationMode);
  const isolationDescription = isolationModeDescription(currentScope.isolationMode);
  const busy = pendingAction !== null;

  const runAction = async (action: ScopeAction) => {
    if (busy) return;
    setPendingAction(action);
    setActionError(null);
    try {
      const variables = { rootKind, rootId };
      if (action === 'release') {
        const result = await releaseResourceScope({ variables });
        const updated = result.data?.releaseResourceScope;
        if (updated) {
          setCurrentScope(updated);
          setResultOverride(true);
          onScopeUpdated?.(updated);
        }
        toast.success('已提交资源释放');
      } else {
        const result = await retryReleaseResourceScope({ variables });
        const updated = result.data?.retryReleaseResourceScope;
        if (updated) {
          setCurrentScope(updated);
          setResultOverride(true);
          onScopeUpdated?.(updated);
        }
        toast.success(action === 'retry-stale' ? '已提交旧控制器残留清理' : '已提交重试释放');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '操作失败，请稍后重试';
      setActionError(message);
      toast.error(message);
    } finally {
      setPendingAction(null);
    }
  };

  const groupClassName = isDrawer
    ? 'min-w-0 border-b border-border pb-3 last:border-b-0 last:pb-0'
    : 'mt-3 min-w-0';

  const childrenSection =
    currentScope.children.length > 0 ? (
      <div className={groupClassName}>
        <h3 className="text-xs font-medium text-muted-foreground">关联子流程</h3>
        <ul className="mt-1 space-y-1">
          {currentScope.children.map((child) => (
            <li
              key={`${child.kind}:${child.id}`}
              data-testid={`resource-scope-child-${child.id}`}
              className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs"
            >
              <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-muted-foreground">
                {childKindLabel(child.kind)}
              </span>
              <Link
                to={rootPathForScope(child.kind, child.id)}
                className="min-w-0 max-w-full wrap-anywhere text-foreground underline decoration-border underline-offset-2 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {child.name}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  const gatewaysSection =
    currentScope.gateways.length > 0 ? (
      <div className={groupClassName}>
        <h3 className="text-xs font-medium text-muted-foreground">端口映射</h3>
        <ul className="mt-1 space-y-1">
          {currentScope.gateways.map((gateway) => (
            <li
              key={gateway.id}
              data-testid={`resource-scope-gateway-${gateway.id}`}
              className={
                isDrawer
                  ? 'flex min-w-0 flex-col gap-0.5 rounded-md bg-background/60 p-2 text-xs'
                  : 'flex min-w-0 flex-col gap-0.5 rounded-md border border-border p-2 text-xs'
              }
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="min-w-0 wrap-anywhere font-medium text-foreground">
                  {gateway.name}
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  端口 {gateway.port}
                </span>
                <span className="shrink-0 text-muted-foreground">{gateway.status}</span>
              </div>
              <span className="min-w-0 break-all text-muted-foreground">
                {gateway.endpoint}
              </span>
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  const releasedHistoryList = (
    <ul className="mt-2 space-y-1">
      {releasedBindings.map((binding) => (
        <li
          key={`${binding.controllerId}:${binding.recordedAt}`}
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground"
        >
          <span className="min-w-0 wrap-anywhere">
            {staleBindingControllerLabel(binding)}
          </span>
          <span className="shrink-0">{staleBindingStatusLabel(binding.status)}</span>
        </li>
      ))}
    </ul>
  );

  return (
    <section
      data-testid="resource-scope-panel"
      aria-label="资源进程域"
      className="min-w-0 rounded-lg border border-border bg-card p-4 text-sm shadow-sm"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <h2 className="shrink-0 text-sm font-semibold text-foreground">资源进程域</h2>
        <ResourceScopeStatusBadge status={currentScope.status} />
        {shouldShowUnreleasedBadge(unreleased) && (
          <span
            data-testid="resource-scope-unreleased-badge"
            className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-text"
          >
            资源未释放
          </span>
        )}
        {!isDrawer && (
          <span className="min-w-0 wrap-anywhere text-xs text-muted-foreground">
            {isolationLabel}
          </span>
        )}
      </div>

      {isDrawer ? (
        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex min-w-0 items-center gap-1">
            <span className="shrink-0">活跃会话</span>
            <span
              data-testid="resource-scope-active-sessions"
              className="shrink-0 font-semibold tabular-nums text-foreground"
            >
              {summary.activeSessionCount}
            </span>
          </span>
          <span className="inline-flex min-w-0 items-center gap-1">
            <span className="shrink-0">关联子流程</span>
            <span
              data-testid="resource-scope-children-count"
              className="shrink-0 font-semibold tabular-nums text-foreground"
            >
              {summary.childCount}
            </span>
          </span>
          <span className="inline-flex min-w-0 items-center gap-1">
            <span className="shrink-0">端口映射</span>
            <span
              data-testid="resource-scope-gateways-count"
              className="shrink-0 font-semibold tabular-nums text-foreground"
            >
              {summary.gatewayCount}
            </span>
          </span>
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
          <div className="min-w-0 rounded-md bg-muted/40 px-3 py-2">
            <div className="text-muted-foreground">活跃会话</div>
            <div
              data-testid="resource-scope-active-sessions"
              className="mt-0.5 text-sm font-semibold tabular-nums text-foreground"
            >
              {summary.activeSessionCount}
            </div>
          </div>
          <div className="min-w-0 rounded-md bg-muted/40 px-3 py-2">
            <div className="text-muted-foreground">关联子流程</div>
            <div
              data-testid="resource-scope-children-count"
              className="mt-0.5 text-sm font-semibold tabular-nums text-foreground"
            >
              {summary.childCount}
            </div>
          </div>
          <div className="min-w-0 rounded-md bg-muted/40 px-3 py-2">
            <div className="text-muted-foreground">端口映射</div>
            <div
              data-testid="resource-scope-gateways-count"
              className="mt-0.5 text-sm font-semibold tabular-nums text-foreground"
            >
              {summary.gatewayCount}
            </div>
          </div>
        </div>
      )}

      {degradeText && (
        <div
          data-testid="resource-scope-degrade-reason"
          className="mt-3 rounded-md border border-warning/30 bg-warning/10 p-3 text-xs text-warning-text"
        >
          <p className="min-w-0 wrap-anywhere">{degradeText}</p>
        </div>
      )}

      {releaseErrorText && (
        <div
          role="alert"
          data-testid="resource-scope-release-error"
          className="mt-3 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive-text"
        >
          <p className="min-w-0 wrap-anywhere">释放失败：{releaseErrorText}</p>
        </div>
      )}

      {!isDrawer && childrenSection}
      {!isDrawer && gatewaysSection}

      {failedBindings.length > 0 && (
        <div
          data-testid="resource-scope-stale-bindings"
          className="mt-3 min-w-0 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-warning-text"
        >
          <p className="font-medium">旧控制器残留进程域</p>
          <ul className="mt-1.5 space-y-1.5">
            {failedBindings.map((binding) => (
              <li
                key={`${binding.controllerId}:${binding.recordedAt}`}
                data-testid={`resource-scope-stale-binding-${binding.controllerId}`}
                className="min-w-0"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="min-w-0 wrap-anywhere font-medium text-foreground">
                    {staleBindingControllerLabel(binding)}
                  </span>
                  <span className="shrink-0">{staleBindingStatusLabel(binding.status)}</span>
                </div>
                {binding.error && (
                  <p className="mt-0.5 min-w-0 wrap-anywhere text-destructive-text">
                    {binding.error}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {!isDrawer && releasedBindings.length > 0 && (
        <details
          data-testid="resource-scope-stale-history"
          className="mt-3 min-w-0 rounded-md border border-border bg-muted/30 p-3 text-xs"
        >
          <summary className="cursor-pointer font-medium text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            已清理的旧控制器记录（{releasedBindings.length}）
          </summary>
          {releasedHistoryList}
        </details>
      )}

      {isDrawer && (
        <>
          <button
            type="button"
            data-testid="resource-scope-details-toggle"
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            onClick={() => setDetailsOpen((open) => !open)}
            className="mt-3 flex w-full min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>资源明细</span>
            <ChevronDown
              className={`size-3.5 shrink-0 transition-transform ${detailsOpen ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>
          {detailsOpen && (
            <div
              id={detailsId}
              data-testid="resource-scope-details"
              className="mt-2 min-w-0 space-y-3 rounded-md border border-border bg-muted/30 p-3 text-xs"
            >
              {(isolationLabel || isolationDescription) && (
                <div className={groupClassName}>
                  <h3 className="text-xs font-medium text-muted-foreground">执行模式</h3>
                  {isolationLabel && (
                    <p className="mt-1 min-w-0 wrap-anywhere font-medium text-foreground">
                      {isolationLabel}
                    </p>
                  )}
                  {isolationDescription && (
                    <p className="mt-0.5 min-w-0 wrap-anywhere text-muted-foreground">
                      {isolationDescription}
                    </p>
                  )}
                </div>
              )}
              {childrenSection}
              {gatewaysSection}
              {releasedBindings.length > 0 && (
                <div className={groupClassName}>
                  <h3 className="text-xs font-medium text-muted-foreground">
                    已清理的旧控制器记录（{releasedBindings.length}）
                  </h3>
                  {releasedHistoryList}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {actionError && (
        <p
          role="alert"
          data-testid="resource-scope-action-error"
          className="mt-3 min-w-0 wrap-anywhere text-xs text-destructive-text"
        >
          {actionError}
        </p>
      )}

      {(shouldShowReleaseResource(currentScope) ||
        shouldShowRetryRelease(currentScope) ||
        canRetryStaleBindingsOnly(currentScope)) && (
        <div className="mt-4 flex min-w-0 flex-wrap items-center gap-2">
          {shouldShowReleaseResource(currentScope) && (
            <Button
              size="sm"
              variant="destructive"
              data-testid="resource-scope-release-button"
              disabled={busy}
              onClick={() => void runAction('release')}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              {pendingAction === 'release' ? '释放中…' : '立即释放资源'}
            </Button>
          )}
          {shouldShowRetryRelease(currentScope) && (
            <Button
              size="sm"
              variant="outline"
              data-testid="resource-scope-retry-button"
              disabled={busy}
              onClick={() => void runAction('retry')}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {pendingAction === 'retry' ? '重试中…' : '重试释放'}
            </Button>
          )}
          {canRetryStaleBindingsOnly(currentScope) && (
            <Button
              size="sm"
              variant="outline"
              data-testid="resource-scope-retry-stale-button"
              disabled={busy}
              onClick={() => void runAction('retry-stale')}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {pendingAction === 'retry-stale'
                ? '清理中…'
                : '重试清理旧控制器残留'}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
