import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const { mockToast } = vi.hoisted(() => ({
  mockToast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('sonner', () => ({ toast: mockToast }));

import CopyButton from '../CopyButton';

describe('CopyButton 复制反馈与降级', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('剪贴板写入成功后展示已复制', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    render(<CopyButton value="https://example.com/hook" ariaLabel="复制地址" testId="copy" />);

    fireEvent.click(screen.getByTestId('copy'));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('https://example.com/hook'));
    expect(screen.getByTestId('copy')).toHaveTextContent('已复制');
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it('无 Clipboard API 时不显示虚假成功，提示手动复制', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {},
      configurable: true,
    });
    render(<CopyButton value="secret-value" ariaLabel="复制密钥" testId="copy" />);

    fireEvent.click(screen.getByTestId('copy'));

    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith('复制失败，请手动选择文本复制'),
    );
    expect(screen.getByTestId('copy')).toHaveTextContent('复制');
    expect(screen.getByTestId('copy')).not.toHaveTextContent('已复制');
  });

  it('剪贴板写入失败时不显示已复制并提示手动复制', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    render(<CopyButton value="secret-value" ariaLabel="复制密钥" testId="copy" />);

    fireEvent.click(screen.getByTestId('copy'));

    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith('复制失败，请手动选择文本复制'),
    );
    expect(screen.getByTestId('copy')).toHaveTextContent('复制');
  });

  it('值为空时按钮禁用', () => {
    render(<CopyButton value={null} ariaLabel="复制地址" testId="copy" />);
    expect(screen.getByTestId('copy')).toBeDisabled();
  });
});
