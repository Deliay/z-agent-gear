import { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { io, type Socket } from 'socket.io-client';
import { AlertTriangle, Loader2, RotateCcw, WifiOff } from 'lucide-react';
import '@xterm/xterm/css/xterm.css';
import { useIsDark } from './useIsDark';
import { interactiveTerminalTheme, toXtermTheme } from '../../lib/terminal-theme';
import { ptyErrorMessage, ptyExitLabel, ptyExitReasonMessage } from '../../lib/pty-errors';
import { base64ToBytes, textToBase64 } from '../../lib/pty-base64';
import { Button } from '../ui/button';
import type { SessionPtyLaunchModeValue, SessionPtyTokenData } from '../../graphql/types';

/**
 * 会话内嵌交互式 PTY 终端面板（Issue #725）。
 *
 * 单 Tab 单终端：一个面板自持一条 `/pty` Socket.IO 连接与一次性令牌。
 * - 握手 `auth.token`，`reconnection: false`（令牌一次性，断线即提示重开）；
 * - `pty:open` 后消费 `pty:started` / `pty:data` / `pty:exit` / `pty:error`；
 * - base64 字节块直接写入 xterm（UTF-8 块边界由 xterm 自行重组）；
 * - 关闭 Tab / 卸载时发 `pty:close` 并释放终端。
 *
 * 契约见 `contracts/pty-websocket.md`；错误码文案单一出处 `lib/pty-errors.ts`。
 */

export interface InteractiveTerminalPanelProps {
  sessionId: string;
  /** 平台预分配 PTY 标识（一连接一令牌一 ptyId） */
  ptyId: string;
  /** 一次性握手令牌 */
  token: string;
  /** controller-api Socket.IO 地址（agent-api 下发） */
  endpoint: string;
  /** 服务端锁定目录（worktreePath ?? cwd），仅展示 */
  cwd: string;
  /** 断线/退出/令牌失效后重新申请令牌并建立新连接（令牌不可复用） */
  onRequestToken?: () => Promise<SessionPtyTokenData | null>;
  /** 令牌自动补签/重开后回写 Tab 的 ptyId（单一事实源） */
  onPtyIdChange?: (ptyId: string) => void;
  /** 启动模式（SHELL 临时终端 / TUI_ATTACH 接管 / PTY_CLI 持久终端） */
  launchMode?: SessionPtyLaunchModeValue;
  /** 是否附着到既有持久进程（PTY_CLI 为 true） */
  attach?: boolean;
  /** 进程退出回调（父层可据此结束接管/刷新会话） */
  onExit?: (event: { exitCode: number | null; signal: string | null; reason: string | null }) => void;
  /** 错误码回调（父层处理 TAKEOVER_NOT_ACTIVE / CLI_SESSION_NOT_RUNNING 等） */
  onErrorCode?: (code: string) => void;
  /** 连接就绪句柄回调：供快捷提示词栏向终端写入文本 */
  onConnectionReady?: (handle: { sendInput: (text: string) => void; connected: boolean }) => void;
  /** 令牌补签失败的父层可读错误（呈现到面板提示，避免静默失败） */
  tokenRequestError?: string | null;
}

type TerminalStatus = 'connecting' | 'ready' | 'disconnected' | 'exited' | 'error';

interface PtyStartedPayload {
  ptyId: string;
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
  launchMode?: string;
  attached?: boolean;
  replayBytes?: number;
}

interface PtyDataPayload {
  ptyId: string;
  data: string;
}

interface PtyExitPayload {
  ptyId: string;
  exitCode: number | null;
  signal: string | null;
  reason?: string;
}

interface PtyErrorPayload {
  ptyId: string;
  code: string;
  message?: string;
}

export function InteractiveTerminalPanel({
  sessionId,
  ptyId,
  token,
  endpoint,
  cwd,
  onRequestToken,
  onPtyIdChange,
  launchMode = 'SHELL',
  attach = false,
  onExit,
  onErrorCode,
  onConnectionReady,
  tokenRequestError = null,
}: InteractiveTerminalPanelProps) {
  const isDark = useIsDark();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const isDarkRef = useRef(isDark);
  const socketPtyIdRef = useRef(ptyId);
  const autoRefreshedTokenRef = useRef<string | null>(null);
  const readyRef = useRef(false);
  const onPtyIdChangeRef = useRef(onPtyIdChange);
  const onExitRef = useRef(onExit);
  const onErrorCodeRef = useRef(onErrorCode);
  const onConnectionReadyRef = useRef(onConnectionReady);
  const attachedRef = useRef(attach);

  const [status, setStatus] = useState<TerminalStatus>('connecting');
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [exitReason, setExitReason] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [reopening, setReopening] = useState(false);
  const [reopenError, setReopenError] = useState<string | null>(null);
  // 重开令牌换新（ptyId/endpoint 同步更新），连接 effect 以它为唯一触发源
  const [connection, setConnection] = useState({ token, ptyId, endpoint });

  useEffect(() => {
    isDarkRef.current = isDark;
  }, [isDark]);

  useEffect(() => {
    onPtyIdChangeRef.current = onPtyIdChange;
  }, [onPtyIdChange]);

  useEffect(() => {
    onExitRef.current = onExit;
  }, [onExit]);

  useEffect(() => {
    onErrorCodeRef.current = onErrorCode;
  }, [onErrorCode]);

  useEffect(() => {
    onConnectionReadyRef.current = onConnectionReady;
  }, [onConnectionReady]);

  useEffect(() => {
    attachedRef.current = attach;
  }, [attach]);

  const sendInput = useCallback((text: string) => {
    const socket = socketRef.current;
    if (!socket?.connected || !readyRef.current) return;
    socket.emit('pty:data', { ptyId: socketPtyIdRef.current, data: textToBase64(text) });
  }, []);

  useEffect(() => {
    onConnectionReadyRef.current?.({
      sendInput,
      connected: status === 'ready',
    });
  }, [sendInput, status]);

  useEffect(() => {
    setConnection((previous) =>
      previous.token === token && previous.ptyId === ptyId && previous.endpoint === endpoint
        ? previous
        : { token, ptyId, endpoint },
    );
    socketPtyIdRef.current = ptyId;
  }, [token, ptyId, endpoint]);

  const fit = useCallback(() => {
    const container = containerRef.current;
    // 非激活 Tab 以 display:none 隐藏时不 fit（0 尺寸会让终端列数塌缩）
    if (!container || container.clientWidth === 0 || container.clientHeight === 0) return;
    try {
      fitAddonRef.current?.fit();
    } catch {
      // 容器尚未布局完成时 fit 可能抛错，忽略并在下一次 ResizeObserver 回调重试
    }
  }, []);

  // 终端实例生命周期（仅挂载一次；主题变化走 options 更新，不重建终端）
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const terminal = new Terminal({
      convertEol: false,
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.2,
      scrollback: 5000,
      theme: toXtermTheme(isDarkRef.current),
      allowProposedApi: true,
    });
    const fitAddon = new FitAddon();
    terminal.loadAddon(fitAddon);
    terminal.loadAddon(new WebLinksAddon());
    terminal.open(container);
    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    requestAnimationFrame(fit);

    // 输入 → pty:data（base64 字节块）；仅 Shell 就绪后发送，避免退出/断线后产生 PTY_NOT_FOUND 噪声
    const dataDisposable = terminal.onData((data) => {
      const socket = socketRef.current;
      if (!socket?.connected || !readyRef.current) return;
      socket.emit('pty:data', { ptyId: socketPtyIdRef.current, data: textToBase64(data) });
    });
    const resizeDisposable = terminal.onResize(({ cols, rows }) => {
      const socket = socketRef.current;
      if (!socket?.connected || !readyRef.current) return;
      socket.emit('pty:resize', { ptyId: socketPtyIdRef.current, cols, rows });
    });

    // 复制 / 粘贴快捷键（Ctrl/Cmd+Shift+C / V）
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      const withMeta = event.ctrlKey || event.metaKey;
      if (withMeta && event.shiftKey && event.key.toLowerCase() === 'c') {
        const selection = terminal.getSelection();
        if (selection && typeof navigator !== 'undefined' && navigator.clipboard) {
          void navigator.clipboard.writeText(selection).catch(() => undefined);
        }
        return false;
      }
      if (withMeta && event.shiftKey && event.key.toLowerCase() === 'v') {
        if (typeof navigator !== 'undefined' && navigator.clipboard) {
          void navigator.clipboard
            .readText()
            .then((text) => {
              if (text) terminal.paste(text);
            })
            .catch(() => undefined);
        }
        return false;
      }
      return true;
    });

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => fit())
        : null;
    observer?.observe(container);
    window.addEventListener('resize', fit);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', fit);
      dataDisposable.dispose();
      resizeDisposable.dispose();
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
    };
  }, [fit]);

  // 主题随应用明暗切换（不重建终端）
  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.options.theme = toXtermTheme(isDark);
    }
  }, [isDark]);

  // 仅 Shell 就绪（pty:started 后）才允许输入/resize 上报
  useEffect(() => {
    readyRef.current = status === 'ready';
  }, [status]);

  // 连接生命周期（令牌/ptyId 变化时重建；一次性令牌禁用自动重连）
  useEffect(() => {
    const active = connection;
    socketPtyIdRef.current = active.ptyId;
    let disposed = false;
    setStatus('connecting');
    setErrorCode(null);
    setExitReason(null);
    setStatusDetail(null);
    setWarning(null);
    setReopenError(null);

    const socket = io(`${active.endpoint}/pty`, {
      auth: { token: active.token },
      transports: ['websocket'],
      reconnection: false,
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      if (disposed) return;
      const terminal = terminalRef.current;
      socket.emit('pty:open', {
        ptyId: active.ptyId,
        cols: terminal?.cols ?? 80,
        rows: terminal?.rows ?? 24,
      });
    });

    socket.on('pty:started', (payload: PtyStartedPayload) => {
      if (disposed || payload.ptyId !== active.ptyId) return;
      const isAttached = payload.attached === true || attachedRef.current;
      if (isAttached) {
        // 重新附着到持久进程：先清屏再接收回放流，避免与旧画面叠加
        terminalRef.current?.reset();
      }
      setStatus('ready');
      setStatusDetail(isAttached ? '已重新附着到运行中的 CLI 进程' : payload.cwd);
      if (isAttached && typeof payload.replayBytes === 'number' && payload.replayBytes > 0) {
        setWarning(null);
      }
      requestAnimationFrame(fit);
    });

    socket.on('pty:data', (payload: PtyDataPayload) => {
      if (disposed || payload.ptyId !== active.ptyId) return;
      // 低水位恢复：收到正常输出即清除背压/限速提示
      setWarning((previous) => (previous ? null : previous));
      try {
        terminalRef.current?.write(base64ToBytes(payload.data));
      } catch {
        // 非法 base64 块不打断终端（服务端按块透传，理论上不会出现）
      }
    });

    socket.on('pty:exit', (payload: PtyExitPayload) => {
      if (disposed || payload.ptyId !== active.ptyId) return;
      setStatus('exited');
      setStatusDetail(ptyExitLabel(payload.exitCode, payload.signal));
      setExitReason(payload.reason ?? null);
      onExitRef.current?.({ exitCode: payload.exitCode, signal: payload.signal, reason: payload.reason ?? null });
    });

    socket.on('pty:error', (payload: PtyErrorPayload) => {
      if (disposed || (payload.ptyId && payload.ptyId !== active.ptyId)) return;
      if (payload.code === 'OUTPUT_DROPPED' || payload.code === 'RATE_LIMITED' || payload.code === 'PTY_NOT_FOUND') {
        // 非致命错误：提示但不中断连接（OUTPUT_DROPPED 不重传；RATE_LIMITED 丢弃该块）
        setWarning(ptyErrorMessage(payload.code));
        return;
      }
      setErrorCode(payload.code);
      setStatus('error');
      onErrorCodeRef.current?.(payload.code);
    });

    socket.on('connect_error', (error: Error) => {
      if (disposed) return;
      const code = error?.message || 'TOKEN_INVALID';
      setStatus('disconnected');
      setErrorCode(code);
      // StrictMode 双挂载 / 令牌过期等场景：同一令牌只自动补签一次，避免失败循环
      if (code === 'TOKEN_INVALID' && onRequestToken && autoRefreshedTokenRef.current !== active.token) {
        autoRefreshedTokenRef.current = active.token;
        void onRequestToken()
          .then((next) => {
            if (disposed || !next) return;
            terminalRef.current?.reset();
            onPtyIdChangeRef.current?.(next.ptyId);
            setConnection({ token: next.token, ptyId: next.ptyId, endpoint: next.endpoint });
          })
          .catch(() => undefined);
      }
    });

    socket.on('disconnect', () => {
      if (disposed) return;
      setStatus((previous) => (previous === 'exited' || previous === 'error' ? previous : 'disconnected'));
    });

    return () => {
      disposed = true;
      if (socket.connected) socket.emit('pty:close', { ptyId: active.ptyId });
      socket.removeAllListeners();
      socket.disconnect();
      if (socketRef.current === socket) socketRef.current = null;
    };
  }, [connection, fit, onRequestToken]);

  const handleReopen = useCallback(async () => {
    if (!onRequestToken || reopening) return;
    setReopening(true);
    setReopenError(null);
    try {
      const next = await onRequestToken();
      if (!next) {
        setReopenError('重新获取终端令牌失败，请重试');
        return;
      }
      terminalRef.current?.reset();
      onPtyIdChangeRef.current?.(next.ptyId);
      setConnection({ token: next.token, ptyId: next.ptyId, endpoint: next.endpoint });
    } catch {
      setReopenError('重新获取终端令牌失败，请重试');
    } finally {
      setReopening(false);
    }
  }, [onRequestToken, reopening]);

  const theme = interactiveTerminalTheme(isDark);
  const noReopenCodes = new Set(['ATTACH_REPLACED', 'TAKEOVER_NOT_ACTIVE', 'CLI_SESSION_NOT_RUNNING']);
  const reopenBlocked = status === 'error' && errorCode ? noReopenCodes.has(errorCode) : false;
  const ptyCliExited = launchMode === 'PTY_CLI' && status === 'exited';
  const showReopen = Boolean(onRequestToken) && status !== 'connecting' && !reopenBlocked && !ptyCliExited;
  const tokenErrorText = tokenRequestError ?? reopenError;
  const disconnectMessage =
    errorCode && status === 'disconnected' ? ptyErrorMessage(errorCode) : '终端连接已断开，请重新开启';
  const reasonMessage = ptyExitReasonMessage(exitReason);

  return (
    <div
      className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background"
      data-testid="interactive-terminal-panel"
      data-theme={isDark ? 'dark' : 'light'}
      data-status={status}
      data-launch-mode={launchMode}
      data-session-id={sessionId}
      role="group"
      aria-label="交互式终端"
    >
      <div
        className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
        style={{ backgroundColor: theme.background }}
        data-testid="terminal-container"
      >
        <div ref={containerRef} className="absolute inset-0" />
      </div>

      {status === 'disconnected' && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-warning/10 px-3 py-1.5 text-xs text-warning-text"
          data-testid="terminal-disconnected-notice"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <WifiOff className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{disconnectMessage}</span>
          </span>
          {showReopen && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 shrink-0 px-2 text-xs"
              onClick={() => void handleReopen()}
              disabled={reopening}
              data-testid="terminal-reopen"
            >
              {reopening ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
              重新开启
            </Button>
          )}
        </div>
      )}

      {status === 'error' && errorCode && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-destructive/10 px-3 py-1.5 text-xs text-destructive-text"
          data-testid="terminal-error-notice"
          data-error-code={errorCode}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{ptyErrorMessage(errorCode)}</span>
          </span>
          {showReopen && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 shrink-0 px-2 text-xs"
              onClick={() => void handleReopen()}
              disabled={reopening}
              data-testid="terminal-reopen-error"
            >
              {reopening ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
              重新开启
            </Button>
          )}
        </div>
      )}

      {status === 'exited' && (
        <div
          role="status"
          className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
          data-testid="terminal-exit-notice"
        >
          <span className="min-w-0 truncate">
            终端已退出{statusDetail ? `（${statusDetail}）` : ''}
            {reasonMessage ? `：${reasonMessage}` : ''}
          </span>
          {showReopen && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-6 shrink-0 px-2 text-xs"
              onClick={() => void handleReopen()}
              disabled={reopening}
              data-testid="terminal-reopen-exited"
            >
              {reopening ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />}
              重新开启
            </Button>
          )}
        </div>
      )}

      {tokenErrorText && status !== 'connecting' && (
        <div
          role="alert"
          className="shrink-0 border-t border-border bg-destructive/10 px-3 py-1.5 text-xs text-destructive-text wrap-anywhere"
          data-testid="terminal-token-error"
        >
          {tokenErrorText}
        </div>
      )}

      {warning && (
        <div
          role="status"
          className="shrink-0 border-t border-border bg-warning/10 px-3 py-1.5 text-xs text-warning-text"
          data-testid="terminal-warning"
        >
          {warning}
        </div>
      )}

      <div
        className="flex h-7 shrink-0 items-center justify-between gap-2 border-t border-border bg-card/50 px-3 font-mono text-xs text-muted-foreground tabular-nums"
        data-testid="terminal-status-bar"
      >
        <span className="min-w-0 truncate" title={cwd}>
          {cwd}
        </span>
        <span className="shrink-0" data-testid="terminal-status-label">
          {status === 'connecting' && '连接中…'}
          {status === 'ready' && (statusDetail && statusDetail !== cwd ? statusDetail : '已就绪')}
          {status === 'disconnected' && '已断开'}
          {status === 'exited' && (statusDetail ?? '已退出')}
          {status === 'error' && ptyErrorMessage(errorCode)}
        </span>
      </div>
    </div>
  );
}
