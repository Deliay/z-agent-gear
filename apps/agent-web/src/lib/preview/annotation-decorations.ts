import type { LineRange, ReviewComment } from './types';
import { clampCodeAnchorRange, clampLineRange } from './annotation-range';

/**
 * 装饰聚合纯逻辑（提案 §5.4）：输出与 Monaco `IModelDeltaDecoration` 同构的普通对象，
 * 便于单测且组件不重复规则。
 */
export interface DecorationRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export interface DecorationOptions {
  [key: string]: unknown;
  isWholeLine?: boolean;
  className?: string;
  linesDecorationsClassName?: string;
  glyphMarginClassName?: string;
  /** 仅包含条数的安全提示（不写入批注正文） */
  glyphMarginHoverMessage?: { value: string };
}

export interface DecorationSpec {
  range: DecorationRange;
  options: DecorationOptions;
}

function wholeLineRange(startLine: number, endLine: number): DecorationRange {
  return {
    startLineNumber: startLine,
    startColumn: 1,
    endLineNumber: endLine,
    endColumn: 1,
  };
}

function isCodeAnchorComment(comment: ReviewComment): comment is ReviewComment & {
  anchor: Extract<ReviewComment['anchor'], { kind: 'code' }>;
} {
  return comment.anchor.kind === 'code';
}

function clampPositive(line: number, lineCount?: number): number {
  const value = Math.max(1, Math.floor(Number.isFinite(line) ? line : 1));
  if (lineCount === undefined) return value;
  return Math.min(value, Math.max(1, Math.floor(lineCount)));
}

/**
 * 按行聚合批注覆盖状态：Map<line, { count, active }>。
 * `count` 为覆盖该行的批注条数；`active` 仅当该行属于激活批注自身范围时为 true。
 */
export function aggregateCommentLines(
  comments: readonly ReviewComment[],
  activeCommentId: string | null = null,
  lineCount?: number,
): Map<number, { count: number; active: boolean }> {
  const lineMap = new Map<number, { count: number; active: boolean }>();
  for (const comment of comments) {
    if (!isCodeAnchorComment(comment)) continue;
    const clamped = clampCodeAnchorRange(comment.anchor, lineCount);
    if (!clamped) continue;
    const isActive = activeCommentId !== null && comment.id === activeCommentId;
    for (let line = clamped.startLine; line <= clamped.endLine; line += 1) {
      const current = lineMap.get(line);
      if (current) {
        current.count += 1;
        if (isActive) current.active = true;
      } else {
        lineMap.set(line, { count: 1, active: isActive });
      }
    }
  }
  return lineMap;
}

/** 同起点 Glyph 聚合：Map<startLine, { count, active }> */
export function aggregateGlyphs(
  comments: readonly ReviewComment[],
  activeCommentId: string | null = null,
  lineCount?: number,
): Map<number, { count: number; active: boolean }> {
  const glyphMap = new Map<number, { count: number; active: boolean }>();
  for (const comment of comments) {
    if (!isCodeAnchorComment(comment)) continue;
    const clamped = clampCodeAnchorRange(comment.anchor, lineCount);
    if (!clamped) continue;
    const start = clamped.startLine;
    const isActive = activeCommentId !== null && comment.id === activeCommentId;
    const current = glyphMap.get(start);
    if (current) {
      current.count += 1;
      if (isActive) current.active = true;
    } else {
      glyphMap.set(start, { count: 1, active: isActive });
    }
  }
  return glyphMap;
}

function mergeLineMapToDecorations(
  lineMap: Map<number, { count: number; active: boolean }>,
): DecorationSpec[] {
  const lines = [...lineMap.keys()].sort((a, b) => a - b);
  const decorations: DecorationSpec[] = [];
  let index = 0;
  while (index < lines.length) {
    const start = lines[index];
    const active = lineMap.get(start)?.active ?? false;
    let end = start;
    index += 1;
    while (index < lines.length) {
      const next = lines[index];
      const nextActive = lineMap.get(next)?.active ?? false;
      if (next === end + 1 && nextActive === active) {
        end = next;
        index += 1;
      } else {
        break;
      }
    }
    decorations.push({
      range: wholeLineRange(start, end),
      options: {
        isWholeLine: true,
        className: active ? 'zag-annotation-line zag-annotation-line-active' : 'zag-annotation-line',
      },
    });
  }
  return decorations;
}

/** 批注行背景装饰：连续同状态行合并，激活项仅作用于自身原始范围 */
export function buildCommentLineDecorations(
  comments: readonly ReviewComment[],
  activeCommentId: string | null = null,
  lineCount?: number,
): DecorationSpec[] {
  if (comments.length === 0) return [];
  return mergeLineMapToDecorations(aggregateCommentLines(comments, activeCommentId, lineCount));
}

/** Glyph 标记装饰：同起点多条批注合并为一个 Glyph */
export function buildCommentGlyphDecorations(
  comments: readonly ReviewComment[],
  activeCommentId: string | null = null,
  lineCount?: number,
): DecorationSpec[] {
  const glyphs = aggregateGlyphs(comments, activeCommentId, lineCount);
  return [...glyphs.entries()]
    .sort(([a], [b]) => a - b)
    .map(([line, { active, count }]) => ({
      range: wholeLineRange(line, line),
      options: {
        glyphMarginClassName: active
          ? 'zag-annotation-glyph zag-annotation-glyph-active'
          : 'zag-annotation-glyph',
        glyphMarginHoverMessage: { value: `${count} 条批注` },
      },
    }));
}

/** 选区装饰 */
export function buildSelectionDecorations(range: LineRange | null, lineCount?: number): DecorationSpec[] {
  if (!range) return [];
  const clamped = clampLineRange(range, lineCount ?? Math.max(range.startLine, range.endLine));
  if (clamped.startLine < 1 || clamped.endLine < 1) return [];
  return [{
    range: wholeLineRange(clamped.startLine, clamped.endLine),
    options: {
      isWholeLine: true,
      className: 'zag-annotation-selection',
      linesDecorationsClassName: 'zag-annotation-selection-gutter',
    },
  }];
}

/** 悬停「+」Glyph 装饰（单条） */
export function buildHoverDecorations(line: number | null, lineCount?: number): DecorationSpec[] {
  if (line === null || !Number.isFinite(line) || line < 1) return [];
  const clamped = clampPositive(line, lineCount);
  return [{
    range: wholeLineRange(clamped, clamped),
    options: { glyphMarginClassName: 'zag-annotation-add-glyph' },
  }];
}

/** 焦点定位装饰（独立 collection，不与批注集合互覆盖） */
export function buildFocusDecorations(line: number | null, stage: 'highlight' | 'marker', lineCount?: number): DecorationSpec[] {
  if (line === null || !Number.isFinite(line) || line < 1) return [];
  const clamped = clampPositive(line, lineCount);
  return [{
    range: wholeLineRange(clamped, clamped),
    options: {
      isWholeLine: true,
      className: stage === 'highlight' ? 'zag-focus-highlight' : 'zag-focus-marker',
    },
  }];
}
