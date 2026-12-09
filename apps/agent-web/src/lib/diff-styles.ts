import type { DiffLine } from './diff';

/**
 * 代码差异行样式单一来源（D11）：`DiffView`（全文 diff）与
 * `UnifiedDiffView`（unified diff patch）共用，避免两处漂移。
 */

export const DIFF_LINE_CLASSES: Record<DiffLine['type'], string> = {
  removed: 'border-l-2 border-l-destructive bg-diff-del-bg text-code-foreground',
  added: 'border-l-2 border-l-success bg-diff-add-bg text-code-foreground',
  same: 'text-code-foreground',
};

export const DIFF_LINE_PREFIXES: Record<DiffLine['type'], string> = {
  removed: '−',
  added: '+',
  same: ' ',
};

/** 超过该行数退化为纯文本高亮，避免 Prism 逐行开销（M-6 同口径） */
export const DIFF_HIGHLIGHT_LINE_LIMIT = 400;

export function diffLineClass(type: DiffLine['type']): string {
  return DIFF_LINE_CLASSES[type];
}

export function diffLinePrefix(type: DiffLine['type']): string {
  return DIFF_LINE_PREFIXES[type];
}
