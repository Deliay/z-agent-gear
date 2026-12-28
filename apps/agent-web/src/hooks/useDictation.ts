import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  applyDictation,
  dictationEditOverlapsRange,
  dictationErrorMessage,
  getSpeechRecognitionCtor,
  isDictationSupported,
  revertDictation,
  shiftDictationRange,
  truncateDictationSegment,
  type DictationRange,
} from '@/lib/dictation';

export type DictationStatus = 'idle' | 'requesting' | 'recording';

export interface UseDictationOptions {
  /** 当前受控输入框文本 */
  value: string;
  /** 读取当前光标位置（缺省追加到末尾） */
  getCaret?: () => number;
  /** 读取输入框元素（用于监听 selectionchange，跟踪录音中光标移动） */
  getElement?: () => HTMLElement | null;
  /** 转写写回入口：组件据此更新受控文本并恢复光标 */
  onValueChange: (value: string, caret: number) => void;
  /** 切换会话时自动停止（保留已转写内容，不产生悬挂录音） */
  sessionId?: string;
  disabled?: boolean;
}

export interface UseDictationResult {
  supported: boolean;
  status: DictationStatus;
  start: () => void;
  stop: () => void;
  cancel: () => void;
  /** 发送/清空等场景：停止录音并丢弃区间状态（不回退已写入文本） */
  reset: () => void;
  /** 录音期间用户手动编辑：迁移已插入区间（不破坏手动编辑内容） */
  handleManualChange: (previousValue: string, nextValue: string, caret?: number) => void;
  /** 录音期间光标移动：移动到区间外时重定位锚点（D26） */
  handleSelectionChange: (caret: number) => void;
}

interface DictationSession {
  range: DictationRange;
  committed: string;
  interim: string;
}

const MAX_EMPTY_RESTARTS = 3;

/**
 * 浏览器原生语音输入生命周期（提案 §5.4 / D26）。
 *
 * - 启动前记录光标锚点，interim 原位替换、final 定稿推进；
 * - `stop()` 保留全部已定稿文字，`cancel()` 按区间差量回退；
 * - 识别器在组件卸载/切换会话时 abort 释放，避免悬挂录音；
 * - 权限拒绝 / 无语音 / 网络异常走 sonner Toast，不阻塞手动输入。
 */
export function useDictation({
  value,
  getCaret,
  getElement,
  onValueChange,
  sessionId,
  disabled = false,
}: UseDictationOptions): UseDictationResult {
  const supported = useMemo(() => isDictationSupported(), []);
  const [status, setStatus] = useState<DictationStatus>('idle');

  const recognitionRef = useRef<SpeechRecognition | null>(null);
  const sessionRef = useRef<DictationSession | null>(null);
  const statusRef = useRef<DictationStatus>('idle');
  const valueRef = useRef(value);
  const getCaretRef = useRef(getCaret);
  const getElementRef = useRef(getElement);
  const onValueChangeRef = useRef(onValueChange);
  const stoppedRef = useRef(false);
  const cancelledRef = useRef(false);
  const gotResultRef = useRef(false);
  const emptyRestartsRef = useRef(0);

  // refs 同步放在 effect 中，避免渲染期写 ref（react-hooks/refs）
  useEffect(() => {
    valueRef.current = value;
    getCaretRef.current = getCaret;
    getElementRef.current = getElement;
    onValueChangeRef.current = onValueChange;
    statusRef.current = status;
  }, [value, getCaret, getElement, onValueChange, status]);

  const release = useCallback(() => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (!recognition) return;
    recognition.onstart = null;
    recognition.onend = null;
    recognition.onerror = null;
    recognition.onresult = null;
    try {
      recognition.abort();
    } catch {
      // 识别器已结束/已释放
    }
  }, []);

  const finish = useCallback(() => {
    sessionRef.current = null;
    recognitionRef.current = null;
    gotResultRef.current = false;
    emptyRestartsRef.current = 0;
    statusRef.current = 'idle';
    setStatus('idle');
  }, []);

  /** 将当前 committed/interim 写回输入框（保持光标在插入区间末尾） */
  const flush = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    const applied = applyDictation({
      value: valueRef.current,
      range: session.range,
      committed: session.committed,
      interim: session.interim,
    });
    session.range = applied.range;
    valueRef.current = applied.value;
    onValueChangeRef.current(applied.value, applied.caret);
  }, []);

  const handleResult = useCallback(
    (event: SpeechRecognitionEvent) => {
      const session = sessionRef.current;
      if (!session) return;
      gotResultRef.current = true;
      emptyRestartsRef.current = 0;

      let committed = session.committed;
      let interim = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        const transcript = result?.[0]?.transcript ?? '';
        if (result?.isFinal) {
          committed = truncateDictationSegment(committed + transcript);
        } else {
          interim += transcript;
        }
      }
      session.committed = committed;
      session.interim = truncateDictationSegment(interim);
      flush();
    },
    [flush],
  );

  const handleError = useCallback(
    (event: SpeechRecognitionErrorEvent) => {
      if (cancelledRef.current) return;
      const message = dictationErrorMessage(event.error);
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        // 权限被拒：丢弃未定稿预览，保留录音前文本
        const session = sessionRef.current;
        if (session) {
          session.interim = '';
          flush();
        }
        toast.error(message ?? '麦克风不可用');
        release();
        finish();
        return;
      }
      if (message) {
        const session = sessionRef.current;
        const hasTranscript = Boolean(session?.committed || session?.interim);
        if (session) session.interim = '';
        if (hasTranscript) flush();
        // 无结果类错误仅在完全没有转写时提示，避免打断已输入内容
        if (!hasTranscript || event.error !== 'no-speech') toast.error(message);
        release();
        finish();
      }
    },
    [finish, flush, release],
  );

  const startRecognition = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    const recognition = new Ctor();
    recognition.lang = (typeof navigator !== 'undefined' && navigator.language) || 'zh-CN';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      if (cancelledRef.current) return;
      statusRef.current = 'recording';
      setStatus('recording');
    };
    recognition.onresult = handleResult;
    recognition.onerror = handleError;
    recognition.onend = () => {
      if (cancelledRef.current) return;
      if (stoppedRef.current) {
        finish();
        return;
      }
      // 浏览器静默结束：有限重启；连续空结果达到上限后收敛
      if (!gotResultRef.current && emptyRestartsRef.current >= MAX_EMPTY_RESTARTS) {
        finish();
        return;
      }
      if (!gotResultRef.current) emptyRestartsRef.current += 1;
      gotResultRef.current = false;
      try {
        recognition.start();
      } catch {
        finish();
      }
    };

    recognitionRef.current = recognition;
    statusRef.current = 'requesting';
    setStatus('requesting');
    try {
      recognition.start();
    } catch {
      toast.error('无法启动语音识别，请稍后重试');
      release();
      finish();
    }
  }, [finish, handleError, handleResult, release]);

  const start = useCallback(() => {
    if (!supported || disabled || statusRef.current !== 'idle') return;
    const rawCaret = getCaretRef.current?.();
    const caret = Math.max(
      0,
      Math.min(typeof rawCaret === 'number' ? rawCaret : valueRef.current.length, valueRef.current.length),
    );
    sessionRef.current = { range: { start: caret, end: caret }, committed: '', interim: '' };
    stoppedRef.current = false;
    cancelledRef.current = false;
    gotResultRef.current = false;
    emptyRestartsRef.current = 0;
    startRecognition();
  }, [disabled, startRecognition, supported]);

  const stop = useCallback(() => {
    if (!recognitionRef.current || statusRef.current === 'idle') return;
    stoppedRef.current = true;
    try {
      recognitionRef.current.stop();
    } catch {
      finish();
    }
  }, [finish]);

  const cancel = useCallback(() => {
    if (!recognitionRef.current) return;
    cancelledRef.current = true;
    const session = sessionRef.current;
    if (session && session.range.end > session.range.start) {
      const reverted = revertDictation(valueRef.current, session.range);
      valueRef.current = reverted.value;
      onValueChangeRef.current(reverted.value, reverted.caret);
    }
    release();
    finish();
  }, [finish, release]);

  const reset = useCallback(() => {
    cancelledRef.current = true;
    release();
    finish();
  }, [finish, release]);

  /**
   * 录音期间光标移动（D26）：移动到当前插入区间之外时重定位锚点，
   * 后续识别结果插入新光标位置；此前的转写内容保留在原处。
   */
  const handleSelectionChange = useCallback((caret: number) => {
    const session = sessionRef.current;
    if (!session) return;
    const next = Math.max(0, Math.min(caret, valueRef.current.length));
    if (next >= session.range.start && next <= session.range.end) return;
    session.range = { start: next, end: next };
    session.committed = '';
    session.interim = '';
  }, []);

  const handleManualChange = useCallback(
    (previousValue: string, nextValue: string, caret?: number) => {
      const session = sessionRef.current;
      if (!session) {
        valueRef.current = nextValue;
        return;
      }
      if (dictationEditOverlapsRange(previousValue, nextValue, session.range)) {
        // 手动编辑落在语音区间内部：封存当前区间，避免取消时误删手动内容
        const next = Math.max(
          0,
          Math.min(caret ?? session.range.start, nextValue.length),
        );
        session.range = { start: next, end: next };
        session.committed = '';
        session.interim = '';
      } else {
        session.range = shiftDictationRange(previousValue, nextValue, session.range);
      }
      valueRef.current = nextValue;
    },
    [],
  );

  // 切换会话：先停止并释放识别器（保留已转写文字，不产生悬挂录音）
  const previousSessionRef = useRef(sessionId);
  useEffect(() => {
    if (previousSessionRef.current === sessionId) return;
    previousSessionRef.current = sessionId;
    if (!recognitionRef.current) return;
    cancelledRef.current = true;
    release();
    finish();
  }, [sessionId, release, finish]);

  // 提交中/已过期等 disabled 状态变化：停止录音但保留已转写文字
  useEffect(() => {
    if (!disabled) return;
    if (!recognitionRef.current) return;
    stoppedRef.current = true;
    try {
      recognitionRef.current.stop();
    } catch {
      finish();
    }
  }, [disabled, finish]);

  // 页面隐藏：自动停止并释放识别器（避免后台静默录音）
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibility = () => {
      if (document.visibilityState !== 'hidden') return;
      const recognition = recognitionRef.current;
      if (!recognition) return;
      stoppedRef.current = true;
      try {
        recognition.stop();
      } catch {
        finish();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [finish]);

  // 录音期间跟踪光标移动（selectionchange），区间外移动即重定位锚点（D26）
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleSelection = () => {
      const element = getElementRef.current?.();
      if (!element || document.activeElement !== element) return;
      const selectionStart = (element as HTMLTextAreaElement).selectionStart;
      if (typeof selectionStart === 'number') handleSelectionChange(selectionStart);
    };
    document.addEventListener('selectionchange', handleSelection);
    return () => document.removeEventListener('selectionchange', handleSelection);
  }, [handleSelectionChange]);

  // 组件卸载：释放识别器（保留文本）
  useEffect(
    () => () => {
      const recognition = recognitionRef.current;
      if (!recognition) return;
      recognitionRef.current = null;
      recognition.onstart = null;
      recognition.onend = null;
      recognition.onerror = null;
      recognition.onresult = null;
      try {
        recognition.abort();
      } catch {
        // 已释放
      }
    },
    [],
  );

  return {
    supported,
    status,
    start,
    stop,
    cancel,
    reset,
    handleManualChange,
    handleSelectionChange,
  };
}
