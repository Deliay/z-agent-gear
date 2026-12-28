import type { ComposerDraftSummary as ComposerDraftSummaryData } from '@/lib/composer-presentation';

interface ComposerDraftSummaryProps {
  summary: ComposerDraftSummaryData;
  disabled: boolean;
  onExpand: () => void;
}

/**
 * 折叠态只读草稿摘要触发条：
 * 仅展示首行截断预览、字数与附件/片段数量；不裁切多行输入框、不复制片段内容。
 */
export default function ComposerDraftSummary({
  summary,
  disabled,
  onExpand,
}: ComposerDraftSummaryProps) {
  const preview = summary.hasText ? summary.textPreview || '草稿' : '含附件内容';
  const disabledTitle = disabled ? '会话未激活，暂不可发送' : undefined;

  return (
    <button
      type="button"
      data-testid="composer-draft-summary"
      disabled={disabled}
      title={disabledTitle}
      onClick={() => {
        if (!disabled) onExpand();
      }}
      className="flex min-h-11 w-full min-w-0 flex-1 items-center gap-2 rounded-xl bg-muted/50 px-3 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
    >
      <span className="sr-only">展开草稿：</span>
      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
        草稿
      </span>
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">{preview}</span>
      {summary.hasText && (
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {summary.textLength} 字
        </span>
      )}
      {summary.partCount > 0 && (
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {summary.partCount} 个附件
        </span>
      )}
      {disabled && (
        <span className="shrink-0 text-xs text-muted-foreground">暂不可发送</span>
      )}
    </button>
  );
}
