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
