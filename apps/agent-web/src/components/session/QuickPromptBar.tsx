import { useCallback, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Mic, Send } from 'lucide-react';
import { Button } from '../ui/button';
import DictationStatusBar from './DictationStatusBar';
import { useDictation } from '../../hooks/useDictation';

/**
 * 轨道 B：终端 CLI 会话底部可选快捷提示词输入栏。
 *
 * - 发送内容仅在末尾追加 `\r` 写入终端，不进入结构化消息流/待发队列；
 * - 支持多行输入（保留换行）与语音听写一键发送；
 * - 可折叠/隐藏；只读、接管或未连接时禁用并说明原因。
 */
export interface QuickPromptBarProps {
  /** 发送最终文本（已追加 `\r`）到终端；返回 false 表示发送失败（保留输入） */
  onSend: (payload: string) => boolean | void;
  /** 终端连接是否就绪 */
  connected?: boolean;
  /** 只读/不可用原因（有值时禁用并展示） */
  disabledReason?: string | null;
  /** 会话 id（听写切换会话自动停止） */
  sessionId?: string;
  /** 初始折叠状态（默认展开） */
  defaultCollapsed?: boolean;
}

export function QuickPromptBar({
  onSend,
  connected = true,
  disabledReason = null,
  sessionId,
  defaultCollapsed = false,
}: QuickPromptBarProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [input, setInput] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const disabled = Boolean(disabledReason) || !connected;

  const dictation = useDictation({
    value: input,
    getCaret: () => textareaRef.current?.selectionStart ?? input.length,
    getElement: () => textareaRef.current,
    onValueChange: (next) => setInput(next),
    sessionId,
    disabled,
  });

  const handleSend = useCallback(() => {
    if (disabled || !input.trim()) return;
    dictation.reset();
    const result = onSend(`${input}\r`);
    if (result !== false) setInput('');
  }, [dictation, disabled, input, onSend]);

  if (collapsed) {
    return (
      <div
        className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-card/60 px-3 py-1.5 text-xs text-muted-foreground"
        data-testid="quick-prompt-bar-collapsed"
      >
        <span className="min-w-0 truncate">快捷提示词输入栏已收起</span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-6 shrink-0 px-2 text-xs"
          onClick={() => setCollapsed(false)}
          aria-label="展开快捷提示词输入栏"
          data-testid="quick-prompt-expand"
        >
          <ChevronUp className="size-3.5" aria-hidden="true" />
          展开
        </Button>
      </div>
    );
  }

  return (
    <section
      aria-label="快捷提示词输入栏"
      data-testid="quick-prompt-bar"
      className="flex min-w-0 shrink-0 flex-col gap-2 border-t border-border bg-card/60 px-3 py-2"
    >
      {disabledReason && (
        <p className="min-w-0 wrap-anywhere text-xs text-warning-text" data-testid="quick-prompt-disabled-reason">
          {disabledReason}
        </p>
      )}
      {dictation.status !== 'idle' && (
        <DictationStatusBar
          status={dictation.status}
          onStop={dictation.stop}
          onCancel={dictation.cancel}
        />
      )}
      <div className="flex min-w-0 items-end gap-2">
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(event) => {
            const next = event.target.value;
            dictation.handleManualChange(input, next, event.target.selectionStart ?? next.length);
            setInput(next);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              handleSend();
            }
          }}
          rows={1}
          disabled={disabled}
          aria-label="快捷提示词"
          placeholder={disabled ? '终端就绪后可发送快捷提示词' : '输入快捷提示词，Ctrl+Enter 发送到终端'}
          data-testid="quick-prompt-input"
          className="min-h-9 min-w-0 flex-1 resize-y rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
        />
        {dictation.supported && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="语音输入"
            title="语音输入"
            disabled={disabled || dictation.status !== 'idle'}
            onClick={() => dictation.start()}
            data-testid="quick-prompt-dictation"
          >
            <Mic className="size-4" aria-hidden="true" />
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          disabled={disabled || !input.trim()}
          onClick={handleSend}
          data-testid="quick-prompt-send"
          className="shrink-0"
        >
          <Send className="size-3.5" aria-hidden="true" />
          发送
        </Button>
      </div>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-xs text-muted-foreground">
          发送内容自动追加回车写入终端，不进入对话记录
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-6 shrink-0 px-2 text-xs"
          onClick={() => setCollapsed(true)}
          aria-label="收起快捷提示词输入栏"
          data-testid="quick-prompt-collapse"
        >
          <ChevronDown className="size-3.5" aria-hidden="true" />
          收起
        </Button>
      </div>
    </section>
  );
}

export default QuickPromptBar;
