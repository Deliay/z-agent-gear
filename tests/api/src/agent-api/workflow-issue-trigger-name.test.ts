import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import {
  RENAME_WORKFLOW_INSTANCE,
  assertIssueTriggerEnv,
  buildIssueInputExpectation,
  cleanupIssueTriggerFixtures,
  countInstancesByController,
  countTriggersByIssue,
  createTeamWorkspaceFixture,
  createUser,
  createWorkspace,
  findTriggerByIssue,
  gqlError,
  homeWorkflowInstances,
  instantiateWorkflow,
  listWorkflowInstances,
  postSignedIssueWebhook,
  queryWorkflowInstance,
  queryWorkflowInstanceDetail,
  queryWorkflowInstanceRequest,
  readArtifactInput,
  readTriggerDoc,
  readWorkflowDoc,
  registerFakeController,
  renameWorkflowInstance,
  seedIssueLinkage,
  seedIssueTrigger,
  setupIssueTriggerWorkflow,
  sleep,
  waitTriggerCompleted,
  workflowInstantiateInput,
  type FakeController,
  type FrontUser,
  type IssueTriggerCleanupInput,
  type IssueTriggerFixture,
} from './workflow-issue-trigger-name-support.js';

const WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET ?? '';

interface BaseFixture {
  user: FrontUser;
  fake: FakeController;
  workspaceId: string;
  templateId: string;
  configuredWorkflowId: string;
  fixture: IssueTriggerFixture;
}

function uniqueTag(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

async function setupBase(prefix: string): Promise<BaseFixture> {
  const tag = uniqueTag(prefix);
  const user = await createUser();
  const fake = await registerFakeController(user.token, tag, { isGitRepo: true });
  const workspaceId = await createWorkspace(user.token, fake.controllerId, { git: true });
  const { templateId, configuredWorkflowId } = await setupIssueTriggerWorkflow(
    user.token,
    fake.controllerId,
    { tag },
  );
  return {
    user,
    fake,
    workspaceId,
    templateId,
    configuredWorkflowId,
    fixture: {
      userId: user.userId,
      tenantId: user.tenantId,
      controllerId: fake.controllerId,
      workspaceId,
      configuredWorkflowId,
    },
  };
}

function baseCleanup(base: BaseFixture, extra: Partial<IssueTriggerCleanupInput> = {}): IssueTriggerCleanupInput {
  return {
    token: base.user.token,
    fakes: [base.fake],
    templateIds: [base.templateId],
    configuredWorkflowIds: [base.configuredWorkflowId],
    controllerIds: [base.fake.controllerId],
    ...extra,
  };
}

describe('GitHub Issue 触发工作流命名 API 集成测试', () => {
  let cleanup: IssueTriggerCleanupInput | null = null;

  beforeAll(() => {
    assertIssueTriggerEnv();
  });

  afterEach(async () => {
    const current = cleanup;
    cleanup = null;
    if (current) await cleanupIssueTriggerFixtures(current);
  });

  it('API-ITN1 正常 Issue 标题触发：实例名称为标题主体，详情/列表/首页一致，首节点输入不回归', async () => {
    const base = await setupBase('itn1');
    cleanup = baseCleanup(base);

    const repoFullName = 'acme/demo';
    const issueNumber = 42;
    const issueTitle = '修复登录跳转问题';
    const issueUrl = 'https://github.com/acme/demo/issues/42';
    const issueAuthor = 'octocat';
    const issueBody = '复现步骤...';

    const seeded = await seedIssueTrigger(base.fixture, {
      repoFullName,
      issueNumber,
      issueId: '900001',
      issueTitle,
      issueUrl,
      issueAuthor,
      issueBody,
      labelName: 'start-dev',
    });

    const trigger = await waitTriggerCompleted(seeded.triggerId);
    expect(trigger.status).toBe('COMPLETED');
    expect(String(trigger.workflowInstanceId ?? '')).toBeTruthy();
    expect(trigger.failureReason ?? null).toBeNull();

    const triggerDoc = await readTriggerDoc(seeded.triggerId);
    expect(triggerDoc.issueTitle).toBe(issueTitle);

    const instanceId = String(trigger.workflowInstanceId);
    cleanup = { ...cleanup!, instanceIds: [instanceId] };

    const doc = await readWorkflowDoc(instanceId);
    expect(doc).toBeTruthy();
    expect(doc.name).toBe(issueTitle);
    expect(doc.name).not.toBe('acme/demo#42 修复登录跳转问题');
    expect(doc.name).not.toContain('acme/demo#42');
    expect(String(doc.workflowWorktreePath ?? '')).toBeTruthy();
    expect(String(doc.workflowWorktreeBranch ?? '')).toBeTruthy();

    const gqlInstance = await queryWorkflowInstance(base.user.token, instanceId);
    expect(gqlInstance?.name).toBe(issueTitle);

    const list = await listWorkflowInstances(base.user.token, { workspaceId: base.workspaceId, first: 20 });
    const listItem = (list.items as any[]).find((item) => item.id === instanceId);
    expect(listItem?.name).toBe(issueTitle);

    const homeItems = await homeWorkflowInstances(base.user.token);
    const homeItem = (homeItems as any[]).find((item) => item.id === instanceId);
    expect(homeItem?.name).toBe(issueTitle);

    const inputNode = (doc.nodes as any[]).find((node) => node.nodeKey === 'input');
    expect(inputNode?.status).toBe('DONE');
    const expectedInput = buildIssueInputExpectation({
      repoFullName,
      issueNumber,
      issueTitle,
      issueUrl,
      issueAuthor,
      issueBody,
    });
    const inputText = await readArtifactInput(instanceId);
    expect(inputText).toBe(expectedInput);

    const detail = await queryWorkflowInstanceDetail(base.user.token, instanceId);
    const artifactKey = `${String(inputNode.nodeId)}-需求输入-产物-输入`;
    const gqlEntry = (detail?.blackboard as any[])?.find((entry) => entry.key === artifactKey);
    expect(gqlEntry?.value).toBe(expectedInput);
  });

  it('API-ITN2 标题首尾空白去除，内部空白/符号/多语言/emoji 保留', async () => {
    const base = await setupBase('itn2');
    cleanup = baseCleanup(base);

    const raw1 = '  修复 登录 #47: [API] & 边界  ';
    const expected1 = '修复 登录 #47: [API] & 边界';
    const raw2 = '修复 🚀 登录（边界）';

    const seed1 = await seedIssueTrigger(base.fixture, {
      repoFullName: 'acme/demo',
      issueNumber: 43,
      issueId: '900002',
      issueTitle: raw1,
      issueAuthor: 'alice',
      issueBody: '正文',
    });
    const seed2 = await seedIssueTrigger(base.fixture, {
      repoFullName: 'acme/demo',
      issueNumber: 44,
      issueId: '900003',
      issueTitle: raw2,
    });

    const [trigger1, trigger2] = await Promise.all([
      waitTriggerCompleted(seed1.triggerId),
      waitTriggerCompleted(seed2.triggerId),
    ]);

    const triggerDoc1 = await readTriggerDoc(seed1.triggerId);
    expect(triggerDoc1.issueTitle).toBe(raw1);

    const instanceId1 = String(trigger1.workflowInstanceId);
    const instanceId2 = String(trigger2.workflowInstanceId);
    expect(instanceId1).not.toBe(instanceId2);
    cleanup = { ...cleanup!, instanceIds: [instanceId1, instanceId2] };

    const doc1 = await readWorkflowDoc(instanceId1);
    const doc2 = await readWorkflowDoc(instanceId2);
    expect(doc1.name).toBe(expected1);
    expect(doc1.name).not.toContain('acme/demo#43');
    expect(doc2.name).toBe(raw2);

    const detail1 = await queryWorkflowInstance(base.user.token, instanceId1);
    expect(detail1?.name).toBe(expected1);
    const detail2 = await queryWorkflowInstance(base.user.token, instanceId2);
    expect(detail2?.name).toBe(raw2);

    const input1 = await readArtifactInput(instanceId1);
    expect(input1).toContain(`标题：${raw1}`);
    expect(input1).toContain('来源：GitHub Issue acme/demo#43');

    const input2 = await readArtifactInput(instanceId2);
    expect(input2).toContain(`标题：${raw2}`);
  });

  it(
    'API-ITN3 去空白后 64 字符完整保留；65/100 字符截断为前 64 且无省略号；完整标题保留在输入快照',
    async () => {
      const base = await setupBase('itn3');
      cleanup = baseCleanup(base);

      const exact64 = `${'a'.repeat(60)}1234`;
      const over65 = 'b'.repeat(65);
      const paddedLong = `  ${'长'.repeat(100)}  `;
      const trimmedLong = paddedLong.trim();

      const seedExact = await seedIssueTrigger(base.fixture, {
        repoFullName: 'acme/demo',
        issueNumber: 101,
        issueId: '9000031',
        issueTitle: exact64,
      });
      const seedOver = await seedIssueTrigger(base.fixture, {
        repoFullName: 'acme/demo',
        issueNumber: 102,
        issueId: '9000032',
        issueTitle: over65,
      });
      const seedLong = await seedIssueTrigger(base.fixture, {
        repoFullName: 'acme/demo',
        issueNumber: 103,
        issueId: '9000033',
        issueTitle: paddedLong,
      });

      const [tExact, tOver, tLong] = await Promise.all([
        waitTriggerCompleted(seedExact.triggerId, 60_000),
        waitTriggerCompleted(seedOver.triggerId, 60_000),
        waitTriggerCompleted(seedLong.triggerId, 60_000),
      ]);

      const ids = [tExact, tOver, tLong].map((t) => String(t.workflowInstanceId));
      cleanup = { ...cleanup!, instanceIds: ids };
      const [docExact, docOver, docLong] = await Promise.all(ids.map((id) => readWorkflowDoc(id)));

      expect(docExact.name).toBe(exact64);
      expect(docExact.name.length).toBe(64);

      expect(docOver.name.length).toBe(64);
      expect(docOver.name).toBe(over65.slice(0, 64));
      expect(docOver.name.endsWith('…')).toBe(false);
      expect(docOver.name.endsWith('...')).toBe(false);
      expect(docOver.name).not.toContain('acme/demo#');

      expect(docLong.name.length).toBe(64);
      expect(docLong.name).toBe(trimmedLong.slice(0, 64));
      expect(docLong.name.startsWith(' ')).toBe(false);
      expect(docLong.name.endsWith(' ')).toBe(false);
      expect(docLong.name.endsWith('…')).toBe(false);

      const inputs = await Promise.all(ids.map((id) => readArtifactInput(id)));
      expect(inputs[0]).toContain(`标题：${exact64}`);
      expect(inputs[1]).toContain(`标题：${over65}`);
      expect(inputs[2]).toContain(`标题：${paddedLong}`);

      for (let index = 0; index < ids.length; index += 1) {
        const detail = await queryWorkflowInstance(base.user.token, ids[index]);
        expect(detail?.name).toBe([docExact.name, docOver.name, docLong.name][index]);
      }
    },
    60_000,
  );

  it(
    'API-ITN4 空/纯空白标题兜底 repo#number（含兜底超长截断），实例化成功且输入保留字段',
    async () => {
      const base = await setupBase('itn4');
      cleanup = baseCleanup(base);

      const longRepo = `${'a'.repeat(31)}/${'b'.repeat(32)}`;
      const fallbackLong = `${longRepo}#123456`.trim();

      const seedWhitespace = await seedIssueTrigger(base.fixture, {
        repoFullName: 'owner/repo',
        issueNumber: 123,
        issueId: '900004',
        issueTitle: '   \t\n  ',
      });
      const seedEmpty = await seedIssueTrigger(base.fixture, {
        repoFullName: 'Deliay/z-agent-gear',
        issueNumber: 7,
        issueId: '900005',
        issueTitle: '',
        issueAuthor: 'alice',
        issueBody: '正文',
        issueUrl: 'https://github.com/Deliay/z-agent-gear/issues/7',
      });
      const seedLongFallback = await seedIssueTrigger(base.fixture, {
        repoFullName: longRepo,
        issueNumber: 123456,
        issueId: '900006',
        issueTitle: '  ',
      });

      const [tWhitespace, tEmpty, tLong] = await Promise.all([
        waitTriggerCompleted(seedWhitespace.triggerId, 60_000),
        waitTriggerCompleted(seedEmpty.triggerId, 60_000),
        waitTriggerCompleted(seedLongFallback.triggerId, 60_000),
      ]);

      for (const trigger of [tWhitespace, tEmpty, tLong]) {
        expect(trigger.status).toBe('COMPLETED');
        expect(trigger.failureReason ?? null).toBeNull();
      }

      const idWhitespace = String(tWhitespace.workflowInstanceId);
      const idEmpty = String(tEmpty.workflowInstanceId);
      const idLong = String(tLong.workflowInstanceId);
      cleanup = { ...cleanup!, instanceIds: [idWhitespace, idEmpty, idLong] };

      const [docWhitespace, docEmpty, docLong] = await Promise.all([
        readWorkflowDoc(idWhitespace),
        readWorkflowDoc(idEmpty),
        readWorkflowDoc(idLong),
      ]);

      expect(docWhitespace.name).toBe('owner/repo#123');
      expect(docWhitespace.name).not.toBe('owner/repo#123 ');

      expect(docEmpty.name).toBe('Deliay/z-agent-gear#7');
      const expectedEmptyInput = buildIssueInputExpectation({
        repoFullName: 'Deliay/z-agent-gear',
        issueNumber: 7,
        issueTitle: '',
        issueUrl: 'https://github.com/Deliay/z-agent-gear/issues/7',
        issueAuthor: 'alice',
        issueBody: '正文',
      });
      expect(await readArtifactInput(idEmpty)).toBe(expectedEmptyInput);
      expect(expectedEmptyInput).toContain('标题：\n');

      expect(docLong.name.length).toBe(64);
      expect(docLong.name).toBe(fallbackLong.slice(0, 64));
      expect(docLong.name.endsWith('…')).toBe(false);
      expect(docLong.name.endsWith('...')).toBe(false);

      const inputWhitespace = await readArtifactInput(idWhitespace);
      expect(inputWhitespace).toContain('来源：GitHub Issue owner/repo#123');
    },
    60_000,
  );

  it('API-ITN5 不同 Issue 同名标题均可创建实例（不引入名称唯一性校验）', async () => {
    const base = await setupBase('itn5');
    cleanup = baseCleanup(base);

    const title = '同名任务标题';
    const seed1 = await seedIssueTrigger(base.fixture, {
      repoFullName: 'acme/demo',
      issueNumber: 51,
      issueId: '900007',
      issueTitle: title,
    });
    const seed2 = await seedIssueTrigger(base.fixture, {
      repoFullName: 'acme/demo',
      issueNumber: 52,
      issueId: '900008',
      issueTitle: title,
    });

    const [t1, t2] = await Promise.all([
      waitTriggerCompleted(seed1.triggerId, 60_000),
      waitTriggerCompleted(seed2.triggerId, 60_000),
    ]);
    const id1 = String(t1.workflowInstanceId);
    const id2 = String(t2.workflowInstanceId);
    expect(id1).not.toBe(id2);
    cleanup = { ...cleanup!, instanceIds: [id1, id2] };

    const [doc1, doc2] = await Promise.all([readWorkflowDoc(id1), readWorkflowDoc(id2)]);
    expect(doc1.name).toBe(title);
    expect(doc2.name).toBe(title);

    const [gql1, gql2] = await Promise.all([
      queryWorkflowInstance(base.user.token, id1),
      queryWorkflowInstance(base.user.token, id2),
    ]);
    expect(gql1).toMatchObject({ id: id1, name: title });
    expect(gql2).toMatchObject({ id: id2, name: title });

    const list = await listWorkflowInstances(base.user.token, { workspaceId: base.workspaceId, first: 20 });
    const ids = (list.items as any[]).map((item) => item.id);
    expect(ids).toContain(id1);
    expect(ids).toContain(id2);
    expect((list.items as any[]).filter((item) => item.name === title)).toHaveLength(2);
  });

  it('API-ITN6 触发后标题编辑不回写实例/输入；重复触发被唯一索引幂等拒绝', async () => {
    const base = await setupBase('itn6');
    cleanup = baseCleanup(base);

    const originalTitle = '原始标题快照';
    const seeded = await seedIssueTrigger(base.fixture, {
      repoFullName: 'acme/demo',
      issueNumber: 61,
      issueId: '900009',
      issueTitle: originalTitle,
    });
    const trigger = await waitTriggerCompleted(seeded.triggerId);
    const instanceId = String(trigger.workflowInstanceId);
    cleanup = { ...cleanup!, instanceIds: [instanceId] };

    const docBefore = await readWorkflowDoc(instanceId);
    expect(docBefore.name).toBe(originalTitle);
    const triggerBefore = await readTriggerDoc(seeded.triggerId);
    expect(triggerBefore.issueTitle).toBe(originalTitle);
    const inputBefore = await readArtifactInput(instanceId);
    expect(inputBefore).toContain(`标题：${originalTitle}`);

    let duplicateError: unknown;
    try {
      await seedIssueTrigger(base.fixture, {
        repoFullName: seeded.repoFullName,
        labelName: seeded.labelName,
        linkageId: seeded.linkageId,
        skipLinkage: true,
        issueId: seeded.issueId,
        issueNumber: seeded.issueNumber,
        issueTitle: 'GitHub 上编辑后的新标题',
      });
    } catch (err) {
      duplicateError = err;
    }
    expect(duplicateError).toBeTruthy();
    expect((duplicateError as { code?: number }).code).toBe(11000);

    await sleep(3000);

    expect(await countTriggersByIssue(base.fake.controllerId, seeded.issueId)).toBe(1);
    expect(await countInstancesByController(base.fake.controllerId)).toBe(1);

    const docAfter = await readWorkflowDoc(instanceId);
    expect(docAfter.name).toBe(originalTitle);
    const triggerAfter = await readTriggerDoc(seeded.triggerId);
    expect(triggerAfter.issueTitle).toBe(originalTitle);
    expect(triggerAfter.status).toBe('COMPLETED');
    const inputAfter = await readArtifactInput(instanceId);
    expect(inputAfter).toContain(`标题：${originalTitle}`);
    expect(inputAfter).toBe(inputBefore);

    const gqlInstance = await queryWorkflowInstance(base.user.token, instanceId);
    expect(gqlInstance?.name).toBe(originalTitle);
  });

  it('API-ITN7 手动/历史实例名称不变；人工重命名仅改当前实例且不回写触发记录/首节点输入', async () => {
    const base = await setupBase('itn7');
    cleanup = baseCleanup(base);

    const humanNode = {
      nodeKey: 'input',
      type: 'HUMAN',
      name: '需求输入',
      stage: '阶段一',
      dependsOn: [],
      requiresWorktree: false,
    };
    const manual = await instantiateWorkflow(
      base.user.token,
      workflowInstantiateInput({
        controllerId: base.fake.controllerId,
        workspaceId: base.workspaceId,
        name: '手工作业-保持原名',
        nodes: [humanNode],
        isolationMode: 'SHARED',
        createWorkflowWorktree: false,
      }),
    );
    const historical = await instantiateWorkflow(
      base.user.token,
      workflowInstantiateInput({
        controllerId: base.fake.controllerId,
        workspaceId: base.workspaceId,
        name: 'acme/demo#42 旧标题',
        nodes: [humanNode],
        isolationMode: 'SHARED',
        createWorkflowWorktree: false,
      }),
    );

    const manualId = String(manual.id);
    const historicalId = String(historical.id);
    cleanup = { ...cleanup!, instanceIds: [manualId, historicalId] };
    expect(manual.name).toBe('手工作业-保持原名');
    expect(historical.name).toBe('acme/demo#42 旧标题');

    const seeded = await seedIssueTrigger(base.fixture, {
      repoFullName: 'acme/demo',
      issueNumber: 42,
      issueId: '900010',
      issueTitle: '新标题',
    });
    const trigger = await waitTriggerCompleted(seeded.triggerId);
    const newInstanceId = String(trigger.workflowInstanceId);
    cleanup = { ...cleanup!, instanceIds: [manualId, historicalId, newInstanceId] };

    const newDoc = await readWorkflowDoc(newInstanceId);
    expect(newDoc.name).toBe('新标题');
    expect(newDoc.name).not.toContain('acme/demo#42 ');

    const historicalAfter = await readWorkflowDoc(historicalId);
    expect(historicalAfter.name).toBe('acme/demo#42 旧标题');
    const manualAfter = await readWorkflowDoc(manualId);
    expect(manualAfter.name).toBe('手工作业-保持原名');

    const renamed = await renameWorkflowInstance(base.user.token, newInstanceId, '  用户重命名  ');
    expect(renamed.name).toBe('用户重命名');

    const renamedDoc = await readWorkflowDoc(newInstanceId);
    expect(renamedDoc.name).toBe('用户重命名');
    const triggerAfter = await readTriggerDoc(seeded.triggerId);
    expect(triggerAfter.issueTitle).toBe('新标题');
    const expectedInput = buildIssueInputExpectation({
      repoFullName: 'acme/demo',
      issueNumber: 42,
      issueTitle: '新标题',
      issueUrl: 'https://github.com/acme/demo/issues/42',
      issueAuthor: null,
      issueBody: null,
    });
    expect(await readArtifactInput(newInstanceId)).toBe(expectedInput);
    expect((await readWorkflowDoc(historicalId)).name).toBe('acme/demo#42 旧标题');

    const renameError = await gqlError(
      RENAME_WORKFLOW_INSTANCE,
      { id: newInstanceId, name: 'x'.repeat(65) },
      base.user.token,
    );
    expect(renameError.messageAll).toContain('invalid workflow name');
    expect((await readWorkflowDoc(newInstanceId)).name).toBe('用户重命名');
  });

  it('API-ITN8 团队租户工作区上下文下 Issue 触发命名与归属正确，跨租户不可见', async () => {
    const tag = uniqueTag('itn8');
    const userA = await createUser();
    const team = await createTeamWorkspaceFixture(userA.token, userA.username, 'admin');
    const headers = { 'x-workspace-id': team.workspaceId };
    const fake = await registerFakeController(userA.token, tag, {
      isGitRepo: true,
      workspaceIdHeader: team.workspaceId,
    });
    const workspaceId = await createWorkspace(userA.token, fake.controllerId, {
      git: true,
      workspaceIdHeader: team.workspaceId,
    });
    const { templateId, configuredWorkflowId } = await setupIssueTriggerWorkflow(
      userA.token,
      fake.controllerId,
      { tag, headers },
    );
    cleanup = {
      token: userA.token,
      fakes: [fake],
      templateIds: [templateId],
      configuredWorkflowIds: [configuredWorkflowId],
      controllerIds: [fake.controllerId],
      workspaceIds: [team.workspaceId],
      tenantIds: [team.tenantId],
    };

    const fixture: IssueTriggerFixture = {
      userId: userA.userId,
      tenantId: team.tenantId,
      controllerId: fake.controllerId,
      workspaceId,
      configuredWorkflowId,
    };
    const title = '团队工作区联动标题';
    const seeded = await seedIssueTrigger(fixture, {
      repoFullName: 'acme/demo',
      issueNumber: 71,
      issueId: '900011',
      issueTitle: title,
    });

    const trigger = await waitTriggerCompleted(seeded.triggerId);
    const instanceId = String(trigger.workflowInstanceId);
    cleanup = { ...cleanup, instanceIds: [instanceId] };

    const doc = await readWorkflowDoc(instanceId);
    expect(doc.name).toBe(title);
    expect(String(doc.resourceWorkspaceId)).toBe(team.workspaceId);
    expect(String(doc.tenantId)).toBe(team.tenantId);
    expect(String(doc.userId)).toBe(userA.userId);

    const triggerDoc = await readTriggerDoc(seeded.triggerId);
    expect(String(triggerDoc.tenantId)).toBe(team.tenantId);
    const input = await readArtifactInput(instanceId);
    expect(input).toContain('来源：GitHub Issue acme/demo#71');
    expect(input).toContain(`标题：${title}`);

    const scoped = await queryWorkflowInstanceRequest(userA.token, instanceId, headers);
    expect(scoped.errors).toEqual([]);
    expect(scoped.instance).toBeTruthy();
    expect(scoped.instance?.name).toBe(title);

    const userB = await createUser();
    const cross = await queryWorkflowInstanceRequest(userB.token, instanceId);
    expect(JSON.stringify(cross.instance ?? '')).not.toContain(title);
    expect(JSON.stringify(cross.errors ?? '')).not.toContain(title);
    if (cross.errors.length > 0) {
      expect(cross.errors.every((err) => !/Cannot return null/i.test(err.message))).toBe(true);
      expect(cross.errors.some((err) => /not found|无权限|不存在/i.test(err.message))).toBe(true);
    } else {
      expect(cross.instance).toBeNull();
    }
  });

  describe.skipIf(!WEBHOOK_SECRET)('GitHub Issues Webhook 契约与快照（需 GITHUB_WEBHOOK_SECRET）', () => {
    let webhookCleanup: IssueTriggerCleanupInput | null = null;

    beforeAll(() => {
      assertIssueTriggerEnv();
    });

    afterEach(async () => {
      const current = webhookCleanup;
      webhookCleanup = null;
      if (current) await cleanupIssueTriggerFixtures(current);
    });

    it('API-ITN-W1 签名 Webhook 创建原始标题快照并按新规则命名；重复投递幂等；超长标题同规则', async () => {
      const tag = uniqueTag('itnw1');
      const user = await createUser();
      const fake = await registerFakeController(user.token, tag, { isGitRepo: true });
      const workspaceId = await createWorkspace(user.token, fake.controllerId, { git: true });
      const { templateId, configuredWorkflowId } = await setupIssueTriggerWorkflow(
        user.token,
        fake.controllerId,
        { tag },
      );
      webhookCleanup = {
        token: user.token,
        fakes: [fake],
        templateIds: [templateId],
        configuredWorkflowIds: [configuredWorkflowId],
        controllerIds: [fake.controllerId],
      };

      const fixture: IssueTriggerFixture = {
        userId: user.userId,
        tenantId: user.tenantId,
        controllerId: fake.controllerId,
        workspaceId,
        configuredWorkflowId,
      };
      const linkage = await seedIssueLinkage(fixture, {
        repoFullName: 'acme/demo',
        labelName: `wh-${Date.now().toString(36)}`,
      });

      const basePayload = (overrides: { id: number; number: number; title: string }) => ({
        action: 'labeled',
        issue: {
          id: overrides.id,
          number: overrides.number,
          title: overrides.title,
          body: '正文',
          html_url: `https://github.com/acme/demo/issues/${overrides.number}`,
          user: { login: 'octocat' },
          labels: [{ name: linkage.labelName }],
        },
        repository: { full_name: 'acme/demo' },
        sender: { id: 583231, login: 'octocat' },
      });

      const payload1 = basePayload({ id: 910001, number: 81, title: '  Webhook 标题  ' });
      const res1 = await postSignedIssueWebhook(payload1, WEBHOOK_SECRET);
      expect(res1.status).toBe(200);
      const body1 = (await res1.json()) as any;
      expect(body1.handled).toBe(true);
      expect(body1.results?.[0]?.action).toBe('CREATE_TRIGGER');
      const trigger1 = await findTriggerByIssue(fake.controllerId, '910001');
      expect(trigger1).toBeTruthy();
      const completed1 = await waitTriggerCompleted(String(trigger1._id));
      const instanceId1 = String(completed1.workflowInstanceId);
      webhookCleanup = { ...webhookCleanup, instanceIds: [instanceId1] };

      const doc1 = await readWorkflowDoc(instanceId1);
      expect(doc1.name).toBe('Webhook 标题');
      expect(completed1.issueTitle).toBe('  Webhook 标题  ');
      const input1 = await readArtifactInput(instanceId1);
      expect(input1).toContain('标题：  Webhook 标题  ');

      const res2 = await postSignedIssueWebhook(payload1, WEBHOOK_SECRET);
      expect(res2.status).toBe(200);
      const body2 = (await res2.json()) as any;
      expect(body2.handled).toBe(false);
      expect(body2.results?.[0]?.reason).toBe('ALREADY_TRIGGERED');
      expect(await countTriggersByIssue(fake.controllerId, '910001')).toBe(1);
      expect(await countInstancesByController(fake.controllerId)).toBe(1);
      expect((await readWorkflowDoc(instanceId1)).name).toBe('Webhook 标题');

      const longTitle = 'w'.repeat(80);
      const payload2 = basePayload({ id: 910002, number: 82, title: longTitle });
      const res3 = await postSignedIssueWebhook(payload2, WEBHOOK_SECRET);
      expect(res3.status).toBe(200);
      const body3 = (await res3.json()) as any;
      expect(body3.handled).toBe(true);
      expect(body3.results?.[0]?.action).toBe('CREATE_TRIGGER');
      const trigger2 = await findTriggerByIssue(fake.controllerId, '910002');
      expect(trigger2).toBeTruthy();
      const completed2 = await waitTriggerCompleted(String(trigger2._id));
      const instanceId2 = String(completed2.workflowInstanceId);
      webhookCleanup = { ...webhookCleanup, instanceIds: [instanceId1, instanceId2] };

      const doc2 = await readWorkflowDoc(instanceId2);
      expect(doc2.name.length).toBe(64);
      expect(doc2.name).toBe(longTitle.slice(0, 64));
      expect(doc2.name.endsWith('…')).toBe(false);
      expect(doc2.name.endsWith('...')).toBe(false);
      expect(completed2.status).toBe('COMPLETED');
    });

    it('API-ITN-W2 Webhook 空白/超长标题仍返回 400 payload.invalid / issue.title，不产生触发记录', async () => {
      const tag = uniqueTag('itnw2');
      const user = await createUser();
      const fake = await registerFakeController(user.token, tag, { isGitRepo: true });
      const workspaceId = await createWorkspace(user.token, fake.controllerId, { git: true });
      const { templateId, configuredWorkflowId } = await setupIssueTriggerWorkflow(
        user.token,
        fake.controllerId,
        { tag },
      );
      webhookCleanup = {
        token: user.token,
        fakes: [fake],
        templateIds: [templateId],
        configuredWorkflowIds: [configuredWorkflowId],
        controllerIds: [fake.controllerId],
      };

      const fixture: IssueTriggerFixture = {
        userId: user.userId,
        tenantId: user.tenantId,
        controllerId: fake.controllerId,
        workspaceId,
        configuredWorkflowId,
      };
      const linkage = await seedIssueLinkage(fixture, {
        repoFullName: 'acme/demo',
        labelName: `wh-${Date.now().toString(36)}`,
      });

      const makePayload = (id: number, number: number, title: string) => ({
        action: 'labeled',
        issue: {
          id,
          number,
          title,
          body: '正文',
          html_url: `https://github.com/acme/demo/issues/${number}`,
          user: { login: 'octocat' },
          labels: [{ name: linkage.labelName }],
        },
        repository: { full_name: 'acme/demo' },
        sender: { id: 583231, login: 'octocat' },
      });

      for (const payload of [
        makePayload(910003, 83, '   \t  '),
        makePayload(910004, 84, 'x'.repeat(257)),
      ]) {
        const res = await postSignedIssueWebhook(payload, WEBHOOK_SECRET);
        expect(res.status).toBe(400);
        const body = (await res.json()) as any;
        expect(body).toEqual({ error: 'payload.invalid', detail: 'issue.title' });
      }

      expect(await countTriggersByIssue(fake.controllerId, '910003')).toBe(0);
      expect(await countTriggersByIssue(fake.controllerId, '910004')).toBe(0);
    });
  });
});
