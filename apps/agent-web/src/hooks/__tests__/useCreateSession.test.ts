// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  createSession: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: () => [mocks.createSession],
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => mocks.navigate,
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

import { useCreateSession } from '../useCreateSession';

/**
 * #669 返工：Sidebar / ⌘K 快速新建使用本 hook 提交 CreateSessionInput。
 * 必须原样保留显式 []（用户取消默认自定义 MCP），否则后端会回落控制器默认。
 */
describe('useCreateSession 自定义 MCP 提交（#669）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createSession.mockResolvedValue({
      data: { createSession: { session: { id: 'sess-1' } } },
    });
  });

  function getInput(): Record<string, unknown> {
    return mocks.createSession.mock.calls[0][0].variables.input as Record<string, unknown>;
  }

  it('显式空数组 [] 原样提交（不注入）', async () => {
    const { result } = renderHook(() => useCreateSession());

    await result.current(
      'ctrl-1',
      'opencode',
      'ws-1',
      false,
      undefined,
      ['mcp-1'],
      undefined,
      undefined,
      undefined,
      [],
    );

    expect(getInput().customMcpServerIds).toEqual([]);
    expect(mocks.navigate).toHaveBeenCalledWith('/sessions/sess-1');
  });

  it('未传 customMcpServerIds 时省略该键（按控制器默认）', async () => {
    const { result } = renderHook(() => useCreateSession());

    await result.current('ctrl-1', 'opencode', 'ws-1');

    expect(getInput()).not.toHaveProperty('customMcpServerIds');
  });

  it('非空自定义 MCP 列表原样提交', async () => {
    const { result } = renderHook(() => useCreateSession());

    await result.current(
      'ctrl-1',
      'opencode',
      'ws-1',
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ['cmcp-1', 'cmcp-2'],
    );

    expect(getInput().customMcpServerIds).toEqual(['cmcp-1', 'cmcp-2']);
  });
});
