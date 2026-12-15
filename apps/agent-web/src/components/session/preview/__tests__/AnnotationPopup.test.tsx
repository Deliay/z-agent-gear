// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AnnotationPopup } from '../AnnotationPopup';
import { computePopupPosition } from '../../../../lib/preview/popup-position';

beforeEach(() => {
  cleanup();
  Object.defineProperty(window, 'innerWidth', { value: 1024, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('computePopupPosition（T-POP4~6 纯函数）', () => {
  it('T-POP4 底部空间不足向上翻转，最终矩形在视口内', () => {
    const pos = computePopupPosition(
      { left: 100, top: 700, right: 200, bottom: 720, width: 100, height: 20 },
      { width: 1024, height: 768 },
      { width: 288, height: 160 },
    );
    expect(pos.placement).toBe('above');
    expect(pos.top).toBeGreaterThanOrEqual(8);
    expect(pos.top + 160).toBeLessThanOrEqual(768 - 8 + 1);
  });

  it('T-POP5 左右越界水平钳制到 [8, innerWidth-width-8]', () => {
    const right = computePopupPosition(
      { left: 1000, top: 100, right: 1020, bottom: 120, width: 20, height: 20 },
      { width: 1024, height: 768 },
      { width: 288, height: 160 },
    );
    expect(right.left).toBe(1024 - 288 - 8);
    const left = computePopupPosition(
      { left: -50, top: 100, right: -30, bottom: 120, width: 20, height: 20 },
      { width: 1024, height: 768 },
      { width: 288, height: 160 },
    );
    expect(left.left).toBe(8);
    const narrow = computePopupPosition(
      { left: 0, top: 100, right: 10, bottom: 120, width: 10, height: 20 },
      { width: 320, height: 568 },
      { width: 288, height: 160 },
    );
    expect(narrow.left).toBeGreaterThanOrEqual(8);
    expect(narrow.left + narrow.width).toBeLessThanOrEqual(320 - 8);
  });

  it('T-POP6 超长内容受 maxHeight 限制（内部滚动由组件承担）', () => {
    const pos = computePopupPosition(
      { left: 20, top: 100, right: 80, bottom: 120, width: 60, height: 20 },
      { width: 390, height: 844 },
      { width: 288, height: 900 },
    );
    expect(pos.maxHeight).toBeLessThanOrEqual(844 - 16);
    expect(pos.maxHeight).toBeGreaterThan(0);
  });
});

describe('AnnotationPopup（T-POP1~3/6/7）', () => {
  it('T-POP1 Cmd/Ctrl+Enter 提交非空，空内容不提交', () => {
    const onConfirm = vi.fn();
    render(<AnnotationPopup anchorLabel="L12" onConfirm={onConfirm} onCancel={vi.fn()} />);
    const input = screen.getByTestId('annotation-input');
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '  fix it  ' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onConfirm).toHaveBeenCalledWith('fix it');
  });

  it('T-POP2 Esc 取消不提交', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<AnnotationPopup anchorLabel="L12" onConfirm={onConfirm} onCancel={onCancel} />);
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: 'x' } });
    fireEvent.keyDown(screen.getByTestId('annotation-input'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('T-POP3 IME 组合输入中（isComposing / keyCode 229）不提交、不丢字', () => {
    const onConfirm = vi.fn();
    render(<AnnotationPopup anchorLabel="L12" onConfirm={onConfirm} onCancel={vi.fn()} />);
    const input = screen.getByTestId('annotation-input');
    fireEvent.change(input, { target: { value: '中文' } });
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true, keyCode: 229 });
    expect(onConfirm).not.toHaveBeenCalled();
    expect((input as HTMLTextAreaElement).value).toBe('中文');
  });

  it('T-POP6 弹层 portal 到 body、fixed 定位并带 max-height 内部滚动', () => {
    render(
      <AnnotationPopup
        anchorLabel="x"
        anchorRect={{ left: 10, top: 10, right: 30, bottom: 30, width: 20, height: 20 }}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const popup = screen.getByTestId('annotation-popup');
    expect(popup.parentElement).toBe(document.body);
    expect(popup.style.position).toBe('fixed');
    expect(popup.querySelector('.overflow-y-auto')).toBeTruthy();
    expect(popup.style.maxHeight).not.toBe('');
    expect(screen.getByText('Ctrl/⌘ + Enter 提交 · Esc 取消')).toBeTruthy();
  });

  it('T-POP7 打开自动聚焦输入框；关闭回调由父级恢复焦点', () => {
    const onCancel = vi.fn();
    render(<AnnotationPopup anchorLabel="x" onConfirm={vi.fn()} onCancel={onCancel} />);
    expect(document.activeElement).toBe(screen.getByTestId('annotation-input'));
    fireEvent.click(screen.getByTestId('annotation-cancel'));
    expect(onCancel).toHaveBeenCalled();
  });

  it('按钮确认裁剪首尾空白且空内容禁用', () => {
    const onConfirm = vi.fn();
    render(<AnnotationPopup anchorLabel="x" onConfirm={onConfirm} onCancel={vi.fn()} />);
    expect(screen.getByTestId('annotation-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('annotation-input'), { target: { value: '  body  ' } });
    fireEvent.click(screen.getByTestId('annotation-confirm'));
    expect(onConfirm).toHaveBeenCalledWith('body');
  });
});
