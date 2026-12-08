import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import RevertedBlock from './RevertedBlock';

describe('RevertedBlock（已回滚消息折叠）', () => {
  it('T-CKW2 默认折叠，展示「已回滚 N 条消息」摘要', () => {
    render(
      <RevertedBlock count={3}>
        <div data-testid="folded-content">历史正文</div>
      </RevertedBlock>,
    );

    const block = screen.getByTestId('reverted-block');
    expect(block.getAttribute('data-count')).toBe('3');
    expect(block.textContent).toContain('已回滚 3 条消息');
    expect(block.textContent).toContain('点击展开查看');
    expect(screen.queryByTestId('folded-content')).toBeNull();
  });

  it('T-CKW2 点击展开后保留历史内容，再次点击收起', () => {
    render(
      <RevertedBlock count={2}>
        <div data-testid="folded-content">历史正文</div>
      </RevertedBlock>,
    );

    fireEvent.click(screen.getByRole('button', { name: /已回滚 2 条消息/ }));
    expect(screen.getByTestId('folded-content')).toBeDefined();
    expect(screen.getByTestId('reverted-block').textContent).toContain('点击收起');

    fireEvent.click(screen.getByRole('button', { name: /已回滚 2 条消息/ }));
    expect(screen.queryByTestId('folded-content')).toBeNull();
  });

  it('T-CKW2 受控展开态走 onExpandedChange（不维护内部态）', () => {
    const onExpandedChange = vi.fn();
    render(
      <RevertedBlock count={1} expanded={false} onExpandedChange={onExpandedChange}>
        <div>历史正文</div>
      </RevertedBlock>,
    );

    fireEvent.click(screen.getByRole('button', { name: /已回滚 1 条消息/ }));
    expect(onExpandedChange).toHaveBeenCalledWith(true);
    expect(screen.queryByText('历史正文')).toBeNull();
  });
});
