import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useDictation } from '../useDictation';
import {
  DICTATION_NETWORK_MESSAGE,
  DICTATION_NO_SPEECH_MESSAGE,
  DICTATION_PERMISSION_MESSAGE,
} from '@/lib/dictation';

const mocks = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mocks.toastError(...args),
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
  },
}));

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  started = false;
  stopped = false;
  aborted = false;
  onstart: ((event: Event) => void) | null = null;
  onend: ((event: Event) => void) | null = null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null = null;
  onresult: ((event: SpeechRecognitionEvent) => void) | null = null;

  constructor() {
    FakeRecognition.instances.push(this);
  }

  start() {
    this.started = true;
  }

  stop() {
    this.stopped = true;
  }

  abort() {
    this.aborted = true;
  }
}

function installSpeechRecognition() {
  FakeRecognition.instances = [];
  (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;
}

function speechResults(
  items: Array<{ text: string; final?: boolean }>,
  resultIndex = 0,
): SpeechRecognitionEvent {
  const results = items.map((item) => {
    const alternative = { transcript: item.text, confidence: 1 };
    return Object.assign([alternative], { isFinal: Boolean(item.final), length: 1 });
  });
  const list = Object.assign([...results], {
    length: results.length,
    item: (index: number) => results[index],
  });
  return { resultIndex, results: list } as unknown as SpeechRecognitionEvent;
}

function speechError(error: string): SpeechRecognitionErrorEvent {
  return { error, message: error } as unknown as SpeechRecognitionErrorEvent;
}

afterEach(() => {
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
  delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
});

describe('T-DICT6~10 useDictation 生命周期', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installSpeechRecognition();
  });

  it('T-DICT6 不支持时 supported=false，start 无副作用', () => {
    delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
    const { result } = renderHook(() =>
      useDictation({ value: '', onValueChange: vi.fn() }),
    );

    expect(result.current.supported).toBe(false);
    act(() => result.current.start());
    expect(result.current.status).toBe('idle');
    expect(FakeRecognition.instances).toHaveLength(0);
  });

  it('T-DICT7 识别器配置 continuous/interim，interim 原位替换、final 定稿推进', () => {
    const onChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ value, caret }: { value: string; caret: number }) =>
        useDictation({ value, getCaret: () => caret, onValueChange: onChange }),
      { initialProps: { value: 'hello world', caret: 6 } },
    );

    act(() => result.current.start());
    expect(result.current.status).toBe('requesting');
    const recognition = FakeRecognition.instances[0];
    expect(recognition.lang).toBe(navigator.language || 'zh-CN');
    expect(recognition.continuous).toBe(true);
    expect(recognition.interimResults).toBe(true);

    act(() => recognition.onstart?.(new Event('start')));
    expect(result.current.status).toBe('recording');

    act(() => recognition.onresult?.(speechResults([{ text: '你好' }])));
    expect(onChange).toHaveBeenLastCalledWith('hello 你好world', 8);

    rerender({ value: 'hello 你好world', caret: 8 });
    act(() => recognition.onresult?.(speechResults([{ text: '你好', final: true }])));
    expect(onChange).toHaveBeenLastCalledWith('hello 你好world', 8);

    rerender({ value: 'hello 你好world', caret: 8 });
    act(() =>
      recognition.onresult?.(
        speechResults([{ text: '世界', final: true }], 0),
      ),
    );
    expect(onChange).toHaveBeenLastCalledWith('hello 你好世界world', 10);
  });

  it('T-DICT8 stop 保留转写并在 onend 收敛 idle', () => {
    const onChange = vi.fn();
    const { result } = renderHook(() =>
      useDictation({ value: 'abc', getCaret: () => 3, onValueChange: onChange }),
    );

    act(() => result.current.start());
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    act(() => recognition.onresult?.(speechResults([{ text: '你好', final: true }])));

    act(() => result.current.stop());
    expect(recognition.stopped).toBe(true);

    act(() => recognition.onend?.(new Event('end')));
    expect(result.current.status).toBe('idle');
    expect(onChange).toHaveBeenLastCalledWith('abc你好', 5);
  });

  it('T-DICT9 cancel 仅回退本次新增并 abort 识别器', () => {
    const onChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ value }: { value: string }) =>
        useDictation({ value, getCaret: () => 3, onValueChange: onChange }),
      { initialProps: { value: 'abc' } },
    );

    act(() => result.current.start());
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    act(() => recognition.onresult?.(speechResults([{ text: '你好' }])));
    expect(onChange).toHaveBeenLastCalledWith('abc你好', 5);

    rerender({ value: 'abc你好' });
    act(() => result.current.cancel());

    expect(onChange).toHaveBeenLastCalledWith('abc', 3);
    expect(recognition.aborted).toBe(true);
    expect(result.current.status).toBe('idle');
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('T-DICT10 权限拒绝 / 无语音 / 网络异常走 Toast，卸载释放识别器', () => {
    const onChange = vi.fn();
    const { result, unmount } = renderHook(() =>
      useDictation({ value: '', onValueChange: onChange }),
    );

    act(() => result.current.start());
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onerror?.(speechError('not-allowed')));

    expect(mocks.toastError).toHaveBeenCalledWith(DICTATION_PERMISSION_MESSAGE);
    expect(result.current.status).toBe('idle');

    act(() => result.current.start());
    const second = FakeRecognition.instances[1];
    act(() => second.onerror?.(speechError('no-speech')));
    expect(mocks.toastError).toHaveBeenCalledWith(DICTATION_NO_SPEECH_MESSAGE);

    act(() => result.current.start());
    const third = FakeRecognition.instances[2];
    act(() => third.onerror?.(speechError('network')));
    expect(mocks.toastError).toHaveBeenCalledWith(DICTATION_NETWORK_MESSAGE);

    act(() => result.current.start());
    const fourth = FakeRecognition.instances[3];
    unmount();
    expect(fourth.aborted).toBe(true);
  });

  it('T-DICT16 录音中光标移到区间外：后续 final 插入新光标且保留已插入文本', () => {
    const onChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ value, caret }: { value: string; caret: number }) =>
        useDictation({ value, getCaret: () => caret, onValueChange: onChange }),
      { initialProps: { value: 'hello world', caret: 6 } },
    );

    act(() => result.current.start());
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    act(() => recognition.onresult?.(speechResults([{ text: '你好' }])));
    expect(onChange).toHaveBeenLastCalledWith('hello 你好world', 8);

    rerender({ value: 'hello 你好world', caret: 8 });
    act(() => result.current.handleSelectionChange(11));
    act(() => recognition.onresult?.(speechResults([{ text: '世界', final: true }])));

    expect(onChange).toHaveBeenLastCalledWith('hello 你好wor世界ld', 13);
  });

  it('T-DICT17 录音中手动输入后 next result 不抢回原区间，取消不误删手动内容', () => {
    const onChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ value, caret }: { value: string; caret: number }) =>
        useDictation({ value, getCaret: () => caret, onValueChange: onChange }),
      { initialProps: { value: 'abc', caret: 3 } },
    );

    act(() => result.current.start());
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    act(() => recognition.onresult?.(speechResults([{ text: '你好', final: true }])));
    expect(onChange).toHaveBeenLastCalledWith('abc你好', 5);

    rerender({ value: 'abc你好', caret: 5 });
    // 用户把光标移到语音区间内部并手动插入字符（与区间重叠 → 封存）
    act(() => result.current.handleManualChange('abc你好', 'abc你X好', 5));
    act(() => result.current.handleSelectionChange(5));

    const beforeCancel = onChange.mock.calls.length;
    act(() => result.current.cancel());
    expect(onChange.mock.calls.length).toBe(beforeCancel);
    expect(result.current.status).toBe('idle');
  });

  it('T-DICT18 reset 停止录音并丢弃区间状态，后续结果不再写入', () => {
    const onChange = vi.fn();
    const { result } = renderHook(() =>
      useDictation({ value: '', getCaret: () => 0, onValueChange: onChange }),
    );

    act(() => result.current.start());
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    act(() => recognition.onresult?.(speechResults([{ text: '你好' }])));
    const calls = onChange.mock.calls.length;

    act(() => result.current.reset());
    expect(result.current.status).toBe('idle');
    expect(recognition.aborted).toBe(true);

    act(() => recognition.onresult?.(speechResults([{ text: '世界', final: true }])));
    expect(onChange.mock.calls.length).toBe(calls);
  });
});
