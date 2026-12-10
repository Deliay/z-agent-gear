/**
 * 会话语音输入纯逻辑（提案 §5.4 / D15 / D17 / D26）。
 *
 * 单一来源：能力探测、转写原位替换、取消差量回退、锚点迁移与错误文案映射
 * 全部收敛在本模块；`useDictation` 只负责浏览器识别器生命周期。
 */

/** 文本区间（[start, end) 绝对下标） */
export interface DictationRange {
  start: number;
  end: number;
}

export interface DictationApplyInput {
  /** 当前输入框完整文本（含此前已插入的转写内容） */
  value: string;
  /** 本次录音已插入区间 */
  range: DictationRange;
  /** 已定稿转写 */
  committed: string;
  /** 当前 interim 转写（原位预览，未定稿） */
  interim: string;
}

export interface DictationApplyResult {
  value: string;
  range: DictationRange;
  caret: number;
}

export interface DictationRevertResult {
  value: string;
  caret: number;
}

/** 浏览器识别器构造器（不支持时 null，用于静默隐藏入口） */
export function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
}

/** 渲染前能力探测：不支持则不渲染麦克风入口（提案 D16） */
export function isDictationSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

/** interim 原位替换、final 定稿推进：始终替换 [range.start, range.end) */
export function applyDictation(input: DictationApplyInput): DictationApplyResult {
  const text = input.committed + input.interim;
  const start = Math.max(0, Math.min(input.range.start, input.value.length));
  const end = Math.max(start, Math.min(input.range.end, input.value.length));
  const value = input.value.slice(0, start) + text + input.value.slice(end);
  const nextEnd = start + text.length;
  return {
    value,
    range: { start, end: nextEnd },
    caret: nextEnd,
  };
}

/** 取消：仅回退本次录音新增区间，录音前与手动编辑内容保持不变 */
export function revertDictation(value: string, range: DictationRange): DictationRevertResult {
  const start = Math.max(0, Math.min(range.start, value.length));
  const end = Math.max(start, Math.min(range.end, value.length));
  return {
    value: value.slice(0, start) + value.slice(end),
    caret: start,
  };
}

/**
 * 录音期间用户手动编辑后迁移插入区间（D26）：
 * 区间前的编辑整体平移区间，区间后的编辑不影响区间，区间内编辑按差量收敛。
 */
export function shiftDictationRange(
  previousValue: string,
  nextValue: string,
  range: DictationRange,
): DictationRange {
  if (previousValue === nextValue) return { ...range };

  const max = Math.min(previousValue.length, nextValue.length);
  let prefix = 0;
  while (prefix < max && previousValue[prefix] === nextValue[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < max - prefix &&
    previousValue[previousValue.length - 1 - suffix] === nextValue[nextValue.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const changeStart = prefix;
  const changeEnd = previousValue.length - suffix;
  const delta = nextValue.length - previousValue.length;

  // 编辑完全落在区间前：区间整体平移
  if (changeEnd <= range.start) {
    const start = Math.max(0, Math.min(nextValue.length, range.start + delta));
    const end = Math.max(start, Math.min(nextValue.length, range.end + delta));
    return { start, end };
  }

  // 编辑完全落在区间后：区间保持不变
  if (changeStart >= range.end) return { ...range };

  // 编辑与区间重叠：区间按差量收敛并夹取到合法范围
  const start = Math.max(0, Math.min(nextValue.length, range.start));
  const end = Math.max(start, Math.min(nextValue.length, range.end + delta));
  return { start, end };
}

/** 超长转写截断（保留最近内容，避免单次识别回调撑爆输入框） */
export function truncateDictationSegment(text: string, maxLength = 20000): string {
  if (text.length <= maxLength) return text;
  return text.slice(text.length - maxLength);
}

/**
 * 判断一次手动编辑是否与语音已插入区间重叠（D26）。
 *
 * 重叠时区间语义无法再精确区分「语音新增」与「手动编辑」，
 * 调用方应封存当前区间（后续取消只回退封存后的新增），避免误删手动内容。
 */
export function dictationEditOverlapsRange(
  previousValue: string,
  nextValue: string,
  range: DictationRange,
): boolean {
  if (previousValue === nextValue) return false;
  const max = Math.min(previousValue.length, nextValue.length);
  let prefix = 0;
  while (prefix < max && previousValue[prefix] === nextValue[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < max - prefix &&
    previousValue[previousValue.length - 1 - suffix] === nextValue[nextValue.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const changeStart = prefix;
  const changeEnd = previousValue.length - suffix;
  return changeStart < range.end && changeEnd > range.start;
}

export const DICTATION_PERMISSION_MESSAGE = '麦克风权限被拒绝，请在浏览器设置中允许麦克风后重试';
export const DICTATION_NO_SPEECH_MESSAGE = '未识别到语音内容，请重试';
export const DICTATION_NETWORK_MESSAGE = '语音识别服务不可用，请检查网络后重试';
export const DICTATION_AUDIO_CAPTURE_MESSAGE = '未检测到麦克风设备，请检查设备后重试';

/** SpeechRecognition 错误码 → 中文提示；需要静默忽略的错误返回 null */
export function dictationErrorMessage(code: string): string | null {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return DICTATION_PERMISSION_MESSAGE;
    case 'no-speech':
      return DICTATION_NO_SPEECH_MESSAGE;
    case 'network':
      return DICTATION_NETWORK_MESSAGE;
    case 'audio-capture':
      return DICTATION_AUDIO_CAPTURE_MESSAGE;
    default:
      // aborted（用户取消/组件卸载）与其它非致命错误静默
      return null;
  }
}
