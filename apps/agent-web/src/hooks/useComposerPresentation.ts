import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  deriveComposerDraftSummary,
  hasActiveComposerLocks,
  reduceComposerPresentation,
  type ComposerDraftSummary,
  type ComposerInteractionLocks,
  type ComposerPresentationEvent,
  type ComposerPresentationInput,
  type ComposerPresentationMode,
} from '@/lib/composer-presentation';
import { useSoftKeyboardSignal } from './useSoftKeyboardSignal';

export interface ComposerPartLike {
  id: string;
  type?: string;
}

export interface UseComposerPresentationOptions {
  sessionId?: string;
  disabled: boolean;
  text: string;
  parts: ReadonlyArray<ComposerPartLike>;
  containerRef: RefObject<HTMLElement | null>;
  /** 内联命令建议打开态（属编辑器拥有的内部选择交互） */
  commandSuggestOpen: boolean;
  /** 语音转写进行中（status !== idle） */
  dictationActive: boolean;
  onDismissOverlay?: () => void;
  getTextarea?: () => HTMLTextAreaElement | null;
}

export interface UseComposerPresentationResult {
  mode: ComposerPresentationMode;
  draftSummary: ComposerDraftSummary;
  locks: ComposerInteractionLocks;
  canCollapse: boolean;
  collapseDisabledReason: string | null;
  /** INPUT_FOCUS_OR_TAP */
  expand: () => void;
  /** 从只读草稿摘要条展开并恢复焦点/选区 */
  expandAndFocus: () => void;
  /** 显式收起（锁存续时被 reducer 拒绝） */
  collapse: () => void;
  setOverlayOpen: (key: string, open: boolean) => void;
  setNativePickerActive: (active: boolean) => void;
  setComposing: (active: boolean) => void;
  notifySubmitSettled: (
    payload: { clearedSubmittedContent: boolean; hasNewDraft: boolean },
    options?: {
      commandSuggestClosedBySubmit?: boolean;
      dictationResetBySubmit?: boolean;
    },
  ) => void;
  notifyRefillOrPartInjected: () => void;
  handlePointerEnter: () => void;
  handlePointerLeave: () => void;
}

interface LatestState {
  disabled: boolean;
  hasDraft: boolean;
  draftSummary: ComposerDraftSummary;
  commandSuggestOpen: boolean;
  dictationActive: boolean;
}

/**
 * 输入区呈现状态的 React/DOM 适配边界：
 * 不重复实现状态机规则，只负责收集 DOM 交互锁并执行 reducer 输出的副作用意图。
 */
export function useComposerPresentation(
  options: UseComposerPresentationOptions,
): UseComposerPresentationResult {
  const {
    sessionId,
    disabled,
    text,
    parts,
    containerRef,
    commandSuggestOpen,
    dictationActive,
    onDismissOverlay,
    getTextarea,
  } = options;

  const draftSummary = useMemo(
    () => deriveComposerDraftSummary(text, parts),
    [text, parts],
  );
  const hasDraft = draftSummary.hasText || draftSummary.partCount > 0;

  const [mode, setMode] = useState<ComposerPresentationMode>('collapsed');
  const modeRef = useRef<ComposerPresentationMode>('collapsed');
  const [overlayKeys, setOverlayKeys] = useState<Set<string>>(() => new Set());
  const overlayKeysRef = useRef<Set<string>>(new Set());
  const [nativePickerActive, setNativePickerActiveState] = useState(false);
  const nativePickerRef = useRef(false);
  const [isComposing, setIsComposingState] = useState(false);
  const isComposingRef = useRef(false);
  const [pointerInsideComposer, setPointerInsideComposerState] = useState(false);
  const pointerInsideRef = useRef(false);
  const [focusWithinComposer, setFocusWithinComposerState] = useState(false);
  const focusWithinRef = useRef(false);
  const suppressFocusLeaveRef = useRef(false);
  const pendingFocusRef = useRef(false);
  const savedSelectionRef = useRef<{ start: number; end: number } | null>(null);

  const latestRef = useRef<LatestState>({
    disabled,
    hasDraft,
    draftSummary,
    commandSuggestOpen,
    dictationActive,
  });
  const callbacksRef = useRef({ containerRef, onDismissOverlay, getTextarea });

  useEffect(() => {
    latestRef.current = {
      disabled,
      hasDraft,
      draftSummary,
      commandSuggestOpen,
      dictationActive,
    };
    callbacksRef.current = { containerRef, onDismissOverlay, getTextarea };
  });

  const updatePointerInside = useCallback((inside: boolean) => {
    pointerInsideRef.current = inside;
    setPointerInsideComposerState((prev) => (prev === inside ? prev : inside));
  }, []);

  const updateFocusWithin = useCallback((within: boolean) => {
    focusWithinRef.current = within;
    setFocusWithinComposerState((prev) => (prev === within ? prev : within));
  }, []);

  const buildLocks = useCallback((): ComposerInteractionLocks => {
    return {
      focusWithinComposer: focusWithinRef.current,
      registeredOverlayOpenCount:
        overlayKeysRef.current.size +
        (latestRef.current.commandSuggestOpen ? 1 : 0),
      nativePickerActive: nativePickerRef.current,
      dictationActive: latestRef.current.dictationActive,
      isComposing: isComposingRef.current,
      pointerInsideComposer: pointerInsideRef.current,
    };
  }, []);

  const buildInput = useCallback((): ComposerPresentationInput => {
    const latest = latestRef.current;
    return {
      disabled: latest.disabled,
      hasDraft: latest.hasDraft,
      draftSummary: latest.draftSummary,
      locks: buildLocks(),
    };
  }, [buildLocks]);

  const releaseFocus = useCallback(() => {
    if (typeof document === 'undefined') return;
    const textarea = callbacksRef.current.getTextarea?.() ?? null;
    // 无论当前 activeElement 是否已移到收起按钮等内部控件，都从 textarea 快照选区
    if (textarea) {
      const start =
        typeof textarea.selectionStart === 'number'
          ? textarea.selectionStart
          : textarea.value.length;
      const end = typeof textarea.selectionEnd === 'number' ? textarea.selectionEnd : start;
      savedSelectionRef.current = { start, end };
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      const container = callbacksRef.current.containerRef?.current ?? null;
      const inside =
        Boolean(container?.contains(active)) ||
        Boolean(active.closest?.('[data-slot="dialog-content"]'));
      if (inside) active.blur();
    }
  }, []);

  const runEvent = useCallback(
    (
      event: ComposerPresentationEvent,
      lockOverrides?: (locks: ComposerInteractionLocks) => Partial<ComposerInteractionLocks>,
    ) => {
      const input = buildInput();
      if (lockOverrides) {
        input.locks = { ...input.locks, ...lockOverrides(input.locks) };
      }
      const currentMode = modeRef.current;
      const next = reduceComposerPresentation({ mode: currentMode }, input, event);
      if (next.mode !== currentMode) {
        modeRef.current = next.mode;
        setMode(next.mode);
      }
      if (next.effect === 'dismissOverlay') {
        callbacksRef.current.onDismissOverlay?.();
      } else if (next.effect === 'releaseFocus') {
        releaseFocus();
      }
      return next;
    },
    [buildInput, releaseFocus],
  );

  const expand = useCallback(() => {
    runEvent({ type: 'INPUT_FOCUS_OR_TAP' });
  }, [runEvent]);

  const expandAndFocus = useCallback(() => {
    pendingFocusRef.current = true;
    runEvent({ type: 'INPUT_FOCUS_OR_TAP' });
  }, [runEvent]);

  const collapse = useCallback(() => {
    runEvent({ type: 'EXPLICIT_COLLAPSE' });
  }, [runEvent]);

  const setOverlayOpen = useCallback((key: string, open: boolean) => {
    if (overlayKeysRef.current.has(key) === open) return;
    const next = new Set(overlayKeysRef.current);
    if (open) next.add(key);
    else next.delete(key);
    overlayKeysRef.current = next;
    setOverlayKeys(next);
  }, []);

  const setNativePickerActive = useCallback((active: boolean) => {
    if (nativePickerRef.current === active) return;
    nativePickerRef.current = active;
    setNativePickerActiveState(active);
  }, []);

  const setComposing = useCallback((active: boolean) => {
    if (isComposingRef.current === active) return;
    isComposingRef.current = active;
    setIsComposingState(active);
  }, []);

  const notifySubmitSettled = useCallback(
    (
      payload: { clearedSubmittedContent: boolean; hasNewDraft: boolean },
      options?: {
        commandSuggestClosedBySubmit?: boolean;
        dictationResetBySubmit?: boolean;
      },
    ) => {
      runEvent(
        {
          type: 'SUBMIT_SETTLED',
          clearedSubmittedContent: payload.clearedSubmittedContent,
          hasNewDraft: payload.hasNewDraft,
        },
        () => {
          const overrides: Partial<ComposerInteractionLocks> = {};
          if (options?.commandSuggestClosedBySubmit) {
            // 忽略提交时同步 setShowSuggest(false) 关闭的命令建议锁，
            // 但保留最新 overlayKeysRef（如 pending 期间打开的模式/模型弹窗）
            overrides.registeredOverlayOpenCount =
              overlayKeysRef.current.size;
          }
          if (options?.dictationResetBySubmit) {
            overrides.dictationActive = false;
          }
          return Object.keys(overrides).length > 0 ? overrides : {};
        },
      );
    },
    [runEvent],
  );

  const notifyRefillOrPartInjected = useCallback(() => {
    runEvent({ type: 'REFILL_OR_PART_INJECTED' });
  }, [runEvent]);

  const handlePointerEnter = useCallback(() => {
    updatePointerInside(true);
  }, [updatePointerInside]);

  const handlePointerLeave = useCallback(() => {
    updatePointerInside(false);
  }, [updatePointerInside]);

  // 移动端软键盘收起只读信号：仅展开态按需订阅
  useSoftKeyboardSignal({
    active: mode === 'expanded',
    onDismissed: () => {
      runEvent({ type: 'SOFT_KEYBOARD_DISMISSED' });
    },
  });

  // 会话切换：按 sessionId 重置呈现状态与交互锁（不重放上一会话展开态）
  const prevSessionRef = useRef(sessionId);
  useEffect(() => {
    if (prevSessionRef.current === sessionId) return;
    prevSessionRef.current = sessionId;
    overlayKeysRef.current = new Set();
    setOverlayKeys(overlayKeysRef.current);
    nativePickerRef.current = false;
    setNativePickerActiveState(false);
    isComposingRef.current = false;
    setIsComposingState(false);
    updateFocusWithin(false);
    updatePointerInside(false);
    pendingFocusRef.current = false;
    savedSelectionRef.current = null;
    runEvent({ type: 'SESSION_CHANGED' });
  }, [sessionId, runEvent, updateFocusWithin, updatePointerInside]);

  // 禁用态变化：expanded -> collapsed 收敛并保留草稿摘要
  const prevDisabledRef = useRef(disabled);
  useEffect(() => {
    if (prevDisabledRef.current === disabled) return;
    prevDisabledRef.current = disabled;
    runEvent({ type: 'DISABLED_CHANGED', disabled });
  }, [disabled, runEvent]);

  // 文件选择器锁：窗口重新聚焦返回后释放
  useEffect(() => {
    if (!nativePickerActive || typeof window === 'undefined') return;
    const handleWindowFocus = () => setNativePickerActive(false);
    window.addEventListener('focus', handleWindowFocus);
    return () => window.removeEventListener('focus', handleWindowFocus);
  }, [nativePickerActive, setNativePickerActive]);

  // 摘要条/回填展开后恢复焦点与选区
  useEffect(() => {
    if (mode !== 'expanded' || !pendingFocusRef.current) return;
    pendingFocusRef.current = false;
    const textarea = callbacksRef.current.getTextarea?.() ?? null;
    if (!textarea) return;
    textarea.focus();
    const selection = savedSelectionRef.current;
    if (selection) {
      const start = Math.min(selection.start, textarea.value.length);
      const end = Math.min(selection.end, textarea.value.length);
      try {
        textarea.setSelectionRange(start, end);
      } catch {
        // 某些环境不支持选区恢复
      }
    }
  }, [mode]);

  // DOM 交互守卫：pointerdown capture 单次手势消费 / focusout 微任务稳定 / Esc 浮层优先
  const isInsideComposerDomain = useCallback((target: EventTarget | null): boolean => {
    if (!(target instanceof Node)) return false;
    const container = callbacksRef.current.containerRef?.current ?? null;
    if (container?.contains(target)) return true;
    if (target instanceof Element) {
      if (target.closest('[data-testid="command-suggest"]')) return true;
      if (target.closest('[data-slot="dialog-content"]')) return true;
    }
    return false;
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;

    const handlePointerDown = (event: Event) => {
      const target = event.target;
      const container = callbacksRef.current.containerRef?.current ?? null;
      const insideComposer = Boolean(
        container && target instanceof Node && container.contains(target),
      );
      updatePointerInside(insideComposer);
      // 指针手势内的焦点瞬移/控件禁用失焦不视为离开编辑器（同手势单层消费）
      suppressFocusLeaveRef.current = true;
      if (insideComposer) return;

      const targetElement = target instanceof Element ? target : null;
      const insideDialogContent = Boolean(
        targetElement?.closest('[data-slot="dialog-content"]'),
      );
      if (insideDialogContent) {
        return;
      }

      runEvent({ type: 'OUTSIDE_POINTER_DOWN', insideComposer: false });
    };

    const handleFocusIn = (event: Event) => {
      updateFocusWithin(isInsideComposerDomain(event.target));
    };

    const handleFocusOut = (event: Event) => {
      // 同一次指针/浮层交互（含禁用失焦、弹窗焦点回退）内不把瞬态焦点变化判为离开
      if (suppressFocusLeaveRef.current) return;
      const focusEvent = event as FocusEvent;
      if (isInsideComposerDomain(focusEvent.relatedTarget)) return;
      queueMicrotask(() => {
        if (typeof document === 'undefined') return;
        const active = document.activeElement;
        if (isInsideComposerDomain(active)) return;
        updateFocusWithin(false);
        runEvent({ type: 'FOCUS_LEFT_COMPOSER' });
      });
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      // 键盘导航（如 Tab）重新开启焦点离开判定
      suppressFocusLeaveRef.current = false;
      if (event.key !== 'Escape') return;
      runEvent({ type: 'KEY_ESCAPE' });
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('focusout', handleFocusOut, true);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('focusin', handleFocusIn, true);
      document.removeEventListener('focusout', handleFocusOut, true);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isInsideComposerDomain, runEvent, updateFocusWithin, updatePointerInside]);

  const overlayOpenCount =
    overlayKeys.size + (commandSuggestOpen ? 1 : 0);
  const locks: ComposerInteractionLocks = {
    focusWithinComposer,
    registeredOverlayOpenCount: overlayOpenCount,
    nativePickerActive,
    dictationActive,
    isComposing,
    pointerInsideComposer,
  };
  const canCollapse = !hasActiveComposerLocks(locks);
  let collapseDisabledReason: string | null = null;
  if (!canCollapse) {
    if (dictationActive) collapseDisabledReason = '语音转写进行中，请先结束或取消录音';
    else if (isComposing) collapseDisabledReason = '输入法组合输入中，请先完成输入';
    else if (nativePickerActive) collapseDisabledReason = '系统选择器打开中';
    else if (commandSuggestOpen) collapseDisabledReason = '请先关闭命令建议';
    else collapseDisabledReason = '请先关闭打开的选择弹窗';
  }

  return {
    mode,
    draftSummary,
    locks,
    canCollapse,
    collapseDisabledReason,
    expand,
    expandAndFocus,
    collapse,
    setOverlayOpen,
    setNativePickerActive,
    setComposing,
    notifySubmitSettled,
    notifyRefillOrPartInjected,
    handlePointerEnter,
    handlePointerLeave,
  };
}
