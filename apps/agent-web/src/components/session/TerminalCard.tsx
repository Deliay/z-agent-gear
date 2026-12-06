import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { SquareTerminal } from 'lucide-react';
import type { SessionTerminalData } from '../../graphql/types';
import { terminalStatusVisual } from '../../lib/status-matrix';
import { TERMINAL_THEME } from '../../lib/terminal-theme';
import type { TerminalCellStyle, TerminalLine } from '../../lib/terminal-buffer';
import { TerminalStreamBuffer } from '../../lib/terminal-stream-buffer';
import { isTerminalNearBottom } from '../../lib/terminal-scroll';
import { useTerminalStream } from './terminal-stream-context';

interface TerminalCardProps {
  terminal: SessionTerminalData;
  /** 会话级增量缓冲（缺省时按 terminal.output 快照本地构建，用于独立渲染/测试） */
  buffer?: TerminalStreamBuffer;
  /** 增量渲染版本号（缓冲写入完成后自增） */
  version?: number;
  /** 会话可写时提供取消动作；缺省 = 不展示「停止」 */
  onCancel?: (terminalId: string) => void;
  canceling?: boolean;
  /** 取消失败原因（可理解文案，提供重试入口） */
  cancelError?: string | null;
}

function spanStyle(style: TerminalCellStyle): CSSProperties {
  const decorations: string[] = [];
  if (style.underline) decorations.push('underline');
  if (style.strikethrough) decorations.push('line-through');
  if (style.overline) decorations.push('overline');

  return {
    color: style.fg,
    backgroundColor: style.bg,
    fontWeight: style.bold ? 700 : undefined,
    fontStyle: style.italic ? 'italic' : undefined,
    textDecorationLine: decorations.length > 0 ? decorations.join(' ') : undefined,
    opacity: style.dim ? 0.6 : undefined,
  };
}

/** 终端卡片：状态徽标 / 退出信息 / 增量输出 / 滚动跟随 / 停止按钮 */
export default function TerminalCard({
  terminal,
  buffer,
  version = 0,
  onCancel,
  canceling = false,
  cancelError = null,
}: TerminalCardProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const [pendingTimedOut, setPendingTimedOut] = useState(false);
  const [lines, setLines] = useState<TerminalLine[]>([]);
  const [localBuffer] = useState(() => new TerminalStreamBuffer());
  const hasExternalBuffer = Boolean(buffer);
  const activeBuffer = buffer ?? localBuffer;

  // 外部缓冲由会话级 hook 维护（快照/增量已写入）；本地缓冲渲染时按快照自举。
  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      if (!hasExternalBuffer) {
        await localBuffer.replaceSnapshot(terminal.output ?? '', terminal.seq);
      }
      if (cancelled) return;
      setLines(activeBuffer.readLines());
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [
    activeBuffer,
    hasExternalBuffer,
    localBuffer,
    terminal.output,
    terminal.seq,
    terminal.terminalId,
    version,
  ]);

  // 卸载时释放本地仿真器（外部缓冲生命周期归会话级 hook）
  useEffect(() => {
    return () => {
      if (!hasExternalBuffer) localBuffer.dispose();
    };
  }, [hasExternalBuffer, localBuffer]);

  // 默认贴底跟随：新输出到达时滚动到底部；用户上滚后暂停。
  useEffect(() => {
    if (!followRef.current) return;
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [lines, version, terminal.terminalId]);

  const handleScroll = (): void => {
    const element = scrollRef.current;
    if (!element) return;
    const near = isTerminalNearBottom(element);
    followRef.current = near;
    setFollowing(near);
  };

  const scrollToBottom = (): void => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
    followRef.current = true;
    setFollowing(true);
  };

  const visual = terminalStatusVisual(
    terminal.status,
    terminal.cancelState,
    terminal.exitCode,
    terminal.signal,
  );
  const canStop = Boolean(onCancel) && terminal.status === 'RUNNING' && terminal.cancelable;
  const rawPending =
    canceling || terminal.cancelState === 'PENDING' || terminal.cancelState === 'ACCEPTED';
  const stopPending = rawPending && !pendingTimedOut;

  // 中止请求长时间未收到退出上报：解除「取消中」禁用并允许重试（PRD 异常边界）
  useEffect(() => {
    if (!rawPending) {
      setPendingTimedOut(false);
      return;
    }
    const timer = setTimeout(() => setPendingTimedOut(true), 10_000);
    return () => clearTimeout(timer);
  }, [rawPending, terminal.terminalId, terminal.updatedAt]);

  const notices: string[] = [];
  if (terminal.outputTruncated) notices.push('历史输出已截断，仅保留最近部分。');
  if (activeBuffer.isTruncated) notices.push('输出过长，已截断较早内容。');
  if (activeBuffer.dropped > 0) {
    notices.push(`部分输出已丢弃（${activeBuffer.dropped} 字节）。`);
  }
  if (activeBuffer.hasGap) notices.push('输出可能缺失，已按最新完整快照重建。');

  const exitText = terminal.status === 'EXITED'
    ? [
        terminal.exitCode != null ? `退出码 ${terminal.exitCode}` : null,
        terminal.signal ? `信号 ${terminal.signal}` : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';

  return (
    <section
      data-testid="terminal-card"
      data-terminal-id={terminal.terminalId}
      className="min-w-0 overflow-hidden rounded-lg border border-border bg-card"
      aria-label={`终端 ${terminal.command ?? terminal.terminalId}`}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1.5 border-b border-border px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <SquareTerminal className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <code
            data-testid="terminal-command"
            title={terminal.command ?? terminal.terminalId}
            className="min-w-0 truncate font-mono text-sm text-foreground"
          >
            {terminal.command || `终端 ${terminal.terminalId}`}
          </code>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {exitText && (
            <span
              data-testid="terminal-exit-info"
              className="text-xs text-muted-foreground tabular-nums"
            >
              {exitText}
            </span>
          )}
          <span
            data-testid="terminal-status-badge"
            className={`rounded-full px-2 py-0.5 text-xs ${visual.badge}`}
          >
            {visual.label}
          </span>
          {canStop && (
            <button
              type="button"
              data-testid="terminal-stop-button"
              disabled={stopPending}
              onClick={() => onCancel?.(terminal.terminalId)}
              className="rounded-md border border-destructive/40 px-2.5 py-1 text-xs text-destructive-text transition-colors hover:bg-destructive/10 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {stopPending ? '取消中…' : cancelError || pendingTimedOut ? '重试停止' : '停止'}
            </button>
          )}
        </div>
      </div>
      {terminal.cwd && (
        <div className="flex min-w-0 items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
          <span className="shrink-0">工作目录</span>
          <span data-testid="terminal-cwd" title={terminal.cwd} className="min-w-0 truncate font-mono">
            {terminal.cwd}
          </span>
        </div>
      )}
      {cancelError && (
        <div
          data-testid="terminal-cancel-error"
          className="border-b border-border bg-destructive/10 px-3 py-1.5 text-xs text-destructive-text"
        >
          {cancelError}
        </div>
      )}
      {pendingTimedOut && terminal.status === 'RUNNING' && (
        <div
          data-testid="terminal-cancel-timeout"
          className="border-b border-border bg-warning/10 px-3 py-1.5 text-xs text-warning-text"
        >
          中止请求可能未生效，可重试。
        </div>
      )}
      {notices.length > 0 && (
        <div
          data-testid="terminal-notices"
          className="space-y-0.5 border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
        >
          {notices.map((notice) => (
            <p key={notice}>{notice}</p>
          ))}
        </div>
      )}
      <div className="relative">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          data-testid="terminal-stream-output"
          data-terminal-theme="dark"
          aria-label="终端输出"
          className="max-h-96 min-h-6 min-w-0 overflow-auto p-3 font-mono text-sm leading-relaxed"
          style={{
            backgroundColor: TERMINAL_THEME.background,
            color: TERMINAL_THEME.foreground,
          }}
        >
          <div className="w-max min-w-full">
            {lines.length === 0 ? (
              <span className="text-muted-foreground">等待输出…</span>
            ) : (
              lines.map((line, lineIndex) => (
                <div key={lineIndex} data-testid="terminal-stream-line" className="whitespace-pre">
                  {line.spans.length === 0
                    ? ' '
                    : line.spans.map((span, spanIndex) => (
                        <span key={spanIndex} style={spanStyle(span.style)}>
                          {span.text}
                        </span>
                      ))}
                </div>
              ))
            )}
          </div>
        </div>
        {!following && (
          <button
            type="button"
            data-testid="terminal-scroll-to-bottom"
            onClick={scrollToBottom}
            className="absolute bottom-2 right-2 rounded-md border border-code-border bg-popover px-2 py-1 text-xs text-foreground shadow-sm hover:bg-accent"
          >
            回到底部
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * 上下文消费入口：按 terminalId 从会话终端流取数据并渲染卡片；
 * 无数据时保留既有占位降级（ACP v1/旧会话零回归）。
 */
export function SessionTerminalCard({ terminalId }: { terminalId: string }) {
  const stream = useTerminalStream();
  const terminal = stream?.terminals[terminalId];
  if (!stream || !terminal) {
    return (
      <div className="text-sm italic text-muted-foreground" data-testid="terminal-placeholder">
        Terminal: {terminalId}
      </div>
    );
  }
  return (
    <TerminalCard
      terminal={terminal}
      buffer={stream.getBuffer(terminalId)}
      version={stream.version}
      onCancel={stream.onCancel}
      canceling={Boolean(stream.canceling[terminalId])}
      cancelError={stream.cancelErrors[terminalId] ?? null}
    />
  );
}
