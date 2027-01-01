import { harnessLabel } from '../../lib/harness-labels';
import { cn } from '../../lib/utils';

export interface SessionEnvInfo {
  controllerName?: string | null;
  acpServerType?: string | null;
  cwd?: string | null;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  createdAt?: string | null;
}

export interface SessionEnvInfoContentProps {
  session: SessionEnvInfo | null;
  className?: string;
}

function truncatePathLeft(path: string, maxLen = 60): string {
  if (path.length > maxLen) {
    return '...' + path.slice(-(maxLen - 3));
  }
  return path;
}

/**
 * 会话环境信息共享只读字段：控制器 / Harness / 运行目录 / Worktree / 分支 / 创建时间。
 * 空值按行隐藏；供宽/中档 Popover 与窄档受控 Dialog 共用同一字段集合。
 */
export function SessionEnvInfoContent({ session, className }: SessionEnvInfoContentProps) {
  if (!session) return null;
  const hasAny =
    session.controllerName ||
    session.acpServerType ||
    session.cwd ||
    session.worktreePath ||
    session.worktreeBranch ||
    session.createdAt;
  if (!hasAny) return null;

  return (
    <dl
      data-testid="session-env-info-content"
      className={cn('space-y-2', className)}
    >
      {session.controllerName && (
        <div className="flex items-start justify-between gap-3">
          <dt className="shrink-0 text-muted-foreground">控制器</dt>
          <dd className="min-w-0 break-all text-right text-popover-foreground">{session.controllerName}</dd>
        </div>
      )}
      {session.acpServerType && (
        <div className="flex items-start justify-between gap-3">
          <dt className="shrink-0 text-muted-foreground">Harness</dt>
          <dd className="min-w-0 break-all text-right text-popover-foreground">{harnessLabel(session.acpServerType)}</dd>
        </div>
      )}
      {session.cwd && (
        <div className="flex items-start justify-between gap-3">
          <dt className="shrink-0 text-muted-foreground">运行目录</dt>
          <dd className="min-w-0 break-all text-right font-mono text-popover-foreground" title={session.cwd}>
            {session.cwd}
          </dd>
        </div>
      )}
      {session.worktreePath && (
        <div className="flex items-start justify-between gap-3">
          <dt className="shrink-0 text-muted-foreground">Worktree</dt>
          <dd className="min-w-0 break-all text-right font-mono text-popover-foreground" title={session.worktreePath}>
            {truncatePathLeft(session.worktreePath, 60)}
          </dd>
        </div>
      )}
      {session.worktreeBranch && (
        <div className="flex items-start justify-between gap-3">
          <dt className="shrink-0 text-muted-foreground">分支</dt>
          <dd className="min-w-0 break-all text-right font-mono text-popover-foreground" title={session.worktreeBranch}>
            {session.worktreeBranch}
          </dd>
        </div>
      )}
      {session.createdAt && (
        <div className="flex items-start justify-between gap-3">
          <dt className="shrink-0 text-muted-foreground">创建时间</dt>
          <dd className="shrink-0 text-right tabular-nums text-popover-foreground">
            {new Date(session.createdAt).toLocaleString()}
          </dd>
        </div>
      )}
    </dl>
  );
}

export default SessionEnvInfoContent;
