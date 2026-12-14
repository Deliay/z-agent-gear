// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReviewComment } from '../../../../lib/preview/types';
import { InlineAnnotationZone, type InlineAnnotationZoneProps } from '../InlineAnnotationZone';
import { MAX_ANNOTATION_BODY_LENGTH } from '../../../../lib/preview/annotation-limits';

function comment(id: string, startLine: number, endLine: number, body: string, createdAt: string): ReviewComment {
  return {
    id,
    anchor: { kind: 'code', filePath: 'src/a.ts', startLine, endLine },
    body,
    createdAt,
  };
}

function baseProps(overrides: Partial<InlineAnnotationZoneProps> = {}): InlineAnnotationZoneProps {
  return {
    range: { startLine: 10, endLine: 12 },
    comments: [
      comment('c2', 12, 14, 'second-start-12', '2026-12-14T02:00:00Z'),
      comment('outside', 1, 2, 'outside', '2026-12-14T00:00:00Z'),
      comment('c1', 10, 10, 'first-start-10', '2026-12-14T03:00:00Z'),
      comment('c1b', 10, 12, 'same-start-late', '2026-12-14T04:00:00Z'),
    ],
    editable: true,
    draft: '',
    onDraftChange: vi.fn(),
    editingCommentId: null,
    editBody: '',
    onEditBodyChange: vi.fn(),
    onStartEdit: vi.fn(),
    onCancelEdit: vi.fn(),
    onSaveEdit: vi.fn(),
    onRemoveComment: vi.fn(),
    onCommit: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('InlineAnnotationZone (T-MIA-WEB5/6/7/13)', () => {
  it('展示目标范围与全部相交批注（各自范围 + 时间），按起始行/时间排序', () => {
    render(<InlineAnnotationZone {...baseProps()} />);
    expect(screen.getByTestId('inline-annotation-zone').getAttribute('role')).toBe('region');
    expect(screen.getByTestId('inline-annotation-zone').getAttribute('aria-label')).toContain('L10-L12');
    expect(screen.getByTestId('inline-zone-range').textContent).toBe('L10-L12');
    const items = screen.getAllByTestId('inline-comment-item');
    expect(items).toHaveLength(3);
    expect(items.map((item) => item.getAttribute('data-comment-id'))).toEqual(['c1', 'c1b', 'c2']);
    expect(items[0].textContent).toContain('first-start-10');
    expect(items[0].textContent).toContain('L10');
    expect(items[2].textContent).toContain('L12-L14');
    expect(screen.queryByText('outside')).toBeNull();
  });

  it('空内容不可提交，纯空白视为空', () => {
    const onCommit = vi.fn();
    const { rerender } = render(<InlineAnnotationZone {...baseProps({ onCommit })} />);
    expect((screen.getByTestId('inline-annotation-submit') as HTMLButtonElement).disabled).toBe(true);
    rerender(<InlineAnnotationZone {...baseProps({ draft: '   ', onCommit })} />);
    expect((screen.getByTestId('inline-annotation-submit') as HTMLButtonElement).disabled).toBe(true);
    rerender(<InlineAnnotationZone {...baseProps({ draft: '  fix it  ', onCommit })} />);
    expect((screen.getByTestId('inline-annotation-submit') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('inline-annotation-submit'));
    expect(onCommit).toHaveBeenCalledWith('fix it');
  });

  it('提交回调收到 trim 后内容；Cmd/Ctrl+Enter 提交；IME 组合输入不提交', () => {
    const onCommit = vi.fn();
    render(<InlineAnnotationZone {...baseProps({ draft: '  fix it  ', onCommit })} />);
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), { key: 'Enter', ctrlKey: true });
    expect(onCommit).toHaveBeenCalledWith('fix it');
    onCommit.mockClear();
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), { key: 'Enter', metaKey: true });
    expect(onCommit).toHaveBeenCalledWith('fix it');
    onCommit.mockClear();
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), {
      key: 'Enter',
      ctrlKey: true,
      isComposing: true,
    });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('编辑/删除回调与只读态隐藏编辑删除与新增', () => {
    const onStartEdit = vi.fn();
    const onRemoveComment = vi.fn();
    const { rerender } = render(
      <InlineAnnotationZone
        {...baseProps({ onStartEdit, onRemoveComment })}
      />,
    );
    fireEvent.click(screen.getAllByTestId('inline-comment-edit')[0]);
    expect(onStartEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1' }));
    fireEvent.click(screen.getAllByTestId('inline-comment-delete')[0]);
    expect(onRemoveComment).toHaveBeenCalledWith('c1');

    rerender(<InlineAnnotationZone {...baseProps({ editable: false })} />);
    expect(screen.queryByTestId('inline-comment-edit')).toBeNull();
    expect(screen.queryByTestId('inline-comment-delete')).toBeNull();
    expect(screen.queryByTestId('inline-annotation-input')).toBeNull();
    expect(screen.getAllByTestId('inline-comment-item')).toHaveLength(3);
  });

  it('编辑态保存校验与 Esc 两级：第一次退出编辑，第二次收起', () => {
    const onSaveEdit = vi.fn();
    const onCancelEdit = vi.fn();
    const onCancel = vi.fn();
    const { rerender } = render(
      <InlineAnnotationZone
        {...baseProps({
          editingCommentId: 'c1',
          editBody: '  updated  ',
          onSaveEdit,
          onCancelEdit,
          onCancel,
        })}
      />,
    );
    fireEvent.keyDown(screen.getByTestId('inline-edit-input'), { key: 'Enter', metaKey: true });
    expect(onSaveEdit).toHaveBeenCalledWith('c1', 'updated');
    fireEvent.keyDown(screen.getByTestId('inline-edit-input'), { key: 'Escape' });
    expect(onCancelEdit).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();

    rerender(
      <InlineAnnotationZone
        {...baseProps({ editingCommentId: null, onCancelEdit, onCancel })}
      />,
    );
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('长度超限就地提示、阻止提交、保留输入；编辑路径同样校验', () => {
    const longBody = 'a'.repeat(MAX_ANNOTATION_BODY_LENGTH + 1);
    const onCommit = vi.fn();
    const { rerender } = render(
      <InlineAnnotationZone {...baseProps({ draft: longBody, onCommit })} />,
    );
    expect(screen.getByTestId('inline-annotation-limit-error')).toBeTruthy();
    expect((screen.getByTestId('inline-annotation-submit') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('inline-annotation-input') as HTMLTextAreaElement).value).toBe(longBody);
    expect(screen.getByTestId('inline-annotation-length').textContent).toContain(String(MAX_ANNOTATION_BODY_LENGTH + 1));
    fireEvent.keyDown(screen.getByTestId('inline-annotation-input'), { key: 'Enter', ctrlKey: true });
    expect(onCommit).not.toHaveBeenCalled();

    rerender(
      <InlineAnnotationZone
        {...baseProps({
          editingCommentId: 'c1',
          editBody: longBody,
        })}
      />,
    );
    expect(screen.getByTestId('inline-edit-limit-error')).toBeTruthy();
    expect((screen.getByTestId('inline-edit-save') as HTMLButtonElement).disabled).toBe(true);
  });

  it('高度上报使用 border-box 高度（含 padding/border），不使用缺少内边距的 contentRect', () => {
    const callbacks: Array<(entries: ResizeObserverEntry[]) => void> = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      constructor(callback: (entries: ResizeObserverEntry[]) => void) {
        callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: MockResizeObserver,
    });
    try {
      const onHeightChange = vi.fn();
      render(<InlineAnnotationZone {...baseProps({ onHeightChange })} />);
      expect(callbacks.length).toBeGreaterThan(0);
      act(() => {
        callbacks[0]([{
          contentRect: { height: 122 },
          borderBoxSize: [{ blockSize: 140 }],
        } as unknown as ResizeObserverEntry]);
      });
      expect(onHeightChange).toHaveBeenLastCalledWith(140);
    } finally {
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: OriginalResizeObserver,
      });
    }
  });

  it('根节点阻断 mousedown / pointerdown / keydown / keyup 冒泡但不 preventDefault', () => {
    const parentMouseDown = vi.fn();
    const parentPointerDown = vi.fn();
    const parentKeyDown = vi.fn();
    const parentKeyUp = vi.fn();
    render(
      <div onMouseDown={parentMouseDown} onPointerDown={parentPointerDown} onKeyDown={parentKeyDown} onKeyUp={parentKeyUp}>
        <InlineAnnotationZone {...baseProps()} />
      </div>,
    );
    const root = screen.getByTestId('inline-annotation-zone');
    fireEvent.mouseDown(root);
    fireEvent.pointerDown(root);
    const keyEvent = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    root.dispatchEvent(keyEvent);
    fireEvent.keyUp(root, { key: 'a' });
    expect(parentMouseDown).not.toHaveBeenCalled();
    expect(parentPointerDown).not.toHaveBeenCalled();
    expect(parentKeyDown).not.toHaveBeenCalled();
    expect(parentKeyUp).not.toHaveBeenCalled();
    expect(keyEvent.defaultPrevented).toBe(false);
  });
});
