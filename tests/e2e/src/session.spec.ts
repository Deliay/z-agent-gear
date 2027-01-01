import { test, expect } from '@playwright/test';
import { io as SocketIOClient } from 'socket.io-client';
import mongoose from 'mongoose';
import { registerUser } from './helpers';

const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:4001';

async function gqlRequest(page: import('@playwright/test').Page, query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const body: Record<string, unknown> = { query };
  if (variables) {
    body.variables = variables;
  }
  return page.request.post(API_URL, { headers, data: body });
}

async function createControllerKey(page: import('@playwright/test').Page, token: string): Promise<{ rawKey: string; keyId: string }> {
  const res = await gqlRequest(page, `
    mutation CreateKey($input: CreateKeyInput!) {
      createControllerKey(input: $input) {
        key { id name }
        rawKey
      }
    }
  `, { input: { name: `e2e-key-${Date.now()}`, type: 'local' } }, token);
  const body = await res.json();
  return { rawKey: body.data.createControllerKey.rawKey, keyId: body.data.createControllerKey.key.id };
}

async function createWorkspace(page: import('@playwright/test').Page, controllerId: string, path: string, token: string): Promise<{ id: string }> {
  const res = await gqlRequest(page, `
    mutation CreateWorkspace($input: CreateWorkspaceInput!) {
      createWorkspace(input: $input) { id name path }
    }
  `, { input: { controllerId, path } }, token);
  const body = await res.json();
  return body.data.createWorkspace;
}

interface AcpStartEvent {
  requestId: string;
  sessionId: string;
  serverType?: string;
  modeId?: string;
  modelId?: string;
  mcpEndpoint?: { token: string; serverNames: string[] };
}

function registerController(rawKey: string): Promise<{
  controllerId: string;
  disconnect: () => void;
  starts: AcpStartEvent[];
  setOptionsVersion: (version: number) => void;
}> {
  return new Promise((resolve, reject) => {
    const client = SocketIOClient(CONTROLLER_API_URL, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });

    const timer = setTimeout(() => {
      client.disconnect();
      reject(new Error('Timeout registering controller'));
    }, 10000);

    const starts: AcpStartEvent[] = [];
    let optionsVersion = 1;

    client.on("git:worktree:list", (data: { requestId: string }) => {
      client.emit("git:worktree:list:result", { requestId: data.requestId, success: true, worktrees: [] });
    });

    client.on('acp:check', (data: { requestId: string }) => {
      client.emit('acp:check:result', {
        requestId: data.requestId,
        servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
      });
    });

    // Phase 10：模式/模型前置选择与「刷新」按钮依赖空实例探测链路
    client.on('acp:probe-options', (data: { requestId: string; serverType: string }) => {
      client.emit('acp:probe-options:result', {
        requestId: data.requestId,
        serverType: data.serverType,
        success: true,
        modes: [
          { id: `mode-v${optionsVersion}`, name: `Mode v${optionsVersion}` },
          { id: 'ask', name: 'Ask' },
        ],
        availableModels: [
          { id: `model-v${optionsVersion}`, name: `Model v${optionsVersion}`, provider: 'test' },
        ],
        currentModeId: `mode-v${optionsVersion}`,
        currentModelId: `model-v${optionsVersion}`,
      });
    });

    // ack acp:stop（agent-api 删除会话前等待 stop ack，缺 ack 会阻塞约 10s）
    client.on('acp:stop', (data: { sessionId: string; ackRequired?: boolean }) => {
      if (data.ackRequired) {
        client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_delete', killed: true });
      }
    });

    // 应答 acp:start：只有 start 成功后会话才进入 controller-api 活跃映射，
    // 否则删除会话时 acp:stop 无法下发、agent-api 侧只能等 ack 超时。
    // 注意不带 externalSessionId：带了他前端会把会话当“历史会话”走
    // deleteHistorySession（轮询 agent 侧删除确认最长 60s），而非 deleteSession。
    client.on('acp:start', (data: AcpStartEvent) => {
      starts.push(data);
      client.emit('acp:start:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: true,
        modes: [
          { id: `mode-v${optionsVersion}`, name: `Mode v${optionsVersion}` },
          { id: 'ask', name: 'Ask' },
        ],
        currentModeId: data.modeId ?? `mode-v${optionsVersion}`,
        availableModels: [
          { id: `model-v${optionsVersion}`, name: `Model v${optionsVersion}`, provider: 'test' },
        ],
        currentModelId: data.modelId ?? `model-v${optionsVersion}`,
      });
    });

    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve({
        controllerId: data.controllerId,
        disconnect: () => client.disconnect(),
        starts,
        setOptionsVersion: (version: number) => {
          optionsVersion = version;
        },
      });
    });

    client.once('error', (data: { code: string; message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Register failed: ${data.message}`));
    });

    client.emit('register', { key: rawKey, hostname: 'e2e-test-host', version: '2.0.0' });
  });
}

async function loginViaUI(page: import('@playwright/test').Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'testpass123');
  await page.click('button[type="submit"]');
  await expect(page.locator('nav[aria-label="侧边栏导航"]')).toBeVisible({ timeout: 10000 });
}

const sidebar = () => 'nav[aria-label="侧边栏导航"]';

test.describe('Session E2E', () => {

  test('should show session list page with empty state', async ({ page }) => {
    const { token, username } = await registerUser(page);
    await loginViaUI(page, username);

    await page.goto('/sessions');
    await expect(page.locator('h1')).toContainText('会话');
    await expect(page.getByText('暂无会话')).toBeVisible();
    await expect(page.locator('main').getByRole('button', { name: '新建会话' })).toBeVisible();
  });

  test('should show no online controllers in New Session dialog', async ({ page }) => {
    const { token, username } = await registerUser(page);
    await loginViaUI(page, username);

    await page.goto('/sessions');
    await expect(page.locator('main').getByRole('button', { name: '新建会话' })).toBeVisible({ timeout: 5000 });

    await page.locator('main').getByRole('button', { name: '新建会话' }).click();
    await expect(page.getByRole('heading', { name: '新建会话' })).toBeVisible();
    await expect(page.getByText('无在线控制器')).toBeVisible();
    await expect(page.getByRole('button', { name: '创建会话' })).toBeDisabled();

    await page.getByRole('button', { name: '取消' }).click();
    await expect(page.getByText('无在线控制器')).not.toBeVisible();
  });

  test('should show online controller in New Session dialog', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerController(rawKey);
    const ws = await createWorkspace(page, controllerId, `/tmp/e2e-session-${Math.random().toString(36).slice(2, 8)}`, token);
    await loginViaUI(page, username);
    await page.goto('/sessions');
    await expect(page.locator('main').getByRole('button', { name: '新建会话' })).toBeVisible({ timeout: 5000 });

    await page.locator('main').getByRole('button', { name: '新建会话' }).click();
    await expect(page.getByRole('heading', { name: '新建会话' })).toBeVisible();

    const select = page.locator('#controller');
    await expect(select).toBeVisible();
    await expect(select.locator('option')).toHaveCount(2); // placeholder + 1 controller
    await expect(select.locator('option').nth(1)).toContainText('e2e-test-host');

    await page.getByRole('button', { name: '取消' }).click();
    disconnect();
  });

  test('should create session and navigate to session detail', { tag: '@smoke' }, async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerController(rawKey);
    const ws = await createWorkspace(page, controllerId, `/tmp/e2e-session-${Math.random().toString(36).slice(2, 8)}`, token);
    await loginViaUI(page, username);
    await page.goto('/sessions');
    await expect(page.locator('main').getByRole('button', { name: '新建会话' })).toBeVisible({ timeout: 5000 });

    await page.locator('main').getByRole('button', { name: '新建会话' }).click();
    await page.locator('#controller').selectOption({ index: 1 });
    await expect(page.getByRole('button', { name: '创建会话' })).toBeEnabled({ timeout: 10000 });
    await page.getByRole('button', { name: '创建会话' }).click();

    await expect(page).toHaveURL(/\/sessions\/[a-f0-9]+/, { timeout: 10000 });
    disconnect();
  });

  test('should show session detail page structure', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerController(rawKey);
    const ws = await createWorkspace(page, controllerId, `/tmp/e2e-session-${Math.random().toString(36).slice(2, 8)}`, token);
    await loginViaUI(page, username);
    await page.goto('/sessions');
    await expect(page.locator('main').getByRole('button', { name: '新建会话' })).toBeVisible({ timeout: 5000 });

    await page.locator('main').getByRole('button', { name: '新建会话' }).click();
    await page.locator('#controller').selectOption({ index: 1 });
    await expect(page.getByRole('button', { name: '创建会话' })).toBeEnabled({ timeout: 10000 });
    await page.getByRole('button', { name: '创建会话' }).click();
    await expect(page).toHaveURL(/\/sessions\/[a-f0-9]+/, { timeout: 10000 });

    await expect(page.getByText('e2e-test-host').first()).toBeVisible();
    await expect(page.locator('textarea')).toBeVisible();
    // 默认折叠为紧凑单行输入：完整工具栏与发送按钮不在可访问树中
    await expect(page.getByTestId('input-box')).toHaveAttribute('data-presentation', 'collapsed');
    await expect(page.getByTestId('input-island-footer')).toHaveAttribute('aria-hidden', 'true');
    await expect(page.getByTestId('input-island-footer')).toHaveAttribute('inert', '');
    await expect(page.getByRole('button', { name: /发送/ })).toHaveCount(0);
    // 聚焦/点击输入框展开完整编辑区
    await page.locator('textarea').click();
    await expect(page.getByTestId('input-box')).toHaveAttribute('data-presentation', 'expanded');
    await expect(page.getByRole('button', { name: /发送/ })).toBeVisible();
    await expect(page.getByTestId('session-header-desktop-more')).toBeVisible();

    disconnect();
  });

  test('should disable input when session is not running', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerController(rawKey);
    const ws = await createWorkspace(page, controllerId, `/tmp/e2e-session-${Math.random().toString(36).slice(2, 8)}`, token);
    await loginViaUI(page, username);
    await page.goto('/sessions');
    await expect(page.locator('main').getByRole('button', { name: '新建会话' })).toBeVisible({ timeout: 5000 });

    await page.locator('main').getByRole('button', { name: '新建会话' }).click();
    await page.locator('#controller').selectOption({ index: 1 });
    await expect(page.getByRole('button', { name: '创建会话' })).toBeEnabled({ timeout: 10000 });
    await page.getByRole('button', { name: '创建会话' }).click();
    await expect(page).toHaveURL(/\/sessions\/[a-f0-9]+/, { timeout: 10000 });

    const textarea = page.locator('textarea');
    // Session may have already transitioned to 'idling' via SSE, in which case input is enabled
    const statusBadge = page.locator('[data-testid="session-status-badge"]');
    const statusText = await statusBadge.textContent();
    if (statusText !== '空闲' && statusText !== '工作中') {
      await expect(textarea).toBeDisabled();
      await expect(textarea).toHaveAttribute('placeholder', '会话未激活，暂不可发送');
      // 非只读但暂不可发送：保持折叠，聚焦/点击不展开无效工具区
      await expect(page.getByTestId('input-box')).toHaveAttribute('data-presentation', 'collapsed');
      await expect(page.getByTestId('input-island-footer')).toHaveAttribute('aria-hidden', 'true');
      await textarea.focus().catch(() => {});
      await expect(page.getByTestId('input-box')).toHaveAttribute('data-presentation', 'collapsed');
      await expect(page.getByRole('button', { name: /发送/ })).toHaveCount(0);
    }

    disconnect();
  });

  test('should show session status badge', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerController(rawKey);
    const ws = await createWorkspace(page, controllerId, `/tmp/e2e-session-${Math.random().toString(36).slice(2, 8)}`, token);
    await loginViaUI(page, username);
    await page.goto('/sessions');
    await expect(page.locator('main').getByRole('button', { name: '新建会话' })).toBeVisible({ timeout: 5000 });

    await page.locator('main').getByRole('button', { name: '新建会话' }).click();
    await page.locator('#controller').selectOption({ index: 1 });
    await expect(page.getByRole('button', { name: '创建会话' })).toBeEnabled({ timeout: 10000 });
    await page.getByRole('button', { name: '创建会话' }).click();
    await expect(page).toHaveURL(/\/sessions\/[a-f0-9]+/, { timeout: 10000 });

    const statusBadge = page.locator('[data-testid="session-status-badge"]');
    await expect(statusBadge).toBeVisible();
    const statusText = await statusBadge.textContent();
    expect(['创建中', '连接中', '工作中', '空闲']).toContain(statusText);

    disconnect();
  });

  test('should close session and update status', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerController(rawKey);
    const ws = await createWorkspace(page, controllerId, `/tmp/e2e-session-${Math.random().toString(36).slice(2, 8)}`, token);
    await loginViaUI(page, username);
    await page.goto('/sessions');
    await expect(page.locator('main').getByRole('button', { name: '新建会话' })).toBeVisible({ timeout: 5000 });

    await page.locator('main').getByRole('button', { name: '新建会话' }).click();
    await page.locator('#controller').selectOption({ index: 1 });
    await expect(page.getByRole('button', { name: '创建会话' })).toBeEnabled({ timeout: 10000 });
    await page.getByRole('button', { name: '创建会话' }).click();
    await expect(page).toHaveURL(/\/sessions\/[a-f0-9]+/, { timeout: 10000 });

    await page.getByTestId('session-header-desktop-more').click();
    await page.getByTestId('session-header-close').click();
    await expect(page.locator('[data-testid="session-status-badge"]')).toContainText('已结束', { timeout: 5000 });
    await expect(page.locator('textarea')).toBeDisabled();
    await expect(page.getByRole('button', { name: '关闭' })).not.toBeVisible();

    disconnect();
  });

  test('should delete session and navigate back', async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const { controllerId, disconnect } = await registerController(rawKey);
    const ws = await createWorkspace(page, controllerId, `/tmp/e2e-session-${Math.random().toString(36).slice(2, 8)}`, token);
    await loginViaUI(page, username);
    await page.goto('/sessions');
    await expect(page.locator('main').getByRole('button', { name: '新建会话' })).toBeVisible({ timeout: 5000 });

    await page.locator('main').getByRole('button', { name: '新建会话' }).click();
    await page.locator('#controller').selectOption({ index: 1 });
    await expect(page.getByRole('button', { name: '创建会话' })).toBeEnabled({ timeout: 10000 });
    await page.getByRole('button', { name: '创建会话' }).click();
    await expect(page).toHaveURL(/\/sessions\/[a-f0-9]+/, { timeout: 10000 });

    // 会话详情页即可删除；侧边栏由 15s 轮询更新，不再把「立刻出现链接」作为删除前置条件。
    page.on('dialog', (dialog) => dialog.accept());
    await page.getByTestId('session-header-desktop-more').click();
    await page.getByTestId('session-header-delete').click();
    await expect(page).toHaveURL('/sessions', { timeout: 5000 });
    // 删除后会话详情页已退出，列表空态可见
    await expect(page.getByText('暂无会话')).toBeVisible();

    disconnect();
  });

  test('should redirect unauthenticated user to login', async ({ page }) => {
    await page.goto('/sessions');
    await expect(page.locator('[data-slot="card-title"]')).toContainText('登录', { timeout: 5000 });
  });

  // -------------------------------------------------------------------------
  // Phase 10：默认 MCP / 控制器默认 MCP / 模式模型前置选择与刷新
  // -------------------------------------------------------------------------
  const MONGO_URI = process.env.MONGODB_URI;

  async function phase10Db(): Promise<mongoose.mongo.Db | null> {
    if (!MONGO_URI) return null;
    if (mongoose.connection.readyState === 0) await mongoose.connect(MONGO_URI);
    return mongoose.connection.db ?? null;
  }

  async function waitForStart(
    starts: Array<{ mcpEndpoint?: { serverNames: string[] }; modeId?: string; modelId?: string }>,
    timeoutMs = 15000,
  ) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (starts.length > 0) return starts[starts.length - 1];
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('acp:start not received');
  }

  test('P10-S5: 默认 MCP 全选，全部取消后新会话不注入 MCP', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const controller = await registerController(rawKey);
    await createWorkspace(
      page,
      controller.controllerId,
      `/tmp/e2e-mcp-${Math.random().toString(36).slice(2, 8)}`,
      token,
    );
    await loginViaUI(page, username);
    await page.goto('/sessions');
    await page.locator('main').getByRole('button', { name: '新建会话' }).click();

    const dialog = page.getByRole('dialog');
    await dialog.locator('#controller').selectOption({ index: 1 });
    await expect(dialog.getByText(/默认注入全部已启用的 MCP/)).toBeVisible({ timeout: 15000 });

    const adminLabel = dialog.locator('label', { hasText: 'agent-workflow-admin-tools' });
    const adminCheckbox = adminLabel.getByRole('checkbox');
    await expect(adminCheckbox).toBeChecked();
    await adminCheckbox.uncheck();

    await expect(page.getByRole('button', { name: '创建会话' })).toBeEnabled({ timeout: 10000 });
    await page.getByRole('button', { name: '创建会话' }).click();
    await expect(page).toHaveURL(/\/sessions\/[a-f0-9]+/, { timeout: 15000 });

    const start = await waitForStart(controller.starts);
    expect(start.mcpEndpoint?.serverNames ?? []).not.toContain('agent-workflow-admin-tools');
    controller.disconnect();
  });

  test('P10-S6: 控制器默认 MCP 子集在新建会话中生效', async ({ page }) => {
    test.skip(!MONGO_URI, '需要 MONGODB_URI 以预置第二个 MCP 服务');
    const { token, username } = await registerUser(page);
    const meRes = await gqlRequest(page, `query { me { id } }`, undefined, token);
    const userId = (await meRes.json()).data.me.id as string;
    const { rawKey } = await createControllerKey(page, token);
    const controller = await registerController(rawKey);
    await createWorkspace(
      page,
      controller.controllerId,
      `/tmp/e2e-mcp-subset-${Math.random().toString(36).slice(2, 8)}`,
      token,
    );

    // 触发平台内置 admin-tools 注册，再额外插入一个可选项
    const listRes = await gqlRequest(page, `query { mcpServers { id name } }`, undefined, token);
    const listBody = await listRes.json();
    const admin = (listBody.data.mcpServers as Array<{ id: string; name: string }>).find(
      (server) => server.name === 'agent-workflow-admin-tools',
    );
    expect(admin).toBeTruthy();

    const db = (await phase10Db())!;
    const extraId = new mongoose.Types.ObjectId();
    // Mongoose 模型 McpServer 的实际集合名是 `mcpservers`（非 camelCase）
    await db.collection('mcpservers').insertOne({
      _id: extraId,
      // McpServer.userId 在 schema 中是 String，直写字符串与 GraphQL 查询一致
      userId,
      tenantId: userId, // 多租户一期：McpServer.tenantId 对齐 userId 的 String 类型
      name: 'e2e-extra-mcp',
      transport: 'registered_proxy',
      source: 'manual',
      enabled: true,
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // 自检：直写后 GraphQL 必须能读到（userId 类型/字段完整性问题在此暴露）
    const verifyRes = await gqlRequest(page, `query { mcpServers { name } }`, undefined, token);
    const verifyNames = ((await verifyRes.json()).data.mcpServers as Array<{ name: string }>).map(
      (server) => server.name,
    );
    expect(verifyNames).toContain('e2e-extra-mcp');

    const saveRes = await gqlRequest(
      page,
      `mutation($controllerId: ID!, $useAllEnabled: Boolean!, $serverIds: [ID!]) {
        setControllerDefaultMcp(controllerId: $controllerId, useAllEnabled: $useAllEnabled, serverIds: $serverIds) {
          id defaultMcp { useAllEnabled serverIds }
        }
      }`,
      { controllerId: controller.controllerId, useAllEnabled: false, serverIds: [admin!.id] },
      token,
    );
    expect((await saveRes.json()).errors).toBeUndefined();

    try {
      await loginViaUI(page, username);
      await page.goto('/sessions');
      await page.locator('main').getByRole('button', { name: '新建会话' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.locator('#controller').selectOption({ index: 1 });
      await expect(dialog.getByText(/按控制器默认设置预选/)).toBeVisible({ timeout: 15000 });

      await expect(dialog.locator('label', { hasText: 'agent-workflow-admin-tools' }).getByRole('checkbox')).toBeChecked();
      await expect(dialog.locator('label', { hasText: 'e2e-extra-mcp' }).getByRole('checkbox')).not.toBeChecked();

      await page.getByRole('button', { name: '创建会话' }).click();
      await expect(page).toHaveURL(/\/sessions\/[a-f0-9]+/, { timeout: 15000 });
      const start = await waitForStart(controller.starts);
      expect(start.mcpEndpoint?.serverNames).toContain('agent-workflow-admin-tools');
      expect(start.mcpEndpoint?.serverNames).not.toContain('e2e-extra-mcp');
    } finally {
      await db.collection('mcpservers').deleteOne({ _id: extraId });
      controller.disconnect();
    }
  });

  test('P10-S7: 模式/模型前置选择与刷新按钮，会话详情回显所选值', async ({ page }) => {
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const controller = await registerController(rawKey);
    await createWorkspace(
      page,
      controller.controllerId,
      `/tmp/e2e-mode-${Math.random().toString(36).slice(2, 8)}`,
      token,
    );
    await loginViaUI(page, username);
    await page.goto('/sessions');
    await page.locator('main').getByRole('button', { name: '新建会话' }).click();

    const dialog = page.getByRole('dialog');
    await dialog.locator('#controller').selectOption({ index: 1 });
    const modeTrigger = dialog.locator('[data-slot="select-trigger"][aria-label="模式"]');
    await expect(modeTrigger).toBeVisible({ timeout: 30000 });

    // 刷新按钮：清缓存后重新探测，下拉出现 v2 选项
    controller.setOptionsVersion(2);
    await dialog.getByRole('button', { name: '刷新', exact: true }).click();
    await modeTrigger.click();
    await expect(page.getByRole('option', { name: 'Mode v2' })).toBeVisible({ timeout: 15000 });
    await page.getByRole('option', { name: 'Mode v2' }).click();

    const modelTrigger = dialog.locator('[data-slot="select-trigger"][aria-label="模型"]');
    await modelTrigger.click();
    await expect(page.getByRole('option', { name: 'Model v2' })).toBeVisible();
    await page.getByRole('option', { name: 'Model v2' }).click();

    await page.getByRole('button', { name: '创建会话' }).click();
    await expect(page).toHaveURL(/\/sessions\/[a-f0-9]+/, { timeout: 15000 });

    const start = await waitForStart(controller.starts);
    expect(start.modeId).toBe('mode-v2');
    expect(start.modelId).toBe('model-v2');
    await expect(page.getByText('Mode v2', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Model v2', { exact: true }).first()).toBeVisible();
    controller.disconnect();
  });
});
