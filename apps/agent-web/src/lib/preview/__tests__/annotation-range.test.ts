import { describe, expect, it } from 'vitest';
import type { ReviewComment } from '../types';
import {
  clampLineRange,
  normalizeLineRange,
  rangesIntersect,
  sortIntersectingComments,
  unionStartLineRange,
} from '../annotation-range';

function makeComment(
  id: string,
  startLine: number,
  endLine: number,
  createdAt = '2026-12-14T00:00:00Z',
): ReviewComment {
  return {
    id,
    anchor: { kind: 'code', filePath: 'src/a.ts', startLine, endLine },
    body: id,
    createdAt,
  };
}

describe('annotation-range (T-MIA1)', () => {
  it('正反方向归一化', () => {
    expect(normalizeLineRange(12, 12)).toEqual({ startLine: 12, endLine: 12 });
    expect(normalizeLineRange(3, 9)).toEqual({ startLine: 3, endLine: 9 });
    expect(normalizeLineRange(9, 3)).toEqual({ startLine: 3, endLine: 9 });
  });

  it('按 lineCount clamp 且保持顺序', () => {
    expect(clampLineRange({ startLine: 0, endLine: 20 }, 10)).toEqual({ startLine: 1, endLine: 10 });
    expect(clampLineRange({ startLine: -5, endLine: -2 }, 10)).toEqual({ startLine: 1, endLine: 1 });
    expect(clampLineRange({ startLine: 18, endLine: 12 }, 10)).toEqual({ startLine: 10, endLine: 10 });
  });

  it('相交边界：端点相交/包含/不相交', () => {
    const target = { startLine: 10, endLine: 20 };
    expect(rangesIntersect(target, { startLine: 20, endLine: 25 })).toBe(true);
    expect(rangesIntersect(target, { startLine: 5, endLine: 10 })).toBe(true);
    expect(rangesIntersect(target, { startLine: 1, endLine: 50 })).toBe(true);
    expect(rangesIntersect(target, { startLine: 12, endLine: 14 })).toBe(true);
    expect(rangesIntersect(target, { startLine: 21, endLine: 30 })).toBe(false);
    expect(rangesIntersect(target, { startLine: 1, endLine: 9 })).toBe(false);
  });

  it('相交过滤 + 起始行升序 + 同起点按 createdAt 升序稳定排序', () => {
    const comments = [
      makeComment('late', 12, 14, '2026-12-14T02:00:00Z'),
      makeComment('same-start', 12, 12, '2026-12-14T01:00:00Z'),
      makeComment('disjoint', 30, 31),
      makeComment('earlier', 8, 10, '2026-12-14T03:00:00Z'),
      makeComment('same-start-2', 12, 12, '2026-12-14T00:00:00Z'),
    ];
    const result = sortIntersectingComments(comments, { startLine: 10, endLine: 13 });
    expect(result.map((item) => item.id)).toEqual(['earlier', 'same-start-2', 'same-start', 'late']);
  });

  it('同起点 Glyph 并集；无批注退化为单行', () => {
    const comments = [
      makeComment('a', 5, 8),
      makeComment('b', 5, 12),
      makeComment('other', 7, 20),
    ];
    expect(unionStartLineRange(comments, 5)).toEqual({ startLine: 5, endLine: 12 });
    expect(unionStartLineRange(comments, 99)).toEqual({ startLine: 99, endLine: 99 });
  });
});
