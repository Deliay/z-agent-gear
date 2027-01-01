import { describe, expect, it, vi } from 'vitest';
import { useState, type ReactNode } from 'react';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { useContainerLayout } from '@/hooks/useContainerLayout';
import SessionHeader from '../SessionHeader';

interface HostProps {
  width: number;
  children: (layout: { tier: 'wide' | 'compact' | 'narrow'; denseWide: boolean; allowHorizontal: boolean }) => ReactNode;
}

function ContainerWidthHost({ width, children }: HostProps) {
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);
  const layout = useContainerLayout<HTMLDivElement>(hostEl);
  return (
    <div
      ref={setHostEl}
      data-testid="container-host"
      data-tier={layout.tier}
      data-measured={String(layout.measured)}
      data-density={layout.density}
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
  status: 'ended',
  externalSessionId: null,
  cwd: '/home/user/project',
  worktreePath: '/home/user/.worktrees/wt-1',
  worktreeBranch: 'feature/20270101-session-header-container-responsive-frontend',
  createdAt: '2027-01-01T10:00:00.000Z',
  updatedAt: '2027-01-01T10:00:00.000Z',
  endedAt: null,
  archived: false,
};

function fullProps(overrides: Record<string, unknown> = {}) {
  return {
    session: { ...baseSession, title: '超长无空格会话标题' + 'a'.repeat(160) },
    status: 'ended',
    onClose: vi.fn(),
    onDelete: vi.fn(),
    onContinue: vi.fn(),
    controllerOnline: true,
    capabilities: {
      hasSnapshot: true,
      features: [],
      status: () => 'supported' as const,
      detail: () => null,
      isBlocked: () => false,
    },
    capabilitySession: null,
    onExport: vi.fn(),
    onArchiveToggle: vi.fn(),
    onLogout: vi.fn(),
    authRequired: true,
    authMethods: [{ id: 'env', kind: 'env_var', name: 'API Key' }],
    onAuthenticate: vi.fn(),
    splitMode: 'horizontal' as const,
    onSplitModeChange: vi.fn(),
    presetId: null,
    onApplyPreset: vi.fn(),
    live: true,
    onLiveChange: vi.fn(),
    ptyAvailable: true,
    onOpenTerminal: vi.fn(),
    onFork: vi.fn(),
    forkedFromSessionId: 'src-fork',
    forkedFromTitle: '分叉源会话',
    onHandoff: vi.fn(),
    handedOffFromSessionId: 'src-handoff',
    handedOffFromTitle: '接力源会话',
    onOpenHandedOffFrom: vi.fn(),
    gitChanges: { isGitRepo: true, totalCount: 3 },
    onOpenGitChanges: vi.fn(),
    reviewRecords: { pending: 2, hasAny: true },
    onOpenReviewRecords: vi.fn(),
    activeGatewayCount: 2,
    onOpenAppPreview: vi.fn(),
    tuiAttachAvailable: true,
    onBeginTakeover: vi.fn(),
    cliAttentionActive: true,
    cliAttentionMessage: 'CLI 等待输入确认',
    ...overrides,
  };
}

async function waitHost(width: number, tier: string) {
  await expect
    .poll(() => {
      const host = document.querySelector('[data-testid="container-host"]') as HTMLElement | null;
      if (!host) return null;
      return `${host.dataset.measured}-${host.dataset.tier}`;
    })
    .toBe(`true-${tier}`);
  expect(Number((document.querySelector('[data-testid="container-host"]') as HTMLElement).style.width.replace('px', ''))).toBe(width);
}

function renderAt(width: number, props: Record<string, unknown> = {}) {
  return renderWithProviders(
    <ContainerWidthHost width={width}>
      {({ tier, denseWide, allowHorizontal }) => (
        <SessionHeader
          {...(fullProps(props) as React.ComponentProps<typeof SessionHeader>)}
          layout={tier}
          denseWide={denseWide}
          wideEnoughForHorizontal={allowHorizontal}
        />
      )}
    </ContainerWidthHost>,
    { withToaster: false },
  );
}

describe('SessionHeader 容器档位与宽度溢出（browser，T-SHC-B）', () => {
  it('1104/1264/1440 wide：完整文本标签工具栏与分支胶囊可见，标题可截断且满载无溢出', async () => {
    await setViewport({ width: 1600, height: 900 });
    for (const width of [1440, 1264, 1104]) {
      const screen = await renderAt(width);
      await waitHost(width, 'wide');
      const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
      expect(header.dataset.layout).toBe('wide');
      expect(header.dataset.dense).toBe('false');
      await expect.element(screen.getByTestId('session-header-toolbar')).toBeVisible();
      expect(document.querySelector('[data-testid="session-header-overflow"]')).toBeNull();

      const title = document.querySelector('[data-testid="session-title"]') as HTMLElement;
      expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
      expect(title.clientWidth).toBeGreaterThan(0);
      expect(title.className).toContain('truncate');

      // 完整文本标签工具栏（非 icon-only）
      await expect.element(screen.getByTestId('session-terminal')).toBeVisible();
      await expect.element(screen.getByTestId('session-terminal-takeover')).toHaveTextContent('在终端接管（TUI）');
      await expect.element(screen.getByRole('button', { name: '能力清单' })).toHaveTextContent('能力');
      await expect.element(screen.getByTestId('session-app-preview')).toHaveTextContent('应用预览');
      await expect.element(screen.getByTestId('session-git-changes')).toHaveTextContent('Git 变更');
      await expect.element(screen.getByTestId('session-review-records')).toHaveTextContent('评审记录');
      await expect.element(screen.getByTestId('split-mode-chat')).toBeVisible();
      await expect.element(screen.getByTestId('split-mode-vertical')).toBeVisible();
      await expect.element(screen.getByTestId('session-preset-coding')).toBeVisible();
      await expect.element(screen.getByTestId('session-fork')).toBeVisible();
      await expect.element(screen.getByTestId('session-handoff')).toBeVisible();
      await expect.element(screen.getByTestId('session-auth-status-badge')).toBeVisible();

      // 标准宽档保留分支胶囊（极紧 full 宽可由 flex 收缩截断，但不被 dense 隐藏）
      await expect.element(screen.getByTestId('session-branch')).toBeVisible();

      expectNoHorizontalOverflow(header);
      expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);
      await screen.unmount();
    }
  });

  it('1024 wide 紧边界 dense：工具栏降级为图标按钮但承载全部操作，满载无溢出且分支信息在环境浮层可达', async () => {
    await setViewport({ width: 1440, height: 900 });
    const screen = await renderAt(1024);
    await waitHost(1024, 'wide');
    const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
    expect(header.dataset.layout).toBe('wide');
    expect(header.dataset.dense).toBe('true');
    await expect.element(screen.getByTestId('session-header-toolbar')).toBeVisible();
    expect(document.querySelector('[data-testid="session-header-overflow"]')).toBeNull();

    const title = document.querySelector('[data-testid="session-title"]') as HTMLElement;
    expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
    expect(title.clientWidth).toBeGreaterThan(0);
    expect(title.className).toContain('truncate');

    await expect.element(screen.getByTestId('session-terminal')).toBeVisible();
    await expect.element(screen.getByTestId('session-app-preview')).toBeVisible();
    await expect.element(screen.getByTestId('session-git-changes')).toBeVisible();
    await expect.element(screen.getByTestId('session-review-records')).toBeVisible();
    await expect.element(screen.getByTestId('split-mode-chat')).toBeVisible();
    await expect.element(screen.getByTestId('split-mode-vertical')).toBeVisible();
    await expect.element(screen.getByTestId('session-preset-coding')).toBeVisible();
    await expect.element(screen.getByTestId('session-fork')).toBeVisible();
    await expect.element(screen.getByTestId('session-handoff')).toBeVisible();
    await expect.element(screen.getByTestId('session-auth-status-badge')).toBeVisible();
    expect(document.querySelector('[data-testid="session-branch"]')).toBeNull();

    await page.getByTestId('session-env-capsule').click();
    await expect.element(page.getByTestId('session-env-popover')).toBeVisible();
    await expect.element(page.getByTestId('session-env-popover')).toHaveTextContent(
      'feature/20270101-session-header-container-responsive-frontend',
    );
    await page.getByTestId('session-env-capsule').click();

    expectNoHorizontalOverflow(header);
    expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);
    await screen.unmount();
  });

  it('896/768/640 compact：顶栏保留继续与环境紧凑图标，工具栏/分支/左右分栏入口不渲染且无溢出', async () => {
    await setViewport({ width: 1440, height: 900 });
    for (const width of [896, 768, 640]) {
      const onContinue = vi.fn();
      const screen = await renderAt(width, { onContinue });
      await waitHost(width, 'compact');
      const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
      expect(header.dataset.layout).toBe('compact');
      expect(document.querySelector('[data-testid="session-header-toolbar"]')).toBeNull();
      expect(document.querySelector('[data-testid="session-branch"]')).toBeNull();
      await expect.element(screen.getByTestId('session-header-overflow')).toBeVisible();
      await expect.element(screen.getByTestId('session-env-compact-trigger')).toBeVisible();
      await expect.element(screen.getByRole('button', { name: '继续' })).toBeVisible();
      await screen.getByRole('button', { name: '继续' }).click();
      expect(onContinue).toHaveBeenCalledTimes(1);

      await screen.getByTestId('session-env-compact-trigger').click();
      await expect.element(screen.getByTestId('session-env-popover')).toBeVisible();
      await expect.element(screen.getByTestId('session-env-popover')).toHaveTextContent(
        'feature/20270101-session-header-container-responsive-frontend',
      );

      expectNoHorizontalOverflow(header);
      await screen.unmount();
    }
  });

  it('639/360 narrow：仅标题+状态+认证+更多操作；窄档无顶栏继续/环境图标且无溢出', async () => {
    await setViewport({ width: 1440, height: 900 });
    for (const width of [639, 360]) {
      const screen = await renderAt(width, { onContinue: vi.fn() });
      await waitHost(width, 'narrow');
      const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
      expect(header.dataset.layout).toBe('narrow');
      expect(document.querySelector('[data-testid="session-header-toolbar"]')).toBeNull();
      expect(document.querySelector('[data-testid="session-env-compact-trigger"]')).toBeNull();
      expect(document.querySelector('[data-testid="session-env-capsule"]')).toBeNull();
      expect(screen.getByRole('button', { name: '继续' }).query()).toBeNull();
      await expect.element(screen.getByTestId('session-header-overflow')).toBeVisible();
      await expect.element(screen.getByTestId('session-status-badge')).toBeVisible();
      await expect.element(screen.getByTestId('session-auth-status-badge')).toBeVisible();

      await screen.getByTestId('session-header-overflow').click();
      await expect.element(screen.getByTestId('session-header-overflow-menu')).toBeVisible();
      await expect.element(screen.getByTestId('overflow-continue')).toBeVisible();
      await expect.element(screen.getByTestId('overflow-env-info')).toBeVisible();
      await expect.element(screen.getByTestId('overflow-terminal')).toBeVisible();
      expectNoHorizontalOverflow(header);
      await screen.unmount();
    }
  });

  it('639 narrow 终端接管中状态以紧凑图标展示（可访问名称与 title）', async () => {
    await setViewport({ width: 1440, height: 900 });
    const screen = await renderAt(639, { terminalTakeoverActive: true, tuiAttachAvailable: false });
    await waitHost(639, 'narrow');
    const takeoverBadge = screen.getByTestId('session-takeover-active-badge');
    expect(takeoverBadge.element().getAttribute('aria-label')).toBe('终端接管中');
    expect(takeoverBadge.element().getAttribute('title')).toBe('终端接管中');
    expect(takeoverBadge.element().textContent).not.toContain('终端接管中');
    expectNoHorizontalOverflow(document.querySelector('[data-testid="session-header"]') as HTMLElement);
  });

  it('连续超长无空格标题在 compact/narrow 均单行截断且可编辑改名', async () => {
    await setViewport({ width: 1440, height: 900 });
    const onRenameTitle = vi.fn().mockResolvedValue({ title: '新标题', syncedToAgent: true });
    const screen = await renderAt(360, { onRenameTitle });
    await waitHost(360, 'narrow');
    const title = document.querySelector('[data-testid="session-title"]') as HTMLElement;
    const titleText = (title.querySelector('button') as HTMLElement | null) ?? title;
    expect(titleText.scrollWidth).toBeGreaterThan(titleText.clientWidth);
    expectNoHorizontalOverflow(document.querySelector('[data-testid="session-header"]') as HTMLElement);
    await screen.getByTestId('session-title').click();
    await expect.element(screen.getByTestId('session-title-input')).toBeVisible();
  });
});
