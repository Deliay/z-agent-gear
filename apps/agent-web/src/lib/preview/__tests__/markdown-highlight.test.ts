// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearInstance,
  destroyInstance,
  HIGHLIGHT_NAME_LIST,
  isHighlightSupported,
  registerInstance,
  setLocate,
  setPending,
  syncComments,
} from '../markdown-highlight';

class FakeHighlight {
  ranges = new Set<Range>();
  constructor(...ranges: Range[]) {
    for (const range of ranges) this.ranges.add(range);
  }
  add(range: Range): this {
    this.ranges.add(range);
    return this;
  }
  delete(range: Range): boolean {
    return this.ranges.delete(range);
  }
  has(range: Range): boolean {
    return this.ranges.has(range);
  }
}

function setupCssHighlights(): Map<string, FakeHighlight> {
  const registry = new Map<string, FakeHighlight>();
  (globalThis as unknown as { CSS: unknown }).CSS = { highlights: registry };
  (globalThis as unknown as { Highlight: unknown }).Highlight = FakeHighlight;
  return registry;
}

function makeRange() {
  const text = document.createTextNode('hello world');
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, 5);
  return range;
}

beforeEach(() => {
  document.body.innerHTML = '<p>hello world</p>';
  setupCssHighlights();
});

afterEach(() => {
  destroyInstance('i1');
  destroyInstance('i2');
  delete (globalThis as unknown as { CSS?: unknown }).CSS;
  delete (globalThis as unknown as { Highlight?: unknown }).Highlight;
});

describe('markdown-highlight（T-HL1~7）', () => {
  it('T-HL1 两个实例各自 comment/pending：仅 3 个固定名称且互不覆盖', () => {
    const registry = setupCssHighlights();
    registerInstance('i1');
    registerInstance('i2');
    const r1 = makeRange();
    const r2 = makeRange();
    const r3 = makeRange();
    setPending('i1', r1);
    setPending('i2', r2);
    syncComments('i1', [{ id: 'c1', range: r3 }]);
    expect(Array.from(registry.keys()).sort()).toEqual([...HIGHLIGHT_NAME_LIST].sort());
    expect(registry.get('zag-md-pending')!.has(r1)).toBe(true);
    expect(registry.get('zag-md-pending')!.has(r2)).toBe(true);
    expect(registry.get('zag-md-comment')!.has(r3)).toBe(true);
  });

  it('T-HL2 增量对账：新增/删除/替换只改动对应 Range 且复用 Highlight 实例', () => {
    const registry = setupCssHighlights();
    registerInstance('i1');
    const highlight = registry.get('zag-md-comment')!;
    const r1 = makeRange();
    const r2 = makeRange();
    syncComments('i1', [{ id: 'c1', range: r1 }]);
    expect(highlight.has(r1)).toBe(true);
    syncComments('i1', [{ id: 'c1', range: r1 }, { id: 'c2', range: r2 }]);
    expect(highlight.has(r1)).toBe(true);
    expect(highlight.has(r2)).toBe(true);
    const r2b = makeRange();
    syncComments('i1', [{ id: 'c1', range: r1 }, { id: 'c2', range: r2b }]);
    expect(highlight.has(r2)).toBe(false);
    expect(highlight.has(r2b)).toBe(true);
    syncComments('i1', [{ id: 'c2', range: r2b }]);
    expect(highlight.has(r1)).toBe(false);
    expect(registry.get('zag-md-comment')).toBe(highlight);
  });

  it('T-HL3 卸载/内容变更只清本实例，他实例仍在', () => {
    const registry = setupCssHighlights();
    registerInstance('i1');
    registerInstance('i2');
    const r1 = makeRange();
    const r2 = makeRange();
    syncComments('i1', [{ id: 'c1', range: r1 }]);
    syncComments('i2', [{ id: 'c2', range: r2 }]);
    clearInstance('i1');
    expect(registry.get('zag-md-comment')!.has(r1)).toBe(false);
    expect(registry.get('zag-md-comment')!.has(r2)).toBe(true);
    destroyInstance('i2');
    expect(registry.get('zag-md-comment')!.has(r2)).toBe(false);
  });

  it('T-HL4 能力缺失：不抛错且 capacity 查询为 false', () => {
    delete (globalThis as unknown as { CSS?: unknown }).CSS;
    expect(isHighlightSupported()).toBe(false);
    registerInstance('i1');
    expect(() => {
      setPending('i1', makeRange());
      syncComments('i1', [{ id: 'c1', range: makeRange() }]);
      setLocate('i1', makeRange());
      clearInstance('i1');
    }).not.toThrow();
  });

  it('T-HL5 pending 生命周期至多一条，提交/取消移除', () => {
    const registry = setupCssHighlights();
    registerInstance('i1');
    const r1 = makeRange();
    const r2 = makeRange();
    setPending('i1', r1);
    setPending('i1', r2);
    expect(registry.get('zag-md-pending')!.has(r1)).toBe(false);
    expect(registry.get('zag-md-pending')!.has(r2)).toBe(true);
    setPending('i1', null);
    expect(registry.get('zag-md-pending')!.ranges.size).toBe(0);
  });

  it('T-HL6 locate 至多一条且 2s 自动移除', () => {
    vi.useFakeTimers();
    try {
      const registry = setupCssHighlights();
      registerInstance('i1');
      const r1 = makeRange();
      setLocate('i1', r1);
      expect(registry.get('zag-md-locate')!.has(r1)).toBe(true);
      vi.advanceTimersByTime(1999);
      expect(registry.get('zag-md-locate')!.has(r1)).toBe(true);
      vi.advanceTimersByTime(1);
      expect(registry.get('zag-md-locate')!.has(r1)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-HL7 空 Range 被跳过且不抛错', () => {
    const registry = setupCssHighlights();
    registerInstance('i1');
    const collapsed = document.createRange();
    const text = document.querySelector('p')!.firstChild as Text;
    collapsed.setStart(text, 0);
    collapsed.setEnd(text, 0);
    expect(() => syncComments('i1', [{ id: 'empty', range: collapsed }])).not.toThrow();
    expect(registry.get('zag-md-comment')!.ranges.size).toBe(0);
  });
});
