import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import InputBox from './InputBox';
import { getPromptComposer } from '../../stores/prompt-composer';

function focusAndExpand(placeholder = /输入消息|加入队列|Agent 正在处理/) {
  const textarea = screen.getByPlaceholderText(placeholder) as HTMLTextAreaElement;
  fireEvent.focus(textarea);
  return textarea;
}

beforeEach(() => {
  localStorage.clear();
});

describe('InputBox', () => {
  it('T-SESS-IN1: 默认折叠为紧凑单行输入，聚焦后展开一体化输入浮岛与中文「发送」主按钮', () => {
    render(<InputBox onSend={vi.fn()} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/输入消息/);
    expect(textarea).toBeDefined();
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    expect(screen.queryByRole('button', { name: /发送/ })).toBeNull();
    const footer = screen.getByTestId('input-island-footer');
    expect(footer.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByTestId('input-island').className).toContain('rounded-2xl');
    expect(screen.getByTestId('input-island').className).toContain('max-w-[780px]');
    expect(screen.getByTestId('input-island').parentElement?.className).not.toContain('border-t');

    fireEvent.focus(textarea);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');
    expect(screen.getByRole('button', { name: /发送/ })).toBeDefined();
    expect(footer.getAttribute('aria-hidden')).toBeNull();
  });

  it('T-SESS-IN2: 提交时组装文本片段并在成功后自动收起', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = focusAndExpand();
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    expect(onSend).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: 'Hello' })]);
    await waitFor(() => {
      expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    });
  });

  it('should clear input after sending', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = focusAndExpand() as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    expect(textarea.value).toBe('');
  });

  it('should not submit on Enter key (newline behavior)', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = focusAndExpand();
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('should not submit on Shift+Enter', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = focusAndExpand();
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('T-SESS-IN5: Ctrl+Enter 发送', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = focusAndExpand();
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(onSend).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: 'Hello' })]);
  });

  it('should submit on Cmd+Enter', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = focusAndExpand();
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    expect(onSend).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: 'Hello' })]);
  });

  it('should not submit on Ctrl+Enter with empty input', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = focusAndExpand();
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('should not submit on Ctrl+Enter with whitespace-only input', async () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = focusAndExpand();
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
    const textarea = focusAndExpand() as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '/cl' } });
    expect(container.textContent).toContain('/clear');
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(textarea.value).toBe('/clear ');
  });

  it('T-SESS-IN4: 只读/禁用态固定折叠不可展开，底栏不可访问不可交互', () => {
    const onSend = vi.fn();
    render(<InputBox onSend={onSend} disabled={true} />);
    const textarea = screen.getByPlaceholderText('会话未激活，暂不可发送') as HTMLTextAreaElement;
    expect(textarea.disabled).toBe(true);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    const footer = screen.getByTestId('input-island-footer');
    expect(footer.getAttribute('aria-hidden')).toBe('true');
    expect(footer.hasAttribute('inert')).toBe(true);
    expect(screen.queryByRole('button', { name: /发送/ })).toBeNull();
    expect((screen.getByTestId('input-send') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.focus(textarea);
    fireEvent.click(textarea);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('T-PQW3: 运行中展开后展示「加入队列 / 立即纠偏 / 停止」三按钮且输入可编辑', () => {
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
    const textarea = focusAndExpand(/加入队列/) as HTMLTextAreaElement;
    expect(screen.getByRole('button', { name: /加入队列/ })).toBeDefined();
    expect(screen.getByRole('button', { name: /立即纠偏/ })).toBeDefined();
    expect(screen.getByTestId('input-stop')).toBeDefined();
    expect(textarea.disabled).toBe(false);
  });

  it('T-PQW2: 运行中 Ctrl/Cmd+Enter 加入队列', async () => {
    const onSend = vi.fn();
    const onEnqueue = vi.fn();
    render(<InputBox onSend={onSend} onEnqueue={onEnqueue} disabled={false} isWorking={true} />);
    const textarea = focusAndExpand(/加入队列/);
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
    const textarea = focusAndExpand(/加入队列/);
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
    const idleTextarea = focusAndExpand(/发送/);
    fireEvent.change(idleTextarea, { target: { value: '空闲消息' } });
    fireEvent.keyDown(idleTextarea, { key: 'Enter', ctrlKey: true });
    expect(onSend).toHaveBeenCalledTimes(1);

    rerender(<InputBox onSend={onSend} onEnqueue={onEnqueue} disabled={false} isWorking={true} />);
    const runningTextarea = focusAndExpand(/加入队列/);
    fireEvent.change(runningTextarea, { target: { value: '排队消息' } });
    fireEvent.click(screen.getByTestId('input-enqueue'));
    expect(onEnqueue).toHaveBeenCalledWith([expect.objectContaining({ type: 'text', text: '排队消息' })]);
  });

  it('T-PQW3: 运行中空内容禁用主操作按钮', () => {
    render(<InputBox onSend={vi.fn()} onEnqueue={vi.fn()} onSteer={vi.fn()} disabled={false} isWorking={true} />);
    focusAndExpand(/加入队列/);
    expect((screen.getByTestId('input-enqueue') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('input-steer') as HTMLButtonElement).disabled).toBe(true);
  });

  it('T-PQW3: 入队失败（返回 false）保留输入，成功才清空', async () => {
    const onEnqueue = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<InputBox onSend={vi.fn()} onEnqueue={onEnqueue} disabled={false} isWorking={true} />);
    const textarea = focusAndExpand(/加入队列/) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '上限内容' } });
    fireEvent.click(screen.getByTestId('input-enqueue'));
    await waitFor(() => expect(textarea.value).toBe('上限内容'));
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');

    fireEvent.click(screen.getByTestId('input-enqueue'));
    await waitFor(() => expect(textarea.value).toBe(''));
  });

  it('T-SESS-IN3: 发送中折叠态保留中文「停止」与处理中占位', () => {
    render(<InputBox onSend={vi.fn()} onStop={vi.fn()} disabled={false} sending={true} />);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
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
    const textarea = screen.getByPlaceholderText('会话未激活，暂不可发送');
    fireEvent.focus(textarea);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    expect(screen.queryByRole('button', { name: /发送/ })).toBeNull();
    fireEvent.click(screen.getByTestId('input-send'));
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
    focusAndExpand();
    fireEvent.click(screen.getByRole('button', { name: /发送/ }));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('P3 返工: 入队 in-flight 期间连点只提交一次', async () => {
    let resolveEnqueue: (value: boolean) => void = () => {};
    const onEnqueue = vi.fn().mockImplementation(() => new Promise<boolean>((resolve) => {
      resolveEnqueue = resolve;
    }));
    render(<InputBox onSend={vi.fn()} onEnqueue={onEnqueue} disabled={false} isWorking={true} />);
    const textarea = focusAndExpand(/加入队列/);
    fireEvent.change(textarea, { target: { value: '只入队一次' } });

    fireEvent.click(screen.getByTestId('input-enqueue'));
    fireEvent.click(screen.getByTestId('input-enqueue'));
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(onEnqueue).toHaveBeenCalledTimes(1);

    resolveEnqueue(true);
    await waitFor(() => expect((screen.getByTestId('input-enqueue') as HTMLButtonElement).disabled).toBe(true));
    expect(onEnqueue).toHaveBeenCalledTimes(1);
  });

  it('P1 返工: onSend pending 期间输入第二条，回包后不清空新草稿并保持展开', async () => {
    let resolveSend: (value: void) => void = () => {};
    const onSend = vi.fn().mockImplementation(() => new Promise<void>((resolve) => {
      resolveSend = resolve;
    }));
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = focusAndExpand(/发送/) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '第一条' } });
    fireEvent.click(screen.getByTestId('input-send'));
    // 提交即清空本次内容（空闲发送同步清空零回归）
    expect(textarea.value).toBe('');
    fireEvent.change(textarea, { target: { value: '第二条草稿' } });

    resolveSend();
    await waitFor(() => expect((screen.getByTestId('input-send') as HTMLButtonElement).disabled).toBe(false));
    expect(textarea.value).toBe('第二条草稿');
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');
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
    // 初始已有片段：折叠态显示摘要，点击摘要展开
    fireEvent.click(screen.getByTestId('composer-draft-summary'));
    const textarea = screen.getByPlaceholderText(/加入队列/) as HTMLTextAreaElement;
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');
    fireEvent.change(textarea, { target: { value: '第一条' } });
    fireEvent.click(screen.getByTestId('input-enqueue'));
    expect(textarea.value).toBe('');
    expect(composer.getSnapshot().parts.map((part) => part.id)).toEqual([]);

    fireEvent.change(textarea, { target: { value: '第二条草稿' } });
    act(() => {
      composer.appendPart({ id: 'img-2', type: 'image', data: 'BBBB', mimeType: 'image/png', name: 'two.png' });
    });
    resolveEnqueue(true);
    await waitFor(() => expect((screen.getByTestId('input-enqueue') as HTMLButtonElement).disabled).toBe(false));

    expect(textarea.value).toBe('第二条草稿');
    expect(composer.getSnapshot().parts.map((part) => part.id)).toEqual(['img-2']);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');
  });

  it('T-CKW3 setText 外部回填一次性消费并展开聚焦，二次回填覆盖草稿', () => {
    const sessionId = 'refill-once';
    localStorage.removeItem(`session_input_${sessionId}`);
    const composer = getPromptComposer(sessionId);
    render(<InputBox sessionId={sessionId} onSend={vi.fn()} disabled={false} />);
    const textarea = screen.getByPlaceholderText(/输入消息/) as HTMLTextAreaElement;

    act(() => composer.setText('把按钮改成蓝色'));
    expect(textarea.value).toBe('把按钮改成蓝色');
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');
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

describe('InputBox 折叠/展开增强语义', () => {
  it('恢复持久化文本与片段后首次进入默认折叠并展示只读摘要，点击摘要展开完整恢复', () => {
    localStorage.setItem('session_input_restore', '首行草稿\n第二行内容');
    localStorage.setItem(
      'session_input_parts_restore',
      JSON.stringify([{ id: 'restored-1', type: 'text', text: '片段内容' }]),
    );
    render(<InputBox sessionId="restore" onSend={vi.fn()} disabled={false} />);

    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    const summary = screen.getByTestId('composer-draft-summary');
    expect(summary.textContent).toContain('首行草稿');
    expect(summary.textContent).toContain('1 个附件');
    expect(summary.textContent).not.toContain('第二行内容');
    // 读屏可感知完整摘要信息（不再被 aria-label 覆盖）
    expect(summary).toHaveAccessibleName(/展开草稿：.*草稿.*首行草稿.*字.*1 个附件/);
    expect(screen.getByTestId('composer-input-region').className).toContain('hidden');

    fireEvent.click(summary);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(textarea.value).toBe('首行草稿\n第二行内容');
    expect(screen.getByTestId('prompt-part').textContent).toContain('片段内容');
    expect(document.activeElement).toBe(textarea);
  });

  it('显式收起带草稿显示只读摘要，重新展开文本与片段完整恢复', () => {
    const sessionId = 'explicit-collapse';
    const composer = getPromptComposer(sessionId);
    render(<InputBox sessionId={sessionId} onSend={vi.fn()} disabled={false} />);
    const textarea = focusAndExpand() as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '第一行\n第二行' } });
    act(() => {
      composer.appendPart({ id: 'part-x', type: 'text', text: '片段' });
    });
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');

    fireEvent.click(screen.getByTestId('composer-collapse'));
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    const summary = screen.getByTestId('composer-draft-summary');
    expect(summary.textContent).toContain('第一行');
    expect(summary.textContent).not.toContain('第二行');
    expect(summary.textContent).toContain('1 个附件');
    expect(screen.getByTestId('composer-input-region').className).toContain('hidden');

    fireEvent.click(summary);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('第一行\n第二行');
    expect(screen.getByTestId('prompt-part').textContent).toContain('片段');
  });

  it('运行中折叠态同时呈现草稿摘要、状态提示与停止，停止不触发展开', () => {
    const onStop = vi.fn();
    localStorage.setItem('session_input_running-draft', '运行中草稿');
    render(
      <InputBox
        sessionId="running-draft"
        onSend={vi.fn()}
        onStop={onStop}
        disabled={false}
        isWorking={true}
      />,
    );
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    expect(screen.getByTestId('composer-draft-summary').textContent).toContain('运行中草稿');
    expect(screen.getByRole('status').textContent).toContain('生成中');

    const stop = screen.getByTestId('composer-collapsed-stop');
    fireEvent.pointerDown(stop);
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    expect(screen.getByTestId('composer-draft-summary').textContent).toContain('运行中草稿');
  });

  it('发送中折叠态状态提示与停止可点击，不展开且不重复触发', () => {
    const onStop = vi.fn();
    render(<InputBox onSend={vi.fn()} onStop={onStop} disabled={false} sending={true} />);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    expect(screen.getByRole('status').textContent).toContain('处理中');
    fireEvent.click(screen.getByRole('button', { name: '停止' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
  });

  it('提交失败（返回 false）保持展开并恢复原内容与片段', async () => {
    const onSend = vi.fn().mockResolvedValue(false);
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = focusAndExpand() as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '失败内容' } });
    fireEvent.click(screen.getByTestId('input-send'));
    await waitFor(() => expect(textarea.value).toBe('失败内容'));
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');
  });

  it('提交 pending 期间打开模式弹窗，成功回包不因陈旧浮层计数收起；关闭弹窗后外部点击才收起', async () => {
    let resolveSend: (value: void) => void = () => {};
    const onSend = vi.fn().mockImplementation(
      () => new Promise<void>((resolve) => {
        resolveSend = resolve;
      }),
    );
    render(
      <InputBox
        onSend={onSend}
        disabled={false}
        status="idling"
        modes={[{ id: 'code', name: 'Code' }]}
        currentModeId="code"
        onSetMode={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    const textarea = focusAndExpand() as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'pending send' } });
    fireEvent.click(screen.getByTestId('input-send'));
    expect(textarea.value).toBe('');

    fireEvent.click(screen.getByRole('button', { name: /Code/ }));
    expect(screen.getByText('切换模式')).toBeDefined();
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');

    await act(async () => {
      resolveSend();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded'),
    );
    expect(screen.getByText('切换模式')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByText('切换模式')).toBeNull();
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');

    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
  });

  it('提交 pending 期间点击外部折叠、随后失败回填时恢复展开并保留文本', async () => {
    let resolveSend: (value: boolean) => void = () => {};
    const onSend = vi.fn().mockImplementation(
      () => new Promise<boolean>((resolve) => {
        resolveSend = resolve;
      }),
    );
    render(<InputBox onSend={onSend} disabled={false} />);
    const textarea = focusAndExpand() as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '失败保留文本' } });
    fireEvent.click(screen.getByTestId('input-send'));
    expect(textarea.value).toBe('');

    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');

    await act(async () => {
      resolveSend(false);
      await Promise.resolve();
    });
    await waitFor(() => expect(textarea.value).toBe('失败保留文本'));
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');
    expect(screen.queryByTestId('composer-draft-summary')).toBeNull();
  });

  it('禁用态草稿摘要向读屏暴露草稿标识/字数/附件数与暂不可发送原因', () => {
    localStorage.setItem('session_input_disabled-summary', '禁用草稿');
    localStorage.setItem(
      'session_input_parts_disabled-summary',
      JSON.stringify([{ id: 'p-1', type: 'text', text: '附件片段' }]),
    );
    render(<InputBox sessionId="disabled-summary" onSend={vi.fn()} disabled={true} />);
    const summary = screen.getByTestId('composer-draft-summary');
    expect(summary).toBeDisabled();
    expect(summary).toHaveAccessibleName(
      /展开草稿：.*草稿.*禁用草稿.*字.*1 个附件.*暂不可发送/,
    );
    fireEvent.click(summary);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
  });

  it('会话切换重置折叠态并保留按会话隔离的草稿摘要', () => {
    const { rerender } = render(<InputBox sessionId="s1" onSend={vi.fn()} disabled={false} />);
    const textarea = focusAndExpand();
    fireEvent.change(textarea, { target: { value: '会话一草稿' } });
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');

    rerender(<InputBox sessionId="s2" onSend={vi.fn()} disabled={false} />);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    expect(screen.getByTestId('composer-draft-summary').textContent).toContain('会话一草稿');
  });

  it('由展开变为 disabled 时收敛到折叠并保留草稿摘要，摘要不可再展开', () => {
    const { rerender } = render(<InputBox onSend={vi.fn()} disabled={false} />);
    const textarea = focusAndExpand();
    fireEvent.change(textarea, { target: { value: '待发送草稿' } });
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');

    rerender(<InputBox onSend={vi.fn()} disabled={true} />);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
    const summary = screen.getByTestId('composer-draft-summary');
    expect(summary.textContent).toContain('待发送草稿');
    fireEvent.click(summary);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
  });

  it('命令建议外部首次点击仅关闭建议不丢文本，清空后再点击外部收起', () => {
    render(
      <InputBox
        onSend={vi.fn()}
        disabled={false}
        availableCommands={[{ name: 'clear', description: 'Clear session' }]}
      />,
    );
    const textarea = focusAndExpand() as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '/cl' } });
    expect(screen.getByTestId('command-suggest')).toBeDefined();

    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(screen.queryByTestId('command-suggest')).toBeNull();
    expect(textarea.value).toBe('/cl');
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');

    // 仍有草稿：再次外部点击仍保持展开
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');

    // 清空草稿后外部点击收起
    fireEvent.change(textarea, { target: { value: '' } });
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
  });

  it('Esc 优先关闭命令建议且不丢文本，无草稿且无浮层时收起', () => {
    render(
      <InputBox
        onSend={vi.fn()}
        disabled={false}
        availableCommands={[{ name: 'clear', description: 'Clear session' }]}
      />,
    );
    const textarea = focusAndExpand() as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '/cl' } });
    expect(screen.getByTestId('command-suggest')).toBeDefined();
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(screen.queryByTestId('command-suggest')).toBeNull();
    expect(textarea.value).toBe('/cl');
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');

    fireEvent.change(textarea, { target: { value: '' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
  });

  it('IME 组合输入与语音转写期间拒绝收起，显式收起按钮禁用并展示可读原因（对辅助技术可见）', () => {
    render(<InputBox onSend={vi.fn()} disabled={false} />);
    const textarea = focusAndExpand();
    fireEvent.compositionStart(textarea);
    fireEvent.click(screen.getByTestId('composer-collapse'));
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('expanded');
    const collapseBtn = screen.getByTestId('composer-collapse') as HTMLButtonElement;
    expect(collapseBtn.disabled).toBe(true);
    expect(collapseBtn.getAttribute('title')).toContain('输入法');
    const reason = screen.getByTestId('composer-collapse-reason');
    expect(reason.getAttribute('role')).toBe('status');
    expect(reason.textContent).toContain('输入法');
    expect(collapseBtn.getAttribute('aria-describedby')).toBe('composer-collapse-reason');
    fireEvent.compositionEnd(textarea);
    expect(collapseBtn.disabled).toBe(false);
    expect(screen.queryByTestId('composer-collapse-reason')).toBeNull();
    expect(collapseBtn.getAttribute('aria-describedby')).toBeNull();
  });

  it('折叠态停止按钮在途防重复点击，请求结束或离开运行态后可再次停止', async () => {
    let resolveStop: (value: void) => void = () => {};
    const onStop = vi.fn().mockImplementation(() => new Promise<void>((resolve) => {
      resolveStop = resolve;
    }));
    render(<InputBox onSend={vi.fn()} onStop={onStop} disabled={false} isWorking={true} />);
    const stop = screen.getByTestId('composer-collapsed-stop') as HTMLButtonElement;
    fireEvent.pointerDown(stop);
    fireEvent.click(stop);
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(stop.disabled).toBe(true);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');

    await act(async () => {
      resolveStop();
      await Promise.resolve();
    });
    await waitFor(() => expect(stop.disabled).toBe(false));
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('input-box').getAttribute('data-presentation')).toBe('collapsed');
  });

  it('展开态停止按钮共用防重复守卫，离开运行态后复位', () => {
    const onStop = vi.fn();
    const { rerender } = render(
      <InputBox onSend={vi.fn()} onStop={onStop} disabled={false} isWorking={true} />,
    );
    focusAndExpand(/加入队列/);
    const stop = screen.getByTestId('input-stop') as HTMLButtonElement;
    fireEvent.click(stop);
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(stop.disabled).toBe(true);

    rerender(<InputBox onSend={vi.fn()} onStop={onStop} disabled={false} isWorking={false} />);
    rerender(<InputBox onSend={vi.fn()} onStop={onStop} disabled={false} isWorking={true} />);
    focusAndExpand(/加入队列/);
    const nextStop = screen.getByTestId('input-stop') as HTMLButtonElement;
    expect(nextStop.disabled).toBe(false);
    fireEvent.click(nextStop);
    expect(onStop).toHaveBeenCalledTimes(2);
  });
});
