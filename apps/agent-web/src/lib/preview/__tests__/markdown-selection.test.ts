// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import {
  buildRangeFromOffsets,
  buildRenderedIndex,
  isMarkdownAnchorValid,
  resolveMarkdownSelection,
  selectionInsideContainer,
} from '../markdown-selection';
import { buildLineOffsets } from '../markdown-sourcepos';

function makeRange(startNode: Node, startOffset: number, endNode: Node, endOffset: number): Range {
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

function mount(html: string): HTMLElement {
  document.body.innerHTML = `<div data-testid="container">${html}</div>`;
  return document.querySelector('[data-testid="container"]') as HTMLElement;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('markdown-selection（T-MAP1~12）', () => {
  it('T-MAP1 段落内局部选区 → dom-exact 且 slice===text', () => {
    const source = '# Title\n\nHello **world**\n';
    const container = mount('<p data-sourcepos="3:1-3:16">Hello <strong data-sourcepos="3:7-3:16">world</strong></p>');
    const strongText = container.querySelector('strong')!.firstChild as Text;
    const range = makeRange(strongText, 0, strongText, 5);
    const result = resolveMarkdownSelection({ range, container, source });
    expect(result?.level).toBe('dom-exact');
    expect(result?.anchor).toMatchObject({ kind: 'markdown', text: 'world', startOffset: 17, endOffset: 22 });
    expect(source.slice(result!.anchor.startOffset, result!.anchor.endOffset)).toBe(result!.anchor.text);
  });

  it('T-MAP2 跨行内加粗/链接/行内代码不扩展到整段', () => {
    const source = '前 **粗体** 与 [链接](https://x.test) 及 `code` 后\n';
    const container = mount(
      '<p data-sourcepos="1:1-1:44">前 <strong data-sourcepos="1:3-1:11">粗体</strong> 与 <a data-sourcepos="1:12-1:32">链接</a> 及 <code data-sourcepos="1:35-1:41">code</code> 后</p>',
    );
    const p = container.querySelector('p')!;
    const first = p.firstChild as Text;
    const code = container.querySelector('code')!.firstChild as Text;
    const range = makeRange(first, 0, code, 4);
    const result = resolveMarkdownSelection({ range, container, source });
    expect(result?.level).toBe('dom-exact');
    expect(result!.anchor.text).toBe(source.slice(result!.anchor.startOffset, result!.anchor.endOffset));
    expect(result!.anchor.text).not.toContain('后');
  });

  it('T-MAP3 跨块选区取首尾 min/max', () => {
    const source = '# Title\n\nHello\n\n- item\n';
    const container = mount(
      '<p data-sourcepos="3:1-3:6">Hello</p><ul data-sourcepos="5:1-5:7"><li data-sourcepos="5:1-5:7">item</li></ul>',
    );
    const hello = container.querySelector('p')!.firstChild as Text;
    const item = container.querySelector('li')!.firstChild as Text;
    const range = makeRange(hello, 0, item, 4);
    const result = resolveMarkdownSelection({ range, container, source });
    expect(result).not.toBeNull();
    expect(result!.anchor.startOffset).toBeLessThan(result!.anchor.endOffset);
    expect(result!.anchor.text).toBe(source.slice(result!.anchor.startOffset, result!.anchor.endOffset));
  });

  it('T-MAP4 反向选区归一为 min/max，不产生负区间', () => {
    const source = 'Hello world\n';
    const container = mount('<p data-sourcepos="1:1-1:12">Hello world</p>');
    const text = container.querySelector('p')!.firstChild as Text;
    const forward = makeRange(text, 0, text, 5);
    const reversed = {
      startContainer: forward.endContainer,
      startOffset: 5,
      endContainer: forward.startContainer,
      endOffset: 0,
      commonAncestorContainer: forward.commonAncestorContainer,
      toString: () => 'Hello',
    } as unknown as Range;
    const result = resolveMarkdownSelection({ range: reversed, container, source });
    expect(result?.anchor).toMatchObject({ startOffset: 0, endOffset: 5, text: 'Hello' });
  });

  it('T-MAP5 块内重复文本仍命中正确位置（DOM 索引）', () => {
    const source = 'foo foo\n';
    const container = mount('<p data-sourcepos="1:1-1:8">foo foo</p>');
    const text = container.querySelector('p')!.firstChild as Text;
    const range = makeRange(text, 4, text, 7);
    const result = resolveMarkdownSelection({ range, container, source });
    expect(result?.level).toBe('dom-exact');
    expect(result?.anchor).toMatchObject({ startOffset: 4, endOffset: 7, text: 'foo' });
  });

  it('T-MAP6 DOM 索引失败时唯一字符串检索降级为 search', () => {
    const source = 'foo\n';
    const container = mount('<p data-sourcepos="1:1-1:4">xfoo</p>');
    const text = container.querySelector('p')!.firstChild as Text;
    const range = makeRange(text, 1, text, 4);
    const result = resolveMarkdownSelection({ range, container, source });
    expect(result?.level).toBe('search');
    expect(result?.anchor).toMatchObject({ startOffset: 0, endOffset: 3, text: 'foo' });
  });

  it('T-MAP7 字符串多次出现保守降级为 block', () => {
    const source = 'foo foo\n';
    const container = mount('<p data-sourcepos="1:1-1:8">xfoo</p>');
    const text = container.querySelector('p')!.firstChild as Text;
    const range = makeRange(text, 1, text, 4);
    const result = resolveMarkdownSelection({ range, container, source });
    expect(result?.level).toBe('block');
    expect(result?.anchor).toMatchObject({ startOffset: 0, endOffset: 7, text: 'foo foo' });
  });

  it('T-MAP8 围栏代码块可解析出块区间并可提交', () => {
    const source = '```ts\nconst a = 1;\n```\n';
    const container = mount('<pre data-sourcepos="1:1-3:4"><code>const a = 1;</code></pre>');
    const text = container.querySelector('code')!.firstChild as Text;
    const range = makeRange(text, 0, text, 12);
    const result = resolveMarkdownSelection({ range, container, source });
    expect(result).not.toBeNull();
    expect(result!.anchor.text).toBe(source.slice(result!.anchor.startOffset, result!.anchor.endOffset));
    expect(['dom-exact', 'search', 'block']).toContain(result!.level);

    // 无语言围栏同样可映射
    const plainSource = '```\nplain\n```\n';
    const plain = mount('<pre data-sourcepos="1:1-3:4"><code>plain</code></pre>');
    const plainText = plain.querySelector('code')!.firstChild as Text;
    const plainResult = resolveMarkdownSelection({
      range: makeRange(plainText, 0, plainText, 5),
      container: plain,
      source: plainSource,
    });
    expect(plainResult).not.toBeNull();
  });

  it('T-MAP9 纯空白 / 空选区返回 null', () => {
    const source = 'Hello world\n';
    const container = mount('<p data-sourcepos="1:1-1:12">Hello world</p>');
    const text = container.querySelector('p')!.firstChild as Text;
    expect(resolveMarkdownSelection({ range: makeRange(text, 5, text, 6), container, source })).toBeNull();
    expect(resolveMarkdownSelection({ range: makeRange(text, 0, text, 0), container, source })).toBeNull();
  });

  it('T-MAP10 容器外选区判定为 false', () => {
    document.body.innerHTML = '<div data-testid="container"><p data-sourcepos="1:1-1:6">Hello</p></div><p id="outside">outside</p>';
    const container = document.querySelector('[data-testid="container"]') as HTMLElement;
    const outside = document.querySelector('#outside')!.firstChild as Text;
    const range = makeRange(outside, 0, outside, 7);
    expect(selectionInsideContainer(range, container)).toBe(false);
    expect(resolveMarkdownSelection({ range, container, source: 'Hello\n' })).toBeNull();
  });

  it('T-MAP11 锚点有效性校验：越界/负区间/slice 不一致', () => {
    const source = 'Hello world';
    expect(isMarkdownAnchorValid({ kind: 'markdown', text: 'Hello', startOffset: 0, endOffset: 5 }, source)).toBe(true);
    expect(isMarkdownAnchorValid({ kind: 'markdown', text: 'Hello', startOffset: -1, endOffset: 5 }, source)).toBe(false);
    expect(isMarkdownAnchorValid({ kind: 'markdown', text: 'Hello', startOffset: 0, endOffset: 100 }, source)).toBe(false);
    expect(isMarkdownAnchorValid({ kind: 'markdown', text: 'Hello', startOffset: 2, endOffset: 1 }, source)).toBe(false);
    expect(isMarkdownAnchorValid({ kind: 'markdown', text: 'World', startOffset: 0, endOffset: 5 }, source)).toBe(false);
    expect(isMarkdownAnchorValid({ kind: 'code', filePath: 'a', startLine: 1, endLine: 1 } as never, source)).toBe(false);
  });

  it('T-MAP12 buildRangeFromOffsets 往返解析回同一区间', () => {
    const source = 'Hello world\n';
    const container = mount('<p data-sourcepos="1:1-1:12">Hello world</p>');
    const range = buildRangeFromOffsets(container, source, buildLineOffsets(source), 0, 5);
    expect(range).not.toBeNull();
    expect(range!.toString()).toBe('Hello');
    const resolved = resolveMarkdownSelection({ range: range!, container, source });
    expect(resolved?.level).toBe('dom-exact');
    expect(resolved?.anchor).toMatchObject({ startOffset: 0, endOffset: 5, text: 'Hello' });
  });

  it('buildRenderedIndex 对齐渲染文本与源文偏移（跳过行内标记）', () => {
    const container = mount('<p data-sourcepos="1:1-1:16">Hello <strong>world</strong></p>');
    const p = container.querySelector('p')!;
    const index = buildRenderedIndex(p, 'Hello **world**');
    expect(index.exact).toBe(true);
    expect(index.renderedText).toBe('Hello world');
    expect(index.renderedOffsetToSource(0, 'start')).toBe(0);
    expect(index.renderedOffsetToSource(5, 'end')).toBe(5);
    expect(index.renderedOffsetToSource(6, 'start')).toBe(8);
  });
});
