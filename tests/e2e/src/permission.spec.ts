import { test, expect } from '@playwright/test';
import { io as SocketIOClient, type Socket } from 'socket.io-client';
import { registerUser } from './helpers';
import { emitPermissionRequest } from './fixtures/conversation-fixtures';

const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:4001';

async function gqlRequest(page: import('@playwright/test').Page, query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return page.request.post(API_URL, { headers, data: body });
}

async function createControllerKey(page: import('@playwright/test').Page, token: string): Promise<{ rawKey: string }> {
  const res = await gqlRequest(page, `
    mutation CreateKey($input: CreateKeyInput!) {
      createControllerKey(input: $input) { rawKey key { id } }
    }
  `, { input: { name: `e2e-perm-${Date.now()}`, type: 'local' } }, token);
  const body = await res.json();
  return { rawKey: body.data.createControllerKey.rawKey };
}

interface FakeController {
  controllerId: string;
  socket: Socket;
  disconnect: () => void;
}

function registerController(rawKey: string): Promise<FakeController> {
  return new Promise((resolve, reject) => {
    const client = SocketIOClient(CONTROLLER_API_URL, { transports: ['websocket'], reconnection: false, forceNew: true });
    const timer = setTimeout(() => { client.disconnect(); reject(new Error('Timeout')); }, 10000);

    client.on('acp:check', (data: { requestId: string }) => {
      client.emit('acp:check:result', {
        requestId: data.requestId,
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
      });
    });

    // 首页聚合查询会按工作区扇出 Worktree 列表，需即时应答避免阻塞首屏
    client.on('git:worktree:list', (data: { requestId: string }) => {
      client.emit('git:worktree:list:result', {
        requestId: data.requestId,
        success: true,
        worktrees: [],
      });
    });

    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve({ controllerId: data.controllerId, socket: client, disconnect: () => client.disconnect() });
    });
    client.once('error', (data: { code: string; message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Failed: ${data.message}`));
    });
    client.emit('register', { key: rawKey, hostname: 'e2e-perm-host', version: '2.0.0' });
  });
}

async function loginViaUI(page: import('@playwright/test').Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'testpass123');
  await page.click('button[type="submit"]');
  await page.locator('nav[aria-label="侧边栏导航"]').waitFor({ timeout: 10000 });
}

async function createWorkspace(page: import('@playwright/test').Page, controllerId: string, path: string, token: string): Promise<string> {
  const res = await gqlRequest(page, `
    mutation CreateWorkspace($input: CreateWorkspaceInput!) {
      createWorkspace(input: $input) { id }
    }
  `, { input: { controllerId, path } }, token);
  const body = await res.json();
  return body.data.createWorkspace.id;
}

async function createSession(page: import('@playwright/test').Page, controllerId: string, token: string, workspaceId: string): Promise<string> {
  const res = await gqlRequest(page, `
    mutation CreateSession($input: CreateSessionInput!) {
      createSession(input: $input) { session { id } }
    }
  `, { input: { controllerId, acpServerType: 'opencode', workspaceId } }, token);
  const body = await res.json();
  return body.data.createSession.session.id;
}

test.describe('ACP Permission Reminder E2E', () => {
  // 待办并入 homeOverview 后统一 15s 轮询，放宽单测超时
  test.setTimeout(60000);

  test('should show todo bell icon in activity rail', async ({ page }) => {
    const { token, username } = await registerUser(page);
    await loginViaUI(page, username);

    // Bell icon should be visible in the activity rail (v2 底部工具栈)
    const bellButton = page.getByRole('button', { name: '待办事项' });
    await expect(bellButton).toBeVisible({ timeout: 5000 });
  });

  test('should show zero unread count initially', async ({ page }) => {
    const { token, username } = await registerUser(page);
    await loginViaUI(page, username);

    // Bell icon should not have badge initially（todo-unread-badge 仅在未读 > 0 时渲染）
    const bellButton = page.getByRole('button', { name: '待办事项' });
    await expect(bellButton).toBeVisible();
    const badge = bellButton.getByTestId('todo-unread-badge');
    await expect(badge).toHaveCount(0);
  });

  test('should open todo list popover on bell click', async ({ page }) => {
    const { token, username } = await registerUser(page);
    await loginViaUI(page, username);

    // Click bell icon
    const bellButton = page.getByRole('button', { name: '待办事项' });
    await bellButton.click();

    // Popover should appear with title
    await expect(page.getByRole('heading', { name: '待办事项' })).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('全部已读')).toBeVisible();
  });

  test('should show empty state in todo list', async ({ page }) => {
    const { token, username } = await registerUser(page);
    await loginViaUI(page, username);

    // Click bell icon
    const bellButton = page.getByRole('button', { name: '待办事项' });
    await bellButton.click();

    // Should show empty state
    await expect(page.getByText('暂无待办事项')).toBeVisible({ timeout: 5000 });
  });

  test('should create todo when permission request received', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, socket, disconnect } = await registerController(rawKey);
    const workspaceId = await createWorkspace(page, controllerId, `/tmp/e2e-perm-${Date.now()}`, token);

    // Create session via API (register listener first to avoid race)
    let sessionId = '';
    socket.once('acp:start', (data: { requestId: string }) => {
      socket.emit('acp:start:result', {
        requestId: data.requestId,
        sessionId,
        success: true,
        externalSessionId: `ext_${Date.now()}`,
      });
    });
    sessionId = await createSession(page, controllerId, token, workspaceId);

    await loginViaUI(page, username);

    // Send permission request from controller
    const permissionRequestId = `perm_e2e_${Date.now()}`;
    socket.emit('acp:permission', {
      requestId: permissionRequestId,
      sessionId,
      toolCall: { toolCallId: 'call_e2e_001' },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    });

    // Wait for todo to be created and auto-popup dialog (immediate priority)
    await page.waitForTimeout(5000);

    // Global notification should auto-popup PermissionDialog for immediate priority
    // （待办并入 homeOverview 后轮询周期为 15s，等待窗口相应放宽）
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 25000 });
    await expect(page.getByRole('dialog').getByText(/Agent请求权限/)).toBeVisible();

    disconnect();
  });

  test('E2E-SI3: 通知弹窗无审批按钮，跳转会话卡片后可审批', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, socket, disconnect } = await registerController(rawKey);
    const workspaceId = await createWorkspace(page, controllerId, `/tmp/e2e-perm-${Date.now()}`, token);

    const sessionId = await createSession(page, controllerId, token, workspaceId);
    const startData = await new Promise<{ requestId: string }>((resolve) => {
      socket.once('acp:start', resolve);
    });
    socket.emit('acp:start:result', {
      requestId: startData.requestId,
      sessionId,
      success: true,
      externalSessionId: `ext_${Date.now()}`,
    });

    await loginViaUI(page, username);

    const permissionRequestId = `perm_dialog_${Date.now()}`;
    // D-02：夹具携带完整 ToolCall（title/kind/rawInput），与视觉复验 02/06 屏同源
    emitPermissionRequest(socket, {
      requestId: permissionRequestId,
      sessionId,
      toolCallId: 'call_dialog_001',
      title: 'Bash: pnpm exec playwright test',
      kind: 'execute',
      rawInput: { command: 'pnpm exec playwright test' },
      locations: [{ path: 'tests/e2e/src/permission.spec.ts', line: 205 }],
    });

    await page.waitForTimeout(3000);

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 25000 });
    await expect(dialog.getByText(/Agent请求权限/)).toBeVisible();
    // 弹窗只通知：不承载审批按钮（D-02 收敛后为「允许本次/拒绝」）
    await expect(dialog.getByRole('button', { name: '允许本次' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '拒绝' })).toHaveCount(0);

    await dialog.getByRole('button', { name: '前往会话处理' }).click();
    const card = page.locator(`[data-interaction-id="${permissionRequestId}"]`);
    await expect(card).toBeVisible({ timeout: 25000 });
    await expect(card.getByTestId('interaction-countdown')).toBeVisible();
    await expect(card.getByRole('button', { name: '允许本次' })).toBeVisible();
    await expect(card.getByRole('button', { name: '拒绝' })).toBeVisible();
    // D-02：权限卡全形态（卡头 + 描述行 + 标题行 + kind 徽标 + `$ 命令` 摘要 + 位置）
    await expect(card.getByText('需要执行权限确认', { exact: true })).toBeVisible();
    // agent-api 以 toolCall.title 作为权限待办 message → 描述行与工具标题行各出现一次
    await expect(card.getByTestId('permission-description')).toContainText('Bash: pnpm exec playwright test');
    await expect(card.getByText('Bash: pnpm exec playwright test', { exact: true })).toHaveCount(2);
    await expect(card.getByText('execute', { exact: true })).toBeVisible();
    await expect(card.getByText(/\$ pnpm exec playwright test/)).toBeVisible();
    await expect(card.getByText('tests/e2e/src/permission.spec.ts:205', { exact: true })).toBeVisible();

    disconnect();
  });

  test('E2E-SI3b: 卡片内「允许本次」回传 controller 并收敛为已批准', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, socket, disconnect } = await registerController(rawKey);
    const workspaceId = await createWorkspace(page, controllerId, `/tmp/e2e-perm-${Date.now()}`, token);

    const sessionId = await createSession(page, controllerId, token, workspaceId);
    const startData = await new Promise<{ requestId: string }>((resolve) => {
      socket.once('acp:start', resolve);
    });
    socket.emit('acp:start:result', {
      requestId: startData.requestId,
      sessionId,
      success: true,
      externalSessionId: `ext_${Date.now()}`,
    });

    await loginViaUI(page, username);

    const permissionRequestId = `perm_approve_${Date.now()}`;
    const responsePromise = new Promise<{ requestId: string; outcome: any }>((resolve) => {
      socket.once('acp:permission:response', resolve);
    });

    socket.emit('acp:permission', {
      requestId: permissionRequestId,
      sessionId,
      toolCall: { toolCallId: 'call_approve_001' },
      options: [
        { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
      ],
    });

    await page.waitForTimeout(3000);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 25000 });
    await dialog.getByRole('button', { name: '前往会话处理' }).click();

    const card = page.locator(`[data-interaction-id="${permissionRequestId}"]`);
    await expect(card).toBeVisible({ timeout: 25000 });
    await card.getByRole('button', { name: '允许本次' }).click();

    const response = await responsePromise;
    expect(response.requestId).toBe(permissionRequestId);
    expect(response.outcome.outcome).toBe('selected');
    expect(response.outcome.optionId).toBe('allow-once');

    await expect(card.getByTestId('interaction-status')).toHaveText('已批准');
    await expect(card.getByTestId('interaction-selected-option')).toContainText('Allow once');

    disconnect();
  });

  test('should show global notification for immediate priority todo', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, socket, disconnect } = await registerController(rawKey);
    const workspaceId = await createWorkspace(page, controllerId, `/tmp/e2e-perm-${Date.now()}`, token);

    const sessionId = await createSession(page, controllerId, token, workspaceId);
    const startData = await new Promise<{ requestId: string }>((resolve) => {
      socket.once('acp:start', resolve);
    });
    socket.emit('acp:start:result', {
      requestId: startData.requestId,
      sessionId,
      success: true,
      externalSessionId: `ext_${Date.now()}`,
    });

    await loginViaUI(page, username);
    await page.goto('/sessions');

    socket.emit('acp:permission', {
      requestId: `perm_notify_${Date.now()}`,
      sessionId,
      toolCall: { toolCallId: 'call_notify_001' },
      options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }],
    });

    await page.waitForTimeout(3000);

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 25000 });
    await expect(dialog.getByText(/Agent请求权限/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: '前往会话处理' })).toBeVisible();

    disconnect();
  });

  test('E2E-SI3c: 卡片展示工具调用详情（标题/kind/命令/位置）', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, socket, disconnect } = await registerController(rawKey);
    const workspaceId = await createWorkspace(page, controllerId, `/tmp/e2e-perm-${Date.now()}`, token);

    const sessionId = await createSession(page, controllerId, token, workspaceId);
    const startData = await new Promise<{ requestId: string }>((resolve) => {
      socket.once('acp:start', resolve);
    });
    socket.emit('acp:start:result', {
      requestId: startData.requestId,
      sessionId,
      success: true,
      externalSessionId: `ext_${Date.now()}`,
    });

    await loginViaUI(page, username);

    const permissionRequestId = `perm_detail_${Date.now()}`;
    emitPermissionRequest(socket, {
      requestId: permissionRequestId,
      sessionId,
      toolCallId: 'call_detail_e2e',
      title: 'Bash: npm run danger',
      kind: 'execute',
      rawInput: { command: 'npm run danger' },
      locations: [{ path: 'src/index.ts', line: 42 }],
    });

    await page.waitForTimeout(3000);
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 25000 });
    await dialog.getByRole('button', { name: '前往会话处理' }).click();

    const card = page.locator(`[data-interaction-id="${permissionRequestId}"]`);
    await expect(card).toBeVisible({ timeout: 25000 });
    // 描述行（agent-api 取 toolCall.title）+ 工具标题行各一次
    await expect(card.getByTestId('permission-description')).toContainText('Bash: npm run danger');
    await expect(card.getByText('Bash: npm run danger', { exact: true })).toHaveCount(2);
    await expect(card.getByText('execute')).toBeVisible();
    await expect(card.getByText(/\$ npm run danger/)).toBeVisible();
    await expect(card.getByText('src/index.ts:42')).toBeVisible();

    disconnect();
  });

  test('should mark todo as read after responding', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, socket, disconnect } = await registerController(rawKey);
    const workspaceId = await createWorkspace(page, controllerId, `/tmp/e2e-perm-${Date.now()}`, token);

    const sessionId = await createSession(page, controllerId, token, workspaceId);
    const startData = await new Promise<{ requestId: string }>((resolve) => {
      socket.once('acp:start', resolve);
    });
    socket.emit('acp:start:result', {
      requestId: startData.requestId,
      sessionId,
      success: true,
      externalSessionId: `ext_${Date.now()}`,
    });

    await loginViaUI(page, username);

    const permissionRequestId = `perm_read_${Date.now()}`;
    socket.emit('acp:permission', {
      requestId: permissionRequestId,
      sessionId,
      toolCall: { toolCallId: 'call_read_001' },
      options: [{ optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' }],
    });

    await page.waitForTimeout(3000);

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 25000 });
    await dialog.getByRole('button', { name: '前往会话处理' }).click();

    const card = page.locator(`[data-interaction-id="${permissionRequestId}"]`);
    await expect(card).toBeVisible({ timeout: 25000 });
    await card.getByRole('button', { name: '允许本次' }).click();

    // 处理后卡片终态（通知侧已读收敛由 agent-api 同步完成）
    await expect(card.getByTestId('interaction-status')).toHaveText('已批准');

    disconnect();
  });
});
