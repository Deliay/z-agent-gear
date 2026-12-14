// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

// seam mock：记录 monaco 交互注册（A5 批注行选、B1 高亮装饰类）
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试记录 monaco 桩对象的任意字段
const createdEditors: Array<Record<string, any>> = [];
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 同上
const diffEditors: Array<Record<string, any>> = [];
const uriParses: string[] = [];

vi.mock('../../../../lib/preview/monaco-loader', () => ({
  loadMonaco: vi.fn(async () => ({
    Uri: { parse: (value: string) => { uriParses.push(value); return value; } },
    Range: class {
      args: number[];
      constructor(a: number, b: number, c: number, d: number) {
        this.args = [a, b, c, d];
      }
    },
    editor: {
      getModel: vi.fn(() => null),
      create: (_el: unknown, options: Record<string, unknown>) => {
        const editor = {
          options,
          onMouseDown: vi.fn(),
          revealLineInCenter: vi.fn(),
          getScrolledVisiblePosition: vi.fn(() => ({ top: 20, left: 10, height: 18 })),
          getModel: vi.fn(() => ({ getLineCount: () => 2 })),
          deltaDecorations: vi.fn(() => ['dec-1']),
          saveViewState: vi.fn(() => ({ v: 1 })),
          restoreViewState: vi.fn(),
          dispose: vi.fn(),
        };
        createdEditors.push(editor);
        return editor;
      },
      createDiffEditor: (_el: unknown, options: Record<string, unknown>) => {
        // 真实 monaco（0.57）行为：diff 由 worker 异步计算，`setModel` 之后
        // 立刻调用 `getLineChanges()` 返回 null，计算完成后才触发 `onDidUpdateDiff`。
        const diffListeners: Array<() => void> = [];
        let lineChanges: Array<{ modifiedStartLineNumber: number }> | null = null;
        const modified = {
          onMouseDown: vi.fn(),
          revealLineInCenter: vi.fn(),
          deltaDecorations: vi.fn(() => ['dec-1']),
          getModel: vi.fn(() => ({ getLineCount: () => 2 })),
          dispose: vi.fn(),
        };
        const original = { dispose: vi.fn() };
        const diff = {
          options,
          getModifiedEditor: () => modified,
          setModel: vi.fn(() => {
            setTimeout(() => {
              lineChanges = [{ modifiedStartLineNumber: 5 }];
              for (const listener of [...diffListeners]) listener();
            }, 0);
          }),
          getLineChanges: () => lineChanges,
          onDidUpdateDiff: (listener: () => void) => {
            diffListeners.push(listener);
            return {
              dispose: () => {
                const index = diffListeners.indexOf(listener);
                if (index >= 0) diffListeners.splice(index, 1);
              },
            };
          },
          dispose: vi.fn(),
        };
        diffEditors.push({ diff, modified, original });
        return diff;
      },
      createModel: vi.fn(() => ({ dispose: vi.fn(), setValue: vi.fn() })),
    },
  })),
}));

import { CodePreview, resetCodePreviewModels } from '../CodePreview';

describe('CodePreview（T-CP / 返工 A1/A5/B1/B2）', () => {
  beforeEach(() => {
    cleanup();
    createdEditors.length = 0;
    diffEditors.length = 0;
    uriParses.length = 0;
    resetCodePreviewModels();
    vi.clearAllMocks();
  });

  it('绝对路径生成合法 file URI（避免 // 开头的非法 path 触发 UriError）', async () => {
    render(<CodePreview filePath="/home/worker/workspace/src/a.ts" content="x" onConfirm={vi.fn()} />);
    await waitFor(() => expect(uriParses.length).toBe(1));
    expect(uriParses[0]).toBe('file:///home/worker/workspace/src/a.ts');
  });

  it('A1 高度链：根容器 h-full，编辑器宿主 flex-1（Monaco 可见前提）', () => {
    render(<CodePreview filePath="a.ts" content="x" onConfirm={vi.fn()} />);
    const root = screen.getByTestId('code-preview');
    expect(root.className).toContain('h-full');
    expect(screen.getByTestId('code-editor-host').parentElement?.className).toContain('flex-1');
  });

  it('B2：readOnly 时批注入口仍可用（内容只读、批注恒可用）', () => {
    render(<CodePreview filePath="a.ts" content="x" readOnly onConfirm={vi.fn()} />);
    expect(screen.getByTestId('code-annotate-toggle')).toBeTruthy();
  });

  it('A5：普通模式点击行打开批注弹层并回传 AnnotationBatch', async () => {
    const onConfirm = vi.fn();
    render(<CodePreview filePath="src/a.ts" content="x" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await waitFor(() => expect(createdEditors.length).toBe(1));

    // 行选注册（A5 同源绑定）
    expect(createdEditors[0].onMouseDown).toHaveBeenCalled();
    const handler = createdEditors[0].onMouseDown.mock.calls[0][0];
    handler({ target: { position: { lineNumber: 12 } }, event: { shiftKey: false } });

    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: 'fix it' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));

    fireEvent.click(screen.getByTestId('code-confirm'));
    expect(onConfirm).toHaveBeenCalledWith({
      target: { source: 'code', filePath: 'src/a.ts' },
      comments: [expect.objectContaining({
        anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 12, endLine: 12 },
        body: 'fix it',
      })],
    });
  });

  it('A5：diff 模式行选绑定到 modified 编辑器（批注可用）', async () => {
    render(<CodePreview filePath="src/a.ts" content="new" oldText="old" onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await waitFor(() => expect(diffEditors.length).toBe(1));

    expect(diffEditors[0].modified.onMouseDown).toHaveBeenCalled();
    const handler = diffEditors[0].modified.onMouseDown.mock.calls[0][0];
    handler({ target: { position: { lineNumber: 5 } }, event: { shiftKey: false } });
    await screen.findByTestId('annotation-popup');
  });

  it('B1：行定位高亮装饰使用 zag-focus-highlight/zag-focus-marker 类', async () => {
    render(<CodePreview filePath="a.ts" content="x" focusLine={3} onConfirm={vi.fn()} />);
    await waitFor(() => expect(createdEditors.length).toBe(1));
    await waitFor(() => expect(createdEditors[0].revealLineInCenter).toHaveBeenCalledWith(3));
    expect(createdEditors[0].deltaDecorations).toHaveBeenCalledWith([], [
      expect.objectContaining({ options: expect.objectContaining({ className: 'zag-focus-highlight' }) }),
    ]);
  });

  it('#481：diff 异步计算完成后聚焦首个差异块', async () => {
    render(<CodePreview filePath="src/a.ts" content="new" oldText="old" onConfirm={vi.fn()} />);
    await waitFor(() => expect(diffEditors.length).toBe(1));
    const { modified } = diffEditors[0];
    // 复现：setModel 后同步取 lineChanges 得到 null，修复前永不聚焦（scrollTop 停在 0）
    await waitFor(() => expect(modified.revealLineInCenter).toHaveBeenCalledWith(5));
  });

  it('#481：diff 模式下调用方给定的 focusLine 优先于首个差异块', async () => {
    render(<CodePreview filePath="src/a.ts" content="new" oldText="old" focusLine={120} onConfirm={vi.fn()} />);
    await waitFor(() => expect(diffEditors.length).toBe(1));
    const { modified } = diffEditors[0];
    await waitFor(() => expect(modified.revealLineInCenter).toHaveBeenCalledWith(120));
    // 差异块异步计算完成后不得把视口从 focusLine 拉回首行
    await waitFor(() => expect(diffEditors[0].diff.getLineChanges()).not.toBeNull());
    expect(modified.revealLineInCenter).not.toHaveBeenCalledWith(5);
  });

  it('Shift 连选：范围扩展为 startLine-endLine', async () => {
    const onConfirm = vi.fn();
    render(<CodePreview filePath="a.ts" content="x" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await waitFor(() => expect(createdEditors.length).toBe(1));
    const handler = createdEditors[0].onMouseDown.mock.calls[0][0];
    handler({ target: { position: { lineNumber: 3 } }, event: { shiftKey: false } });
    handler({ target: { position: { lineNumber: 6 } }, event: { shiftKey: true } });
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: 'range' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    fireEvent.click(screen.getByTestId('code-confirm'));
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({
      comments: [expect.objectContaining({ anchor: expect.objectContaining({ startLine: 3, endLine: 6 }) })],
    }));
  });

  it('truncated 顶部提示条', () => {
    render(<CodePreview filePath="a.ts" content="x" truncated onConfirm={vi.fn()} />);
    expect(screen.getByTestId('code-truncated')).toBeTruthy();
  });
});

describe('CodePreview · 评审受控模式（T-RVDP23）', () => {
  beforeEach(() => {
    cleanup();
    createdEditors.length = 0;
    diffEditors.length = 0;
    uriParses.length = 0;
    resetCodePreviewModels();
    vi.clearAllMocks();
  });

  it('review 模式无批注开关 / 确认回传 / 单文件总体意见；添加即上抛', async () => {
    const onAddComment = vi.fn();
    render(
      <CodePreview
        filePath="src/a.ts"
        content={'line1\nline2\n'}
        mode="review"
        comments={[]}
        onAddComment={onAddComment}
      />,
    );
    expect(screen.queryByTestId('code-annotate-toggle')).toBeNull();
    expect(screen.queryByTestId('code-confirm')).toBeNull();
    expect(screen.queryByTestId('code-summary')).toBeNull();

    await waitFor(() => expect(createdEditors.length).toBe(1));
    const handler = createdEditors[0].onMouseDown.mock.calls[0][0];
    handler({ target: { position: { lineNumber: 1 } }, event: { shiftKey: false } });
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: 'review comment' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    expect(onAddComment).toHaveBeenCalledWith(
      expect.objectContaining({
        anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 1, endLine: 1 },
        body: 'review comment',
      }),
    );
    // 受控：不渲染内部批注列表
    expect(screen.queryByTestId('annotation-list')).toBeNull();
  });

  it('activeCommentId 定位高亮并回执 located；行号越界回执 not-found', async () => {
    const onLocateResult = vi.fn();
    const comments = [
      { id: 'c1', anchor: { kind: 'code' as const, filePath: 'src/a.ts', startLine: 1, endLine: 1 }, body: 'x', createdAt: '' },
    ];
    const { rerender } = render(
      <CodePreview
        filePath="src/a.ts"
        content={'line1\nline2\n'}
        mode="review"
        comments={comments}
        activeCommentId="c1"
        onLocateResult={onLocateResult}
      />,
    );
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'located'));
    expect(createdEditors[0].revealLineInCenter).toHaveBeenCalledWith(1);
    expect(createdEditors[0].deltaDecorations).toHaveBeenCalled();

    // 多行范围：高亮 Range(startLine,1,endLine,1)
    const multiLine = [
      { id: 'c3', anchor: { kind: 'code' as const, filePath: 'src/a.ts', startLine: 1, endLine: 2 }, body: 'z', createdAt: '' },
    ];
    rerender(
      <CodePreview
        filePath="src/a.ts"
        content={'line1\nline2\n'}
        mode="review"
        comments={multiLine}
        activeCommentId="c3"
        onLocateResult={onLocateResult}
      />,
    );
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c3', 'located'));
    const decoration = createdEditors[0].deltaDecorations.mock.calls.at(-1)?.[1]?.[0] as { range: { args: number[] } };
    expect(decoration.range.args).toEqual([1, 1, 2, 1]);

    const outOfRange = [
      { id: 'c2', anchor: { kind: 'code' as const, filePath: 'src/a.ts', startLine: 12, endLine: 12 }, body: 'y', createdAt: '' },
    ];
    rerender(
      <CodePreview
        filePath="src/a.ts"
        content={'line1\nline2\n'}
        mode="review"
        comments={outOfRange}
        activeCommentId="c2"
        onLocateResult={onLocateResult}
      />,
    );
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c2', 'not-found'));
  });

  it('editable=false 终态只读：不绑定行选，点击行不产生批注', async () => {
    const onAddComment = vi.fn();
    render(
      <CodePreview
        filePath="src/a.ts"
        content={'line1\nline2\n'}
        mode="review"
        editable={false}
        comments={[]}
        onAddComment={onAddComment}
      />,
    );
    await waitFor(() => expect(createdEditors.length).toBe(1));
    expect(createdEditors[0].onMouseDown).not.toHaveBeenCalled();
  });
});

describe('CodePreview · 共享弹层与列表（T-CODE1~4）', () => {
  beforeEach(() => {
    cleanup();
    createdEditors.length = 0;
    diffEditors.length = 0;
    uriParses.length = 0;
    resetCodePreviewModels();
    vi.clearAllMocks();
  });

  async function addPreviewComment(line: number, body: string) {
    await waitFor(() => expect(createdEditors.length).toBe(1));
    const handler = createdEditors[0].onMouseDown.mock.calls[0][0];
    handler({ target: { position: { lineNumber: line } }, event: { shiftKey: false } });
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: body } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
  }

  it('T-CODE 弹层取消/确认追加/关闭批注模式后焦点回落预览容器', async () => {
    render(<CodePreview filePath="a.ts" content={'line1\nline2\n'} onConfirm={vi.fn()} />);
    const root = screen.getByTestId('code-preview');
    expect(root.getAttribute('tabindex')).toBe('-1');
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await waitFor(() => expect(createdEditors.length).toBe(1));
    const handler = createdEditors[0].onMouseDown.mock.calls[0][0];

    handler({ target: { position: { lineNumber: 1 } }, event: { shiftKey: false } });
    await screen.findByTestId('annotation-popup');
    fireEvent.click(screen.getByTestId('annotation-cancel'));
    expect(document.activeElement).toBe(root);

    handler({ target: { position: { lineNumber: 1 } }, event: { shiftKey: false } });
    await screen.findByTestId('annotation-popup');
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '确认焦点' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    expect(document.activeElement).toBe(root);

    handler({ target: { position: { lineNumber: 2 } }, event: { shiftKey: false } });
    await screen.findByTestId('annotation-popup');
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
    expect(document.activeElement).toBe(root);
  });

  it('T-CODE1 弹层锚定：使用 Monaco 行位置矩形 + 宿主偏移并做视口定位', async () => {
    render(<CodePreview filePath="src/a.ts" content={'line1\nline2\n'} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await addPreviewComment(1, '锚定');
    fireEvent.click(screen.getAllByTestId('annotation-locate')[0]);
    // 再加一条触发弹层，检查 portal fixed 定位
    const handler = createdEditors[0].onMouseDown.mock.calls[0][0];
    handler({ target: { position: { lineNumber: 2 } }, event: { shiftKey: false } });
    const popup = await screen.findByTestId('annotation-popup');
    expect(createdEditors[0].getScrolledVisiblePosition).toHaveBeenCalled();
    expect(popup.style.position).toBe('fixed');
    expect(popup.style.left).toBe('10px');
    expect(Number.parseFloat(popup.style.top)).toBeGreaterThanOrEqual(0);
  });

  it('T-CODE2 列表就地编辑上抛并保留行锚点语义', async () => {
    render(<CodePreview filePath="src/a.ts" content={'line1\nline2\n'} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await addPreviewComment(1, '原始批注');
    fireEvent.click(screen.getByTestId('annotation-edit'));
    const input = screen.getByTestId('annotation-edit-input');
    fireEvent.change(input, { target: { value: '修改后的批注' } });
    fireEvent.click(screen.getByTestId('annotation-save'));
    expect(screen.getByText('修改后的批注')).toBeTruthy();
    expect(screen.queryByTestId('annotation-edit-input')).toBeNull();
  });

  it('T-CODE4 diff 模式定位：lineCount 越界反查 + 行高亮装饰 + 越界 not-found', async () => {
    const onLocateResult = vi.fn();
    const comments = [
      { id: 'c1', anchor: { kind: 'code' as const, filePath: 'src/a.ts', startLine: 1, endLine: 1 }, body: 'x', createdAt: '' },
    ];
    const { rerender } = render(
      <CodePreview
        filePath="src/a.ts"
        content={'line1\nline2\n'}
        oldText="old"
        mode="review"
        comments={comments}
        activeCommentId="c1"
        onLocateResult={onLocateResult}
      />,
    );
    await waitFor(() => expect(diffEditors.length).toBe(1));
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'located'));
    expect(diffEditors[0].modified.revealLineInCenter).toHaveBeenCalledWith(1);
    expect(diffEditors[0].modified.deltaDecorations).toHaveBeenCalled();

    const outOfRange = [
      { id: 'c2', anchor: { kind: 'code' as const, filePath: 'src/a.ts', startLine: 12, endLine: 12 }, body: 'y', createdAt: '' },
    ];
    rerender(
      <CodePreview
        filePath="src/a.ts"
        content={'line1\nline2\n'}
        oldText="old"
        mode="review"
        comments={outOfRange}
        activeCommentId="c2"
        onLocateResult={onLocateResult}
      />,
    );
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c2', 'not-found'));
  });

  it('T-CODE4 预览态列表定位装饰 2s 后自动清除', async () => {
    render(<CodePreview filePath="a.ts" content={'line1\nline2\n'} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await addPreviewComment(1, '短暂高亮');
    createdEditors[0].deltaDecorations.mockClear();
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByTestId('annotation-locate'));
      expect(createdEditors[0].deltaDecorations).toHaveBeenCalled();
      const firstCall = createdEditors[0].deltaDecorations.mock.calls.at(-1);
      expect(firstCall?.[1]).toHaveLength(1);
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      const lastCall = createdEditors[0].deltaDecorations.mock.calls.at(-1);
      expect(lastCall?.[1]).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-CODE4 预览态列表定位：合法行 revealLineInCenter；越界显示「位置已变化」', async () => {
    render(<CodePreview filePath="src/a.ts" content={'line1\nline2\n'} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await addPreviewComment(1, '合法行');
    await addPreviewComment(12, '越界行');
    createdEditors[0].revealLineInCenter.mockClear();

    fireEvent.click(screen.getAllByTestId('annotation-locate')[0]);
    expect(createdEditors[0].revealLineInCenter).toHaveBeenCalledWith(1);
    expect(screen.queryByTestId('annotation-locate-failed')).toBeNull();

    fireEvent.click(screen.getAllByTestId('annotation-locate')[1]);
    expect(screen.getByTestId('annotation-locate-failed').textContent).toContain('位置已变化');
  });
});
