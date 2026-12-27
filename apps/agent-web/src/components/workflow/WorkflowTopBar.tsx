import {
  Archive,
  ArchiveRestore,
  Layers,
  MoreHorizontal,
  Pencil,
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
import { pendingApprovalSummary } from './pending-approval';
import {
  nodeStatusLabel,
  nodeStatusVisual,
  resolveLastNodeSemanticType,
} from './WorkflowNodeTreeConstants';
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
}

/**
 * 工作流实例详情页单行顶部上下文栏（对齐 UI 规范 §4.2 / §6-D）：
 * - 左侧：返回按钮、实例名 + 内联重命名、当前执行状态、节点完成进度（tabular-nums）、
 *   待人工审批琥珀胶囊（人类节点待办 / 会话待处理交互）、环境信息胶囊、关联 PR 快捷徽标
 * - 右侧：分段视图切换器（画布/列表）、实例资源抽屉入口、更多操作菜单（归档/删除）；
 *   「资源未释放」警示入口与「实例资源」按钮共享同一实例资源抽屉打开动作。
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
}: WorkflowTopBarProps) {
  const isMobile = useIsMobile();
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

  const pendingApproval = pendingApprovalSummary(instance);
  const lastNodeType = resolveLastNodeSemanticType(instance);
  const lastNodeStatus = instance.lastNodeStatus;

  return (
    <header
      data-testid="workflow-top-bar"
      className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-card px-3 md:px-4"
    >
      <MobileBackButton to="/workflows" />
      <h1 className="min-w-0 max-w-[40%] truncate text-base font-semibold text-foreground md:max-w-md">
        {instance.name}
      </h1>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="重命名实例"
        title="重命名实例"
        onClick={onOpenRename}
      >
        <Pencil className="size-3.5" />
      </Button>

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

      {lastNodeStatus && instance.currentNodeNames.length === 0 && !isMobile && (
        <span
          data-testid="workflow-last-node-status"
          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${nodeStatusVisual(lastNodeStatus, lastNodeType).badge}`}
        >
          {instance.lastNodeName} · {nodeStatusLabel(lastNodeStatus, lastNodeType)}
        </span>
      )}

      {shouldShowUnreleasedBadge(instance.resourceUnreleased) && (
        <button
          type="button"
          data-testid="workflow-topbar-resource-unreleased"
          onClick={onOpenResourceScope}
          title="查看实例资源"
          aria-label="查看实例资源（资源未释放）"
          className="hidden shrink-0 items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2.5 py-0.5 text-xs font-medium text-warning-text transition-colors hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:inline-flex"
        >
          <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
          资源未释放
        </button>
      )}

      {envLabel && (
        <EnvCapsulePopover
          hostName={envLabel}
          cwd={instance.controller?.name && instance.workingDirectory?.name ? instance.workingDirectory.name : null}
          cwdLabel="工作目录"
          worktreePath={instance.workflowWorktreePath}
          branch={instance.workflowWorktreeBranch}
          className="hidden max-w-48 sm:inline-flex"
        />
      )}

      <div className="ml-auto flex shrink-0 items-center gap-2">
        {!isMobile && (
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

        <Button
          variant="outline"
          size="sm"
          data-testid="workflow-inspector-toggle"
          onClick={onOpenInspector}
        >
          <Layers className="size-3.5" />
          <span className="hidden sm:inline">实例资源</span>
          {resourceCount > 0 && (
            <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">
              {resourceCount}
            </span>
          )}
        </Button>

        <DropdownMenu>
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
          <DropdownMenuPopup>
            <DropdownMenuItem onClick={onArchive}>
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
              className="text-destructive-text data-highlighted:bg-destructive/10 data-highlighted:text-destructive-text"
              onClick={onOpenDelete}
            >
              <Trash2 className="size-3.5" />
              <span>删除实例</span>
            </DropdownMenuItem>
          </DropdownMenuPopup>
        </DropdownMenu>
      </div>
    </header>
  );
}
