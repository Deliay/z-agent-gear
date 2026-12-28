import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import SessionAuthPopover from '../session/SessionAuthPopover';
import { AgentCapabilityPanel } from '../session/AgentCapabilityPanel';
import CreatePersonalAccessTokenDialog from '../settings/CreatePersonalAccessTokenDialog';
import TemplateEditorDialog from '../workflow/TemplateEditorDialog';
import {
  renderWithProviders,
  setViewport,
  setAppViewportOverride,
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';

const authMethods = [
  { id: 'env', kind: 'env_var', name: '环境变量', description: '填写 API Key' },
  { id: 'terminal', kind: 'terminal', name: '终端登录', description: '在终端执行 demo login' },
];

describe('业务弹窗与内层比例分区（L2 real Chromium 有效视口帧）', () => {
  it('SessionAuthPopover 内层滚动区 70% 随注入视口高度等比缩放', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 480, offsetTopPx: 40 });
    const screen = await render(
      <SessionAuthPopover authRequired authMethods={authMethods} onSubmit={vi.fn()} />,
    );
    await page.getByTestId('session-auth-status-badge').hover();
    const body = screen.getByTestId('session-auth-popover-body');
    await expect.element(body).toBeVisible();
    expect(Number.parseFloat(getComputedStyle(body.element() as HTMLElement).maxHeight)).toBeCloseTo(336, 0);
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('AgentCapabilityPanel 在窄屏键盘覆盖帧内完整落于有效视口帧内', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 480, offsetTopPx: 40 });
    const screen = await renderWithProviders(
      <AgentCapabilityPanel open onOpenChange={vi.fn()} session={null} />,
    );
    const dialog = screen.getByRole('dialog', { name: '能力清单' });
    await expect.element(dialog).toBeVisible();
    const content = dialog.element() as HTMLElement;
    expect(content.className).toContain('max-h-app-viewport-inset');
    await expect.poll(() => content.getBoundingClientRect().width).toBeGreaterThan(0);
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('CreatePersonalAccessTokenDialog 内层 65% 滚动区等比缩放且外层落在有效视口帧内', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 480, offsetTopPx: 40 });
    const screen = await renderWithProviders(
      <CreatePersonalAccessTokenDialog
        open
        onOpenChange={vi.fn()}
        workspaces={[]}
        onCreated={vi.fn()}
      />,
    );
    const dialog = screen.getByRole('dialog');
    await expect.element(dialog).toBeVisible();
    const content = dialog.element() as HTMLElement;
    await expect.poll(() => content.getBoundingClientRect().width).toBeGreaterThan(0);
    expectElementWithinAppViewport(content);
    const inner = content.querySelector('[class*="0.65"]') as HTMLElement;
    expect(inner).not.toBeNull();
    expect(Number.parseFloat(getComputedStyle(inner).maxHeight)).toBeCloseTo(312, 0);
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('TemplateEditorDialog 外层由原语统一动态限高并落于有效视口帧内', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 480, offsetTopPx: 40 });
    const screen = await renderWithProviders(
      <TemplateEditorDialog open onOpenChange={vi.fn()} />,
    );
    const dialog = screen.getByRole('dialog');
    await expect.element(dialog).toBeVisible();
    const content = dialog.element() as HTMLElement;
    await expect.poll(() => content.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(content.className).toContain('max-h-app-viewport-inset');
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);
  });
});
