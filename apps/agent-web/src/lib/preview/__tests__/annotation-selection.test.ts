import { describe, expect, it } from 'vitest';
import {
  annotationSelectionReducer,
  initialAnnotationSelectionState,
  selectionRange,
  type AnnotationSelectionState,
} from '../annotation-selection';

function reduce(
  state: AnnotationSelectionState,
  ...actions: Parameters<typeof annotationSelectionReducer>[1][]
): AnnotationSelectionState {
  return actions.reduce(annotationSelectionReducer, state);
}

describe('annotation-selection (T-MIA5)', () => {
  it('idle → selecting → open（拖拽 clamp 到 lineCount）', () => {
    let state = annotationSelectionReducer(initialAnnotationSelectionState, {
      type: 'gutter-down',
      line: 4,
      lineCount: 10,
      editable: true,
    });
    expect(state.phase).toBe('selecting');
    state = annotationSelectionReducer(state, { type: 'drag-move', line: 7, lineCount: 10 });
    expect(state.focusLine).toBe(7);
    state = annotationSelectionReducer(state, { type: 'drag-move', line: 99, lineCount: 10 });
    expect(state.focusLine).toBe(10);
    state = annotationSelectionReducer(state, { type: 'drag-end', line: 99, lineCount: 10 });
    expect(state.phase).toBe('open');
    expect(selectionRange(state)).toEqual({ startLine: 4, endLine: 10 });
  });

  it('从下往上拖拽归一化范围', () => {
    let state = annotationSelectionReducer(initialAnnotationSelectionState, {
      type: 'gutter-down',
      line: 8,
      lineCount: 10,
      editable: true,
    });
    state = annotationSelectionReducer(state, { type: 'drag-move', line: 2, lineCount: 10 });
    state = annotationSelectionReducer(state, { type: 'drag-end', line: 2, lineCount: 10 });
    expect(selectionRange(state)).toEqual({ startLine: 2, endLine: 8 });
  });

  it('Shift + 点击以锚点扩展（正反方向），无锚点时单行并建立锚点', () => {
    const base = reduce(
      initialAnnotationSelectionState,
      { type: 'gutter-down', line: 5, lineCount: 10, editable: true },
      { type: 'drag-end', line: 5, lineCount: 10 },
    );
    const forward = reduce(base, { type: 'shift-click', line: 8, lineCount: 10, editable: true });
    expect(selectionRange(forward)).toEqual({ startLine: 5, endLine: 8 });
    const backward = reduce(base, { type: 'shift-click', line: 2, lineCount: 10, editable: true });
    expect(selectionRange(backward)).toEqual({ startLine: 2, endLine: 5 });
    const noAnchor = reduce(initialAnnotationSelectionState, {
      type: 'shift-click',
      line: 6,
      lineCount: 10,
      editable: true,
    });
    expect(noAnchor.phase).toBe('open');
    expect(selectionRange(noAnchor)).toEqual({ startLine: 6, endLine: 6 });
    expect(noAnchor.anchorLine).toBe(6);
  });

  it('只读态不进入 selecting；glyph / locate 只读可打开', () => {
    const readonlyDown = annotationSelectionReducer(initialAnnotationSelectionState, {
      type: 'gutter-down',
      line: 3,
      lineCount: 10,
      editable: false,
    });
    expect(readonlyDown.phase).toBe('idle');
    const glyph = annotationSelectionReducer(initialAnnotationSelectionState, {
      type: 'glyph-open',
      line: 3,
      lineCount: 10,
      range: { startLine: 3, endLine: 6 },
    });
    expect(glyph.phase).toBe('open');
    expect(selectionRange(glyph)).toEqual({ startLine: 3, endLine: 6 });
    const readonlyToolbar = annotationSelectionReducer(initialAnnotationSelectionState, {
      type: 'toolbar',
      range: { startLine: 2, endLine: 2 },
      lineCount: 10,
      editable: false,
    });
    expect(readonlyToolbar.phase).toBe('idle');
    const locate = annotationSelectionReducer(initialAnnotationSelectionState, {
      type: 'locate',
      range: { startLine: 4, endLine: 4 },
      lineCount: 10,
    });
    expect(locate.phase).toBe('open');
  });

  it('Esc / blur(selecting) / annotate-off 回 idle；open 时 blur 保持展开', () => {
    const selecting = annotationSelectionReducer(initialAnnotationSelectionState, {
      type: 'gutter-down',
      line: 2,
      lineCount: 10,
      editable: true,
    });
    expect(annotationSelectionReducer(selecting, { type: 'esc' }).phase).toBe('idle');
    expect(annotationSelectionReducer(selecting, { type: 'blur' }).phase).toBe('idle');
    expect(annotationSelectionReducer(selecting, { type: 'annotate-off' }).phase).toBe('idle');

    const open = annotationSelectionReducer(selecting, { type: 'drag-end', line: 2, lineCount: 10 });
    expect(annotationSelectionReducer(open, { type: 'blur' }).phase).toBe('open');
    expect(annotationSelectionReducer(open, { type: 'annotate-off' }).phase).toBe('idle');
    expect(annotationSelectionReducer(open, { type: 'esc' }).phase).toBe('idle');
  });
});
