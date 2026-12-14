// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
vi.mock('../../MarkdownContent', () => ({
  default: ({ content, annotate }: { content: string; annotate?: boolean }) => {
    const lines = content.split('\n');
    const boldIndex = lines.findIndex((line) => line.includes('**'));
    if (boldIndex >= 0) {
      const line = lines[boldIndex];
      const start = line.indexOf('**');
      const closing = line.lastIndexOf('**');
      const before = line.slice(0, start);
      const word = line.slice(start + 2, closing);
      const lineNo = boldIndex + 1;
      const endCol = line.length + 1;
      return (
        <p data-sourcepos={annotate ? `${lineNo}:1-${lineNo}:${endCol}` : undefined}>
          {before}
          <strong data-sourcepos={annotate ? `${lineNo}:${start + 1}-${lineNo}:${endCol}` : undefined}>
            {word}
          </strong>
        </p>
      );
    }
    const tableStart = lines.findIndex((line) => line.trim().startsWith('|'));
    if (tableStart >= 0) {
      let tableEnd = tableStart;
      while (tableEnd + 1 < lines.length && lines[tableEnd + 1].trim().startsWith('|')) tableEnd += 1;
      const rows = lines.slice(tableStart, tableEnd + 1)
        .map((line, index) => ({ line, lineNo: tableStart + index + 1 }))
        .filter(({ line }) => !/^\s*\|?\s*:?-{2,}/.test(line));
      return (
        <table
          data-sourcepos={annotate ? `${tableStart + 1}:1-${tableEnd + 1}:${lines[tableEnd].length + 1}` : undefined}
        >
          <tbody>
            {rows.map(({ line, lineNo }) => (
              <tr key={lineNo}>
                {line.split('|').slice(1, -1).map((cell, cellIndex) => (
                  <td key={cellIndex}>{cell.trim()}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    return (
      <div>
        {lines.map((line, index) => (
          line.trim() === '' || line.startsWith('#') ? null : (
            <p key={index} data-sourcepos={annotate ? `${index + 1}:1-${index + 1}:${line.length + 1}` : undefined}>
              {line}
            </p>
          )
        ))}
      </div>
    );
  },
}));

import { MarkdownPreview } from '../MarkdownPreview';
import type { ReviewComment } from '../../../../lib/preview/types';

class FakeHighlight {
  ranges = new Set<Range>();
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

function clearCssHighlights(): void {
  delete (globalThis as unknown as { CSS?: unknown }).CSS;
  delete (globalThis as unknown as { Highlight?: unknown }).Highlight;
}

function selectNode(node: Node, start = 0, end?: number) {
  const length = node.nodeType === 3 ? (node as Text).data.length : (node.textContent ?? '').length;
  const stop = end ?? length;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, stop);
  const removeAllRanges = vi.fn();
  const selection = {
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: node,
    focusNode: node,
    getRangeAt: () => range,
    removeAllRanges,
    toString: () => range.toString(),
  };
  Object.defineProperty(window, 'getSelection', { value: vi.fn(() => selection), configurable: true });
  return { range, removeAllRanges };
}

function installCssThenRender(ui: React.ReactElement) {
  const registry = setupCssHighlights();
  const rendered = render(ui);
  return { registry, ...rendered };
}

const SOURCE = '# Title\n\nHello **world**\n';

beforeEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

afterEach(() => {
  cleanup();
  clearCssHighlights();
  vi.restoreAllMocks();
});

describe('MarkdownPreview · 预览模式（T-MDP1~10）', () => {
  it('T-MDP1 精确选区 → 弹层确认回传精确 Markdown 锚点与 AnnotationBatch', async () => {
    const onConfirm = vi.fn();
    render(<MarkdownPreview source={SOURCE} filePath="a.md" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByTestId('md-annotate-toggle'));

    const strongText = screen.getByTestId('md-content').querySelector('strong')!.firstChild!;
    selectNode(strongText, 0, 5);
    fireEvent.mouseUp(screen.getByTestId('md-content'));
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '重写这段' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));

    fireEvent.click(screen.getByTestId('md-confirm'));
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { source: 'markdown', filePath: 'a.md' },
        comments: [
          expect.objectContaining({
            anchor: { kind: 'markdown', text: 'world', startOffset: 17, endOffset: 22 },
            body: '重写这段',
          }),
        ],
      }),
    );
  });

  it('T-MDP2 容器外选区静默忽略，不弹层不提示', () => {
    const onUnmappable = vi.fn();
    render(<MarkdownPreview source={SOURCE} onConfirm={vi.fn()} onUnmappable={onUnmappable} />);
    fireEvent.click(screen.getByTestId('md-annotate-toggle'));
    const outside = document.createElement('div');
    outside.textContent = 'outside text';
    document.body.appendChild(outside);
    selectNode(outside.firstChild!);
    fireEvent.mouseUp(screen.getByTestId('md-content'));
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
    expect(onUnmappable).not.toHaveBeenCalled();
  });

  it('T-MDP3 容器内不可映射 → onUnmappable 提示且不产生批注', () => {
    const onUnmappable = vi.fn();
    render(<MarkdownPreview source={SOURCE} onConfirm={vi.fn()} onUnmappable={onUnmappable} />);
    fireEvent.click(screen.getByTestId('md-annotate-toggle'));
    const plain = document.createElement('span');
    plain.textContent = '无法映射文本';
    screen.getByTestId('md-content').appendChild(plain);
    selectNode(plain.firstChild!);
    fireEvent.mouseUp(screen.getByTestId('md-content'));
    expect(onUnmappable).toHaveBeenCalled();
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
  });

  it('T-MDP4/T-MDP5 新增批注注册 zag-md-comment 高亮且无 mark；删除/确认/卸载清理本实例', async () => {
    const { registry, unmount } = installCssThenRender(
      <MarkdownPreview source={SOURCE} onConfirm={vi.fn()} />,
    );
    fireEvent.click(screen.getByTestId('md-annotate-toggle'));
    const mdContent = screen.getByTestId('md-content');
    const strongText = mdContent.querySelector('strong')!.firstChild!;
    selectNode(strongText, 0, 5);
    fireEvent.mouseUp(mdContent);
    await screen.findByTestId('annotation-popup');
    await waitFor(() => expect(registry.get('zag-md-pending')!.ranges.size).toBe(1));

    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '批注一' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    await waitFor(() => expect(registry.get('zag-md-comment')!.ranges.size).toBe(1));
    expect(registry.get('zag-md-pending')!.ranges.size).toBe(0);
    expect(mdContent.querySelector('mark')).toBeNull();

    fireEvent.click(screen.getByTestId('annotation-remove'));
    await waitFor(() => expect(registry.get('zag-md-comment')!.ranges.size).toBe(0));

    // 再添加后确认回传清空
    selectNode(mdContent.querySelector('strong')!.firstChild!, 0, 5);
    fireEvent.mouseUp(mdContent);
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '批注二' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    await waitFor(() => expect(registry.get('zag-md-comment')!.ranges.size).toBe(1));
    fireEvent.click(screen.getByTestId('md-confirm'));
    await waitFor(() => expect(registry.get('zag-md-comment')!.ranges.size).toBe(0));

    // 卸载清理
    selectNode(mdContent.querySelector('strong')!.firstChild!, 0, 5);
    fireEvent.mouseUp(mdContent);
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '批注三' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    await waitFor(() => expect(registry.get('zag-md-comment')!.ranges.size).toBe(1));
    unmount();
    await waitFor(() => expect(registry.get('zag-md-comment')!.ranges.size).toBe(0));
  });

  it('T-MDP6 评审受控评论挂载即投影高亮，新增/删除同步', async () => {
    const comments: ReviewComment[] = [
      { id: 'c1', anchor: { kind: 'markdown', text: 'world', startOffset: 17, endOffset: 22 }, body: 'x', createdAt: '' },
    ];
    const { registry, rerender } = installCssThenRender(
      <MarkdownPreview source={SOURCE} mode="review" comments={comments} onAddComment={vi.fn()} />,
    );
    await waitFor(() => expect(registry.get('zag-md-comment')!.ranges.size).toBe(1));
    rerender(
      <MarkdownPreview source={SOURCE} mode="review" comments={[]} onAddComment={vi.fn()} />,
    );
    await waitFor(() => expect(registry.get('zag-md-comment')!.ranges.size).toBe(0));
  });

  it('T-MDP7 定位成功滚动 + zag-md-locate 高亮；失效回执 not-found', async () => {
    const onLocateResult = vi.fn();
    const { registry, rerender } = installCssThenRender(
      <MarkdownPreview
        source={SOURCE}
        filePath="a.md"
        mode="review"
        comments={[
          { id: 'c1', anchor: { kind: 'markdown', text: 'world', startOffset: 17, endOffset: 22 }, body: 'x', createdAt: '' },
        ]}
        activeCommentId="c1"
        onLocateResult={onLocateResult}
      />,
    );
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'located'));
    await waitFor(() => expect(registry.get('zag-md-locate')!.ranges.size).toBe(1));

    rerender(
      <MarkdownPreview
        source={SOURCE}
        filePath="a.md"
        mode="review"
        comments={[
          { id: 'c2', anchor: { kind: 'markdown', text: 'gone', startOffset: 17, endOffset: 22 }, body: 'x', createdAt: '' },
        ]}
        activeCommentId="c2"
        onLocateResult={onLocateResult}
      />,
    );
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c2', 'not-found'));
  });

  it('T-MDP8 高亮能力缺失：批注增删改提交仍可用', async () => {
    clearCssHighlights();
    const onConfirm = vi.fn();
    render(<MarkdownPreview source={SOURCE} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByTestId('md-annotate-toggle'));
    const mdContent = screen.getByTestId('md-content');
    selectNode(mdContent.querySelector('strong')!.firstChild!, 0, 5);
    fireEvent.mouseUp(mdContent);
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '仍可批注' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    expect(screen.getByTestId('annotation-item').textContent).toContain('仍可批注');
    fireEvent.click(screen.getByTestId('md-confirm'));
    expect(onConfirm).toHaveBeenCalled();
  });

  it('T-MDP9 预览态点击列表定位成功：滚动并注册 zag-md-locate，不调用受控 onLocateResult', async () => {
    const onLocateResult = vi.fn();
    const { registry } = installCssThenRender(
      <MarkdownPreview source={SOURCE} onConfirm={vi.fn()} onLocateResult={onLocateResult} />,
    );
    fireEvent.click(screen.getByTestId('md-annotate-toggle'));
    const mdContent = screen.getByTestId('md-content');
    selectNode(mdContent.querySelector('strong')!.firstChild!, 0, 5);
    fireEvent.mouseUp(mdContent);
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '定位测试' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    fireEvent.click(screen.getByTestId('annotation-locate'));
    await waitFor(() => expect(registry.get('zag-md-locate')!.ranges.size).toBe(1));
    expect(onLocateResult).not.toHaveBeenCalled();
  });

  it('T-MDP10 预览态定位失败显示「位置已变化」，内容变更后清理', async () => {
    const { rerender } = installCssThenRender(
      <MarkdownPreview source={SOURCE} onConfirm={vi.fn()} />,
    );
    fireEvent.click(screen.getByTestId('md-annotate-toggle'));
    const mdContent = screen.getByTestId('md-content');
    selectNode(mdContent.querySelector('strong')!.firstChild!, 0, 5);
    fireEvent.mouseUp(mdContent);
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '旧锚点' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));

    rerender(<MarkdownPreview source={'# Title\n\nHello **there**\n'} onConfirm={vi.fn()} />);
    // 重新进入批注模式
    if (screen.queryByTestId('md-confirm') === null) {
      fireEvent.click(screen.getByTestId('md-annotate-toggle'));
    }
    fireEvent.click(screen.getByTestId('annotation-locate'));
    await waitFor(() => expect(screen.getByTestId('annotation-locate-failed').textContent).toContain('位置已变化'));

    rerender(<MarkdownPreview source={'# Title\n\nHello **changed**\n'} onConfirm={vi.fn()} />);
    await waitFor(() => expect(screen.queryByTestId('annotation-locate-failed')).toBeNull());
  });

  it.each([
    {
      name: 'snake_case 搜索级锚点',
      source: 'use foo_bar in code\n',
      target: 'foo_bar',
      select: (host: HTMLElement) => {
        const text = host.querySelector('p')!.firstChild as Text;
        const start = text.data.indexOf('foo_bar');
        selectNode(text, start, start + 'foo_bar'.length);
      },
    },
    {
      name: '字面量符号搜索级锚点',
      source: 'a * b * c\n',
      target: 'a * b',
      select: (host: HTMLElement) => {
        const text = host.querySelector('p')!.firstChild as Text;
        selectNode(text, 0, 'a * b'.length);
      },
    },
    {
      name: 'GFM 表格单元格块级兜底锚点',
      source: '| 名称 | 值 |\n| --- | --- |\n| foo | bar |\n',
      target: 'foo',
      select: (host: HTMLElement) => {
        const cells = Array.from(host.querySelectorAll('td'));
        const target = cells.find((cell) => cell.textContent === 'foo')!;
        selectNode(target.firstChild!, 0, 3);
      },
    },
  ])('T-MAP 降级锚点：$name 添加→高亮→点击定位成功', async ({ source, select }) => {
    const { registry } = installCssThenRender(
      <MarkdownPreview source={source} onConfirm={vi.fn()} />,
    );
    fireEvent.click(screen.getByTestId('md-annotate-toggle'));
    const content = screen.getByTestId('md-content');
    select(content);
    fireEvent.mouseUp(content);
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '降级定位' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    await waitFor(() => expect(registry.get('zag-md-comment')!.ranges.size).toBe(1));
    expect(content.querySelector('mark')).toBeNull();

    fireEvent.click(screen.getByTestId('annotation-locate'));
    await waitFor(() => expect(registry.get('zag-md-locate')!.ranges.size).toBe(1));
    expect(screen.queryByTestId('annotation-locate-failed')).toBeNull();
  });

  it('预览模式不注入 sourcepos（annotate=false）', () => {
    render(<MarkdownPreview source={SOURCE} onConfirm={vi.fn()} />);
    expect(screen.getByTestId('md-content').querySelector('[data-sourcepos]')).toBeNull();
  });
});

describe('MarkdownPreview · 评审受控模式（T-RVDP24 回归）', () => {
  it('review 模式恒注入 sourcepos；无批注开关 / 确认回传 / 单文件总体意见；添加即上抛', async () => {
    const onAddComment = vi.fn();
    render(
      <MarkdownPreview
        source={SOURCE}
        filePath="a.md"
        mode="review"
        comments={[]}
        onAddComment={onAddComment}
      />,
    );
    expect(screen.getByTestId('md-content').querySelector('[data-sourcepos]')).not.toBeNull();
    expect(screen.queryByTestId('md-annotate-toggle')).toBeNull();
    expect(screen.queryByTestId('md-confirm')).toBeNull();
    expect(screen.queryByTestId('md-summary')).toBeNull();

    const strongText = screen.getByTestId('md-content').querySelector('strong')!.firstChild!;
    selectNode(strongText, 0, 5);
    fireEvent.mouseUp(screen.getByTestId('md-content'));
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '受控批注' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    expect(onAddComment).toHaveBeenCalledWith(
      expect.objectContaining({
        anchor: { kind: 'markdown', text: 'world', startOffset: 17, endOffset: 22 },
        body: '受控批注',
      }),
    );
    expect(screen.queryByTestId('annotation-list')).toBeNull();
  });

  it('editable=false 终态只读：选择不弹批注框', () => {
    render(
      <MarkdownPreview source={SOURCE} filePath="a.md" mode="review" editable={false} comments={[]} onAddComment={vi.fn()} />,
    );
    const strongText = screen.getByTestId('md-content').querySelector('strong')!.firstChild!;
    selectNode(strongText, 0, 5);
    fireEvent.mouseUp(screen.getByTestId('md-content'));
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
  });

  it('弹层取消后清理临时高亮并将焦点回落预览容器', async () => {
    const { registry } = installCssThenRender(
      <MarkdownPreview source={SOURCE} onConfirm={vi.fn()} />,
    );
    fireEvent.click(screen.getByTestId('md-annotate-toggle'));
    const mdContent = screen.getByTestId('md-content');
    selectNode(mdContent.querySelector('strong')!.firstChild!, 0, 5);
    fireEvent.mouseUp(mdContent);
    await screen.findByTestId('annotation-popup');
    await waitFor(() => expect(registry.get('zag-md-pending')!.ranges.size).toBe(1));
    await act(async () => {
      fireEvent.click(screen.getByTestId('annotation-cancel'));
    });
    await waitFor(() => expect(registry.get('zag-md-pending')!.ranges.size).toBe(0));
    expect(document.activeElement).toBe(mdContent);
  });
});
