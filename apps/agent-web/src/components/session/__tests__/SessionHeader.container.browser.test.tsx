import { describe, expect, it, vi } from 'vitest';
import { useState, type ReactNode } from 'react';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { useContainerLayout } from '@/hooks/useContainerLayout';
import { canInlineAttentionMessage } from '@/lib/session-header-actions';
import SessionHeader from '../SessionHeader';

interface HostProps {
  width: number;
  children: (layout: {
    tier: 'wide' | 'compact' | 'narrow';
    denseWide: boolean;
    allowHorizontal: boolean;
    wideMeta: 'minimal' | 'attention' | 'full';
    wideStatus: 'menu' | 'inline';
  }) => ReactNode;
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
        wideMeta: layout.wideMeta,
        wideStatus: layout.wideStatus,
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
      {({ tier, denseWide, allowHorizontal, wideMeta, wideStatus }) => (
        <SessionHeader
          {...(fullProps(props) as React.ComponentProps<typeof SessionHeader>)}
          layout={tier}
          denseWide={denseWide}
          wideEnoughForHorizontal={allowHorizontal}
          wideMeta={wideMeta}
          wideStatus={wideStatus}
        />
      )}
    </ContainerWidthHost>,
    { withToaster: false },
  );
}

function expectLeftClusterWithinToolbar() {
  const main = document.querySelector('[data-testid="session-header-main"]') as HTMLElement;
  const toolbar = document.querySelector('[data-testid="session-header-toolbar"]') as HTMLElement;
  const toolbarRect = toolbar.getBoundingClientRect();
  const mainRect = main.getBoundingClientRect();
  expect(mainRect.right).toBeLessThanOrEqual(toolbarRect.left + 1);
  const candidates = [
    ...Array.from(main.children),
    ...Array.from(main.querySelectorAll('*')),
  ] as HTMLElement[];
  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    expect(
      rect.right,
      `${el.dataset?.testid ?? el.tagName} right=${rect.right} 不应越过工具栏左边界 ${toolbarRect.left}`,
    ).toBeLessThanOrEqual(toolbarRect.left + 1);
  }
}

function expectCenterHitTarget(el: HTMLElement) {
  const rect = el.getBoundingClientRect();
  const hit = document.elementFromPoint(
    rect.left + rect.width / 2,
    rect.top + rect.height / 2,
  );
  expect(
    Boolean(hit && (hit === el || el.contains(hit))),
    `${el.dataset.testid ?? el.tagName} 中心应命中自身，实际命中 ${hit?.getAttribute('data-testid') ?? hit?.tagName}`,
  ).toBe(true);
}

describe('SessionHeader 容器档位与宽度溢出（browser，T-SHC-B）', () => {
  it('1104/1264/1440 wide：完整文本标签工具栏、标题可读、关键胶囊/认证不裁切可点击，低优先级元信息按规则收纳', async () => {
    await setViewport({ width: 1900, height: 900 });
    for (const width of [1440, 1264, 1104]) {
      const onOpenHandedOffFrom = vi.fn();
      const onBeginTakeover = vi.fn();
      const onOpenTerminal = vi.fn();
      const onOpenGitChanges = vi.fn();
      const onOpenReviewRecords = vi.fn();
      const screen = await renderAt(width, {
        onOpenHandedOffFrom,
        onBeginTakeover,
        onOpenTerminal,
        onOpenGitChanges,
        onOpenReviewRecords,
      });
      await waitHost(width, 'wide');
      const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
      expect(header.dataset.layout).toBe('wide');
      expect(header.dataset.dense).toBe('false');
      await expect.element(screen.getByTestId('session-header-toolbar')).toBeVisible();
      expect(document.querySelector('[data-testid="session-header-overflow"]')).toBeNull();

      const headerRect = header.getBoundingClientRect();
      const main = document.querySelector('[data-testid="session-header-main"]') as HTMLElement;
      const toolbar = document.querySelector('[data-testid="session-header-toolbar"]') as HTMLElement;
      const mainRect = main.getBoundingClientRect();
      const toolbarRect = toolbar.getBoundingClientRect();
      expect(mainRect.left).toBeGreaterThanOrEqual(headerRect.left - 1);
      expect(mainRect.right).toBeLessThanOrEqual(toolbarRect.left + 1);
      expect(toolbarRect.right).toBeLessThanOrEqual(headerRect.right + 1);
      expectLeftClusterWithinToolbar();

      // 关键工具栏按钮中心命中自身且可触发回调（防止左簇不可见溢出遮挡）
      for (const testId of [
        'session-terminal-takeover',
        'session-terminal',
        'session-git-changes',
        'session-review-records',
      ]) {
        const button = document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
        expect(button, `${testId} 应渲染`).not.toBeNull();
        expectCenterHitTarget(button as HTMLElement);
      }
      await screen.getByTestId('session-terminal-takeover').click();
      expect(onBeginTakeover).toHaveBeenCalledTimes(1);
      await screen.getByTestId('session-terminal').click();
      expect(onOpenTerminal).toHaveBeenCalledTimes(1);
      await screen.getByTestId('session-git-changes').click();
      expect(onOpenGitChanges).toHaveBeenCalledTimes(1);
      await screen.getByTestId('session-review-records').click();
      expect(onOpenReviewRecords).toHaveBeenCalledTimes(1);

      const title = document.querySelector('[data-testid="session-title"]') as HTMLElement;
      expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
      expect(title.clientWidth).toBeGreaterThanOrEqual(60);
      expect(title.className).toContain('truncate');
      expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(mainRect.right + 1);

      // 完整文本标签工具栏（非 icon-only）
      await expect.element(screen.getByTestId('session-terminal')).toBeVisible();
      const takeover = screen.getByTestId('session-terminal-takeover');
      await expect.element(takeover).toHaveTextContent('终端接管');
      const takeoverEl = takeover.element() as HTMLElement;
      expect(takeoverEl.getAttribute('aria-label')).toBe('在终端接管（TUI）');
      expect(takeoverEl.getBoundingClientRect().width).toBeGreaterThan(60);
      await expect.element(screen.getByRole('button', { name: '能力清单' })).toHaveTextContent('能力');
      await expect.element(screen.getByTestId('session-app-preview')).toHaveTextContent('应用预览');
      await expect.element(screen.getByTestId('session-git-changes')).toHaveTextContent('Git 变更');
      await expect.element(screen.getByTestId('session-review-records')).toHaveTextContent('评审记录');
      await expect.element(screen.getByTestId('split-mode-chat')).toBeVisible();
      await expect.element(screen.getByTestId('split-mode-vertical')).toBeVisible();
      await expect.element(screen.getByTestId('session-preset-coding')).toBeVisible();
      await expect.element(screen.getByTestId('session-fork')).toBeVisible();
      await expect.element(screen.getByTestId('session-handoff')).toBeVisible();

      // 状态徽标与未登录认证入口单行、不被压窄或撑破高度
      const statusEl = screen.getByTestId('session-status-badge').element() as HTMLElement;
      const statusRect = statusEl.getBoundingClientRect();
      expect(statusRect.width).toBeGreaterThanOrEqual(48);
      expect(statusRect.height).toBeLessThanOrEqual(28);
      expect(statusRect.right).toBeLessThanOrEqual(mainRect.right + 1);

      const auth = screen.getByTestId('session-auth-status-badge');
      await expect.element(auth).toBeVisible();
      const authEl = auth.element() as HTMLElement;
      const authRect = authEl.getBoundingClientRect();
      expect(authRect.width).toBeGreaterThanOrEqual(48);
      expect(authRect.height).toBeLessThanOrEqual(28);
      expect(authRect.height).toBeLessThanOrEqual(headerRect.height);
      expect(authEl.textContent).toBe('未登录');
      expect(authRect.right).toBeLessThanOrEqual(mainRect.right + 1);

      // 分支胶囊保留最小可见宽度且不越出左簇
      await expect.element(screen.getByTestId('session-branch')).toBeVisible();
      const branchEl = document.querySelector('[data-testid="session-branch"]') as HTMLElement;
      const branchRect = branchEl.getBoundingClientRect();
      expect(branchRect.width).toBeGreaterThanOrEqual(24);
      expect(branchRect.right).toBeLessThanOrEqual(mainRect.right + 1);

      // 环境胶囊保持可点击宽度、处于左簇内、中心命中自身且可打开含分支信息的浮层
      await expect.element(screen.getByTestId('session-env-capsule')).toBeVisible();
      const envEl = document.querySelector('[data-testid="session-env-capsule"]') as HTMLElement;
      const envRect = envEl.getBoundingClientRect();
      expect(envRect.width).toBeGreaterThanOrEqual(80);
      expect(envRect.height).toBeLessThanOrEqual(headerRect.height);
      expect(envRect.right).toBeLessThanOrEqual(mainRect.right + 1);
      const hit = document.elementFromPoint(
        envRect.left + envRect.width / 2,
        envRect.top + envRect.height / 2,
      );
      expect(Boolean(hit && (hit === envEl || envEl.contains(hit)))).toBe(true);
      await page.getByTestId('session-env-capsule').click();
      await expect.element(page.getByTestId('session-env-popover')).toBeVisible();
      await expect.element(page.getByTestId('session-env-popover')).toHaveTextContent(
        'feature/20270101-session-header-container-responsive-frontend',
      );
      await expect.element(page.getByTestId('session-env-popover')).toHaveTextContent('OpenCode');
      await page.getByTestId('session-env-capsule').click();
      await expect.element(page.getByTestId('session-env-popover')).not.toBeInTheDocument();

      // 低优先级元信息：要么完整内联展示，要么按明确规则不渲染并收纳进桌面更多菜单
      if (width === 1104) {
        expect(document.querySelector('[data-testid="session-cli-attention-message"]')).toBeNull();
        expect(document.querySelector('[data-testid="session-source-group"]')).toBeNull();
      } else {
        const attention = document.querySelector('[data-testid="session-cli-attention-message"]') as HTMLElement | null;
        expect(attention).not.toBeNull();
        if (attention) {
          expect(attention.scrollWidth).toBeLessThanOrEqual(attention.clientWidth + 1);
          expect(attention.getBoundingClientRect().right).toBeLessThanOrEqual(mainRect.right + 1);
        }
        expect(document.querySelector('[data-testid="session-source-group"]')).toBeNull();
      }
      await screen.getByTestId('session-header-desktop-more').click();
      await expect.element(screen.getByTestId('session-header-desktop-more-menu')).toBeVisible();
      expect(document.querySelector('[data-testid="overflow-forked-from"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="overflow-handed-off-from"]')).not.toBeNull();
      if (width === 1104) {
        expect(document.querySelector('[data-testid="overflow-cli-attention"]')).not.toBeNull();
        expect(document.querySelector('[data-testid="overflow-cli-attention"]')?.textContent).toContain('CLI 等待输入确认');
      } else {
        expect(document.querySelector('[data-testid="overflow-cli-attention"]')).toBeNull();
      }
      await screen.getByTestId('overflow-handed-off-from').click();
      expect(onOpenHandedOffFrom).toHaveBeenCalledWith('src-handoff');
      expectLeftClusterWithinToolbar();

      expectNoHorizontalOverflow(header);
      expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);
      await screen.unmount();
    }
  });

  it('1104/1264/1440/1680 wide：已归档与已归档+终端接管中不溢出左簇、不遮挡工具栏，接管按钮可命中触发', async () => {
    await setViewport({ width: 1900, height: 900 });
    const archivedSession = {
      ...baseSession,
      title: '超长无空格会话标题' + 'a'.repeat(160),
      archived: true,
    };
    for (const width of [1680, 1440, 1264, 1104]) {
      const onBeginTakeover = vi.fn();
      const screen = await renderAt(width, { session: archivedSession, onBeginTakeover });
      await waitHost(width, 'wide');
      const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
      expectLeftClusterWithinToolbar();

      if (width >= 1440) {
        const badge = screen.getByTestId('session-archived-badge');
        await expect.element(badge).toBeVisible();
        expect(badge.element().textContent).toBe('已归档');
        expect((badge.element() as HTMLElement).getBoundingClientRect().height).toBeLessThanOrEqual(28);
      } else {
        expect(document.querySelector('[data-testid="session-archived-badge"]')).toBeNull();
      }

      const takeover = screen.getByTestId('session-terminal-takeover');
      await expect.element(takeover).toBeVisible();
      expectCenterHitTarget(takeover.element() as HTMLElement);
      await takeover.click();
      expect(onBeginTakeover).toHaveBeenCalledTimes(1);

      await screen.getByTestId('session-header-desktop-more').click();
      await expect.element(screen.getByTestId('session-header-desktop-more-menu')).toBeVisible();
      if (width < 1440) {
        const archivedMenu = screen.getByTestId('overflow-archived');
        await expect.element(archivedMenu).toBeVisible();
        expect(archivedMenu.element().textContent).toContain('已归档');
      } else {
        expect(document.querySelector('[data-testid="overflow-archived"]')).toBeNull();
      }
      expectNoHorizontalOverflow(header);
      expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);
      await screen.unmount();

      const activeScreen = await renderAt(width, {
        session: archivedSession,
        terminalTakeoverActive: true,
        tuiAttachAvailable: false,
      });
      await waitHost(width, 'wide');
      const activeHeader = document.querySelector('[data-testid="session-header"]') as HTMLElement;
      expect(document.querySelector('[data-testid="session-terminal-takeover"]')).toBeNull();
      expect(document.querySelector('[data-testid="session-terminal"]')).toBeNull();
      expectLeftClusterWithinToolbar();

      if (width >= 1440) {
        await expect.element(activeScreen.getByTestId('session-archived-badge')).toBeVisible();
        const activeBadge = activeScreen.getByTestId('session-takeover-active-badge');
        await expect.element(activeBadge).toBeVisible();
        expect(activeBadge.element().textContent).toContain('终端接管中');
      } else {
        expect(document.querySelector('[data-testid="session-archived-badge"]')).toBeNull();
        expect(document.querySelector('[data-testid="session-takeover-active-badge"]')).toBeNull();
      }

      await activeScreen.getByTestId('session-header-desktop-more').click();
      await expect.element(activeScreen.getByTestId('session-header-desktop-more-menu')).toBeVisible();
      if (width < 1440) {
        await expect.element(activeScreen.getByTestId('overflow-archived')).toBeVisible();
        const takeoverMenu = activeScreen.getByTestId('overflow-takeover-active');
        await expect.element(takeoverMenu).toBeVisible();
        expect(takeoverMenu.element().textContent).toContain('终端接管中');
      } else {
        expect(document.querySelector('[data-testid="overflow-archived"]')).toBeNull();
        expect(document.querySelector('[data-testid="overflow-takeover-active"]')).toBeNull();
      }
      expectLeftClusterWithinToolbar();
      expectNoHorizontalOverflow(activeHeader);
      expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);
      await activeScreen.unmount();
    }
  });

  it('宽档超长关注摘要不截断内联：1104/1264/1440 attention 与 1680 full 均完整收纳进更多菜单', async () => {
    await setViewport({ width: 1900, height: 900 });
    const longMessage = 'CLI 正在等待确认：请选择部署目标环境并输入发布审批令牌，此提示文本较长用于验证完整收纳';
    for (const width of [1680, 1440, 1264, 1104]) {
      const screen = await renderAt(width, { cliAttentionMessage: longMessage });
      await waitHost(width, 'wide');
      const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
      expect(header.dataset.layout).toBe('wide');
      expect(document.querySelector('[data-testid="session-cli-attention-message"]')).toBeNull();
      expectLeftClusterWithinToolbar();

      await screen.getByTestId('session-header-desktop-more').click();
      await expect.element(screen.getByTestId('session-header-desktop-more-menu')).toBeVisible();
      const menuItem = screen.getByTestId('overflow-cli-attention');
      await expect.element(menuItem).toBeVisible();
      expect(menuItem.element().textContent).toContain(longMessage);
      expect(menuItem.element().getAttribute('title')).toBe(longMessage);
      const menuItemEl = menuItem.element() as HTMLElement;
      expect(menuItemEl.scrollWidth).toBeLessThanOrEqual(menuItemEl.clientWidth + 1);
      expectNoHorizontalOverflow(header);
      expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);
      await screen.unmount();
    }
  });

  it('宽档 Emoji/非 BMP 宽字形关注摘要：超阈值完整进菜单，可内联时绝不溢出或覆盖相邻入口', async () => {
    await setViewport({ width: 1900, height: 900 });
    const emojiOverflowMessage = '😀'.repeat(12);
    expect(canInlineAttentionMessage(emojiOverflowMessage)).toBe(false);
    for (const width of [1680, 1440, 1264, 1104]) {
      const screen = await renderAt(width, { cliAttentionMessage: emojiOverflowMessage });
      await waitHost(width, 'wide');
      const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
      expect(document.querySelector('[data-testid="session-cli-attention-message"]')).toBeNull();
      expectLeftClusterWithinToolbar();

      const auth = document.querySelector('[data-testid="session-auth-status-badge"]') as HTMLElement;
      expect(auth).not.toBeNull();
      expectCenterHitTarget(auth);

      await screen.getByTestId('session-header-desktop-more').click();
      await expect.element(screen.getByTestId('session-header-desktop-more-menu')).toBeVisible();
      const menuItem = screen.getByTestId('overflow-cli-attention');
      await expect.element(menuItem).toBeVisible();
      expect(menuItem.element().textContent).toContain(emojiOverflowMessage);
      expect(menuItem.element().getAttribute('title')).toBe(emojiOverflowMessage);
      const menuItemEl = menuItem.element() as HTMLElement;
      expect(menuItemEl.scrollWidth).toBeLessThanOrEqual(menuItemEl.clientWidth + 1);
      expectNoHorizontalOverflow(header);
      await screen.unmount();
    }

    const inlineEmojiMessage = '😀'.repeat(6);
    expect(canInlineAttentionMessage(inlineEmojiMessage)).toBe(true);
    for (const width of [1680, 1440, 1264]) {
      const screen = await renderAt(width, { cliAttentionMessage: inlineEmojiMessage });
      await waitHost(width, 'wide');
      const main = document.querySelector('[data-testid="session-header-main"]') as HTMLElement;
      const mainRect = main.getBoundingClientRect();
      const attention = document.querySelector('[data-testid="session-cli-attention-message"]') as HTMLElement;
      expect(attention).not.toBeNull();
      expect(attention.textContent).toBe(inlineEmojiMessage);
      expect(attention.scrollWidth).toBeLessThanOrEqual(attention.clientWidth + 1);
      const attentionRect = attention.getBoundingClientRect();
      expect(attentionRect.right).toBeLessThanOrEqual(mainRect.right + 1);
      const nextSibling = attention.nextElementSibling as HTMLElement | null;
      if (nextSibling) {
        expect(attentionRect.right).toBeLessThanOrEqual(nextSibling.getBoundingClientRect().left + 1);
      }
      expectLeftClusterWithinToolbar();
      await screen.getByTestId('session-header-desktop-more').click();
      await expect.element(screen.getByTestId('session-header-desktop-more-menu')).toBeVisible();
      expect(document.querySelector('[data-testid="overflow-cli-attention"]')).toBeNull();
      await screen.unmount();
    }
  });

  it('768/640 compact：超长 CJK 与 Emoji 关注摘要不内联撑破标题栏，完整换行收入更多菜单', async () => {
    await setViewport({ width: 1440, height: 900 });
    const longCjkMessage = '需要确认部署环境啊'.repeat(8);
    const longEmojiMessage = '😀'.repeat(24);
    expect(canInlineAttentionMessage(longCjkMessage)).toBe(false);
    expect(canInlineAttentionMessage(longEmojiMessage)).toBe(false);

    for (const width of [768, 640]) {
      for (const message of [longCjkMessage, longEmojiMessage]) {
        const screen = await renderAt(width, {
          cliAttentionMessage: message,
          onContinue: vi.fn(),
        });
        await waitHost(width, 'compact');
        const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
        expect(header.dataset.layout).toBe('compact');
        expect(document.querySelector('[data-testid="session-cli-attention-message"]')).toBeNull();
        expectNoHorizontalOverflow(header);
        expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);

        const envTrigger = screen.getByTestId('session-env-compact-trigger').element() as HTMLElement;
        const continueButton = screen.getByRole('button', { name: '继续' }).element() as HTMLElement;
        const moreButton = screen.getByTestId('session-header-overflow').element() as HTMLElement;
        for (const el of [envTrigger, continueButton, moreButton]) {
          expectCenterHitTarget(el);
          const rect = el.getBoundingClientRect();
          expect(rect.right).toBeLessThanOrEqual(header.getBoundingClientRect().right + 1);
        }
        // 环境图标、继续与更多操作互不重叠
        const envRect = envTrigger.getBoundingClientRect();
        const continueRect = continueButton.getBoundingClientRect();
        const moreRect = moreButton.getBoundingClientRect();
        expect(envRect.right).toBeLessThanOrEqual(continueRect.left + 1);
        expect(continueRect.right).toBeLessThanOrEqual(moreRect.left + 1);

        await screen.getByTestId('session-header-overflow').click();
        await expect.element(screen.getByTestId('session-header-overflow-menu')).toBeVisible();
        const menuItem = screen.getByTestId('overflow-cli-attention');
        await expect.element(menuItem).toBeVisible();
        expect(menuItem.element().textContent).toContain(message);
        expect(menuItem.element().getAttribute('title')).toBe(message);
        const menuItemEl = menuItem.element() as HTMLElement;
        expect(menuItemEl.scrollWidth).toBeLessThanOrEqual(menuItemEl.clientWidth + 1);
        expectNoHorizontalOverflow(header);
        expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);
        await screen.unmount();
      }
    }
  });

  it('768/640 compact：可内联短关注摘要保持单行截断约束，不溢出且不覆盖环境/继续/更多操作，菜单不重复收纳', async () => {
    await setViewport({ width: 1440, height: 900 });
    for (const width of [768, 640]) {
      const message = 'CLI 等待输入确认';
      expect(canInlineAttentionMessage(message)).toBe(true);
      const screen = await renderAt(width, { cliAttentionMessage: message, onContinue: vi.fn() });
      await waitHost(width, 'compact');
      const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
      expect(header.dataset.layout).toBe('compact');
      const attention = document.querySelector('[data-testid="session-cli-attention-message"]') as HTMLElement | null;
      expect(attention).not.toBeNull();
      if (attention) {
        expect(attention.textContent).toBe(message);
        expect(attention.className).toContain('truncate');
        expect(attention.scrollWidth).toBeLessThanOrEqual(attention.clientWidth + 1);
        const attentionRect = attention.getBoundingClientRect();
        const mainRect = (document.querySelector('[data-testid="session-header-main"]') as HTMLElement)
          .getBoundingClientRect();
        expect(attentionRect.right).toBeLessThanOrEqual(mainRect.right + 1);
        const nextSibling = attention.nextElementSibling as HTMLElement | null;
        if (nextSibling) {
          expect(attentionRect.right).toBeLessThanOrEqual(nextSibling.getBoundingClientRect().left + 1);
        }
      }
      const envTrigger = screen.getByTestId('session-env-compact-trigger').element() as HTMLElement;
      const continueButton = screen.getByRole('button', { name: '继续' }).element() as HTMLElement;
      const moreButton = screen.getByTestId('session-header-overflow').element() as HTMLElement;
      for (const el of [envTrigger, continueButton, moreButton]) {
        expectCenterHitTarget(el);
      }
      expect(envTrigger.getBoundingClientRect().right).toBeLessThanOrEqual(continueButton.getBoundingClientRect().left + 1);
      expect(continueButton.getBoundingClientRect().right).toBeLessThanOrEqual(moreButton.getBoundingClientRect().left + 1);
      expectNoHorizontalOverflow(header);
      expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);

      await screen.getByTestId('session-header-overflow').click();
      await expect.element(screen.getByTestId('session-header-overflow-menu')).toBeVisible();
      expect(document.querySelector('[data-testid="overflow-cli-attention"]')).toBeNull();
      await screen.unmount();
    }
  });

  it('1680 wide full：长 controllerName/harness 约束在环境胶囊包装层内截断，不越出左簇或遮挡接管操作', async () => {
    await setViewport({ width: 1900, height: 900 });
    const longControllerName = 'My Very Long Development Machine Name ' + 'x'.repeat(100);
    const longHarness = 'very-long-harness-' + 'h'.repeat(60);
    const onBeginTakeover = vi.fn();
    const screen = await renderAt(1680, {
      session: {
        ...baseSession,
        title: '超长无空格会话标题' + 'a'.repeat(160),
        controllerName: longControllerName,
        acpServerType: longHarness,
      },
      onBeginTakeover,
    });
    await waitHost(1680, 'wide');
    const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
    const main = document.querySelector('[data-testid="session-header-main"]') as HTMLElement;
    const toolbar = document.querySelector('[data-testid="session-header-toolbar"]') as HTMLElement;
    const mainRect = main.getBoundingClientRect();
    const toolbarRect = toolbar.getBoundingClientRect();
    expectLeftClusterWithinToolbar();

    const envEl = document.querySelector('[data-testid="session-env-capsule"]') as HTMLElement;
    const envWrapper = envEl.parentElement as HTMLElement;
    const envRect = envEl.getBoundingClientRect();
    const envWrapperRect = envWrapper.getBoundingClientRect();
    expect(envWrapperRect.width).toBeLessThanOrEqual(224 + 1);
    expect(envRect.width).toBeLessThanOrEqual(envWrapperRect.width + 1);
    expect(envWrapperRect.right).toBeLessThanOrEqual(mainRect.right + 1);
    expect(envRect.right).toBeLessThanOrEqual(toolbarRect.left + 1);

    const controller = document.querySelector('[data-testid="session-env-controller"]') as HTMLElement;
    expect(controller.textContent).toBe(longControllerName);
    expect(controller.getBoundingClientRect().right).toBeLessThanOrEqual(envRect.right + 1);
    for (const span of Array.from(envEl.querySelectorAll('span'))) {
      const rect = (span as HTMLElement).getBoundingClientRect();
      expect(rect.right).toBeLessThanOrEqual(envRect.right + 1);
    }

    const takeover = screen.getByTestId('session-terminal-takeover');
    await expect.element(takeover).toBeVisible();
    expectCenterHitTarget(takeover.element() as HTMLElement);
    await takeover.click();
    expect(onBeginTakeover).toHaveBeenCalledTimes(1);

    const envHit = document.elementFromPoint(
      envRect.left + envRect.width / 2,
      envRect.top + envRect.height / 2,
    );
    expect(Boolean(envHit && (envHit === envEl || envEl.contains(envHit)))).toBe(true);
    await page.getByTestId('session-env-capsule').click();
    await expect.element(page.getByTestId('session-env-popover')).toBeVisible();
    await expect.element(page.getByTestId('session-env-popover')).toHaveTextContent(longControllerName);
    await expect.element(page.getByTestId('session-env-popover')).toHaveTextContent(longHarness);
    await page.getByTestId('session-env-capsule').click();
    expectLeftClusterWithinToolbar();
    expectNoHorizontalOverflow(header);
    await screen.unmount();
  });

  it('1680 wide full：长环境/长分支/长来源/最大内联摘要与已归档/终端接管中满载组合仍不越界且操作可命中', async () => {
    await setViewport({ width: 1900, height: 900 });
    const longControllerName = 'My Very Long Development Machine Name ' + 'x'.repeat(100);
    const longHarness = 'very-long-harness-' + 'h'.repeat(60);
    const maxInlineAttentionMessage = '需要确认部署环境啊';
    expect(maxInlineAttentionMessage.length).toBe(9);
    expect(canInlineAttentionMessage(maxInlineAttentionMessage)).toBe(true);
    const extremeSession = {
      ...baseSession,
      title: '超长无空格会话标题' + 'a'.repeat(160),
      controllerName: longControllerName,
      acpServerType: longHarness,
      worktreeBranch: 'feature/very-long-branch-name-' + 'b'.repeat(80),
      archived: true,
    };
    const extremeOverrides = {
      session: extremeSession,
      cliAttentionMessage: maxInlineAttentionMessage,
      forkedFromTitle: '非常长的分叉来源会话标题用于占满宽度' + 'f'.repeat(40),
      handedOffFromTitle: '非常长的接力来源会话标题用于占满宽度' + 'h'.repeat(40),
    };

    const onBeginTakeover = vi.fn();
    const onOpenTerminal = vi.fn();
    const onOpenGitChanges = vi.fn();
    const onOpenReviewRecords = vi.fn();
    const screen = await renderAt(1680, {
      ...extremeOverrides,
      onBeginTakeover,
      onOpenTerminal,
      onOpenGitChanges,
      onOpenReviewRecords,
    });
    await waitHost(1680, 'wide');
    const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
    expect(header.dataset.wideMeta).toBe('full');
    expectLeftClusterWithinToolbar();
    await expect.element(screen.getByTestId('session-archived-badge')).toBeVisible();
    await expect.element(screen.getByTestId('session-cli-attention-message')).toHaveTextContent(maxInlineAttentionMessage);
    const attention = document.querySelector('[data-testid="session-cli-attention-message"]') as HTMLElement;
    expect(attention.scrollWidth).toBeLessThanOrEqual(attention.clientWidth + 1);
    await expect.element(screen.getByTestId('session-source-group')).toBeVisible();

    const toolbar = document.querySelector('[data-testid="session-header-toolbar"]') as HTMLElement;
    const envEl = document.querySelector('[data-testid="session-env-capsule"]') as HTMLElement;
    const envRect = envEl.getBoundingClientRect();
    expect(envRect.width).toBeGreaterThanOrEqual(96 - 1);
    expect(envRect.right).toBeLessThanOrEqual(toolbar.getBoundingClientRect().left + 1);

    for (const testId of [
      'session-terminal-takeover',
      'session-terminal',
      'session-git-changes',
      'session-review-records',
    ]) {
      const button = document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
      expect(button, `${testId} 应渲染`).not.toBeNull();
      expectCenterHitTarget(button as HTMLElement);
    }
    await screen.getByTestId('session-terminal-takeover').click();
    expect(onBeginTakeover).toHaveBeenCalledTimes(1);
    await screen.getByTestId('session-terminal').click();
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
    await screen.getByTestId('session-git-changes').click();
    expect(onOpenGitChanges).toHaveBeenCalledTimes(1);
    await screen.getByTestId('session-review-records').click();
    expect(onOpenReviewRecords).toHaveBeenCalledTimes(1);
    expectNoHorizontalOverflow(header);
    expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);
    await screen.unmount();

    const onOpenGitChangesActive = vi.fn();
    const onOpenReviewRecordsActive = vi.fn();
    const activeScreen = await renderAt(1680, {
      ...extremeOverrides,
      terminalTakeoverActive: true,
      tuiAttachAvailable: false,
      onOpenGitChanges: onOpenGitChangesActive,
      onOpenReviewRecords: onOpenReviewRecordsActive,
    });
    await waitHost(1680, 'wide');
    const activeHeader = document.querySelector('[data-testid="session-header"]') as HTMLElement;
    expect(document.querySelector('[data-testid="session-terminal-takeover"]')).toBeNull();
    expect(document.querySelector('[data-testid="session-terminal"]')).toBeNull();
    expectLeftClusterWithinToolbar();
    await expect.element(activeScreen.getByTestId('session-archived-badge')).toBeVisible();
    await expect.element(activeScreen.getByTestId('session-takeover-active-badge')).toBeVisible();
    await expect.element(activeScreen.getByTestId('session-cli-attention-message')).toHaveTextContent(maxInlineAttentionMessage);
    await expect.element(activeScreen.getByTestId('session-source-group')).toBeVisible();

    const activeEnvEl = document.querySelector('[data-testid="session-env-capsule"]') as HTMLElement;
    expect(activeEnvEl.getBoundingClientRect().width).toBeGreaterThanOrEqual(96 - 1);
    const activeGit = activeScreen.getByTestId('session-git-changes');
    expectCenterHitTarget(activeGit.element() as HTMLElement);
    await activeGit.click();
    expect(onOpenGitChangesActive).toHaveBeenCalledTimes(1);
    const activeReview = activeScreen.getByTestId('session-review-records');
    expectCenterHitTarget(activeReview.element() as HTMLElement);
    await activeReview.click();
    expect(onOpenReviewRecordsActive).toHaveBeenCalledTimes(1);
    expectNoHorizontalOverflow(activeHeader);
    expectNoHorizontalOverflow(document.querySelector('[data-testid="container-host"]') as HTMLElement);
    await activeScreen.unmount();
  });

  it('1680 wide full：低优先级元信息完整内联且不挤压关键元素/工具栏', async () => {
    await setViewport({ width: 1900, height: 900 });
    const screen = await renderAt(1680);
    await waitHost(1680, 'wide');
    const header = document.querySelector('[data-testid="session-header"]') as HTMLElement;
    expect(header.dataset.wideMeta).toBe('full');
    const main = document.querySelector('[data-testid="session-header-main"]') as HTMLElement;
    const toolbar = document.querySelector('[data-testid="session-header-toolbar"]') as HTMLElement;
    const mainRect = main.getBoundingClientRect();
    expect(mainRect.right).toBeLessThanOrEqual(toolbar.getBoundingClientRect().left + 1);
    expectLeftClusterWithinToolbar();

    const title = document.querySelector('[data-testid="session-title"]') as HTMLElement;
    expect(title.clientWidth).toBeGreaterThanOrEqual(100);
    const attention = document.querySelector('[data-testid="session-cli-attention-message"]') as HTMLElement;
    expect(attention.scrollWidth).toBeLessThanOrEqual(attention.clientWidth + 1);
    const sourceGroup = document.querySelector('[data-testid="session-source-group"]') as HTMLElement;
    expect(sourceGroup).not.toBeNull();
    expect(sourceGroup.scrollWidth).toBeLessThanOrEqual(sourceGroup.clientWidth + 1);
    expect(sourceGroup.getBoundingClientRect().right).toBeLessThanOrEqual(mainRect.right + 1);
    const envEl = document.querySelector('[data-testid="session-env-capsule"]') as HTMLElement;
    expect(envEl.getBoundingClientRect().width).toBeGreaterThanOrEqual(150);
    expect(document.querySelector('[data-testid="session-env-controller"]')?.textContent).toContain('My Dev Machine');
    expectNoHorizontalOverflow(header);
    await screen.getByTestId('session-header-desktop-more').click();
    await expect.element(screen.getByTestId('session-header-desktop-more-menu')).toBeVisible();
    expect(document.querySelector('[data-testid="overflow-forked-from"]')).toBeNull();
    expect(document.querySelector('[data-testid="overflow-handed-off-from"]')).toBeNull();
    expect(document.querySelector('[data-testid="overflow-cli-attention"]')).toBeNull();
    await screen.unmount();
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
