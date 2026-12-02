import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import {
  DESTROY_WORKGROUP_WORKTREE,
  DESTROY_WORKGROUP_WORKTREES,
  GET_WORKGROUP_WORKTREES,
  type DestroyWorkgroupWorktreeMutation,
  type DestroyWorkgroupWorktreesMutation,
  type GetWorkgroupWorktreesQuery,
  type WorkgroupWorktreeData,
} from '@/graphql/workgroup';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { harnessLabel } from '@/lib/harness-labels';
import { worktreeDestroySummary } from '@/lib/workgroup-worktree';
import {
  sessionStatusVisual,
  workgroupMemberStateVisual,
  workgroupWorktreeCleanupVisual,
} from '@/lib/status-matrix';
import { cn } from '@/lib/utils';

export interface WorkgroupWorktreesTabProps {
  workgroupId: string;
  /** 工作组已归档：页签保留可继续清理（#648 功能点 3/4） */
  archived?: boolean;
  /** 建组冻结的 Worktree 选项：false 时空态区分「未启用独立 Worktree」 */
  initNewWorktree?: boolean;
}

type PendingAction =
  | { kind: 'all' }
  | { kind: 'single'; row: WorkgroupWorktreeData }
  | null;

function StateBadge({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-xs font-medium',
        className,
      )}
    >
      {children}
    </span>
  );
}

function Cell({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex min-w-0 items-center gap-1.5 md:block', className)}>
      <span className="shrink-0 text-xs text-muted-foreground md:hidden">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

const GRID_COLUMNS =
  'md:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,0.7fr)_minmax(0,0.7fr)_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,0.8fr)_auto]';

const HEADERS = ['成员', 'Harness', '成员状态', '会话状态', '分支', '路径', '清理状态', '操作'];

/**
 * Worktrees 页签（#648 功能点 4）：成员 Worktree 全貌 + 单个 / 批量强制销毁。
 *
 * - 行集合 = 后端 `workgroupWorktrees`（含已销毁成员；HUMAN 不出现）；
 * - 「全部强制销毁」/ 行内销毁均二次确认并警示未提交改动丢失；
 * - 失败项展示「待清理」+ 原因，可重试；「清理中」行存在时 5s 轮询收敛终态（结束后停止）；
 * - 空态「暂无 worktree」；归档后顶部提示条保留可清理能力。
 */
export default function WorkgroupWorktreesTab({
  workgroupId,
  archived = false,
  initNewWorktree = true,
}: WorkgroupWorktreesTabProps) {
  const [action, setAction] = useState<PendingAction>(null);
  const [submitting, setSubmitting] = useState(false);

  const { data, loading, error, refetch, startPolling, stopPolling } =
    useQuery<GetWorkgroupWorktreesQuery>(GET_WORKGROUP_WORKTREES, {
      variables: { id: workgroupId },
      skip: !workgroupId,
      fetchPolicy: 'cache-and-network',
      notifyOnNetworkStatusChange: false,
    });

  const [destroyOne] = useMutation<DestroyWorkgroupWorktreeMutation>(
    DESTROY_WORKGROUP_WORKTREE,
  );
  const [destroyAll] = useMutation<DestroyWorkgroupWorktreesMutation>(
    DESTROY_WORKGROUP_WORKTREES,
  );

  const rows = data?.workgroupWorktrees ?? [];
  const hasPending = rows.some((row) => row.cleanupState === 'PENDING');
  // 可销毁口径 = 未清理 / 待清理（REMOVED 已终态、PENDING 在飞由后端幂等跳过）
  const destroyableCount = rows.filter(
    (row) => row.cleanupState === 'NONE' || row.cleanupState === 'FAILED',
  ).length;

  // 仅「清理中」行存在时轮询，终态即停（D-F4）
  useEffect(() => {
    if (hasPending) {
      startPolling(5000);
    } else {
      stopPolling();
    }
  }, [hasPending, startPolling, stopPolling]);

  const handleConfirm = async () => {
    if (!action || submitting) return;
    setSubmitting(true);
    try {
      if (action.kind === 'all') {
        const result = await destroyAll({ variables: { id: workgroupId } });
        const summary = result.data?.destroyWorkgroupWorktrees;
        if (summary) toast.success(worktreeDestroySummary(summary));
      } else {
        const result = await destroyOne({
          variables: { id: workgroupId, memberId: action.row.id },
        });
        const summary = result.data?.destroyWorkgroupWorktree;
        if (summary) toast.success(worktreeDestroySummary(summary));
      }
      setAction(null);
      await refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '销毁失败，请重试');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && !data) {
    return <p className="text-xs text-muted-foreground">加载中…</p>;
  }

  if (error && !data) {
    return (
      <div className="text-xs text-muted-foreground">
        加载失败
        <button
          type="button"
          className="ml-2 underline hover:text-foreground"
          onClick={() => void refetch()}
        >
          重试
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="workgroup-worktrees">
      {archived && (
        <p
          data-testid="workgroup-worktrees-archived-notice"
          className="rounded-md border border-info/30 bg-info/10 px-3 py-2 text-xs text-info-text"
        >
          工作组已归档，仅支持查看与清理 worktree
        </p>
      )}

      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          共 <span className="tabular-nums">{rows.length}</span> 个成员 worktree
        </p>
        {destroyableCount > 0 && (
          <Button
            variant="destructive"
            size="sm"
            aria-label="全部强制销毁"
            title="强制销毁全部 worktree"
            onClick={() => setAction({ kind: 'all' })}
          >
            <Trash2 className="size-3.5" />
            全部强制销毁
          </Button>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="px-3 py-8 text-center text-sm text-muted-foreground">
          {initNewWorktree === false ? '该工作组未启用独立 Worktree' : '暂无 worktree'}
        </p>
      ) : (
        <div
          data-testid="workgroup-worktrees-table"
          className="min-w-0 rounded-lg border border-border"
        >
          <div
            data-testid="workgroup-worktrees-header"
            className={cn(
              'hidden gap-2 border-b border-border bg-muted/40 px-2 py-1.5 text-xs font-medium text-muted-foreground md:grid',
              GRID_COLUMNS,
            )}
          >
            {HEADERS.map((header) => (
              <span key={header} className="min-w-0 truncate">
                {header}
              </span>
            ))}
          </div>
          <ul className="divide-y divide-border">
            {rows.map((row) => {
              const memberVisual = workgroupMemberStateVisual(row.memberState);
              const sessionVisual = row.sessionStatus
                ? sessionStatusVisual(row.sessionStatus)
                : null;
              const cleanupVisual = workgroupWorktreeCleanupVisual(row.cleanupState);
              const failed = row.cleanupState === 'FAILED';
              const pending = row.cleanupState === 'PENDING';
              const removed = row.cleanupState === 'REMOVED';

              return (
                <li
                  key={row.id}
                  data-testid={`workgroup-worktree-row-${row.memberSlug}`}
                  data-cleanup-state={row.cleanupState}
                  className={cn(
                    'grid grid-cols-1 gap-1.5 p-3 text-sm md:items-center md:gap-2 md:px-2 md:py-2',
                    GRID_COLUMNS,
                  )}
                >
                  <Cell label="成员">
                    <p className="min-w-0 truncate font-mono text-xs text-foreground">
                      @{row.memberSlug}
                    </p>
                    <p className="min-w-0 truncate text-xs text-muted-foreground">
                      {row.subject || row.memberSlug}
                    </p>
                  </Cell>

                  <Cell label="Harness">
                    <StateBadge className="bg-muted text-muted-foreground">
                      {harnessLabel(row.acpServerType)}
                    </StateBadge>
                  </Cell>

                  <Cell label="成员状态">
                    <StateBadge className={memberVisual.badge}>{memberVisual.label}</StateBadge>
                  </Cell>

                  <Cell label="会话状态">
                    {sessionVisual && sessionVisual.label ? (
                      <StateBadge className={sessionVisual.badge}>{sessionVisual.label}</StateBadge>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </Cell>

                  <Cell label="分支">
                    <p
                      className="min-w-0 truncate font-mono text-xs text-foreground"
                      title={row.worktreeBranch ?? ''}
                    >
                      {row.worktreeBranch || '—'}
                    </p>
                  </Cell>

                  <Cell label="路径">
                    <p
                      className="min-w-0 truncate font-mono text-xs text-muted-foreground"
                      title={row.worktreePath ?? ''}
                    >
                      {row.worktreePath || '—'}
                    </p>
                  </Cell>

                  <Cell label="清理状态">
                    <StateBadge className={cleanupVisual.badge}>{cleanupVisual.label}</StateBadge>
                    {row.cleanupError && (
                      <p className="mt-1 break-all text-xs text-destructive-text">
                        {row.cleanupError}
                      </p>
                    )}
                  </Cell>

                  <Cell label="操作" className="md:justify-self-end">
                    {removed ? (
                      <span className="text-xs text-muted-foreground">已清理</span>
                    ) : pending ? (
                      <Button variant="outline" size="sm" disabled>
                        清理中
                      </Button>
                    ) : (
                      <Button
                        variant={failed ? 'outline' : 'destructive'}
                        size="sm"
                        aria-label={
                          failed
                            ? `重试 ${row.memberSlug} 的 worktree 清理`
                            : `销毁 ${row.memberSlug} 的 worktree`
                        }
                        onClick={() => setAction({ kind: 'single', row })}
                      >
                        {failed ? '重试' : '销毁'}
                      </Button>
                    )}
                  </Cell>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <ConfirmDialog
        open={action !== null}
        onOpenChange={(open) => {
          if (!open && submitting) return;
          if (!open) setAction(null);
        }}
        title={
          action?.kind === 'all'
            ? '强制销毁全部 worktree？'
            : action?.kind === 'single'
              ? `销毁 @${action.row.memberSlug} 的 worktree？`
              : ''
        }
        description={
          action?.kind === 'all'
            ? `将强制销毁 ${destroyableCount} 个 worktree，未提交的改动将丢失且不可恢复，是否继续？`
            : '该 worktree 的未提交改动将丢失且不可恢复，是否继续？'
        }
        confirmLabel="确认销毁"
        loading={submitting}
        onConfirm={handleConfirm}
      />
    </div>
  );
}
