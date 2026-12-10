import { describe, it, expect, vi } from 'vitest';
import { renderWithProviders, setViewport } from '@/test/browser';
import SessionHeader from './SessionHeader';

const baseSession = {
  id: 'sess-1',
  userId: 'user-1',
  controllerId: 'ctrl-1',
  controllerName: 'My Dev Machine',
  acpServerType: 'opencode',
  status: 'running',
  externalSessionId: null,
  cwd: '/home/user/project',
  createdAt: '2026-05-19T10:00:00.000Z',
  updatedAt: '2026-05-19T10:00:00.000Z',
  endedAt: null,
};

describe('SessionHeader 终端入口移动端行为（T-PTYWB4 / 375px 返工）', () => {
  it('375px：桌面终端按钮不可见，溢出菜单不提供终端入口，不触发打开', async () => {
    await setViewport({ width: 375, height: 667 });
    const onOpenTerminal = vi.fn();
    const screen = await renderWithProviders(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        ptyAvailable
        onOpenTerminal={onOpenTerminal}
      />,
      { withToaster: false },
    );

    // 桌面工具栏在移动端由 CSS 隐藏（终端为桌面端专属）
    await expect.element(screen.getByTestId('session-terminal')).not.toBeVisible();

    await screen.getByTestId('session-header-overflow').click();
    await expect.element(screen.getByTestId('session-header-overflow-menu')).toBeVisible();
    expect(document.querySelector('[data-testid="overflow-terminal"]')).toBeNull();
    expect(screen.getByTestId('session-header-overflow-menu').element().textContent).not.toContain('终端');
    expect(onOpenTerminal).not.toHaveBeenCalled();
  });
});
