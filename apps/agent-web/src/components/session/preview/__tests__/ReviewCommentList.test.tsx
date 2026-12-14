// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ReviewCommentList } from '../ReviewCommentList';
import type { ReviewComment } from '../../../../lib/preview/types';

const comments: ReviewComment[] = [
  {
    id: 'c1',
    anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 3, endLine: 5 },
    body: '第一行批注正文',
    createdAt: '2026-12-14T00:00:00Z',
  },
  {
    id: 'c2',
    anchor: { kind: 'markdown', text: '一段被选中的很长很长的文本内容用于截断检查', startOffset: 0, endOffset: 10 },
    body: '第二行批注正文',
    createdAt: '2026-12-14T00:00:00Z',
  },
];

beforeEach(() => cleanup());

describe('ReviewCommentList（T-RVDP27）', () => {
  it('展示锚点摘要与正文；默认展开可折叠', () => {
    render(<ReviewCommentList comments={comments} editable />);
    expect(screen.getByTestId('review-comment-count').textContent).toBe('2');
    expect(screen.getByText('L3-L5')).toBeTruthy();
    expect(screen.getByText('第一行批注正文')).toBeTruthy();
    expect(screen.getByTestId('review-comment-toggle').getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(screen.getByTestId('review-comment-toggle'));
    expect(screen.queryByTestId('review-comment-item')).toBeNull();
  });

  it('就地编辑：保存回传新正文；取消不改变原文', () => {
    const onUpdate = vi.fn();
    render(<ReviewCommentList comments={comments} editable onUpdate={onUpdate} />);
    fireEvent.click(screen.getAllByTestId('review-comment-edit')[0]);
    const input = screen.getByTestId('review-comment-input');
    expect((input as HTMLTextAreaElement).value).toBe('第一行批注正文');
    fireEvent.change(input, { target: { value: '改过的正文' } });
    fireEvent.click(screen.getByTestId('review-comment-save'));
    expect(onUpdate).toHaveBeenCalledWith('c1', '改过的正文');
    expect(screen.queryByTestId('review-comment-input')).toBeNull();

    fireEvent.click(screen.getAllByTestId('review-comment-edit')[0]);
    fireEvent.change(screen.getByTestId('review-comment-input'), { target: { value: '不应保存' } });
    fireEvent.click(screen.getByTestId('review-comment-cancel'));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(screen.getByText('第一行批注正文')).toBeTruthy();
  });

  it('空正文不可保存', () => {
    render(<ReviewCommentList comments={comments} editable onUpdate={vi.fn()} />);
    fireEvent.click(screen.getAllByTestId('review-comment-edit')[0]);
    fireEvent.change(screen.getByTestId('review-comment-input'), { target: { value: '   ' } });
    expect(screen.getByTestId('review-comment-save')).toBeDisabled();
  });

  it('删除与定位回调', () => {
    const onRemove = vi.fn();
    const onActivate = vi.fn();
    render(<ReviewCommentList comments={comments} editable onRemove={onRemove} onActivate={onActivate} />);
    fireEvent.click(screen.getAllByTestId('review-comment-delete')[1]);
    expect(onRemove).toHaveBeenCalledWith('c2');
    fireEvent.click(screen.getAllByTestId('review-comment-locate')[0]);
    expect(onActivate).toHaveBeenCalledWith('c1');
  });

  it('只读态无编辑 / 删除；定位仍可用；位置已变化提示', () => {
    render(<ReviewCommentList comments={comments} editable={false} locateFailedIds={new Set(['c1'])} />);
    expect(screen.queryByTestId('review-comment-edit')).toBeNull();
    expect(screen.queryByTestId('review-comment-delete')).toBeNull();
    expect(screen.getAllByTestId('review-comment-locate')).toHaveLength(2);
    expect(screen.getByTestId('review-comment-locate-failed').textContent).toContain('位置已变化');
    expect(screen.getByText('只读')).toBeTruthy();
  });

  it('空态文案', () => {
    render(<ReviewCommentList comments={[]} editable />);
    expect(screen.getByTestId('review-comment-empty').textContent).toContain('本文件暂无批注');
  });
});
