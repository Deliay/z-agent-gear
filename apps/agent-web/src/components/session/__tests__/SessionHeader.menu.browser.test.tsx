import { describe, expect, it, vi } from 'vitest';
import { useState, type ReactNode } from 'react';
import { page, userEvent } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { useContainerLayout } from '@/hooks/useContainerLayout';
import SessionHeader from '../SessionHeader';

interface HostProps {
  width: number;
  onWidthChange?: (setter: (w: number) => void) => void;
  children: (layout: { tier: 'wide' | 'compact' | 'narrow'; denseWide: boolean; allowHorizontal: boolean }) => ReactNode;
}

function ContainerWidthHost({ width: initialWidth, onWidthChange, children }: HostProps) {
  const [width, setWidth] = useState(initialWidth);
  onWidthChange?.(setWidth);
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);
  const layout = useContainerLayout<HTMLDivElement>(hostEl);
  return (
    <div
      ref={setHostEl}
      data-testid="container-host"
      data-tier={layout.tier}
      data-measured={String(layout.measured)}
      className="min-w-0"
      style={{ width: `${width}px` }}
    >
      {children({
        tier: layout.tier,
        denseWide: layout.density === 'dense' && layout.measured,
        allowHorizontal: layout.allowHorizontal,
      })}
    </div>
  );
}

const baseSession = {
  id: 'sess-1',
  userId: 'user-1',
  controllerId: 'ctrl-1',
  controllerName: 'My Dev Machine',
  acpServerType: 'opencode',
  title: '会话标题',
  status: 'ended',
  externalSessionId: null,
  cwd: '/home/user/project',
  worktreePath: null,
  worktreeBranch: 'feature/branch-945',
  createdAt: '2027-01-01T10:00:00.000Z',
  updatedAt: '2027-01-01T10:00:00.000Z',
  endedAt: null,
  archived: false,
};

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    session: baseSession,
    status: 'ended',
    onClose: vi.fn(),
    onDelete: vi.fn(),
    onContinue: vi.fn(),
    controllerOnline: true,
    onExport: vi.fn(),
    onArchiveToggle: vi.fn(),
    onLogout: vi.fn(),
    authRequired: true,
    authMethods: [{ id: 'env', kind: 'env_var', name: 'API Key' }],
    onAuthenticate: vi.fn(),
    splitMode: 'vertical' as const,
    onSplitModeChange: vi.fn(),
    presetId: null,
    onApplyPreset: vi.fn(),
    live: false,
    onLiveChange: vi.fn(),
    ptyAvailable: true,
    onOpenTerminal: vi.fn(),
    onFork: vi.fn(),
    forkedFromSessionId: 'src-fork',
    forkedFromTitle: null,
    onHandoff: vi.fn(),
    handedOffFromSessionId: 'src-handoff',
    handedOffFromTitle: '接力源',
    onOpenHandedOffFrom: vi.fn(),
    gitChanges: { isGitRepo: true, totalCount: 4 },
    onOpenGitChanges: vi.fn(),
    reviewRecords: { pending: 2, hasAny: true },
    onOpenReviewRecords: vi.fn(),
    activeGatewayCount: 3,
    onOpenAppPreview: vi.fn(),
    tuiAttachAvailable: true,
    onBeginTakeover: vi.fn(),
    ...overrides,
  };
}

async function renderMenu(width: number, props: Record<string, unknown> = {}) {
  let setWidth: ((w: number) => void) | undefined;
  const view = await renderWithProviders(
    <ContainerWidthHost width={width} onWidthChange={(setter) => { setWidth = setter; }}>
      {({ tier, denseWide, allowHorizontal }) => (
        <SessionHeader
          {...(baseProps(props) as React.ComponentProps<typeof SessionHeader>)}
          layout={tier}
          denseWide={denseWide}
          wideEnoughForHorizontal={allowHorizontal}
        />
      )}
    </ContainerWidthHost>,
    { withToaster: false },
  );
  return { ...view, setHostWidth: (w: number) => setWidth?.(w) };
}

async function waitHost(width: number, tier: string) {
  await expect
    .poll(() => {
      const host = document.querySelector('[data-testid="container-host"]') as HTMLElement | null;
      if (!host) return null;
      return `${host.dataset.measured}-${host.dataset.tier}`;
    })
    .toBe(`true-${tier}`);
  const host = document.querySelector('[data-testid="container-host"]') as HTMLElement;
  expect(host.style.width).toBe(`${width}px`);
}

describe('SessionHeader 更多操作菜单交互（browser，T-SHC-B15~30）', () => {
  it('compact 896：菜单分组完整、无同档重复；继续仅在顶栏；无左右分栏/预设；操作可执行', async () => {
    await setViewport({ width: 1440, height: 900 });
    const onExport = vi.fn();
    const onSplitModeChange = vi.fn();
    const onLiveChange = vi.fn();
    const screen = await renderMenu(896, { onExport, onSplitModeChange, onLiveChange });
    await waitHost(896, 'compact');

    await expect.element(screen.getByRole('button', { name: '继续' })).toBeVisible();
    await screen.getByTestId('session-header-overflow').click();
    await expect.element(screen.getByTestId('session-header-overflow-menu')).toBeVisible();
    const menu = screen.getByTestId('session-header-overflow-menu');
    await expect.element(menu).toHaveTextContent('元信息');
    await expect.element(menu).toHaveTextContent('辅助操作');
    await expect.element(menu).toHaveTextContent('分屏与实况');
    await expect.element(menu).toHaveTextContent('会话操作');
    expect(document.querySelector('[data-testid="overflow-continue"]')).toBeNull();
    expect(document.querySelector('[data-testid="overflow-split-mode-horizontal"]')).toBeNull();
    expect(document.querySelector('[data-testid="overflow-preset-coding"]')).toBeNull();
    expect(document.querySelector('[data-testid="overflow-env-info"]')).toBeNull();
    expect(document.querySelector('[data-testid="overflow-terminal"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="overflow-auth-status"]')).toBeNull();
    expect(document.querySelector('[data-testid="overflow-forked-from"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="overflow-handed-off-from"]')).not.toBeNull();

    // 分屏三项
    await screen.getByTestId('overflow-split-mode-chat').click();
    expect(onSplitModeChange).toHaveBeenCalledWith('chat');
    await screen.getByTestId('session-header-overflow').click();
    await screen.getByTestId('overflow-split-mode-vertical').click();
    expect(onSplitModeChange).toHaveBeenCalledWith('vertical');
    await screen.getByTestId('session-header-overflow').click();
    await screen.getByTestId('overflow-live-toggle').click();
    expect(onLiveChange).toHaveBeenCalledWith(true);

    await screen.getByTestId('session-header-overflow').click();
    await screen.getByTestId('overflow-export').click();
    expect(onExport).toHaveBeenCalledTimes(1);
    expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);
  });

  it('narrow 639：继续仅菜单顶部出现一次并可执行；禁用原因与加载态一致', async () => {
    await setViewport({ width: 1440, height: 900 });
    const onContinue = vi.fn();
    const screen = await renderMenu(639, { onContinue, controllerOnline: false, resuming: false });
    await waitHost(639, 'narrow');
    expect(screen.getByRole('button', { name: '继续' }).query()).toBeNull();

    await screen.getByTestId('session-header-overflow').click();
    await expect.element(screen.getByTestId('session-header-overflow-menu')).toBeVisible();
    const continueItems = document.querySelectorAll('[data-testid="overflow-continue"]');
    expect(continueItems).toHaveLength(1);
    const item = screen.getByTestId('overflow-continue');
    expect(item.element().getAttribute('title')).toBe('控制器离线');
    expect(item.element().getAttribute('aria-disabled')).toBe('true');
    await userEvent.keyboard('{Escape}');
    await expect.element(screen.getByTestId('session-header-overflow-menu')).not.toBeInTheDocument();
    await screen.unmount();

    const loadingScreen = await renderMenu(639, { onContinue, controllerOnline: true, resuming: true });
    await waitHost(639, 'narrow');
    await loadingScreen.getByTestId('session-header-overflow').click();
    const loadingItem = loadingScreen.getByTestId('overflow-continue');
    await expect.element(loadingItem).toHaveTextContent('继续中...');
    expect(loadingItem.element().getAttribute('aria-disabled')).toBe('true');
    await userEvent.keyboard('{Escape}');
    await loadingScreen.unmount();

    const enabledScreen = await renderMenu(639, { onContinue });
    await waitHost(639, 'narrow');
    await enabledScreen.getByTestId('session-header-overflow').click();
    await enabledScreen.getByTestId('overflow-continue').click();
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('compact 896 与 narrow <640 认证入口常驻顶栏可完成认证，不随菜单关闭卸载', async () => {
    await setViewport({ width: 1440, height: 900 });
    function AuthDemo({ width }: { width: number }) {
      const [authRequired, setAuthRequired] = useState(true);
      const onAuthenticate = (_methodId: string, input?: Record<string, unknown>) => {
        if (input?.value === 'secret-token') setAuthRequired(false);
      };
      return (
        <ContainerWidthHost width={width}>
          {({ tier, denseWide, allowHorizontal }) => (
            <SessionHeader
              session={baseSession}
              status="ended"
              onClose={vi.fn()}
              onDelete={vi.fn()}
              authRequired={authRequired}
              authMethods={[{ id: 'env', kind: 'env_var', name: 'API Key' }]}
              onAuthenticate={onAuthenticate}
              layout={tier}
              denseWide={denseWide}
              wideEnoughForHorizontal={allowHorizontal}
            />
          )}
        </ContainerWidthHost>
      );
    }

    for (const width of [896, 390]) {
      const screen = await renderWithProviders(<AuthDemo width={width} />, { withToaster: false });
      await waitHost(width, width === 896 ? 'compact' : 'narrow');
      await screen.getByTestId('session-header-overflow').click();
      await expect.element(screen.getByTestId('session-header-overflow-menu')).toBeVisible();
      // 菜单打开期间认证触发器仍存在于顶栏（非菜单项）
      expect(document.querySelector('[data-testid="session-header"] [data-testid="session-auth-status-badge"]')).not.toBeNull();
      await userEvent.keyboard('{Escape}');
      await page.getByTestId('session-auth-status-badge').click();
      await expect.element(page.getByTestId('session-auth-popover')).toBeVisible();
      await page.getByTestId('session-auth-input-env').fill('secret-token');
      await page.getByTestId('session-auth-submit-env').click();
      await expect.element(page.getByTestId('session-auth-popover')).not.toBeInTheDocument();
      // 认证成功后：顶栏交互入口消失，已认证静态项落入更多菜单元信息区
      await page.getByTestId('session-header-overflow').click();
      await expect.element(page.getByTestId('overflow-auth-status')).toBeVisible();
      await expect.element(page.getByTestId('overflow-auth-status')).toHaveTextContent('已认证');
      await userEvent.keyboard('{Escape}');
      await screen.unmount();
    }
  });

  it('narrow：菜单环境信息关闭菜单后打开独立受控 Dialog，含分支字段；切档后内容不丢并可关闭', async () => {
    await setViewport({ width: 1440, height: 900 });
    const screen = await renderMenu(639);
    await waitHost(639, 'narrow');
    await screen.getByTestId('session-header-overflow').click();
    await screen.getByTestId('overflow-env-info').click();
    await expect.element(screen.getByTestId('session-header-overflow-menu')).not.toBeInTheDocument();
    await expect.element(screen.getByTestId('session-env-dialog')).toBeVisible();
    await expect.element(screen.getByTestId('session-env-dialog')).toHaveTextContent('控制器');
    await expect.element(screen.getByTestId('session-env-dialog')).toHaveTextContent('分支');
    await expect.element(screen.getByTestId('session-env-dialog')).toHaveTextContent('feature/branch-945');

    screen.setHostWidth(800);
    await waitHost(800, 'compact');
    await expect.element(screen.getByTestId('session-env-dialog')).toBeVisible();
    await expect.element(screen.getByTestId('session-env-dialog')).toHaveTextContent('feature/branch-945');

    await userEvent.keyboard('{Escape}');
    await expect.element(screen.getByTestId('session-env-dialog')).not.toBeInTheDocument();
  });

  it('narrow：分叉自只读无跳转、源不可读降级；接力自可点击回跳；菜单键盘 Esc 关闭', async () => {
    await setViewport({ width: 1440, height: 900 });
    const onOpenHandedOffFrom = vi.fn();
    const screen = await renderMenu(390, { onOpenHandedOffFrom });
    await waitHost(390, 'narrow');
    await screen.getByTestId('session-header-overflow').click();
    await expect.element(screen.getByTestId('session-header-overflow-menu')).toBeVisible();
    const forked = screen.getByTestId('overflow-forked-from');
    await expect.element(forked).toHaveTextContent('分叉自 会话');
    expect(forked.element().getAttribute('aria-disabled')).toBe('true');
    expect(forked.element().getAttribute('role')).toBe('menuitem');
    expect(onOpenHandedOffFrom).toHaveBeenCalledTimes(0);

    await screen.getByTestId('overflow-handed-off-from').click();
    expect(onOpenHandedOffFrom).toHaveBeenCalledWith('src-handoff');

    await screen.getByTestId('session-header-overflow').click();
    await expect.element(screen.getByTestId('session-header-overflow-menu')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect.element(screen.getByTestId('session-header-overflow-menu')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByTestId('session-header-overflow').element());
  });
});
