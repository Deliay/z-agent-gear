import { ClipboardCheck, X } from 'lucide-react';

/**
 * 当前会话评审引导条（#759 功能点 1）。
 *
 * 纯展示组件：可见性 / 文件数 / 单条 dismiss 状态由 `SessionView` 持有；
 * 桌面点击「查看评审」打开评审标签，移动端进入单屏评审视图（不调用分屏）。
 */
export interface ReviewNudgeBarProps {
  /** 待评审文件数（取 `files.length`） */
  fileCount: number;
  onView: () => void;
  onDismiss: () => void;
}

export function ReviewNudgeBar({ fileCount, onView, onDismiss }: ReviewNudgeBarProps) {
  return (
    <div
      role="status"
      className="flex min-w-0 flex-wrap items-center gap-2 border-b border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning-text"
      data-testid="review-nudge-bar"
    >
      <ClipboardCheck className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
      <span className="min-w-0 flex-1 truncate font-medium" data-testid="review-nudge-text">
        Agent 请求你评审 <span className="tabular-nums">{fileCount}</span> 个文件
      </span>
      <button
        type="button"
        className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-md bg-warning/20 px-2.5 py-1 font-medium hover:bg-warning/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 max-md:min-w-11"
        data-testid="review-nudge-view"
        onClick={onView}
      >
        查看评审
      </button>
      <button
        type="button"
        className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-md px-2 py-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 max-md:min-w-11"
        data-testid="review-nudge-dismiss"
        onClick={onDismiss}
        aria-label="稍后处理"
      >
        <X className="size-3.5" strokeWidth={1.75} aria-hidden />
        <span className="sr-only">稍后处理</span>
      </button>
    </div>
  );
}
