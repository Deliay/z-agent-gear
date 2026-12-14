// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ReviewNudgeBar } from '../ReviewNudgeBar';

describe('ReviewNudgeBar（T-RXP-WEB10）', () => {
  it('展示文件数文案，查看/稍后回调', () => {
    const onView = vi.fn();
    const onDismiss = vi.fn();
    render(<ReviewNudgeBar fileCount={3} onView={onView} onDismiss={onDismiss} />);

    expect(screen.getByTestId('review-nudge-text').textContent).toContain('Agent 请求你评审 3 个文件');
    fireEvent.click(screen.getByTestId('review-nudge-view'));
    expect(onView).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('review-nudge-dismiss'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    cleanup();
  });

  it('文件数 0 也可读（兜底文件列表缺失时）', () => {
    render(<ReviewNudgeBar fileCount={0} onView={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByTestId('review-nudge-text').textContent).toContain('0 个文件');
  });
});
