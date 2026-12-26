import { useEffect, useState } from 'react';
import { Copy, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import type { ImLinkCodePayloadData } from '@/graphql/types';
import { formatDateTime } from '@/lib/format';
import { imPlatformLabel } from '@/lib/im-labels';

export interface ImLinkCodeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  payload: ImLinkCodePayloadData | null;
  onRegenerate: () => void;
  regenerating?: boolean;
  /** 重新生成/接口错误提示（展示在弹窗内，避免被遮罩遮挡） */
  error?: string | null;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatRemaining(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

/**
 * 一次性 IM 账号绑定码弹窗（PRD 3.4）。
 *
 * 展示服务端生成的引导语与绑定码、复制、倒计时（tabular-nums）与过期重生成；
 * 倒计时定时器在关闭/卸载时清理，弹窗本身不因后台刷新卸载。
 */
export default function ImLinkCodeDialog({
  open,
  onOpenChange,
  payload,
  onRegenerate,
  regenerating = false,
  error = null,
}: ImLinkCodeDialogProps) {
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    setCopied(false);
    setCopyError(null);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open, payload?.code, payload?.expiresAt]);

  const expiresAtMs = payload ? new Date(payload.expiresAt).getTime() : NaN;
  const remainingMs =
    Number.isNaN(expiresAtMs) ? 0 : Math.max(0, expiresAtMs - now);
  const expired = Boolean(payload) && remainingMs <= 0;

  const handleCopy = async () => {
    if (!payload || expired) return;
    setCopyError(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(payload.code);
      } else {
        throw new Error('clipboard unavailable');
      }
      setCopied(true);
    } catch {
      setCopied(false);
      setCopyError('复制失败，请手动选择绑定码复制');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0 sm:max-w-md" data-testid="im-link-code-dialog">
        <DialogHeader>
          <DialogTitle>一次性绑定码</DialogTitle>
          <DialogDescription className="break-words">
            {payload
              ? `用于绑定 ${imPlatformLabel(payload.platform)} 账号。绑定码仅可使用一次，请在有效期内完成绑定。`
              : '正在生成绑定码…'}
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <div
            role="alert"
            className="break-words rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
            data-testid="im-link-code-error"
          >
            {error}
          </div>
        ) : null}

        {!payload ? (
          <div className="space-y-3" data-testid="im-link-code-skeleton">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : (
          <div className="min-w-0 space-y-4">
            <div className="min-w-0 rounded-lg border border-border bg-muted/40 p-3">
              <p className="break-all text-sm leading-relaxed text-foreground" data-testid="im-link-code-instruction">
                {payload.instruction}
              </p>
            </div>

            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
              <code
                className="min-w-0 flex-1 break-all rounded-md border border-border bg-card px-3 py-2 font-mono text-base font-semibold tracking-wide text-foreground"
                data-testid="im-link-code-value"
              >
                {payload.code}
              </code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={expired}
                onClick={() => void handleCopy()}
                data-testid="im-link-code-copy"
              >
                <Copy className="size-4" aria-hidden="true" />
                {copied ? '已复制' : '复制绑定码'}
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="tabular-nums">有效期至 {formatDateTime(payload.expiresAt)}</span>
              {!expired ? (
                <Badge variant="info" data-testid="im-link-code-countdown">
                  <span className="tabular-nums">剩余 {formatRemaining(remainingMs)}</span>
                </Badge>
              ) : (
                <Badge variant="warning" data-testid="im-link-code-expired">
                  绑定码已过期，请重新生成
                </Badge>
              )}
            </div>

            {copied ? (
              <p className="text-xs text-success-text" role="status">
                绑定码已复制到剪贴板
              </p>
            ) : null}
            {copyError ? (
              <p className="text-xs text-destructive-text" role="alert">
                {copyError}
              </p>
            ) : null}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button
            variant="outline"
            disabled={regenerating}
            onClick={onRegenerate}
            data-testid="im-link-code-regenerate"
          >
            <RefreshCw className="size-4" aria-hidden="true" />
            {regenerating ? '生成中…' : '重新生成'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
