// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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
  return render(
    <SessionHeader
      session={baseSession}
      status="idling"
      onClose={vi.fn()}
      onDelete={vi.fn()}
      {...overrides}
    />,
  );
}

beforeEach(() => cleanup());

describe('SessionHeader · 应用预览入口（T-APV-HDR1~4）', () => {
  it('桌面端展示「应用预览」快捷按钮；活跃网关数 >0 时展示角标并可点击打开', () => {
    const onOpenAppPreview = vi.fn();
    renderHeader({ activeGatewayCount: 2, onOpenAppPreview });
    const button = screen.getByTestId('session-app-preview');
    expect(button.textContent).toContain('应用预览');
    const badge = screen.getByTestId('session-app-preview-badge');
    expect(badge.textContent).toBe('2');
    expect(badge.className).toContain('tabular-nums');
    fireEvent.click(button);
    expect(onOpenAppPreview).toHaveBeenCalledTimes(1);
  });

  it('活跃网关数为 0 时不展示 0 角标，按钮仍可点击进入引导态', () => {
    const onOpenAppPreview = vi.fn();
    renderHeader({ activeGatewayCount: 0, onOpenAppPreview });
    const button = screen.getByTestId('session-app-preview');
    expect(screen.queryByTestId('session-app-preview-badge')).toBeNull();
    expect(button.textContent).not.toContain('0');
    fireEvent.click(button);
    expect(onOpenAppPreview).toHaveBeenCalledTimes(1);
  });

  it('未注入 onOpenAppPreview 时不渲染入口', () => {
    renderHeader({ activeGatewayCount: 3 });
    expect(screen.queryByTestId('session-app-preview')).toBeNull();
  });

  it('窄屏溢出菜单同步收纳「应用预览」与角标', async () => {
    const onOpenAppPreview = vi.fn();
    renderHeader({ activeGatewayCount: 4, onOpenAppPreview, layout: 'narrow' });
    fireEvent.click(screen.getByTestId('session-header-overflow'));
    const menu = await screen.findByTestId('session-header-overflow-menu');
    const item = within(menu).getByTestId('overflow-app-preview');
    expect(item.textContent).toContain('应用预览');
    expect(within(item).getByTestId('overflow-app-preview-badge').textContent).toBe('4');
    fireEvent.click(item);
    expect(onOpenAppPreview).toHaveBeenCalledTimes(1);
  });

  it('仅按控制器可用性禁用：控制器离线禁用并说明原因；只读/ended 仍可打开预览', () => {
    const onOpenAppPreview = vi.fn();
    renderHeader({ onOpenAppPreview, controllerOnline: false });
    const disabled = screen.getByTestId('session-app-preview');
    expect(disabled).toBeDisabled();
    expect(disabled).toHaveAttribute('title', '控制器离线');
    fireEvent.click(disabled);
    expect(onOpenAppPreview).not.toHaveBeenCalled();
    cleanup();
    renderHeader({ onOpenAppPreview, controllerOnline: true, readOnly: true, status: 'ended' });
    const enabled = screen.getByTestId('session-app-preview');
    expect(enabled).not.toBeDisabled();
    fireEvent.click(enabled);
    expect(onOpenAppPreview).toHaveBeenCalledTimes(1);
  });

});
