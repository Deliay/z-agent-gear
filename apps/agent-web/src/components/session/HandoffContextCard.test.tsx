import { describe, expect, it } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import HandoffContextCard from './HandoffContextCard';

describe('HandoffContextCard（T-HOFW2）', () => {
  const content = '## 1. 交接说明与任务目标\n继续完成迁移脚本';

  it('默认折叠，点击展开后展示交接上下文正文', () => {
    render(<HandoffContextCard content={content} />);

    expect(screen.getByTestId('handoff-context-card')).toBeInTheDocument();
    expect(screen.queryByTestId('handoff-context-content')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /交接上下文/ }));

    expect(screen.getByTestId('handoff-context-content')).toHaveTextContent('继续完成迁移脚本');
  });

  it('再次点击收起正文', () => {
    render(<HandoffContextCard content={content} />);

    const toggle = screen.getByRole('button', { name: /交接上下文/ });
    fireEvent.click(toggle);
    expect(screen.getByTestId('handoff-context-content')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(screen.queryByTestId('handoff-context-content')).not.toBeInTheDocument();
  });
});
