import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import InputBox from '../InputBox';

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

function expandInput() {
  const textarea = screen.getByRole('textbox');
  fireEvent.focus(textarea);
  return textarea as HTMLTextAreaElement;
}

afterEach(() => {
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
  delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
});

describe('T-DICT11~14 InputBox 语音入口', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('T-DICT11 浏览器不支持时不渲染麦克风入口，既有发送不受影响', () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} sessionId="s1" />);

    expect(screen.queryByTestId('dictation-start')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dictation-status-bar')).not.toBeInTheDocument();

    const textarea = expandInput();
    fireEvent.change(textarea, { target: { value: 'hello' } });
    fireEvent.click(screen.getByTestId('input-send'));

    expect(onSend).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: 'hello' })]);
  });

  it('T-DICT12 展开后渲染麦克风，点击进入录音态并显示状态条', () => {
    installSpeechRecognition();
    render(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);

    // 默认折叠态完整工具栏不进入可访问树
    expect(screen.queryByRole('button', { name: '语音输入' })).toBeNull();
    expandInput();
    const mic = screen.getByTestId('dictation-start');
    expect(mic).toHaveAccessibleName('语音输入');

    fireEvent.click(mic);
    expect(FakeRecognition.instances).toHaveLength(1);
    expect(FakeRecognition.instances[0].started).toBe(true);

    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));

    expect(screen.getByTestId('dictation-status-bar')).toHaveTextContent('正在录音…');
    expect(screen.getByRole('button', { name: '停止录音' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消录音' })).toBeInTheDocument();
  });

  it('T-DICT13 转写写入输入框光标位置，停止保留文本并隐藏状态条', async () => {
    installSpeechRecognition();
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} sessionId="s1" />);

    const textarea = expandInput();
    fireEvent.change(textarea, { target: { value: 'hello ' } });
    textarea.setSelectionRange(6, 6);

    fireEvent.click(screen.getByTestId('dictation-start'));
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    act(() => recognition.onresult?.(speechResults([{ text: '你好' }])));

    await waitFor(() => expect(textarea).toHaveValue('hello 你好'));
    expect(textarea.selectionStart).toBe('hello 你好'.length);

    fireEvent.click(screen.getByRole('button', { name: '停止录音' }));
    expect(recognition.stopped).toBe(true);
    act(() => recognition.onend?.(new Event('end')));

    await waitFor(() =>
      expect(screen.queryByTestId('dictation-status-bar')).not.toBeInTheDocument(),
    );
    expect(textarea).toHaveValue('hello 你好');

    // 停止后仍可正常发送
    fireEvent.click(screen.getByTestId('input-send'));
    expect(onSend).toHaveBeenCalledWith([
      expect.objectContaining({ type: 'text', text: 'hello 你好' }),
    ]);
  });

  it('T-DICT14 取消丢弃本次新增，不破坏录音前已有文字；手动输入不中断录音', async () => {
    installSpeechRecognition();
    render(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);

    const textarea = expandInput();
    fireEvent.change(textarea, { target: { value: 'abc' } });
    textarea.setSelectionRange(3, 3);

    fireEvent.click(screen.getByTestId('dictation-start'));
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    act(() => recognition.onresult?.(speechResults([{ text: '你好', final: true }])));

    await waitFor(() => expect(textarea).toHaveValue('abc你好'));

    fireEvent.click(screen.getByRole('button', { name: '取消录音' }));
    await waitFor(() => expect(textarea).toHaveValue('abc'));
    expect(recognition.aborted).toBe(true);
    expect(screen.queryByTestId('dictation-status-bar')).not.toBeInTheDocument();

    // 录音期间手动输入：保留手动内容且不退出录音态
    fireEvent.click(screen.getByTestId('dictation-start'));
    const second = FakeRecognition.instances[1];
    act(() => second.onstart?.(new Event('start')));
    fireEvent.change(textarea, { target: { value: 'abc手动' } });
    expect(textarea).toHaveValue('abc手动');
    expect(screen.getByTestId('dictation-status-bar')).toBeInTheDocument();
  });

  it('disabled 时固定折叠不可展开，麦克风入口不可访问不可交互', () => {
    installSpeechRecognition();
    render(<InputBox onSend={vi.fn()} disabled sessionId="s1" />);

    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    const footer = screen.getByTestId('input-island-footer');
    expect(footer.getAttribute('aria-hidden')).toBe('true');
    expect(footer.hasAttribute('inert')).toBe(true);
    expect(screen.queryByRole('button', { name: '语音输入' })).toBeNull();
    expect(screen.getByTestId('dictation-start')).toBeDisabled();

    const textarea = screen.getByPlaceholderText('会话未激活，暂不可发送');
    fireEvent.focus(textarea);
    fireEvent.click(textarea);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    expect(FakeRecognition.instances).toHaveLength(0);
  });

  it('语音转写进行中禁止自动/显式收起且状态条保持可见，停止后才能收起', async () => {
    installSpeechRecognition();
    render(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);

    expandInput();
    fireEvent.click(screen.getByTestId('dictation-start'));
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    expect(screen.getByTestId('dictation-status-bar')).toBeInTheDocument();

    const collapseBtn = screen.getByTestId('composer-collapse') as HTMLButtonElement;
    expect(collapseBtn.disabled).toBe(true);
    expect(collapseBtn.getAttribute('title')).toContain('语音转写');
    const reason = screen.getByTestId('composer-collapse-reason');
    expect(reason.getAttribute('role')).toBe('status');
    expect(reason.textContent).toContain('语音转写');
    expect(collapseBtn.getAttribute('aria-describedby')).toBe('composer-collapse-reason');
    fireEvent.click(collapseBtn);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');

    // 语音锁存续期间外部点击不收起
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');
    expect(screen.getByTestId('dictation-status-bar')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '停止录音' }));
    act(() => recognition.onend?.(new Event('end')));
    await waitFor(() =>
      expect(screen.queryByTestId('dictation-status-bar')).not.toBeInTheDocument(),
    );
    expect((screen.getByTestId('composer-collapse') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('composer-collapse'));
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
  });

  it('T-DICT16 录音中移动光标后 final 插入新光标位置', async () => {
    installSpeechRecognition();
    render(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);

    const textarea = expandInput();
    fireEvent.change(textarea, { target: { value: 'hello ' } });
    textarea.setSelectionRange(6, 6);

    fireEvent.click(screen.getByTestId('dictation-start'));
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    act(() => recognition.onresult?.(speechResults([{ text: '你好' }])));
    await waitFor(() => expect(textarea).toHaveValue('hello 你好'));

    textarea.focus();
    textarea.setSelectionRange(0, 0);
    act(() => {
      document.dispatchEvent(new Event('selectionchange'));
    });

    act(() => recognition.onresult?.(speechResults([{ text: '世界', final: true }])));
    await waitFor(() => expect(textarea).toHaveValue('世界hello 你好'));
    expect(textarea.selectionStart).toBe(2);
  });

  it('T-DICT17 录音中手动输入后下一次结果不抢回原区间', async () => {
    installSpeechRecognition();
    render(<InputBox onSend={vi.fn()} disabled={false} sessionId="s1" />);

    const textarea = expandInput();
    fireEvent.change(textarea, { target: { value: 'abc' } });
    textarea.setSelectionRange(3, 3);

    fireEvent.click(screen.getByTestId('dictation-start'));
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    act(() => recognition.onresult?.(speechResults([{ text: '你好', final: true }])));
    await waitFor(() => expect(textarea).toHaveValue('abc你好'));

    // 在语音区间内部手动插入字符
    fireEvent.change(textarea, { target: { value: 'abc你X好' } });
    act(() => recognition.onresult?.(speechResults([{ text: '世界', final: true }])));

    expect(textarea).toHaveValue('abc你X好世界');
    expect(textarea.selectionStart).toBe('abc你X好世界'.length);

    // 取消仅回退封存后的新增，手动输入 X 保留
    fireEvent.click(screen.getByRole('button', { name: '取消录音' }));
    await waitFor(() => expect(textarea).toHaveValue('abc你X好'));
  });

  it('T-DICT18 录音中发送会停止语音并清空输入，后续结果不再写入', async () => {
    installSpeechRecognition();
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} sessionId="s1" />);

    const textarea = expandInput();
    fireEvent.click(screen.getByTestId('dictation-start'));
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    act(() => recognition.onresult?.(speechResults([{ text: '你好' }])));
    await waitFor(() => expect(textarea).toHaveValue('你好'));

    fireEvent.click(screen.getByTestId('input-send'));
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: '你好' })]),
    );
    await waitFor(() => expect(screen.queryByTestId('dictation-status-bar')).not.toBeInTheDocument());

    act(() => recognition.onresult?.(speechResults([{ text: '世界', final: true }])));
    expect(textarea).toHaveValue('');
  });
});
