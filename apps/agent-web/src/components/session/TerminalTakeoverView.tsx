import { useCallback, useState } from 'react';
import { ArrowLeft, Loader2, RotateCcw, TriangleAlert } from 'lucide-react';
import { InteractiveTerminalPanel } from './InteractiveTerminalPanel';
import { Button } from '../ui/button';
import type { SessionPtyTokenData } from '../../graphql/types';
import { takeoverEndErrorMessage } from '../../lib/pty-errors';

/**
 * 轨道 A：ACP 会话终端接管主视图。
 *
 * - 顶部固定接管横幅与「返回 Chat」主操作；
 * - 主区复用 InteractiveTerminalPanel（launchMode=TUI_ATTACH、attach=false）；
 * - 终端退出/错误事件交由父层收口，不展示任何命令模板或终端原文导出。
 */

export interface TerminalTakeoverViewProps {
  sessionId: string;
  ptyToken: SessionPtyTokenData;
  /** 结束接管并恢复 Chat（由 SessionView 注入 mutation 调用） */
  onEnd: () => Promise<void>;
  /** 结束接管进行中 */
  ending?: boolean;
  /** 结束接管失败文案（如 TAKEOVER_CLEANUP_TIMEOUT） */
  endError?: string | null;
  /** 重试结束接管 */
  onRetryEnd?: () => void;
  /** 终端进程退出回调（父层据 reason 决定自动结束/刷新） */
  onTerminalExit?: (event: { exitCode: number | null; signal: string | null; reason: string | null }) => void;
  /** 终端错误码回调（TAKEOVER_NOT_ACTIVE 由父层自动退出） */
  onTerminalError?: (code: string) => void;
  /** 令牌过期/重新附着时申请新令牌 */
  onRequestToken?: () => Promise<SessionPtyTokenData | null>;
  className?: string;
}

export function TerminalTakeoverView({
  sessionId,
  ptyToken,
  onEnd,
  ending = false,
  endError = null,
  onRetryEnd,
  onTerminalExit,
  onTerminalError,
  onRequestToken,
  className,
}: TerminalTakeoverViewProps) {
  const [localError, setLocalError] = useState<string | null>(null);
  const [endingLocal, setEndingLocal] = useState(false);
  const busy = ending || endingLocal;
  const errorText = endError ?? localError;

  const handleEnd = useCallback(async () => {
    if (busy) return;
    setLocalError(null);
    setEndingLocal(true);
    try {
      await onEnd();
    } catch (error) {
      setLocalError(takeoverEndErrorMessage(error));
    } finally {
      setEndingLocal(false);
    }
  }, [busy, onEnd]);

  const handleRetry = useCallback(() => {
    setLocalError(null);
    if (onRetryEnd) {
      onRetryEnd();
      return;
    }
    void handleEnd();
  }, [handleEnd, onRetryEnd]);

  return (
    <div
      className={`flex h-full min-h-0 min-w-0 flex-col ${className ?? ''}`}
      data-testid="terminal-takeover-view"
    >
      <div
        role="status"
        data-testid="terminal-takeover-banner"
        className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning-text"
      >
        <span className="min-w-0 flex-1 wrap-anywhere">
          正在终端接管中 · 返回 Chat 可恢复对话
        </span>
        <Button
          type="button"
          size="sm"
          onClick={() => void handleEnd()}
          disabled={busy}
          data-testid="takeover-return-chat"
          className="shrink-0"
        >
          {busy ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <ArrowLeft className="size-3.5" aria-hidden="true" />
          )}
          {busy ? '正在返回…' : '返回 Chat'}
        </Button>
      </div>

      {errorText && (
        <div
          role="alert"
          data-testid="takeover-end-error"
          className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-destructive/25 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
        >
          <span className="flex min-w-0 flex-1 items-start gap-1.5">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 wrap-anywhere">{errorText}</span>
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleRetry}
            disabled={busy}
            data-testid="takeover-retry-end"
            className="shrink-0"
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
            重试返回 Chat
          </Button>
        </div>
      )}

      <div className="min-h-0 min-w-0 flex-1" data-testid="takeover-terminal-area">
        <InteractiveTerminalPanel
          sessionId={sessionId}
          ptyId={ptyToken.ptyId}
          token={ptyToken.token}
          endpoint={ptyToken.endpoint}
          cwd={ptyToken.cwd}
          launchMode={ptyToken.launchMode ?? 'TUI_ATTACH'}
          attach={false}
          onRequestToken={onRequestToken}
          onExit={onTerminalExit}
          onErrorCode={onTerminalError}
        />
      </div>
    </div>
  );
}

export default TerminalTakeoverView;
