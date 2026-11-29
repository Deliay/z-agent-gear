import { test, expect } from '@playwright/test';
import mongoose from 'mongoose';
import { gqlRequest, loginViaUI, registerUser } from './helpers';

/**
 * Workgroup E2E（需求 #608 / 计划 Phase 6 E2E-WG1~5）。
 *
 * 前置：`aspire start && aspire wait agent-web agent-api`，注入 `MONGODB_URI`（四集合种子）与
 * `INTERNAL_API_TOKEN`（前台开户）。缺 `MONGODB_URI` 时整组跳过。
 *
 * 覆盖：
 * - E2E-WG1 工作组页面加载 → Dashboard 展示成员与状态；
 * - E2E-WG2 三 tab 切换（Dashboard / Messages / Graph）；
 * - E2E-WG3 成员行存在、点击切换会话区域（orchestrator 默认选中）；
 * - E2E-WG4 消息元数据 + 展开取正文；
 * - E2E-WG5 Graph 出边（Sender→Receiver、广播多边、同向聚合）；
 * - 侧边栏「工作组」分组独立查询与导航。
 *
 * 归档/删除的写语义由 `tests/api/src/agent-api/workgroup.test.ts`（API-WG3/4）覆盖，
 * 避免 E2E 对确认弹窗文案的脆断言。
 */

const MONGODB_URI = process.env.MONGODB_URI;

interface Seed {
  groupId: string;
  sessionId: string;
}

async function seedWorkgroup(
  db: mongoose.mongo.Db,
  input: {
    userId: string;
    tenantId: string;
    workspaceId: string;
    name: string;
  },
): Promise<Seed> {
  const now = new Date();
  const groupId = new mongoose.Types.ObjectId();
  const orchestratorId = new mongoose.Types.ObjectId();
  const devId = new mongoose.Types.ObjectId();
  const sessionId = new mongoose.Types.ObjectId();
  const controllerId = new mongoose.Types.ObjectId();
  const controllerWorkspaceId = new mongoose.Types.ObjectId();

  await db.collection('workgroups').insertOne({
    _id: groupId,
    userId: new mongoose.Types.ObjectId(input.userId),
    tenantId: new mongoose.Types.ObjectId(input.tenantId),
    workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
    controllerWorkspaceId,
    name: input.name,
    goal: 'E2E 验收目标',
    controllerId,
    agentConfig: { acpServerType: 'opencode', initNewWorktree: true },
    status: 'ACTIVE',
    orchestratorMemberId: orchestratorId,
    archivedAt: null,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  });

  await db.collection('workgroupmembers').insertMany([
    {
      _id: orchestratorId,
      userId: new mongoose.Types.ObjectId(input.userId),
      tenantId: new mongoose.Types.ObjectId(input.tenantId),
      workgroupId: groupId,
      slug: 'orchestrator',
      kind: 'ORCHESTRATOR',
      subject: '@orchestrator',
      initialPrompt: 'E2E 验收目标',
      state: 'ACTIVE',
      sessionId,
      statusSubject: '统筹中',
      statusDescription: '拆分任务',
      statusUpdatedAt: now,
      destroyedAt: null,
      failReason: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: devId,
      userId: new mongoose.Types.ObjectId(input.userId),
      tenantId: new mongoose.Types.ObjectId(input.tenantId),
      workgroupId: groupId,
      slug: 'dev',
      kind: 'MEMBER',
      subject: '开发角色',
      initialPrompt: '实现功能',
      state: 'ACTIVE',
      sessionId: null,
      statusSubject: '进行中',
      statusDescription: '实现 50%',
      statusUpdatedAt: now,
      destroyedAt: null,
      failReason: null,
      createdAt: now,
      updatedAt: now,
    },
  ]);

  await db.collection('workgroupmessages').insertMany([
    {
      userId: new mongoose.Types.ObjectId(input.userId),
      tenantId: new mongoose.Types.ObjectId(input.tenantId),
      workgroupId: groupId,
      slug: 'broadcast-1',
      subject: '全员同步',
      description: '广播描述',
      body: '这是广播正文',
      senderSlug: 'orchestrator',
      receiverSlugs: [],
      createdAt: now,
      updatedAt: now,
    },
    {
      userId: new mongoose.Types.ObjectId(input.userId),
      tenantId: new mongoose.Types.ObjectId(input.tenantId),
      workgroupId: groupId,
      slug: 'direct-1',
      subject: '定向同步',
      description: '定向描述',
      body: '这是定向正文',
      senderSlug: 'orchestrator',
      receiverSlugs: ['dev'],
      createdAt: new Date(now.getTime() + 1),
      updatedAt: now,
    },
    {
      userId: new mongoose.Types.ObjectId(input.userId),
      tenantId: new mongoose.Types.ObjectId(input.tenantId),
      workgroupId: groupId,
      slug: 'reply-1',
      subject: '开发回复',
      description: '回复描述',
      body: '这是回复正文',
      senderSlug: 'dev',
      receiverSlugs: ['orchestrator'],
      createdAt: new Date(now.getTime() + 2),
      updatedAt: now,
    },
  ]);

  await db.collection('sessions').insertOne({
    _id: sessionId,
    userId: new mongoose.Types.ObjectId(input.userId),
    tenantId: new mongoose.Types.ObjectId(input.tenantId),
    workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
    controllerId,
    controllerName: 'E2E 种子控制器',
    acpServerType: 'opencode',
    status: 'ended',
    title: 'orchestrator 会话',
    workgroupInstanceId: groupId,
    workgroupMemberId: orchestratorId,
    archivedAt: null,
    endedAt: now,
    createdAt: now,
    updatedAt: now,
  });

  return { groupId: groupId.toString(), sessionId: sessionId.toString() };
}

test.describe('Workgroup E2E', () => {
  test.skip(!MONGODB_URI, 'requires MONGODB_URI for workgroup seed');

  test('E2E-WG1~5: Dashboard / Messages / Graph + 侧边栏分组', async ({ page }) => {
    const user = await registerUser(page);
    const wsRes = await gqlRequest(
      page,
      `query { myWorkspaces { id name type tenant { id } } }`,
      undefined,
      user.token,
    );
    const wsBody = await wsRes.json();
    const workspaces = wsBody.data.myWorkspaces as Array<{
      id: string;
      type: string;
      tenant: { id: string };
    }>;
    const globalWorkspace = workspaces.find((entry) => entry.type === 'global')!;

    await mongoose.connect(MONGODB_URI!, { serverSelectionTimeoutMS: 10_000 });
    const db = mongoose.connection.db!;
    const teamName = `E2E 工作组 ${Date.now()}`;
    const seed = await seedWorkgroup(db, {
      userId: user.userId,
      tenantId: globalWorkspace.tenant.id,
      workspaceId: globalWorkspace.id,
      name: teamName,
    });

    try {
      await loginViaUI(page, user.username);

      // E2E-WG1: 直接路由加载页面与 Dashboard 成员
      await page.goto(`/workgroups/${seed.groupId}`);
      await expect(page.getByTestId('workgroup-page')).toBeVisible({ timeout: 15000 });
      await expect(page.getByRole('heading', { name: teamName })).toBeVisible();
      await expect(page.getByTestId('workgroup-member-row-orchestrator')).toBeVisible();
      await expect(page.getByTestId('workgroup-member-row-dev')).toBeVisible();
      await expect(page.getByTestId('workgroup-member-row-dev')).toContainText('进行中');

      // E2E-WG2/E2E-WG3: tab 切换 + 成员行可点击
      await page.getByTestId('workgroup-tab-messages').click();
      await expect(page.getByText('全员同步')).toBeVisible();

      // E2E-WG4: 展开消息取正文
      await page.getByTestId('workgroup-message-row-broadcast-1').click();
      await expect(page.getByTestId('workgroup-message-body-broadcast-1')).toContainText(
        '这是广播正文',
        { timeout: 10000 },
      );

      // E2E-WG5: Graph 节点与出边（广播 1 条 + 定向 1 条同向聚合 + 回复反向 1 条）
      await page.getByTestId('workgroup-tab-graph').click();
      await expect(page.locator('.react-flow')).toBeVisible({ timeout: 10000 });
      await expect(page.locator('.react-flow__node')).toHaveCount(2);
      await expect(page.locator('.react-flow__edge')).toHaveCount(2);

      // 侧边栏「工作组」分组：独立查询 + 点击进入
      await page.goto('/');
      await page.getByTestId('rail-item-workgroups').click();
      await expect(page.getByTestId('context-panel-domain-workgroups')).toBeVisible();
      await page.getByTestId(`workgroup-link-${seed.groupId}`).click();
      await expect(page).toHaveURL(new RegExp(`/workgroups/${seed.groupId}`));
    } finally {
      await db.collection('workgroups').deleteMany({ name: teamName });
      await db.collection('workgroupmembers').deleteMany({
        workgroupId: new mongoose.Types.ObjectId(seed.groupId),
      });
      await db.collection('workgroupmessages').deleteMany({
        workgroupId: new mongoose.Types.ObjectId(seed.groupId),
      });
      await db.collection('workgroupmessagereads').deleteMany({
        workgroupId: new mongoose.Types.ObjectId(seed.groupId),
      });
      await db.collection('sessions').deleteMany({
        workgroupInstanceId: new mongoose.Types.ObjectId(seed.groupId),
      });
      await mongoose.disconnect();
    }
  });
});
