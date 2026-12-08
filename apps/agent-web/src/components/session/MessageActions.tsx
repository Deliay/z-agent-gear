import { Copy, FileText, History } from 'lucide-react';
import { toast } from 'sonner';

interface MessageActionsProps {
  /** 与展示同源的合成文本（复制 Markdown 口径） */
  content: string;
  /** 渲染后 DOM 的纯文本（复制纯文本口径） */
  getPlainText?: () => string;
  /** 「回滚到此轮次」入口（仅带 checkpointId 的用户消息传入） */
  onRevertTurn?: () => void;
  /** 是否展示复制操作（用户消息回滚入口默认不展示复制） */
  showCopy?: boolean;
}

export default function MessageActions({
  content,
  getPlainText,
  onRevertTurn,
  showCopy = true,
}: MessageActionsProps) {
  const copy = async (text: string) => {
    if (!text || !text.trim()) {
      toast.error('没有可复制的内容');
      return;
    }
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(text);
      toast.success('已复制');
    } catch {
      toast.error('复制失败');
    }
  };

  return (
    <div
      className="flex shrink-0 items-center gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
      data-testid="message-actions"
    >
      {onRevertTurn && (
        <button
          type="button"
          aria-label="回滚到此轮次"
          title="回滚到此轮次"
          onClick={onRevertTurn}
          data-testid="message-revert-turn"
          className="inline-flex items-center gap-1 rounded p-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <History className="size-3.5" aria-hidden="true" />
          <span>回滚到此轮次</span>
        </button>
      )}
      {showCopy && (
        <>
          <button
            type="button"
            aria-label="复制 Markdown"
            title="复制 Markdown"
            onClick={() => void copy(content)}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <Copy className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label="复制纯文本"
            title="复制纯文本"
            onClick={() => void copy(getPlainText?.() ?? content)}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <FileText className="size-3.5" />
          </button>
        </>
      )}
    </div>
  );
}
