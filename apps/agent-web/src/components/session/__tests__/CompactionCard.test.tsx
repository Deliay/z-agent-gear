import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CompactionCard from '../CompactionCard';
import type { AcpMessage } from '../group-messages';

function compactionMessage(content: Record<string, unknown>, id = 'msg-1'): AcpMessage {
  return {
    id,
    sessionId: 'session-1',
    direction: 'output',
    type: 'compaction',
    content: {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-1',
      ...content,
    },
    metadata: null,
    createdAt: '2026-01-01T00:00:00Z',
  };
}

describe('CompactionCard', () => {
  it('T-SXPW-CMP1 进行中展示提示卡片，不展示摘要入口', () => {
    render(<CompactionCard messages={[compactionMessage({ status: 'in_progress' })]} />);

    const card = screen.getByTestId('compaction-card');
    expect(card.getAttribute('data-status')).toBe('in_progress');
    expect(screen.getByText('正在压缩上下文…')).toBeDefined();
    expect(screen.queryByText('展开摘要')).toBeNull();
  });

  it('T-SXPW-CMP2 完成态展示分割线卡片，可展开摘要', () => {
    render(
      <CompactionCard
        messages={[compactionMessage({
          status: 'completed',
          summary: [{ type: 'text', text: '被压缩的历史要点摘要' }],
        })]}
      />,
    );

    const card = screen.getByTestId('compaction-card');
    expect(card.getAttribute('data-status')).toBe('completed');
    expect(screen.getByText('上下文已压缩')).toBeDefined();
    expect(screen.queryByTestId('compaction-summary')).toBeNull();

    fireEvent.click(screen.getByText('展开摘要'));
    expect(screen.getByTestId('compaction-summary')).toBeDefined();
    expect(screen.getByText('被压缩的历史要点摘要')).toBeDefined();
  });

  it('T-SXPW-CMP3 失败态展示错误原因', () => {
    render(
      <CompactionCard
        messages={[compactionMessage({ status: 'failed', error: '压缩进程被中断' })]}
      />,
    );

    expect(screen.getByText('上下文压缩失败')).toBeDefined();
    expect(screen.getByText('压缩进程被中断')).toBeDefined();
  });

  it('T-SXPW-CMP4 取消态有明确标识', () => {
    render(<CompactionCard messages={[compactionMessage({ status: 'cancelled' })]} />);

    expect(screen.getByTestId('compaction-card').getAttribute('data-status')).toBe('cancelled');
    expect(screen.getByText('上下文压缩已取消')).toBeDefined();
  });

  it('T-SXPW-CMP5 未知状态降级为「未知状态」', () => {
    render(<CompactionCard messages={[compactionMessage({ status: 'paused' })]} />);

    expect(screen.getByTestId('compaction-card').getAttribute('data-status')).toBe('unknown');
    expect(screen.getByText('上下文压缩（未知状态）')).toBeDefined();
  });

  it('T-SXPW-CMP6 不展示原始 JSON 数据', () => {
    render(
      <CompactionCard
        messages={[compactionMessage({
          status: 'completed',
          summary: [{ type: 'text', text: '可见摘要' }],
          raw: { secretToken: 'should-not-render' },
        })]}
      />,
    );

    expect(screen.queryByText(/secretToken/)).toBeNull();
    expect(screen.queryByText(/should-not-render/)).toBeNull();
  });
});
