import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';

vi.mock('../InteractiveTerminalPanel', () => ({
  InteractiveTerminalPanel: () => <div data-testid="mock-takeover-terminal" className="h-full w-full bg-background" />,
}));

import { TerminalTakeoverView } from '../TerminalTakeoverView';

const token = {
  token: 'tk-1',
  endpoint: 'http://controller.local',
  ptyId: 's1:p1',
  sessionId: 's1',
  controllerId: 'c1',
  cwd: '/workspace/project',
  expiresAt: '2026-12-28T00:01:00Z',
  launchMode: 'TUI_ATTACH' as const,
  attach: false,
};

describe('TerminalTakeoverView 真实浏览器布局（browser）', () => {
  it('320px 窄视口接管横幅与错误态可换行且无横向溢出', async () => {
    await setViewport({ width: 320, height: 640 });
    const screen = await renderWithProviders(
      <div className="flex h-dvh min-h-0 w-full min-w-0 flex-col">
        <TerminalTakeoverView
          sessionId="s1"
          ptyToken={token}
          onEnd={vi.fn()}
          endError={"终端清理超时，请稍后重试返回 Chat " + 'x'.repeat(200)}
          onRetryEnd={vi.fn()}
        />
      </div>,
      { withToaster: false },
    );
    await expect.element(screen.getByTestId('terminal-takeover-banner')).toBeVisible();
    await expect.element(screen.getByTestId('takeover-return-chat')).toBeVisible();
    await expect.element(screen.getByTestId('takeover-end-error')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });
});
