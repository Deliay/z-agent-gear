import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { AlertTriangle, FileMinus, FilePlus, FilePenLine, Loader2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { PREVIEW_CHECKPOINT_REVERT } from '../../graphql/queries';
import type { CheckpointRevertMode, PreviewCheckpointRevertQuery } from '../../graphql/generated/operations';

interface RevertConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  /** 目标轮次快照 id；null = 未选择，弹窗关闭态 */
  checkpointId: string | null;
  /** 确认回滚（父级发起 Mutation 并处理结果） */
  onConfirm: (mode: CheckpointRevertMode) => Promise<void> | void;
  /** 父级提交中（禁用按钮，防重复触发） */
  submitting?: boolean;
}

type PreviewFile = PreviewCheckpointRevertQuery['previewCheckpointRevert']['files'][number];

const CHANGE_META = {
  modified: {
    label: '修改',
    icon: FilePenLine,
    countClass: 'text-warning-text',
    cardClass: 'border-warning/30 bg-warning/10 text-warning-text',
  },
  added: {
    label: '新增',
    icon: FilePlus,
    countClass: 'text-info-text',
    cardClass: 'border-info/30 bg-info/10 text-info-text',
  },
  deleted: {
    label: '删除',
    icon: FileMinus,
    countClass: 'text-destructive-text',
    cardClass: 'border-destructive/30 bg-destructive/10 text-destructive-text',
  },
} as const;

function groupFiles(files: PreviewFile[]) {
  const grouped: Record<keyof typeof CHANGE_META, PreviewFile[]> = {
    modified: [],
    added: [],
    deleted: [],
  };
  for (const file of files) {
    if (file.changeType in grouped) {
      grouped[file.changeType].push(file);
    }
  }
  return grouped;
}

function previewErrorMessage(error: unknown): string {
  const code = (error as { graphQLErrors?: Array<{ extensions?: { code?: string } }> })
    ?.graphQLErrors?.[0]?.extensions?.code;
  if (code === 'CHECKPOINT_PREVIEW_UNAVAILABLE') {
    return '预览不可用（控制器离线或超时），无法安全回滚。';
  }
  return '影响预览加载失败，无法安全回滚。';
}

/**
 * 回滚确认弹窗：影响预览（修改/新增/删除分组 + 数量统计）+ 模式切换。
 * 预览不可用（CHECKPOINT_PREVIEW_UNAVAILABLE 等）时禁止确认，不放行无预览的盲回滚。
 */
export default function RevertConfirmDialog({
  open,
  onOpenChange,
  sessionId,
  checkpointId,
  onConfirm,
  submitting = false,
}: RevertConfirmDialogProps) {
  const [mode, setMode] = useState<CheckpointRevertMode>('CODE_ONLY');

  useEffect(() => {
    if (open) setMode('CODE_ONLY');
  }, [open, checkpointId]);

  const { data, loading, error } = useQuery<PreviewCheckpointRevertQuery>(PREVIEW_CHECKPOINT_REVERT, {
    variables: { sessionId, checkpointId: checkpointId ?? '' },
    skip: !open || !checkpointId,
    fetchPolicy: 'network-only',
  });

  const preview = data?.previewCheckpointRevert;
  const grouped = useMemo(() => groupFiles(preview?.files ?? []), [preview?.files]);
  const previewUnavailable = Boolean(error);
  const ready = Boolean(preview) && !loading && !previewUnavailable;
  const confirmDisabled = !ready || submitting;

  const confirmLabel = mode === 'CODE_ONLY' ? '确认回滚代码' : '确认回滚代码与对话';

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!submitting) onOpenChange(next); }}>
      <DialogContent className="sm:max-w-lg" data-testid="revert-confirm-dialog">
        <DialogHeader>
          <DialogTitle>回滚到此轮次</DialogTitle>
          <DialogDescription>
            将代码还原到该轮消息执行前的状态。
          </DialogDescription>
        </DialogHeader>

        <div
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
          data-testid="revert-destructive-notice"
        >
          回滚会覆盖当前运行目录中未提交的改动，已暂存内容也会被一并覆盖。回滚前会自动记录保护快照，仅回滚代码模式可撤销。
        </div>

        {loading && !preview ? (
          <div
            className="flex items-center gap-2 text-sm text-muted-foreground"
            data-testid="revert-preview-loading"
            aria-busy="true"
          >
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            正在计算影响范围…
          </div>
        ) : previewUnavailable ? (
          <div
            className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
            data-testid="revert-preview-unavailable"
            role="alert"
            aria-live="polite"
          >
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{previewErrorMessage(error)}</span>
          </div>
        ) : preview ? (
          <div className="space-y-3" data-testid="revert-preview">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {(Object.keys(CHANGE_META) as Array<keyof typeof CHANGE_META>).map((key) => {
                const meta = CHANGE_META[key];
                const Icon = meta.icon;
                const count = key === 'modified'
                  ? preview.modifiedCount
                  : key === 'added'
                    ? preview.addedCount
                    : preview.deletedCount;
                return (
                  <span
                    key={key}
                    data-testid={`revert-count-${key}`}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${meta.cardClass}`}
                  >
                    <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{meta.label}</span>
                    <span className={`tabular-nums ${meta.countClass}`}>{count}</span>
                  </span>
                );
              })}
            </div>

            {preview.files.length > 0 ? (
              <div
                className="max-h-48 space-y-2 overflow-y-auto rounded-lg border border-border bg-muted/30 p-2"
                data-testid="revert-preview-files"
              >
                {(Object.keys(CHANGE_META) as Array<keyof typeof CHANGE_META>).map((key) => {
                  const files = grouped[key];
                  if (files.length === 0) return null;
                  const meta = CHANGE_META[key];
                  return (
                    <div key={key} className="min-w-0">
                      <div className={`text-xs font-medium ${meta.countClass}`}>
                        {meta.label}（{files.length}）
                      </div>
                      <ul className="mt-1 space-y-0.5">
                        {files.map((file) => (
                          <li
                            key={`${key}-${file.path}`}
                            className="min-w-0 break-all font-mono text-xs text-foreground/80"
                          >
                            {file.path}
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-sm text-muted-foreground" data-testid="revert-preview-empty">
                当前运行目录与该轮快照无文件差异。
              </div>
            )}

            {preview.partial && (
              <div
                className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-text"
                data-testid="revert-preview-partial"
              >
                <div className="font-medium">快照不完整：以下被跳过的文件不在回滚范围，不会被删除或覆盖。</div>
                {preview.skippedPaths.length > 0 && (
                  <ul className="mt-1 space-y-0.5">
                    {preview.skippedPaths.map((path) => (
                      <li key={path} className="min-w-0 break-all font-mono">{path}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {preview.headAdvanced && (
              <div
                className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
                data-testid="revert-preview-head-advanced"
              >
                快照后已有 <span className="tabular-nums">{preview.commitsSince}</span> 个新提交，回滚仅还原文件内容，不回退提交历史。
              </div>
            )}
          </div>
        ) : (
          <div className="text-sm text-muted-foreground">暂无影响预览。</div>
        )}

        <fieldset className="space-y-2 border-t border-border/60 pt-3" data-testid="revert-mode-options">
          <legend className="mb-1 text-sm font-medium text-foreground">选择回滚模式</legend>
          <label
            data-testid="revert-mode-code-only"
            className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
              mode === 'CODE_ONLY' ? 'border-primary/60 bg-primary/5' : 'border-border hover:bg-muted/50'
            }`}
          >
            <input
              type="radio"
              name="revert-mode"
              className="mt-0.5"
              checked={mode === 'CODE_ONLY'}
              onChange={() => setMode('CODE_ONLY')}
              disabled={submitting}
            />
            <span className="min-w-0">
              <span className="font-medium text-foreground">仅回滚代码</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                不动对话与 Agent 运行环境；完成后支持「撤销回滚」。
              </span>
            </span>
          </label>
          <label
            data-testid="revert-mode-code-and-conversation"
            className={`flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm transition-colors ${
              mode === 'CODE_AND_CONVERSATION' ? 'border-primary/60 bg-primary/5' : 'border-border hover:bg-muted/50'
            }`}
          >
            <input
              type="radio"
              name="revert-mode"
              className="mt-0.5"
              checked={mode === 'CODE_AND_CONVERSATION'}
              onChange={() => setMode('CODE_AND_CONVERSATION')}
              disabled={submitting}
            />
            <span className="min-w-0">
              <span className="font-medium text-foreground">回滚代码与对话（可修改重发）</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                该轮及其之后消息折叠留痕，并在同一会话内重建干净的运行环境；原消息回填输入框。
              </span>
            </span>
          </label>
        </fieldset>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button
            variant="destructive"
            data-testid="revert-confirm-button"
            disabled={confirmDisabled}
            onClick={() => { void onConfirm(mode); }}
          >
            {submitting ? '回滚中…' : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
