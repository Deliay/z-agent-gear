import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { toast } from 'sonner';
import { HardDrive, Trash2 } from 'lucide-react';
import {
  DESTROY_WORKGROUP_SHARED_WORKTREE,
  DESTROY_WORKGROUP_WORKTREE,
  DESTROY_WORKGROUP_WORKTREES,
  GET_WORKGROUP_WORKTREES_OVERVIEW,
  type DestroyWorkgroupSharedWorktreeMutation,
  type DestroyWorkgroupWorktreeMutation,
  type DestroyWorkgroupWorktreesMutation,
  type GetWorkgroupWorktreesOverviewQuery,
  type WorkgroupWorktreeData,
  type WorktreeMode,
} from '@/graphql/workgroup';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { harnessLabel } from '@/lib/harness-labels';
import {
  countDestroyableWorktrees,
  hasInFlightPending,
  isPendingRetryable,
  sharedWorktreeDestroySummary,
  worktreeDestroySummary,
} from '@/lib/workgroup-worktree';
import {
  sessionStatusVisual,
  workgroupMemberStateVisual,
  workgroupWorktreeCleanupVisual,
} from '@/lib/status-matrix';
import { cn } from '@/lib/utils';

export interface WorkgroupWorktreesTabProps {
  workgroupId: string;
  /** 工作组已归档：页签保留可继续清理（#648 功能点 3/4；#760 归档后允许清理共享副本） */
  archived?: boolean;
  /** 组级三态策略：GROUP_SHARED 展示共享行；NONE / PER_MEMBER 只展示成员行 */
  worktreeMode?: WorktreeMode;
}

type PendingAction =
  | { kind: 'all' }
  | { kind: 'shared' }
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

function emptyStateText(worktreeMode: WorktreeMode | undefined): string {
  switch (worktreeMode) {
    case 'NONE':
      return '该工作组未启用 Worktree，成员直接使用项目工作区目录';
    case 'GROUP_SHARED':
      return '工作组共享 Worktree 暂无记录';
    default:
      return '暂无成员独立 Worktree';
  }
}

/**
 * Worktrees 页签（#648 功能点 4 + #760 功能点 5）：组共享副本与成员独立副本分类展示，
 * 支持单个 / 批量强制销毁。
 *
 * - 一次查询同时取 `workgroupWorktrees`（成员独立行）与 `workgroupSharedWorktree`（组共享行）；
 * - 共享行展示「组共享 · 引用 N 个活跃会话」，工作组仍在协作（ACTIVE）时禁止单独销毁；
 *   归档/删除后才允许 `destroyWorkgroupSharedWorktree`；
 * - 成员行沿用成员级 mutation；「全部强制销毁」/ 行内销毁均二次确认并警示未提交改动丢失；
 * - 失败项展示「待清理」+ 原因，可重试；任一「清理中」项（含共享）存在时 5s 轮询收敛终态；
 * - 空态按组级策略区分三种说明。
 */
export default function WorkgroupWorktreesTab({
  workgroupId,
  archived = false,
  worktreeMode,
}: WorkgroupWorktreesTabProps) {
  const [action, setAction] = useState<PendingAction>(null);
  const [submitting, setSubmitting] = useState(false);

  const { data, loading, error, refetch, startPolling, stopPolling } =
    useQuery<GetWorkgroupWorktreesOverviewQuery>(GET_WORKGROUP_WORKTREES_OVERVIEW, {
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
  const [destroyShared] = useMutation<DestroyWorkgroupSharedWorktreeMutation>(
    DESTROY_WORKGROUP_SHARED_WORKTREE,
  );

  const rows = data?.workgroupWorktrees ?? [];
  const shared = data?.workgroupSharedWorktree ?? null;
  const sharedVisible = worktreeMode === 'GROUP_SHARED' && shared !== null;
  /**
   * 两个互斥判据（#763，禁止互相取反复用）：
   * - 轮询只看「PENDING 且租约未过期（在飞）」，超租约立即停轮询；
   * - 「可重试」只看「PENDING 且 cleanupRetryable === true」。
   */
  const hasPending = hasInFlightPending(rows, shared);
  // 可销毁口径统一由服务端派生 `cleanupRetryable` 决定；ACTIVE 组的批量入口
  // 会跳过共享项与编排者副本，故仅在归档后计入共享行，且仅在 ACTIVE 组排除编排者副本。
  const destroyableCount = countDestroyableWorktrees(rows, archived ? shared : null, {
    excludeKinds: archived ? [] : ['ORCHESTRATOR'],
  });

  // 仅「清理中且未超时」项存在时轮询；租约过期（可重试）即停，避免无边界轮询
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
      } else if (action.kind === 'shared') {
        const result = await destroyShared({ variables: { id: workgroupId } });
        const sharedResult = result.data?.destroyWorkgroupSharedWorktree;
        if (sharedResult) toast.success(sharedWorktreeDestroySummary(sharedResult));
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

  const sharedCleanupVisual = shared
    ? workgroupWorktreeCleanupVisual(shared.cleanupState, {
        retryablePending: isPendingRetryable(shared),
      })
    : null;
  const sharedRemoved = shared?.cleanupState === 'REMOVED';
  const sharedPending = shared?.cleanupState === 'PENDING';
  const sharedRetryable = isPendingRetryable(shared);
  const sharedFailed = shared?.cleanupState === 'FAILED';
  const isEmpty = rows.length === 0 && !sharedVisible;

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

      {sharedVisible && shared && sharedCleanupVisual && (
        <div
          data-testid="workgroup-shared-worktree"
          data-cleanup-state={shared.cleanupState}
          className="min-w-0 rounded-lg border border-primary/30 bg-primary/5 p-3"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <HardDrive className="size-3.5 shrink-0 text-primary" />
            <span className="shrink-0 rounded-full border border-transparent bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">
              工作组共享
            </span>
            <span className="min-w-0 text-xs text-muted-foreground">
              引用{' '}
              <span className="tabular-nums text-foreground">{shared.activeSessionCount}</span>{' '}
              个活跃会话
            </span>
            <StateBadge className={sharedCleanupVisual.badge}>{sharedCleanupVisual.label}</StateBadge>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {sharedRemoved ? (
                <span className="text-xs text-muted-foreground">已清理</span>
              ) : sharedPending && sharedRetryable ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!archived}
                  aria-label="重试工作组共享 Worktree 清理"
                  title={archived ? undefined : '请先归档或删除工作组后重试清理'}
                  onClick={() => setAction({ kind: 'shared' })}
                >
                  <Trash2 className="size-3.5" />
                  可重试
                </Button>
              ) : sharedPending ? (
                <Button variant="outline" size="sm" disabled>
                  清理中
                </Button>
              ) : !archived ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled
                  aria-label="销毁工作组共享 Worktree"
                  title="请先归档或删除工作组后清理共享副本"
                >
                  <Trash2 className="size-3.5" />
                  销毁共享副本
                </Button>
              ) : (
                <Button
                  variant={sharedFailed ? 'outline' : 'destructive'}
                  size="sm"
                  aria-label={
                    sharedFailed ? '重试工作组共享 Worktree 清理' : '销毁工作组共享 Worktree'
                  }
                  onClick={() => setAction({ kind: 'shared' })}
                >
                  <Trash2 className="size-3.5" />
                  {sharedFailed ? '重试' : '销毁'}
                </Button>
              )}
            </div>
          </div>
          <div className="mt-2 grid min-w-0 grid-cols-1 gap-1 text-xs text-muted-foreground sm:grid-cols-2">
            <p className="min-w-0 truncate font-mono" title={shared.worktreeBranch ?? ''}>
              分支：{shared.worktreeBranch || '—'}
            </p>
            <p className="min-w-0 truncate font-mono" title={shared.worktreePath ?? ''}>
              路径：{shared.worktreePath || '—'}
            </p>
          </div>
          {!archived && (
            <p
              data-testid="workgroup-shared-worktree-active-hint"
              className="mt-1 text-xs text-muted-foreground"
            >
              请先归档或删除工作组后清理共享副本；归档会先关闭引用该目录的活跃会话。
            </p>
          )}
          {shared.cleanupError && (
            <p className="mt-1 break-all text-xs text-destructive-text">{shared.cleanupError}</p>
          )}
        </div>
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

      {isEmpty ? (
        <p className="px-3 py-8 text-center text-sm text-muted-foreground">
          {emptyStateText(worktreeMode)}
        </p>
      ) : rows.length === 0 ? (
        <p className="px-3 py-4 text-center text-xs text-muted-foreground">
          暂无成员独立 Worktree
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
              const failed = row.cleanupState === 'FAILED';
              const pending = row.cleanupState === 'PENDING';
              const removed = row.cleanupState === 'REMOVED';
              const retryable = isPendingRetryable(row);
              const cleanupVisual = workgroupWorktreeCleanupVisual(row.cleanupState, {
                retryablePending: retryable,
              });
              // ACTIVE 工作组禁止单独销毁编排者独立副本（需先归档或删除工作组）
              const orchestratorBlocked = !archived && row.kind === 'ORCHESTRATOR';
              const orchestratorHintId = `workgroup-worktree-orchestrator-hint-${row.id}`;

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
                    <div className="flex min-w-0 flex-col items-start gap-1">
                      {removed ? (
                        <span className="text-xs text-muted-foreground">已清理</span>
                      ) : pending && retryable ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={orchestratorBlocked}
                          aria-label={`重试 ${row.memberSlug} 的 worktree 清理`}
                          aria-describedby={orchestratorBlocked ? orchestratorHintId : undefined}
                          title={
                            orchestratorBlocked
                              ? '工作组仍在协作中，请先归档或删除工作组'
                              : undefined
                          }
                          onClick={() => setAction({ kind: 'single', row })}
                        >
                          可重试
                        </Button>
                      ) : pending ? (
                        <Button variant="outline" size="sm" disabled>
                          清理中
                        </Button>
                      ) : orchestratorBlocked ? (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled
                          aria-label={`销毁 ${row.memberSlug} 的 worktree`}
                          aria-describedby={orchestratorHintId}
                          title="工作组仍在协作中，不能销毁编排者的 Worktree；请先归档或删除工作组"
                        >
                          销毁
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
                      {/* 可见提示（移动端/键盘/读屏可达），title 仅作补充 */}
                      {orchestratorBlocked && !removed && (
                        <p
                          id={orchestratorHintId}
                          data-testid={`workgroup-worktree-orchestrator-hint-${row.memberSlug}`}
                          className="max-w-40 text-xs text-muted-foreground"
                        >
                          编排者副本需先归档或删除工作组
                        </p>
                      )}
                    </div>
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
            : action?.kind === 'shared'
              ? '销毁工作组共享 Worktree？'
              : action?.kind === 'single'
                ? `销毁 @${action.row.memberSlug} 的 worktree？`
                : ''
        }
        description={
          action?.kind === 'all'
            ? `将强制销毁 ${destroyableCount} 个 worktree，未提交的改动将丢失且不可恢复，是否继续？`
            : action?.kind === 'shared'
              ? '共享副本的未提交改动将丢失且不可恢复，并会先关闭仍引用该目录的活跃会话；是否继续？'
              : '该 worktree 的未提交改动将丢失且不可恢复，是否继续？'
        }
        confirmLabel="确认销毁"
        loading={submitting}
        onConfirm={handleConfirm}
      />
    </div>
  );
}
