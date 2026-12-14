import type { AnnotationTargetSource, LineRange } from './types';
import { clampLineRange, normalizeLineRange } from './annotation-range';

/**
 * 行选择纯状态机（提案 §5.2）。
 * 各阶段：idle / selecting / open；选择范围只保存 anchorLine/focusLine，展示时归一化。
 */
export type AnnotationSelectionPhase = 'idle' | 'selecting' | 'open';

export interface AnnotationSelectionState {
  phase: AnnotationSelectionPhase;
  anchorLine: number | null;
  focusLine: number | null;
  source: AnnotationTargetSource | null;
}

export const initialAnnotationSelectionState: AnnotationSelectionState = {
  phase: 'idle',
  anchorLine: null,
  focusLine: null,
  source: null,
};

export type AnnotationSelectionAction =
  | { type: 'gutter-down'; line: number; lineCount: number; editable: boolean; shiftKey?: boolean }
  | { type: 'drag-move'; line: number; lineCount: number }
  | { type: 'drag-end'; line?: number; lineCount: number }
  | { type: 'shift-click'; line: number; lineCount: number; editable: boolean }
  | { type: 'glyph-open'; line: number; lineCount: number; range?: LineRange }
  | { type: 'locate'; range: LineRange; lineCount: number }
  | { type: 'toolbar'; range: LineRange; lineCount: number; editable: boolean }
  | { type: 'restore'; state: AnnotationSelectionState }
  | { type: 'esc' }
  | { type: 'blur' }
  | { type: 'annotate-off' }
  | { type: 'close' };

function clampLine(line: number, lineCount: number): number {
  const max = Math.max(1, Math.floor(Number.isFinite(lineCount) ? lineCount : 1));
  if (!Number.isFinite(line)) return 1;
  return Math.min(Math.max(1, Math.floor(line)), max);
}

function openState(range: LineRange, source: AnnotationTargetSource, anchorLine?: number, focusLine?: number): AnnotationSelectionState {
  const normalized = normalizeLineRange(range.startLine, range.endLine);
  return {
    phase: 'open',
    anchorLine: anchorLine ?? normalized.startLine,
    focusLine: focusLine ?? normalized.endLine,
    source,
  };
}

export function annotationSelectionReducer(
  state: AnnotationSelectionState,
  action: AnnotationSelectionAction,
): AnnotationSelectionState {
  switch (action.type) {
    case 'gutter-down': {
      if (!action.editable) return state;
      const line = clampLine(action.line, action.lineCount);
      if (action.shiftKey && state.anchorLine !== null) {
        const range = normalizeLineRange(state.anchorLine, line);
        const clamped = clampLineRange(range, action.lineCount);
        return openState(clamped, 'gutter', state.anchorLine, line);
      }
      return {
        phase: 'selecting',
        anchorLine: line,
        focusLine: line,
        source: 'gutter',
      };
    }
    case 'shift-click': {
      if (!action.editable) return state;
      const line = clampLine(action.line, action.lineCount);
      if (state.anchorLine !== null) {
        const clamped = clampLineRange(normalizeLineRange(state.anchorLine, line), action.lineCount);
        return openState(clamped, 'gutter', state.anchorLine, line);
      }
      return openState({ startLine: line, endLine: line }, 'gutter', line, line);
    }
    case 'drag-move': {
      if (state.phase !== 'selecting' || state.anchorLine === null) return state;
      const line = clampLine(action.line, action.lineCount);
      if (line === state.focusLine) return state;
      return { ...state, focusLine: line };
    }
    case 'drag-end': {
      if (state.phase !== 'selecting' || state.anchorLine === null) return state;
      const finalLine = action.line !== undefined ? action.line : state.focusLine ?? state.anchorLine;
      const line = clampLine(finalLine, action.lineCount);
      const range = clampLineRange(normalizeLineRange(state.anchorLine, line), action.lineCount);
      return openState(range, 'gutter', state.anchorLine, line);
    }
    case 'glyph-open': {
      const line = clampLine(action.line, action.lineCount);
      const range = action.range
        ? clampLineRange(normalizeLineRange(action.range.startLine, action.range.endLine), action.lineCount)
        : { startLine: line, endLine: line };
      return openState(range, 'glyph', line, range.endLine);
    }
    case 'locate': {
      const range = clampLineRange(normalizeLineRange(action.range.startLine, action.range.endLine), action.lineCount);
      return openState(range, 'locate', range.startLine, range.endLine);
    }
    case 'toolbar': {
      if (!action.editable) return state;
      const range = clampLineRange(normalizeLineRange(action.range.startLine, action.range.endLine), action.lineCount);
      return openState(range, 'toolbar', range.startLine, range.endLine);
    }
    case 'restore':
      return action.state;
    case 'esc':
    case 'close':
      // 保留最近一次锚点供下一次 Shift+点击连选使用；范围本身不再展示
      return { ...initialAnnotationSelectionState, anchorLine: state.anchorLine };
    case 'annotate-off':
      return initialAnnotationSelectionState;
    case 'blur':
      // window blur 只取消尚未收敛的 selecting；已展开的 panel 不因切窗而关闭
      if (state.phase === 'selecting') return initialAnnotationSelectionState;
      return state;
    default:
      return state;
  }
}

/** 从状态读取归一化后的行范围；idle 返回 null */
export function selectionRange(state: AnnotationSelectionState): LineRange | null {
  if (state.phase === 'idle' || state.anchorLine === null || state.focusLine === null) return null;
  return normalizeLineRange(state.anchorLine, state.focusLine);
}
