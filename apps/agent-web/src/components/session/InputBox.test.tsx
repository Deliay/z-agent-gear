import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import InputBox from './InputBox';
import { getPromptComposer } from '../../stores/prompt-composer';

describe('InputBox', () => {
  it('T-SESS-IN1: 渲染一体化输入浮岛与中文「发送」主按钮', () => {
    render(<InputBox onSend={vi.fn()} disabled={false} />);
    expect(screen.getByPlaceholderText(/输入消息/)).toBeDefined();
    expect(screen.getByRole('button', { name: /发送/ })).toBeDefined();
    const island = screen.getByTestId('input-island');
    expect(island.className).toContain('rounded-2xl');
    expect(island.className).toContain('max-w-[780px]');
    expect(island.querySelector('[data-testid="input-island-footer"]')).not.toBeNull();
    expect(island.parentElement?.className).not.toContain('border-t');
  });

  it('T-SESS-IN2: 提交时组装文本片段', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/输入消息/);
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    expect(onSend).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: 'Hello' })]);
  });

  it('should clear input after sending', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/输入消息/) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    expect(textarea.value).toBe('');
  });

  it('should not submit on Enter key (newline behavior)', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/输入消息/);
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('should not submit on Shift+Enter', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/输入消息/);
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('T-SESS-IN5: Ctrl+Enter 发送', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/输入消息/);
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(onSend).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: 'Hello' })]);
  });

  it('should submit on Cmd+Enter', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/输入消息/);
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    expect(onSend).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: 'Hello' })]);
  });

  it('should not submit on Ctrl+Enter with empty input', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/输入消息/);
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('should not submit on Ctrl+Enter with whitespace-only input', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/输入消息/);
    fireEvent.change(textarea, { target: { value: '   ' } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('T-SESS-IN6: `/` 唤起命令建议面板', async () => {
    const onSend = vi.fn();
    const { container } = render(
      <InputBox
        onSend={onSend}
        disabled={false}
        availableCommands={[{ name: 'clear', description: 'Clear session' }]}
      />,
    );
    const textarea = screen.getByPlaceholderText(/输入消息/) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '/cl' } });
    expect(container.textContent).toContain('/clear');
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(textarea.value).toBe('/clear ');
  });

  it('T-SESS-IN4: 只读态禁用输入与发送', () => {
    render(<InputBox onSend={vi.fn()} disabled={true} />);
    const textarea = screen.getByPlaceholderText('会话未激活，暂不可发送');
    expect((textarea as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /发送/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('T-PQW3: 运行中展示「加入队列 / 立即纠偏 / 停止」三按钮且输入可编辑', () => {
    render(
      <InputBox
        onSend={vi.fn()}
        onEnqueue={vi.fn()}
        onSteer={vi.fn()}
        onStop={vi.fn()}
        disabled={false}
        isWorking={true}
      />,
    );
    expect(screen.getByRole('button', { name: /加入队列/ })).toBeDefined();
    expect(screen.getByRole('button', { name: /立即纠偏/ })).toBeDefined();
    expect(screen.getByRole('button', { name: '停止' })).toBeDefined();
    const textarea = screen.getByPlaceholderText(/加入队列/) as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
  });

  it('T-PQW2: 运行中 Ctrl/Cmd+Enter 加入队列', async () => {
    const onSend = vi.fn();
    const onEnqueue = vi.fn();
    render(<InputBox onSend={onSend} onEnqueue={onEnqueue} disabled={false} isWorking={true} />);
    const textarea = screen.getByPlaceholderText(/加入队列/);
    fireEvent.change(textarea, { target: { value: '补充约束' } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(onEnqueue).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: '补充约束' })]);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('T-PQW2: 运行中 Ctrl+Shift+Enter 立即纠偏', async () => {
    const onSend = vi.fn();
    const onEnqueue = vi.fn();
    const onSteer = vi.fn();
    render(
      <InputBox
        onSend={onSend}
        onEnqueue={onEnqueue}
        onSteer={onSteer}
        disabled={false}
        isWorking={true}
      />,
    );
    const textarea = screen.getByPlaceholderText(/加入队列/);
    fireEvent.change(textarea, { target: { value: '方向不对' } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, shiftKey: true });
    expect(onSteer).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: '方向不对' })]);
    expect(onEnqueue).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('T-PQW2: 空闲态 Cmd/Ctrl+Enter 仍发送（零回归），运行中点击「加入队列」入队', async () => {
    const onSend = vi.fn();
    const onEnqueue = vi.fn();
    const { rerender } = render(<InputBox onSend={onSend} disabled={false} />);
    fireEvent.change(screen.getByPlaceholderText(/发送/), { target: { value: '空闲消息' } });
    fireEvent.keyDown(screen.getByPlaceholderText(/发送/), { key: 'Enter', ctrlKey: true });
    expect(onSend).toHaveBeenCalledTimes(1);

    rerender(<InputBox onSend={onSend} onEnqueue={onEnqueue} disabled={false} isWorking={true} />);
    fireEvent.change(screen.getByPlaceholderText(/加入队列/), { target: { value: '排队消息' } });
    fireEvent.click(screen.getByTestId('input-enqueue'));
    expect(onEnqueue).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: '排队消息' })]);
  });

  it('T-PQW3: 运行中空内容禁用主操作按钮', () => {
    render(<InputBox onSend={vi.fn()} onEnqueue={vi.fn()} onSteer={vi.fn()} disabled={false} isWorking={true} />);
    expect((screen.getByTestId('input-enqueue') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('input-steer') as HTMLButtonElement).disabled).toBe(true);
  });

  it('T-PQW3: 入队失败（返回 false）保留输入，成功才清空', async () => {
    const onEnqueue = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<InputBox onSend={vi.fn()} onEnqueue={onEnqueue} disabled={false} isWorking={true} />);
    const textarea = screen.getByPlaceholderText(/加入队列/) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '上限内容' } });
    fireEvent.click(screen.getByTestId('input-enqueue'));
    await waitFor(() => expect(textarea.value).toBe('上限内容'));

    fireEvent.click(screen.getByTestId('input-enqueue'));
    await waitFor(() => expect(textarea.value).toBe(''));
  });

  it('T-SESS-IN3: 发送中（无状态标记）保留中文「停止」与处理中占位', () => {
    render(<InputBox onSend={vi.fn()} onStop={vi.fn()} disabled={false} sending={true} />);
    expect(screen.getByRole('button', { name: '停止' })).toBeDefined();
    expect(screen.getByPlaceholderText('Agent 正在处理…')).toBeDefined();
  });

  it('发送中输入框保持可编辑（运行态解除输入限制）', () => {
    render(<InputBox onSend={vi.fn()} disabled={false} sending={true} />);
    const textarea = screen.getByPlaceholderText('Agent 正在处理…') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(false);
  });

  it('should not call onSend when disabled', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={true} />);
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('should not call onSend when sending', async () => {
    const onSend = vi.fn();
    const onStop = vi.fn();
    render(<InputBox onSend={onSend} onStop={onStop} disabled={false} sending={true} />);
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(onSend).not.toHaveBeenCalled();
    expect(onStop).toHaveBeenCalled();
  });

  it('should not call onSend with empty input', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('P3 返工: 入队 in-flight 期间连点只提交一次', async () => {
    let resolveEnqueue: (value: boolean) => void = () => {};
    const onEnqueue = vi.fn().mockImplementation(() => new Promise<boolean>((resolve) => {
      resolveEnqueue = resolve;
    }));
    render(<InputBox onSend={vi.fn()} onEnqueue={onEnqueue} disabled={false} isWorking={true} />);
    fireEvent.change(screen.getByPlaceholderText(/加入队列/), { target: { value: '只入队一次' } });

    fireEvent.click(screen.getByTestId('input-enqueue'));
    fireEvent.click(screen.getByTestId('input-enqueue'));
    fireEvent.keyDown(screen.getByPlaceholderText(/加入队列/), { key: 'Enter', ctrlKey: true });
    expect(onEnqueue).toHaveBeenCalledTimes(1);

    resolveEnqueue(true);
    await waitFor(() => expect((screen.getByTestId('input-enqueue') as HTMLButtonElement).disabled).toBe(true));
    expect(onEnqueue).toHaveBeenCalledTimes(1);
  });

  it('P1 返工: onSend pending 期间输入第二条，回包后不清空新草稿', async () => {
    let resolveSend: (value: void) => void = () => {};
    const onSend = vi.fn().mockImplementation(() => new Promise<void>((resolve) => {
      resolveSend = resolve;
    }));
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/发送/) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '第一条' } });
    fireEvent.click(screen.getByTestId('input-send'));
    // 提交即清空本次内容（空闲发送同步清空零回归）
    expect(textarea.value).toBe('');
    fireEvent.change(textarea, { target: { value: '第二条草稿' } });

    resolveSend();
    await waitFor(() => expect((screen.getByTestId('input-send') as HTMLButtonElement).disabled).toBe(false));
    expect(textarea.value).toBe('第二条草稿');
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('P1 返工: onEnqueue pending 期间新增文本与图片片段不被回包清空', async () => {
    let resolveEnqueue: (value: boolean) => void = () => {};
    const onEnqueue = vi.fn().mockImplementation(() => new Promise<boolean>((resolve) => {
      resolveEnqueue = resolve;
    }));
    const sessionId = 'pending-enqueue-parts';
    const composer = getPromptComposer(sessionId);
    composer.appendPart({ id: 'img-1', type: 'image', data: 'AAAA', mimeType: 'image/png', name: 'one.png' });
    render(<InputBox sessionId={sessionId} onSend={vi.fn()} onEnqueue={onEnqueue} disabled={false} isWorking={true} />);
    const textarea = screen.getByPlaceholderText(/加入队列/) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '第一条' } });
    fireEvent.click(screen.getByTestId('input-enqueue'));
    expect(textarea.value).toBe('');
    expect(composer.getSnapshot().parts.map((part) => part.id)).toEqual([]);

    fireEvent.change(textarea, { target: { value: '第二条草稿' } });
    composer.appendPart({ id: 'img-2', type: 'image', data: 'BBBB', mimeType: 'image/png', name: 'two.png' });
    resolveEnqueue(true);
    await waitFor(() => expect((screen.getByTestId('input-enqueue') as HTMLButtonElement).disabled).toBe(false));

    expect(textarea.value).toBe('第二条草稿');
    expect(composer.getSnapshot().parts.map((part) => part.id)).toEqual(['img-2']);
  });

  it('T-CKW3 setText 外部回填一次性消费，二次回填覆盖草稿', () => {
    const sessionId = 'refill-once';
    localStorage.removeItem(`session_input_${sessionId}`);
    const composer = getPromptComposer(sessionId);
    render(<InputBox sessionId={sessionId} onSend={vi.fn()} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/输入消息/) as HTMLTextAreaElement;

    act(() => composer.setText('把按钮改成蓝色'));
    expect(textarea.value).toBe('把按钮改成蓝色');
    // 一次性消费：载荷已清空，重渲染不回放
    expect(composer.getSnapshot().refill).toBeNull();

    act(() => composer.setText('换个说法重新发送'));
    expect(textarea.value).toBe('换个说法重新发送');
    expect(composer.getSnapshot().refill).toBeNull();
  });

  it('locked 锁定态：禁用输入/发送/附件/语音/模式/模型/配置项/片段删除并拦截粘贴', () => {
    const onSend = vi.fn();
    const onSetMode = vi.fn().mockResolvedValue(undefined);
    const onSetModel = vi.fn().mockResolvedValue(undefined);
    const onSetConfigOption = vi.fn().mockResolvedValue(undefined);
    const sessionId = 'locked-session';
    const composer = getPromptComposer(sessionId);
    composer.appendPart({ id: 'part-1', type: 'text', text: '已有片段' });
    render(
      <InputBox
        sessionId={sessionId}
        onSend={onSend}
        onSetMode={onSetMode}
        onSetModel={onSetModel}
        onSetConfigOption={onSetConfigOption}
        modes={[{ id: 'build', name: '构建' }]}
        currentModeId="build"
        availableModels={[{ id: 'm1', name: '模型一' }]}
        currentModelId="m1"
        configOptions={[
          { id: 'speed', name: '速度', type: 'select', currentValue: 'fast', options: [{ value: 'fast', name: '快' }] },
        ]}
        availableCommands={[{ name: 'compact', description: '压缩' }]}
        status="idling"
        disabled={false}
        locked
        hideSend
        lockedReason="终端接管中，返回 Chat 后可继续对话"
      />,
    );
    expect(screen.getByTestId('input-locked-notice')).toHaveTextContent('终端接管中，返回 Chat 后可继续对话');
    const textarea = screen.getByPlaceholderText(/终端接管中/);
    expect(textarea).toBeDisabled();
    expect(screen.getByTestId('input-send')).toBeDisabled();
    expect(screen.getByTestId('input-send').className).toContain('hidden');
    expect(screen.getByTestId('prompt-image-add')).toBeDisabled();
    expect(screen.getByTestId('prompt-slash-trigger')).toBeDisabled();
    expect(screen.getByTestId('prompt-part-remove')).toBeDisabled();
    expect(screen.getByRole('button', { name: /构建/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /模型一/ })).toBeDisabled();
    const configSelect = screen.getByLabelText('速度') as HTMLSelectElement;
    expect(configSelect).toBeDisabled();

    fireEvent.click(screen.getByTestId('input-send'));
    fireEvent.click(screen.getByTestId('prompt-image-add'));
    fireEvent.click(screen.getByTestId('prompt-slash-trigger'));
    fireEvent.click(screen.getByTestId('prompt-part-remove'));
    fireEvent.click(screen.getByRole('button', { name: /构建/ }));
    fireEvent.click(screen.getByRole('button', { name: /模型一/ }));
    expect(onSend).not.toHaveBeenCalled();
    expect(composer.getSnapshot().parts).toHaveLength(1);

    const file = new File(['img'], 'shot.png', { type: 'image/png' });
    fireEvent.paste(textarea, { clipboardData: { files: [file] } });
    expect(composer.getSnapshot().parts).toHaveLength(1);
  });
});
