import { test, expect } from '@playwright/test';
import { io as SocketIOClient } from 'socket.io-client';
import mongoose from 'mongoose';
import { registerUser } from './helpers';

const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:4001';
const HAS_MONGO = Boolean(process.env.MONGODB_URI);

const sidebar = () => 'nav[aria-label="侧边栏导航"]';

async function gqlRequest(page: import('@playwright/test').Page, query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return page.request.post(API_URL, {
    headers,
    data: { query, variables },
  });
}

async function loginViaUI(page: import('@playwright/test').Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'testpass123');
  await page.click('button[type="submit"]');
  await expect(page.locator(sidebar())).toBeVisible({ timeout: 10000 });
}

async function createControllerKey(page: import('@playwright/test').Page, token: string): Promise<{ keyId: string; rawKey: string }> {
  const res = await gqlRequest(page, `
    mutation CreateKey($input: CreateKeyInput!) {
      createControllerKey(input: $input) { key { id } rawKey }
    }
  `, { input: { name: `e2e-key-${Date.now()}`, type: 'local' } }, token);
  const body = await res.json();
  return { keyId: body.data.createControllerKey.key.id, rawKey: body.data.createControllerKey.rawKey };
}

function registerFakeController(rawKey: string): Promise<{ controllerId: string; disconnect: () => void }> {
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

    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve({ controllerId: data.controllerId, disconnect: () => client.disconnect() });
    });
    client.once('error', (data: { code: string; message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Failed: ${data.message}`));
    });
    client.emit('register', { key: rawKey, hostname: 'e2e-host', version: '2.0.0' });
  });
}

async function mongoDb(): Promise<mongoose.mongo.Db | null> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  return mongoose.connection.db ?? null;
}

/** 直插云控制器 + 绑定 key（不插 cloudhosts：无软删除主机时列表不过滤）。 */
async function seedCloudController(userId: string, suffix: string) {
  const db = (await mongoDb())!;
  const tenantId = new mongoose.Types.ObjectId(userId);
  const globalWorkspace = await db.collection('workspaces').findOne({ tenantId, type: 'global' });
  if (!globalWorkspace) throw new Error(`personal global workspace not found for ${userId}`);

  const now = new Date();
  const controllerId = new mongoose.Types.ObjectId();
  const keyId = new mongoose.Types.ObjectId();
  const name = `e2e-cloud-${suffix}`;
  await db.collection('controllers').insertOne({
    _id: controllerId,
    userId: tenantId,
    tenantId,
    workspaceId: globalWorkspace._id,
    name,
    hostname: name,
    type: 'cloud',
    status: 'online',
    keyId,
    version: '2.5.0',
    lastHeartbeatAt: now,
    createdAt: now,
    updatedAt: now,
  });
  await db.collection('controllerkeys').insertOne({
    _id: keyId,
    userId: tenantId,
    tenantId,
    workspaceId: globalWorkspace._id,
    name: `${name}-key`,
    type: 'cloud',
    keyHash: `e2e-fixture-hash-${suffix}`,
    keyPrefix: 'zag_k_1',
    status: 'active',
    boundControllerId: controllerId,
    lastUsedAt: null,
    createdAt: now,
    updatedAt: now,
  });

  return {
    name,
    cleanup: async () => {
      await db.collection('controllerkeys').deleteOne({ _id: keyId });
      await db.collection('controllers').deleteOne({ _id: controllerId });
    },
  };
}

test.describe('Settings Controller E2E', () => {
  test('should register user and show controller section', async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);

    await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
  });

  test('should show controller management navigation', async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);
    await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
    const nav = page.locator('nav[aria-label="设置导航"]');

    await expect(nav.getByRole('button', { name: '控制器与云电脑' })).toBeVisible();
  });

  test('should show controller section with Key and Controller cards', async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);
    await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
    const section = page.locator('#controller-section');

    // v2 区块布局：「活跃计算实例」标题 + 实例计数徽标（原「控制器管理」标题与「控制器」卡片标题已随 Stitch 重构移除）
    await expect(section.getByRole('heading', { name: '活跃计算实例' })).toBeVisible();
    await expect(section.getByText(/实例已连接/)).toBeVisible();
  });

  test('should show key card with generate button and empty state', async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);
    await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
    const section = page.locator('#controller-section');

    await expect(section.getByRole('button', { name: '生成 Key' })).toBeVisible();
    await expect(section.getByText(/暂无控制器/)).toBeVisible();
  });

  test('should show controller card with empty state', async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);
    await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
    const section = page.locator('#controller-section');

    await expect(section.getByText(/暂无控制器/)).toBeVisible();
  });

  test('should generate key directly and show in key list', { tag: '@smoke' }, async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);
    await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
    const section = page.locator('#controller-section');

    await section.getByRole('button', { name: '生成 Key' }).click();
    await expect(section.getByText('等待连接').first()).toBeVisible({ timeout: 10000 });
    await expect(section.getByText('local').first()).toBeVisible();
  });

  test('should show revoke and rename buttons for generated keys', async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);
    await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
    const section = page.locator('#controller-section');

    await section.getByRole('button', { name: '生成 Key' }).click();
    await expect(section.getByText('等待连接').first()).toBeVisible({ timeout: 10000 });
    await expect(section.getByRole('button', { name: '复制' }).first()).toBeVisible();
  });

  test('should scroll to controller section from navigation', async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);
    await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });

    await page.locator('[data-testid="settings-category-rail"]').getByRole('button', { name: '控制器与云电脑' }).click();
    await expect(page.locator('#controller-section')).toBeVisible();
  });

  test('should show regenerate key button for bound controllers', async ({ page }) => {
    const { username } = await registerUser(page);
    await loginViaUI(page, username);
    await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
    const section = page.locator('#controller-section');

    // Generate a key first
    await section.getByRole('button', { name: '生成 Key' }).click();
    await expect(section.getByText('等待连接').first()).toBeVisible({ timeout: 10000 });

    // The key should show "等待连接" status, not "重新生成Key" button
    // because it's not bound to a controller yet
    await expect(section.getByRole('button', { name: '重新生成Key' })).toHaveCount(0);
  });

  test('should regenerate key and show unbound controller', async ({ page }) => {
    const { token, username } = await registerUser(page);
    await loginViaUI(page, username);
    await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
    const section = page.locator('#controller-section');

    // Create key and register controller
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerFakeController(rawKey);

    // Wait for controller to appear as online (poll interval is 15s)
    await expect(section.getByText('在线').first()).toBeVisible({ timeout: 20000 });

    // Click regenerate key button
    await section.getByRole('button', { name: '重新生成Key' }).first().click();

    // Confirm regeneration
    await expect(page.getByText('重新生成key后，旧key将立即失效')).toBeVisible();
    await page.getByRole('button', { name: '确认' }).click();

    // Verify new key dialog appears
    await expect(page.getByRole('heading', { name: '新Key已生成' })).toBeVisible({ timeout: 5000 });
    await page.getByRole('button', { name: '关闭' }).first().click();

    // Verify controller shows as unbound (poll interval is 15s)
    await expect(section.getByText('未绑定').first()).toBeVisible({ timeout: 20000 });

    disconnect();
  });

  test('should allow rebind after regeneration and regenerate again', async ({ page }) => {
    test.setTimeout(120000);
    const { token, username } = await registerUser(page);
    await loginViaUI(page, username);
    await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
    const section = page.locator('#controller-section');

    // Step 1: Create key and register controller
    const { rawKey: firstRawKey } = await createControllerKey(page, token);
    const controller1 = await registerFakeController(firstRawKey);

    // Wait for controller to appear as online (poll interval is 15s)
    await expect(section.getByText('在线').first()).toBeVisible({ timeout: 20000 });

    // Step 2: Regenerate key
    await section.getByRole('button', { name: '重新生成Key' }).first().click();
    await page.getByRole('button', { name: '确认' }).click();
    await expect(page.getByRole('heading', { name: '新Key已生成' })).toBeVisible({ timeout: 5000 });

    // Get the new key from the dialog
    const newKeyText = await page.locator('code').textContent();
    expect(newKeyText).toMatch(/^zag_k_/);

    await page.getByRole('button', { name: '关闭' }).first().click();

    // Step 3: Verify controller shows as unbound (poll interval is 15s)
    await expect(section.getByText('未绑定').first()).toBeVisible({ timeout: 20000 });

    // Step 4: Rebind with the new key
    const controller2 = await registerFakeController(newKeyText!);

    // Wait for controller to appear as online again (poll interval is 15s)
    await expect(section.getByText('在线').first()).toBeVisible({ timeout: 20000 });

    // Step 5: Regenerate key again
    await section.getByRole('button', { name: '重新生成Key' }).first().click();
    await page.getByRole('button', { name: '确认' }).click();
    await expect(page.getByRole('heading', { name: '新Key已生成' })).toBeVisible({ timeout: 5000 });

    // Verify another new key is generated
    const secondNewKeyText = await page.locator('code').textContent();
    expect(secondNewKeyText).toMatch(/^zag_k_/);
    expect(secondNewKeyText).not.toBe(newKeyText);

    await page.getByRole('button', { name: '关闭' }).first().click();

    // Verify controller shows as unbound again (poll interval is 15s)
    await expect(section.getByText('未绑定').first()).toBeVisible({ timeout: 20000 });

    controller1.disconnect();
    controller2.disconnect();
  });

  test('E2E-CCOP1: cloud controller row only exposes the config button', async ({ page }) => {
    test.skip(!HAS_MONGO, 'E2E-CCOP1 requires MONGODB_URI to seed a cloud controller fixture');

    const { token, username, userId } = await registerUser(page);
    const cloud = await seedCloudController(userId, `${Date.now()}`);
    let fake: { controllerId: string; disconnect: () => void } | null = null;

    try {
      // 本地控制器作为回归基线（四按钮齐全）
      const { rawKey } = await createControllerKey(page, token);
      fake = await registerFakeController(rawKey);

      await loginViaUI(page, username);
      await page.click('[data-testid="rail-item-settings"]');
    await page.locator('[data-testid="settings-category-rail"] button[data-category="controllers"]').click();
      await expect(page.locator('#controller-section')).toBeVisible({ timeout: 5000 });
      const section = page.locator('#controller-section');

      // v2 卡片类名为 rounded-[10px]，按 §4.1 契约 testid 锚点定位行（原 div.rounded-lg.border 失配导致 count(0) 恒真）
      const cloudRow = section
        .locator('[data-testid^="controller-card-"]', { hasText: cloud.name })
        .first();
      await expect(cloudRow).toBeVisible({ timeout: 20000 });
      await expect(cloudRow.getByRole('button', { name: '配置' })).toBeVisible();
      await expect(cloudRow.getByRole('button', { name: '重命名' })).toHaveCount(0);
      await expect(cloudRow.getByRole('button', { name: '重新生成Key' })).toHaveCount(0);
      await expect(cloudRow.getByRole('button', { name: '解绑' })).toHaveCount(0);

      const localRow = section
        .locator('[data-testid^="controller-card-"]', { hasText: 'e2e-host' })
        .first();
      await expect(localRow).toBeVisible({ timeout: 20000 });
      await expect(localRow.getByRole('button', { name: '配置' })).toBeVisible();
      await expect(localRow.getByRole('button', { name: '重命名' })).toBeVisible();
      await expect(localRow.getByRole('button', { name: '重新生成Key' })).toBeVisible();
      await expect(localRow.getByRole('button', { name: '解绑' })).toBeVisible();
    } finally {
      fake?.disconnect();
      await cloud.cleanup();
    }
  });
});
