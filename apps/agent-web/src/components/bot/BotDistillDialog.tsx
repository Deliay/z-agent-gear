import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { Sparkles } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import UnifiedDiffView from '@/components/session/UnifiedDiffView';
import { DISTILL_BOT_MEMORY } from '@/graphql/bot';
import type {
  BotData,
  DistillBotMemoryMutation,
  DistillBotMemoryPayloadData,
} from '@/graphql/types';
import { botErrorMessage, extractBotErrorRaw } from '@/lib/bot-error-messages';

export interface BotDistillDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  bot: BotData;
  onApplied?: (payload: DistillBotMemoryPayloadData) => void;
}

/** 沉淀到长期记忆：预览 Diff → 用户确认（proposalId 精确应用）→ 展示写入结果/notice。 */
export default function BotDistillDialog({
  open,
  onOpenChange,
  sessionId,
  bot,
  onApplied,
}: BotDistillDialogProps) {
  const [distill] = useMutation<DistillBotMemoryMutation>(DISTILL_BOT_MEMORY);
  const [preview, setPreview] = useState<DistillBotMemoryPayloadData | null>(null);
  const [applied, setApplied] = useState<DistillBotMemoryPayloadData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applyErrorRetryable, setApplyErrorRetryable] = useState(false);
  const [summary, setSummary] = useState('');
  const [generating, setGenerating] = useState(false);
  const [applying, setApplying] = useState(false);
  const requestSeq = useRef(0);

  const isPreviewConflictError = (raw: string): boolean => {
    const normalized = raw.toLowerCase();
    return [
      'memory_version_conflict',
      'sha256_mismatch',
      'distill proposal expired',
      'distill proposal mismatch',
    ].some((code) => normalized.includes(code.toLowerCase())) ||
      raw.includes('过期') ||
      raw.includes('不一致');
  };

  const generatePreview = useCallback(async () => {
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    setGenerating(true);
    setError(null);
    setApplyError(null);
    setApplyErrorRetryable(false);
    setPreview(null);
    setApplied(null);
    try {
      const result = await distill({
        variables: {
          sessionId,
          botId: bot.id,
          previewOnly: true,
        },
      });
      if (seq !== requestSeq.current) return;
      const payload = result.data?.distillBotMemory;
      if (!payload) {
        setError('生成记忆预览失败，请重试');
      } else {
        setPreview(payload);
      }
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(botErrorMessage(err, '生成记忆预览失败，请重试'));
    } finally {
      if (seq === requestSeq.current) setGenerating(false);
    }
  }, [bot.id, distill, sessionId]);

  useEffect(() => {
    if (!open) {
      requestSeq.current += 1;
      setPreview(null);
      setApplied(null);
      setError(null);
      setSummary('');
      setApplying(false);
      setGenerating(false);
      return;
    }
    setSummary('');
    void generatePreview();
  }, [open, generatePreview]);

  const handleConfirm = async () => {
    if (!preview?.proposalId || applying) return;
    const seq = requestSeq.current;
    setApplying(true);
    setApplyError(null);
    setApplyErrorRetryable(false);
    try {
      const result = await distill({
        variables: {
          sessionId,
          botId: bot.id,
          previewOnly: false,
          proposalId: preview.proposalId,
          summary: summary.trim() ? summary.trim() : null,
        },
      });
      if (seq !== requestSeq.current) return;
      const payload = result.data?.distillBotMemory;
      if (!payload) {
        setApplyError('保存记忆失败，请重试');
        setApplyErrorRetryable(false);
        return;
      }
      setApplied(payload);
      onApplied?.(payload);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      const raw = extractBotErrorRaw(err);
      setApplyError(botErrorMessage(err, '保存记忆失败，请重试'));
      setApplyErrorRetryable(isPreviewConflictError(raw));
    } finally {
      if (seq === requestSeq.current) setApplying(false);
    }
  };

  const retryableError =
    error !== null &&
    (isPreviewConflictError(extractBotErrorRaw(error)) ||
      error.includes('过期') ||
      error.includes('不一致'));
  const retryableApplyError =
    applyErrorRetryable ||
    (applyError !== null && (applyError.includes('过期') || applyError.includes('不一致')));
  const loadingPreview = generating && !preview && !error;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="bot-distill-dialog"
        className="min-w-0 sm:max-w-3xl"
      >
        <DialogHeader>
          <DialogTitle className="flex min-w-0 items-center gap-2">
            <Sparkles className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="min-w-0 truncate">沉淀到长期记忆</span>
          </DialogTitle>
          <DialogDescription className="min-w-0 wrap-anywhere">
            从当前会话提炼新增偏好、项目约定或排错经验，确认后保存为新版本；取消不会写入。
            <span className="mt-1 block truncate font-mono text-xs">来源会话：{sessionId}</span>
          </DialogDescription>
        </DialogHeader>

        {applied ? (
          <div className="min-w-0 space-y-3">
            <div
              role="status"
              data-testid="bot-distill-success"
              className="rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-sm text-success-text"
            >
              {bot.scope === 'PROJECT'
                ? applied.notice ||
                  `已写入仓库 .zag/bots/${bot.slug}/MEMORY.md，请视需要自行提交到 Git`
                : '已保存到长期记忆，并生成新的版本事件。'}
            </div>
            {bot.scope === 'PROJECT' && (
              <p className="text-xs text-muted-foreground">
                系统不会自动提交 Git，请视需要自行提交仓库中的记忆文件。
              </p>
            )}
            <DialogFooter>
              <Button type="button" onClick={() => onOpenChange(false)}>
                关闭
              </Button>
            </DialogFooter>
          </div>
        ) : loadingPreview ? (
          <div
            role="status"
            data-testid="bot-distill-loading"
            className="flex min-h-40 items-center justify-center text-sm text-muted-foreground"
          >
            正在生成记忆差异预览…
          </div>
        ) : error ? (
          <div className="min-w-0 space-y-3">
            <div
              role="alert"
              data-testid="bot-distill-error"
              className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
            >
              {error}
            </div>
            {retryableError && (
              <Button
                type="button"
                variant="outline"
                data-testid="bot-distill-regenerate"
                onClick={() => void generatePreview()}
              >
                重新生成预览
              </Button>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
            </DialogFooter>
          </div>
        ) : preview ? (
          <div className="min-w-0 space-y-3" data-testid="bot-distill-preview">
            <div className="min-w-0 overflow-hidden rounded-lg border border-code-border">
              <div className="max-h-[calc(var(--app-viewport-height)*0.5)] min-h-32 min-w-0 overflow-auto">
                <UnifiedDiffView
                  patch={preview.diff}
                  filePath={bot.scope === 'PROJECT' ? '.zag/bots/<slug>/MEMORY.md' : '长期记忆 MEMORY.md'}
                />
              </div>
            </div>
            {preview.proposedContentMarkdown && (
              <div className="min-w-0">
                <div className="mb-1 text-xs font-medium text-muted-foreground">建议记忆摘要</div>
                <div className="max-h-40 min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-muted/30 p-2 text-xs text-foreground">
                  {preview.proposedContentMarkdown}
                </div>
              </div>
            )}
            <div className="min-w-0 space-y-1">
              <label htmlFor="bot-distill-summary" className="block text-xs font-medium text-foreground">
                变更摘要（可选）
              </label>
              <Input
                id="bot-distill-summary"
                data-testid="bot-distill-summary"
                value={summary}
                disabled={applying}
                placeholder="例如：补充发布流程约定"
                onChange={(event) => setSummary(event.target.value)}
              />
            </div>
            {(applyError || error) && (
              <div
                role="alert"
                data-testid="bot-distill-error"
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
              >
                {applyError ?? error}
              </div>
            )}
            {(retryableApplyError || retryableError) && (
              <Button
                type="button"
                variant="outline"
                data-testid="bot-distill-regenerate"
                disabled={applying || generating}
                onClick={() => void generatePreview()}
              >
                重新生成预览
              </Button>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                data-testid="bot-distill-cancel"
                disabled={applying}
                onClick={() => onOpenChange(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                data-testid="bot-distill-confirm"
                disabled={applying || !preview.proposalId}
                onClick={() => void handleConfirm()}
              >
                {applying ? '保存中…' : '确认保存'}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
