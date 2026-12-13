import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import BlackboardPanel from '../workflow/BlackboardPanel';
import type { BlackboardEntryData } from '@/graphql/workflow';

const entry = (key: string, value: string): BlackboardEntryData => ({
  key,
  value,
  updatedAt: '2026-08-08T00:00:00Z',
});

describe('BlackboardPanel 工作流黑板', () => {
  it('分区与条目默认折叠；展开分区后条目仍折叠，点击标题行展开内容', () => {
    render(
      <BlackboardPanel
        blackboard={[entry('k1-甲-产物-甲', '内容甲'), entry('k2-乙-产物-乙', '内容乙')]}
        trash={[]}
      />,
    );

    const toggle = screen.getByRole('button', { name: /工作流黑板（2）/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // 条目仍为折叠态：只显示可读标题，不渲染正文
    expect(screen.getAllByText('甲').length).toBeGreaterThan(0);
    expect(screen.queryByText('内容甲')).toBeNull();

    fireEvent.click(screen.getByTestId('blackboard-entry-toggle-k1-甲-产物-甲'));
    expect(screen.getByText('内容甲')).toBeDefined();
    expect(screen.queryByText('内容乙')).toBeNull();
    expect(screen.getAllByText('乙').length).toBeGreaterThan(0);
  });

  it('黑板条目内容以 Markdown 渲染（展开单条后）', () => {
    render(<BlackboardPanel blackboard={[entry('k1', '**重点**：通过')]} trash={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /工作流黑板/ }));
    fireEvent.click(screen.getByRole('button', { name: '展开 k1' }));

    expect(screen.getByText('重点').tagName).toBe('STRONG');
  });

  it('垃圾桶保持默认折叠并显示数量', () => {
    render(<BlackboardPanel blackboard={[]} trash={[entry('t1', '废弃内容')]} />);

    const trashToggle = screen.getByRole('button', { name: /垃圾桶（1）/ });
    expect(trashToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('t1')).toBeNull();
  });

  it('垃圾桶内容同样以 Markdown 渲染（展开单条后）', () => {
    render(<BlackboardPanel blackboard={[]} trash={[entry('t1', '**旧结论**')]} />);
    fireEvent.click(screen.getByRole('button', { name: /垃圾桶/ }));
    fireEvent.click(screen.getByRole('button', { name: '展开 t1' }));

    expect(screen.getByText('旧结论').tagName).toBe('STRONG');
  });
});
