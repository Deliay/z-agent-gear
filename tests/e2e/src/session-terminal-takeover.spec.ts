import { test, expect } from '@playwright/test';
import { ADMIN_WEB_URL, adminLoginViaUI, loginViaUI } from './helpers.js';
import {
  createNativeTuiSession,
  fetchHarnessConfig,
  setupNativeTuiFixtures,
  upsertHarnessTuiAttach,
  waitForSessionSummary,
} from './native-tui-helpers.js';

/**
 * 原生 TUI 双轨 L4 黄金路径 1（轨道 A：ACP 会话 ↔ 原生 TUI 接管）。
 *
 * 跨服务闭环：管理员在后台配置 Harness 原生终端接管命令 → 空闲 ACP 会话 →
 * 顶栏「在终端接管（TUI）」→ Chat 锁定/TUI 视图 → 「返回 Chat」等待 pty:exit 确认 →
 * acp:resume 恢复 + Notice 卡片 → 恢复后普通 ACP 聊天仍可发送。
 *
 * 涉及管理员全局 Harness 配置，登记在 playwright.config.ts 的 SERIAL_SPECS。
 */
test.describe('Native TUI dual-track L4: session terminal takeover', () => {
  test('golden path 1: configure takeover command → takeover → return chat resume + notice → ACP chat regression', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1600, height: 900 });
    const { user, adminToken, fake, workspace } = await setupNativeTuiFixtures(page, {
      hostname: `e2e-ntui-takeover-${Date.now()}`,
    });
    const original = await fetchHarnessConfig(page, adminToken, 'opencode');
    const originalCompact = original?.compactCommand ?? '/compact';
    const originalTui = original?.tuiAttachCommand ?? [];

    try {
      // 1) 管理员在后台 UI 配置 opencode 原生终端接管命令并验证落库
      await upsertHarnessTuiAttach(page, adminToken, 'opencode', [], originalCompact);
      await adminLoginViaUI(page);
      await page.goto(`${ADMIN_WEB_URL}/harness-configs`);
      await expect(page.getByRole('heading', { name: 'Harness 配置' })).toBeVisible({ timeout: 15000 });

      const editor = page.getByTestId('tui-attach-editor-opencode');
      await expect(editor).toBeVisible({ timeout: 15000 });
      await editor.getByRole('button', { name: '添加命令项' }).click();
      await editor.getByLabel('OpenCode 原生终端接管命令 第 1 项').fill('fake-tui');
      await editor.getByRole('button', { name: '添加命令项' }).click();
      await editor.getByLabel('OpenCode 原生终端接管命令 第 2 项').fill('--resume={{acpSessionId}}');
      await page.getByLabel('保存 OpenCode').click();
      await expect(page.getByText('OpenCode 配置已保存')).toBeVisible({ timeout: 10000 });

      const savedConfig = await fetchHarnessConfig(page, adminToken, 'opencode');
      expect(savedConfig?.tuiAttachCommand).toEqual(['fake-tui', '--resume={{acpSessionId}}']);

      // 2) 创建空闲 ACP 会话（fake controller 提供 ptyFeatures.tuiAttach）
      const sessionId = await createNativeTuiSession(
        page,
        user.token,
        fake.controllerId,
        workspace.id,
        'opencode',
      );
      const summary = await waitForSessionSummary(
        page,
        user.token,
        sessionId,
        (session) => session.status === 'idling' && session.tuiAttachAvailable === true,
        'idle ACP session with tuiAttachAvailable',
      );
      expect(String(summary.externalSessionId ?? '').length).toBeGreaterThan(0);

      // 3) 前台会话页：点击接管按钮 → 终端接管视图 + Chat 锁定
      await loginViaUI(page, user.username);
      await page.goto(`/sessions/${sessionId}`);
      await expect(page.getByTestId('session-status-badge')).toHaveText('空闲', { timeout: 15000 });
      const takeoverButton = page.getByTestId('session-terminal-takeover');
      await expect(takeoverButton).toBeVisible({ timeout: 10000 });
      await expect(takeoverButton).not.toHaveAttribute('aria-disabled', 'true');
      await takeoverButton.click();

      const suspendCommand = await fake.waitForReceived('acp:suspend', (payload) => payload.sessionId === sessionId);
      expect(suspendCommand.sessionId).toBe(sessionId);

      await expect(page.getByTestId('terminal-takeover-view')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('terminal-takeover-banner')).toContainText('正在终端接管中');
      await expect(page.getByTestId('takeover-return-chat')).toContainText('返回 Chat');
      const takeoverTerminal = page
        .getByTestId('terminal-takeover-view')
        .getByTestId('interactive-terminal-panel');
      await expect(takeoverTerminal).toHaveAttribute('data-launch-mode', 'TUI_ATTACH', { timeout: 10000 });
      await expect(takeoverTerminal).toHaveAttribute('data-status', 'ready', { timeout: 10000 });

      // 浏览器不可读取/伪造 command；controller-api 从令牌 claims 内部透传解析后的 argv
      const ptyOpen = await fake.waitForReceived(
        'pty:open',
        (payload) => payload.sessionId === sessionId && payload.launchMode === 'TUI_ATTACH',
      );
      expect(ptyOpen.command).toEqual(['fake-tui', `--resume=${summary.externalSessionId}`]);
      expect(ptyOpen.attach).toBe(false);

      // Chat 写路径锁定：提示可见、发送按钮禁用、textarea 占位提示锁定态
      await expect(page.getByTestId('input-locked-notice')).toContainText(
        '终端接管中，返回 Chat 后可继续对话',
      );
      await expect(page.getByTestId('input-send')).toBeDisabled();
      await expect(page.getByTestId('input-box').locator('textarea')).toHaveAttribute(
        'placeholder',
        '终端接管中，返回 Chat 后可继续对话',
      );

      // 4) 返回 Chat：服务端 pty:close(TUI_ATTACH, ackIfMissing) → pty:exit 确认 → acp:resume → Notice
      await page.getByTestId('takeover-return-chat').click();
      const closeCommand = await fake.waitForReceived(
        'pty:close',
        (payload) => payload.ptyId === ptyOpen.ptyId && payload.launchMode === 'TUI_ATTACH',
      );
      expect(closeCommand.ackIfMissing).toBe(true);
      const resumeCommand = await fake.waitForReceived('acp:resume', (payload) => payload.sessionId === sessionId);
      expect(resumeCommand.externalSessionId).toBe(summary.externalSessionId);

      await expect(page.getByTestId('terminal-takeover-view')).toBeHidden({ timeout: 20000 });
      await expect(
        page.getByTestId('notice-card').filter({ hasText: '已结束终端接管' }),
      ).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('input-locked-notice')).toHaveCount(0);
      await expect(page.getByTestId('session-status-badge')).toHaveText('空闲', { timeout: 15000 });
      const textarea = page.getByTestId('input-box').locator('textarea');
      await expect(textarea).toBeEnabled();

      // 5) 普通 ACP 回归：恢复后的 Chat 发送仍可到达控制器并在消息流展示
      await textarea.fill('接管恢复后的 ACP 回归消息');
      await page.getByTestId('input-send').click();
      await expect(page.getByText('接管恢复后的 ACP 回归消息').first()).toBeVisible({ timeout: 10000 });
      const forwarded = await fake.waitForReceived(
        'acp:message',
        (payload) =>
          payload.sessionId === sessionId
          && String(payload.message?.content ?? '').includes('接管恢复后的 ACP 回归消息'),
      );
      expect(forwarded.message.type).toBe('text');
    } finally {
      await upsertHarnessTuiAttach(page, adminToken, 'opencode', originalTui, originalCompact).catch(() => undefined);
      fake.disconnect();
    }
  });
});
