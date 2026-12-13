import { test, expect, type Page } from '@playwright/test';
import {
  createControllerKey,
  createWorkspace,
  loginViaUI,
  registerController,
  registerUser,
  type FakeController,
} from './helpers';

/**
 * 非云专属能力对本地控制器开放（E2E-LCP1/2/4/7，需求 #613）。
 *
 * 前置：Aspire 全量（agent-web / agent-api / controller-api）。fake controller 以 `type=local` 注册
 * （无云电脑），应答 `knowledge-bases:scan` / `workflow-templates:scan`（fixture 与 agent-gear 真实回包同形态）。
 * 云电脑零回归由既有 `cloud-host-repo-workflow.spec.ts` / `repo-knowledge-base.spec.ts` 覆盖（E2E-LCP6）。
 */

const SCAN_FIXTURE = {
  success: true,
  sources: [
    {
      source: 'zag',
      knowledgeBases: [
        {
          folder: 'local-rules',
          schema: '{"name":"本地规范","description":"本地控制器知识库"}',
          documents: [{ path: 'guide.md', content: '# 本地指南' }],
          truncated: false,
        },
      ],
      truncated: false,
    },
  ],
  truncated: false,
};

const VALID_TEMPLATE = JSON.stringify({
  name: '本地项目流程',
  description: '本地控制器项目模板',
  nodes: [
    {
      nodeKey: 'requirement',
      type: 'HUMAN',
      name: '产品需求',
      stage: '需求',
      dependsOn: [],
      requiresWorktree: false,
    },
    {
      nodeKey: 'design',
      type: 'AI',
      name: '技术方案',
      stage: '设计',
      prompts: ['产出技术方案'],
      artifactTitles: ['技术方案文档'],
      dependsOn: ['requirement'],
      requiresWorktree: false,
    },
  ],
});

interface LocalFixture {
  controllerId: string;
  workspaceId: string;
  workspace2Id: string;
  username: string;
  fake: FakeController;
}

async function setupLocalFixture(page: Page): Promise<LocalFixture> {
  const user = await registerUser(page);
  const { rawKey } = await createControllerKey(page, user.token);
  const fake = await registerController(rawKey, {
    version: '2.19.0',
    repoKnowledgeBases: SCAN_FIXTURE,
    workflowTemplates: [{ fileName: 'local.json', content: VALID_TEMPLATE }],
  });
  const workspace = await createWorkspace(page, fake.controllerId, '/home/fake/local-project', user.token);
  const workspace2 = await createWorkspace(
    page,
    fake.controllerId,
    '/home/fake/local-project-2',
    user.token,
  );
  return {
    controllerId: fake.controllerId,
    workspaceId: workspace.id,
    workspace2Id: workspace2.id,
    username: user.username,
    fake,
  };
}

test.describe('本地控制器能力开放', () => {
  test('E2E-LCP1 本地项目工作区展开仓库知识库并阅读文档', async ({ page }) => {
    const fixture = await setupLocalFixture(page);
    try {
      await loginViaUI(page, fixture.username);
      await page.getByRole('button', { name: '聚焦知识库分区' }).click();
      await expect(page.getByTestId('sidebar-section-content-knowledgeBases')).toBeVisible();
      await expect(page.getByTestId('repo-knowledge-base-section')).toBeVisible({ timeout: 15000 });

      const host = page.getByTestId(`repo-kb-host-${fixture.workspaceId}`);
      const host2 = page.getByTestId(`repo-kb-host-${fixture.workspace2Id}`);
      await expect(host).toBeVisible();
      await expect(host2).toBeVisible();
      await expect(host).toContainText('local-project');
      await expect(host2).toContainText('local-project-2');
      await host.getByRole('button').first().click();

      const library = page.getByText('本地规范');
      await expect(library).toBeVisible({ timeout: 15000 });
      await library.click();
      const doc = page.getByText('本地指南');
      await expect(doc).toBeVisible({ timeout: 15000 });
      await doc.click();
      await expect(page.getByText('# 本地指南').or(page.getByText('本地指南')).first()).toBeVisible({
        timeout: 15000,
      });
    } finally {
      fixture.fake.disconnect();
    }
  });

  test('E2E-LCP2 本地控制器检测并配置项目工作流模板', async ({ page }) => {
    const fixture = await setupLocalFixture(page);
    try {
      await loginViaUI(page, fixture.username);
      await page.goto(`/settings?controllerId=${fixture.controllerId}`);

      await expect(page.getByTestId('config-tab-workflow')).toBeVisible();
      await page.getByTestId('config-tab-workflow').click();
      await expect(page.getByTestId('repo-template-local.json')).toContainText('本地项目流程');

      await page
        .getByTestId('repo-template-local.json')
        .getByRole('button', { name: '配置' })
        .click();
      const dialog = page.getByTestId('configure-repo-workflow-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByLabel('工作流名称')).toHaveValue('本地项目流程');

      // 节点默认折叠：展开后 Agent 配置才在 DOM 中
      await dialog.getByRole('button', { name: '全部展开' }).click();

      await dialog.getByLabel('技术方案 Harness 工具').click();
      await page.getByRole('option', { name: 'opencode', exact: true }).click();
      await dialog.getByRole('button', { name: '保存' }).click();
      await expect(dialog).toBeHidden({ timeout: 15000 });

      // 模板行与已配置行同为「本地项目流程」：断言收敛到已配置行，避免 strict mode 竞态
      const configured = page
        .locator('[data-testid^="repo-configured-"]')
        .filter({ hasText: '本地项目流程' });
      await expect(configured).toBeVisible();
      await expect(configured).toContainText('.zag/workflow/templates/local.json');
    } finally {
      fixture.fake.disconnect();
    }
  });

  test('E2E-LCP4 本地配置页版本信息卡：复制升级命令、无「立即升级」', async ({ page }) => {
    const fixture = await setupLocalFixture(page);
    try {
      await loginViaUI(page, fixture.username);
      await page.goto(`/settings?controllerId=${fixture.controllerId}`);

      const card = page.getByTestId('local-agent-gear-version');
      await expect(card).toBeVisible();
      await expect(card).toContainText('当前版本 2.19.0');
      await expect(card).toContainText('npm i -g agent-gear@latest');
      await expect(page.getByRole('button', { name: '立即升级' })).toHaveCount(0);
    } finally {
      fixture.fake.disconnect();
    }
  });

  test('E2E-LCP7 本地 GitHub 页签仅 Issues 联动（无 GitHub 项目设置入口）', async ({ page }) => {
    const fixture = await setupLocalFixture(page);
    try {
      await loginViaUI(page, fixture.username);
      await page.goto(`/settings?controllerId=${fixture.controllerId}`);

      await expect(page.getByTestId('config-tab-github')).toBeVisible();
      await page.getByTestId('config-tab-github').click();
      await expect(page.getByTestId('issues-linkage-section')).toBeVisible();
      await expect(page.getByRole('button', { name: 'GitHub 项目设置' })).toHaveCount(0);
    } finally {
      fixture.fake.disconnect();
    }
  });
});
