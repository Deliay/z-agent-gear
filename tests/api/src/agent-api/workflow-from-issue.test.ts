import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import mongoose from 'mongoose';
import {
  HAS_MONGO,
  HAS_REDIS,
  addTeamMember,
  assertWorkflowFromIssueEnv,
  attachFakeTrackerSupport,
  buildIssueDetailData,
  cleanupWorkflowFromIssueFixtures,
  closeMongo,
  closeRedis,
  completeHumanNodeInput,
  countWorkflowSideEffects,
  createTeamWorkspaceFixture,
  createUser,
  createWorkflowFromIssue,
  createWorkflowFromIssueRaw,
  createWorkspace,
  defaultTrackerResult,
  deleteRedisKey,
  expectedIssuePrefill,
  getDb,
  getRedis,
  gql,
  gqlRaw,
  homeWorkflowInstancesPrefill,
  issueWorkflowInput,
  listWorkflowInstancesPrefill,
  oid,
  queryWorkflowInstanceDetail,
  queryWorkflowInstanceSelection,
  readWorkflowDoc,
  registerFakeController,
  seedCapabilityCache,
  seedCloudHostFixture,
  seedIssueDetailResponder,
  setControllerStatus,
  setWorkingDirectoryEnabled,
  setupIssueWorkflowFixture,
  setupTeamTrackerHarness,
  setupTrackerHarness,
  waitFor,
  type FakeController,
  type FrontUser,
  type TrackerHarness,
  type WorkflowFromIssueCleanupInput,
} from './workflow-from-issue-support.js';

beforeAll(() => {
  assertWorkflowFromIssueEnv();
});

afterAll(async () => {
  await closeMongo();
  await closeRedis();
});

interface BaseFixture {
  user: FrontUser;
  harness: TrackerHarness;
  controllerId: string;
  workingDirectoryId: string;
  templateId: string;
  configuredWorkflowId: string;
  nodes: any[];
}

function uniqueTag(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

async function setupBase(prefix: string, opts: { withAi?: boolean } = {}): Promise<BaseFixture> {
  const tag = uniqueTag(prefix);
  const user = await createUser();
  const harness = await setupTrackerHarness(user, {
    tag,
    workspacePaths: ['/home/fake/project'],
    defaultOrigin: 'git@github.com:owner/repo.git',
  });
  const fixture = await setupIssueWorkflowFixture(user.token, harness.controllerId, {
    tag,
    withAi: opts.withAi === true,
  });
  return {
    user,
    harness,
    controllerId: harness.controllerId,
    workingDirectoryId: harness.workspaceId,
    templateId: fixture.templateId,
    configuredWorkflowId: fixture.configuredWorkflowId,
    nodes: fixture.nodes,
  };
}

function inputFor(base: BaseFixture, overrides: Record<string, unknown> = {}) {
  return issueWorkflowInput(
    {
      configuredWorkflowId: base.configuredWorkflowId,
      templateId: base.templateId,
      controllerId: base.controllerId,
      workingDirectoryId: base.workingDirectoryId,
      nodes: base.nodes,
    },
    overrides,
  ) as Record<string, unknown>;
}

function baseCleanup(
  base: BaseFixture,
  extra: Partial<WorkflowFromIssueCleanupInput> = {},
): WorkflowFromIssueCleanupInput {
  return {
    token: base.user.token,
    harnesses: [base.harness],
    fakes: [base.harness.fake],
    controllerIds: [base.controllerId],
    workspaceIds: [base.workingDirectoryId],
    templateIds: [base.templateId],
    configuredWorkflowIds: [base.configuredWorkflowId],
    instanceIds: [],
    tenantIds: [],
    cloudHostIds: [],
    redisKeys: [],
    redisSubstrings: [base.user.userId, base.controllerId, base.workingDirectoryId],
    ...extra,
  };
}

function addCleanup(base: BaseFixture, cleanup: WorkflowFromIssueCleanupInput): void {
  cleanup.harnesses!.push(base.harness);
  cleanup.fakes!.push(base.harness.fake);
  cleanup.controllerIds!.push(base.controllerId);
  cleanup.workspaceIds!.push(base.workingDirectoryId);
  cleanup.templateIds!.push(base.templateId);
  cleanup.configuredWorkflowIds!.push(base.configuredWorkflowId);
  cleanup.redisSubstrings!.push(base.user.userId, base.controllerId, base.workingDirectoryId);
}

function inputNodeOf(instance: any): any {
  const node = (instance.nodes ?? []).find((item: any) => item.nodeKey === 'input');
  if (!node) throw new Error('input node missing');
  return node;
}

function dbInputNode(doc: any): any {
  const node = (doc.nodes ?? []).find((item: any) => item.nodeKey === 'input');
  if (!node) throw new Error('db input node missing');
  return node;
}

async function gqlWorkflowDetailWithBlackboard(token: string, id: string, headers?: Record<string, string>) {
  return gqlRaw<any>(
    `query WorkflowDetailWithBlackboard($id: ID!) {
      workflowInstance(id: $id) {
        id name
        nodes { id nodeKey type name status dependsOn prefilledInput sessionId }
        blackboard { key value updatedAt }
        blackboardTrash { key value updatedAt }
      }
    }`,
    { id },
    token,
    headers,
  );
}

describe('从 GitHub Issue 创建 Workflow API 集成测试（API-CWF1~11）', () => {
  let cleanup: WorkflowFromIssueCleanupInput | null = null;
  let cleanupExtra: Array<() => Promise<void>> = [];

  afterEach(async () => {
    const current = cleanup;
    const extras = cleanupExtra;
    cleanup = null;
    cleanupExtra = [];
    if (current) await cleanupWorkflowFromIssueFixtures(current);
    for (const fn of extras) {
      await fn().catch(() => undefined);
    }
  });

  it('API-CWF1 三来源 CONFIGURED/TEMPLATE/BLANK 正常创建、预填与首节点待处理', async () => {
    const base = await setupBase('cwf1');
    cleanup = baseCleanup(base);
    const before = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    const expectedPrefill = expectedIssuePrefill({
      repoFullName: 'owner/repo',
      issueNumber: 123,
      issueTitle: 'Fix issue panel',
      issueUrl: 'https://github.com/owner/repo/issues/123',
      issueAuthor: 'octo-user',
      issueBody: 'Issue body markdown',
    });

    const createdA = await createWorkflowFromIssue(
      base.user.token,
      inputFor(base, { name: undefined }),
    );
    const createdB = await createWorkflowFromIssue(
      base.user.token,
      {
        ...inputFor(base, { name: null }),
        source: 'TEMPLATE',
        templateId: base.templateId,
        configuredWorkflowId: null,
      },
    );
    const createdC = await createWorkflowFromIssue(
      base.user.token,
      {
        ...inputFor(base),
        source: 'BLANK',
        templateId: null,
        configuredWorkflowId: null,
      },
    );

    const createdList = [createdA, createdB, createdC];
    cleanup.instanceIds!.push(...createdList.map((item) => item.id));
    expect(new Set(createdList.map((item) => item.id)).size).toBe(3);

    for (const created of createdList) {
      expect(created.name).toBe('Fix issue panel');
      expect(created.isolationMode).toBe('SHARED');
      expect(created.controllerId).toBe(base.controllerId);
      expect(created.workingDirectoryId).toBe(base.workingDirectoryId);
      const human = inputNodeOf(created);
      expect(human.type).toBe('HUMAN');
      expect(human.status).toBe('READY');
      expect(human.prefilledInput).toBe(expectedPrefill);
      expect(created.blackboard ?? []).toEqual([]);
    }
    expect(createdA.configuredWorkflowId).toBe(base.configuredWorkflowId);
    expect(createdB.configuredWorkflowId).toBeNull();
    expect(createdC.configuredWorkflowId).toBeNull();

    for (const created of createdList) {
      const doc = await readWorkflowDoc(created.id);
      expect(doc).toBeTruthy();
      expect(doc.name).toBe('Fix issue panel');
      expect(doc.finishedAt ?? null).toBeNull();
      expect(String(doc.userId)).toBe(base.user.userId);
      expect(String(doc.tenantId)).toBe(base.user.tenantId);
      expect(String(doc.configuredWorkflowId ?? '') || null).toBe(
        created === createdA ? base.configuredWorkflowId : null,
      );
      const dbHuman = dbInputNode(doc);
      expect(dbHuman.status).toBe('READY');
      expect(dbHuman.prefilledInput).toBe(expectedPrefill);
      const artifactKey = `${String(dbHuman.nodeId)}-需求输入-产物-输入`;
      expect(doc.blackboard?.[artifactKey]).toBeUndefined();
      expect(Object.keys(doc.blackboard ?? {})).toHaveLength(0);

      const detail = await queryWorkflowInstanceDetail(base.user.token, created.id, {
        selectPrefill: true,
      });
      expect(detail.body.errors).toBeUndefined();
      expect(detail.instance.name).toBe('Fix issue panel');
      expect(inputNodeOf(detail.instance).prefilledInput).toBe(expectedPrefill);
    }

    const after = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    expect(after.instances).toBe(before.instances + 3);
    expect(after.scopes).toBe(before.scopes);
    expect(after.triggers).toBe(before.triggers);
    expect(after.linkages).toBe(before.linkages);

    const newCommands = base.harness.trackerCommands.slice(before.trackerCommands);
    expect(newCommands.length).toBeGreaterThanOrEqual(1);
    for (const command of newCommands) {
      expect(command.action).toBe('issue_detail');
      expect(command.repoFullName).toBe('owner/repo');
      expect(command.number).toBe(123);
      for (const forbidden of ['token', 'Authorization', 'env']) {
        expect(command).not.toHaveProperty(forbidden);
      }
    }
  }, 40_000);

  it('API-CWF2 默认名称派生边界与完整标题保留', async () => {
    const base = await setupBase('cwf2');
    cleanup = baseCleanup(base);

    const longTitle100 = '长'.repeat(100);
    const longRepo = `${'a'.repeat(31)}/${'b'.repeat(32)}`;
    const variants = [
      {
        detail: {
          issueNumber: 43,
          title: '  修复 登录 #47: [API] & 边界  ',
          body: '正文1',
          authorLogin: 'alice',
          url: 'https://github.com/owner/repo/issues/43',
        },
        input: { repoFullName: 'owner/repo', issueNumber: 43, name: null },
        expectedName: '修复 登录 #47: [API] & 边界',
        expectedTitle: '  修复 登录 #47: [API] & 边界  ',
      },
      {
        detail: {
          issueNumber: 44,
          title: '修复 🚀 登录（边界）',
          body: '正文2',
          authorLogin: 'alice',
          url: 'https://github.com/owner/repo/issues/44',
        },
        input: { repoFullName: 'owner/repo', issueNumber: 44, name: undefined },
        expectedName: '修复 🚀 登录（边界）',
        expectedTitle: '修复 🚀 登录（边界）',
      },
      {
        detail: {
          issueNumber: 45,
          title: `${'a'.repeat(60)}1234`,
          body: '正文3',
          url: 'https://github.com/owner/repo/issues/45',
        },
        input: { repoFullName: 'owner/repo', issueNumber: 45, name: undefined },
        expectedName: `${'a'.repeat(60)}1234`,
        expectedTitle: `${'a'.repeat(60)}1234`,
      },
      {
        detail: {
          issueNumber: 46,
          title: 'b'.repeat(65),
          body: '正文4',
          url: 'https://github.com/owner/repo/issues/46',
        },
        input: { repoFullName: 'owner/repo', issueNumber: 46, name: undefined },
        expectedName: 'b'.repeat(64),
        expectedTitle: 'b'.repeat(65),
      },
      {
        detail: {
          issueNumber: 47,
          title: `  ${longTitle100}  `,
          body: '正文5',
          url: 'https://github.com/owner/repo/issues/47',
        },
        input: { repoFullName: 'owner/repo', issueNumber: 47, name: undefined },
        expectedName: '长'.repeat(64),
        expectedTitle: `  ${longTitle100}  `,
      },
      {
        detail: {
          repoFullName: 'owner/repo',
          issueNumber: 123,
          title: '   \t\n  ',
          body: '正文6',
          url: 'https://github.com/owner/repo/issues/123',
        },
        input: { repoFullName: 'owner/repo', issueNumber: 123, name: undefined },
        expectedName: 'owner/repo#123',
        expectedTitle: '   \t\n  ',
      },
    ];

    for (const variant of variants) {
      seedIssueDetailResponder(base.harness, variant.detail);
      const created = await createWorkflowFromIssue(
        base.user.token,
        inputFor(base, variant.input),
      );
      cleanup.instanceIds!.push(created.id);
      expect(created.name).toBe(variant.expectedName);
      expect(created.name.length).toBeLessThanOrEqual(64);
      expect(created.name).not.toContain('…');
      expect(inputNodeOf(created).prefilledInput).toBe(
        expectedIssuePrefill({
          repoFullName: variant.detail.repoFullName ?? 'owner/repo',
          issueNumber: variant.detail.issueNumber,
          issueTitle: variant.expectedTitle,
          issueUrl: variant.detail.url,
          issueAuthor:
            variant.detail.authorLogin !== undefined
              ? variant.detail.authorLogin
              : 'octo-user',
          issueBody: variant.detail.body,
        }),
      );
      const doc = await readWorkflowDoc(created.id);
      expect(doc.name).toBe(variant.expectedName);
      expect(inputNodeOf(created).prefilledInput).toContain(`标题：${variant.expectedTitle}`);
    }

    // ⑦ 空标题 + 独立仓库，origin 同步
    base.harness.setDefaultOrigin('git@github.com:Deliay/z-agent-gear.git');
    seedIssueDetailResponder(base.harness, {
      repoFullName: 'Deliay/z-agent-gear',
      issueNumber: 7,
      title: '',
      body: '正文7',
      authorLogin: null,
      url: 'https://github.com/Deliay/z-agent-gear/issues/7',
    });
    const created7 = await createWorkflowFromIssue(base.user.token, {
      ...inputFor(base),
      repoFullName: 'Deliay/z-agent-gear',
      issueNumber: 7,
      name: undefined,
    });
    cleanup.instanceIds!.push(created7.id);
    expect(created7.name).toBe('Deliay/z-agent-gear#7');

    // ⑧ 空白标题 + 超长仓库兜底超长
    base.harness.setDefaultOrigin(`git@github.com:${longRepo}.git`);
    seedIssueDetailResponder(base.harness, {
      repoFullName: longRepo,
      issueNumber: 123456,
      title: '  ',
      body: '正文8',
      authorLogin: null,
      url: `https://github.com/${longRepo}/issues/123456`,
    });
    const created8 = await createWorkflowFromIssue(base.user.token, {
      ...inputFor(base),
      repoFullName: longRepo,
      issueNumber: 123456,
      name: undefined,
    });
    cleanup.instanceIds!.push(created8.id);
    const fallback = `${longRepo}#123456`;
    expect(created8.name).toBe(fallback.slice(0, 64));
    expect(created8.name.length).toBe(64);
    expect(inputNodeOf(created8).prefilledInput).toContain(`来源：GitHub Issue ${longRepo}#123456`);
    base.harness.setDefaultOrigin('git@github.com:owner/repo.git');
  }, 60_000);

  it('API-CWF3 显式名称覆盖与非法显式名称拒绝且零副作用', async () => {
    const base = await setupBase('cwf3');
    cleanup = baseCleanup(base);

    const created = await createWorkflowFromIssue(
      base.user.token,
      inputFor(base, { name: '  显式名称  ' }),
    );
    cleanup.instanceIds!.push(created.id);
    expect(created.name).toBe('显式名称');
    expect(inputNodeOf(created).prefilledInput).toBe(
      expectedIssuePrefill({
        repoFullName: 'owner/repo',
        issueNumber: 123,
        issueTitle: 'Fix issue panel',
        issueUrl: 'https://github.com/owner/repo/issues/123',
        issueAuthor: 'octo-user',
        issueBody: 'Issue body markdown',
      }),
    );

    const before = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });

    for (const badName of ['', '   ', 'x'.repeat(65)]) {
      const result = await createWorkflowFromIssueRaw(
        base.user.token,
        inputFor(base, { name: badName }),
      );
      expect(result.errors?.length).toBeGreaterThan(0);
      expect(result.errors![0].message).toBe('invalid workflow name');
      const serialized = JSON.stringify(result.errors);
      expect(serialized).not.toMatch(/Bearer|token|\/home\/fake/i);
    }

    const after = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    expect(after.instances).toBe(before.instances);
    expect(after.scopes).toBe(before.scopes);
    expect(after.triggers).toBe(before.triggers);
    expect(after.linkages).toBe(before.linkages);
    expect(after.trackerCommands).toBe(before.trackerCommands);
  }, 30_000);

  it('API-CWF4 预填格式、空正文/Closed/作者 null 与正文 UTF-8 64k 截断', async () => {
    const base = await setupBase('cwf4');
    cleanup = baseCleanup(base);

    const variants = [
      {
        issueNumber: 201,
        title: '预填格式检查',
        body: '第一段\n第二段',
        authorLogin: 'alice',
        state: 'OPEN' as const,
        expectedExact: true,
      },
      {
        issueNumber: 202,
        title: '无正文 Issue',
        body: '',
        authorLogin: null,
        state: 'CLOSED' as const,
        expectedExact: false,
      },
      {
        issueNumber: 203,
        title: '空白正文',
        body: '   \n  ',
        authorLogin: '  bob  ',
        state: 'OPEN' as const,
        expectedExact: false,
      },
      {
        issueNumber: 204,
        title: '长正文边界',
        body: '中'.repeat(22000),
        authorLogin: 'alice',
        state: 'OPEN' as const,
        expectedExact: false,
      },
      {
        issueNumber: 205,
        title: '边界内长正文',
        body: `${'中'.repeat(21000)}🚀`,
        authorLogin: 'alice',
        state: 'OPEN' as const,
        expectedExact: false,
      },
    ];

    for (const variant of variants) {
      seedIssueDetailResponder(base.harness, {
        repoFullName: 'owner/repo',
        issueNumber: variant.issueNumber,
        title: variant.title,
        body: variant.body,
        authorLogin: variant.authorLogin,
        state: variant.state,
        url: `https://github.com/owner/repo/issues/${variant.issueNumber}`,
      });
      const created = await createWorkflowFromIssue(base.user.token, {
        ...inputFor(base),
        issueNumber: variant.issueNumber,
        name: undefined,
      });
      cleanup.instanceIds!.push(created.id);
      const prefill = inputNodeOf(created).prefilledInput;
      const expected = expectedIssuePrefill({
        repoFullName: 'owner/repo',
        issueNumber: variant.issueNumber,
        issueTitle: variant.title,
        issueUrl: `https://github.com/owner/repo/issues/${variant.issueNumber}`,
        issueAuthor: variant.authorLogin,
        issueBody: variant.body,
      });
      expect(prefill).toBe(expected);
      const doc = await readWorkflowDoc(created.id);
      expect(dbInputNode(doc).prefilledInput).toBe(expected);
      const detail = await queryWorkflowInstanceDetail(base.user.token, created.id, {
        selectPrefill: true,
      });
      expect(inputNodeOf(detail.instance).prefilledInput).toBe(expected);

      const bodyPart = prefill.slice(prefill.indexOf('\n\n') + 2);
      if (variant.issueNumber === 202) {
        expect(bodyPart).toBe('');
        expect(prefill).toContain('提交人：未知\n\n');
        expect(prefill).not.toContain('…（Issue 正文已截断）');
      } else if (variant.issueNumber === 203) {
        expect(prefill).toContain('提交人：bob');
        expect(bodyPart).toBe('   \n  ');
      } else if (variant.issueNumber === 204) {
        expect(bodyPart.endsWith('…（Issue 正文已截断）')).toBe(true);
        expect(Buffer.byteLength(bodyPart, 'utf8')).toBeLessThanOrEqual(64_000);
        expect(bodyPart).not.toContain('\uFFFD');
        expect(Buffer.from(bodyPart, 'utf8').toString('utf8')).toBe(bodyPart);
        const prefix = bodyPart.slice(0, -'…（Issue 正文已截断）'.length);
        expect(variant.body.startsWith(prefix)).toBe(true);
      } else if (variant.issueNumber === 205) {
        expect(bodyPart).toBe(variant.body);
        expect(Buffer.byteLength(bodyPart, 'utf8')).toBe(63004);
        expect(bodyPart).not.toContain('…（Issue 正文已截断）');
      }
    }

    const issueDetailCommands = base.harness.trackerCommands.filter(
      (command) => command.action === 'issue_detail',
    );
    for (const number of [201, 202, 203, 204, 205]) {
      expect(
        issueDetailCommands.some((command) => command.number === number),
        `issue_detail ${number} 应经过应答器`,
      ).toBe(true);
    }
  }, 60_000);

  it('API-CWF5 首 HUMAN 未自动完成、完成清理与下游不启动', async () => {
    const base = await setupBase('cwf5');
    cleanup = baseCleanup(base);
    const before = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });

    const created = await createWorkflowFromIssue(
      base.user.token,
      inputFor(base, { name: undefined }),
    );
    cleanup.instanceIds!.push(created.id);
    const humanNodeId = inputNodeOf(created).id;
    const expectedPrefill = inputNodeOf(created).prefilledInput;
    expect(expectedPrefill).toBeTruthy();
    expect(inputNodeOf(created).status).toBe('READY');
    expect(created.blackboard ?? []).toEqual([]);

    const completed = await completeHumanNodeInput(
      base.user.token,
      created.id,
      humanNodeId,
      '人工确认后的最终输入',
    );
    expect(completed.status).toBe('DONE');
    expect(completed.prefilledInput).toBeNull();
    const doc = await readWorkflowDoc(created.id);
    const dbHuman = dbInputNode(doc);
    expect(dbHuman.status).toBe('DONE');
    expect(dbHuman.prefilledInput ?? null).toBeNull();
    const artifactKey = `${humanNodeId}-需求输入-产物-输入`;
    expect(doc.blackboard?.[artifactKey]).toBe('人工确认后的最终输入');
    const detailBody = await gqlWorkflowDetailWithBlackboard(base.user.token, created.id);
    expect(detailBody.errors).toBeUndefined();
    expect(
      (detailBody.data.workflowInstance.blackboard as any[]).some(
        (entry) => entry.key === artifactKey && entry.value === '人工确认后的最终输入',
      ),
    ).toBe(true);
    expect(inputNodeOf(detailBody.data.workflowInstance).prefilledInput).toBeNull();

    // 空输入（null 与空串）不生成产物、不残留预填
    for (const emptyInput of [null, '']) {
      const instance = await createWorkflowFromIssue(
        base.user.token,
        inputFor(base, { name: undefined }),
      );
      cleanup.instanceIds!.push(instance.id);
      const nodeId = inputNodeOf(instance).id;
      const result = await completeHumanNodeInput(
        base.user.token,
        instance.id,
        nodeId,
        emptyInput,
      );
      expect(result.status).toBe('DONE');
      expect(result.prefilledInput).toBeNull();
      const docEmpty = await readWorkflowDoc(instance.id);
      const key = `${nodeId}-需求输入-产物-输入`;
      expect(docEmpty.blackboard?.[key]).toBeUndefined();
      expect(docEmpty.blackboardTrash?.[key]).toBeUndefined();
      expect(dbInputNode(docEmpty).prefilledInput ?? null).toBeNull();
    }

    // HUMAN+AI：AI 不启动、无会话
    const withAi = await setupIssueWorkflowFixture(base.user.token, base.controllerId, {
      tag: uniqueTag('cwf5-ai'),
      withAi: true,
    });
    cleanup.templateIds!.push(withAi.templateId);
    cleanup.configuredWorkflowIds!.push(withAi.configuredWorkflowId);
    const aiInstance = await createWorkflowFromIssue(
      base.user.token,
      issueWorkflowInput({
        configuredWorkflowId: withAi.configuredWorkflowId,
        controllerId: base.controllerId,
        workingDirectoryId: base.workingDirectoryId,
        nodes: withAi.nodes,
      }, { name: undefined }),
    );
    cleanup.instanceIds!.push(aiInstance.id);
    const aiHuman = inputNodeOf(aiInstance);
    const aiNode = (aiInstance.nodes ?? []).find((node: any) => node.nodeKey === 'exec');
    expect(aiHuman.status).toBe('READY');
    expect(aiHuman.prefilledInput).toBe(expectedPrefill);
    expect(aiNode.status).toBe('INITIALIZING');
    const aiDoc = await readWorkflowDoc(aiInstance.id);
    const dbAi = (aiDoc.nodes ?? []).find((node: any) => node.nodeKey === 'exec');
    expect(dbAi.status).toBe('INITIALIZING');
    expect(dbAi.sessionId ?? null).toBeNull();
    const db = await getDb();
    expect(
      await db.collection('sessions').countDocuments({ workflowInstanceId: oid(aiInstance.id) }),
    ).toBe(0);

    const after = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    expect(after.triggers).toBe(before.triggers);
    expect(after.linkages).toBe(before.linkages);
    expect(
      base.harness.trackerCommands
        .slice(before.trackerCommands)
        .every((command) => command.action === 'issue_detail'),
    ).toBe(true);
  }, 40_000);

  it('API-CWF6 详情/列表/首页投影口径与 DB 保留', async () => {
    const base = await setupBase('cwf6');
    cleanup = baseCleanup(base);
    const created = await createWorkflowFromIssue(
      base.user.token,
      inputFor(base, { name: undefined }),
    );
    cleanup.instanceIds!.push(created.id);
    const expectedPrefill = expectedIssuePrefill({
      repoFullName: 'owner/repo',
      issueNumber: 123,
      issueTitle: 'Fix issue panel',
      issueUrl: 'https://github.com/owner/repo/issues/123',
      issueAuthor: 'octo-user',
      issueBody: 'Issue body markdown',
    });

    const withPrefill = await queryWorkflowInstanceSelection(
      base.user.token,
      created.id,
      'id nodeKey type status prefilledInput',
    );
    expect(withPrefill.errors).toBeUndefined();
    expect(inputNodeOf(withPrefill.data.workflowInstance).prefilledInput).toBe(expectedPrefill);

    const withoutPrefill = await queryWorkflowInstanceSelection(
      base.user.token,
      created.id,
      'id nodeKey type status',
    );
    expect(withoutPrefill.errors).toBeUndefined();
    expect(JSON.stringify(withoutPrefill.data)).not.toContain('prefilledInput');

    const listDefault = await listWorkflowInstancesPrefill(base.user.token, { first: 20 }, false);
    expect(listDefault.errors).toBeUndefined();
    const defaultItem = listDefault.data.workflowInstances.items.find(
      (item: any) => item.id === created.id,
    );
    expect(defaultItem).toBeTruthy();
    expect(defaultItem.name).toBe('Fix issue panel');
    expect(JSON.stringify(defaultItem)).not.toContain('prefilledInput');

    const listWithPrefill = await listWorkflowInstancesPrefill(base.user.token, { first: 20 }, true);
    expect(listWithPrefill.errors).toBeUndefined();
    const prefillItem = listWithPrefill.data.workflowInstances.items.find(
      (item: any) => item.id === created.id,
    );
    expect(inputNodeOf(prefillItem).prefilledInput).toBe(expectedPrefill);

    const homeWithPrefill = await homeWorkflowInstancesPrefill(base.user.token, true);
    expect(homeWithPrefill.errors).toBeUndefined();
    const homeItem = homeWithPrefill.data.homeOverview.workflowInstances.find(
      (item: any) => item.id === created.id,
    );
    expect(homeItem.name).toBe('Fix issue panel');
    const homeHuman = inputNodeOf(homeItem);
    expect(Object.prototype.hasOwnProperty.call(homeHuman, 'prefilledInput')).toBe(true);
    expect(homeHuman.prefilledInput).toBeNull();

    const homeWithoutPrefill = await homeWorkflowInstancesPrefill(base.user.token, false);
    expect(homeWithoutPrefill.errors).toBeUndefined();
    expect(JSON.stringify(homeWithoutPrefill.data)).not.toContain('prefilledInput');

    const doc = await readWorkflowDoc(created.id);
    expect(dbInputNode(doc).prefilledInput).toBe(expectedPrefill);
  }, 30_000);

  it('API-CWF7(a)(b) 未登录与只读全局工作区 developer 拒绝且零副作用', async () => {
    const base = await setupBase('cwf7ab');
    cleanup = baseCleanup(base);
    const before = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });

    const unauth = await createWorkflowFromIssueRaw(undefined, inputFor(base));
    expect(unauth.errors?.length).toBeGreaterThan(0);
    expect(unauth.errors![0].message).toBe('Not authenticated');

    const dev = await createUser();
    const team = await createTeamWorkspaceFixture(dev.token, dev.username, 'developer');
    cleanup.tenantIds!.push(team.tenantId);
    const readonly = await createWorkflowFromIssueRaw(
      dev.token,
      inputFor(base),
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(readonly.errors?.length).toBeGreaterThan(0);
    expect(readonly.errors![0].message).toContain('global workspace is read-only');
    expect(readonly.errors![0].extensions?.code).not.toBe('CONTROLLER_UNAVAILABLE');

    const after = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    expect(after).toEqual(before);
  }, 30_000);

  it('API-CWF7(c) 输入非法与来源必填入参拒绝且不读 Issue', async () => {
    const base = await setupBase('cwf7c');
    cleanup = baseCleanup(base);
    const before = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });

    const badRepo = await createWorkflowFromIssueRaw(
      base.user.token,
      inputFor(base, { repoFullName: 'not-a-repo' }),
    );
    expect(badRepo.errors?.[0].extensions?.code).toBe('GITHUB_VALIDATION_ERROR');
    expect(badRepo.errors?.[0].message).toContain('invalid repository name');

    const badNumber = await createWorkflowFromIssueRaw(
      base.user.token,
      inputFor(base, { issueNumber: 0 }),
    );
    expect(badNumber.errors?.[0].extensions?.code).toBe('GITHUB_VALIDATION_ERROR');
    expect(badNumber.errors?.[0].message).toContain('invalid issueNumber');

    const missingController = inputFor(base);
    delete missingController.controllerId;
    const missingControllerResult = await createWorkflowFromIssueRaw(
      base.user.token,
      missingController,
    );
    expect(missingControllerResult.errors?.length).toBeGreaterThan(0);

    const missingDirectory = inputFor(base);
    delete missingDirectory.workingDirectoryId;
    const missingDirResult = await createWorkflowFromIssueRaw(base.user.token, missingDirectory);
    expect(missingDirResult.errors?.length).toBeGreaterThan(0);

    const missingConfigured = await createWorkflowFromIssueRaw(
      base.user.token,
      inputFor(base, { source: 'CONFIGURED', configuredWorkflowId: null }),
    );
    expect(missingConfigured.errors?.[0].message).toContain(
      '来源为已配置工作流时必须提供 configuredWorkflowId',
    );

    const missingTemplate = await createWorkflowFromIssueRaw(
      base.user.token,
      inputFor(base, { source: 'TEMPLATE', templateId: null, configuredWorkflowId: null }),
    );
    expect(missingTemplate.errors?.[0].message).toContain('来源为模板时必须提供 templateId');

    const after = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    expect(after).toEqual(before);
  }, 30_000);

  it('API-CWF7(d)(i) 控制器/工作目录/配置归属与非法 ObjectId 安全拒绝', async () => {
    const base = await setupBase('cwf7d');
    const other = await setupBase('cwf7d2');
    cleanup = baseCleanup(base);
    addCleanup(other, cleanup);
    const before = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });

    // 控制器不存在/无权限/非法 ObjectId
    for (const controllerId of [new mongoose.Types.ObjectId().toString(), other.controllerId, 'not-an-object-id']) {
      const result = await createWorkflowFromIssueRaw(
        base.user.token,
        inputFor(base, { controllerId }),
      );
      expect(result.errors?.[0].extensions?.code).toBe('CONTROLLER_UNAVAILABLE');
      expect(result.errors?.[0].message).toBe('controller is offline');
      expect(JSON.stringify(result.errors)).not.toMatch(/CastError|Cannot cast/i);
    }

    // 工作目录非法 ObjectId / 不属于所选控制器
    for (const workingDirectoryId of ['not-an-object-id', other.workingDirectoryId]) {
      const result = await createWorkflowFromIssueRaw(
        base.user.token,
        inputFor(base, { workingDirectoryId }),
      );
      expect(result.errors?.[0].message).toContain('工作目录不存在、无权限或不属于该控制器');
      expect(JSON.stringify(result.errors)).not.toMatch(/CastError|Cannot cast/i);
    }

    // CONFIGURED 配置非法 ObjectId / 不存在 / 他人配置
    for (const configuredWorkflowId of [
      'not-an-object-id',
      new mongoose.Types.ObjectId().toString(),
      other.configuredWorkflowId,
    ]) {
      const result = await createWorkflowFromIssueRaw(
        base.user.token,
        inputFor(base, { source: 'CONFIGURED', configuredWorkflowId }),
      );
      expect(result.errors?.[0].message).toContain('已配置工作流不存在或无权限');
      expect(JSON.stringify(result.errors)).not.toMatch(/CastError|Cannot cast/i);
    }

    const after = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    expect(after).toEqual(before);
  }, 40_000);

  it('API-CWF7(e) 本地控制器离线拒绝且不发 Issue 读取', async () => {
    const base = await setupBase('cwf7e');
    cleanup = baseCleanup(base);
    const before = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    await setControllerStatus(base.controllerId, 'offline');
    const result = await createWorkflowFromIssueRaw(base.user.token, inputFor(base));
    expect(result.errors?.[0].extensions?.code).toBe('CONTROLLER_UNAVAILABLE');
    expect(result.errors?.[0].message).toBe('controller is offline');
    const after = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    expect(after).toEqual(before);
  }, 30_000);

  it('API-CWF7(f) 云容器非 RUNNING/已删除拒绝（能力缓存命中反例）', async () => {
    const user = await createUser();
    const tag = uniqueTag('cwf7f');
    const cloudFake = await registerFakeController(user.token, tag, {
      type: 'cloud',
      isGitRepo: true,
    });
    const cloudWorkspaceId = await createWorkspace(user.token, cloudFake.controllerId, {
      path: '/home/fake/project',
      git: true,
    });
    const host = await seedCloudHostFixture(user, cloudFake.controllerId, {
      workspaceId: cloudWorkspaceId,
    });
    const recorder = attachFakeTrackerSupport(cloudFake, {
      defaultOrigin: 'git@github.com:owner/repo.git',
    });
    const fixture = await setupIssueWorkflowFixture(user.token, cloudFake.controllerId, {
      tag,
    });
    const capabilityKey = await seedCapabilityCache(cloudFake.controllerId, ['opencode']);
    cleanup = {
      token: user.token,
      fakes: [cloudFake],
      controllerIds: [cloudFake.controllerId],
      workspaceIds: [cloudWorkspaceId],
      templateIds: [fixture.templateId],
      configuredWorkflowIds: [fixture.configuredWorkflowId],
      cloudHostIds: [host.hostId],
      instanceIds: [],
      tenantIds: [],
      redisKeys: [capabilityKey],
      redisSubstrings: [user.userId, cloudFake.controllerId, cloudWorkspaceId],
    };
    await setControllerStatus(cloudFake.controllerId, 'online');
    expect(await getRedis().exists(capabilityKey)).toBe(1);

    const input = issueWorkflowInput({
      configuredWorkflowId: fixture.configuredWorkflowId,
      controllerId: cloudFake.controllerId,
      workingDirectoryId: cloudWorkspaceId,
      nodes: fixture.nodes,
    });
    const before = await countWorkflowSideEffects({
      controllerId: cloudFake.controllerId,
      cloudTrackerCommands: recorder.trackerCommands,
    });

    await host.update({ status: 'STOPPED', deletedAt: null });
    const stopped = await createWorkflowFromIssueRaw(user.token, input);
    expect(stopped.errors?.[0].extensions?.code).toBe('CONTROLLER_UNAVAILABLE');
    expect(stopped.errors?.[0].message).toBe('controller is offline');

    await host.update({ status: 'RUNNING', deletedAt: new Date() });
    const deleted = await createWorkflowFromIssueRaw(user.token, input);
    expect(deleted.errors?.[0].extensions?.code).toBe('CONTROLLER_UNAVAILABLE');
    expect(deleted.errors?.[0].message).toBe('controller is offline');

    expect(recorder.trackerCommands).toHaveLength(0);
    expect(recorder.gitStatusCommands).toHaveLength(0);
    const after = await countWorkflowSideEffects({
      controllerId: cloudFake.controllerId,
      cloudTrackerCommands: recorder.trackerCommands,
    });
    expect(after).toEqual(before);
  }, 40_000);

  it('API-CWF7(g)(h)(i) 工作目录禁用/不归属与配置不存在拒绝且不读 Issue', async () => {
    const base = await setupBase('cwf7ghi');
    const secondFake = await registerFakeController(base.user.token, uniqueTag('cwf7h'), {
      isGitRepo: true,
    });
    const secondWorkspaceId = await createWorkspace(base.user.token, secondFake.controllerId, {
      path: '/home/fake/second',
      git: true,
    });
    cleanup = baseCleanup(base, {
      fakes: [base.harness.fake, secondFake],
      controllerIds: [base.controllerId, secondFake.controllerId],
      workspaceIds: [base.workingDirectoryId, secondWorkspaceId],
      redisSubstrings: [
        base.user.userId,
        base.controllerId,
        base.workingDirectoryId,
        secondFake.controllerId,
        secondWorkspaceId,
      ],
    });
    const before = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });

    await setWorkingDirectoryEnabled(base.workingDirectoryId, false);
    const disabled = await createWorkflowFromIssueRaw(base.user.token, inputFor(base));
    expect(disabled.errors?.[0].message).toContain('工作目录不存在、无权限或不属于该控制器');
    await setWorkingDirectoryEnabled(base.workingDirectoryId, true);

    const mismatch = await createWorkflowFromIssueRaw(
      base.user.token,
      inputFor(base, { controllerId: base.controllerId, workingDirectoryId: secondWorkspaceId }),
    );
    expect(mismatch.errors?.[0].message).toContain('工作目录不存在、无权限或不属于该控制器');

    const missingConfig = await createWorkflowFromIssueRaw(
      base.user.token,
      inputFor(base, {
        source: 'CONFIGURED',
        configuredWorkflowId: new mongoose.Types.ObjectId().toString(),
      }),
    );
    expect(missingConfig.errors?.[0].message).toContain('已配置工作流不存在或无权限');

    const after = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    expect(after).toEqual(before);
  }, 40_000);

  it('API-CWF8 Issue 只读读取错误映射与零副作用', async () => {
    const base = await setupBase('cwf8');
    cleanup = baseCleanup(base);
    const before = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });

    const variants = [
      {
        issueNumber: 301,
        error: { success: false, code: 'GH_NOT_FOUND', error: 'issue not found' },
        expectedCode: 'GITHUB_ISSUE_NOT_FOUND',
        expectedMessage: 'issue not found',
      },
      {
        issueNumber: 302,
        error: { success: false, code: 'GH_UNAVAILABLE', error: 'github cli unavailable' },
        expectedCode: 'GITHUB_GH_UNAVAILABLE',
        expectedMessage: null,
      },
      {
        issueNumber: 303,
        error: { success: false, code: 'GH_SCOPE_INSUFFICIENT', error: 'github scope insufficient' },
        expectedCode: 'GITHUB_SCOPE_INSUFFICIENT',
        expectedMessage: null,
      },
      {
        issueNumber: 304,
        error: {
          success: false,
          code: 'GH_RATE_LIMITED',
          error: 'github rate limited',
          retryAfterSeconds: 30,
        },
        expectedCode: 'GITHUB_RATE_LIMITED',
        expectedMessage: null,
      },
    ];

    for (const variant of variants) {
      seedIssueDetailResponder(base.harness, { issueNumber: variant.issueNumber }, { error: variant.error });
      const commandsBefore = base.harness.trackerCommands.length;
      const result = await createWorkflowFromIssueRaw(
        base.user.token,
        inputFor(base, { issueNumber: variant.issueNumber, name: undefined }),
      );
      expect(result.errors?.length).toBeGreaterThan(0);
      expect(result.errors![0].extensions?.code).toBe(variant.expectedCode);
      if (variant.expectedMessage) {
        expect(result.errors![0].message).toBe(variant.expectedMessage);
      }
      if (variant.issueNumber === 304) {
        expect(result.errors![0].extensions?.retryAfterSeconds).toBe(30);
      }
      const serialized = JSON.stringify(result.errors);
      expect(serialized).not.toMatch(/Bearer|Authorization|token|\/home\/fake/i);
      const newCommands = base.harness.trackerCommands.slice(commandsBefore);
      expect(newCommands.filter((command) => command.action === 'issue_detail')).toHaveLength(1);
      const after = await countWorkflowSideEffects({
        controllerId: base.controllerId,
      });
      expect(after.instances).toBe(before.instances);
      expect(after.scopes).toBe(before.scopes);
      expect(after.triggers).toBe(before.triggers);
      expect(after.linkages).toBe(before.linkages);
    }

    // 仓库不匹配 → GITHUB_REPO_NOT_AUTHORIZED，不发送 issue_detail
    seedIssueDetailResponder(base.harness, { issueNumber: 305 });
    base.harness.setDefaultOrigin('git@github.com:owner/other.git');
    const commandsBeforeMismatch = base.harness.trackerCommands.length;
    const mismatch = await createWorkflowFromIssueRaw(
      base.user.token,
      inputFor(base, { issueNumber: 305, name: undefined }),
    );
    expect(mismatch.errors?.[0].extensions?.code).toBe('GITHUB_REPO_NOT_AUTHORIZED');
    expect(mismatch.errors?.[0].extensions?.code).not.toBe('GITHUB_REPO_NOT_FOUND');
    expect(base.harness.trackerCommands).toHaveLength(commandsBeforeMismatch);
    base.harness.setDefaultOrigin('git@github.com:owner/repo.git');

    const finalCounts = await countWorkflowSideEffects({ controllerId: base.controllerId });
    expect(finalCounts.instances).toBe(before.instances);
    expect(finalCounts.scopes).toBe(before.scopes);
    expect(finalCounts.triggers).toBe(before.triggers);
    expect(finalCounts.linkages).toBe(before.linkages);
  }, 60_000);

  it('API-CWF9 实例化第二道校验失败与 Worktree 回滚零残留', async () => {
    const base = await setupBase('cwf9');
    cleanup = baseCleanup(base);
    const capabilityKey = await seedCapabilityCache(base.controllerId, ['opencode']);
    cleanup.redisKeys!.push(capabilityKey);
    const before = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });

    // ① 空节点图（读取 Issue 成功后由实例化拒绝）
    const commandsBeforeEmpty = base.harness.trackerCommands.length;
    const emptyNodes = await createWorkflowFromIssueRaw(
      base.user.token,
      inputFor(base, { nodes: [], name: undefined }),
    );
    expect(emptyNodes.errors?.length).toBeGreaterThan(0);
    expect(emptyNodes.errors![0].message).toContain('工作流模板至少需要 1 个节点');
    expect(
      base.harness.trackerCommands
        .slice(commandsBeforeEmpty)
        .some((command) => command.action === 'issue_detail'),
    ).toBe(true);
    const afterEmpty = await countWorkflowSideEffects({ controllerId: base.controllerId });
    expect(afterEmpty.instances).toBe(before.instances);
    expect(afterEmpty.scopes).toBe(before.scopes);
    expect(afterEmpty.triggers).toBe(before.triggers);
    expect(afterEmpty.linkages).toBe(before.linkages);

    // ② 非法 AI Harness 配置
    const invalidAiNodes = [
      base.nodes[0],
      {
        nodeKey: 'exec',
        type: 'AI',
        name: '执行',
        stage: '默认阶段',
        prompts: ['执行'],
        artifactTitles: [],
        dependsOn: ['input'],
        requiresWorktree: false,
        agentConfig: { acpServerType: 'unsupported-harness-xyz', modeId: null, modelId: null, initNewWorktree: false },
      },
    ];
    const invalidAi = await createWorkflowFromIssueRaw(
      base.user.token,
      inputFor(base, { nodes: invalidAiNodes, name: undefined }),
    );
    expect(invalidAi.errors?.length).toBeGreaterThan(0);
    expect(JSON.stringify(invalidAi.errors)).toMatch(/unsupported-harness-xyz|不在该控制器可用列表内/);

    // ③ Worktree 创建失败回滚
    base.harness.fake.flags.failWorktreeAdd = true;
    const worktreeAddsBefore = base.harness.fake.worktreeAdds.length;
    const worktreesBefore = base.harness.fake.worktrees.length;
    const worktreeFailed = await createWorkflowFromIssueRaw(
      base.user.token,
      inputFor(base, { createWorkflowWorktree: true, name: undefined }),
    );
    expect(worktreeFailed.errors?.length).toBeGreaterThan(0);
    expect(worktreeFailed.errors![0].message).toContain('创建工作流 Worktree 失败');
    expect(JSON.stringify(worktreeFailed.errors)).not.toMatch(/Bearer|token|\/home\/fake/i);
    expect(base.harness.fake.worktreeAdds.length).toBeGreaterThan(worktreeAddsBefore);
    expect(base.harness.fake.worktrees.length).toBe(worktreesBefore);

    const after = await countWorkflowSideEffects({ controllerId: base.controllerId });
    expect(after.instances).toBe(before.instances);
    expect(after.scopes).toBe(before.scopes);
    expect(after.triggers).toBe(before.triggers);
    expect(after.linkages).toBe(before.linkages);
    const db = await getDb();
    expect(
      await db.collection('workflowinstances').countDocuments({
        controllerId: oid(base.controllerId),
        workflowWorktreePath: { $ne: null },
      }),
    ).toBe(0);
  }, 60_000);

  it('API-CWF10 同一 Issue 重复创建多个独立实例且无触发/联动/GitHub 写', async () => {
    const base = await setupBase('cwf10');
    cleanup = baseCleanup(base);
    const before = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    const expectedPrefill = expectedIssuePrefill({
      repoFullName: 'owner/repo',
      issueNumber: 123,
      issueTitle: 'Fix issue panel',
      issueUrl: 'https://github.com/owner/repo/issues/123',
      issueAuthor: 'octo-user',
      issueBody: 'Issue body markdown',
    });

    const first = await createWorkflowFromIssue(
      base.user.token,
      inputFor(base, { name: undefined }),
    );
    const second = await createWorkflowFromIssue(
      base.user.token,
      inputFor(base, { name: undefined }),
    );
    cleanup.instanceIds!.push(first.id, second.id);
    expect(first.id).not.toBe(second.id);
    for (const instance of [first, second]) {
      expect(instance.name).toBe('Fix issue panel');
      expect(instance.isolationMode).toBe('SHARED');
      expect(inputNodeOf(instance).prefilledInput).toBe(expectedPrefill);
    }

    const doc = (id: string) => readWorkflowDoc(id);
    const doc1 = await doc(first.id);
    const doc2 = await doc(second.id);
    expect(doc1.name).toBe('Fix issue panel');
    expect(doc2.name).toBe('Fix issue panel');
    expect(dbInputNode(doc1).prefilledInput).toBe(expectedPrefill);
    expect(dbInputNode(doc2).prefilledInput).toBe(expectedPrefill);

    const after = await countWorkflowSideEffects({
      controllerId: base.controllerId,
      trackerCommands: base.harness.trackerCommands,
    });
    expect(after.instances).toBe(before.instances + 2);
    expect(after.scopes).toBe(before.scopes);
    expect(after.triggers).toBe(before.triggers);
    expect(after.linkages).toBe(before.linkages);
    const commands = base.harness.trackerCommands.slice(before.trackerCommands);
    expect(commands.length).toBeGreaterThanOrEqual(1);
    for (const command of commands) {
      expect(command.action).toBe('issue_detail');
      for (const forbidden of ['token', 'Authorization', 'env']) {
        expect(command).not.toHaveProperty(forbidden);
      }
    }
  }, 40_000);

  it('API-CWF11 团队租户工作区归属正确与跨租户隔离/只读拒绝', async () => {
    const userA = await createUser();
    const tag = uniqueTag('cwf11');
    const team = await createTeamWorkspaceFixture(userA.token, userA.username, 'admin');
    const headers = { 'x-workspace-id': team.workspaceId };
    const teamHarness = await setupTeamTrackerHarness(
      userA,
      team.workspaceId,
      tag,
      { defaultOrigin: 'git@github.com:owner/repo.git' },
    );
    teamHarness.recorder.setResponder((command) => {
      if (command.action !== 'issue_detail') return defaultTrackerResult(String(command.action));
      return {
        success: true,
        data: buildIssueDetailData({
          repoFullName: 'owner/repo',
          issueNumber: 123,
          title: '团队工作区联动标题',
          body: '团队工作区正文',
          authorLogin: 'team-user',
          url: 'https://github.com/owner/repo/issues/123',
        }),
      };
    });
    const fixture = await setupIssueWorkflowFixture(userA.token, teamHarness.controllerId, {
      tag,
      headers,
    });
    const dev = await createUser();
    const devTeam = await createTeamWorkspaceFixture(dev.token, dev.username, 'developer');

    cleanup = {
      token: userA.token,
      fakes: [teamHarness.fake],
      controllerIds: [teamHarness.controllerId],
      workspaceIds: [team.workspaceId, teamHarness.workspaceId],
      templateIds: [fixture.templateId],
      configuredWorkflowIds: [fixture.configuredWorkflowId],
      instanceIds: [],
      tenantIds: [team.tenantId, devTeam.tenantId],
      cloudHostIds: [],
      redisKeys: [],
      redisSubstrings: [
        userA.userId,
        dev.userId,
        teamHarness.controllerId,
        teamHarness.workspaceId,
        team.workspaceId,
      ],
    };

    const input = issueWorkflowInput({
      configuredWorkflowId: fixture.configuredWorkflowId,
      controllerId: teamHarness.controllerId,
      workingDirectoryId: teamHarness.workspaceId,
      nodes: fixture.nodes,
    }, { name: undefined });
    const created = await createWorkflowFromIssue(userA.token, input, headers);
    cleanup.instanceIds!.push(created.id);
    const expectedPrefill = expectedIssuePrefill({
      repoFullName: 'owner/repo',
      issueNumber: 123,
      issueTitle: '团队工作区联动标题',
      issueUrl: 'https://github.com/owner/repo/issues/123',
      issueAuthor: 'team-user',
      issueBody: '团队工作区正文',
    });
    expect(created.name).toBe('团队工作区联动标题');
    expect(inputNodeOf(created).prefilledInput).toBe(expectedPrefill);
    expect(created.isolationMode).toBe('SHARED');

    const doc = await readWorkflowDoc(created.id);
    expect(String(doc.tenantId)).toBe(team.tenantId);
    expect(String(doc.resourceWorkspaceId)).toBe(team.workspaceId);
    expect(String(doc.userId)).toBe(userA.userId);
    expect(String(doc.controllerId)).toBe(teamHarness.controllerId);
    expect(String(doc.workingDirectoryId)).toBe(teamHarness.workspaceId);

    const detail = await queryWorkflowInstanceDetail(userA.token, created.id, {
      selectPrefill: true,
      headers,
    });
    expect(detail.body.errors).toBeUndefined();
    expect(detail.instance.name).toBe('团队工作区联动标题');
    expect(inputNodeOf(detail.instance).prefilledInput).toBe(expectedPrefill);

    // 跨租户用户不可见
    const userB = await createUser();
    const foreign = await queryWorkflowInstanceSelection(
      userB.token,
      created.id,
      'id nodeKey type status prefilledInput',
    );
    if (foreign.data?.workflowInstance) {
      throw new Error(`cross-tenant instance leaked: ${JSON.stringify(foreign.data.workflowInstance)}`);
    }
    expect(JSON.stringify(foreign)).not.toContain('团队工作区联动标题');
    expect(JSON.stringify(foreign)).not.toContain('团队工作区正文');

    // 只读 developer 拒绝且零副作用
    const commandsBefore = teamHarness.recorder.trackerCommands.length;
    const readonly = await createWorkflowFromIssueRaw(
      dev.token,
      input,
      { 'x-workspace-id': devTeam.globalWorkspaceId },
    );
    expect(readonly.errors?.length).toBeGreaterThan(0);
    expect(readonly.errors![0].message).toContain('global workspace is read-only');
    expect(teamHarness.recorder.trackerCommands).toHaveLength(commandsBefore);
    const db = await getDb();
    expect(
      await db.collection('workflowinstances').countDocuments({
        controllerId: oid(teamHarness.controllerId),
      }),
    ).toBe(1);
  }, 60_000);
});
