import { describe, it, expect, afterEach } from 'vitest';
import {
  isDictationSupported,
  getSpeechRecognitionCtor,
  applyDictation,
  revertDictation,
  shiftDictationRange,
  truncateDictationSegment,
  dictationErrorMessage,
  dictationEditOverlapsRange,
  DICTATION_PERMISSION_MESSAGE,
  DICTATION_NO_SPEECH_MESSAGE,
  DICTATION_NETWORK_MESSAGE,
} from '../dictation';

afterEach(() => {
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
  delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
});

describe('T-DICT1 能力探测', () => {
  it('浏览器不支持 Web Speech API 时返回 false 且不渲染入口', () => {
    expect(isDictationSupported()).toBe(false);
    expect(getSpeechRecognitionCtor()).toBeNull();
  });

  it('支持 SpeechRecognition / webkitSpeechRecognition 任一即视为可用', () => {
    const standard = class {};
    (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition = standard;
    expect(isDictationSupported()).toBe(true);
    expect(getSpeechRecognitionCtor()).toBe(standard);

    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    const webkit = class {};
    (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = webkit;
    expect(isDictationSupported()).toBe(true);
    expect(getSpeechRecognitionCtor()).toBe(webkit);
  });
});

describe('T-DICT2 interim / final 原位插入', () => {
  it('interim 结果在锚点原位替换，不改变前后既有文本', () => {
    const first = applyDictation({
      value: 'hello world',
      range: { start: 6, end: 6 },
      committed: '',
      interim: '你好',
    });
    expect(first.value).toBe('hello 你好world');
    expect(first.range).toEqual({ start: 6, end: 8 });
    expect(first.caret).toBe(8);

    const second = applyDictation({
      value: first.value,
      range: first.range,
      committed: '',
      interim: '你好世界',
    });
    expect(second.value).toBe('hello 你好世界world');
    expect(second.range).toEqual({ start: 6, end: 10 });
  });

  it('final 结果定稿并推进锚点，interim 清空后不回退已定稿文字', () => {
    const finalized = applyDictation({
      value: 'hello world',
      range: { start: 6, end: 6 },
      committed: '你好',
      interim: '',
    });
    expect(finalized.value).toBe('hello 你好world');
    expect(finalized.range).toEqual({ start: 6, end: 8 });

    const next = applyDictation({
      value: finalized.value,
      range: finalized.range,
      committed: '你好',
      interim: '世界',
    });
    expect(next.value).toBe('hello 你好世界world');
    expect(next.range).toEqual({ start: 6, end: 10 });
  });
});

describe('T-DICT3 取消差量回退', () => {
  it('仅删除本次录音新增区间，保留录音前与手动编辑内容', () => {
    const result = revertDictation('abc插入def', { start: 3, end: 5 });
    expect(result.value).toBe('abcdef');
    expect(result.caret).toBe(3);
  });

  it('区间为空时取消不改动文本', () => {
    const result = revertDictation('abc', { start: 3, end: 3 });
    expect(result.value).toBe('abc');
    expect(result.caret).toBe(3);
  });
});

describe('T-DICT4 锚点迁移', () => {
  it('用户在区间前输入时区间整体右移', () => {
    const range = shiftDictationRange('abcd', 'Xabcd', { start: 2, end: 4 });
    expect(range).toEqual({ start: 3, end: 5 });
  });

  it('用户在区间后输入时区间保持不变', () => {
    const range = shiftDictationRange('abcd', 'abcdX', { start: 2, end: 4 });
    expect(range).toEqual({ start: 2, end: 4 });
  });

  it('用户在区间前删除时区间整体左移，且不产生负下标', () => {
    const range = shiftDictationRange('Xabcd', 'abcd', { start: 3, end: 5 });
    expect(range).toEqual({ start: 2, end: 4 });
    expect(shiftDictationRange('abcd', 'bcd', { start: 0, end: 1 })).toEqual({ start: 0, end: 0 });
  });

  it('识别手动编辑是否与语音区间重叠（区间内编辑需封存语义）', () => {
    const range = { start: 3, end: 5 };
    expect(dictationEditOverlapsRange('abc你好def', 'abc你X好def', range)).toBe(true);
    expect(dictationEditOverlapsRange('abc你好def', 'Xabc你好def', range)).toBe(false);
    expect(dictationEditOverlapsRange('abc你好def', 'abc你好defX', range)).toBe(false);
    expect(dictationEditOverlapsRange('abc你好def', 'abc你好def', range)).toBe(false);
  });
});

describe('T-DICT5 边界与错误映射', () => {
  it('超长转写截断保留最近内容', () => {
    expect(truncateDictationSegment('abcdef', 3)).toBe('def');
    expect(truncateDictationSegment('ab', 3)).toBe('ab');
  });

  it('权限被拒 / 无语音 / 网络异常映射为友好中文提示', () => {
    expect(dictationErrorMessage('not-allowed')).toBe(DICTATION_PERMISSION_MESSAGE);
    expect(dictationErrorMessage('service-not-allowed')).toBe(DICTATION_PERMISSION_MESSAGE);
    expect(dictationErrorMessage('no-speech')).toBe(DICTATION_NO_SPEECH_MESSAGE);
    expect(dictationErrorMessage('network')).toBe(DICTATION_NETWORK_MESSAGE);
    expect(dictationErrorMessage('aborted')).toBeNull();
    expect(dictationErrorMessage('unknown-code')).toBeNull();
  });
});
