import type { LineRange, ReviewAnchor, ReviewComment } from './types';

/**
 * 行范围与批注锚点匹配纯逻辑（提案 §5.3 锚点匹配契约）。
 * 所有组件（选择、装饰、行内面板）统一复用，禁止在组件内复制规则。
 */

function clampLine(line: number, lineCount: number): number {
  const max = Math.max(1, Math.floor(Number.isFinite(lineCount) ? lineCount : 1));
  if (!Number.isFinite(line)) return 1;
  return Math.min(Math.max(1, Math.floor(line)), max);
}

/** 正反拖拽归一化（anchor/focus 可任意顺序） */
export function normalizeLineRange(anchorLine: number, focusLine: number): LineRange {
  const a = Number.isFinite(anchorLine) ? Math.floor(anchorLine) : 1;
  const b = Number.isFinite(focusLine) ? Math.floor(focusLine) : 1;
  return a <= b ? { startLine: a, endLine: b } : { startLine: b, endLine: a };
}

/** 收敛到 `[1, lineCount]`（并保持 start ≤ end） */
export function clampLineRange(range: LineRange, lineCount: number): LineRange {
  const start = clampLine(range.startLine, lineCount);
  const end = clampLine(range.endLine, lineCount);
  return start <= end ? { startLine: start, endLine: end } : { startLine: end, endLine: start };
}

type CodeAnchorLike = Extract<ReviewAnchor, { kind: 'code' }>;

function isCodeAnchor(anchor: ReviewAnchor): anchor is CodeAnchorLike {
  return anchor.kind === 'code';
}

/** 目标范围与批注锚点是否相交（端点相交也算相交） */
export function rangesIntersect(target: LineRange, anchor: Pick<CodeAnchorLike, 'startLine' | 'endLine'>): boolean {
  return anchor.startLine <= target.endLine && anchor.endLine >= target.startLine;
}

function createdAtValue(comment: Pick<ReviewComment, 'createdAt'>): number {
  const value = Date.parse(comment.createdAt);
  return Number.isNaN(value) ? Number.POSITIVE_INFINITY : value;
}

/** 过滤与目标范围相交的代码批注，并按起始行升序、同起点按创建时间升序稳定排序 */
export function sortIntersectingComments<T extends Pick<ReviewComment, 'anchor' | 'createdAt'>>(
  comments: readonly T[],
  target: LineRange,
): T[] {
  return comments
    .filter((comment): comment is T & { anchor: CodeAnchorLike } =>
      isCodeAnchor(comment.anchor) && rangesIntersect(target, comment.anchor))
    .slice()
    .sort((a, b) => {
      if (a.anchor.startLine !== b.anchor.startLine) return a.anchor.startLine - b.anchor.startLine;
      return createdAtValue(a) - createdAtValue(b);
    });
}

/** 同一起点 Glyph 的并集范围；无对应批注时退化为单行 [line, line] */
export function unionStartLineRange<T extends Pick<ReviewComment, 'anchor'>>(
  comments: readonly T[],
  line: number,
): LineRange {
  const startLine = Number.isFinite(line) ? Math.floor(line) : 1;
  let found = false;
  let minStart = startLine;
  let maxEnd = startLine;
  for (const comment of comments) {
    if (!isCodeAnchor(comment.anchor)) continue;
    if (comment.anchor.startLine !== startLine) continue;
    found = true;
    minStart = Math.min(minStart, comment.anchor.startLine);
    maxEnd = Math.max(maxEnd, comment.anchor.endLine);
  }
  return found ? { startLine: minStart, endLine: Math.max(maxEnd, minStart) } : { startLine, endLine: startLine };
}

