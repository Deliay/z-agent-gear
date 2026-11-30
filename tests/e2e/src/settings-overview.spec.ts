import { test, expect, type Page } from '@playwright/test';
import { registerUser, loginViaUI } from './helpers';

const sidebarSel = 'nav[aria-label="侧边栏导航"]';

interface GraphqlCall {
  operation: string;
  query: string;
}

/** 记录 /graphql 请求（operationName 从 postData 里粗提取 query 名） */
async function recordGraphqlCalls(page: Page): Promise<() => GraphqlCall[]> {
  const calls: GraphqlCall[] = [];
  await page.route('**/graphql', async (route) => {
    const post = route.request().postData() ?? '';
    try {
      const body = JSON.parse(post) as { query?: string };
      const query = body.query ?? '';
      const operation = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? '';
      calls.push({ operation, query });
    } catch {
      // 非 JSON（如预检）忽略
    }
    await route.continue();
  });
  return () => calls;
}

test.describe('设置页聚合（E2E-SET1）', () => {
  test('设置页打开仅 1 次 SETTINGS_OVERVIEW，各区块无独立只读查询', async ({ page }) => {
    test.setTimeout(60000);
    const { username } = await registerUser(page, { prefix: 'set' });
    await loginViaUI(page, username);
    await page.locator(sidebarSel).waitFor({ timeout: 15000 });

    const getCalls = await recordGraphqlCalls(page);
    // v2 设置入口为 ActivityRail「设置中心」按钮（旧侧边栏 Settings 链接已移除）
    await page.getByRole('button', { name: '设置中心' }).click();
    await expect(page.getByRole('heading', { name: '设置中心', exact: true })).toBeVisible({
      timeout: 15000,
    });
    // 等待 SETTINGS_OVERVIEW 完成 + 区块渲染（MCP 分类）
    const categoryRail = page.locator('[data-testid="settings-category-rail"]');
    await categoryRail.locator('button[data-category="mcp"]').click();
    await expect(page.getByRole('heading', { name: 'MCP 管理' })).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(1500);

    const calls = getCalls();
    const settingsCalls = calls.filter((call) => call.operation === 'SettingsOverview');
    expect(settingsCalls).toHaveLength(1);

    // 区块级只读查询已移除（工作区/模型/控制器/commit/第三方登录等）
    for (const operation of [
      'GetProviders',
      'GetModels',
      'GetControllers',
      'GetMcpServers',
      'GetValutEntries',
      'GetCustomMcpServers',
      'GetCustomTools',
      'GetGithubAccounts',
      'GetGithubAppUrl',
      'GetMyExternalLogins',
      'AuthProviders',
      'CloudStorageCapabilities',
      'CloudStorages',
      'GetCommitSettings',
      'GetPersonalGithubAccounts',
    ]) {
      expect(
        calls.some((call) => call.operation === operation),
        `不应再发起 ${operation}`,
      ).toBe(false);
    }

    // 请求总量 ≤3（1 次聚合 + 少量按需）；排除首页 15s 轮询噪声
    const nonHomeCalls = calls.filter((call) => call.operation !== 'HomeOverview');
    expect(nonHomeCalls.length).toBeLessThanOrEqual(3);

    // 区块内容完整（空态也可）：v2 为 7 分类主从视图，逐分类进入断言（数据同源单次 SETTINGS_OVERVIEW）
    await categoryRail.locator('button[data-category="models"]').click();
    await expect(page.locator('#provider-section')).toBeVisible();
    await expect(page.locator('#model-section')).toBeVisible();
    await categoryRail.locator('button[data-category="controllers"]').click();
    await expect(page.locator('#controller-section')).toBeVisible();
    await categoryRail.locator('button[data-category="workflows"]').click();
    await expect(page.locator('#workflow-section')).toBeVisible();

    // 操作后即时更新：保存 Git 设置 → mutation refetchQueries 触发第二次 SETTINGS_OVERVIEW
    await categoryRail.locator('button[data-category="git"]').click();
    await page.getByRole('button', { name: '保存 Git 设置' }).click();
    await expect
      .poll(
        async () => getCalls().filter((call) => call.operation === 'SettingsOverview').length,
        { timeout: 15000, intervals: [500] },
      )
      .toBeGreaterThanOrEqual(2);
  });
});
