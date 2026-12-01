import { test, expect } from '@playwright/test';
import { io as SocketIOClient } from 'socket.io-client';
import { registerUser } from './helpers';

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
  `, { input: { name: `e2e-gw-${Date.now()}`, type: 'local' } }, token);
  const body = await res.json();
  return { rawKey: body.data.createControllerKey.rawKey };
}

async function setupGatewayTest(page: import('@playwright/test').Page): Promise<{
  token: string;
  username: string;
  controllerId: string;
  disconnect: () => void;
  socket: import('socket.io-client').Socket;
}> {
  const { token, username } = await registerUser(page);
  const { rawKey } = await createControllerKey(page, token);
  const { controllerId, disconnect, socket } = await registerController(rawKey);
  return { token, username, controllerId, disconnect, socket };
}

function registerController(rawKey: string): Promise<{ controllerId: string; disconnect: () => void; socket: import('socket.io-client').Socket }> {
  return new Promise((resolve, reject) => {
    const client = SocketIOClient(CONTROLLER_API_URL, { transports: ['websocket'], reconnection: false, forceNew: true });
    const timer = setTimeout(() => { client.disconnect(); reject(new Error('Timeout')); }, 10000);

    client.on("git:worktree:list", (data: { requestId: string }) => {
      client.emit("git:worktree:list:result", { requestId: data.requestId, success: true, worktrees: [] });
    });

    client.on('acp:check', (data: { requestId: string }) => {
      client.emit('acp:check:result', {
        requestId: data.requestId,
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
      });
    });

    client.on('port-forward:create', (data: { tunnelId: string; port: number }) => {
      client.emit('port-forward:created', { tunnelId: data.tunnelId, success: true });
    });

    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve({ controllerId: data.controllerId, disconnect: () => client.disconnect(), socket: client });
    });
    client.once('error', (data: { code: string; message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Failed: ${data.message}`));
    });
    client.emit('register', { key: rawKey, hostname: 'e2e-gw-host', version: '2.0.0' });
  });
}

async function loginViaUI(page: import('@playwright/test').Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'testpass123');
  await page.click('button[type="submit"]');
  await page.locator('nav[aria-label="侧边栏导航"]').waitFor({ timeout: 10000 });
}

/**
 * UI 四期起网关聚合为顶栏「网关」分区（按在线主机聚合），不再挂在控制器节点下。
 * 分区默认折叠，先展开。
 */
async function openGateways(page: import('@playwright/test').Page) {
  const sidebar = page.locator('nav[aria-label="侧边栏导航"]');
  const header = sidebar.getByRole('button', { name: /^网关/ });
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
  return sidebar;
}

/** 「新增网关」先弹出在线主机选择菜单（ControllerPicker），选定后打开对话框。 */
async function openNewGatewayDialog(page: import('@playwright/test').Page) {
  const sidebar = page.locator('nav[aria-label="侧边栏导航"]');
  await sidebar.getByRole('button', { name: '新增网关' }).click();
  const menu = sidebar.getByRole('menu');
  if (await menu.isVisible().catch(() => false)) {
    await menu.getByRole('menuitem').first().click();
  }
  await expect(page.getByText('新建网关暴露')).toBeVisible({ timeout: 5000 });
}

test.describe('Gateway E2E', () => {

  test('should show gateway section for online controller', async ({ page }) => {
    const { username, disconnect } = await setupGatewayTest(page);

    await loginViaUI(page, username);
    const sidebar = page.locator('nav[aria-label="侧边栏导航"]');
    // 在线主机存在时聚合分区可见，且提供「新增网关」入口
    await expect(sidebar.getByRole('button', { name: /^网关/ })).toBeVisible({ timeout: 10000 });
    await expect(sidebar.getByRole('button', { name: '新增网关' })).toBeVisible();
    disconnect();
  });

  test('should show gateway address from server-derived endpoint', { tag: '@smoke' }, async ({ page }) => {
    const { token, username, controllerId, disconnect } = await setupGatewayTest(page);

    const gwName = `addr-svc-${Date.now().toString(36)}`;
    const gwRes = await gqlRequest(page, `
      mutation CreateGw($controllerId: ID!, $name: String!, $port: Int!) {
        createGateway(controllerId: $controllerId, name: $name, port: $port) { endpoint }
      }
    `, { controllerId, name: gwName, port: 3007 }, token);
    const gwBody = await gwRes.json();
    expect(gwBody.errors).toBeUndefined();
    const endpoint = gwBody.data.createGateway.endpoint as string;
    expect(endpoint).toContain(`/api/gateway/${controllerId}/${gwName}/`);
    // 地址唯一来源：服务端派生字段（不硬编码域名，D10）
    expect(endpoint.startsWith('http')).toBe(true);

    await loginViaUI(page, username);
    const sidebar = await openGateways(page);
    const item = sidebar.locator('li', { hasText: gwName });
    await expect(item).toBeAttached({ timeout: 15000 });
    // UI 复制按钮 title 与 GraphQL 返回的 endpoint 逐字一致
    await expect(item.getByTitle(endpoint)).toBeVisible();

    disconnect();
  });

  test('should show empty state when expanding gateways', async ({ page }) => {
    const { username, disconnect } = await setupGatewayTest(page);

    await loginViaUI(page, username);
    const sidebar = await openGateways(page);

    // 空态收敛：不渲染占位文案，列表为空
    await expect(sidebar.getByText('无网关暴露')).toHaveCount(0);
    await expect(page.locator('[data-testid="sidebar-gateway-list"] > li')).toHaveCount(0);
    disconnect();
  });

  test('should open gateway dialog', async ({ page }) => {
    const { username, disconnect } = await setupGatewayTest(page);

    await loginViaUI(page, username);
    await openGateways(page);
    await openNewGatewayDialog(page);

    await expect(page.locator('input[type="text"]')).toBeVisible();
    await expect(page.locator('input[type="number"]')).toBeVisible();
    await expect(page.getByText('取消')).toBeVisible();
    await expect(page.getByRole('button', { name: '创建', exact: true })).toBeVisible();

    await page.getByText('取消').click();
    await expect(page.getByText('新建网关暴露')).not.toBeVisible();
    disconnect();
  });

  test('should create a gateway', async ({ page }) => {
    const { username, disconnect } = await setupGatewayTest(page);

    await loginViaUI(page, username);
    const sidebar = await openGateways(page);
    await openNewGatewayDialog(page);

    await page.locator('input[type="text"]').fill('my-api');
    await page.locator('input[type="number"]').fill('3000');
    await page.getByRole('button', { name: '创建', exact: true }).click();

    await expect(page.getByText('新建网关暴露')).not.toBeVisible({ timeout: 5000 });
    await expect(sidebar.getByText('my-api', { exact: true })).toBeAttached({ timeout: 15000 });
    await expect(sidebar.getByText(':3000')).toBeAttached({ timeout: 5000 });
    await expect(sidebar.getByText('active')).toBeAttached({ timeout: 5000 });

    disconnect();
  });

  test('should show error for duplicate name', async ({ page }) => {
    const { username, disconnect } = await setupGatewayTest(page);

    await loginViaUI(page, username);
    const sidebar = await openGateways(page);

    await openNewGatewayDialog(page);
    await page.locator('input[type="text"]').fill('dup-svc');
    await page.locator('input[type="number"]').fill('3001');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await expect(page.getByText('新建网关暴露')).not.toBeVisible({ timeout: 5000 });
    await expect(sidebar.getByText('dup-svc')).toBeAttached({ timeout: 15000 });

    await openNewGatewayDialog(page);
    await page.locator('input[type="text"]').fill('dup-svc');
    await page.locator('input[type="number"]').fill('3002');
    await page.getByRole('button', { name: '创建', exact: true }).click();

    await expect(page.locator('.text-destructive')).toBeVisible({ timeout: 10000 });

    await page.getByText('取消').click();
    disconnect();
  });

  test('should delete a gateway', async ({ page }) => {
    const { username, disconnect } = await setupGatewayTest(page);

    await loginViaUI(page, username);
    const sidebar = await openGateways(page);

    await openNewGatewayDialog(page);
    await page.locator('input[type="text"]').fill('del-svc');
    await page.locator('input[type="number"]').fill('4000');
    await page.getByRole('button', { name: '创建', exact: true }).click();
    await expect(sidebar.getByText('del-svc')).toBeAttached({ timeout: 15000 });

    await sidebar.getByTitle('删除网关暴露').click();
    await expect(sidebar.getByText('del-svc')).not.toBeAttached({ timeout: 15000 });
    await expect(page.locator('[data-testid="sidebar-gateway-list"] > li')).toHaveCount(0);

    disconnect();
  });

  test('should close dialog on cancel', async ({ page }) => {
    const { username, disconnect } = await setupGatewayTest(page);

    await loginViaUI(page, username);
    await openGateways(page);
    await openNewGatewayDialog(page);

    await page.getByText('取消').click();
    await expect(page.getByText('新建网关暴露')).not.toBeVisible();

    disconnect();
  });

  test('should not show gateway section for offline controller', async ({ page }) => {
    const { username, disconnect } = await setupGatewayTest(page);

    disconnect();

    await loginViaUI(page, username);
    const sidebar = page.locator('nav[aria-label="侧边栏导航"]');

    // 聚合分区仅在在线主机存在时提供「新增网关」入口
    await expect(sidebar.getByRole('button', { name: '新增网关' })).toHaveCount(0, {
      timeout: 15000,
    });
    await expect(page.locator('[data-testid="sidebar-gateway-list"] > li')).toHaveCount(0);
  });

});

test.describe('Gateway Tunnel E2E', () => {
  const PROXY_BASE = API_URL.replace('/graphql', '');

  test('should create gateway and proxy request through tunnel successfully', async ({ page }) => {
    const { token, controllerId, disconnect, socket } = await setupGatewayTest(page);

    let capturedTunnelId = '';
    socket.on('port-forward:data', (data: { tunnelId: string; data: string }) => {
      capturedTunnelId = data.tunnelId;
      const parsedRequest = JSON.parse(Buffer.from(data.data, 'base64').toString());
      const responseData = JSON.stringify({
        type: 'http-response',
        requestId: parsedRequest.requestId,
        body: Buffer.from(
          'HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\n\r\nHello from gateway tunnel!',
        ).toString('base64'),
      });
      socket.emit('port-forward:data', {
        tunnelId: data.tunnelId,
        data: Buffer.from(responseData).toString('base64'),
      });
    });

    const gwName = `tun-svc-${Date.now().toString(36)}`;
    const gwPort = 18888;

    const gwRes = await gqlRequest(page, `
      mutation CreateGw($controllerId: ID!, $name: String!, $port: Int!) {
        createGateway(controllerId: $controllerId, name: $name, port: $port) { id name port status }
      }
    `, { controllerId, name: gwName, port: gwPort }, token);
    const gwBody = await gwRes.json();
    expect(gwBody.errors).toBeUndefined();
    expect(gwBody.data.createGateway.name).toBe(gwName);
    expect(gwBody.data.createGateway.status).toBe('active');

    // Make proxy request through gateway tunnel (retry on 502 until tunnel is established)
    const proxyUrl = `${PROXY_BASE}/api/gateway/${controllerId}/${gwName}/hello`;
    let proxyRes: import('@playwright/test').APIResponse | undefined;
    await expect(async () => {
      const res = await page.request.get(proxyUrl, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status() !== 502) {
        proxyRes = res;
      }
      expect(res.status()).not.toBe(502);
    }).toPass({ timeout: 15000, intervals: [1000] });

    expect(proxyRes!.status()).toBe(200);
    const proxyText = await proxyRes!.text();
    expect(proxyText).toBe('Hello from gateway tunnel!');

    if (capturedTunnelId) {
      socket.emit('port-forward:close', { tunnelId: capturedTunnelId });
    }
    disconnect();
  });
});
