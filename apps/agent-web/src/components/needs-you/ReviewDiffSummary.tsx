import { useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { ChevronDown, ChevronRight, FileDiff } from 'lucide-react';
import { SESSION_GIT_STATUS } from '../../graphql/queries';
import type { SessionGitStatusQuery } from '../../graphql/generated/operations';
import { Button } from '../ui/button';

function compactCount(value: number | null | undefined): string {
  if (typeof value !== 'number') return '';
  return value > 0 ? `+${value}` : String(value);
}

function compactDeletion(value: number | null | undefined): string {
  if (typeof value !== 'number') return '';
  return value > 0 ? `-${value}` : '';
}

/**
 * Review 简化变更摘要（提案 §5.3 / 实现方案 F21）：
 * 按需懒加载既有 SESSION_GIT_STATUS，过滤评审 files 展示文件清单与增删概览；
 * 超长内容内部滚动，不加载 Monaco 或逐行批注；失败回退文件清单。
 */
export function ReviewDiffSummary({
  sessionId,
  files,
}: {
  sessionId: string;
  files: string[];
}) {
  const [open, setOpen] = useState(false);
  const { data, loading, error } = useQuery<SessionGitStatusQuery>(SESSION_GIT_STATUS, {
    variables: { sessionId },
    skip: !open || !sessionId,
    fetchPolicy: 'cache-first',
    notifyOnNetworkStatusChange: false,
  });
  const status = data?.sessionGitStatus ?? null;
  const fileSet = new Set(files);
  const entries = status
    ? [
        ...(status.staged ?? []).map((entry) => ({ ...entry, area: '已暂存' })),
        ...(status.unstaged ?? []).map((entry) => ({ ...entry, area: '未暂存' })),
        ...(status.untracked ?? []).map((entry) => ({ ...entry, area: '未跟踪' })),
      ].filter((entry) => fileSet.has(entry.path) || (entry.oldPath ? fileSet.has(entry.oldPath) : false))
    : [];

  return (
    <div className="min-w-0" data-testid="needs-you-review-diff-summary">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="min-h-11"
        aria-expanded={open}
        data-testid="needs-you-review-diff-toggle"
        onClick={() => setOpen((prev) => !prev)}
      >
        {open ? <ChevronDown className="size-3.5" aria-hidden="true" /> : <ChevronRight className="size-3.5" aria-hidden="true" />}
        <FileDiff className="size-3.5" aria-hidden="true" />
        {open ? '收起变更摘要' : '展开变更摘要'}
      </Button>
      {open && (
        <div className="mt-2 max-h-64 min-w-0 overflow-auto rounded-md border border-border bg-muted/30 p-2" data-testid="needs-you-review-diff-content">
          {loading && !data ? (
            <div className="animate-pulse py-2 text-xs text-muted-foreground">加载变更摘要…</div>
          ) : error ? (
            <div className="space-y-1">
              <p className="text-xs text-destructive-text">变更摘要加载失败，以下为评审文件清单：</p>
              <ul className="space-y-0.5 font-mono text-xs text-muted-foreground">
                {files.map((file) => (
                  <li key={file} className="break-all">{file}</li>
                ))}
              </ul>
            </div>
          ) : entries.length === 0 ? (
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">暂无可展示的 Git 变更概览，以下为评审文件清单：</p>
              <ul className="space-y-0.5 font-mono text-xs text-muted-foreground">
                {files.map((file) => (
                  <li key={file} className="break-all">{file}</li>
                ))}
              </ul>
            </div>
          ) : (
            <ul className="space-y-1">
              {entries.map((entry) => (
                <li key={`${entry.area}-${entry.path}`} className="flex min-w-0 items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 break-all font-mono text-foreground">{entry.path}</span>
                  <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{entry.area}</span>
                  <span className="shrink-0 font-mono tabular-nums text-success-text">{compactCount(entry.additions)}</span>
                  <span className="shrink-0 font-mono tabular-nums text-destructive-text">{compactDeletion(entry.deletions)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
