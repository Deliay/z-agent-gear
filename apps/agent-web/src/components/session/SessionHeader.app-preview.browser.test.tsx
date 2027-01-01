import { describe, expect, it, vi } from 'vitest';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';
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

function renderHeader(overrides: Record<string, unknown> = {}) {
  return renderWithProviders(
    <SessionHeader
      session={baseSession}
      status="idling"
      onClose={vi.fn()}
      onDelete={vi.fn()}
      {...overrides}
    />,
    { withToaster: false },
  );
}

describe('SessionHeader · 应用预览入口与角标（browser，T-APV-HDR-B1~3）', () => {
  it('T-APV-HDR-B1 桌面端展示「应用预览」入口与活跃网关数量角标，点击触发打开且无横向溢出', async () => {
    await setViewport('DESKTOP');
    const onOpenAppPreview = vi.fn();
    const screen = await renderHeader({ activeGatewayCount: 3, onOpenAppPreview });

    const button = screen.getByTestId('session-app-preview');
    await expect.element(button).toBeVisible();
    expect(button.element().textContent).toContain('应用预览');
    const badge = screen.getByTestId('session-app-preview-badge');
    await expect.element(badge).toBeVisible();
    expect(badge.element().textContent).toBe('3');
    expect(badge.element().className).toContain('tabular-nums');
    expectNoHorizontalOverflow(document.documentElement);

    await button.click();
    expect(onOpenAppPreview).toHaveBeenCalledTimes(1);
  });

  it('T-APV-HDR-B2 活跃网关数为 0 时不展示角标；窄屏收纳进溢出菜单', async () => {
    await setViewport('DESKTOP');
    const zero = await renderHeader({ activeGatewayCount: 0, onOpenAppPreview: vi.fn() });
    await expect.element(zero.getByTestId('session-app-preview')).toBeVisible();
    expect(document.querySelector('[data-testid="session-app-preview-badge"]')).toBeNull();

    await zero.unmount();
    await setViewport('MOBILE');
    const onOpenAppPreview = vi.fn();
    const screen = await renderHeader({ activeGatewayCount: 3, onOpenAppPreview });
    // 移动端窄档条件渲染：桌面工具栏不渲染，应用预览收纳进更多操作菜单
    expect(document.querySelector('[data-testid="session-app-preview"]')).toBeNull();
    await screen.getByTestId('session-header-overflow').click();
    await expect.element(screen.getByTestId('session-header-overflow-menu')).toBeVisible();
    const item = screen.getByTestId('overflow-app-preview');
    await expect.element(item).toBeVisible();
    expect(item.element().textContent).toContain('应用预览');
    expect(screen.getByTestId('overflow-app-preview-badge').element().textContent).toBe('3');
    expectNoHorizontalOverflow(document.documentElement);
    await item.click();
    expect(onOpenAppPreview).toHaveBeenCalledTimes(1);
  });

  it('T-APV-HDR-B3 375px 窄屏无横向溢出', async () => {
    await setViewport({ width: 375, height: 667 });
    const screen = await renderHeader({ activeGatewayCount: 2, onOpenAppPreview: vi.fn() });
    await expect.element(screen.getByTestId('session-header-overflow')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });
});
