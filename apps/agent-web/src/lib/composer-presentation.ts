/**
 * 会话输入区呈现状态机（纯逻辑，零 DOM/React 依赖）。
 *
 * 折叠/展开只是运行态呈现，不卸载输入控件、不改变草稿与业务回调语义。
 * 详见 docs/engineering/proposals/20261228-feat-collapsible-session-composer.md §3.2/§5.1。
 */

export type ComposerPresentationMode = 'collapsed' | 'expanded';

export interface ComposerDraftSummary {
  hasText: boolean;
  /** 仅首行截断摘要，用于折叠态只读摘要条（不复制片段正文） */
  textPreview: string;
  textLength: number;
  partCount: number;
  hasAttachments: boolean;
}

export interface ComposerInteractionLocks {
  focusWithinComposer: boolean;
  /** 模式/模型模态弹窗、内联命令建议等编辑器拥有的内部选择交互 */
  registeredOverlayOpenCount: number;
  /** 原生 <select> 系统选择器、隐藏 file input 文件选择器打开中 */
  nativePickerActive: boolean;
  /** useDictation 状态非 idle */
  dictationActive: boolean;
  /** IME 组合输入 */
  isComposing: boolean;
  pointerInsideComposer: boolean;
}

export interface ComposerPresentationInput {
  disabled: boolean;
  /** 非空文本或任一片段 */
  hasDraft: boolean;
  draftSummary: ComposerDraftSummary;
  locks: ComposerInteractionLocks;
}

export type ComposerPresentationEffect = 'noop' | 'dismissOverlay' | 'releaseFocus';

export interface ComposerPresentationState {
  mode: ComposerPresentationMode;
}

export interface ComposerPresentationResult {
  mode: ComposerPresentationMode;
  effect: ComposerPresentationEffect;
}

export type ComposerPresentationEvent =
  | { type: 'MOUNT' }
  | { type: 'INPUT_FOCUS_OR_TAP' }
  | { type: 'OUTSIDE_POINTER_DOWN'; insideComposer?: boolean }
  | { type: 'FOCUS_LEFT_COMPOSER' }
  | { type: 'SOFT_KEYBOARD_DISMISSED' }
  | { type: 'EXPLICIT_COLLAPSE' }
  | { type: 'SUBMIT_SETTLED'; clearedSubmittedContent: boolean; hasNewDraft: boolean }
  | { type: 'REFILL_OR_PART_INJECTED' }
  | { type: 'SESSION_CHANGED' }
  | { type: 'DISABLED_CHANGED'; disabled: boolean }
  | { type: 'KEY_ESCAPE' };

const PREVIEW_MAX_LENGTH = 80;

export function createInitialComposerPresentation(
  _input?: ComposerPresentationInput,
): ComposerPresentationResult {
  return { mode: 'collapsed', effect: 'noop' };
}

/** 草稿摘要：仅首行截断预览 + 长度 + 片段计数，不复制片段内容 */
export function deriveComposerDraftSummary(
  text: string,
  parts: ReadonlyArray<{ id?: string; type?: string; text?: string }>,
): ComposerDraftSummary {
  const raw = typeof text === 'string' ? text : '';
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? '';
  const textPreview =
    firstLine.length > PREVIEW_MAX_LENGTH
      ? `${firstLine.slice(0, PREVIEW_MAX_LENGTH)}…`
      : firstLine;
  const partCount = parts.length;
  return {
    hasText: raw.trim().length > 0,
    textPreview,
    textLength: raw.length,
    partCount,
    hasAttachments: partCount > 0,
  };
}

/** 是否仍有进行中的内部交互锁（语音 / IME / 原生选择器 / 内部浮层） */
export function hasActiveComposerLocks(locks: ComposerInteractionLocks): boolean {
  return (
    locks.dictationActive ||
    locks.isComposing ||
    locks.nativePickerActive ||
    locks.registeredOverlayOpenCount > 0
  );
}

function collapseFrom(
  state: ComposerPresentationState,
  effect: ComposerPresentationEffect,
): ComposerPresentationResult {
  return {
    mode: 'collapsed',
    effect: state.mode === 'expanded' ? effect : 'noop',
  };
}

export function reduceComposerPresentation(
  state: ComposerPresentationState,
  input: ComposerPresentationInput,
  event: ComposerPresentationEvent,
): ComposerPresentationResult {
  const locks = input.locks;

  const disabled =
    event.type === 'DISABLED_CHANGED' ? event.disabled || input.disabled : input.disabled;

  // 不可发送态固定折叠且拒绝展开；仍保留草稿摘要（不丢内容）
  if (disabled) {
    if (event.type === 'SUBMIT_SETTLED' || event.type === 'EXPLICIT_COLLAPSE' || event.type === 'DISABLED_CHANGED' || event.type === 'KEY_ESCAPE') {
      return collapseFrom(state, 'releaseFocus');
    }
    return { mode: 'collapsed', effect: 'noop' };
  }

  switch (event.type) {
    case 'MOUNT':
    case 'SESSION_CHANGED':
      return { mode: 'collapsed', effect: 'noop' };

    case 'DISABLED_CHANGED':
      // disabled=false 不自动展开，等待下一次聚焦/回填
      return { mode: state.mode, effect: 'noop' };

    case 'INPUT_FOCUS_OR_TAP':
    case 'REFILL_OR_PART_INJECTED':
      return { mode: 'expanded', effect: 'noop' };

    case 'OUTSIDE_POINTER_DOWN': {
      if (event.insideComposer) {
        return { mode: state.mode, effect: 'noop' };
      }
      if (locks.registeredOverlayOpenCount > 0) {
        // 先关闭内部选择交互并消费本次指针手势，不在同一次手势中连带收起
        return { mode: state.mode, effect: 'dismissOverlay' };
      }
      if (state.mode !== 'expanded') {
        return { mode: state.mode, effect: 'noop' };
      }
      const safeToCollapse =
        !input.hasDraft &&
        !locks.dictationActive &&
        !locks.isComposing &&
        !locks.nativePickerActive &&
        !locks.pointerInsideComposer &&
        locks.registeredOverlayOpenCount === 0;
      if (safeToCollapse) {
        return { mode: 'collapsed', effect: 'releaseFocus' };
      }
      return { mode: 'expanded', effect: 'noop' };
    }

    case 'FOCUS_LEFT_COMPOSER':
    case 'SOFT_KEYBOARD_DISMISSED': {
      if (state.mode !== 'expanded') {
        return { mode: state.mode, effect: 'noop' };
      }
      const safeToCollapse =
        !input.hasDraft &&
        !locks.dictationActive &&
        !locks.isComposing &&
        !locks.nativePickerActive &&
        locks.registeredOverlayOpenCount === 0;
      if (safeToCollapse) {
        return { mode: 'collapsed', effect: 'noop' };
      }
      return { mode: 'expanded', effect: 'noop' };
    }

    case 'EXPLICIT_COLLAPSE': {
      const denied = hasActiveComposerLocks(locks);
      if (denied) {
        return { mode: state.mode, effect: 'noop' };
      }
      return collapseFrom(state, 'releaseFocus');
    }

    case 'SUBMIT_SETTLED': {
      const canCollapse =
        event.clearedSubmittedContent &&
        !event.hasNewDraft &&
        !locks.dictationActive &&
        !locks.nativePickerActive &&
        locks.registeredOverlayOpenCount === 0;
      if (canCollapse) {
        return collapseFrom(state, 'releaseFocus');
      }
      return { mode: 'expanded', effect: 'noop' };
    }

    case 'KEY_ESCAPE': {
      if (locks.registeredOverlayOpenCount > 0) {
        return { mode: state.mode, effect: 'dismissOverlay' };
      }
      if (state.mode !== 'expanded') {
        return { mode: state.mode, effect: 'noop' };
      }
      const safeToCollapse = !input.hasDraft && !hasActiveComposerLocks(locks);
      if (safeToCollapse) {
        return { mode: 'collapsed', effect: 'releaseFocus' };
      }
      return { mode: 'expanded', effect: 'noop' };
    }

    default:
      return { mode: state.mode, effect: 'noop' };
  }
}
