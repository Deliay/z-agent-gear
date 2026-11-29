import { test, expect, type Page } from '@playwright/test';
import mongoose from 'mongoose';
import { loginViaUI, registerUser } from './helpers';

/**
 * 云电脑 GitHub Issues 联动 —— E2E-33 / E2E-34 / E2E-37。
 *
 * fixture 驱动：直接写 Mongo 构造云电脑、已配置工作流与联动配置，
 * 避免依赖真实 K8s 与 GitHub App（标签同步/触发链路见 tests/api T-GHIL/T-GHI）。
 */
const HAS_MONGO = Boolean(process.env.MONGODB_URI);

async function mongoDb(): Promise<mongoose.mongo.Db | null> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  return mongoose.connection.db ?? null;
}

interface Fixture {
  controllerId: mongoose.Types.ObjectId;
  username: string;
  cleanup: () => Promise<void>;
}

async function setupFixture(
  page: Page,
  options: {
    hostStatus?: 'RUNNING' | 'STOPPED';
    workflows: Array<{ name: string; human: boolean }>;
    linkages?: Array<{ labelName: string; repos: string[] }>;
  },
): Promise<Fixture> {
  const { username } = await registerUser(page);
  const db = (await mongoDb())!;
  const userDoc = await db.collection('users').findOne({ username });
  const userId = userDoc!._id;
  // 多租户二期：资源按租户工作区归属（缺省个人全局工作区），缺省会因作用域过滤不可见
  const globalWorkspace = await db
    .collection('workspaces')
    .findOne({ tenantId: userId, type: 'global' });
  expect(globalWorkspace?._id, '个人全局工作区必须存在').toBeTruthy();
  const globalWorkspaceId = globalWorkspace!._id as mongoose.Types.ObjectId;

  const now = new Date();
  const controllerId = new mongoose.Types.ObjectId();
  const hostId = new mongoose.Types.ObjectId();

  const workflowDocs = options.workflows.map((workflow) => ({
    _id: new mongoose.Types.ObjectId(),
    userId,
    tenantId: userId, // 多租户一期：personal 期 tenantId == userId
    controllerId,
    resourceWorkspaceId: globalWorkspaceId,
    name: workflow.name,
    nodes: [
      {
        nodeKey: 'human',
        type: workflow.human ? 'HUMAN' : 'AI',
        name: workflow.name,
        stage: '默认阶段',
        dependsOn: [],
        requiresWorktree: false,
        linkUpstreamPullRequest: false,
      },
    ],
    createdBy: 'HUMAN',
    createdAt: now,
    updatedAt: now,
  }));

  await db.collection('controllers').insertOne({
    _id: controllerId,
    userId,
    tenantId: userId,
    name: `issues-${controllerId.toString()}`,
    hostname: `issues-${controllerId.toString()}`,
    type: 'cloud',
    status: 'offline',
    workspaceId: globalWorkspaceId,
    keyId: new mongoose.Types.ObjectId(),
    version: '2.5.0',
    createdAt: now,
    updatedAt: now,
  });
  await db.collection('cloudhosts').insertOne({
    _id: hostId,
    userId,
    tenantId: userId,
    controllerId,
    name: `issues-host-${controllerId.toString()}`,
    status: options.hostStatus ?? 'RUNNING',
    harnessTypes: ['OPENCODE'],
    keyId: new mongoose.Types.ObjectId(),
    workspaceId: null,
    resourceWorkspaceId: globalWorkspaceId,
    containerId: null,
    defaultSessionId: null,
    startedAt: now,
    readyAt: now,
    stoppedAt: options.hostStatus === 'STOPPED' ? now : null,
    failureReason: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  if (workflowDocs.length > 0) {
    await db.collection('configuredworkflows').insertMany(workflowDocs);
  }
  if (options.linkages?.length) {
    await db.collection('cloud_host_issues_linkages').insertMany(
      options.linkages.map((linkage, index) => ({
        userId,
        tenantId: userId,
        controllerId,
        configuredWorkflowId: workflowDocs[index]?._id ?? workflowDocs[0]?._id,
        configuredWorkflowName: workflowDocs[index]?.name ?? workflowDocs[0]?.name,
        labelName: linkage.labelName,
        labelNameLower: linkage.labelName.toLowerCase(),
        repoFullNames: linkage.repos,
        createdAt: now,
        updatedAt: now,
      })),
    );
  }

  return {
    controllerId,
    username,
    cleanup: async () => {
      await db.collection('cloud_host_issues_linkages').deleteMany({ controllerId });
      await db.collection('configuredworkflows').deleteMany({ controllerId });
      await db.collection('cloudhosts').deleteOne({ _id: hostId });
      await db.collection('controllers').deleteOne({ _id: controllerId });
    },
  };
}

test.describe('Cloud Host Issues linkage', () => {
  test.skip(!HAS_MONGO, '需要 MONGODB_URI 写入联动 fixture');

  test('E2E-33 配置列表与加配置弹窗（标签预填 + 同步提示）', async ({ page }) => {
    const fixture = await setupFixture(page, {
      workflows: [{ name: '开发流程', human: true }],
      linkages: [{ labelName: 'start-开发流程', repos: ['a/b', 'c/d'] }],
    });
    try {
      await loginViaUI(page, fixture.username);
      await page.goto(`/settings?controllerId=${fixture.controllerId.toString()}`);

      await page.getByTestId('config-tab-github').click();
      await expect(page.getByTestId('issues-linkage-section')).toBeVisible();
      await expect(page.getByText('start-开发流程')).toBeVisible();
      await expect(page.getByText('a/b')).toBeVisible();

      await page.getByRole('button', { name: '加Issue联动配置' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByLabel('标签名')).toHaveValue('start-开发流程');
      await expect(dialog.getByTestId('issue-linkage-sync-hint')).toContainText('start-开发流程');
    } finally {
      await fixture.cleanup();
    }
  });

  test('E2E-34 无可用工作流 → 配置工作流入口且禁用保存', async ({ page }) => {
    const fixture = await setupFixture(page, {
      workflows: [{ name: '纯 AI 流程', human: false }],
    });
    try {
      await loginViaUI(page, fixture.username);
      await page.goto(`/settings?controllerId=${fixture.controllerId.toString()}`);

      await page.getByTestId('config-tab-github').click();
      await page.getByRole('button', { name: '加Issue联动配置' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('暂无包含人类节点的工作流。')).toBeVisible();
      await expect(dialog.getByRole('button', { name: '配置工作流' })).toBeVisible();
      await expect(dialog.getByRole('button', { name: '保存配置' })).toBeDisabled();
    } finally {
      await fixture.cleanup();
    }
  });

  test('E2E-37 销毁云电脑时出现标签清理询问（默认不清理）', async ({ page }) => {
    const fixture = await setupFixture(page, {
      hostStatus: 'STOPPED',
      workflows: [{ name: '开发流程', human: true }],
      linkages: [{ labelName: 'start-开发流程', repos: ['a/b'] }],
    });
    try {
      await loginViaUI(page, fixture.username);
      await page.goto(`/settings?controllerId=${fixture.controllerId.toString()}`);

      await page.getByRole('button', { name: '删除云电脑' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByLabel('同时删除已同步到仓库的标签')).toBeVisible();
      await expect(dialog.getByText('同时删除已同步到仓库的标签（1 条配置）')).toBeVisible();

      await dialog.getByRole('button', { name: '确认删除' }).click();
      await expect(page.getByTestId('cloud-host-panel')).toHaveCount(0, { timeout: 15000 });
    } finally {
      await fixture.cleanup();
    }
  });
});

/**
 * E2E-LCP5 本地控制器 Issue 触发：使用联动配置绑定的**已存在项目工作区**，不创建 setup/clone。
 *
 * 事件入口（webhook 验签）由 API 层覆盖；此处直接插入 PENDING_WORKSPACE 触发记录，驱动 agent-api
 * 的 IssuesTriggerRunner（1s 扫描）走本地 prepareWorkspace 分支，并断言未产生任何 setup operation。
 */
async function setupLocalIssueFixture(page: Page): Promise<{
  controllerId: mongoose.Types.ObjectId;
  workspaceId: mongoose.Types.ObjectId;
  linkageId: mongoose.Types.ObjectId;
  username: string;
  cleanup: () => Promise<void>;
}> {
  const { username } = await registerUser(page);
  const db = (await mongoDb())!;
  const userDoc = await db.collection('users').findOne({ username });
  const userId = userDoc!._id;
  const globalWorkspace = await db
    .collection('workspaces')
    .findOne({ tenantId: userId, type: 'global' });
  const globalWorkspaceId = globalWorkspace!._id as mongoose.Types.ObjectId;
  const now = new Date();
  const controllerId = new mongoose.Types.ObjectId();
  const workspaceId = new mongoose.Types.ObjectId();
  const workflowId = new mongoose.Types.ObjectId();
  const linkageId = new mongoose.Types.ObjectId();

  await db.collection('controllers').insertOne({
    _id: controllerId,
    userId,
    tenantId: userId,
    name: `local-issues-${controllerId.toString().slice(-6)}`,
    hostname: `local-issues-${controllerId.toString().slice(-6)}`,
    type: 'local',
    status: 'online',
    keyId: new mongoose.Types.ObjectId(),
    version: '2.19.0',
    workspaceId: globalWorkspaceId,
    createdAt: now,
    updatedAt: now,
  });
  await db.collection('controllerworkspaces').insertOne({
    _id: workspaceId,
    userId,
    tenantId: userId,
    controllerId,
    name: 'local-project',
    path: '/home/fake/local-project',
    isEnabled: true,
    isGitRepo: false,
    createdAt: now,
    updatedAt: now,
  });
  await db.collection('configuredworkflows').insertOne({
    _id: workflowId,
    userId,
    tenantId: userId,
    controllerId,
    resourceWorkspaceId: globalWorkspaceId,
    name: '本地 Issue 流程',
    nodes: [
      {
        nodeKey: 'human',
        type: 'HUMAN',
        name: '需求确认',
        stage: '默认阶段',
        dependsOn: [],
        requiresWorktree: false,
        linkUpstreamPullRequest: false,
      },
    ],
    createdBy: 'HUMAN',
    createdAt: now,
    updatedAt: now,
  });
  await db.collection('cloud_host_issues_linkages').insertOne({
    _id: linkageId,
    userId,
    tenantId: userId,
    controllerId,
    controllerWorkspaceId: workspaceId,
    configuredWorkflowId: workflowId,
    configuredWorkflowName: '本地 Issue 流程',
    labelName: 'start-local-issue',
    labelNameLower: 'start-local-issue',
    repoFullNames: ['a/b'],
    createdAt: now,
    updatedAt: now,
  });
  await db.collection('issue_workflow_triggers').insertOne({
    userId,
    tenantId: userId,
    controllerId,
    controllerWorkspaceId: workspaceId,
    linkageId,
    configuredWorkflowId: workflowId,
    labelName: 'start-local-issue',
    repoFullName: 'a/b',
    issueId: 9001,
    issueNumber: 1,
    issueTitle: '本地触发',
    issueUrl: 'https://github.com/a/b/issues/1',
    workspaceId,
    status: 'PENDING_WORKSPACE',
    createdAt: now,
    updatedAt: now,
  });

  return {
    controllerId,
    workspaceId,
    linkageId,
    username,
    cleanup: async () => {
      await db.collection('issue_workflow_triggers').deleteMany({ controllerId });
      await db.collection('cloud_host_issues_linkages').deleteMany({ controllerId });
      await db.collection('configuredworkflows').deleteMany({ controllerId });
      await db.collection('controllerworkspaces').deleteMany({ controllerId });
      await db.collection('controllers').deleteOne({ _id: controllerId });
    },
  };
}

test.describe('Local Issues linkage', () => {
  test.skip(!HAS_MONGO, '需要 MONGODB_URI 写入本地控制器 fixture');

  test('E2E-LCP5 本地 Issue 触发使用已存在工作区（无 clone / setup operation）', async ({ page }) => {
    const fixture = await setupLocalIssueFixture(page);
    const db = (await mongoDb())!;
    try {
      await loginViaUI(page, fixture.username);

      // runner 1s 扫描：等待触发记录离开 PENDING_WORKSPACE
      await expect
        .poll(
          async () => {
            const row = await db
              .collection('issue_workflow_triggers')
              .findOne({ controllerId: fixture.controllerId });
            return String(row?.status ?? '');
          },
          { timeout: 90_000, intervals: [500, 1000, 2000] },
        )
        .not.toBe('PENDING_WORKSPACE');

      const trigger = await db
        .collection('issue_workflow_triggers')
        .findOne({ controllerId: fixture.controllerId });
      expect(String(trigger?.workspaceId)).toBe(fixture.workspaceId.toString());
      // prepare 成功标志：进入后续状态；若因非 Git 工作区无法解析默认分支则明确为该原因
      if (trigger?.status === 'FAILED') {
        expect(String(trigger.failureReason)).toContain('cannot resolve workspace default branch');
      }
      expect(['PENDING_INSTANTIATE', 'PENDING_HUMAN_NODE', 'COMPLETED', 'FAILED']).toContain(
        String(trigger?.status),
      );

      const setupOperations = await db
        .collection('cloud_host_setup_operations')
        .countDocuments({ controllerId: fixture.controllerId });
      expect(setupOperations).toBe(0);
    } finally {
      await fixture.cleanup();
    }
  });
});
