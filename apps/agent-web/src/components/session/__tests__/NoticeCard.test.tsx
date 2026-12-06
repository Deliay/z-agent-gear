import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import NoticeCard from '../NoticeCard';
import type { AcpMessage } from '../group-messages';

function noticeMessage(content: Record<string, unknown>, id = 'notice-1'): AcpMessage {
  return {
    id,
    sessionId: 'session-1',
    direction: 'output',
    type: 'notice',
    content: {
      sessionUpdate: 'notice',
      ...content,
    },
    metadata: null,
    createdAt: '2026-01-01T00:00:00Z',
  };
}

describe('NoticeCard', () => {
  it('T-SXPW-NOT1 info 通知使用提示样式与中文级别文案', () => {
    render(<NoticeCard messages={[noticeMessage({ severity: 'info', title: 'MCP 服务已重连' })]} />);

    const card = screen.getByTestId('notice-card');
    expect(card.getAttribute('data-level')).toBe('info');
    expect(card.className).toContain('bg-info/10');
    expect(screen.getByText('提示')).toBeDefined();
    expect(screen.getByText('MCP 服务已重连')).toBeDefined();
  });

  it('T-SXPW-NOT2 warning 通知使用警告语义色', () => {
    render(<NoticeCard messages={[noticeMessage({ severity: 'warning', title: '配额即将用尽', description: '剩余额度低于 10%' })]} />);

    const card = screen.getByTestId('notice-card');
    expect(card.getAttribute('data-level')).toBe('warning');
    expect(card.className).toContain('bg-warning/10');
    expect(screen.getByText('警告')).toBeDefined();
    expect(screen.getByText('剩余额度低于 10%')).toBeDefined();
  });

  it('T-SXPW-NOT3 error 通知使用危险语义色', () => {
    render(<NoticeCard messages={[noticeMessage({ severity: 'error', title: 'MCP 连接失败' })]} />);

    const card = screen.getByTestId('notice-card');
    expect(card.getAttribute('data-level')).toBe('error');
    expect(card.className).toContain('bg-destructive/10');
    expect(screen.getByText('错误')).toBeDefined();
  });

  it('T-SXPW-NOT4 未知级别降级为提示样式', () => {
    render(<NoticeCard messages={[noticeMessage({ severity: 'critical', title: '未知级别通知' })]} />);

    const card = screen.getByTestId('notice-card');
    expect(card.getAttribute('data-severity')).toBe('critical');
    expect(card.getAttribute('data-level')).toBe('info');
    expect(card.className).toContain('bg-info/10');
  });

  it('T-SXPW-NOT5 纯文本渲染，不输出原始 JSON', () => {
    render(
      <NoticeCard
        messages={[noticeMessage({
          severity: 'info',
          title: '标题',
          raw: { internalField: 'should-not-render' },
        })]}
      />,
    );

    expect(screen.queryByText(/internalField/)).toBeNull();
    expect(screen.queryByText(/should-not-render/)).toBeNull();
  });
});
