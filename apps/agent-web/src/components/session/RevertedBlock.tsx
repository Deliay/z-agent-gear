import { useId, useState } from 'react';
import { ChevronDown, ChevronRight, History } from 'lucide-react';

interface RevertedBlockProps {
  /** 被折叠的消息总数（含目标轮次 input） */
  count: number;
  children: React.ReactNode;
  /** 受控展开态（MessageList expandedOverrides 同款）；缺省内部态默认折叠 */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}

/**
 * 「已回滚 N 条消息」折叠区块（CODE_AND_CONVERSATION）。
 * 历史消息不物理删除，默认折叠留痕，展开后沿用既有消息渲染。
 */
export default function RevertedBlock({
  count,
  children,
  expanded,
  onExpandedChange,
}: RevertedBlockProps) {
  const isControlled = expanded !== undefined;
  const [internalExpanded, setInternalExpanded] = useState(false);
  const isExpanded = isControlled ? expanded : internalExpanded;
  const contentId = useId();

  const toggle = () => {
    if (isControlled) {
      onExpandedChange?.(!expanded);
    } else {
      setInternalExpanded((prev) => !prev);
    }
  };

  return (
    <div
      className="rounded-lg border border-border bg-muted/40"
      data-testid="reverted-block"
      data-count={count}
    >
      <button
        type="button"
        onClick={toggle}
        aria-expanded={isExpanded}
        aria-controls={contentId}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/60"
      >
        {isExpanded ? (
          <ChevronDown className="size-4 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
        )}
        <History className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">
          已回滚 {count} 条消息（{isExpanded ? '点击收起' : '点击展开查看'}）
        </span>
      </button>
      {isExpanded && (
        <div id={contentId} className="border-t border-border/60 px-3 py-2" data-testid="reverted-block-content">
          {children}
        </div>
      )}
    </div>
  );
}
