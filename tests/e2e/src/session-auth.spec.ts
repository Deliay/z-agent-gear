import { test, expect } from '@playwright/test';
import { io as SocketIOClient, type Socket } from 'socket.io-client';
import { registerUser } from './helpers';

/**
 * ACP Auth 认证交互 E2E（E2E-ACPAUTH1~3，#628）。
 *
 * fake controller 驱动 `acp:auth:required` / `acp:authenticate:result` / `acp:logout:result`，
 * 真实 ACP 认证（终端登录 / 第三方授权）不可自动化，协议字节流由本套件覆盖。
 */
const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:4001';

const ENV_METHODS = [
  { id: 'env', kind: 'env_var', name: '环境变量', description: '填写 API Key 完成认证' },
  { id: 'terminal', kind: 'terminal', name: '终端登录', description: '在终端执行 demo login' },
  {
    id: 'oauth',
    kind: 'agent',
    name: '第三方授权',
    description: '在浏览器完成授权',
    url: 'https://example.com/authorize',
  },
];

function gqlRequest(
  page: import('@playwright/test').Page,
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return page.request.post(API_URL, { headers, data: { query, variables } });
}

interface AuthRequest {
  requestId: string;
  sessionId: string;
  methodId?: string;
  input?: unknown;
}

interface AuthOutcome {
  success: boolean;
  error?: string;
}

interface FakeController {
  controllerId: string;
  socket: Socket;
  disconnect: () => void;
  authRequests: AuthRequest[];
  authOutcome: AuthOutcome;
  logoutOutcome: AuthOutcome;
}

function registerController(rawKey: string, options: { authOnStart?: boolean } = {}): Promise<FakeController> {
  return new Promise((resolve, reject) => {
    const client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    const timer = setTimeout(() => {
      client.disconnect();
      reject(new Error('Timeout registering fake controller'));
    }, 10000);

    const authRequests: AuthRequest[] = [];
    const authOutcome: AuthOutcome = { success: true };
    const logoutOutcome: AuthOutcome = { success: true };

    client.on('acp:check', (data: { requestId: string }) => {
      client.emit('acp:check:result', {
        requestId: data.requestId,
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
      });
    });

    client.on('acp:probe-options', (data: { requestId: string; serverType?: string }) => {
      client.emit('acp:probe-options:result', {
        requestId: data.requestId,
        serverType: data.serverType ?? 'opencode',
        success: true,
        modes: [],
        models: [],
      });
    });

    client.on('git:worktree:list', (data: { requestId: string }) => {
      client.emit('git:worktree:list:result', { requestId: data.requestId, success: true, worktrees: [] });
    });

    client.on('acp:start', (data: { requestId: string; sessionId: string }) => {
      client.emit('acp:start:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: true,
        externalSessionId: `ext_${data.sessionId}`,
        ...(options.authOnStart ? { authMethods: ENV_METHODS } : {}),
      });
      if (options.authOnStart) {
        client.emit('acp:auth:required', { sessionId: data.sessionId, authMethods: ENV_METHODS });
      }
    });

    client.on('acp:authenticate', (data: AuthRequest) => {
      authRequests.push(data);
      client.emit('acp:authenticate:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: authOutcome.success,
        ...(authOutcome.error ? { error: authOutcome.error } : {}),
      });
    });

    client.on('acp:logout', (data: AuthRequest) => {
      authRequests.push(data);
      client.emit('acp:logout:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: logoutOutcome.success,
        ...(logoutOutcome.error ? { error: logoutOutcome.error } : {}),
      });
    });

    client.on('acp:stop', (data: { sessionId: string; ackRequired?: boolean }) => {
      if (data.ackRequired) {
        client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'test_cleanup', killed: true });
      }
    });

    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve({
        controllerId: data.controllerId,
        socket: client,
        disconnect: () => client.disconnect(),
        authRequests,
        authOutcome,
        logoutOutcome,
      });
    });
    client.once('error', (data: { message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Failed to register: ${data.message}`));
    });
    client.emit('register', { key: rawKey, hostname: 'e2e-acpauth-host', version: '2.25.0' });
  });
}

async function loginViaUI(page: import('@playwright/test').Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'testpass123');
  await page.click('button[type="submit"]');
  await page.locator('nav[aria-label="侧边栏导航"]').waitFor({ timeout: 10000 });
}

async function setupSession(
  page: import('@playwright/test').Page,
  options: { authOnStart?: boolean } = {},
): Promise<{ token: string; username: string; sessionId: string; controller: FakeController }> {
  const { token, username } = await registerUser(page);
  const keyRes = await gqlRequest(page, `
    mutation CreateKey($input: CreateKeyInput!) {
      createControllerKey(input: $input) { rawKey }
    }
  `, { input: { name: `e2e-acpauth-${Date.now()}`, type: 'local' } }, token);
  const rawKey = (await keyRes.json()).data.createControllerKey.rawKey as string;
  const controller = await registerController(rawKey, options);

  const wsRes = await gqlRequest(page, `
    mutation CreateWorkspace($input: CreateWorkspaceInput!) {
      createWorkspace(input: $input) { id }
    }
  `, { input: { controllerId: controller.controllerId, path: `/tmp/e2e-acpauth-${Date.now()}` } }, token);
  const workspaceId = (await wsRes.json()).data.createWorkspace.id as string;

  const sessionRes = await gqlRequest(page, `
    mutation CreateSession($input: CreateSessionInput!) {
      createSession(input: $input) { session { id } }
    }
  `, { input: { controllerId: controller.controllerId, acpServerType: 'opencode', workspaceId } }, token);
  const sessionId = (await sessionRes.json()).data.createSession.session.id as string;

  await loginViaUI(page, username);
  return { token, username, sessionId, controller };
}

test.describe('ACP Auth E2E', () => {
  test.setTimeout(60000);

  test('E2E-ACPAUTH1: 未登录徽标实时出现（无刷新、不自动弹出）→ 悬停弹出 → 按 kind 完成认证 → 浮层收起', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const { sessionId, controller } = await setupSession(page);
    try {
      await page.goto(`/sessions/${sessionId}`);
      await expect(page.getByTestId('session-header')).toBeVisible({ timeout: 15000 });
      const badge = page.getByTestId('session-auth-status-badge');
      const card = page.getByTestId('session-auth-card');
      await expect(card).toHaveCount(0);

      // SSE 实时出现：不刷新页面，只翻徽标，不自动弹出提示框
      controller.socket.emit('acp:auth:required', { sessionId, authMethods: ENV_METHODS });
      await expect(badge).toHaveText('未登录', { timeout: 15000 });
      await expect(card).toHaveCount(0);

      // 悬停「未登录」徽标弹出浮层
      await badge.hover();
      await expect(card).toBeVisible({ timeout: 15000 });

      // 三形态渲染
      await expect(page.getByTestId('session-auth-method-env')).toHaveAttribute('data-kind', 'env_var');
      await expect(page.getByTestId('session-auth-input-env')).toHaveAttribute('type', 'password');
      await expect(page.getByTestId('session-auth-method-terminal')).toHaveAttribute('data-kind', 'terminal');
      await expect(page.getByTestId('session-auth-method-oauth')).toHaveAttribute('data-kind', 'agent');
      await expect(page.getByTestId('session-auth-link-oauth')).toHaveAttribute(
        'href',
        'https://example.com/authorize',
      );

      // 填写信息类完成认证
      await page.getByTestId('session-auth-input-env').fill('sk-e2e-secret');
      await page.getByTestId('session-auth-submit-env').click();

      await expect(badge).toHaveText('已认证', { timeout: 15000 });
      await expect(card).toHaveCount(0, { timeout: 15000 });

      // 下发口径：requestId / methodId / input（凭据仅内存透传）
      await expect
        .poll(() => controller.authRequests.find((entry) => entry.methodId === 'env'))
        .toMatchObject({ sessionId, input: { value: 'sk-e2e-secret' } });
    } finally {
      controller.disconnect();
    }
  });

  test('E2E-ACPAUTH2: 登出闭环（入口 → 二次确认 → 成功）→ 回「未登录」不自动弹出 → 悬停重现', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const { sessionId, controller } = await setupSession(page, { authOnStart: true });
    try {
      await page.goto(`/sessions/${sessionId}`);
      const badge = page.getByTestId('session-auth-status-badge');
      const card = page.getByTestId('session-auth-card');
      await expect(badge).toHaveText('未登录', { timeout: 15000 });
      await expect(card).toHaveCount(0);

      await badge.hover();
      await expect(card).toBeVisible({ timeout: 15000 });
      await page.getByTestId('session-auth-input-env').fill('sk-e2e-secret');
      await page.getByTestId('session-auth-submit-env').click();
      await expect(badge).toHaveText('已认证', { timeout: 15000 });
      await expect(card).toHaveCount(0, { timeout: 15000 });

      // 登出入口仅在 authMethods 非空时展示（桌面端收纳在「更多操作」菜单）
      await page.getByTestId('session-header-desktop-more').click();
      await page.getByTestId('session-header-logout').click();
      await expect(page.getByRole('dialog')).toContainText('登出当前认证？');
      await page.getByRole('button', { name: '确认登出' }).click();

      await expect(page.getByText('已登出')).toBeVisible({ timeout: 15000 });
      await expect(badge).toHaveText('未登录', { timeout: 15000 });
      await expect(card).toHaveCount(0, { timeout: 15000 });

      await badge.hover();
      await expect(card).toBeVisible({ timeout: 15000 });
      await expect.poll(() => controller.authRequests.length).toBeGreaterThan(0);
    } finally {
      controller.disconnect();
    }
  });

  test('E2E-ACPAUTH3: 无需认证会话零新增展示（无徽标、无提示框、无登出入口）', async ({ page }) => {
    const { sessionId, controller } = await setupSession(page);
    try {
      await page.goto(`/sessions/${sessionId}`);
      await expect(page.getByTestId('session-header')).toBeVisible({ timeout: 15000 });

      await expect(page.getByTestId('session-auth-status-badge')).toHaveCount(0);
      await expect(page.getByTestId('session-auth-card')).toHaveCount(0);
      await expect(page.getByTestId('session-header-logout')).toHaveCount(0);
    } finally {
      controller.disconnect();
    }
  });
});

test.describe('ACP Auth 触屏交互（E2E-HAO1）', () => {
  test.use({ hasTouch: true });
  test.setTimeout(60000);

  test('E2E-HAO1: 不自动弹出；点按弹出→再次点按收起→点按外部收起', async ({ page }) => {
    const { sessionId, controller } = await setupSession(page, { authOnStart: true });
    try {
      await page.goto(`/sessions/${sessionId}`);
      const badge = page.getByTestId('session-auth-status-badge');
      const card = page.getByTestId('session-auth-card');
      await expect(badge).toHaveText('未登录', { timeout: 15000 });
      await expect(card).toHaveCount(0);

      await badge.tap();
      await expect(card).toBeVisible({ timeout: 15000 });

      await badge.tap();
      await expect(card).toHaveCount(0, { timeout: 15000 });

      await badge.tap();
      await expect(card).toBeVisible({ timeout: 15000 });

      await page.getByTestId('session-title').tap();
      await expect(card).toHaveCount(0, { timeout: 15000 });
    } finally {
      controller.disconnect();
    }
  });
});

test.describe('ACP Auth 键盘交互（E2E-HAO2）', () => {
  test.setTimeout(60000);

  test('E2E-HAO2: 键盘聚焦弹出→Tab 进入首个控件→失败可见→Esc 回焦→重试成功', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const { sessionId, controller } = await setupSession(page, { authOnStart: true });
    try {
      await page.goto(`/sessions/${sessionId}`);
      const badge = page.getByTestId('session-auth-status-badge');
      const card = page.getByTestId('session-auth-card');
      await expect(badge).toHaveText('未登录', { timeout: 15000 });
      await expect(card).toHaveCount(0);

      // 键盘聚焦等同悬停；Tab 进入浮层首个控件
      await badge.focus();
      await expect(card).toBeVisible({ timeout: 15000 });
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('session-auth-input-env')).toBeFocused();

      controller.authOutcome.success = false;
      controller.authOutcome.error = 'bad credentials';
      await page.getByTestId('session-auth-input-env').fill('wrong-secret');
      await page.getByTestId('session-auth-submit-env').click();
      await expect(page.getByTestId('session-auth-error')).toHaveText('bad credentials', { timeout: 15000 });

      await page.keyboard.press('Escape');
      await expect(card).toHaveCount(0, { timeout: 15000 });
      await expect(badge).toBeFocused();

      // 重开仍可见失败原因；重试成功后徽标翻「已认证」并收起
      controller.authOutcome.success = true;
      controller.authOutcome.error = undefined;
      await badge.hover();
      await expect(card).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('session-auth-error')).toHaveText('bad credentials');
      await page.getByTestId('session-auth-input-env').fill('sk-e2e-secret');
      await page.getByTestId('session-auth-submit-env').click();
      await expect(badge).toHaveText('已认证', { timeout: 15000 });
      await expect(card).toHaveCount(0, { timeout: 15000 });
    } finally {
      controller.disconnect();
    }
  });
});
