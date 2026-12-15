import { useEffect, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import {
  GET_WORKGROUP_WORKTREES_OVERVIEW,
  type GetWorkgroupWorktreesOverviewQuery,
} from '@/graphql/workgroup';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { countDestroyableWorktrees } from '@/lib/workgroup-worktree';

export type WorkgroupArchiveDialogMode = 'archive' | 'delete';

export interface WorkgroupArchiveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: WorkgroupArchiveDialogMode;
  workgroupId: string;
  workgroupName: string;
  loading?: boolean;
  /** 显式提交 destroyWorktrees（取消勾选 = 保留 Worktree，可后续在 Worktrees 页签清理） */
  onConfirm: (destroyWorktrees: boolean) => void | Promise<void>;
  /** 服务端派生布尔：是否仍持有未释放资源（仅 OWNED 根派生） */
  resourceUnreleased?: boolean;
  /** 归档确认内快捷「立即释放资源」（不自动归档、不改变其他操作无提醒规则） */
  onReleaseResource?: () => void | Promise<void>;
}

/**
 * 归档 / 删除联动 Worktree 清理确认弹窗（#648 功能点 4，frontend 方案 §3.5）。
 *
 * - 打开时统计 `workgroupWorktrees` 行数（查询失败按 0 降级，警示文案仍展示）；
 * - N > 0 展示勾选项并默认勾选；N = 0 不显示勾选项；
 * - 显式传 `destroyWorktrees`，不依赖服务端缺省（D-F3）。
 */
export default function WorkgroupArchiveDialog({
  open,
  onOpenChange,
  mode,
  workgroupId,
  workgroupName,
  loading = false,
  onConfirm,
  resourceUnreleased = false,
  onReleaseResource,
}: WorkgroupArchiveDialogProps) {
  const [destroyChecked, setDestroyChecked] = useState(false);
  const [releasing, setReleasing] = useState(false);

  const { data, loading: countLoading, error } = useQuery<GetWorkgroupWorktreesOverviewQuery>(
    GET_WORKGROUP_WORKTREES_OVERVIEW,
    {
      variables: { id: workgroupId },
      skip: !open,
      fetchPolicy: 'network-only',
      notifyOnNetworkStatusChange: false,
    },
  );

  const rows = data?.workgroupWorktrees ?? [];
  const shared = data?.workgroupSharedWorktree ?? null;
  const countFailed = Boolean(error);
  // 待销毁数量 = 成员独立副本 + 组共享副本，统一按服务端 `cleanupRetryable`
  // （NONE + FAILED + 超租约 PENDING；排除 REMOVED 与租约内 PENDING）。
  // 归档会先置 ARCHIVED 再清理，因此编排者副本照常计入、不传 excludeSlugs。
  const worktreeCount = countFailed ? 0 : countDestroyableWorktrees(rows, shared);

  // 每次打开按「有可销毁 worktree 则默认勾选」重置；统计失败 / 无可销毁项一律不勾选
  useEffect(() => {
    if (open) setDestroyChecked(worktreeCount > 0);
  }, [open, worktreeCount]);

  const archive = mode === 'archive';
  const countReady = !countLoading || Boolean(data) || countFailed;
  // 资源未释放提醒仅归档场景生效（PRD 功能点 6 / D7：删除等其他操作不触发归档提醒）
  const showResourceReminder = archive && resourceUnreleased;

  const baseDescription = archive
    ? '归档将结束全部成员会话（历史会话可只读回看），并把工作组置为已归档。此操作可重复执行。'
    : '删除将先归档（结束全部成员会话）再软删除工作组；若该工作组为根进程域所有者，删除时会自动释放其进程域资源；删除后不再出现在列表中，且不可恢复。';

  // 统计失败按 N=0 降级，但保留明确警示（区别于「确实没有 worktree」）
  const countHint = countFailed
    ? '无法统计 worktree 数量，归档后可在 Worktrees 页签清理。'
    : worktreeCount > 0
      ? '强制销毁的 worktree 未提交改动将丢失且不可恢复。'
      : '当前没有可销毁的 worktree。';

  const description = countReady
    ? `${baseDescription}${showResourceReminder ? '该工作组仍有未释放资源，归档不会自动释放进程域。' : ''}${countHint}`
    : `${baseDescription}正在统计 worktree…`;

  const handleQuickRelease = async () => {
    if (releasing || !onReleaseResource) return;
    setReleasing(true);
    try {
      await onReleaseResource();
    } catch {
      // 错误由页面 toast 提示；弹窗保持打开以继续确认流程
    } finally {
      setReleasing(false);
    }
  };

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`${archive ? '归档' : '删除'}工作组「${workgroupName}」？`}
      description={description}
      confirmLabel={
        loading
          ? archive
            ? '归档中…'
            : '删除中…'
          : archive
            ? showResourceReminder
              ? '仍要归档'
              : '确认归档'
            : '确认删除'
      }
      loading={loading}
      confirmDisabled={!countReady || releasing}
      onConfirm={() => onConfirm(destroyChecked)}
    >
      {showResourceReminder && (
        <div
          data-testid="workgroup-archive-resource-reminder"
          className="min-w-0 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-warning-text"
        >
          <p className="min-w-0 wrap-anywhere font-medium">
            该工作组仍有未释放的后台进程/服务、子流程或网关资源
          </p>
          <div className="mt-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="workgroup-archive-quick-release"
              disabled={releasing || loading || !onReleaseResource}
              onClick={() => void handleQuickRelease()}
            >
              {releasing ? '释放中…' : '立即释放资源'}
            </Button>
          </div>
        </div>
      )}
      {worktreeCount > 0 && (
        <label className="flex min-w-0 items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 p-3 text-sm text-foreground">
          <input
            type="checkbox"
            data-testid="workgroup-destroy-worktrees"
            className="mt-0.5 size-4 shrink-0 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            checked={destroyChecked}
            onChange={(event) => setDestroyChecked(event.target.checked)}
          />
          <span className="min-w-0">
            同时强制销毁 {worktreeCount} 个 worktree（未提交改动将丢失）
          </span>
        </label>
      )}
      {destroyChecked && showResourceReminder && (
        <p
          data-testid="workgroup-archive-worktree-resource-hint"
          className="min-w-0 wrap-anywhere rounded-md bg-warning/10 p-2 text-xs text-warning-text"
        >
          域内活跃进程可能占用目录句柄导致 Worktree 清理失败，建议先释放进程域
        </p>
      )}
    </ConfirmDialog>
  );
}
