import { useState } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import ControllerInstallGuideDialog from '../ControllerInstallGuideDialog';

const mockUseControllerOnlineStatus = vi.fn();

vi.mock('@/hooks/useControllerOnlineStatus', () => ({
  useControllerOnlineStatus: (...args: unknown[]) => mockUseControllerOnlineStatus(...args),
}));

const RAW_KEY = 'zag_k_1_verylongsecretvalue1234567890';
const LONG_TARGET = `deploy-user@${'very-long-hostname-'.repeat(10)}example.internal`;

function dialogElement(): HTMLElement {
  const el = document.querySelector('[data-testid="controller-install-guide"]') as HTMLElement | null;
  if (!el) throw new Error('install guide dialog not found');
  return el;
}

describe('ControllerInstallGuideDialog（browser）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseControllerOnlineStatus.mockReturnValue({ state: 'waiting' });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  it('T-WEB6 窄视口下超长 SSH 目标与长命令无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    await renderWithProviders(
      <ControllerInstallGuideDialog
        open
        onOpenChange={vi.fn()}
        rawKey={RAW_KEY}
        keyId="key-1"
      />,
    );

    await expect.element(page.getByTestId('controller-install-guide')).toBeVisible();
    await page.getByRole('button', { name: '从本机 SSH 远程部署' }).click();
    await page.getByLabelText('SSH 目标主机').fill(LONG_TARGET);

    await expect.element(page.getByTestId('install-command')).toBeVisible();
    expectNoHorizontalOverflow(dialogElement());
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('T-WEB6 真实交互：平台切换与复制后掩码', async () => {
    await setViewport('DESKTOP');
    await renderWithProviders(
      <ControllerInstallGuideDialog
        open
        onOpenChange={vi.fn()}
        rawKey={RAW_KEY}
        keyId="key-1"
      />,
    );

    await page.getByRole('button', { name: 'PowerShell' }).click();
    await expect
      .element(page.getByTestId('install-command'))
      .toHaveTextContent(`npx -y agent-gear@latest service install --server https://ctrl.zag.fffdan.com --key ${RAW_KEY}`);

    await page.getByRole('button', { name: '复制命令' }).click();
    await expect.element(page.getByTestId('install-command')).toHaveTextContent('zag_k_1_****');
    expectNoHorizontalOverflow(dialogElement());
  });

  it('T-WEB6 常驻挂载：关闭后焦点归还触发按钮', async () => {
    await setViewport('DESKTOP');

    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>
            打开接入引导
          </button>
          <ControllerInstallGuideDialog
            open={open}
            onOpenChange={setOpen}
            rawKey={RAW_KEY}
            keyId="key-1"
          />
        </div>
      );
    }

    await renderWithProviders(<Harness />);
    const trigger = page.getByRole('button', { name: '打开接入引导' });
    await trigger.click();
    await expect.element(page.getByTestId('controller-install-guide')).toBeVisible();

    await page.getByRole('button', { name: '关闭' }).click();
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(trigger.element());
    });
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="controller-install-guide"]')).toBeNull();
    });
  });
});
