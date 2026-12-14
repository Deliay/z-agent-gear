import { describe, expect, it } from 'vitest';
import type { ReviewComment } from '../types';
import {
  aggregateCommentLines,
  aggregateGlyphs,
  buildCommentGlyphDecorations,
  buildCommentLineDecorations,
  buildFocusDecorations,
  buildHoverDecorations,
  buildSelectionDecorations,
} from '../annotation-decorations';

function comment(id: string, startLine: number, endLine: number): ReviewComment {
  return {
    id,
    anchor: { kind: 'code', filePath: 'src/a.ts', startLine, endLine },
    body: id,
    createdAt: '2026-12-14T00:00:00Z',
  };
}

describe('annotation-decorations (T-MIA6)', () => {
  it('空批注零装饰', () => {
    expect(buildCommentLineDecorations([], null)).toEqual([]);
    expect(buildCommentGlyphDecorations([], null)).toEqual([]);
  });

  it('按行聚合，连续同状态行合并', () => {
    const comments = [comment('a', 2, 4), comment('b', 6, 6), comment('c', 7, 8)];
    const lines = aggregateCommentLines(comments, null);
    expect(lines.get(2)).toEqual({ count: 1, active: false });
    expect(lines.get(4)?.count).toBe(1);
    expect(lines.get(5)).toBeUndefined();
    const decorations = buildCommentLineDecorations(comments, null);
    expect(decorations.map((item) => [item.range.startLineNumber, item.range.endLineNumber])).toEqual([
      [2, 4],
      [6, 8],
    ]);
    expect(decorations[0].options.className).toBe('zag-annotation-line');
    expect(decorations[0].options.isWholeLine).toBe(true);
  });

  it('激活项只作用于自身原始范围，不覆盖同起点其他批注', () => {
    const comments = [comment('active', 5, 7), comment('other', 5, 12)];
    const lines = aggregateCommentLines(comments, 'active');
    expect(lines.get(5)).toEqual({ count: 2, active: true });
    expect(lines.get(7)).toEqual({ count: 2, active: true });
    expect(lines.get(8)).toEqual({ count: 1, active: false });
    expect(lines.get(12)).toEqual({ count: 1, active: false });
    const decorations = buildCommentLineDecorations(comments, 'active');
    expect(decorations.some((item) => String(item.options.className).includes('zag-annotation-line-active'))).toBe(true);
    const activeDecoration = decorations.find((item) => String(item.options.className).includes('active'));
    expect([activeDecoration?.range.startLineNumber, activeDecoration?.range.endLineNumber]).toEqual([5, 7]);
    const plainDecoration = decorations.find((item) => item.options.className === 'zag-annotation-line');
    expect([plainDecoration?.range.startLineNumber, plainDecoration?.range.endLineNumber]).toEqual([8, 12]);
  });

  it('同起点多条批注合并为一个 Glyph 并计条数', () => {
    const comments = [comment('a', 3, 3), comment('b', 3, 6), comment('c', 8, 8)];
    const glyphs = aggregateGlyphs(comments, null);
    expect(glyphs.get(3)).toEqual({ count: 2, active: false });
    expect(glyphs.get(8)).toEqual({ count: 1, active: false });
    const decorations = buildCommentGlyphDecorations(comments, 'b');
    expect(decorations).toHaveLength(2);
    expect(decorations[0].options.glyphMarginClassName).toContain('zag-annotation-glyph');
    expect(decorations[0].options.glyphMarginClassName).toContain('zag-annotation-glyph-active');
    expect(decorations[1].options.glyphMarginClassName).toBe('zag-annotation-glyph');
    expect(decorations[0].options.glyphMarginHoverMessage).toEqual({ value: '2 条批注' });
    expect(decorations[1].options.glyphMarginHoverMessage).toEqual({ value: '1 条批注' });
    expect(decorations[0].options).not.toHaveProperty('hoverMessage');
  });

  it('完全越界锚点不生成行/Glyph 装饰（不会被钳制到最后一行）；部分相交锚点收敛到合法范围', () => {
    const outOfBounds = [comment('ghost', 12, 12)];
    expect(aggregateCommentLines(outOfBounds, null, 2).size).toBe(0);
    expect(aggregateGlyphs(outOfBounds, null, 2).size).toBe(0);
    expect(buildCommentLineDecorations(outOfBounds, null, 2)).toEqual([]);
    expect(buildCommentGlyphDecorations(outOfBounds, null, 2)).toEqual([]);

    const partial = [comment('tail', 2, 12), comment('head', -2, 1)];
    expect([...aggregateCommentLines(partial, null, 2).entries()]).toEqual([
      [2, { count: 1, active: false }],
      [1, { count: 1, active: false }],
    ]);
    expect([...aggregateGlyphs(partial, null, 2).entries()]).toEqual([
      [2, { count: 1, active: false }],
      [1, { count: 1, active: false }],
    ]);
    expect(buildCommentGlyphDecorations(partial, null, 2).map((item) => item.range.startLineNumber)).toEqual([1, 2]);
  });

  it('选区 / 悬停 / 焦点独立装饰形状正确', () => {
    const selection = buildSelectionDecorations({ startLine: 2, endLine: 4 }, 10);
    expect(selection[0].range).toEqual({ startLineNumber: 2, startColumn: 1, endLineNumber: 4, endColumn: 1 });
    expect(selection[0].options.className).toBe('zag-annotation-selection');
    expect(buildSelectionDecorations(null)).toEqual([]);
    expect(buildHoverDecorations(3, 10)[0].options.glyphMarginClassName).toBe('zag-annotation-add-glyph');
    expect(buildHoverDecorations(null)).toEqual([]);
    expect(buildFocusDecorations(4, 'highlight', 10)[0].options.className).toBe('zag-focus-highlight');
    expect(buildFocusDecorations(4, 'marker', 10)[0].options.className).toBe('zag-focus-marker');
  });
});
