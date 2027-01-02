import { Fragment, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Layers,
  List,
  MoreHorizontal,
  Network,
  Pencil,
  Server,
  Trash2,
} from 'lucide-react';
import MobileBackButton from '@/components/MobileBackButton';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuPopup,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EnvCapsulePopover } from '@/components/ui/env-capsule-popover';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { useIsMobile } from '@/hooks/useIsMobile';
import { useContainerLayout } from '@/hooks/useContainerLayout';
import type { LayoutTier } from '@/lib/container-layout';
import { pendingApprovalSummary } from './pending-approval';
import {
  nodeStatusLabel,
  nodeStatusVisual,
  resolveLastNodeSemanticType,
} from './WorkflowNodeTreeConstants';
import WorkflowEnvInfoDialog from './WorkflowEnvInfoDialog';
import type { WorkflowInstanceData } from '@/graphql/workflow';
import { shouldShowUnreleasedBadge } from '@/lib/resource-scope';

export interface WorkflowTopBarProps {
  instance: WorkflowInstanceData;
  viewMode: 'list' | 'graph';
  onViewModeChange: (mode: 'list' | 'graph') => void;
  onOpenRename: () => void;
  onOpenInspector: () => void;
  /** 点击待审批胶囊：优先定位首个待审批节点/会话（页面统一编排） */
  onOpenPendingApproval?: () => void;
  onArchive: () => void;
  onOpenDelete: () => void;
  /** 点击「资源未释放」标识打开「实例资源」抽屉 */
  onOpenResourceScope?: () => void;
  /** 容器档位：未传时自身 header 通过 useContainerLayout 测量 */
  layout?: LayoutTier;
}

/**
 * 工作流实例详情页单行顶部上下文栏（Issue #945 容器档位自适应）：
 * - 宽档保持完整信息与工具栏；中/窄档按容器宽度收敛次要信息/操作并保留核心入口；
 * - 实例名称弹性截断；进度与待审批始终常驻；实例资源入口与计数全档可达；
 * - 窄档环境信息/最近节点状态/资源未释放/重命名收入「更多操作」菜单。
 */
export default function WorkflowTopBar({
  instance,
  viewMode,
  onViewModeChange,
  onOpenRename,
  onOpenInspector,
  onOpenPendingApproval,
  onArchive,
  onOpenDelete,
  onOpenResourceScope,
  layout,
}: WorkflowTopBarProps) {
  const isMobile = useIsMobile();
  const [topBarEl, setTopBarEl] = useState<HTMLElement | null>(null);
  const measured = useContainerLayout<HTMLElement>(topBarEl);
  const tier: LayoutTier = layout ?? measured.tier;
  const [menuOpen, setMenuOpen] = useState(false);
  const [envInfoOpen, setEnvInfoOpen] = useState(false);

  const doneCount = instance.nodes.filter((node) => node.status === 'DONE').length;
  const totalCount = instance.nodes.length;
  const resourceCount =
    instance.blackboard.length +
    instance.pullRequestLinks.length +
    instance.additionalPrompts.length;

  const envLabel =
    instance.controller?.name ||
    instance.workingDirectory?.name ||
    instance.workflowWorktreeBranch ||
    null;
  const envCwd = instance.workingDirectory?.name ?? null;

  const pendingApproval = pendingApprovalSummary(instance);
  const lastNodeType = resolveLastNodeSemanticType(instance);
  const lastNodeStatus = instance.lastNodeStatus;
  const showLastNodeStatus = Boolean(lastNodeStatus) && instance.currentNodeNames.length === 0;
  const resourceUnreleased = shouldShowUnreleasedBadge(instance.resourceUnreleased);
  const isWide = tier === 'wide';
  const isCompact = tier === 'compact';
  const isNarrow = tier === 'narrow';
  const showInlineLastNode = isWide && showLastNodeStatus && !isMobile;

  const closeMenuAnd = (callback?: () => void) => {
    setMenuOpen(false);
    callback?.();
  };

  const moreSections: Array<{ id: string; content: ReactNode }> = [];

  if (!isWide) {
    const infoItems: ReactNode[] = [];
    if (showLastNodeStatus && lastNodeStatus) {
      infoItems.push(
        <DropdownMenuItem
          key="last-node"
          data-testid="workflow-overflow-last-node-status"
          disabled
          title={instance.lastNodeName ?? undefined}
          className="cursor-default"
        >
          <span
            aria-hidden="true"
            className={`size-1.5 shrink-0 rounded-full ${nodeStatusVisual(lastNodeStatus, lastNodeType).badge}`}
          />
          <span className="min-w-0 truncate">
            {instance.lastNodeName} · {nodeStatusLabel(lastNodeStatus, lastNodeType)}
          </span>
        </DropdownMenuItem>,
      );
    }
    if (isNarrow && envLabel) {
      infoItems.push(
        <DropdownMenuItem
          key="env-info"
          data-testid="workflow-overflow-env-info"
          onClick={() => closeMenuAnd(() => setEnvInfoOpen(true))}
        >
          <Server className="size-3.5" />
          环境信息
        </DropdownMenuItem>,
      );
    }
    if (isNarrow && resourceUnreleased) {
      infoItems.push(
        <DropdownMenuItem
          key="resource-unreleased"
          data-testid="workflow-overflow-resource-unreleased"
          onClick={() => closeMenuAnd(() => onOpenResourceScope?.())}
          title="查看实例资源（资源未释放）"
          className="text-warning-text"
        >
          <AlertTriangle className="size-3.5" />
          资源未释放
        </DropdownMenuItem>,
      );
    }
    if (infoItems.length > 0) {
      moreSections.push({ id: 'info', content: infoItems });
    }
    if (isNarrow) {
      moreSections.push({
        id: 'actions',
        content: (
          <DropdownMenuItem
            key="rename"
            data-testid="workflow-overflow-rename"
            onClick={() => closeMenuAnd(onOpenRename)}
          >
            <Pencil className="size-3.5" />
            重命名
          </DropdownMenuItem>
        ),
      });
    }
  }

  moreSections.push({
    id: 'lifecycle',
    content: (
      <>
        <DropdownMenuItem key="archive" data-testid="workflow-menu-archive" onClick={onArchive}>
          {instance.archived ? (
            <>
              <ArchiveRestore className="size-3.5" />
              <span>取消归档</span>
            </>
          ) : (
            <>
              <Archive className="size-3.5" />
              <span>归档</span>
            </>
          )}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          key="delete"
          data-testid="workflow-menu-delete"
          className="text-destructive-text data-highlighted:bg-destructive/10 data-highlighted:text-destructive-text"
          onClick={onOpenDelete}
        >
          <Trash2 className="size-3.5" />
          <span>删除实例</span>
        </DropdownMenuItem>
      </>
    ),
  });

  return (
    <header
      ref={setTopBarEl}
      data-testid="workflow-top-bar"
      data-layout={tier}
      className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-card px-3 md:px-4"
    >
      <MobileBackButton to="/workflows" />
      <h1 className="min-w-0 flex-1 truncate text-base font-semibold text-foreground">
        {instance.name}
      </h1>
      {!isNarrow && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="重命名实例"
          title="重命名实例"
          onClick={onOpenRename}
          className="shrink-0"
        >
          <Pencil className="size-3.5" />
        </Button>
      )}

      <span
        data-testid="workflow-progress-badge"
        aria-label={`已完成 ${doneCount}/${totalCount}`}
        title={
          instance.currentNodeNames.length > 0
            ? `执行中：${instance.currentNodeNames.join('、')}`
            : `已完成 ${doneCount}/${totalCount}`
        }
        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-xs font-medium tabular-nums text-muted-foreground"
      >
        {doneCount}/{totalCount}
      </span>

      {pendingApproval.count > 0 && (
        <button
          type="button"
          onClick={onOpenPendingApproval}
          data-testid="workflow-pending-approval"
          aria-label={`待人工审批 ${pendingApproval.count} 项`}
          title={`待人工审批：人类节点待办 ${pendingApproval.humanPending} 个 · 会话待处理交互 ${pendingApproval.pendingInteractions} 个`}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-warning/40 bg-warning/10 px-2.5 py-0.5 text-xs font-medium text-warning-text transition-colors hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
          disabled={!onOpenPendingApproval}
        >
          <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-warning" />
          待人工审批{pendingApproval.count > 1 ? ` ${pendingApproval.count}` : ''}
        </button>
      )}

      {showInlineLastNode && lastNodeStatus && (
        <span
          data-testid="workflow-last-node-status"
          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${nodeStatusVisual(lastNodeStatus, lastNodeType).badge}`}
        >
          {instance.lastNodeName} · {nodeStatusLabel(lastNodeStatus, lastNodeType)}
        </span>
      )}

      {isWide && resourceUnreleased && (
        <button
          type="button"
          data-testid="workflow-topbar-resource-unreleased"
          onClick={onOpenResourceScope}
          title="查看实例资源"
          aria-label="查看实例资源（资源未释放）"
          className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2.5 py-0.5 text-xs font-medium text-warning-text transition-colors hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
          资源未释放
        </button>
      )}

      {isCompact && resourceUnreleased && (
        <button
          type="button"
          data-testid="workflow-topbar-resource-unreleased"
          data-variant="compact"
          onClick={onOpenResourceScope}
          title="查看实例资源（资源未释放）"
          aria-label="查看实例资源（资源未释放）"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-full border border-warning/40 bg-warning/10 text-warning-text transition-colors hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <AlertTriangle className="size-3.5" aria-hidden="true" />
        </button>
      )}

      {isWide && envLabel && (
        <EnvCapsulePopover
          hostName={envLabel}
          cwd={envCwd}
          cwdLabel="工作目录"
          worktreePath={instance.workflowWorktreePath}
          branch={instance.workflowWorktreeBranch}
          createdAt={instance.createdAt || null}
          className="min-w-0 shrink"
        />
      )}

      {isCompact && envLabel && (
        <EnvCapsulePopover
          hostName={envLabel}
          cwd={envCwd}
          cwdLabel="工作目录"
          worktreePath={instance.workflowWorktreePath}
          branch={instance.workflowWorktreeBranch}
          createdAt={instance.createdAt || null}
          iconOnly
        />
      )}

      <div className="ml-auto flex shrink-0 items-center gap-2">
        {!isMobile && (isWide || isCompact) && (
          <SegmentedControl
            aria-label="视图切换"
            size="sm"
            value={viewMode}
            onValueChange={onViewModeChange}
            options={[
              { value: 'graph', label: '画布' },
              { value: 'list', label: '列表' },
            ]}
          />
        )}

        {!isMobile && isNarrow && (
          <div
            role="group"
            aria-label="视图切换"
            data-testid="workflow-view-toggle-compact"
            className="inline-flex items-center gap-0.5 rounded-full bg-muted p-0.5"
          >
            <button
              type="button"
              aria-label="画布"
              title="画布"
              aria-pressed={viewMode === 'graph'}
              onClick={() => onViewModeChange('graph')}
              className={`inline-flex size-6 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 ${
                viewMode === 'graph' ? 'bg-card text-foreground shadow-xs' : ''
              }`}
            >
              <Network className="size-3.5" />
            </button>
            <button
              type="button"
              aria-label="列表"
              title="列表"
              aria-pressed={viewMode === 'list'}
              onClick={() => onViewModeChange('list')}
              className={`inline-flex size-6 items-center justify-center rounded-full text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 ${
                viewMode === 'list' ? 'bg-card text-foreground shadow-xs' : ''
              }`}
            >
              <List className="size-3.5" />
            </button>
          </div>
        )}

        {isWide ? (
          <Button
            variant="outline"
            size="sm"
            data-testid="workflow-inspector-toggle"
            onClick={onOpenInspector}
          >
            <Layers className="size-3.5" />
            <span>实例资源</span>
            {resourceCount > 0 && (
              <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">
                {resourceCount}
              </span>
            )}
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            data-testid="workflow-inspector-toggle"
            data-variant="compact"
            aria-label={`实例资源${resourceCount > 0 ? ` ${resourceCount} 项` : ''}`}
            title={`实例资源${resourceCount > 0 ? `（${resourceCount} 项）` : ''}`}
            onClick={onOpenInspector}
            className="h-7 gap-1 px-2"
          >
            <Layers className="size-3.5" />
            {resourceCount > 0 && (
              <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">
                {resourceCount}
              </span>
            )}
          </Button>
        )}

        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger
            render={
              <Button
                variant="outline"
                size="icon-sm"
                data-testid="workflow-more-actions"
                aria-label="更多操作"
                title="更多操作"
              />
            }
          >
            <MoreHorizontal className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuPopup data-testid="workflow-more-menu">
            {moreSections.map((section, index) => (
              <Fragment key={section.id}>
                {index > 0 && <DropdownMenuSeparator />}
                {section.content}
              </Fragment>
            ))}
          </DropdownMenuPopup>
        </DropdownMenu>
      </div>

      <WorkflowEnvInfoDialog
        open={envInfoOpen}
        onOpenChange={setEnvInfoOpen}
        instance={instance}
      />
    </header>
  );
}
