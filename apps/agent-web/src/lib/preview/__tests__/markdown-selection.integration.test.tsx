// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: '<svg data-testid="mermaid-svg"><text>diagram</text></svg>' })),
  },
}));

import MarkdownContent from '../../../components/session/MarkdownContent';
import { buildRangeFromOffsets, resolveMarkdownSelection } from '../markdown-selection';
import { buildLineOffsets } from '../markdown-sourcepos';

afterEach(() => cleanup());

function isSkippedChrome(el: Element): boolean {
  let current: Element | null = el;
  while (current) {
    if (['SCRIPT', 'STYLE', 'BUTTON', 'SVG'].includes(current.tagName)) return true;
    const testId = current.getAttribute('data-testid');
    if (testId === 'code-block-language' || testId === 'mermaid-zoom-value') return true;
    current = current.parentElement;
  }
  return false;
}

function visibleTextNodes(root: Element): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, 4);
  let current = walker.nextNode();
  while (current) {
    const text = current as Text;
    if (text.parentElement && !isSkippedChrome(text.parentElement)) nodes.push(text);
    current = walker.nextNode();
  }
  return nodes;
}

function rangeForText(root: Element, target: string): Range {
  const nodes = visibleTextNodes(root);
  const full = nodes.map((node) => node.data).join('');
  const index = full.indexOf(target);
  expect(index).toBeGreaterThanOrEqual(0);
  const endIndex = index + target.length;
  let cursor = 0;
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;
  for (const node of nodes) {
    const next = cursor + node.data.length;
    if (!startNode && index < next) {
      startNode = node;
      startOffset = index - cursor;
    }
    if (startNode && endIndex <= next) {
      endNode = node;
      endOffset = endIndex - cursor;
      break;
    }
    cursor = next;
  }
  expect(startNode).not.toBeNull();
  expect(endNode).not.toBeNull();
  const range = document.createRange();
  range.setStart(startNode!, startOffset);
  range.setEnd(endNode!, endOffset);
  return range;
}

function renderMarkdown(source: string): HTMLElement {
  const { container } = render(
    <div data-testid="host">
      <MarkdownContent content={source} annotate />
    </div>,
  );
  return container.querySelector('[data-testid="host"]') as HTMLElement;
}

describe('markdown-selection · 真实 MarkdownContent/CodeBlock DOM 映射（T-MAP8）', () => {
  it('有语言围栏代码块：跳过语言标签等 chrome 文本，选区精确映射 comment', () => {
    const source = '```python\n# comment\nx = 1\n```\n';
    const host = renderMarkdown(source);
    const block = host.querySelector('[data-testid="code-block"]');
    expect(block).toBeTruthy();
    const range = rangeForText(host, 'comment');
    const result = resolveMarkdownSelection({ range, container: host, source });
    expect(result?.level).toBe('dom-exact');
    expect(result?.anchor.text).toBe('comment');
    expect(result?.anchor.startOffset).toBe(source.indexOf('comment'));
    expect(result?.anchor.endOffset).toBe(source.indexOf('comment') + 'comment'.length);
    expect(source.slice(result!.anchor.startOffset, result!.anchor.endOffset)).toBe('comment');
  });

  it('无语言围栏代码块：不被 text 标签偏移，选区精确映射', () => {
    const source = '```\nplain comment here\n```\n';
    const host = renderMarkdown(source);
    expect(host.querySelector('[data-testid="code-block-language"]')?.textContent).toBe('text');
    const range = rangeForText(host, 'comment');
    const result = resolveMarkdownSelection({ range, container: host, source });
    expect(result?.level).toBe('dom-exact');
    expect(result?.anchor.text).toBe('comment');
    expect(source.slice(result!.anchor.startOffset, result!.anchor.endOffset)).toBe('comment');
  });

  it('mermaid 源码块：chrome/图形文本不影响源码选区精确映射', async () => {
    const source = '```mermaid\ngraph TD\nA-->B\n```\n';
    const host = renderMarkdown(source);
    await waitFor(() => expect(host.querySelector('[data-testid="mermaid-block"]')).toBeTruthy());
    fireEvent.click(host.querySelector('button[aria-label="查看源码"]')!);
    await waitFor(() => expect(host.querySelector('pre')?.textContent).toContain('A-->B'));
    const range = rangeForText(host, 'A-->B');
    const result = resolveMarkdownSelection({ range, container: host, source });
    expect(result?.level).toBe('dom-exact');
    expect(result?.anchor.text).toBe('A-->B');
    expect(result?.anchor.startOffset).toBe(source.indexOf('A-->B'));
    expect(result?.anchor.endOffset).toBe(source.indexOf('A-->B') + 'A-->B'.length);
    expect(source.slice(result!.anchor.startOffset, result!.anchor.endOffset)).toBe('A-->B');
  });
});

describe('markdown-selection · 真实 MarkdownContent 降级块映射（search/block）', () => {
  it.each([
    { name: 'snake_case', source: 'use foo_bar in code\n', target: 'foo_bar' },
    { name: '字面量星号', source: 'a * b * c\n', target: 'a * b' },
    { name: 'GFM 表格单元格', source: '| 名称 | 值 |\n| --- | --- |\n| foo | bar |\n', target: 'foo' },
  ])('$name：合法 search/block 锚点可构建高亮/定位 Range', ({ source, target }) => {
    const host = renderMarkdown(source);
    const range = rangeForText(host, target);
    const result = resolveMarkdownSelection({ range, container: host, source });
    expect(result).not.toBeNull();
    expect(source.slice(result!.anchor.startOffset, result!.anchor.endOffset)).toBe(result!.anchor.text);
    const restored = buildRangeFromOffsets(
      host,
      source,
      buildLineOffsets(source),
      result!.anchor.startOffset,
      result!.anchor.endOffset,
    );
    expect(restored).not.toBeNull();
    expect(restored!.collapsed).toBe(false);
    expect(restored!.toString().trim().length).toBeGreaterThan(0);
  });
});
