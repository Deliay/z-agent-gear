import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ImLinkCodePayloadData } from '@/graphql/types';

import ImLinkCodeDialog from '../ImLinkCodeDialog';

function payload(overrides: Partial<ImLinkCodePayloadData> = {}): ImLinkCodePayloadData {
  return {
    code: 'ZAG-ABC123',
    expiresAt: new Date(Date.now() + 65_000).toISOString(),
    instruction: '在对应 IM 机器人私聊中发送 /zag link ZAG-ABC123',
    platform: 'SLACK',
    appConnectionId: 'conn-1',
    ...overrides,
  };
}

const writeText = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
});

describe('ImLinkCodeDialog 一次性绑定码弹窗', () => {
  it('展示引导语/绑定码/倒计时（tabular-nums）并支持复制', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
    try {
      const data = payload({ expiresAt: '2026-12-25T00:01:05Z' });
      render(
        <ImLinkCodeDialog
          open
          onOpenChange={vi.fn()}
          payload={data}
          onRegenerate={vi.fn()}
        />,
      );
      expect(screen.getByTestId('im-link-code-instruction')).toHaveTextContent(
        '在对应 IM 机器人私聊中发送 /zag link ZAG-ABC123',
      );
      expect(screen.getByTestId('im-link-code-value')).toHaveTextContent('ZAG-ABC123');
      const countdown = screen.getByTestId('im-link-code-countdown');
      expect(countdown).toHaveClass('tabular-nums');
      expect(countdown).toHaveTextContent('剩余 01:05');

      await act(async () => {
        fireEvent.click(screen.getByTestId('im-link-code-copy'));
      });
      expect(writeText).toHaveBeenCalledWith('ZAG-ABC123');
      expect(screen.getByText('绑定码已复制到剪贴板')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('倒计时归零后禁用复制并引导重新生成，重新生成按钮触发回调', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T00:00:00Z'));
    try {
      const onRegenerate = vi.fn();
      render(
        <ImLinkCodeDialog
          open
          onOpenChange={vi.fn()}
          payload={payload({ expiresAt: '2026-12-25T00:00:05Z' })}
          onRegenerate={onRegenerate}
        />,
      );
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.getByTestId('im-link-code-expired')).toHaveTextContent('绑定码已过期，请重新生成');
      const copy = screen.getByTestId('im-link-code-copy');
      expect(copy).toBeDisabled();
      fireEvent.click(copy);
      expect(writeText).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('im-link-code-regenerate'));
      expect(onRegenerate).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('接收 error 时在弹窗内展示错误并保留当前绑定码内容', () => {
    render(
      <ImLinkCodeDialog
        open
        onOpenChange={vi.fn()}
        payload={payload({ expiresAt: new Date(Date.now() + 120_000).toISOString() })}
        onRegenerate={vi.fn()}
        error="生成绑定码失败，请重试"
      />,
    );
    expect(screen.getByTestId('im-link-code-error')).toHaveTextContent('生成绑定码失败，请重试');
    expect(screen.getByTestId('im-link-code-value')).toHaveTextContent('ZAG-ABC123');
  });

  it('无 payload 时展示骨架且保留弹窗', () => {
    render(
      <ImLinkCodeDialog
        open
        onOpenChange={vi.fn()}
        payload={null}
        onRegenerate={vi.fn()}
      />,
    );
    expect(screen.getByTestId('im-link-code-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('im-link-code-skeleton')).toBeInTheDocument();
  });

  it('剪贴板不可用时展示可读错误而不崩溃', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'));
    render(
      <ImLinkCodeDialog
        open
        onOpenChange={vi.fn()}
        payload={payload({ expiresAt: new Date(Date.now() + 120_000).toISOString() })}
        onRegenerate={vi.fn()}
      />,
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId('im-link-code-copy'));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('复制失败，请手动选择绑定码复制');
  });
});
