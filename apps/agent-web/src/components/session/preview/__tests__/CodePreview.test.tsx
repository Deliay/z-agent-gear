// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

type FakeModel = {
  id: number;
  uri: string;
  value: string;
  disposed: boolean;
  setValue: ReturnType<typeof vi.fn>;
  getValue: () => string;
  getLineCount: () => number;
  dispose: ReturnType<typeof vi.fn>;
};

type FakeCollection = {
  last: unknown[];
  set: ReturnType<typeof vi.fn>;
  clear: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
};

type FakeEditor = {
  options: Record<string, unknown>;
  container: HTMLElement;
  modelRef: { current: FakeModel | null };
  collections: FakeCollection[];
  viewZones: Array<{ afterLineNumber: number; heightInPx?: number; suppressMouseDown?: boolean; domNode: HTMLElement; onDomNodeTop?: (top: number) => void }>;
  zoneById: Map<string, { afterLineNumber: number; heightInPx?: number; domNode: HTMLElement; onDomNodeTop?: (top: number) => void }>;
  zoneAccessor: { addZone: ReturnType<typeof vi.fn>; removeZone: ReturnType<typeof vi.fn>; layoutZone: ReturnType<typeof vi.fn> } | null;
  overlayWidgets: Array<{ getId: () => string; getDomNode: () => HTMLElement; getPosition: () => unknown }>;
  removeOverlayHadPanel: boolean[];
  onMouseDown: ReturnType<typeof vi.fn>;
  onMouseMove: ReturnType<typeof vi.fn>;
  onMouseLeave: ReturnType<typeof vi.fn>;
  onDidScrollChange: ReturnType<typeof vi.fn>;
  onDidLayoutChange: ReturnType<typeof vi.fn>;
  createDecorationsCollection: ReturnType<typeof vi.fn>;
  addOverlayWidget: ReturnType<typeof vi.fn>;
  removeOverlayWidget: ReturnType<typeof vi.fn>;
  layoutOverlayWidget: ReturnType<typeof vi.fn>;
  changeViewZones: ReturnType<typeof vi.fn>;
  getModel: ReturnType<typeof vi.fn>;
  getLineCount: ReturnType<typeof vi.fn>;
  revealLineInCenter: ReturnType<typeof vi.fn>;
  revealLine: ReturnType<typeof vi.fn>;
  getScrollTop: ReturnType<typeof vi.fn>;
  getLayoutInfo: ReturnType<typeof vi.fn>;
  getTopForLineNumber: ReturnType<typeof vi.fn>;
  getTargetAtClientPoint: ReturnType<typeof vi.fn>;
  getSelection: ReturnType<typeof vi.fn>;
  getPosition: ReturnType<typeof vi.fn>;
  updateOptions: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  saveViewState: ReturnType<typeof vi.fn>;
  restoreViewState: ReturnType<typeof vi.fn>;
  getOption: ReturnType<typeof vi.fn>;
  getDomNode: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
};

const state = vi.hoisted(() => ({
  createdEditors: [] as FakeEditor[],
  diffEditors: [] as Array<{
    diff: Record<string, unknown>;
    modified: FakeEditor;
    original: { dispose: ReturnType<typeof vi.fn> };
  }>,
  createdModels: [] as FakeModel[],
  events: [] as string[],
  uriParses: [] as string[],
  targetLine: null as number | null,
  selection: null as { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number } | null,
  position: null as { lineNumber: number; column: number } | null,
  failViewZones: false,
  failOverlay: false,
  setTheme: vi.fn(),
  logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
  zoneSeq: 0,
  modelSeq: 0,
  nextTarget: null as number | null,
  loadGate: null as Promise<void> | null,
}));

vi.mock('../../../../lib/preview/monaco-loader', () => {
  const modelsByUri = new Map<string, FakeModel>();

  const makeModel = (content: string, _language: string, uri: string): FakeModel => {
    state.modelSeq += 1;
    const model: FakeModel = {
      id: state.modelSeq,
      uri,
      value: content,
      disposed: false,
      setValue: vi.fn((next: string) => {
        model.value = next;
        state.events.push(`setValue:${model.id}`);
      }),
      getValue: () => model.value,
      getLineCount: () => model.value.split('\n').length,
      dispose: vi.fn(() => {
        model.disposed = true;
        state.events.push(`disposeModel:${model.id}`);
        modelsByUri.delete(uri);
      }),
    };
    state.createdModels.push(model);
    modelsByUri.set(uri, model);
    return model;
  };

  const makeEditor = (container: HTMLElement, options: Record<string, unknown>, modelRef: { current: FakeModel | null }, label: string): FakeEditor => {
    const editor = {
      options,
      container,
      modelRef,
      collections: [] as FakeCollection[],
      viewZones: [] as FakeEditor['viewZones'],
      zoneById: new Map() as FakeEditor['zoneById'],
      zoneAccessor: null as FakeEditor['zoneAccessor'],
      overlayWidgets: [] as FakeEditor['overlayWidgets'],
      removeOverlayHadPanel: [] as boolean[],
      onMouseDown: vi.fn(() => ({ dispose: vi.fn() })),
      onMouseMove: vi.fn(() => ({ dispose: vi.fn() })),
      onMouseLeave: vi.fn(() => ({ dispose: vi.fn() })),
      onDidScrollChange: vi.fn(() => ({ dispose: vi.fn() })),
      onDidLayoutChange: vi.fn(() => ({ dispose: vi.fn() })),
      createDecorationsCollection: vi.fn(() => {
        const collection: FakeCollection = {
          last: [],
          set: vi.fn((decorations: unknown[]) => {
            collection.last = decorations;
            return [];
          }),
          clear: vi.fn(),
          dispose: vi.fn(),
        };
        editor.collections.push(collection);
        return collection;
      }),
      addOverlayWidget: vi.fn((widget: FakeEditor['overlayWidgets'][number]) => {
        if (state.failOverlay) throw new Error('overlay failed');
        state.events.push('addOverlay');
        editor.overlayWidgets.push(widget);
        const dom = widget.getDomNode();
        if (!dom.isConnected) container.appendChild(dom);
      }),
      removeOverlayWidget: vi.fn((widget: FakeEditor['overlayWidgets'][number]) => {
        state.events.push('removeOverlay');
        editor.removeOverlayHadPanel.push(Boolean(widget.getDomNode().querySelector('[data-testid="inline-annotation-zone"]')));
        widget.getDomNode().remove();
      }),
      layoutOverlayWidget: vi.fn(),
      changeViewZones: vi.fn((callback: (accessor: FakeEditor['zoneAccessor']) => void) => {
        if (state.failViewZones) throw new Error('viewzone failed');
        const accessor = {
          addZone: vi.fn((zone: FakeEditor['viewZones'][number]) => {
            state.zoneSeq += 1;
            const id = `zone-${state.zoneSeq}`;
            state.events.push(`addZone:${id}`);
            editor.viewZones.push(zone);
            editor.zoneById.set(id, zone);
            zone.onDomNodeTop?.(123);
            return id;
          }),
          removeZone: vi.fn((id: string) => {
            state.events.push(`removeZone:${id}`);
            editor.zoneById.delete(id);
          }),
          layoutZone: vi.fn((id: string) => {
            state.events.push(`layoutZone:${id}`);
            editor.zoneById.get(id)?.onDomNodeTop?.(456);
          }),
        };
        editor.zoneAccessor = accessor;
        callback(accessor);
      }),
      getModel: vi.fn(() => modelRef.current),
      getLineCount: vi.fn(() => modelRef.current?.getLineCount() ?? 1),
      revealLineInCenter: vi.fn(),
      revealLine: vi.fn(),
      getScrollTop: vi.fn(() => 0),
      getLayoutInfo: vi.fn(() => ({ width: 600, height: 400, contentLeft: 50, contentWidth: 500 })),
      getTopForLineNumber: vi.fn((line: number) => line * 19),
      getTargetAtClientPoint: vi.fn(() => (
        state.nextTarget !== null ? { type: 6, position: { lineNumber: state.nextTarget } } : null
      )),
      getSelection: vi.fn(() => state.selection),
      getPosition: vi.fn(() => state.position),
      updateOptions: vi.fn(),
      focus: vi.fn(),
      saveViewState: vi.fn(() => ({ view: label })),
      restoreViewState: vi.fn(),
      getOption: vi.fn((id: number) => (id === 75 ? 19 : undefined)),
      getDomNode: vi.fn(() => container),
      dispose: vi.fn(() => {
        state.events.push(`disposeEditor:${label}`);
      }),
    };
    return editor;
  };

  return {
    loadMonaco: vi.fn(async () => {
      if (state.loadGate) await state.loadGate;
      return {
      Uri: {
        parse: (value: string) => {
          state.uriParses.push(value);
          return value;
        },
      },
      Range: class {},
      editor: {
        EditorOption: { lineHeight: 75 },
        setTheme: state.setTheme,
        getModel: (uri: string) => modelsByUri.get(uri) ?? null,
        createModel: makeModel,
        create: (container: HTMLElement, options: Record<string, unknown>) => {
          const modelRef = { current: (options.model as FakeModel | undefined) ?? null };
          const editor = makeEditor(container, options, modelRef, `normal-${state.createdEditors.length + 1}`);
          state.createdEditors.push(editor);
          return editor;
        },
        createDiffEditor: (container: HTMLElement, options: Record<string, unknown>) => {
          const originalRef = { current: null as FakeModel | null };
          const modifiedRef = { current: null as FakeModel | null };
          const modified = makeEditor(container, options, modifiedRef, `diff-modified-${state.diffEditors.length + 1}`);
          const diffListeners: Array<() => void> = [];
          let lineChanges: Array<{ modifiedStartLineNumber: number }> | null = null;
          let timer: ReturnType<typeof setTimeout> | null = null;
          const diff = {
            options,
            getModifiedEditor: () => modified,
            setModel: vi.fn((model: { original: FakeModel; modified: FakeModel } | null) => {
              if (timer !== null) clearTimeout(timer);
              timer = null;
              if (!model) {
                state.events.push('diffSetModel:null');
                originalRef.current = null;
                modifiedRef.current = null;
                return;
              }
              state.events.push(`diffSetModel:${model.original.id}:${model.modified.id}`);
              originalRef.current = model.original;
              modifiedRef.current = model.modified;
              timer = setTimeout(() => {
                if (model.modified.disposed) return;
                lineChanges = [{ modifiedStartLineNumber: 5 }];
                for (const listener of [...diffListeners]) listener();
              }, 0);
            }),
            getLineChanges: () => lineChanges,
            onDidUpdateDiff: vi.fn((listener: () => void) => {
              diffListeners.push(listener);
              return {
                dispose: vi.fn(() => {
                  const index = diffListeners.indexOf(listener);
                  if (index >= 0) diffListeners.splice(index, 1);
                }),
              };
            }),
            dispose: vi.fn(() => {
              if (timer !== null) clearTimeout(timer);
              state.events.push('disposeDiffEditor');
            }),
          };
          state.diffEditors.push({
            diff,
            modified,
            original: { dispose: vi.fn() },
          });
          return diff;
        },
      },
      };
    }),
  };
});

vi.mock('../../../../lib/logger', () => ({ logger: state.logger }));

vi.mock('../../../ui/confirm-dialog', () => ({
  ConfirmDialog: (props: {
    open: boolean;
    title: string;
    description: string;
    onConfirm: () => void;
    onOpenChange: (open: boolean) => void;
  }) =>
    props.open ? (
      <div data-testid="mock-confirm-dialog">
        <p>{props.description}</p>
        <button type="button" data-testid="mock-confirm-ok" onClick={() => props.onConfirm()}>
          确认放弃
        </button>
        <button type="button" data-testid="mock-confirm-cancel" onClick={() => props.onOpenChange(false)}>
          取消
        </button>
      </div>
    ) : null,
}));

import { CodePreview, resetCodePreviewModels } from '../CodePreview';
import type { ReviewComment } from '../../../../lib/preview/types';

function resetMocks(): void {
  cleanup();
  resetCodePreviewModels();
  state.createdEditors.length = 0;
  state.diffEditors.length = 0;
  state.createdModels.length = 0;
  state.events.length = 0;
  state.uriParses.length = 0;
  state.targetLine = null;
  state.selection = null;
  state.position = null;
  state.failViewZones = false;
  state.failOverlay = false;
  state.nextTarget = null;
  state.loadGate = null;
  state.zoneSeq = 0;
  state.modelSeq = 0;
  state.setTheme.mockClear();
  state.logger.debug.mockClear();
  state.logger.warn.mockClear();
  vi.clearAllMocks();
  document.documentElement.classList.remove('dark');
}

beforeEach(resetMocks);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function waitForEditor(index = 0): Promise<FakeEditor> {
  await waitFor(() => expect(state.createdEditors.length).toBeGreaterThan(index));
  const editor = state.createdEditors[index];
  await waitFor(() => expect(editor.onMouseDown).toHaveBeenCalled());
  return editor;
}

function mousedown(editor: FakeEditor, line: number, type = 3, shiftKey = false): void {
  const handler = editor.onMouseDown.mock.calls.at(-1)?.[0] as (event: unknown) => void;
  act(() => {
    handler({ target: { type, position: { lineNumber: line } }, event: { shiftKey } });
  });
}

function mouseup(): void {
  act(() => {
    window.dispatchEvent(new MouseEvent('mouseup', { clientX: 10, clientY: 10, bubbles: true }));
  });
}

async function openGutter(editor: FakeEditor, line: number): Promise<void> {
  mousedown(editor, line, 3);
  mouseup();
  await screen.findByTestId('inline-annotation-zone');
}

function codeComment(id: string, startLine: number, endLine: number, body = id): ReviewComment {
  return {
    id,
    anchor: { kind: 'code', filePath: 'src/a.ts', startLine, endLine },
    body,
    createdAt: '2026-12-14T00:00:00Z',
  };
}

describe('CodePreview · 生命周期 / 缓存 / 主题（T-MIA-WEB1/9/10/11/12/21/22/23）', () => {
  it('URI：缺省 sessionId 生成 file:///preview，显式会话生成 file:///sessions/{id}', async () => {
    const { unmount } = render(<CodePreview filePath="src/a.ts" content="x" onConfirm={vi.fn()} />);
    await waitForEditor();
    expect(state.uriParses).toContain('file:///preview/src/a.ts');
    unmount();
    cleanup();
    resetCodePreviewModels();
    state.createdEditors.length = 0;
    state.uriParses.length = 0;
    render(<CodePreview sessionId="sess-1" filePath="src/a.ts" content="x" onConfirm={vi.fn()} />);
    await waitForEditor();
    expect(state.uriParses).toContain('file:///sessions/sess-1/src/a.ts');
  });

  it('A1 高度链：根容器 h-full，编辑器宿主 flex-1', () => {
    render(<CodePreview filePath="a.ts" content="x" onConfirm={vi.fn()} />);
    expect(screen.getByTestId('code-preview').className).toContain('h-full');
    expect(screen.getByTestId('code-editor-host').parentElement?.className).toContain('flex-1');
  });

  it('T-MIA-WEB1 开关批注模式 / 更新 comments / 切换 editable 不重建编辑器', async () => {
    const { rerender } = render(
      <CodePreview filePath="src/a.ts" content={'a\nb\nc'} onConfirm={vi.fn()} />,
    );
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    expect(state.createdEditors).toHaveLength(1);
    expect(state.createdEditors[0]).toBe(editor);

    rerender(
      <CodePreview
        filePath="src/a.ts"
        content={'a\nb\nc'}
        mode="review"
        comments={[codeComment('c1', 1, 1)]}
        editable
      />,
    );
    expect(state.createdEditors).toHaveLength(1);
    rerender(
      <CodePreview
        filePath="src/a.ts"
        content={'a\nb\nc'}
        mode="review"
        comments={[codeComment('c1', 1, 1), codeComment('c2', 2, 2)]}
        editable={false}
      />,
    );
    expect(state.createdEditors).toHaveLength(1);
  });

  it('T-MIA-WEB9 普通编辑器内容相等跳过 setValue；变化只 updateContent 不重建', async () => {
    const { rerender } = render(<CodePreview filePath="src/a.ts" content={'l1\nl2'} onConfirm={vi.fn()} />);
    await waitForEditor();
    const model = state.createdModels[0];
    expect(model.setValue).not.toHaveBeenCalled();
    rerender(<CodePreview filePath="src/a.ts" content={'l1\nl2'} onConfirm={vi.fn()} />);
    expect(model.setValue).not.toHaveBeenCalled();
    rerender(<CodePreview filePath="src/a.ts" content={'l1\nl2\nl3'} onConfirm={vi.fn()} />);
    expect(model.setValue).toHaveBeenCalledTimes(1);
    expect(model.setValue).toHaveBeenCalledWith('l1\nl2\nl3');
    expect(state.createdEditors).toHaveLength(1);
  });

  it('T-MIA-WEB9 内容缩短导致目标越界：收起面板并提示位置已变化，不删除批注', async () => {
    const onActivateComment = vi.fn();
    const onLocateResult = vi.fn();
    const comments = [codeComment('c1', 8, 8)];
    const { rerender } = render(
      <CodePreview
        sessionId="s1"
        filePath="src/a.ts"
        content={'1\n2\n3\n4\n5\n6\n7\n8\n9\n10'}
        mode="review"
        comments={comments}
        activeCommentId={null}
        onActivateComment={onActivateComment}
        onLocateResult={onLocateResult}
      />,
    );
    const editor = await waitForEditor();
    await openGutter(editor, 8);
    expect(screen.getByTestId('inline-annotation-zone')).toBeTruthy();
    rerender(
      <CodePreview
        sessionId="s1"
        filePath="src/a.ts"
        content={'1\n2'}
        mode="review"
        comments={comments}
        activeCommentId={null}
        onActivateComment={onActivateComment}
        onLocateResult={onLocateResult}
      />,
    );
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());
    expect(screen.getByTestId('code-locate-notice').textContent).toContain('位置已变化');
    expect(onActivateComment).toHaveBeenCalledWith(null);
  });

  it('T-MIA-WEB9 diff 模式 content 直接同步 modified（相等跳过），不重建宿主', async () => {
    const { rerender } = render(
      <CodePreview filePath="src/a.ts" content={'new'} oldText={'old'} onConfirm={vi.fn()} />,
    );
    await waitFor(() => expect(state.diffEditors.length).toBe(1));
    const diffPair = state.diffEditors[0];
    const modifiedModel = state.createdModels.find((model) => model.value === 'new');
    expect(modifiedModel).toBeTruthy();
    expect(modifiedModel?.setValue).not.toHaveBeenCalled();
    rerender(<CodePreview filePath="src/a.ts" content={'new'} oldText={'old'} onConfirm={vi.fn()} />);
    expect(modifiedModel?.setValue).not.toHaveBeenCalled();
    rerender(<CodePreview filePath="src/a.ts" content={'newer'} oldText={'old'} onConfirm={vi.fn()} />);
    expect(modifiedModel?.setValue).toHaveBeenCalledWith('newer');
    expect(state.diffEditors).toHaveLength(1);
    expect(diffPair.diff.setModel).toHaveBeenCalledTimes(1);
  });

  it('T-MIA-WEB10 oldText 变化按 setModel → dispose 顺序替换模型；oldText=null 走空 original', async () => {
    const { rerender } = render(
      <CodePreview filePath="src/a.ts" content={'new'} oldText={'old'} onConfirm={vi.fn()} />,
    );
    await waitFor(() => expect(state.diffEditors.length).toBe(1));
    const diff = state.diffEditors[0].diff as { setModel: ReturnType<typeof vi.fn> };
    const oldOriginal = state.createdModels[0];
    const oldModified = state.createdModels[1];
    rerender(<CodePreview filePath="src/a.ts" content={'new'} oldText={'old2'} onConfirm={vi.fn()} />);
    await waitFor(() => expect(diff.setModel).toHaveBeenCalledTimes(2));
    const newOriginal = state.createdModels[2];
    const newModified = state.createdModels[3];
    const setModelIndex = state.events.indexOf(`diffSetModel:${newOriginal.id}:${newModified.id}`);
    const disposeOldIndex = state.events.indexOf(`disposeModel:${oldOriginal.id}`);
    const disposeOldModifiedIndex = state.events.indexOf(`disposeModel:${oldModified.id}`);
    expect(setModelIndex).toBeGreaterThanOrEqual(0);
    expect(disposeOldIndex).toBeGreaterThan(setModelIndex);
    expect(disposeOldModifiedIndex).toBeGreaterThan(setModelIndex);

    cleanup();
    state.diffEditors.length = 0;
    state.createdModels.length = 0;
    render(<CodePreview filePath="src/b.ts" content={'only new'} oldText={null} onConfirm={vi.fn()} />);
    await waitFor(() => expect(state.diffEditors.length).toBe(1));
    expect(state.createdModels.map((model) => model.value)).toEqual(['', 'only new']);
  });

  it('T-MIA-WEB10 hasDiff 翻转（普通 ↔ 差异）重建宿主', async () => {
    const { rerender } = render(<CodePreview filePath="src/a.ts" content={'x'} onConfirm={vi.fn()} />);
    await waitForEditor();
    expect(state.createdEditors).toHaveLength(1);
    rerender(<CodePreview filePath="src/a.ts" content={'x'} oldText={'y'} onConfirm={vi.fn()} />);
    await waitFor(() => expect(state.diffEditors).toHaveLength(1));
    expect(state.events.some((event) => event.startsWith('disposeEditor:'))).toBe(true);
    rerender(<CodePreview filePath="src/a.ts" content={'x'} oldText={undefined} onConfirm={vi.fn()} />);
    await waitFor(() => expect(state.createdEditors).toHaveLength(2));
    expect(state.events).toContain('disposeDiffEditor');
  });

  it('T-MIA-WEB11 readOnly 走 updateOptions；diff 恒只读且只绑定 modified 侧', async () => {
    const { rerender } = render(<CodePreview filePath="src/a.ts" content={'x'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    rerender(<CodePreview filePath="src/a.ts" content={'x'} readOnly onConfirm={vi.fn()} />);
    expect(editor.updateOptions).toHaveBeenCalledWith({ readOnly: true });
    expect(state.createdEditors).toHaveLength(1);

    cleanup();
    state.createdEditors.length = 0;
    state.diffEditors.length = 0;
    resetCodePreviewModels();
    render(<CodePreview filePath="src/a.ts" content={'new'} oldText={'old'} readOnly={false} onConfirm={vi.fn()} />);
    await waitFor(() => expect(state.diffEditors.length).toBe(1));
    expect(state.diffEditors[0].modified.options.readOnly).toBe(true);
    expect(state.diffEditors[0].modified.onMouseDown).toHaveBeenCalled();
  });

  it('T-MIA-WEB12 主题即时同步且保留面板/草稿/选择', async () => {
    render(<CodePreview filePath="src/a.ts" content={'a\nb\nc'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    expect(state.setTheme).toHaveBeenCalledWith('vs');
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await openGutter(editor, 2);
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'keep me' } });
    state.setTheme.mockClear();
    document.documentElement.classList.add('dark');
    await waitFor(() => expect(state.setTheme).toHaveBeenCalledWith('vs-dark'));
    expect(screen.getByTestId('inline-annotation-zone')).toBeTruthy();
    expect((screen.getByTestId('inline-annotation-input') as HTMLTextAreaElement).value).toBe('keep me');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L2');
  });

  it('T-MIA-WEB21 focusLine 定位居中，3s 高亮后收敛为常驻标记（独立焦点集合）', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    render(<CodePreview filePath="src/a.ts" content={'a\nb\nc\nd'} focusLine={3} onConfirm={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    const editor = state.createdEditors[0];
    expect(editor).toBeTruthy();
    expect(editor.revealLineInCenter).toHaveBeenCalledWith(3);
    expect(editor.collections).toHaveLength(5);
    const focusCollection = editor.collections[4];
    expect(focusCollection.set).toHaveBeenCalledWith([
      expect.objectContaining({ options: expect.objectContaining({ className: 'zag-focus-highlight' }) }),
    ]);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(focusCollection.set).toHaveBeenCalledWith([
      expect.objectContaining({ options: expect.objectContaining({ className: 'zag-focus-marker' }) }),
    ]);
    // 焦点集合与批注行集合互相独立
    expect(editor.collections[1]).not.toBe(focusCollection);
  });

  it('#481 diff 异步计算完成后聚焦首个差异块；给定 focusLine 时不回退首块', async () => {
    const { unmount } = render(
      <CodePreview filePath="src/a.ts" content={'new'} oldText={'old'} onConfirm={vi.fn()} />,
    );
    await waitFor(() => expect(state.diffEditors.length).toBe(1));
    const modified = state.diffEditors[0].modified;
    await waitFor(() => expect(modified.revealLineInCenter).toHaveBeenCalledWith(5));
    unmount();
    cleanup();
    state.diffEditors.length = 0;
    state.createdModels.length = 0;
    render(<CodePreview filePath="src/a.ts" content={'new'} oldText={'old'} focusLine={120} onConfirm={vi.fn()} />);
    await waitFor(() => expect(state.diffEditors.length).toBe(1));
    const modified2 = state.diffEditors[0].modified;
    await waitFor(() => expect(modified2.revealLineInCenter).toHaveBeenCalledWith(120));
    expect(modified2.revealLineInCenter).not.toHaveBeenCalledWith(5);
  });

  it('T-MIA-WEB23 预览模式总体意见与 summary 回传；评审模式无该输入', async () => {
    const onConfirm = vi.fn();
    render(<CodePreview filePath="src/a.ts" content={'a\nb'} onConfirm={onConfirm} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await openGutter(editor, 1);
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: '  body  ' } });
    fireEvent.click(screen.getByTestId('inline-annotation-submit'));
    expect(screen.getByTestId('inline-annotation-zone')).toBeTruthy();
    expect((screen.getByTestId('inline-annotation-input') as HTMLTextAreaElement).value).toBe('');
    fireEvent.change(screen.getByTestId('code-summary'), { target: { value: '  overall  ' } });
    fireEvent.click(screen.getByTestId('code-confirm'));
    expect(onConfirm).toHaveBeenCalledWith({
      target: { source: 'code', filePath: 'src/a.ts' },
      comments: [expect.objectContaining({
        anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 1, endLine: 1 },
        body: 'body',
      })],
      summary: 'overall',
    });

    cleanup();
    state.createdEditors.length = 0;
    render(
      <CodePreview
        filePath="src/a.ts"
        content={'a'}
        mode="review"
        comments={[]}
        editable
      />,
    );
    await waitForEditor();
    expect(screen.queryByTestId('code-summary')).toBeNull();
    expect(screen.queryByTestId('code-annotate-toggle')).toBeNull();
    expect(screen.queryByTestId('code-confirm')).toBeNull();
  });
});

describe('CodePreview · Gutter 选择 / 行内面板 / 草稿（T-MIA-WEB2~8,13~15,19,20）', () => {
  it('T-MIA-WEB2 正文点击不打开；Gutter 点击 open；不再渲染 AnnotationPopup', async () => {
    render(<CodePreview filePath="src/a.ts" content={'a\nb\nc'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    mousedown(editor, 2, 6);
    mouseup();
    expect(screen.queryByTestId('inline-annotation-zone')).toBeNull();
    expect(screen.queryByTestId('annotation-popup')).toBeNull();

    mousedown(editor, 2, 3);
    mouseup();
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L2');

    cleanup();
    state.createdEditors.length = 0;
    state.createdModels.length = 0;
    resetCodePreviewModels();
    render(<CodePreview filePath="src/a.ts" content={'a\nb\nc'} oldText={'old'} onConfirm={vi.fn()} />);
    await waitFor(() => expect(state.diffEditors.length).toBe(1));
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await waitFor(() => expect(state.diffEditors[0].modified.onMouseDown).toHaveBeenCalled());
    mousedown(state.diffEditors[0].modified, 2, 3);
    mouseup();
    await screen.findByTestId('inline-annotation-zone');
  });

  it('悬停 Gutter 行号显示「+」入口装饰（行号变化才更新）', async () => {
    render(<CodePreview filePath="src/a.ts" content={'1\n2\n3\n4'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    const hoverListener = editor.onMouseMove.mock.calls.at(-1)?.[0] as (event: unknown) => void;
    act(() => hoverListener({ target: { type: 3, position: { lineNumber: 2 } } }));
    const hoverCollection = editor.collections[3];
    expect(hoverCollection.set).toHaveBeenLastCalledWith([
      expect.objectContaining({ options: expect.objectContaining({ glyphMarginClassName: 'zag-annotation-add-glyph' }) }),
    ]);
    const calls = hoverCollection.set.mock.calls.length;
    act(() => hoverListener({ target: { type: 3, position: { lineNumber: 2 } } }));
    expect(hoverCollection.set.mock.calls.length).toBe(calls);
    // 正文（CONTENT_TEXT=6）悬停不显示「+」入口
    act(() => hoverListener({ target: { type: 6, position: { lineNumber: 3 } } }));
    expect(hoverCollection.set).toHaveBeenLastCalledWith([]);
    act(() => hoverListener({ target: { type: 3, position: { lineNumber: 2 } } }));
    expect(hoverCollection.set).toHaveBeenLastCalledWith([
      expect.objectContaining({ options: expect.objectContaining({ glyphMarginClassName: 'zag-annotation-add-glyph' }) }),
    ]);
    const leaveListener = editor.onMouseLeave.mock.calls.at(-1)?.[0] as () => void;
    act(() => leaveListener());
    expect(hoverCollection.set).toHaveBeenLastCalledWith([]);
  });

  it('T-MIA-WEB3 拖拽多行 / Shift 正反连选 / blur 与 Esc 清理 selecting', async () => {
    render(<CodePreview filePath="src/a.ts" content={'1\n2\n3\n4\n5\n6'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));

    mousedown(editor, 2, 3);
    state.nextTarget = 6;
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 10, clientY: 10, bubbles: true }));
    });
    mouseup();
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L2-L6');

    // Shift+点击反向选择 L2 从锚点 6 反向到 2? 先关闭再重新选择锚点
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());
    state.nextTarget = null;
    mousedown(editor, 5, 3);
    mouseup();
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L5');
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());

    // 无锚点时 Shift+点击按单行处理
    mousedown(editor, 1, 3);
    mouseup();
    await screen.findByTestId('inline-annotation-zone');
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());

    // selecting 期间 blur 取消
    mousedown(editor, 3, 3);
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    mouseup();
    expect(screen.queryByTestId('inline-annotation-zone')).toBeNull();
  });

  it('T-MIA-WEB3 Shift+点击以已有锚点正反扩展', async () => {
    render(<CodePreview filePath="src/a.ts" content={'1\n2\n3\n4\n5'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await openGutter(editor, 3);
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L3');
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());
    // 锚点保留为 3，Shift+点击 5 -> L3-L5
    mousedown(editor, 5, 3, true);
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L3-L5');
  });

  it('T-MIA-WEB3 拖拽指针移出浏览器窗口时结束 Selecting 并保留已选范围', async () => {
    render(<CodePreview filePath="src/a.ts" content={'1\n2\n3\n4\n5\n6'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    mousedown(editor, 2, 3);
    state.nextTarget = 4;
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 10, clientY: 10, bubbles: true }));
    });
    act(() => {
      document.documentElement.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
    });
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L2-L4');
    // 已清理拖拽监听：后续 mousemove 不再改变范围
    state.nextTarget = 6;
    act(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 10, clientY: 10, bubbles: true }));
    });
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L2-L4');
  });

  it('T-MIA-WEB4 ViewZone 占位 + Overlay 宿主几何；切换目标复用同一 zone/host', async () => {
    render(<CodePreview filePath="src/a.ts" content={'1\n2\n3\n4\n5'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await openGutter(editor, 2);
    expect(editor.viewZones).toHaveLength(1);
    expect(editor.viewZones[0].afterLineNumber).toBe(2);
    expect(editor.viewZones[0].suppressMouseDown).toBe(true);
    expect(editor.overlayWidgets).toHaveLength(1);
    expect(editor.overlayWidgets[0].getPosition()).toBeNull();
    const host = editor.overlayWidgets[0].getDomNode();
    expect(host.className).toContain('zag-annotation-overlay-host');
    expect(host.style.top).toBe('123px');
    expect(host.style.left).toBe('50px');
    expect(host.style.width).toBe('500px');

    // 滚动/无 onDomNodeTop 时兜底公式使用真实 lineHeight（EditorOption.lineHeight=75 → 19px），
    // afterLine 2 → 2*19 + 19 - scrollTop(0) = 57px，而不是固定 20px 的 58px
    const scrollListener = editor.onDidScrollChange.mock.calls.at(-1)?.[0] as () => void;
    act(() => scrollListener());
    expect(editor.getOption).toHaveBeenCalledWith(75);
    expect(host.style.top).toBe('57px');

    // 清空草稿状态下切换目标行：复用同一 zone / overlay host
    const addZoneCount = () => state.events.filter((event) => event.startsWith('addZone:')).length;
    const addCallsBefore = addZoneCount();
    mousedown(editor, 4, 3);
    mouseup();
    await waitFor(() => expect(screen.getByTestId('inline-zone-range').textContent).toBe('L4'));
    expect(addZoneCount()).toBe(addCallsBefore);
    expect(state.events).toContain('layoutZone:zone-1');
    expect(editor.viewZones).toHaveLength(1);
    expect(editor.viewZones[0].afterLineNumber).toBe(4);
    expect(editor.overlayWidgets).toHaveLength(1);
    expect(state.events.filter((event) => event === 'addOverlay')).toHaveLength(1);
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
  });

  it('T-MIA-WEB20 卸载顺序：先卸载 Portal 内容，再 removeOverlayWidget、removeZone，最后 dispose 编辑器', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = render(<CodePreview filePath="src/a.ts" content={'1\n2\n3'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await openGutter(editor, 1);
    expect(screen.queryByTestId('inline-annotation-zone')).toBeTruthy();
    unmount();
    const removeOverlayIndex = state.events.lastIndexOf('removeOverlay');
    const removeZoneIndex = state.events.findIndex((event) => event.startsWith('removeZone:'));
    const disposeEditorIndex = state.events.findIndex((event) => event.startsWith('disposeEditor:'));
    expect(removeOverlayIndex).toBeGreaterThanOrEqual(0);
    expect(removeZoneIndex).toBeGreaterThanOrEqual(0);
    expect(removeOverlayIndex).toBeLessThan(removeZoneIndex);
    expect(removeZoneIndex).toBeLessThan(disposeEditorIndex);
    expect(editor.removeOverlayHadPanel[0]).toBe(false);
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('T-MIA-WEB5/6 行内相交批注展示、同起点排序、提交保持展开并清空、编辑/删除写回 local', async () => {
    const onConfirm = vi.fn();
    render(<CodePreview filePath="src/a.ts" content={'1\n2\n3\n4\n5\n6\n7\n8\n9\n10'} onConfirm={onConfirm} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await openGutter(editor, 2);
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'first' } });
    fireEvent.click(screen.getByTestId('inline-annotation-submit'));
    expect(screen.getByTestId('inline-annotation-zone')).toBeTruthy();
    expect((screen.getByTestId('inline-annotation-input') as HTMLTextAreaElement).value).toBe('');
    expect(screen.getByTestId('inline-comment-item').textContent).toContain('first');

    // 同区第二行新增
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'second' } });
    fireEvent.click(screen.getByTestId('inline-annotation-submit'));
    expect(screen.getAllByTestId('inline-comment-item')).toHaveLength(2);

    // 编辑
    fireEvent.click(screen.getAllByTestId('inline-comment-edit')[0]);
    fireEvent.change(screen.getByTestId('inline-edit-input'), { target: { value: 'first edited' } });
    fireEvent.click(screen.getByTestId('inline-edit-save'));
    expect(screen.getAllByTestId('inline-comment-item')[0].textContent).toContain('first edited');

    // 删除后其余与选择状态保持
    fireEvent.click(screen.getAllByTestId('inline-comment-delete')[1]);
    expect(screen.getAllByTestId('inline-comment-item')).toHaveLength(1);
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L2');

    fireEvent.click(screen.getByTestId('code-confirm'));
    expect(onConfirm).toHaveBeenCalledWith({
      target: { source: 'code', filePath: 'src/a.ts' },
      comments: [expect.objectContaining({ body: 'first edited' })],
    });
  });

  it('T-MIA-WEB5 Glyph 点击按同起点并集展开；同起点排序', async () => {
    const comments = [
      { ...codeComment('c1', 3, 5), createdAt: '2026-12-14T02:00:00Z' },
      { ...codeComment('c2', 3, 8), createdAt: '2026-12-14T01:00:00Z' },
    ];
    render(
      <CodePreview
        filePath="src/a.ts"
        content={'1\n2\n3\n4\n5\n6\n7\n8\n9'}
        mode="review"
        comments={comments}
        editable
      />,
    );
    const editor = await waitForEditor();
    mousedown(editor, 3, 2);
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L3-L8');
    const items = screen.getAllByTestId('inline-comment-item');
    expect(items.map((item) => item.getAttribute('data-comment-id'))).toEqual(['c2', 'c1']);
    expect(items[0].textContent).toContain('L3-L8');
    expect(items[1].textContent).toContain('L3-L5');
  });

  it('T-MIA-WEB6/7 ready 编辑态 Esc 两级、Cmd/Ctrl+Enter、IME 不提交、收起回调 onActivateComment(null) 并回焦编辑器', async () => {
    const onAddComment = vi.fn();
    const onUpdateComment = vi.fn();
    const onActivateComment = vi.fn();
    const comments = [codeComment('c1', 1, 1, 'existing')];
    render(
      <CodePreview
        filePath="src/a.ts"
        content={'1\n2\n3'}
        mode="review"
        comments={comments}
        editable
        onAddComment={onAddComment}
        onUpdateComment={onUpdateComment}
        onActivateComment={onActivateComment}
      />,
    );
    const editor = await waitForEditor();
    mousedown(editor, 1, 3);
    mouseup();
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-comment-item').textContent).toContain('existing');

    fireEvent.click(screen.getByTestId('inline-comment-edit'));
    fireEvent.change(screen.getByTestId('inline-edit-input'), { target: { value: 'changed' } });
    fireEvent.keyDown(screen.getByTestId('inline-edit-input'), { key: 'Escape' });
    expect(screen.getByTestId('inline-annotation-zone')).toBeTruthy();
    expect(screen.queryByTestId('inline-edit-input')).toBeNull();

    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'new comment' } });
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), {
      key: 'Enter',
      ctrlKey: true,
      isComposing: true,
    });
    expect(onAddComment).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), { key: 'Enter', metaKey: true });
    expect(onAddComment).toHaveBeenCalledWith(expect.objectContaining({ body: 'new comment' }));

    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());
    expect(onActivateComment).toHaveBeenCalledWith(null);
    expect(editor.focus).toHaveBeenCalled();
  });

  it('T-MIA-WEB7 焦点在编辑器正文时 Esc 收起面板并回焦编辑器；编辑态两级 Esc 一致', async () => {
    const onActivateComment = vi.fn();
    render(
      <CodePreview
        filePath="src/a.ts"
        content={'1\n2\n3\n4'}
        mode="review"
        comments={[codeComment('c1', 1, 1, 'editable')]}
        editable
        onActivateComment={onActivateComment}
      />,
    );
    const editor = await waitForEditor();
    mousedown(editor, 1, 3);
    mouseup();
    await screen.findByTestId('inline-annotation-zone');

    // 第一次 Esc（焦点在编辑器，编辑态）：退出编辑，面板保持展开
    fireEvent.click(screen.getByTestId('inline-comment-edit'));
    expect(screen.getByTestId('inline-edit-input')).toBeTruthy();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(screen.getByTestId('inline-annotation-zone')).toBeTruthy();
    expect(screen.queryByTestId('inline-edit-input')).toBeNull();

    // 第二次 Esc：收起面板并回焦编辑器
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());
    expect(editor.focus).toHaveBeenCalled();
    expect(onActivateComment).toHaveBeenCalledWith(null);
  });

  it('T-MIA-WEB9/19 内容缩短后越界锚点不渲染幽灵装饰/Glyph；只读态点击该行 Glyph 不打开面板；定位回执 not-found', async () => {
    const onLocateResult = vi.fn();
    const comments = [codeComment('c1', 12, 12)];
    const { rerender } = render(
      <CodePreview
        filePath="src/a.ts"
        content={Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n')}
        mode="review"
        comments={comments}
        editable
        activeCommentId={null}
        onLocateResult={onLocateResult}
      />,
    );
    const editor = await waitForEditor();
    // 12 行时正常渲染 L12 的批注行与 Glyph
    await waitFor(() => expect(editor.collections[2].last.length).toBe(1));

    // 内容缩短到 2 行：完全越界的 L12 锚点不得被钳制成 L2 幽灵 Glyph/行背景
    rerender(
      <CodePreview
        filePath="src/a.ts"
        content={'line 1\nline 2'}
        mode="review"
        comments={comments}
        editable
        activeCommentId={null}
        onLocateResult={onLocateResult}
      />,
    );
    await waitFor(() => expect(editor.collections[2].last).toEqual([]));
    expect(editor.collections[1].last).toEqual([]);

    cleanup();
    state.createdEditors.length = 0;
    state.createdModels.length = 0;
    resetCodePreviewModels();
    render(
      <CodePreview
        filePath="src/a.ts"
        content={'line 1\nline 2'}
        mode="review"
        comments={comments}
        editable={false}
        activeCommentId="c1"
        onLocateResult={onLocateResult}
      />,
    );
    const readonlyEditor = await waitForEditor();
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'not-found'));
    expect(readonlyEditor.collections[2].last).toEqual([]);
    expect(screen.getByTestId('code-locate-notice').textContent).toContain('位置已变化');
    mousedown(readonlyEditor, 2, 2);
    mouseup();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId('inline-annotation-zone')).toBeNull();
  });

  it('T-MIA-WEB6/19 截断文件部分相交锚点：Glyph 收敛到合法行，点击后展开并列出该批注', async () => {
    const comments = [codeComment('c1', 2, 12, 'truncated tail')];
    render(
      <CodePreview
        filePath="src/a.ts"
        content={'line 1\nline 2'}
        mode="review"
        comments={comments}
        editable
      />,
    );
    const editor = await waitForEditor();
    await waitFor(() => expect(editor.collections[2].last.length).toBe(1));
    expect(editor.collections[2].last[0]).toMatchObject({
      range: { startLineNumber: 2, endLineNumber: 2 },
      options: { glyphMarginClassName: 'zag-annotation-glyph' },
    });
    mousedown(editor, 2, 2);
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L2');
    expect(screen.getByTestId('inline-comment-item').textContent).toContain('truncated tail');
  });

  it('T-MIA-WEB9 内容缩短时活动面板目标与 activeCommentId 同时越界仅回执一次 not-found', async () => {
    const onLocateResult = vi.fn();
    const comments = [codeComment('c1', 8, 10)];
    const { rerender } = render(
      <CodePreview
        filePath="src/a.ts"
        content={Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n')}
        mode="review"
        comments={comments}
        editable
        activeCommentId="c1"
        onLocateResult={onLocateResult}
      />,
    );
    await waitForEditor();
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'located'));
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L8-L10');
    onLocateResult.mockClear();

    rerender(
      <CodePreview
        filePath="src/a.ts"
        content={'line 1\nline 2'}
        mode="review"
        comments={comments}
        editable
        activeCommentId="c1"
        onLocateResult={onLocateResult}
      />,
    );
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'not-found'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    const notFoundCalls = onLocateResult.mock.calls.filter(([, status]) => status === 'not-found');
    expect(notFoundCalls).toHaveLength(1);
    expect(screen.getByTestId('code-locate-notice').textContent).toContain('位置已变化');
  });

  it('T-MIA-WEB8 非空草稿切换目标行 / 关闭批注模式弹确认；取消保留，确认丢弃；Esc 直接丢弃', async () => {
    render(<CodePreview filePath="src/a.ts" content={'1\n2\n3\n4\n5'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await openGutter(editor, 2);
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'draft' } });

    // 切换到另一行 → 确认弹窗
    mousedown(editor, 4, 3);
    mouseup();
    await screen.findByTestId('mock-confirm-dialog');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L2');
    expect((screen.getByTestId('inline-annotation-input') as HTMLTextAreaElement).value).toBe('draft');
    fireEvent.click(screen.getByTestId('mock-confirm-cancel'));
    expect(screen.queryByTestId('mock-confirm-dialog')).toBeNull();
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L2');
    expect((screen.getByTestId('inline-annotation-input') as HTMLTextAreaElement).value).toBe('draft');

    // 确认后切到 L4 且清空草稿
    mousedown(editor, 4, 3);
    mouseup();
    await screen.findByTestId('mock-confirm-dialog');
    fireEvent.click(screen.getByTestId('mock-confirm-ok'));
    await waitFor(() => expect(screen.getByTestId('inline-zone-range').textContent).toBe('L4'));
    expect((screen.getByTestId('inline-annotation-input') as HTMLTextAreaElement).value).toBe('');

    // 关闭批注模式 + 草稿 → 弹确认
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'draft2' } });
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await screen.findByTestId('mock-confirm-dialog');
    expect(screen.getByTestId('inline-annotation-zone')).toBeTruthy();
    fireEvent.click(screen.getByTestId('mock-confirm-ok'));
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());
    expect(screen.getByTestId('code-annotate-toggle').className).not.toContain('bg-primary');

    // 重新开启不自动恢复；Esc 直接丢弃不弹确认
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    expect(screen.queryByTestId('inline-annotation-zone')).toBeNull();
    await openGutter(editor, 1);
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'draft3' } });
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());
    expect(screen.queryByTestId('mock-confirm-dialog')).toBeNull();
  });

  it('T-MIA-WEB14 ViewZone/Overlay 抛错降级为编辑器下方普通区块，能力保留且不回退浮窗', async () => {
    state.failViewZones = true;
    render(<CodePreview filePath="src/a.ts" content={'a\nb'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    mousedown(editor, 1, 3);
    mouseup();
    await screen.findByTestId('code-annotation-fallback');
    expect(screen.getByTestId('inline-annotation-zone')).toBeTruthy();
    expect(screen.queryByTestId('annotation-popup')).toBeNull();
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'still works' } });
    fireEvent.click(screen.getByTestId('inline-annotation-submit'));
    expect(screen.getByTestId('inline-comment-item').textContent).toContain('still works');
    expect(state.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'preview.annotation.zone.fallback', reason: expect.any(String) }),
      'preview.annotation.zone.fallback',
    );
  });

  it('T-MIA-WEB15 工具栏「为所选行添加批注」：可编辑时出现，取正文选区/光标行；只读/评审不出现开关', async () => {
    const { unmount } = render(<CodePreview filePath="src/a.ts" content={'1\n2\n3\n4\n5'} onConfirm={vi.fn()} />);
    await waitForEditor();
    expect(screen.queryByTestId('code-add-annotation')).toBeNull();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    expect(screen.getByTestId('code-add-annotation').textContent).toContain('为所选行添加批注');
    state.selection = { startLineNumber: 2, startColumn: 1, endLineNumber: 4, endColumn: 1 };
    fireEvent.click(screen.getByTestId('code-add-annotation'));
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L2-L4');
    unmount();
    cleanup();
    state.createdEditors.length = 0;
    state.createdModels.length = 0;
    resetCodePreviewModels();
    const review = render(
      <CodePreview
        filePath="src/a.ts"
        content={'1\n2\n3\n4\n5'}
        mode="review"
        comments={[]}
        editable={false}
      />,
    );
    await waitForEditor();
    expect(screen.queryByTestId('code-add-annotation')).toBeNull();
    expect(screen.queryByTestId('code-annotate-toggle')).toBeNull();
    review.rerender(
      <CodePreview
        filePath="src/a.ts"
        content={'1\n2\n3\n4\n5'}
        mode="review"
        comments={[]}
        editable
      />,
    );
    expect(screen.getByTestId('code-add-annotation')).toBeTruthy();
    expect(screen.queryByTestId('code-annotate-toggle')).toBeNull();
  });

  it('T-MIA-WEB19 只读回看：editable=false 无新增入口，点击 Glyph 打开只读面板，可定位回执', async () => {
    const comments = [codeComment('c1', 2, 4, 'readonly comment')];
    const onLocateResult = vi.fn();
    const onAddComment = vi.fn();
    render(
      <CodePreview
        filePath="src/a.ts"
        content={'1\n2\n3\n4\n5'}
        mode="review"
        comments={comments}
        editable={false}
        activeCommentId="c1"
        onAddComment={onAddComment}
        onLocateResult={onLocateResult}
      />,
    );
    const editor = await waitForEditor();
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'located'));
    expect(editor.revealLineInCenter).toHaveBeenCalledWith(2);
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.queryByTestId('inline-annotation-input')).toBeNull();
    expect(screen.queryByTestId('inline-comment-edit')).toBeNull();
    expect(screen.queryByTestId('inline-comment-delete')).toBeNull();
    expect(screen.getByTestId('inline-comment-item').textContent).toContain('readonly comment');
    expect((screen.getByTestId('inline-annotation-close') as HTMLButtonElement)).toBeTruthy();

    fireEvent.click(screen.getByTestId('inline-annotation-close'));
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());
    // 只读态点击已有批注 Glyph 可重新打开只读面板
    mousedown(editor, 2, 2);
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-comment-item').textContent).toContain('readonly comment');
  });

  it('T-MIA-WEB19 activeCommentId 越界回执 not-found 并展示位置已变化，不删除批注', async () => {
    const onLocateResult = vi.fn();
    render(
      <CodePreview
        filePath="src/a.ts"
        content={'1\n2'}
        mode="review"
        comments={[codeComment('c1', 12, 12)]}
        editable={false}
        activeCommentId="c1"
        onLocateResult={onLocateResult}
      />,
    );
    await waitForEditor();
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'not-found'));
    expect(screen.getByTestId('code-locate-notice').textContent).toContain('位置已变化');
    expect(screen.queryByTestId('inline-annotation-zone')).toBeNull();
  });

  it('预览模式底部批注列表点击可定位并展开行内面板', async () => {
    render(<CodePreview filePath="src/a.ts" content={'1\n2\n3\n4'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    expect(editor).toBeTruthy();
    await openGutter(editor, 2);
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'listed' } });
    fireEvent.click(screen.getByTestId('inline-annotation-submit'));
    fireEvent.click(screen.getByTestId('inline-annotation-close'));
    await waitFor(() => expect(screen.queryByTestId('inline-annotation-zone')).toBeNull());
    fireEvent.click(screen.getByTestId('annotation-activate'));
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L2');
    expect(screen.getByTestId('inline-comment-item').textContent).toContain('listed');
  });

  it('T-MIA-WEB5/6 评审行内点击已有批注仅同步选中态：不弹草稿确认、不改目标范围、不丢草稿', async () => {
    const comments = [
      codeComment('c1', 10, 12, 'thread A'),
      codeComment('c2', 14, 15, 'thread B'),
    ];
    function Harness() {
      const [active, setActive] = useState<string | null>(null);
      const [drafts, setDrafts] = useState(0);
      return (
        <div>
          <button type="button" data-testid="draft-count" onClick={() => setDrafts((v) => v + 1)}>
            {drafts}
          </button>
          <CodePreview
            filePath="src/a.ts"
            content={Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n')}
            mode="review"
            comments={comments}
            editable
            activeCommentId={active}
            onActivateComment={setActive}
          />
        </div>
      );
    }
    render(<Harness />);
    const editor = await waitForEditor();
    state.selection = { startLineNumber: 10, startColumn: 1, endLineNumber: 15, endColumn: 1 };
    fireEvent.click(screen.getByTestId('code-add-annotation'));
    await screen.findByTestId('inline-annotation-zone');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L10-L15');
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'keep draft' } });

    // 点击行内 L10-L12 批注：应仅同步 activeCommentId，不触发外部定位/确认弹窗
    const activateButtons = screen.getAllByTestId('inline-comment-activate');
    fireEvent.click(activateButtons[0]);
    await waitFor(() => {
      const item = screen.getAllByTestId('inline-comment-item')[0];
      expect(item.className).toContain('border-warning');
    });
    expect(screen.queryByTestId('mock-confirm-dialog')).toBeNull();
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L10-L15');
    expect((screen.getByTestId('inline-annotation-input') as HTMLTextAreaElement).value).toBe('keep draft');
    expect(screen.getAllByTestId('inline-comment-item')).toHaveLength(2);
    expect(editor.revealLineInCenter).not.toHaveBeenCalledWith(10);
  });

  it('T-MIA-WEB19 activeCommentId 在编辑器 ready 前不误报 not-found；就绪后合法批注仅 located 且无提示条', async () => {
    let releaseLoad: () => void = () => {};
    state.loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    const onLocateResult = vi.fn();
    render(
      <CodePreview
        filePath="src/a.ts"
        content={'1\n2\n3\n4\n5'}
        mode="review"
        comments={[codeComment('c1', 3, 4)]}
        editable
        activeCommentId="c1"
        onLocateResult={onLocateResult}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(state.createdEditors).toHaveLength(0);
    expect(onLocateResult).not.toHaveBeenCalled();
    expect(screen.queryByTestId('code-locate-notice')).toBeNull();

    await act(async () => {
      releaseLoad();
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(onLocateResult).toHaveBeenCalledWith('c1', 'located'));
    expect(onLocateResult).not.toHaveBeenCalledWith('c1', 'not-found');
    expect(screen.queryByTestId('code-locate-notice')).toBeNull();
    await screen.findByTestId('inline-annotation-zone');
  });

  it('只读预览 readOnly 下批注入口仍可用（B2），且 truncated 提示条保留', async () => {
    render(<CodePreview filePath="a.ts" content="x" readOnly truncated onConfirm={vi.fn()} />);
    expect(screen.getByTestId('code-annotate-toggle')).toBeTruthy();
    expect(screen.getByTestId('code-truncated')).toBeTruthy();
  });
});

describe('CodePreview · #767 合并后的批注列表能力', () => {
  beforeEach(resetMocks);

  it('预览模式底部批注列表就地编辑写回 AnnotationBatch', async () => {
    const onConfirm = vi.fn();
    render(<CodePreview filePath="src/a.ts" content={'1\n2\n3'} onConfirm={onConfirm} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await openGutter(editor, 2);
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'original' } });
    fireEvent.click(screen.getByTestId('inline-annotation-submit'));

    fireEvent.click(screen.getByTestId('annotation-edit'));
    fireEvent.change(screen.getByTestId('annotation-edit-input'), { target: { value: 'edited' } });
    fireEvent.click(screen.getByTestId('annotation-save'));
    expect(screen.getByTestId('annotation-item').textContent).toContain('edited');

    fireEvent.click(screen.getByTestId('code-confirm'));
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({
      comments: [expect.objectContaining({ body: 'edited' })],
    }));
  });

  it('预览模式底部批注列表点击越界批注显示位置已变化', async () => {
    const { rerender } = render(<CodePreview filePath="src/a.ts" content={'1\n2\n3\n4\n5'} onConfirm={vi.fn()} />);
    const editor = await waitForEditor();
    fireEvent.click(screen.getByTestId('code-annotate-toggle'));
    await openGutter(editor, 5);
    fireEvent.change(screen.getByTestId('inline-annotation-input'), { target: { value: 'out of range' } });
    fireEvent.click(screen.getByTestId('inline-annotation-submit'));
    fireEvent.click(screen.getByTestId('inline-annotation-close'));

    rerender(<CodePreview filePath="src/a.ts" content={'1\n2'} onConfirm={vi.fn()} />);
    await waitFor(() => expect(state.createdModels[0]?.value).toBe('1\n2'));
    fireEvent.click(screen.getByTestId('annotation-activate'));
    await waitFor(() => expect(screen.getByTestId('annotation-locate-failed').textContent).toContain('位置已变化'));
  });
});
