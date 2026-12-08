import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import QueuedPromptBar from './QueuedPromptBar';
import type { QueuedPromptData } from '../../graphql/types';

function makePrompt(overrides: Partial<QueuedPromptData> = {}): QueuedPromptData {
  return {
    id: 'qp-1',
    sessionId: 'session-1',
    content: '补充一条约束说明',
    parts: [{ type: 'text', text: '补充一条约束说明' }],
    mode: 'QUEUE',
    status: 'PENDING',
    error: null,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

describe('QueuedPromptBar', () => {
  it('T-PQW4: 空队列收起不占位', () => {
    const { container } = render(<QueuedPromptBar prompts={[]} />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('queued-prompt-bar')).toBeNull();
  });

  it('T-PQW4: 默认折叠展示「待发 N 条」，展开后按顺序展示预览', () => {
    render(
      <QueuedPromptBar
        prompts={[
          makePrompt({ id: 'a', content: '第一条' }),
          makePrompt({ id: 'b', content: '第二条' }),
        ]}
      />,
    );
    const toggle = screen.getByTestId('queued-prompt-toggle');
    expect(toggle.textContent).toContain('待发 2 条');
    expect(toggle.querySelector('.lucide-chevron-down')).not.toBeNull();
    expect(screen.queryByTestId('queued-prompt-list')).toBeNull();

    fireEvent.click(toggle);
    const list = screen.getByTestId('queued-prompt-list');
    expect(list).toBeDefined();
    expect(toggle.getAttribute('aria-controls')).toBe(list.id);
    expect(toggle.querySelector('.lucide-chevron-up')).not.toBeNull();
    const items = screen.getAllByTestId('queued-prompt-item');
    expect(items).toHaveLength(2);
    expect(items[0]?.getAttribute('data-prompt-id')).toBe('a');
    expect(items[0]?.textContent).toContain('第一条');
  });

  it('T-PQW4: 非文本片段渲染占位卡片（类型/名称/大小，不渲染 base64）', () => {
    render(
      <QueuedPromptBar
        prompts={[
          makePrompt({
            content: '看这张图',
            parts: [
              { type: 'text', text: '看这张图' },
              { type: 'image', data: null, mimeType: 'image/png', name: 'shot.png', size: 4096 },
            ],
          }),
        ]}
      />,
    );
    fireEvent.click(screen.getByTestId('queued-prompt-toggle'));
    const part = screen.getByTestId('queued-prompt-part');
    expect(part.getAttribute('data-part-type')).toBe('image');
    expect(part.textContent).toContain('图片');
    expect(part.textContent).toContain('shot.png');
    expect(part.textContent).toContain('4 KB');
    expect(document.body.innerHTML).not.toContain('base64,');
  });

  it('T-PQW4~6: 编辑 / 删除 / 立即纠偏回调带完整队列项', () => {
    const writeBar = {
      onEdit: vi.fn(),
      onRemove: vi.fn(),
      onSteer: vi.fn(),
    };
    render(<QueuedPromptBar prompts={[makePrompt()]} {...writeBar} />);
    fireEvent.click(screen.getByTestId('queued-prompt-toggle'));

    fireEvent.click(screen.getByTestId('queued-prompt-edit'));
    expect(writeBar.onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'qp-1' }));

    fireEvent.click(screen.getByTestId('queued-prompt-remove'));
    expect(writeBar.onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: 'qp-1' }));

    fireEvent.click(screen.getByTestId('queued-prompt-steer'));
    expect(writeBar.onSteer).toHaveBeenCalledWith(expect.objectContaining({ id: 'qp-1' }));
  });

  it('T-PQW5: STEER 项展示纠偏徽标且不再提供「转为纠偏」', () => {
    render(<QueuedPromptBar prompts={[makePrompt({ mode: 'STEER' })]} />);
    fireEvent.click(screen.getByTestId('queued-prompt-toggle'));
    expect(screen.getByTestId('queued-prompt-steer-badge').textContent).toContain('纠偏');
    expect(screen.queryByTestId('queued-prompt-steer')).toBeNull();
  });

  it('T-PQW8: 恢复提示态高亮「继续发送 / 清空队列」并回调', () => {
    const onContinue = vi.fn();
    const onClear = vi.fn();
    render(
      <QueuedPromptBar
        prompts={[makePrompt()]}
        resumeHint
        onContinue={onContinue}
        onClear={onClear}
      />,
    );
    expect(screen.getByTestId('queued-prompt-resume-hint').textContent).toContain('1');
    fireEvent.click(screen.getByTestId('queued-prompt-continue'));
    expect(onContinue).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId('queued-prompt-clear'));
    expect(onClear).toHaveBeenCalledOnce();
  });

  it('T-PQW8: 操作进行中或只读态禁用队列操作', () => {
    render(<QueuedPromptBar prompts={[makePrompt()]} busy onEdit={vi.fn()} />);
    fireEvent.click(screen.getByTestId('queued-prompt-toggle'));
    expect((screen.getByTestId('queued-prompt-edit') as HTMLButtonElement).disabled).toBe(true);

    const { unmount } = render(<QueuedPromptBar prompts={[makePrompt()]} readOnly onEdit={vi.fn()} />);
    fireEvent.click(screen.getAllByTestId('queued-prompt-toggle')[1]!);
    expect((screen.getAllByTestId('queued-prompt-edit')[1] as HTMLButtonElement).disabled).toBe(true);
    unmount();
  });

  it('T-PQW4: 长文本与长文件名不撑破容器（min-w-0 / wrap-anywhere）', () => {
    render(
      <QueuedPromptBar
        prompts={[
          makePrompt({
            content: 'A'.repeat(400),
            parts: [{ type: 'image', data: null, name: 'very-long-file-name-'.repeat(20) }],
          }),
        ]}
      />,
    );
    fireEvent.click(screen.getByTestId('queued-prompt-toggle'));
    expect(screen.getByTestId('queued-prompt-content').className).toContain('wrap-anywhere');
    const preview = screen.getByTestId('queued-prompt-content');
    expect(preview.className).toContain('line-clamp-2');
    // 预览先按字符截断（200 + 省略号），避免完整大文本进入 DOM
    expect(preview.textContent).toHaveLength(201);
    expect(preview.textContent?.endsWith('…')).toBe(true);
    expect(screen.getByTestId('queued-prompt-part').className).toContain('truncate');
  });

  it('T-PQW7: steer_timeout 错误在队列条常驻提示并可关闭', () => {
    const onDismissError = vi.fn();
    render(
      <QueuedPromptBar
        prompts={[makePrompt()]}
        error={{ queuedPromptId: 'qp-1', kind: 'steer_timeout', message: '纠偏未中断', at: Date.now() }}
        onDismissError={onDismissError}
      />,
    );
    expect(screen.getByTestId('queued-prompt-error').textContent).toContain('随本轮结束优先发送');
    fireEvent.click(screen.getByTestId('queued-prompt-error-dismiss'));
    expect(onDismissError).toHaveBeenCalledOnce();
  });

  it('T-PQWB2: 计数使用 tabular-nums（数值对齐口径）', () => {
    render(<QueuedPromptBar prompts={[makePrompt()]} />);
    const count = screen.getByTestId('queued-prompt-toggle').querySelector('.tabular-nums');
    expect(count?.textContent).toBe('1');
  });

  it('P2 返工: 错误提示与条目绑定——对应项离队或非 steer_timeout 不展示', () => {
    const { rerender } = render(
      <QueuedPromptBar
        prompts={[makePrompt({ id: 'other' })]}
        error={{ queuedPromptId: 'qp-1', kind: 'steer_timeout', message: '纠偏未中断', at: Date.now() }}
      />,
    );
    expect(screen.queryByTestId('queued-prompt-error')).toBeNull();

    rerender(
      <QueuedPromptBar
        prompts={[makePrompt({ id: 'qp-1' })]}
        error={{ queuedPromptId: 'qp-1', kind: 'dispatch_failed', message: '派发失败', at: Date.now() }}
      />,
    );
    expect(screen.queryByTestId('queued-prompt-error')).toBeNull();
  });

  it('P2 返工: steer_timeout 真实载荷 queuedPromptId:null 时绑定队首 STEER 项展示', () => {
    const { rerender } = render(
      <QueuedPromptBar
        prompts={[makePrompt({ id: 'steer-1', mode: 'STEER' })]}
        error={{ queuedPromptId: null, kind: 'steer_timeout', message: '纠偏未中断', at: Date.now() }}
      />,
    );
    expect(screen.getByTestId('queued-prompt-error').textContent).toContain('随本轮结束优先发送');

    // 快照不再存在 STEER 项 → 提示不展示
    rerender(
      <QueuedPromptBar
        prompts={[makePrompt({ id: 'queue-1', mode: 'QUEUE' })]}
        error={{ queuedPromptId: null, kind: 'steer_timeout', message: '纠偏未中断', at: Date.now() }}
      />,
    );
    expect(screen.queryByTestId('queued-prompt-error')).toBeNull();
  });
});
