import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { QuickPromptBar } from '../QuickPromptBar';

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  started = false;
  aborted = false;
  onstart: ((event: Event) => void) | null = null;
  onend: ((event: Event) => void) | null = null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null = null;
  onresult: ((event: SpeechRecognitionEvent) => void) | null = null;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() { this.started = true; }
  stop() {}
  abort() { this.aborted = true; }
}

function installSpeechRecognition() {
  FakeRecognition.instances = [];
  (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition = FakeRecognition;
}

function speechResults(text: string, isFinal = true): SpeechRecognitionEvent {
  const alternative = { transcript: text, confidence: 1 };
  const result = Object.assign([alternative], { isFinal, length: 1 });
  const list = Object.assign([result], { length: 1, item: () => result });
  return { resultIndex: 0, results: list } as unknown as SpeechRecognitionEvent;
}

afterEach(() => {
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
  delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
});

describe('QuickPromptBar 快捷提示词输入栏', () => {
  it('发送文本追加回车并清空输入，多行保留换行', () => {
    const onSend = vi.fn(() => true);
    render(<QuickPromptBar onSend={onSend} connected sessionId="s1" />);
    const input = screen.getByTestId('quick-prompt-input');
    fireEvent.change(input, { target: { value: '第一行\n第二行' } });
    fireEvent.click(screen.getByTestId('quick-prompt-send'));
    expect(onSend).toHaveBeenCalledWith('第一行\n第二行\r');
    expect(input).toHaveValue('');
  });

  it('发送失败保留输入', () => {
    const onSend = vi.fn(() => false);
    render(<QuickPromptBar onSend={onSend} connected sessionId="s1" />);
    const input = screen.getByTestId('quick-prompt-input');
    fireEvent.change(input, { target: { value: 'hello' } });
    fireEvent.click(screen.getByTestId('quick-prompt-send'));
    expect(input).toHaveValue('hello');
  });

  it('未连接或禁用原因：输入与发送禁用并展示原因', () => {
    render(<QuickPromptBar onSend={vi.fn()} connected={false} disabledReason="终端会话启动中，连接就绪后可发送" />);
    expect(screen.getByTestId('quick-prompt-disabled-reason')).toHaveTextContent('终端会话启动中');
    expect(screen.getByTestId('quick-prompt-input')).toBeDisabled();
    expect(screen.getByTestId('quick-prompt-send')).toBeDisabled();
    expect(screen.getByLabelText('快捷提示词输入栏')).toBeTruthy();
  });

  it('可折叠/展开', () => {
    render(<QuickPromptBar onSend={vi.fn()} connected />);
    fireEvent.click(screen.getByTestId('quick-prompt-collapse'));
    expect(screen.queryByTestId('quick-prompt-bar')).toBeNull();
    expect(screen.getByTestId('quick-prompt-bar-collapsed')).toBeTruthy();
    fireEvent.click(screen.getByTestId('quick-prompt-expand'));
    expect(screen.getByTestId('quick-prompt-bar')).toBeTruthy();
  });

  it('支持语音听写并一键发送', async () => {
    installSpeechRecognition();
    const onSend = vi.fn(() => true);
    render(<QuickPromptBar onSend={onSend} connected sessionId="s1" />);
    fireEvent.click(screen.getByTestId('quick-prompt-dictation'));
    const recognition = FakeRecognition.instances[0];
    act(() => recognition.onstart?.(new Event('start')));
    act(() => recognition.onresult?.(speechResults('帮我运行测试')));
    await waitFor(() => expect(screen.getByTestId('quick-prompt-input')).toHaveValue('帮我运行测试'));
    fireEvent.click(screen.getByTestId('quick-prompt-send'));
    expect(onSend).toHaveBeenCalledWith('帮我运行测试\r');
    await waitFor(() => expect(screen.getByTestId('quick-prompt-input')).toHaveValue(''));
  });
});
