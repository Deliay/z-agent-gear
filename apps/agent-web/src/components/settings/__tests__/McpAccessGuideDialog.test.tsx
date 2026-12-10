import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import McpAccessGuideDialog from '../McpAccessGuideDialog';

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}));

describe('T-WEBPAT7 MCP 接入配置弹窗', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  it('展示端点与通用 mcpServers JSON 片段，Authorization 为占位符', () => {
    render(<McpAccessGuideDialog open onOpenChange={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'MCP 接入配置' })).toBeInTheDocument();
    expect(screen.getByTestId('mcp-endpoint')).toHaveTextContent(/\/mcp\/control-plane$/);

    const snippet = screen.getByTestId('mcp-config-snippet').textContent ?? '';
    const parsed = JSON.parse(snippet) as {
      mcpServers: Record<string, { type: string; url: string; headers: { Authorization: string } }>;
    };
    const server = parsed.mcpServers['agent-gear'];
    expect(server.type).toBe('http');
    expect(server.url).toMatch(/\/mcp\/control-plane$/);
    expect(server.headers.Authorization).toBe('Bearer <你的令牌>');
    expect(snippet).not.toMatch(/zag_pat_1_[0-9a-f]{8,}/);
  });

  it('一键复制写入完整片段并 Toast 成功', async () => {
    render(<McpAccessGuideDialog open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '复制配置' }));

    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1));
    const copied = (navigator.clipboard.writeText as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as string;
    expect(copied).toContain('"mcpServers"');
    expect(copied).toContain('Bearer <你的令牌>');
    expect(mocks.toastSuccess).toHaveBeenCalledWith('接入配置已复制');
  });

  it('剪贴板不可用时降级提示且不抛错', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {},
      configurable: true,
    });
    render(<McpAccessGuideDialog open onOpenChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '复制配置' }));

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('复制失败，请手动选择配置复制'),
    );
  });
});
