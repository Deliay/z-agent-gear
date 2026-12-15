// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AnnotationList } from '../AnnotationList';
import type { ReviewComment } from '../../../../lib/preview/types';

const comments: ReviewComment[] = [
  {
    id: 'c1',
    anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 2, endLine: 4 },
    body: 'check this line',
    createdAt: '2026-12-14T00:00:00Z',
  },
];

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AnnotationList (T-MIA-WEB18)', () => {
  it('提供 onActivate 时点击正文/锚点回调定位', () => {
    const onActivate = vi.fn();
    render(<AnnotationList comments={comments} onRemove={vi.fn()} onActivate={onActivate} />);
    fireEvent.click(screen.getByTestId('annotation-activate'));
    expect(onActivate).toHaveBeenCalledWith(comments[0]);
    expect(screen.getByTestId('annotation-activate').textContent).toContain('L2-L4');
    expect(screen.getByTestId('annotation-activate').textContent).toContain('check this line');
  });

  it('不提供 onActivate 时保持只读文本 + 删除', () => {
    const onRemove = vi.fn();
    render(<AnnotationList comments={comments} onRemove={onRemove} />);
    expect(screen.queryByTestId('annotation-activate')).toBeNull();
    expect(screen.getByTestId('annotation-list').textContent).toContain('check this line');
    fireEvent.click(screen.getByTestId('annotation-remove'));
    expect(onRemove).toHaveBeenCalledWith('c1');
  });

  it('空态', () => {
    render(<AnnotationList comments={[]} onRemove={vi.fn()} />);
    expect(screen.getByText('暂无批注')).toBeTruthy();
  });
});

const detailedComments: ReviewComment[] = [
  { id: 'c1', anchor: { kind: 'markdown', text: '一段被选中的很长很长的文本内容用于截断检查', startOffset: 0, endOffset: 10 }, body: '第一条批注', createdAt: '' },
  { id: 'c2', anchor: { kind: 'code', filePath: 'a.ts', startLine: 2, endLine: 3 }, body: '第二条批注', createdAt: '' },
];

beforeEach(() => cleanup());

describe('AnnotationList（T-LST1~8）', () => {
  it('T-LST1 空列表显示 emptyText / 暂无批注', () => {
    render(<AnnotationList comments={[]} onRemove={vi.fn()} />);
    expect(screen.getByTestId('annotation-empty').textContent).toContain('暂无批注');
    cleanup();
    render(<AnnotationList comments={[]} onRemove={vi.fn()} emptyText="无批注" />);
    expect(screen.getByTestId('annotation-empty').textContent).toBe('无批注');
  });

  it('T-LST2 折叠/展开：计数 tabular-nums，折叠后不渲染条目', () => {
    render(<AnnotationList comments={detailedComments} onRemove={vi.fn()} />);
    const count = screen.getByTestId('annotation-count');
    expect(count.textContent).toBe('2');
    expect(count.className).toContain('tabular-nums');
    expect(screen.getByTestId('annotation-list-toggle').getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByTestId('annotation-list-toggle'));
    expect(screen.queryByTestId('annotation-item')).toBeNull();
    fireEvent.click(screen.getByTestId('annotation-list-toggle'));
    expect(screen.getAllByTestId('annotation-item')).toHaveLength(2);
  });

  it('T-LST3 就地编辑：保存上抛 (id, body)，空白禁用，取消不改动', () => {
    const onUpdate = vi.fn();
    render(<AnnotationList comments={detailedComments} onRemove={vi.fn()} onUpdate={onUpdate} />);
    fireEvent.click(screen.getAllByTestId('annotation-edit')[0]);
    const input = screen.getByTestId('annotation-edit-input');
    expect((input as HTMLTextAreaElement).value).toBe('第一条批注');
    fireEvent.change(input, { target: { value: '   ' } });
    expect(screen.getByTestId('annotation-save')).toBeDisabled();
    fireEvent.change(input, { target: { value: '改过的正文' } });
    fireEvent.click(screen.getByTestId('annotation-save'));
    expect(onUpdate).toHaveBeenCalledWith('c1', '改过的正文');
    expect(screen.queryByTestId('annotation-edit-input')).toBeNull();

    onUpdate.mockClear();
    fireEvent.click(screen.getAllByTestId('annotation-edit')[0]);
    fireEvent.change(screen.getByTestId('annotation-edit-input'), { target: { value: '不保存' } });
    fireEvent.click(screen.getByTestId('annotation-edit-cancel'));
    expect(onUpdate).not.toHaveBeenCalled();
    expect(screen.getByText('第一条批注')).toBeTruthy();
  });

  it('T-LST4 点击定位与失败提示「位置已变化」', () => {
    const onLocate = vi.fn();
    render(
      <AnnotationList
        comments={detailedComments}
        onRemove={vi.fn()}
        onLocate={onLocate}
        locateFailedIds={new Set(['c1'])}
      />,
    );
    fireEvent.click(screen.getAllByTestId('annotation-locate')[1]);
    expect(onLocate).toHaveBeenCalledWith('c2');
    expect(screen.getByTestId('annotation-locate-failed').textContent).toContain('位置已变化');
  });

  it('T-LST5 长锚点/长正文 title 完整、展示截断且无横向撑破类', () => {
    render(<AnnotationList comments={detailedComments} onRemove={vi.fn()} />);
    const anchor = screen.getAllByText(/一段被选中的/)[0];
    expect(anchor.getAttribute('title')).toContain('一段被选中的很长很长的文本内容用于截断检查');
    expect(anchor.className).toContain('truncate');
    const item = screen.getAllByTestId('annotation-item')[0];
    expect(item.className).toContain('min-w-0');
  });

  it('T-LST6 删除只回调目标 id', () => {
    const onRemove = vi.fn();
    render(<AnnotationList comments={detailedComments} onRemove={onRemove} />);
    fireEvent.click(screen.getAllByTestId('annotation-remove')[1]);
    expect(onRemove).toHaveBeenCalledWith('c2');
    expect(screen.getAllByTestId('annotation-item')).toHaveLength(2);
  });

  it('T-LST7 编辑快捷键：Cmd/Ctrl+Enter 保存非空、Esc 取消、IME 忽略', () => {
    const onUpdate = vi.fn();
    render(<AnnotationList comments={detailedComments} onRemove={vi.fn()} onUpdate={onUpdate} />);
    fireEvent.click(screen.getAllByTestId('annotation-edit')[0]);
    const input = screen.getByTestId('annotation-edit-input');
    fireEvent.change(input, { target: { value: '快捷键' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(onUpdate).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(onUpdate).toHaveBeenCalledWith('c1', '快捷键');

    onUpdate.mockClear();
    fireEvent.click(screen.getAllByTestId('annotation-edit')[0]);
    const input2 = screen.getByTestId('annotation-edit-input');
    fireEvent.change(input2, { target: { value: '取消' } });
    fireEvent.keyDown(input2, { key: 'Escape' });
    expect(onUpdate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('annotation-edit-input')).toBeNull();
  });

  it('T-LST8 删除正在编辑的批注：退出编辑态、清空 draft、无残留输入框', () => {
    const { rerender } = render(
      <AnnotationList comments={detailedComments} onRemove={vi.fn()} onUpdate={vi.fn()} />,
    );
    fireEvent.click(screen.getAllByTestId('annotation-edit')[0]);
    fireEvent.change(screen.getByTestId('annotation-edit-input'), { target: { value: '草稿' } });
    // 父级删除该条后列表同步移除
    rerender(
      <AnnotationList comments={detailedComments.slice(1)} onRemove={vi.fn()} onUpdate={vi.fn()} />,
    );
    expect(screen.queryByTestId('annotation-edit-input')).toBeNull();
    expect(screen.getAllByTestId('annotation-item')).toHaveLength(1);
  });
});
