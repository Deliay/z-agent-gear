import { describe, expect, it } from 'vitest';
import { isTerminalNearBottom, TERMINAL_BOTTOM_THRESHOLD } from '../terminal-scroll';

describe('terminal-scroll (T-TSW5)', () => {
  it('贴底时保持自动跟随', () => {
    expect(
      isTerminalNearBottom({ scrollTop: 900, scrollHeight: 1000, clientHeight: 100 }),
    ).toBe(true);
    expect(
      isTerminalNearBottom({
        scrollTop: 1000 - 100 - TERMINAL_BOTTOM_THRESHOLD,
        scrollHeight: 1000,
        clientHeight: 100,
      }),
    ).toBe(true);
  });

  it('用户上滚超过阈值即暂停跟随', () => {
    expect(
      isTerminalNearBottom({ scrollTop: 800, scrollHeight: 1000, clientHeight: 100 }),
    ).toBe(false);
  });

  it('几何值异常（尚未布局）时按贴底处理', () => {
    expect(
      isTerminalNearBottom({ scrollTop: 0, scrollHeight: Number.NaN, clientHeight: 0 }),
    ).toBe(true);
  });
});
