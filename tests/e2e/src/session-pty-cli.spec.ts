import { test, expect } from '@playwright/test';
import { ADMIN_WEB_URL, adminLoginViaUI, gqlRequest, loginViaUI } from './helpers.js';
import {
  decodeBase64Utf8,
  deleteWorkloadByHarnessKey,
  listAdminCloudWorkloads,
  setupNativeTuiFixtures,
  waitForAcpCapability,
  waitForCliAttentionTodo,
  waitForSessionSummary,
} from './native-tui-helpers.js';

/**
 * 原生 TUI 双轨 L4 黄金路径 2（轨道 B：PTY_CLI Harness 托管与 Hook 状态）。
 *
 * 跨服务闭环：管理员在后台 UI 创建自定义 PTY_CLI Harness 工作负载 →
 * fake controller 收到 harness:specs 同步并出现在能力探测 → 前台新建会话选择该 Harness →
 * 全屏终端布局 + QuickPromptBar 发送文本+\r 到达 fake controller →
 * Hook cli:hook:status needs_attention 驱动状态徽章/待办 → Checkpoint 空态 / 应用预览保留。
 *
 * 涉及管理员全局工作负载定义，登记在 playwright.config.ts 的 SERIAL_SPECS。
 */
test.describe('Native TUI dual-track L4: session PTY_CLI', () => {
  test('golden path 2: admin PTY_CLI harness → new session terminal → quick prompt → hook attention → checkpoint/app preview', async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1600, height: 900 });
    const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const harnessKey = `e2e_cli_${suffix}`.slice(0, 32);
    const workloadName = `E2E PTY CLI ${suffix}`;
    const displayName = `E2E CLI ${suffix}`;
    const { user, adminToken, fake, workspace } = await setupNativeTuiFixtures(page, {
      hostname: `e2e-ntui-cli-${suffix}`,
    });
    let sessionId: string | null = null;

    try {
      // 1) 管理员后台 UI 创建自定义 PTY_CLI Harness 工作负载
      await adminLoginViaUI(page);
      await page.goto(`${ADMIN_WEB_URL}/cloud-workloads`);
      await expect(page.getByRole('heading', { name: '工作负载' })).toBeVisible({ timeout: 15000 });
      await page.getByRole('button', { name: '新建工作负载' }).click();

      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByRole('radio', { name: 'Harness', exact: true }).click();
      await dialog.locator('#workload-name').fill(workloadName);
      await dialog.locator('#workload-init-script').fill('echo ok');
      await dialog.locator('#workload-harness-key').fill(harnessKey);
      await dialog.locator('#workload-display-name').fill(displayName);
      await dialog.getByRole('radio', { name: '终端 CLI（PTY_CLI）' }).click();

      await expect(dialog.getByTestId('pty-cli-command-editor')).toBeVisible();
      await dialog.getByRole('button', { name: '添加命令行' }).click();
      await dialog.getByLabel('终端 CLI 启动命令 第 1 项').fill('fake-cli');
      await dialog.getByRole('button', { name: '添加命令行' }).click();
      await dialog.getByLabel('终端 CLI 启动命令 第 2 项').fill('--cwd={{cwd}}');
      await dialog.getByLabel('Hook 环境变量名').fill('MY_CLI_HOOK');
      await expect(dialog.getByRole('button', { name: '保存' })).toBeEnabled();
      await dialog.getByRole('button', { name: '保存' }).click();
      await expect(dialog).toBeHidden({ timeout: 15000 });
      await expect(page.getByRole('cell', { name: new RegExp(harnessKey) })).toBeVisible({ timeout: 15000 });

      // 校验后台表单落库字段
      let workload: Record<string, any> | undefined;
      await expect
        .poll(async () => {
          const rows = await listAdminCloudWorkloads(page, adminToken);
          workload = rows.find((item) => item.harnessKey === harnessKey);
          return workload?.protocolMode ?? null;
        }, { timeout: 15000 })
        .toBe('PTY_CLI');
      expect(workload?.ptyCliCommand).toEqual(['fake-cli', '--cwd={{cwd}}']);
      expect(workload?.hookEnvName).toBe('MY_CLI_HOOK');

      // fake controller 收到 agent-api 下发的动态规格同步（含新 PTY_CLI 项）
      const specsSync = await fake.waitForReceived(
        'harness:specs',
        (payload) =>
          Array.isArray(payload.specs)
          && payload.specs.some((spec: Record<string, unknown>) => spec.key === harnessKey && spec.protocolMode === 'PTY_CLI'),
        20000,
      );
      const synced = specsSync.specs.find((spec: Record<string, any>) => spec.key === harnessKey);
      expect(synced?.ptyCliCommand).toEqual(['fake-cli', '--cwd={{cwd}}']);
      expect(synced?.hookEnvName).toBe('MY_CLI_HOOK');

      // 能力探测按租户可见性投影协议形态/展示名/可用性
      const capability = await waitForAcpCapability(
        page,
        user.token,
        fake.controllerId,
        harnessKey,
        (item) => item.protocolMode === 'PTY_CLI' && item.available === true && item.displayName === displayName,
        25000,
      );
      expect(capability.type).toBe(harnessKey);

      // 2) 前台 UI 新建会话：选择该 PTY_CLI Harness + 控制器 + 工作目录
      await loginViaUI(page, user.username);
      await page.goto('/sessions');
      await page.locator('main').getByRole('button', { name: '新建会话' }).click();
      const newSessionDialog = page.getByRole('dialog', { name: '新建会话' });
      await expect(newSessionDialog).toBeVisible();
      await newSessionDialog.locator('#controller').selectOption({ index: 1 });
      await expect(page.getByText('检测 ACP 服务中...')).not.toBeVisible({ timeout: 15000 });

      const acpTrigger = newSessionDialog.locator('[role="combobox"]').first();
      await expect(acpTrigger).toBeVisible({ timeout: 15000 });
      await acpTrigger.click();
      const harnessOption = page.getByRole('option', { name: new RegExp(harnessKey) });
      await expect(harnessOption).toBeVisible({ timeout: 15000 });
      await harnessOption.click();

      await expect(newSessionDialog).toContainText(`${displayName} · 终端 CLI`);
      const createButton = newSessionDialog.getByRole('button', { name: '创建会话' });
      await expect(createButton).toBeEnabled({ timeout: 15000 });
      await createButton.click();
      await expect(page).toHaveURL(/\/sessions\/[a-f0-9]+/, { timeout: 15000 });
      sessionId = page.url().split('/sessions/')[1]!.split(/[?#]/)[0]!;

      const summary = await waitForSessionSummary(
        page,
        user.token,
        sessionId,
        (session) => session.status === 'idling' && session.protocolMode === 'PTY_CLI',
        'PTY_CLI session idling',
      );
      expect(summary.acpServerType).toBe(harnessKey);

      // 3) 全屏终端布局 + QuickPromptBar；cli:start 服务端下发受控 argv（无 shell）
      await expect(page.getByTestId('pty-cli-view')).toBeVisible({ timeout: 15000 });
      await expect(page.locator('[data-testid="message-list"]')).toHaveCount(0);
      const terminalPanel = page
        .getByTestId('pty-cli-view')
        .getByTestId('interactive-terminal-panel');
      await expect(terminalPanel).toHaveAttribute('data-launch-mode', 'PTY_CLI', { timeout: 15000 });
      await expect(terminalPanel).toHaveAttribute('data-status', 'ready', { timeout: 15000 });

      const cliStart = await fake.waitForReceived('cli:start', (payload) => payload.sessionId === sessionId);
      expect(cliStart.command).toEqual(['fake-cli', `--cwd=${workspace.path}`]);
      expect(cliStart.cwd).toBe(workspace.path);
      expect(cliStart.hookEnvName).toBe('MY_CLI_HOOK');
      expect(fake.received['acp:start']?.some((payload) => payload.sessionId === sessionId) ?? false).toBe(false);

      const ptyOpen = await fake.waitForReceived(
        'pty:open',
        (payload) => payload.sessionId === sessionId && payload.launchMode === 'PTY_CLI',
      );
      expect(ptyOpen.attach).toBe(true);
      expect(ptyOpen.command).toBeUndefined();
      const activePty = fake.activePtyForSession(sessionId);
      expect(activePty?.ptyId).toBe(ptyOpen.ptyId);

      const quickInput = page.getByTestId('quick-prompt-input');
      await expect(quickInput).toBeEnabled({ timeout: 10000 });
      await quickInput.fill('hello cli');
      await page.getByTestId('quick-prompt-send').click();
      await expect
        .poll(
          () => {
            const payloads = fake.received['pty:data'] ?? [];
            return (
              payloads
                .filter((payload) => payload.ptyId === ptyOpen.ptyId)
                .map((payload) => decodeBase64Utf8(String(payload.data ?? '')))
                .find((text) => text === 'hello cli\r') ?? null
            );
          },
          { timeout: 10000 },
        )
        .toBe('hello cli\r');

      // 4) Hook needs_attention → 状态徽章/摘要/待办
      fake.emitHookStatus({
        sessionId,
        ptyId: ptyOpen.ptyId,
        status: 'needs_attention',
        message: '请确认是否继续',
        seq: 1,
      });
      await expect(page.getByTestId('session-status-badge')).toHaveText('需要关注', { timeout: 10000 });
      await expect(page.getByTestId('session-status-badge')).toHaveAttribute('data-attention', 'true');
      await expect(page.getByTestId('session-cli-attention-message')).toContainText('请确认是否继续');

      const todo = await waitForCliAttentionTodo(page, user.token, sessionId, '请确认是否继续');
      expect(todo.type).toBe('cli_attention_request');
      expect(todo.priority).toBe('urgent');
      expect(todo.title).toBe('终端 CLI 需要关注');

      // 待办随 HOME_OVERVIEW 15s 轮询进入侧栏
      const todoBell = page.getByRole('button', { name: '待办事项' });
      await expect(todoBell).toBeVisible();
      await expect(todoBell.getByTestId('todo-unread-badge')).toBeVisible({ timeout: 25000 });
      await todoBell.click();
      await expect(page.getByRole('heading', { name: '待办事项' })).toBeVisible();
      await expect(page.getByText('终端 CLI 需要关注').first()).toBeVisible();
      await expect(page.getByText('请确认是否继续').first()).toBeVisible();
      await page.keyboard.press('Escape');

      // 5) Checkpoint 空态 / 应用预览入口保留（PTY_CLI 不提供普通终端/接管入口）
      await expect(page.getByTestId('session-terminal-takeover')).toHaveCount(0);
      await expect(page.getByTestId('session-terminal')).toHaveCount(0);

      await page.getByTestId('session-checkpoints').click();
      const checkpointEmpty = page.getByTestId('checkpoints-empty-state');
      await expect(checkpointEmpty).toBeVisible();
      await expect(checkpointEmpty).toContainText('终端 CLI 会话不支持自动轮次快照');
      await page.getByTestId('checkpoints-empty-close').click();
      await expect(checkpointEmpty).toBeHidden();

      await expect(page.getByTestId('session-app-preview')).toBeVisible();
      await page.getByTestId('session-app-preview').click();
      await expect(page.getByTestId('preview-pane')).toBeVisible({ timeout: 10000 });
      await expect(page.getByTestId('preview-app-tab')).toBeVisible({ timeout: 10000 });
    } finally {
      if (sessionId) {
        await gqlRequest(
          page,
          `mutation($id: ID!) { closeSession(id: $id) }`,
          { id: sessionId },
          user.token,
        ).catch(() => undefined);
      }
      await deleteWorkloadByHarnessKey(page, adminToken, harnessKey).catch(() => undefined);
      fake.disconnect();
    }
  });
});
