import { useState } from 'react';
import { ArrowLeftRight, ChevronDown, ChevronRight } from 'lucide-react';

interface HandoffContextCardProps {
  /** 交接包正文（服务端装配的结构化 Markdown / 纯文本） */
  content: string;
}

/** 降级首条消息的折叠「交接上下文」卡片：默认折叠，不按普通用户气泡渲染。 */
export default function HandoffContextCard({ content }: HandoffContextCardProps) {
  const [expanded, setExpanded] = useState(false);
  const charCount = content.length;

  return (
    <div
      data-testid="handoff-context-card"
      className="w-full min-w-0 rounded-lg border border-border bg-muted/30"
    >
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left hover:opacity-80"
      >
        <ArrowLeftRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-foreground">交接上下文</span>
          <span className="block truncate text-xs text-muted-foreground">
            由上一会话自动带入 · {charCount.toLocaleString('en-US')} 字符
          </span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{expanded ? '收起' : '展开'}</span>
        {expanded ? (
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        )}
      </button>
      {expanded && (
        <div
          data-testid="handoff-context-content"
          className="min-w-0 max-h-96 overflow-y-auto border-t border-border/60 px-3 py-2 text-sm whitespace-pre-wrap break-words text-foreground/80 [overflow-wrap:anywhere]"
        >
          {content}
        </div>
      )}
    </div>
  );
}
