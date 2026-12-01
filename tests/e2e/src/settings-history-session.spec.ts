import { test, expect } from '@playwright/test';
import { io as SocketIOClient } from 'socket.io-client';
import { registerUser } from './helpers';

const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:4001';

async function gqlRequest(page: import('@playwright/test').Page, query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return page.request.post(API_URL, { headers, data: { query, variables } });
}

async function createControllerKey(page: import('@playwright/test').Page, token: string): Promise<{ rawKey: string }> {
  const res = await gqlRequest(page, `
    mutation CreateKey($input: CreateKeyInput!) {
      createControllerKey(input: $input) { rawKey key { id } }
    }
  `, { input: { name: `e2e-hs-key-${Date.now()}`, type: 'local' } }, token);
  const body = await res.json();
  return { rawKey: body.data.createControllerKey.rawKey };
}

function registerController(rawKey: string): Promise<{ controllerId: string; disconnect: () => void }> {
  return new Promise((resolve, reject) => {
    const client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'], reconnection: false, forceNew: true,
    });
    const timer = setTimeout(() => { client.disconnect(); reject(new Error('Timeout registering controller')); }, 10000);

    client.on("git:worktree:list", (data: { requestId: string }) => {
      client.emit("git:worktree:list:result", { requestId: data.requestId, success: true, worktrees: [] });
    });

    client.on('acp:check', (data: { requestId: string }) => {
      client.emit('acp:check:result', {
        requestId: data.requestId,
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
      });
    });

    client.on('acp:list-sessions', (data: { requestId: string; cwd: string }) => {
      client.emit('acp:list-sessions:result', {
        requestId: data.requestId,
        success: true,
        sessions: [
          { sessionId: 'e2e_sess_1', title: 'E2E Test Session 1', cwd: data.cwd, updatedAt: new Date().toISOString() },
          { sessionId: 'e2e_sess_2', title: null, cwd: data.cwd, updatedAt: null },
        ],
      });
    });

    client.on('acp:load-session', (data: { requestId: string; sessionId: string; cwd: string }) => {
      client.emit('acp:load-session:result', {
        requestId: data.requestId,
        success: true,
        sessionId: data.sessionId,
        title: `History - ${data.sessionId}`,
        messages: [
          { direction: 'input', type: 'text', content: JSON.stringify({ text: 'Hello from history' }) },
          { direction: 'output', type: 'text', content: JSON.stringify({ text: 'Hi back' }) },
        ],
      });
    });

    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve({ controllerId: data.controllerId, disconnect: () => client.disconnect() });
    });
    client.once('error', (data: { code: string; message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Register failed: ${data.message}`));
    });
    client.emit('register', { key: rawKey, hostname: `e2e-hs-host-${Date.now()}`, version: '2.0.0' });
  });
}

async function loginViaUI(page: import('@playwright/test').Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'testpass123');
  await page.click('button[type="submit"]');
  await expect(page.locator('nav[aria-label="侧边栏导航"]')).toBeVisible({ timeout: 10000 });
}

async function createWorkspace(page: import('@playwright/test').Page, controllerId: string, path: string, token: string) {
  const res = await gqlRequest(page, `
    mutation CreateWorkspace($input: CreateWorkspaceInput!) {
      createWorkspace(input: $input) { id name path }
    }
  `, { input: { controllerId, path } }, token);
  const body = await res.json();
  return body.data.createWorkspace;
}

function registerControllerWithMultiAcp(rawKey: string): Promise<{ controllerId: string; disconnect: () => void }> {
  return new Promise((resolve, reject) => {
    const client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'], reconnection: false, forceNew: true,
    });
    const timer = setTimeout(() => { client.disconnect(); reject(new Error('Timeout registering controller')); }, 10000);

    client.on("git:worktree:list", (data: { requestId: string }) => {
      client.emit("git:worktree:list:result", { requestId: data.requestId, success: true, worktrees: [] });
    });

    client.on('acp:check', (data: { requestId: string }) => {
      client.emit('acp:check:result', {
        requestId: data.requestId,
        servers: [
          { type: 'opencode', available: true, version: '1.0.0' },
          { type: 'github_copilot', available: true, version: '1.0.0' },
          { type: 'claude_code', available: true, version: '1.0.0' },
          { type: 'gemini_cli', available: true, version: '1.0.0' },
          { type: 'codex', available: true, version: '1.0.0' },
        ],
      });
    });

    client.on('acp:list-sessions', (data: { requestId: string; cwd: string }) => {
      client.emit('acp:list-sessions:result', {
        requestId: data.requestId,
        success: true,
        sessions: [
          { sessionId: 'e2e_sess_1', title: 'E2E Test Session 1', cwd: data.cwd, updatedAt: new Date().toISOString() },
          { sessionId: 'e2e_sess_2', title: null, cwd: data.cwd, updatedAt: null },
        ],
      });
    });

    client.on('acp:load-session', (data: { requestId: string; sessionId: string; cwd: string }) => {
      client.emit('acp:load-session:result', {
        requestId: data.requestId,
        success: true,
        sessionId: data.sessionId,
        title: `History - ${data.sessionId}`,
        messages: [
          { direction: 'input', type: 'text', content: JSON.stringify({ text: 'Hello from history' }) },
          { direction: 'output', type: 'text', content: JSON.stringify({ text: 'Hi back' }) },
        ],
      });
    });

    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve({ controllerId: data.controllerId, disconnect: () => client.disconnect() });
    });
    client.once('error', (data: { code: string; message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Register failed: ${data.message}`));
    });
    client.emit('register', { key: rawKey, hostname: `e2e-hs-multi-acp-host-${Date.now()}`, version: '2.0.0' });
  });
}

async function goToConfigPage(page: import('@playwright/test').Page) {
  // v2 设置 7 分类主从视图：先进入「控制器与云电脑」分类再点「配置」
  await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
  await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
  await page.locator('#controller-section').getByRole('button', { name: '配置' }).first().click();
  await expect(page).toHaveURL(/settings\?controllerId=/);
}

test.describe('Settings History Session E2E', () => {

  test('should show history session button for enabled workspace with online controller', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerController(rawKey);
    await createWorkspace(page, controllerId, '/home/user/project', token);

    await loginViaUI(page, username);
    await page.goto('/settings?category=controllers');
    await goToConfigPage(page);

    const wsButton = page.getByRole('button', { name: '历史会话' });
    await expect(wsButton).toBeVisible({ timeout: 5000 });
    await expect(wsButton).not.toBeDisabled();

    disconnect();
  });

  test('should list history sessions from controller and show import button', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerController(rawKey);
    const ws = await createWorkspace(page, controllerId, '/home/user/project', token);

    await loginViaUI(page, username);
    await page.goto('/settings?category=controllers');
    await goToConfigPage(page);

    await page.getByRole('button', { name: '历史会话' }).click();

    await expect(page.getByRole('heading', { name: /历史会话/ })).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('E2E Test Session 1')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('2 个可导入的会话')).toBeVisible();
    await expect(page.getByRole('button', { name: /导入已选/ })).toBeVisible();

    disconnect();
  });

  test('should select all sessions and import successfully', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerController(rawKey);
    const ws = await createWorkspace(page, controllerId, '/home/user/project', token);

    await loginViaUI(page, username);
    await page.goto('/settings?category=controllers');
    await goToConfigPage(page);

    await page.getByRole('button', { name: '历史会话' }).click();
    await expect(page.getByText('2 个可导入的会话')).toBeVisible({ timeout: 15000 });

    await page.getByRole('button', { name: '全选' }).click();
    await expect(page.getByRole('button', { name: '导入已选 (2)' })).toBeVisible();

    await page.getByRole('button', { name: '导入已选 (2)' }).click();

    await expect(page.getByText('成功导入 2 个会话')).toBeVisible({ timeout: 30000 });
    await expect(page.getByText('已导入 2/2')).toBeVisible();

    await page.getByRole('button', { name: '完成' }).click();
    await expect(page.getByRole('heading', { name: /历史会话/ })).not.toBeVisible();

    disconnect();
  });

  test('should show ACP Server selector in history session dialog when multiple servers available', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerControllerWithMultiAcp(rawKey);
    await createWorkspace(page, controllerId, '/home/user/project', token);

    await loginViaUI(page, username);
    await page.goto('/settings?category=controllers');
    await goToConfigPage(page);

    await page.getByRole('button', { name: '历史会话' }).click();
    await expect(page.getByRole('heading', { name: /历史会话/ })).toBeVisible({ timeout: 15000 });

    await expect(page.getByText('ACP 服务：')).toBeVisible({ timeout: 10000 });
    const acpSelect = page.locator('select').first();
    await expect(acpSelect).toBeVisible();
    await expect(acpSelect).toHaveValue('opencode');

    disconnect();
  });

  test('should show empty state when no history sessions available', async ({ page }) => {
    const { token, username } = await registerUser(page);

    const emptyKeyRes = await gqlRequest(page, `
      mutation CreateKey($input: CreateKeyInput!) {
        createControllerKey(input: $input) { rawKey key { id } }
      }
    `, { input: { name: `e2e-empty-key-${Date.now()}`, type: 'local' } }, token);
    const emptyKeyBody = await emptyKeyRes.json();
    const emptyRawKey = emptyKeyBody.data.createControllerKey.rawKey;

    const client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'], reconnection: false, forceNew: true,
    });
    const controllerId = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => { client.disconnect(); reject(new Error('Timeout')); }, 10000);
      client.on('acp:list-sessions', (data: { requestId: string }) => {
        client.emit('acp:list-sessions:result', { requestId: data.requestId, success: true, sessions: [] });
      });
      client.once('registered', (data: { controllerId: string }) => { clearTimeout(timer); resolve(data.controllerId); });
      client.once('error', (data) => { clearTimeout(timer); client.disconnect(); reject(new Error(data.message)); });
      client.emit('register', { key: emptyRawKey, hostname: `e2e-empty-host-${Date.now()}`, version: '2.0.0' });
    });
    const ws2 = await createWorkspace(page, controllerId, '/home/user/empty', token);

    await loginViaUI(page, username);
    await page.goto('/settings?category=controllers');
    await goToConfigPage(page);

    await page.getByRole('button', { name: '历史会话' }).click();

    await expect(page.getByText('该工作目录下没有未导入的历史会话')).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: '关闭' }).first()).toBeVisible();

    client.disconnect();
  });

  test('E2E-ACPB4 历史会话分页：nextCursor 续拉且末页收敛', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);

    const client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'], reconnection: false, forceNew: true,
    });
    const controllerId = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => { client.disconnect(); reject(new Error('Timeout')); }, 10000);
      client.on('acp:list-sessions', (data: { requestId: string; cwd: string; cursor?: string }) => {
        const isSecond = data.cursor === 'page-2';
        client.emit('acp:list-sessions:result', {
          requestId: data.requestId,
          success: true,
          sessions: isSecond
            ? [{ sessionId: 'e2e_sess_3', title: 'E2E Test Session 3', cwd: data.cwd, updatedAt: null }]
            : [
              { sessionId: 'e2e_sess_1', title: 'E2E Test Session 1', cwd: data.cwd, updatedAt: new Date().toISOString() },
              { sessionId: 'e2e_sess_2', title: 'E2E Test Session 2', cwd: data.cwd, updatedAt: null },
            ],
          ...(isSecond ? {} : { nextCursor: 'page-2' }),
        });
      });
      client.once('registered', (data: { controllerId: string }) => { clearTimeout(timer); resolve(data.controllerId); });
      client.once('error', (data: { message: string }) => { clearTimeout(timer); client.disconnect(); reject(new Error(data.message)); });
      client.emit('register', { key: rawKey, hostname: `e2e-acpb-page-host-${Date.now()}`, version: '2.0.0' });
    });
    await createWorkspace(page, controllerId, '/home/user/acpb-page', token);

    await loginViaUI(page, username);
    await page.goto('/settings?category=controllers');
    await goToConfigPage(page);

    await page.getByRole('button', { name: '历史会话' }).click();
    await expect(page.getByText('2 个可导入的会话')).toBeVisible({ timeout: 15000 });

    await page.getByTestId('history-load-more').click();
    await expect(page.getByText('E2E Test Session 3')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('3 个可导入的会话')).toBeVisible();
    await expect(page.getByTestId('history-load-more')).not.toBeVisible();

    client.disconnect();
  });
});
