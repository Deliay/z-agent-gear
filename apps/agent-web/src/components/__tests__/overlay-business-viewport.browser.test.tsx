import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import SessionAuthPopover from '../session/SessionAuthPopover';
import { AgentCapabilityPanel } from '../session/AgentCapabilityPanel';
import CreatePersonalAccessTokenDialog from '../settings/CreatePersonalAccessTokenDialog';
import GitHubLabelSelector from '../github/GitHubLabelSelector';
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

  it('GitHubLabelSelector 浮层在有效视口帧内定位限高，动态收缩视口后重新收敛', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 480, offsetTopPx: 40 });
    const items = Array.from({ length: 20 }, (_, index) => ({
      name: `label-${String(index).padStart(2, '0')}`,
      color: index % 2 === 0 ? '00AAFF' : null,
      description: index === 0 ? `超长无空格描述${'x'.repeat(180)}` : null,
    }));
    const screen = await renderWithProviders(
      <GitHubLabelSelector
        repo="owner/repo"
        open
        onOpenChange={vi.fn()}
        selectedLabels={[]}
        onToggleLabel={vi.fn()}
        onAddCustomLabel={vi.fn()}
        labelQuery={{
          data: {
            repoLabels: {
              items,
              source: 'GITHUB_APP',
              fetchedAt: '2027-01-01T00:00:00.000Z',
              truncated: false,
            },
          },
          loading: false,
          error: undefined,
          refetch: vi.fn(),
        }}
      />,
    );
    const selector = screen.getByTestId('github-label-selector');
    await expect.element(selector).toBeVisible();
    const content = selector.element() as HTMLElement;
    await expect.poll(() => content.getBoundingClientRect().width).toBeGreaterThan(0);
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(content);
    const list = screen.getByTestId('github-label-list').element() as HTMLElement;
    await expect.poll(() => Number.parseFloat(getComputedStyle(list).maxHeight)).toBeCloseTo(216, 0);

    setAppViewportOverride({ heightPx: 320, offsetTopPx: 60 });
    window.dispatchEvent(new Event('app-viewport-frame-change'));
    await expect.poll(() => Number.parseFloat(getComputedStyle(content).maxHeight)).toBeCloseTo(312, 0);
    await expect.poll(() => Number.parseFloat(getComputedStyle(list).maxHeight)).toBeCloseTo(144, 0);
    await expect.poll(() => content.getBoundingClientRect().top).toBeGreaterThanOrEqual(60);
    await expect
      .poll(() => content.getBoundingClientRect().bottom)
      .toBeLessThanOrEqual(60 + 320 + 1);
    expectElementWithinAppViewport(content);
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
