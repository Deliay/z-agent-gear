import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import SessionHeader from './SessionHeader';

const baseSession = {
  id: 'sess-1',
  userId: 'user-1',
  controllerId: 'ctrl-1',
  controllerName: 'My Dev Machine',
  acpServerType: 'opencode',
  status: 'idling',
  externalSessionId: null,
  cwd: '/home/user/project',
  createdAt: '2026-05-19T10:00:00.000Z',
  updatedAt: '2026-05-19T10:00:00.000Z',
  endedAt: null,
};

describe('SessionHeader 接管入口与 CLI 关注窄屏布局（browser）', () => {
  it('桌面端展示接管入口与需要关注摘要，无横向溢出', async () => {
    await setViewport('DESKTOP');
    const onBeginTakeover = vi.fn();
    const screen = await renderWithProviders(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        protocolMode="ACP"
        tuiAttachAvailable
        onBeginTakeover={onBeginTakeover}
        cliAttentionActive
        cliAttentionMessage={'超长摘要'.repeat(80)}
      />,
      { withToaster: false },
    );
    const button = screen.getByTestId('session-terminal-takeover');
    await expect.element(button).toBeVisible();
    expect(button.element().textContent).toContain('终端接管');
    expect(button.element().getAttribute('aria-label')).toBe('在终端接管（TUI）');
    expectNoHorizontalOverflow(document.documentElement);
    await button.click();
    expect(onBeginTakeover).toHaveBeenCalledTimes(1);
  });

  it('320px 窄屏：接管入口收纳进溢出菜单，长摘要不撑破视口，PTY_CLI 保留轮次快照空态入口', async () => {
    await setViewport({ width: 320, height: 640 });
    const onBeginTakeover = vi.fn();
    const screen = await renderWithProviders(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        protocolMode="ACP"
        tuiAttachAvailable
        onBeginTakeover={onBeginTakeover}
        cliAttentionActive
        cliAttentionMessage={'https://example.com/' + 'a'.repeat(400)}
      />,
      { withToaster: false },
    );
    expect(document.querySelector('[data-testid="session-terminal-takeover"]')).toBeNull();
    await screen.getByTestId('session-header-overflow').click();
    await expect.element(screen.getByTestId('overflow-terminal-takeover')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    await screen.getByTestId('overflow-terminal-takeover').click();
    expect(onBeginTakeover).toHaveBeenCalledTimes(1);

    const ptyCli = await screen.unmount().catch(() => undefined);
    void ptyCli;
    await setViewport({ width: 320, height: 640 });
    const cli = await renderWithProviders(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        protocolMode="PTY_CLI"
        checkpointUnsupported
      />,
      { withToaster: false },
    );
    expect(document.querySelector('[data-testid="session-checkpoints"]')).toBeNull();
    await cli.getByTestId('session-header-overflow').click();
    await expect.element(cli.getByTestId('overflow-checkpoints')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });
});
