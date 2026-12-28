import { test, expect } from '@playwright/test';
import { createHmac } from 'node:crypto';
import {
  FRONT_USER_PASSWORD,
  createFrontUser,
} from './helpers.js';

const TEST_PASS = FRONT_USER_PASSWORD;
const API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const AGENT_API_BASE = API_URL.replace(/\/graphql\/?$/, '');

async function loginViaUI(page: import('@playwright/test').Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', TEST_PASS);
  await page.click('button[type="submit"]');
  await expect(page.locator('nav[aria-label="侧边栏导航"]')).toBeVisible({ timeout: 10000 });
}

async function gql(
  page: import('@playwright/test').Page,
  query: string,
  token: string,
  variables?: Record<string, unknown>,
  workspaceId?: string,
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  const res = await page.request.post(API_URL, { headers, data: { query, variables } });
  const body = (await res.json()) as {
    data?: Record<string, any>;
    errors?: Array<{ message: string }>;
  };
  if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join('; '));
  return body.data ?? {};
}

function uniqueSuffix(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

async function createWechatConnectionViaGql(
  page: import('@playwright/test').Page,
  token: string,
  name: string,
): Promise<string> {
  const data = await gql(
    page,
    `mutation CreateImAppConnection($input: CreateImAppConnectionInput!) {
      createImAppConnection(input: $input) { id }
    }`,
    token,
    { input: { platform: 'WECHAT', name, mode: 'ILINK_POLLING', credentials: [] } },
  );
  return data.createImAppConnection.id as string;
}

async function createSlackConnectionViaGql(
  page: import('@playwright/test').Page,
  token: string,
  name: string,
): Promise<string> {
  const data = await gql(
    page,
    `mutation CreateImAppConnection($input: CreateImAppConnectionInput!) {
      createImAppConnection(input: $input) { id }
    }`,
    token,
    {
      input: {
        platform: 'SLACK',
        name,
        mode: 'EVENTS_API',
        credentials: [
          { key: 'botToken', secret: 'xoxb-e2e-fake' },
          { key: 'signingSecret', secret: 'e2e-signing-secret' },
        ],
      },
    },
  );
  return data.createImAppConnection.id as string;
}

test.describe('IM 集成黄金路径 E2E', () => {
  test('个人租户 admin 可配置接入并从「我的 IM 账号」生成绑定码、绑定与解绑', { tag: '@smoke' }, async ({ page }) => {
    const suffix = uniqueSuffix();
    const user = await createFrontUser(page, { prefix: 'imset' });
    await loginViaUI(page, user.username);
    await page.goto('/settings?category=im');

    await expect(page.getByTestId('im-integration-section')).toBeVisible();
    await expect(page.getByRole('tab', { name: '接入配置' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '我的 IM 账号' })).toBeVisible();

    // 创建个人微信通道（无凭据），执行连通测试与启停。
    const wechatName = `个人微信通道-${suffix}`;
    await page.getByTestId('im-create-connection').click();
    await expect(page.getByTestId('im-app-connection-dialog')).toBeVisible();
    await page.getByLabel('平台', { exact: true }).selectOption('WECHAT');
    await page.getByLabel('接入名称', { exact: true }).fill(wechatName);
    await expect(page.getByTestId('im-wechat-channel-hint')).toBeVisible();
    await page.getByTestId('im-connection-submit').click();
    await expect(page.getByTestId('im-app-connection-dialog')).not.toBeVisible();

    const wechatCard = page.locator('[data-testid^="im-connection-card-"]', {
      hasText: wechatName,
    });
    await expect(wechatCard).toBeVisible();
    await expect(wechatCard).toContainText('个人微信');
    await expect(wechatCard).toContainText(/无需租户凭据/);

    await wechatCard.getByRole('button', { name: '连通测试' }).click();
    await expect(wechatCard.locator('[data-testid^="im-test-result-"]')).toBeVisible();
    await expect(wechatCard.locator('[data-testid^="im-test-result-"]')).toContainText(
      /通道配置有效|连通性测试成功/,
    );

    const wechatSwitch = wechatCard.getByRole('switch');
    await wechatSwitch.click();
    await expect(wechatCard).toContainText('已停用');
    await wechatSwitch.click();
    await expect(wechatCard).toContainText('已启用');

    // 创建 Slack EVENTS_API 接入，用于成员绑定码与 /zag link 回调绑定。
    const slackName = `Slack接入-${suffix}`;
    await page.getByTestId('im-create-connection').click();
    await expect(page.getByTestId('im-app-connection-dialog')).toBeVisible();
    await page.getByLabel('平台', { exact: true }).selectOption('SLACK');
    await page.getByLabel('接入名称', { exact: true }).fill(slackName);
    await page.getByLabel('Bot Token', { exact: true }).fill('xoxb-e2e-fake');
    await page.getByLabel('Signing Secret', { exact: true }).fill('e2e-signing-secret');
    await page.getByTestId('im-connection-submit').click();
    await expect(page.getByTestId('im-app-connection-dialog')).not.toBeVisible();
    await expect(
      page.locator('[data-testid^="im-connection-card-"]', { hasText: slackName }),
    ).toBeVisible();

    // 管理员/个人租户用户切换到「我的 IM 账号」生成绑定码。
    await page.getByTestId('im-tab-account').click();
    await expect(page.getByTestId('im-member-binding-section')).toBeVisible();
    const slackAppCard = page.locator('[data-testid^="im-bindable-app-"]', {
      hasText: slackName,
    });
    await expect(slackAppCard).toBeVisible();
    await slackAppCard.getByRole('button', { name: '生成绑定码' }).click();
    await expect(page.getByTestId('im-link-code-dialog')).toBeVisible();
    const linkCode = (await page.getByTestId('im-link-code-value').innerText()).trim();
    expect(linkCode.length).toBeGreaterThan(0);
    await page
      .getByTestId('im-link-code-dialog')
      .getByRole('button', { name: '关闭' })
      .first()
      .click();
    await expect(page.getByTestId('im-link-code-dialog')).not.toBeVisible();

    const connections = await gql(
      page,
      `query { imAppConnections { id name } }`,
      user.token,
    );
    const slackConnection = (connections.imAppConnections as Array<{ id: string; name: string }>)
      .find((item) => item.name === slackName);
    expect(slackConnection).toBeTruthy();

    // 模拟 Slack /zag link 入站事件完成显式绑定。
    const externalUserId = `U-E2E-${suffix}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const rawBody = Buffer.from(
      JSON.stringify({
        type: 'event_callback',
        event_id: `Ev-imset-${suffix}`,
        team_id: 'T-E2E',
        event: {
          type: 'message',
          user: externalUserId,
          channel: `D-${suffix}`,
          channel_type: 'im',
          text: `/zag link ${linkCode}`,
          ts: `${Date.now()}.1`,
        },
      }),
      'utf8',
    );
    const signature =
      'v0=' +
      createHmac('sha256', 'e2e-signing-secret')
        .update(`v0:${timestamp}:${rawBody.toString('utf8')}`)
        .digest('hex');
    const callbackRes = await fetch(
      `${AGENT_API_BASE}/api/im/${slackConnection!.id}/slack/events`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-slack-signature': signature,
          'x-slack-request-timestamp': timestamp,
        },
        body: rawBody,
      },
    );
    expect(callbackRes.status).toBe(200);

    await expect
      .poll(
        async () => {
          const bindingsData = await gql(
            page,
            `query { imUserBindings { externalUserId status } }`,
            user.token,
          );
          return (bindingsData.imUserBindings as Array<{ externalUserId: string; status: string }>)
            .some((binding) => binding.externalUserId === externalUserId && binding.status === 'ACTIVE');
        },
        { timeout: 15000 },
      )
      .toBe(true);

    await page.getByTestId('im-bindings-refresh').click();
    const bindingCard = page.locator('[data-testid^="im-user-binding-"]', {
      hasText: externalUserId,
    });
    await expect(bindingCard).toBeVisible();
    await expect(bindingCard).toContainText('已绑定');

    // 解绑二次确认并刷新结果。
    await bindingCard.getByRole('button', { name: '解绑' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: '确认解绑' }).click();
    await expect(page.getByText('已解绑 IM 账号')).toBeVisible();
    await expect(bindingCard).toContainText('已解绑');
  });

  test('Bot 详情页「绑定 IM 频道」支持公开频道强制脱敏、个人微信默认私聊与测试消息', { tag: '@smoke' }, async ({ page }) => {
    const suffix = uniqueSuffix();
    const user = await createFrontUser(page, { prefix: 'imbot' });
    await loginViaUI(page, user.username);

    const workspaceData = await gql(page, `query { myWorkspaces { id type } }`, user.token);
    const workspaces = workspaceData.myWorkspaces as Array<{ id: string; type: string }>;
    const workspaceId = workspaces.find((workspace) => workspace.type !== 'global')?.id ?? workspaces[0]?.id;
    expect(workspaceId).toBeTruthy();

    const slackName = `Slack公开频道接入-${suffix}`;
    const wechatName = `个人微信默认私聊接入-${suffix}`;
    const slackConnectionId = await createSlackConnectionViaGql(page, user.token, slackName);
    const wechatConnectionId = await createWechatConnectionViaGql(page, user.token, wechatName);

    const botData = await gql(
      page,
      `mutation CreateBot($input: CreateBotInput!) {
        createBot(input: $input) { id name slug }
      }`,
      user.token,
      {
        input: {
          scope: 'WORKSPACE',
          slug: `e2e-im-bot-${suffix}`,
          name: `IM 频道测试 Bot ${suffix}`,
          runtimeMode: 'HOSTED',
        },
      },
      workspaceId!,
    );
    const botId = botData.createBot.id as string;

    await page.goto(`/bots/${botId}`);
    await expect(page.getByTestId('bot-detail-page')).toBeVisible({ timeout: 10000 });
    await page.getByTestId('bot-detail-tab-im').click();
    await expect(page.getByTestId('bot-im-channel-bindings-panel')).toBeVisible();

    // 公开频道：默认私聊勾选框禁用、脱敏强制开启且不可关闭。
    await page.getByTestId('bot-im-binding-create').click();
    await expect(page.getByTestId('im-channel-binding-dialog')).toBeVisible();
    await page.getByLabel('IM 平台接入', { exact: true }).selectOption(slackConnectionId);
    await page.getByLabel('路由类型', { exact: true }).selectOption('CHANNEL');
    await page.getByLabel('频道/群组名称', { exact: true }).fill('E2E 公开频道');
    await page.getByLabel('频道/私聊标识', { exact: true }).fill(`C-E2E-${suffix}`);
    const defaultDmCheckbox = page.getByRole('checkbox', {
      name: '默认私聊（所有未单独绑定的私聊）',
    });
    const redactSwitch = page.getByRole('switch', { name: '脱敏敏感内容' });
    await expect(defaultDmCheckbox).toBeDisabled();
    await expect(redactSwitch).toHaveAttribute('aria-checked', 'true');
    await expect(redactSwitch).toBeDisabled();
    await page.getByTestId('im-channel-binding-submit').click();
    await expect(page.getByTestId('im-channel-binding-dialog')).not.toBeVisible();

    const publicChannelCard = page
      .locator('[data-testid^="bot-im-binding-"]', { hasText: 'E2E 公开频道' })
      .first();
    await expect(publicChannelCard).toBeVisible();
    await expect(publicChannelCard).toContainText('频道');
    await expect(publicChannelCard).toContainText('强制脱敏');

    // 个人微信：默认私聊自动勾选，channelId 固定为 `*`。
    await page.getByTestId('bot-im-binding-create').click();
    await expect(page.getByTestId('im-channel-binding-dialog')).toBeVisible();
    await page.getByLabel('IM 平台接入', { exact: true }).selectOption(wechatConnectionId);
    await expect(page.getByLabel('路由类型', { exact: true })).toHaveValue('DM');
    const wechatDefaultDm = page.getByRole('checkbox', {
      name: '默认私聊（所有未单独绑定的私聊）',
    });
    await expect(wechatDefaultDm).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByLabel('频道/私聊标识', { exact: true })).toHaveValue('*');
    await expect(page.getByLabel('频道/私聊标识', { exact: true })).toBeDisabled();
    await page.getByLabel('频道/群组名称', { exact: true }).fill('个人微信私聊');
    await page.getByTestId('im-channel-binding-submit').click();
    await expect(page.getByTestId('im-channel-binding-dialog')).not.toBeVisible();

    const wechatCard = page
      .locator('[data-testid^="bot-im-binding-"]', { hasText: '个人微信私聊' })
      .first();
    await expect(wechatCard).toBeVisible();
    await expect(wechatCard).toContainText('默认私聊');
    await expect(wechatCard).toContainText('标识：*');

    // 默认私聊测试消息：当前用户未绑定个人微信，内联返回可读中文错误。
    await wechatCard.getByRole('button', { name: '测试消息' }).click();
    const testResult = wechatCard.locator('[data-testid^="bot-im-binding-test-result-"]');
    await expect(testResult).toBeVisible();
    await expect(testResult).toContainText(/默认私聊路由需当前用户已绑定该平台账号|测试消息/);
  });
});
