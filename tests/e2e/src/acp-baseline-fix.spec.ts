import { test, expect } from '@playwright/test';
import { io as SocketIOClient, type Socket } from 'socket.io-client';
import { registerUser, installRealtimeProbe, waitForSessionStream, waitForUserStream } from './helpers';

const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:4001';

async function gqlRequest(page: import('@playwright/test').Page, query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return page.request.post(API_URL, { headers, data: { query, variables } });
}

async function createControllerKey(page: import('@playwright/test').Page, token: string): Promise<string> {
  const res = await gqlRequest(page, `
    mutation CreateKey($input: CreateKeyInput!) {
      createControllerKey(input: $input) { rawKey key { id } }
    }
  `, { input: { name: `e2e-acpb-${Date.now()}`, type: 'local' } }, token);
  const body = await res.json();
  return body.data.createControllerKey.rawKey;
}

interface FakeController {
  controllerId: string;
  socket: Socket;
  disconnect: () => void;
}

function registerController(rawKey: string): Promise<FakeController> {
  return new Promise((resolve, reject) => {
    const client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'], reconnection: false, forceNew: true,
    });
    const timer = setTimeout(() => { client.disconnect(); reject(new Error('Timeout registering controller')); }, 10000);

    client.on('git:worktree:list', (data: { requestId: string }) => {
      client.emit('git:worktree:list:result', { requestId: data.requestId, success: true, worktrees: [] });
    });
    client.on('acp:check', (data: { requestId: string }) => {
      client.emit('acp:check:result', {
        requestId: data.requestId,
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
      });
    });

    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve({ controllerId: data.controllerId, socket: client, disconnect: () => client.disconnect() });
    });
    client.once('error', (data: { message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Register failed: ${data.message}`));
    });
    client.emit('register', { key: rawKey, hostname: `e2e-acpb-host-${Date.now()}`, version: '2.0.0' });
  });
}

async function loginViaUI(page: import('@playwright/test').Page, username: string) {
  await installRealtimeProbe(page);
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'testpass123');
  await page.click('button[type="submit"]');
  await page.locator('nav[aria-label="侧边栏导航"]').waitFor({ timeout: 10000 });
  await waitForUserStream(page);
}

async function createWorkspace(page: import('@playwright/test').Page, controllerId: string, token: string): Promise<string> {
  const res = await gqlRequest(page, `
    mutation CreateWorkspace($input: CreateWorkspaceInput!) {
      createWorkspace(input: $input) { id }
    }
  `, { input: { controllerId, path: `/tmp/e2e-acpb-${Date.now()}` } }, token);
  const body = await res.json();
  return body.data.createWorkspace.id;
}

interface SetupOptions {
  configOptions?: Array<Record<string, unknown>>;
}

async function setupSession(
  page: import('@playwright/test').Page,
  options: SetupOptions = {},
): Promise<{
  socket: Socket;
  sessionId: string;
  token: string;
  disconnect: () => void;
}> {
  const { token, username } = await registerUser(page);
  const rawKey = await createControllerKey(page, token);
  const { controllerId, socket, disconnect } = await registerController(rawKey);
  const workspaceId = await createWorkspace(page, controllerId, token);

  let sessionId = '';
  let resolveSessionId!: (id: string) => void;
  const sessionIdReady = new Promise<string>((resolve) => { resolveSessionId = resolve; });
  socket.once('acp:start', async (data: { requestId: string }) => {
    const sid = await sessionIdReady;
    socket.emit('acp:start:result', {
      requestId: data.requestId,
      sessionId: sid,
      success: true,
      externalSessionId: `ext_${Date.now()}`,
      ...(options.configOptions ? { configOptions: options.configOptions } : {}),
    });
  });

  const res = await gqlRequest(page, `
    mutation CreateSession($input: CreateSessionInput!) {
      createSession(input: $input) { session { id } }
    }
  `, { input: { controllerId, acpServerType: 'opencode', workspaceId } }, token);
  const body = await res.json();
  sessionId = body.data.createSession.session.id;
  resolveSessionId(sessionId);

  await loginViaUI(page, username);
  return { socket, sessionId, token, disconnect };
}

async function openSessionPage(page: import('@playwright/test').Page, sessionId: string) {
  await page.goto(`/sessions/${sessionId}`);
  await page.locator('[data-testid="session-status-badge"]').waitFor({ timeout: 15000 });
  // 会话级 SSE 就绪后再由用例注入 acp:message，避免事件早于订阅被丢弃
  await waitForSessionStream(page, sessionId);
}

test.describe('ACP v1 基线修复 E2E（E2E-ACPB1~3）', () => {
  test.setTimeout(90000);

  test('E2E-ACPB1 布尔配置项失败提示与快照修正', async ({ page }) => {
    const { socket, sessionId, disconnect } = await setupSession(page, {
      configOptions: [{ id: 'flag', name: 'Flag', type: 'boolean', currentValue: 'false' }],
    });
    await openSessionPage(page, sessionId);

    // 默认折叠：先聚焦/点击输入框展开完整编辑区，再操作配置项
    await page.locator('textarea').click();
    await expect(page.getByTestId('input-box')).toHaveAttribute('data-presentation', 'expanded');
    const toggle = page.getByRole('switch').first();
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');

    socket.once('acp:set-config-option', (data: { sessionId: string; configId: string }) => {
      socket.emit('acp:set-config-option:result', {
        sessionId: data.sessionId,
        configId: data.configId,
        success: false,
        error: 'boolean option rejected',
      });
    });

    await toggle.click();
    await expect(page.getByTestId('config-option-error')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('config-option-error')).toContainText('Flag');
    await expect(page.getByTestId('config-option-error')).toContainText('boolean option rejected');
    await expect(toggle).toHaveAttribute('aria-checked', 'false');

    // 成功快照到达：清除失败提示并把展示修正为真实值
    socket.emit('acp:config-options', {
      sessionId,
      configOptions: [{ id: 'flag', name: 'Flag', type: 'boolean', currentValue: 'true' }],
    });
    await expect(page.getByTestId('config-option-error')).not.toBeVisible({ timeout: 10000 });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');

    disconnect();
  });

  test('E2E-ACPB2 非文本 agent_message_chunk 在主对话流完整渲染', async ({ page }) => {
    const { socket, sessionId, disconnect } = await setupSession(page);
    await openSessionPage(page, sessionId);

    const emitChunk = (content: Record<string, unknown>) => {
      socket.emit('acp:message', {
        sessionId,
        message: { sessionUpdate: 'agent_message_chunk', messageId: 'm-acpb', content },
      });
    };
    emitChunk({ type: 'text', text: 'caption' });
    // 合法 1x1 透明 PNG（非法 base64 会触发 <img> onError 降级为「图片加载失败」，造成时序 flaky）
    emitChunk({
      type: 'image',
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      mimeType: 'image/png',
    });
    emitChunk({ type: 'audio', data: 'BASE64AUDIO', mimeType: 'audio/mpeg' });
    emitChunk({ type: 'resource_link', uri: 'https://example.com/a.txt', name: 'a.txt', title: 'a.txt' });

    await expect(page.getByText('caption')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('[data-testid="message-content-block"][data-block-type="image"]')).toBeVisible();
    await expect(page.locator('img[alt="工具产出图片"]').first()).toBeVisible();
    await expect(page.locator('audio').first()).toBeVisible();
    await expect(page.locator('a[href="https://example.com/a.txt"]')).toBeVisible();

    disconnect();
  });

  test('E2E-ACPB3 session_info_update 实时更新标题且消息流无原始 JSON', async ({ page }) => {
    const { socket, sessionId, disconnect } = await setupSession(page);
    await openSessionPage(page, sessionId);

    socket.emit('acp:message', {
      sessionId,
      message: { sessionUpdate: 'session_info_update', title: '实时标题-E2E' },
    });

    await expect(page.getByTestId('session-title')).toHaveText('实时标题-E2E', { timeout: 15000 });
    // 元信息事件不落消息：消息区整体不存在，页面也无原始 JSON
    await expect(page.locator('[data-testid="message-reading-column"]')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('sessionUpdate');

    disconnect();
  });
});
