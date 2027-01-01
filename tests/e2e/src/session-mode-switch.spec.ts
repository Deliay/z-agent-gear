import { test, expect } from '@playwright/test';
import { registerUser, createControllerKey, registerController, loginViaUI, createSession, createWorkspace } from './helpers';

const statusBadge = () => '[data-testid="session-status-badge"]';

test.describe('Session Mode Switch', () => {

  test('should show model switcher with current model when acp start result includes availableModels', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect, socket } = await registerController(rawKey);

    socket.on('acp:start', (data: { requestId: string; sessionId: string }) => {
      setTimeout(() => {
        socket.emit('acp:start:result', {
          requestId: data.requestId,
          sessionId: data.sessionId,
          success: true,
          externalSessionId: `ext_model_${Date.now()}`,
          modes: [{ id: 'code', name: 'Code', description: 'Coding mode' }],
          currentModeId: 'code',
          availableModels: [{ id: 'gpt-4', name: 'GPT-4', provider: 'openai' }],
          currentModelId: 'gpt-4',
        });
      }, 300);
    });

    await loginViaUI(page, username);
    const ws = await createWorkspace(page, controllerId, '/tmp/e2e-model-switcher', token);
    const sessionId = await createSession(page, controllerId, token, ws.id);
    await page.goto(`/sessions/${sessionId}`);

    await expect(page.locator(statusBadge())).toHaveText('空闲', { timeout: 10000 });

    // 默认折叠：先聚焦/点击输入框展开完整编辑区再断言模型切换器
    await page.locator('textarea').click();
    await expect(page.getByTestId('input-box')).toHaveAttribute('data-presentation', 'expanded');
    await expect(page.getByRole('button', { name: 'GPT-4' })).toBeVisible();

    disconnect();
  });

  test('should show mode switcher disabled while session is connecting', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect, socket } = await registerController(rawKey);

    socket.on('acp:start', (data: { requestId: string; sessionId: string }) => {
      // Don't respond immediately — keep session in connecting state
    });

    await loginViaUI(page, username);
    const ws = await createWorkspace(page, controllerId, '/tmp/e2e-connecting-switch', token);
    const sessionId = await createSession(page, controllerId, token, ws.id);
    await page.goto(`/sessions/${sessionId}`);

    // 默认折叠语义演进（#922）：connecting 属非只读禁用态，固定折叠不可展开，
    // 隐藏底栏/模式按钮不可见也不可访问；不再展示禁用态模式按钮
    const textarea = page.locator('textarea');
    const inputBox = page.getByTestId('input-box');
    await expect(textarea).toBeVisible({ timeout: 5000 });
    await expect(inputBox).toHaveAttribute('data-presentation', 'collapsed');
    await expect(textarea).toBeDisabled();
    await expect(textarea).toHaveAttribute('placeholder', '会话未激活，暂不可发送');
    await textarea.focus().catch(() => {});
    await textarea.click({ force: true }).catch(() => {});
    await expect(inputBox).toHaveAttribute('data-presentation', 'collapsed');

    // 折叠底栏虽保留挂载（grid-rows-[0fr]/overflow-hidden），但 aria-hidden/inert 将其移出可访问树；
    // 使用 role 查询（排除 aria-hidden 子树）而非 CSS 可见性判断，避免 Playwright 仍按布局盒判定 visible
    const footer = page.getByTestId('input-island-footer');
    await expect(footer).toHaveAttribute('aria-hidden', 'true');
    await expect(footer).toHaveAttribute('inert', '');
    await expect(page.getByRole('button', { name: /模式/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /发送/ })).toHaveCount(0);
    await expect(page.locator('button[title="暂无可用模式"]')).toHaveCount(1);

    disconnect();
  });

  test('should show mode switcher enabled after resume to idling', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect, socket } = await registerController(rawKey);

    socket.on('acp:start', (data: { requestId: string; sessionId: string }) => {
      setTimeout(() => {
        socket.emit('acp:start:result', {
          requestId: data.requestId,
          sessionId: data.sessionId,
          success: true,
          externalSessionId: `ext_idling_enabled_${Date.now()}`,
          modes: [{ id: 'code', name: 'Code', description: 'Coding mode' }],
          currentModeId: 'code',
        });
      }, 300);
    });

    await loginViaUI(page, username);
    const ws = await createWorkspace(page, controllerId, '/tmp/e2e-idling-switch', token);
    const sessionId = await createSession(page, controllerId, token, ws.id);
    await page.goto(`/sessions/${sessionId}`);

    await expect(page.locator(statusBadge())).toHaveText('空闲', { timeout: 10000 });

    await page.getByTestId('session-header-desktop-more').click();
    await page.getByTestId('session-header-close').click();
    await expect(page.locator(statusBadge())).toHaveText('已结束', { timeout: 5000 });

    const resumePromise = new Promise<void>((resolve) => {
      socket.on('acp:resume', (data: { requestId: string; sessionId: string }) => {
        setTimeout(() => {
          socket.emit('acp:resume:result', {
            requestId: data.requestId,
            sessionId: data.sessionId,
            success: true,
            modes: [{ id: 'code', name: 'Code', description: 'Coding mode' }],
            currentModeId: 'code',
          });
          resolve();
        }, 300);
      });
    });

    await page.getByRole('button', { name: '继续' }).click();
    await expect(page.getByRole('button', { name: '继续中...' })).toBeVisible({ timeout: 3000 });
    await resumePromise;
    await expect(page.locator(statusBadge())).toHaveText('空闲', { timeout: 10000 });

    await page.locator('textarea').click();
    await expect(page.getByTestId('input-box')).toHaveAttribute('data-presentation', 'expanded');
    const modeBtn = page.locator('button[title="切换模式"]');
    await expect(modeBtn).toBeVisible();
    await expect(modeBtn).toBeEnabled();

    disconnect();
  });

  test('should open mode select dialog showing available modes', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect, socket } = await registerController(rawKey);

    socket.on('acp:start', (data: { requestId: string; sessionId: string }) => {
      setTimeout(() => {
        socket.emit('acp:start:result', {
          requestId: data.requestId,
          sessionId: data.sessionId,
          success: true,
          externalSessionId: `ext_dialog_${Date.now()}`,
          modes: [
            { id: 'code', name: 'Code', description: 'Coding mode' },
            { id: 'architect', name: 'Architect', description: 'Architecture mode' },
          ],
          currentModeId: 'code',
        });
      }, 300);
    });

    await loginViaUI(page, username);
    const ws = await createWorkspace(page, controllerId, '/tmp/e2e-mode-dialog', token);
    const sessionId = await createSession(page, controllerId, token, ws.id);
    await page.goto(`/sessions/${sessionId}`);

    await expect(page.locator(statusBadge())).toHaveText('空闲', { timeout: 10000 });

    await page.getByTestId('session-header-desktop-more').click();
    await page.getByTestId('session-header-close').click();
    await expect(page.locator(statusBadge())).toHaveText('已结束', { timeout: 5000 });

    const resumePromise = new Promise<void>((resolve) => {
      socket.on('acp:resume', (data: { requestId: string; sessionId: string }) => {
        setTimeout(() => {
          socket.emit('acp:resume:result', {
            requestId: data.requestId,
            sessionId: data.sessionId,
            success: true,
            modes: [
              { id: 'code', name: 'Code', description: 'Coding mode' },
              { id: 'architect', name: 'Architect', description: 'Architecture mode' },
            ],
            currentModeId: 'code',
          });
          resolve();
        }, 300);
      });
    });

    await page.getByRole('button', { name: '继续' }).click();
    await expect(page.getByRole('button', { name: '继续中...' })).toBeVisible({ timeout: 3000 });
    await resumePromise;
    await expect(page.locator(statusBadge())).toHaveText('空闲', { timeout: 10000 });

    await page.locator('textarea').click();
    await expect(page.getByTestId('input-box')).toHaveAttribute('data-presentation', 'expanded');
    const modeBtn = page.locator('button[title="切换模式"]');
    await modeBtn.click();

    await expect(page.getByRole('heading', { name: '切换模式' })).toBeVisible();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Architect', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Architecture mode')).toBeVisible();
    await expect(dialog.getByText('Code', { exact: true })).toBeVisible();
    await expect(dialog.getByText('Coding mode')).toBeVisible();

    await page.getByRole('button', { name: '取消' }).first().click();
    await expect(page.getByRole('heading', { name: '切换模式' })).not.toBeVisible();

    disconnect();
  });

  test('should switch mode via dialog and close on selection', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect, socket } = await registerController(rawKey);

    socket.on('acp:start', (data: { requestId: string; sessionId: string }) => {
      setTimeout(() => {
        socket.emit('acp:start:result', {
          requestId: data.requestId,
          sessionId: data.sessionId,
          success: true,
          externalSessionId: `ext_select_${Date.now()}`,
          modes: [
            { id: 'code', name: 'Code', description: 'Coding mode' },
            { id: 'architect', name: 'Architect', description: 'Architecture mode' },
          ],
          currentModeId: 'code',
        });
      }, 300);
    });

    await loginViaUI(page, username);
    const ws = await createWorkspace(page, controllerId, '/tmp/e2e-mode-select', token);
    const sessionId = await createSession(page, controllerId, token, ws.id);
    await page.goto(`/sessions/${sessionId}`);

    await expect(page.locator(statusBadge())).toHaveText('空闲', { timeout: 10000 });

    await page.getByTestId('session-header-desktop-more').click();
    await page.getByTestId('session-header-close').click();
    await expect(page.locator(statusBadge())).toHaveText('已结束', { timeout: 5000 });

    const resumePromise = new Promise<void>((resolve) => {
      socket.on('acp:resume', (data: { requestId: string; sessionId: string }) => {
        setTimeout(() => {
          socket.emit('acp:resume:result', {
            requestId: data.requestId,
            sessionId: data.sessionId,
            success: true,
            modes: [
              { id: 'code', name: 'Code', description: 'Coding mode' },
              { id: 'architect', name: 'Architect', description: 'Architecture mode' },
            ],
            currentModeId: 'code',
          });
          resolve();
        }, 300);
      });
    });

    await page.getByRole('button', { name: '继续' }).click();
    await expect(page.getByRole('button', { name: '继续中...' })).toBeVisible({ timeout: 3000 });
    await resumePromise;
    await expect(page.locator(statusBadge())).toHaveText('空闲', { timeout: 10000 });

    let setModeRequestId: string | null = null;
    const setModePromise = new Promise<void>((resolve) => {
      socket.on('acp:set-mode', (data: { requestId: string; sessionId: string; modeId: string }) => {
        setModeRequestId = data.requestId;
        socket.emit('acp:set-mode:result', {
          requestId: data.requestId,
          sessionId: data.sessionId,
          modeId: data.modeId,
          success: true,
        });
        resolve();
      });
    });

    await page.locator('textarea').click();
    await expect(page.getByTestId('input-box')).toHaveAttribute('data-presentation', 'expanded');
    const modeBtn = page.locator('button[title="切换模式"]');
    await modeBtn.click();

    await expect(page.getByRole('heading', { name: '切换模式' })).toBeVisible();

    await page.getByText('Architect', { exact: true }).click();
    await page.getByRole('button', { name: '确认' }).click();

    await setModePromise;

    await expect(page.getByRole('heading', { name: '切换模式' })).not.toBeVisible({ timeout: 5000 });

    disconnect();
  });
});
