import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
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
  /** 会话可写时提供取消动作；缺省 = 不展示「停止」 */
  onCancel?: (terminalId: string) => void;
  canceling?: boolean;
  /** 取消失败原因（可理解文案，提供重试入口） */
  cancelError?: string | null;
}

/** 中止请求超时提示阈值（10s 未收到退出上报即为可能未生效） */
const CANCEL_TIMEOUT_MS = 10_000;
/** 刷新后无本地失败原因时的兜底文案（cancelState=FAILED 仍给出重试入口） */
const CANCEL_FAILED_FALLBACK = '中止未成功，可重试停止。';
/** 行高超控默认值（text-sm 14px × leading-relaxed 1.625），挂载后按实际样式覆盖 */
const DEFAULT_ROW_HEIGHT = 22.75;
/** 视口外预渲染行数（滚动时不出现白边） */
const VIRTUAL_OVERSCAN = 8;
/** 未测量到视口高度时的兜底（max-h-96 = 384px） */
const FALLBACK_VIEWPORT_HEIGHT = 384;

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

/**
 * 终端卡片：状态徽标 / 退出信息 / 增量输出 / 滚动跟随 / 停止按钮。
 *
 * 重绘模型：订阅 `TerminalStreamBuffer` 的 per-terminal 版本号
 * （`useSyncExternalStore`），一次输出批次只重读本终端画面，
 * 不会连带重渲染其它终端或消息列表（NFR 4.1）。
 */
export default function TerminalCard({
  terminal,
  buffer,
  onCancel,
  canceling = false,
  cancelError = null,
}: TerminalCardProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  const [following, setFollowing] = useState(true);
  const [pendingTimedOut, setPendingTimedOut] = useState(false);
  const [lines, setLines] = useState<TerminalLine[]>([]);
  const [viewport, setViewport] = useState({ top: 0, height: 0 });
  const [rowHeight, setRowHeight] = useState(DEFAULT_ROW_HEIGHT);
  const [localBuffer] = useState(
    () =>
      new TerminalStreamBuffer({
        cols: terminal.cols ?? undefined,
        rows: terminal.rows ?? undefined,
      }),
  );
  const hasExternalBuffer = Boolean(buffer);
  const activeBuffer = buffer ?? localBuffer;

  const version = useSyncExternalStore(
    useCallback(
      (onStoreChange: () => void) => activeBuffer.subscribeRepaint(onStoreChange),
      [activeBuffer],
    ),
    () => activeBuffer.version,
  );

  // 本地缓冲（独立渲染/测试）：按快照自举；外部缓冲由会话级 hook 维护。
  useEffect(() => {
    if (hasExternalBuffer) return;
    let cancelled = false;
    void (async () => {
      await localBuffer.replaceSnapshot(terminal.output ?? '', terminal.seq);
      if (cancelled) return;
      setLines(activeBuffer.readLines());
    })();
    return () => {
      cancelled = true;
    };
  }, [activeBuffer, hasExternalBuffer, localBuffer, terminal.output, terminal.seq]);

  // 外部缓冲：仅在缓冲版本推进（60ms 去抖后的重绘信号）时重读尾部窗口
  useEffect(() => {
    if (!hasExternalBuffer) return;
    setLines(activeBuffer.readLines());
  }, [activeBuffer, hasExternalBuffer, version]);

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
  }, [lines]);

  const handleScroll = (): void => {
    const element = scrollRef.current;
    if (!element) return;
    const near = isTerminalNearBottom(element);
    followRef.current = near;
    setFollowing(near);
    setViewport((prev) =>
      prev.top === element.scrollTop ? prev : { ...prev, top: element.scrollTop },
    );
  };

  // 视口测量：行高固定（whitespace-pre 不折行），只需按可视窗口渲染行，
  // 避免每帧重建 2000 行 DOM（NFR 4.1 流畅性红线）。
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = (): void => {
      const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
      if (Number.isFinite(lineHeight) && lineHeight > 0) setRowHeight(lineHeight);
      setViewport((prev) =>
        prev.height === element.clientHeight ? prev : { ...prev, height: element.clientHeight },
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const viewportHeight = viewport.height || FALLBACK_VIEWPORT_HEIGHT;
  const effectiveTop = following
    ? Math.max(0, lines.length * rowHeight - viewportHeight)
    : viewport.top;
  const firstVisible = Math.max(
    0,
    Math.floor(effectiveTop / rowHeight) - VIRTUAL_OVERSCAN,
  );
  const lastVisible = Math.min(
    lines.length,
    Math.ceil((effectiveTop + viewportHeight) / rowHeight) + VIRTUAL_OVERSCAN,
  );
  const visibleLines = lines.slice(firstVisible, lastVisible);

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
  // 请求在途期间始终禁用，避免 10s 后重新出现可点按钮形成重复提交窗口
  const stopPending = canceling || (rawPending && !pendingTimedOut);

  // 中止请求长时间未收到退出上报：解除「取消中」禁用并允许重试（PRD 异常边界）。
  // 新的状态快照（updatedAt 变化）会重置超时标记与计时器；请求在途期间不启动计时。
  useEffect(() => {
    if (!rawPending || canceling) {
      setPendingTimedOut(false);
      return;
    }
    setPendingTimedOut(false);
    const timer = setTimeout(() => setPendingTimedOut(true), CANCEL_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [rawPending, canceling, terminal.terminalId, terminal.updatedAt]);

  // 刷新后本地无失败回执时，以 cancelState=FAILED 兜底展示原因与重试入口
  const resolvedCancelError =
    cancelError ?? (terminal.cancelState === 'FAILED' ? CANCEL_FAILED_FALLBACK : null);
  const retryable = Boolean(resolvedCancelError) || pendingTimedOut;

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
              {stopPending ? '取消中…' : retryable ? '重试停止' : '停止'}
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
      {resolvedCancelError && (
        <div
          data-testid="terminal-cancel-error"
          className="border-b border-border bg-destructive/10 px-3 py-1.5 text-xs text-destructive-text"
        >
          {resolvedCancelError}
        </div>
      )}
      {pendingTimedOut && !canceling && terminal.status === 'RUNNING' && (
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
          role="log"
          aria-live="off"
          aria-label="终端输出"
          tabIndex={0}
          className="max-h-96 min-h-6 min-w-0 overflow-auto p-3 font-mono text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          style={{
            backgroundColor: TERMINAL_THEME.background,
            color: TERMINAL_THEME.foreground,
          }}
        >
          <div className="w-max min-w-full">
            {lines.length === 0 ? (
              <span className="text-muted-foreground">等待输出…</span>
            ) : (
              <>
                {firstVisible > 0 && (
                  <div aria-hidden style={{ height: firstVisible * rowHeight }} />
                )}
                {visibleLines.map((line, visibleIndex) => {
                  const lineIndex = firstVisible + visibleIndex;
                  return (
                    <div key={lineIndex} data-testid="terminal-stream-line" className="whitespace-pre">
                      {line.spans.length === 0
                        ? ' '
                        : line.spans.map((span, spanIndex) => (
                            <span key={spanIndex} style={spanStyle(span.style)}>
                              {span.text}
                            </span>
                          ))}
                    </div>
                  );
                })}
                {lastVisible < lines.length && (
                  <div aria-hidden style={{ height: (lines.length - lastVisible) * rowHeight }} />
                )}
              </>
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
      buffer={stream.getBuffer(terminalId, terminal)}
      onCancel={stream.onCancel}
      canceling={Boolean(stream.canceling[terminalId])}
      cancelError={stream.cancelErrors[terminalId] ?? null}
    />
  );
}
