import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import {
  HAS_WORKBENCH_ENV,
  HOME_NEEDS_YOU_COUNT,
  NEEDS_YOU_INBOX,
  assertWorkbenchEnv,
  createFrontUser,
  createFreshController,
  createOfflineController,
  createSessionOn,
  createStalledWorkgroup,
  createWorkbenchTeamFixture,
  createWorkingDirectory,
  createWorkflowHumanInstance,
  findOutbox,
  gql,
  gqlError,
  getDb,
  getMcpReviewTimeoutMs,
  oid,
  seedElicitationInteraction,
  seedPermissionInteraction,
  seedReviewDoc,
  updateWorkflowNodes,
  type FakeController,
  type FrontUser,
  type WorkbenchTeamFixture,
} from './workbench-support.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';

describe.skipIf(!HAS_WORKBENCH_ENV)('needsYouInbox 聚合与只读安全（API-WB-11 ~ API-WB-20 / API-WB-32）', () => {
  let main: FrontUser;
  let fake: FakeController;
  let workingDirectoryId = '';
  let personalWs = '';
  let offlineControllerId = '';
  let team: WorkbenchTeamFixture;

  beforeAll(async () => {
    assertWorkbenchEnv();
    main = await createFrontUser();
    fake = await createFreshController(main, { tag: 'ny' });
    workingDirectoryId = await createWorkingDirectory(main, fake.controllerId);
    personalWs = String(await personalGlobalWorkspaceId(await getDb(), main.userId));
    offlineControllerId = await createOfflineController(main);
    team = await createWorkbenchTeamFixture();
  }, 120_000);

  afterAll(() => {
    fake?.disconnect();
  });

  beforeEach(async () => {
    const db = await getDb();
    const userIds = [oid(main.userId), oid(team.admin.userId), oid(team.developer.userId)];
    await Promise.all([
      db.collection('sessioninteractions').deleteMany({
        $or: [{ userId: { $in: userIds } }, { interactionId: { $regex: '^wb[0-9]+-' } }],
      }),
      db.collection('sessionreviews').deleteMany({ userId: { $in: userIds } }),
      db.collection('sessions').deleteMany({ userId: { $in: userIds } }),
      db.collection('workflowinstances').deleteMany({ userId: { $in: userIds } }),
      db.collection('workgroups').deleteMany({ userId: { $in: userIds } }),
      db.collection('workgroupmembers').deleteMany({ userId: { $in: userIds } }),
    ]);
  });

  function inbox(
    token: string,
    options: { limit?: number; workspaceId?: string } = {},
  ): Promise<{ needsYouInbox: any }> {
    return gql(
      NEEDS_YOU_INBOX,
      options.limit === undefined ? {} : { limit: options.limit },
      token,
      options.workspaceId ? { 'x-workspace-id': options.workspaceId } : undefined,
    );
  }

  function homeCount(token: string, workspaceId?: string): Promise<{ homeOverview: any }> {
    return gql(
      HOME_NEEDS_YOU_COUNT,
      undefined,
      token,
      workspaceId ? { 'x-workspace-id': workspaceId } : undefined,
    );
  }

  it('API-WB-11 鉴权与 limit 入参边界', async () => {
    const anon = await gqlError(NEEDS_YOU_INBOX, undefined, undefined);
    expect(anon.message).toBe('Not authenticated');
    for (const limit of [0, 101, -1]) {
      const invalid = await gqlError(NEEDS_YOU_INBOX, { limit }, main.token, {
        'x-workspace-id': personalWs,
      });
      expect(invalid.code).toBe('BAD_USER_INPUT');
    }
    const sessionId = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
    });
    await seedPermissionInteraction({
      userId: main.userId,
      tenantId: main.tenantId,
      sessionId,
      interactionId: 'wb11-perm',
    });
    const limited = await inbox(main.token, { limit: 1, workspaceId: personalWs });
    expect(limited.needsYouInbox.items).toHaveLength(1);
    expect(limited.needsYouInbox.totalCount).toBe(1);
    expect(limited.needsYouInbox.truncated).toBe(false);
    expect(limited.needsYouInbox.partial).toBe(false);
    const hundred = await inbox(main.token, { limit: 100, workspaceId: personalWs });
    expect(hundred.needsYouInbox.items).toHaveLength(1);
    const defaulted = await inbox(main.token, { workspaceId: personalWs });
    expect(defaulted.needsYouInbox.items).toHaveLength(1);
  });

  it('API-WB-12 五类来源聚合与 payload 精确映射（仅对应 payload 非空）', async () => {
    const session = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
      title: 'WB12 session',
    });
    const permission = await seedPermissionInteraction({
      userId: main.userId,
      tenantId: main.tenantId,
      sessionId: session,
      interactionId: 'wb12-perm',
    });
    const elicitation = await seedElicitationInteraction({
      userId: main.userId,
      tenantId: main.tenantId,
      sessionId: session,
      interactionId: 'wb12-elic',
    });
    const review = await seedReviewDoc({
      userId: main.userId,
      tenantId: main.tenantId,
      sessionId: session,
      files: [
        { path: 'src/a.ts', absPath: '/w/src/a.ts' },
        { path: 'src/b.ts', absPath: '/w/src/b.ts' },
      ],
      summary: '评审摘要',
    });
    const wf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB12 workflow',
    });
    await updateWorkflowNodes(wf.instanceId, (nodes) =>
      nodes.map((node) =>
        node.type === 'HUMAN'
          ? { ...node, status: 'READY', dependsOn: [], startedAt: new Date('2026-01-01T00:00:00Z') }
          : node,
      ),
    );
    const group = await createStalledWorkgroup(main, fake, workingDirectoryId, {
      workspaceId: personalWs,
      name: 'WB12 group',
    });

    const res = await inbox(main.token, { limit: 50, workspaceId: personalWs });
    const inboxData = res.needsYouInbox;
    expect(inboxData.partial).toBe(false);
    expect(inboxData.truncated).toBe(false);
    expect(inboxData.totalCount).toBe(inboxData.items.length);
    const keys = inboxData.items.map((item: any) => item.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        `permission:wb12-perm`,
        `elicitation:wb12-elic`,
        `review:${review._id}`,
        `workflow:${wf.instanceId}:${wf.humanNodeId}`,
        `workgroup:${group.groupId}:${group.memberSlug}`,
      ]),
    );
    const byKey = new Map<string, any>(inboxData.items.map((item: any) => [item.key, item]));
    const perm = byKey.get('permission:wb12-perm');
    expect(perm).toMatchObject({
      kind: 'PERMISSION',
      sourceId: String(permission._id),
      sessionId: session,
      route: `/sessions/${session}#interaction-wb12-perm`,
    });
    expect(perm.permission).toMatchObject({
      requestId: 'wb12-perm',
      toolCall: { toolCallId: 'tc-wb-1', title: 'Bash' },
      options: [
        { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
        { optionId: 'allow_always', name: '始终允许', kind: 'allow_always' },
        { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' },
      ],
    });
    expect([perm.elicitation, perm.review, perm.workflowHumanNode, perm.workgroupStalled]).toEqual([
      null,
      null,
      null,
      null,
    ]);
    const elic = byKey.get('elicitation:wb12-elic');
    expect(elic.kind).toBe('ELICITATION');
    expect(elic.sourceId).toBe(String(elicitation._id));
    expect(elic.elicitation).toMatchObject({
      requestId: 'wb12-elic',
      mode: 'form',
      message: '请输入信息',
      url: null,
    });
    expect(elic.permission).toBeNull();
    const rev = byKey.get(`review:${review._id}`);
    expect(rev).toMatchObject({
      kind: 'SESSION_REVIEW',
      sourceId: String(review._id),
      sessionId: session,
      route: `/sessions/${session}?review=${review._id}`,
    });
    expect(rev.review).toEqual({
      reviewId: String(review._id),
      files: ['src/a.ts', 'src/b.ts'],
      summary: '评审摘要',
    });
    expect(rev.expiresAt).toBe(
      new Date(new Date(rev.createdAt).getTime() + getMcpReviewTimeoutMs()).toISOString(),
    );
    const wfItem = byKey.get(`workflow:${wf.instanceId}:${wf.humanNodeId}`);
    expect(wfItem).toMatchObject({
      kind: 'WORKFLOW_HUMAN_NODE',
      sourceId: wf.humanNodeId,
      route: `/workflows/${wf.instanceId}`,
      expiresAt: null,
    });
    expect(wfItem.workflowHumanNode).toMatchObject({
      instanceId: wf.instanceId,
      nodeId: wf.humanNodeId,
      instanceName: 'WB12 workflow',
      nodeStatus: 'READY',
      canReject: false,
      unavailableReason: null,
    });
    expect(wfItem.createdAt).toBe(new Date('2026-01-01T00:00:00Z').toISOString());
    const wgItem = byKey.get(`workgroup:${group.groupId}:${group.memberSlug}`);
    expect(wgItem).toMatchObject({
      kind: 'WORKGROUP_STALLED',
      sourceId: group.memberId,
      sessionId: group.memberSessionId,
      route: `/workgroups/${group.groupId}`,
      expiresAt: null,
    });
    expect(wgItem.workgroupStalled).toMatchObject({
      workgroupId: group.groupId,
      workgroupName: 'WB12 group',
      memberId: group.memberId,
      memberSlug: group.memberSlug,
    });
    for (const item of inboxData.items) {
      expect(typeof item.title).toBe('string');
      expect(item.route.startsWith('/')).toBe(true);
      expect(typeof item.createdAt).toBe('string');
      const payloadCount = [
        item.permission,
        item.elicitation,
        item.review,
        item.workflowHumanNode,
        item.workgroupStalled,
      ].filter(Boolean).length;
      expect(payloadCount).toBe(1);
    }
  });

  it('API-WB-13 交互有效项过滤、归属隔离、节点/归档/已删除会话口径与零副作用', async () => {
    const normal = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
      title: 'WB13 normal',
    });
    const archived = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
      title: 'WB13 archived',
      archivedAt: new Date(),
    });
    const wfNode = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
      workflowInstanceId: new mongoose.Types.ObjectId().toString(),
    });
    const wgNode = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
      workgroupInstanceId: new mongoose.Types.ObjectId().toString(),
    });
    const otherWsSession = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: new mongoose.Types.ObjectId().toString(),
    });
    const deletedSessionId = new mongoose.Types.ObjectId().toString();

    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: normal, interactionId: 'wb13-valid',
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: archived, interactionId: 'wb13-archived',
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: wfNode, interactionId: 'wb13-wf-node',
    });
    await seedElicitationInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: wgNode, interactionId: 'wb13-wg-node',
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: normal, interactionId: 'wb13-expired',
      expiresAt: new Date(Date.now() - 1000),
    });
    for (const status of ['ACCEPTED', 'DECLINED', 'CANCELLED', 'EXPIRED', 'FAILED']) {
      await seedPermissionInteraction({
        userId: main.userId, tenantId: main.tenantId, sessionId: normal,
        interactionId: `wb13-${status}`, status,
      });
    }
    await seedPermissionInteraction({
      userId: team.developer.userId, tenantId: main.tenantId, sessionId: normal, interactionId: 'wb13-other-user',
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: otherWsSession, interactionId: 'wb13-other-ws',
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: deletedSessionId, interactionId: 'wb13-deleted-session',
    });

    const before = await (await getDb()).collection('sessioninteractions').find({ userId: oid(main.userId) }).toArray();
    const res = await inbox(main.token, { limit: 50, workspaceId: personalWs });
    const interactionIds = res.needsYouInbox.items
      .map((item: any) => item.permission?.requestId ?? item.elicitation?.requestId)
      .filter(Boolean)
      .sort();
    expect(interactionIds).toEqual(['wb13-archived', 'wb13-valid', 'wb13-wf-node', 'wb13-wg-node']);
    expect(res.needsYouInbox.totalCount).toBe(4);
    expect(res.needsYouInbox.partial).toBe(false);
    const after = await (await getDb()).collection('sessioninteractions').find({ userId: oid(main.userId) }).toArray();
    expect(after.map((d: any) => d.status)).toEqual(before.map((d: any) => d.status));
  });

  it('API-WB-14 Review 直查不受 20/50 截断、派生截止、归档保留/已删除排除', async () => {
    const session = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
    });
    const archived = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
      archivedAt: new Date(),
    });
    const otherWs = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: new mongoose.Types.ObjectId().toString(),
    });
    const deletedSessionId = new mongoose.Types.ObjectId().toString();
    const now = Date.now();
    for (let index = 0; index < 25; index += 1) {
      await seedReviewDoc({
        userId: main.userId,
        tenantId: main.tenantId,
        sessionId: session,
        createdAt: new Date(now - 30_000 - index * 1000),
        files: [{ path: `src/${index}.ts`, absPath: `/w/src/${index}.ts` }],
      });
    }
    await seedReviewDoc({
      userId: main.userId, tenantId: main.tenantId, sessionId: session,
      createdAt: new Date(now - getMcpReviewTimeoutMs() - 60_000),
    });
    for (const status of ['APPROVED', 'REJECTED', 'CANCELLED']) {
      await seedReviewDoc({ userId: main.userId, tenantId: main.tenantId, sessionId: session, status });
    }
    await seedReviewDoc({
      userId: main.userId, tenantId: main.tenantId, sessionId: archived,
      createdAt: new Date(now - 5000),
      files: [{ path: 'src/archived.ts', absPath: '/w/src/archived.ts' }],
    });
    await seedReviewDoc({
      userId: main.userId, tenantId: main.tenantId, sessionId: deletedSessionId,
      createdAt: new Date(now - 5000),
    });
    await seedReviewDoc({
      userId: main.userId, tenantId: main.tenantId, sessionId: otherWs,
      createdAt: new Date(now - 5000),
    });
    await seedReviewDoc({
      userId: team.developer.userId, tenantId: main.tenantId, sessionId: session,
      createdAt: new Date(now - 5000),
    });

    const res = await inbox(main.token, { limit: 100, workspaceId: personalWs });
    const reviews = res.needsYouInbox.items.filter((item: any) => item.kind === 'SESSION_REVIEW');
    expect(reviews).toHaveLength(26);
    expect(res.needsYouInbox.totalCount).toBe(26);
    for (const item of reviews) {
      expect(item.review.files).toHaveLength(1);
      expect(item.review.files[0]).toMatch(/^src\/.+\.ts$/);
      expect(Date.parse(item.expiresAt)).toBe(Date.parse(item.createdAt) + getMcpReviewTimeoutMs());
      expect(item.route).toBe(`/sessions/${item.sessionId}?review=${item.sourceId}`);
    }
    const raw = await (await getDb()).collection('sessionreviews').findOne({ _id: oid(reviews[0].sourceId) });
    expect(raw).not.toHaveProperty('expiresAt');
  });

  it('API-WB-15 WORKFLOW_HUMAN_NODE 状态/过滤/canReject/不可用原因/派生字段', async () => {
    const wf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB15 active',
    });
    const sessionForNode = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
      workflowInstanceId: wf.instanceId,
    });
    await updateWorkflowNodes(wf.instanceId, (nodes) => {
      const template = nodes.find((node) => node.type === 'HUMAN')!;
      const ai = nodes.find((node) => node.type === 'AI')!;
      const base = { ...template, sessionId: oid(sessionForNode) };
      return [
        { ...base, nodeId: 'ready-node', name: 'Ready', status: 'READY', dependsOn: [], startedAt: null, createdAt: new Date('2026-01-01T00:00:00Z') },
        { ...base, nodeId: 'running-node', name: 'Running', status: 'RUNNING', dependsOn: ['ready-node'], startedAt: new Date('2026-01-02T00:00:00Z') },
        { ...base, nodeId: 'rework-node', name: 'Rework', status: 'REWORK', dependsOn: ['ready-node'], startedAt: new Date('2026-01-03T00:00:00Z') },
        { ...base, nodeId: 'done-node', name: 'Done', status: 'DONE', dependsOn: [] },
        { ...base, nodeId: 'init-node', name: 'Init', status: 'INITIALIZING', dependsOn: [] },
        { ...ai, status: 'RUNNING' },
      ];
    });
    const offlineWf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB15 offline',
    });
    const offlineNodes = await updateWorkflowNodes(offlineWf.instanceId, (nodes) =>
      nodes.map((node) => (node.type === 'HUMAN' ? { ...node, status: 'READY', dependsOn: [] } : node)),
    );
    const offlineNodeId = String(offlineNodes.find((node) => node.type === 'HUMAN')!.nodeId);
    await (await getDb()).collection('workflowinstances').updateOne(
      { _id: oid(offlineWf.instanceId) },
      { $set: { controllerId: oid(offlineControllerId) } },
    );
    const deletedWf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB15 deleted controller',
    });
    const deletedNodes = await updateWorkflowNodes(deletedWf.instanceId, (nodes) =>
      nodes.map((node) => (node.type === 'HUMAN' ? { ...node, status: 'READY', dependsOn: [] } : node)),
    );
    const deletedNodeId = String(deletedNodes.find((node) => node.type === 'HUMAN')!.nodeId);
    await (await getDb()).collection('workflowinstances').updateOne(
      { _id: oid(deletedWf.instanceId) },
      { $set: { controllerId: new mongoose.Types.ObjectId() } },
    );
    for (const patch of [
      { archivedAt: new Date() },
      { deletedAt: new Date() },
      { finishedAt: new Date() },
    ]) {
      const other = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
        name: 'WB15 excluded',
        instancePatch: patch,
      });
      void other;
    }
    const otherWsWf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB15 other ws',
    });
    await (await getDb()).collection('workflowinstances').updateOne(
      { _id: oid(otherWsWf.instanceId) },
      { $set: { resourceWorkspaceId: new mongoose.Types.ObjectId() } },
    );

    const res = await inbox(main.token, { limit: 50, workspaceId: personalWs });
    const nodes = res.needsYouInbox.items.filter((item: any) => item.kind === 'WORKFLOW_HUMAN_NODE');
    const byNode = new Map<string, any>(nodes.map((item: any) => [item.workflowHumanNode.nodeId, item]));
    expect(Array.from(byNode.keys()).sort()).toEqual(
      [deletedNodeId, offlineNodeId, 'ready-node', 'rework-node', 'running-node'].sort(),
    );
    expect(byNode.get('ready-node')).toMatchObject({
      sourceId: 'ready-node',
      createdAt: new Date('2026-01-01T00:00:00Z').toISOString(),
      workflowHumanNode: {
        nodeStatus: 'READY',
        canReject: false,
        unavailableReason: null,
        nodeName: 'Ready',
      },
    });
    expect(byNode.get('running-node').workflowHumanNode).toMatchObject({
      nodeStatus: 'RUNNING', canReject: true, unavailableReason: null,
    });
    expect(byNode.get('rework-node').workflowHumanNode).toMatchObject({
      nodeStatus: 'REWORK', canReject: true, unavailableReason: null,
    });
    const offlineItem = nodes.find((item: any) => item.workflowHumanNode.instanceId === offlineWf.instanceId)!;
    expect(offlineItem.workflowHumanNode.unavailableReason).toBe('CONTROLLER_OFFLINE');
    const deletedControllerItem = nodes.find((item: any) => item.workflowHumanNode.instanceId === deletedWf.instanceId)!;
    expect(deletedControllerItem.workflowHumanNode.unavailableReason).toBe('CONTROLLER_DELETED');
    expect(byNode.get('ready-node')?.workflowHumanNode).toMatchObject({
      instanceId: wf.instanceId,
      nodeId: 'ready-node',
      instanceName: 'WB15 active',
    });
    const otherExcluded = nodes.filter(
      (item: any) => item.workflowHumanNode.instanceName === 'WB15 excluded' || item.workflowHumanNode.instanceName === 'WB15 other ws',
    );
    expect(otherExcluded).toHaveLength(0);
  });

  it('API-WB-16 WORKGROUP_STALLED 派生、过滤与只读零副作用', async () => {
    const stalledGroup = await createStalledWorkgroup(main, fake, workingDirectoryId, {
      workspaceId: personalWs,
      name: 'WB16 stalled',
    });
    const sessionIdling = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
      status: 'idling',
    });
    const sessionRunning = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
      status: 'running',
    });
    await (await getDb()).collection('acpmessages').insertOne({
      sessionId: oid(stalledGroup.memberSessionId),
      direction: 'output',
      type: 'text',
      content: 'hello',
      createdAt: new Date('2026-01-05T00:00:00Z'),
      updatedAt: new Date('2026-01-05T00:00:00Z'),
    } as never);
    const archivedGroup = await createStalledWorkgroup(main, fake, workingDirectoryId, {
      workspaceId: personalWs,
      name: 'WB16 archived',
    });
    await (await getDb()).collection('workgroups').updateOne(
      { _id: oid(archivedGroup.groupId) },
      { $set: { status: 'ARCHIVED', archivedAt: new Date() } },
    );
    const deletedGroup = await createStalledWorkgroup(main, fake, workingDirectoryId, {
      workspaceId: personalWs,
      name: 'WB16 deleted',
    });
    await (await getDb()).collection('workgroups').updateOne(
      { _id: oid(deletedGroup.groupId) },
      { $set: { deletedAt: new Date() } },
    );
    // 对照成员（同一活跃组）：低计数 / running 会话 / DESTROYED / HUMAN / idleActionAt 缺失
    const db = await getDb();
    await db.collection('workgroupmembers').insertMany([
      {
        _id: new mongoose.Types.ObjectId(), userId: oid(main.userId), tenantId: oid(main.tenantId),
        workgroupId: oid(stalledGroup.groupId), slug: 'low', kind: 'MEMBER', subject: 'low',
        state: 'ACTIVE', idleActionCount: 1, idleActionAt: new Date(), sessionId: oid(sessionIdling),
        createdAt: new Date(), updatedAt: new Date(),
      },
      {
        _id: new mongoose.Types.ObjectId(), userId: oid(main.userId), tenantId: oid(main.tenantId),
        workgroupId: oid(stalledGroup.groupId), slug: 'running', kind: 'MEMBER', subject: 'running',
        state: 'ACTIVE', idleActionCount: 2, idleActionAt: new Date(), sessionId: oid(sessionRunning),
        createdAt: new Date(), updatedAt: new Date(),
      },
      {
        _id: new mongoose.Types.ObjectId(), userId: oid(main.userId), tenantId: oid(main.tenantId),
        workgroupId: oid(stalledGroup.groupId), slug: 'destroyed', kind: 'MEMBER', subject: 'destroyed',
        state: 'DESTROYED', idleActionCount: 2, idleActionAt: new Date(), sessionId: oid(sessionIdling),
        createdAt: new Date(), updatedAt: new Date(),
      },
      {
        _id: new mongoose.Types.ObjectId(), userId: oid(main.userId), tenantId: oid(main.tenantId),
        workgroupId: oid(stalledGroup.groupId), slug: 'human2', kind: 'HUMAN', subject: 'human',
        state: 'ACTIVE', idleActionCount: 2, idleActionAt: new Date(),
        createdAt: new Date(), updatedAt: new Date(),
      },
      {
        _id: new mongoose.Types.ObjectId(), userId: oid(main.userId), tenantId: oid(main.tenantId),
        workgroupId: oid(stalledGroup.groupId), slug: 'no-idle-at', kind: 'MEMBER', subject: 'no-idle',
        state: 'ACTIVE', idleActionCount: 2, idleActionAt: null, sessionId: oid(sessionIdling),
        createdAt: new Date(), updatedAt: new Date(),
      },
    ] as never);
    const before = await db.collection('workgroupmembers').findOne({ _id: oid(stalledGroup.memberId) });

    const res = await inbox(main.token, { limit: 50, workspaceId: personalWs });
    const items = res.needsYouInbox.items.filter((item: any) => item.kind === 'WORKGROUP_STALLED');
    expect(items.map((item: any) => item.workgroupStalled.workgroupId)).toEqual([stalledGroup.groupId]);
    expect(items[0].workgroupStalled).toMatchObject({
      workgroupId: stalledGroup.groupId,
      workgroupName: 'WB16 stalled',
      memberId: stalledGroup.memberId,
      memberSlug: stalledGroup.memberSlug,
      memberSubject: '@orchestrator',
      statusSubject: 'idling',
      statusDescription: '等待人工催促',
    });
    const lastActivity = items[0].workgroupStalled.lastSessionActivityAt;
    expect(typeof lastActivity).toBe('string');
    expect(Number.isFinite(Date.parse(lastActivity))).toBe(true);
    expect(Date.parse(lastActivity)).toBeGreaterThanOrEqual(
      new Date('2026-01-05T00:00:00Z').getTime(),
    );
    expect(items[0]).toMatchObject({
      sourceId: stalledGroup.memberId,
      route: `/workgroups/${stalledGroup.groupId}`,
      expiresAt: null,
    });
    const after = await db.collection('workgroupmembers').findOne({ _id: oid(stalledGroup.memberId) });
    expect(after?.idleActionCount).toBe(before?.idleActionCount);
    expect(after?.idleActionAt).toEqual(before?.idleActionAt);
  });

  it('API-WB-17 统一排序与过期过滤（含重复调用稳定）', async () => {
    const session = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
    });
    const now = Date.now();
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: session,
      interactionId: 'wb17-late-perm', expiresAt: new Date(now + 20 * 60 * 1000),
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: session,
      interactionId: 'wb17-early-perm', expiresAt: new Date(now + 5 * 60 * 1000),
    });
    await seedReviewDoc({
      userId: main.userId, tenantId: main.tenantId, sessionId: session,
      createdAt: new Date(now - 10 * 60 * 1000),
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: session,
      interactionId: 'wb17-expired', expiresAt: new Date(now - 1000),
    });
    const wf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB17 wf',
    });
    await updateWorkflowNodes(wf.instanceId, (nodes) =>
      nodes.map((node) =>
        node.type === 'HUMAN' ? { ...node, status: 'READY', dependsOn: [], startedAt: new Date(now - 60_000) } : node,
      ),
    );
    const wg = await createStalledWorkgroup(main, fake, workingDirectoryId, {
      workspaceId: personalWs,
      name: 'WB17 wg',
    });
    void wg;

    const first = await inbox(main.token, { limit: 50, workspaceId: personalWs });
    const second = await inbox(main.token, { limit: 50, workspaceId: personalWs });
    const keys1 = first.needsYouInbox.items.map((i: any) => i.key);
    const keys2 = second.needsYouInbox.items.map((i: any) => i.key);
    expect(keys1).toEqual(keys2);
    expect(keys1.some((key: string) => key === 'permission:wb17-expired')).toBe(false);
    const withExpiry = first.needsYouInbox.items.filter((i: any) => i.expiresAt);
    expect(withExpiry).toHaveLength(3);
    const times = withExpiry.map((i: any) => Date.parse(i.expiresAt));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const noExpiry = first.needsYouInbox.items.filter((i: any) => !i.expiresAt);
    expect(noExpiry.map((i: any) => i.kind)).toEqual(['WORKGROUP_STALLED', 'WORKFLOW_HUMAN_NODE']);
  });

  it('API-WB-18 totalCount/truncated/limit 与 HomeOverview.needsYouCount 同口径', async () => {
    const session = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
    });
    for (let i = 0; i < 5; i += 1) {
      await seedPermissionInteraction({
        userId: main.userId, tenantId: main.tenantId, sessionId: session,
        interactionId: `wb18-valid-${i}`, expiresAt: new Date(Date.now() + (i + 1) * 60_000),
        createdAt: new Date(Date.now() - i * 1000),
      });
    }
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: session,
      interactionId: 'wb18-expired', expiresAt: new Date(Date.now() - 1000),
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: session,
      interactionId: 'wb18-terminal', status: 'ACCEPTED',
    });

    const limited = await inbox(main.token, { limit: 2, workspaceId: personalWs });
    expect(limited.needsYouInbox).toMatchObject({ totalCount: 5, truncated: true, partial: false });
    expect(limited.needsYouInbox.items).toHaveLength(2);
    const full = await inbox(main.token, { limit: 50, workspaceId: personalWs });
    expect(full.needsYouInbox).toMatchObject({ totalCount: 5, truncated: false });
    expect(full.needsYouInbox.items).toHaveLength(5);

    const home = await homeCount(main.token, personalWs);
    expect(home.homeOverview.needsYouCount).toBe(5);
    expect(home.homeOverview.unreadTodoCount).toBeTypeOf('number');

    // 另一工作区上下文（团队 W2）：不泄露个人工作区存在性
    const w2 = await homeCount(team.admin.token, team.workspace2Id);
    expect(w2.homeOverview.needsYouCount).toBe(0);

    // 处理其中一项后收敛
    await gql(
      `mutation Respond($requestId: String!, $outcome: String!, $optionId: String) {
        respondPermission(requestId: $requestId, outcome: $outcome, optionId: $optionId)
      }`,
      { requestId: 'wb18-valid-0', outcome: 'selected', optionId: 'allow_once' },
      main.token,
      { 'x-workspace-id': personalWs },
    );
    const afterInbox = await inbox(main.token, { limit: 50, workspaceId: personalWs });
    expect(afterInbox.needsYouInbox.totalCount).toBe(4);
    const afterHome = await homeCount(main.token, personalWs);
    expect(afterHome.homeOverview.needsYouCount).toBe(4);
  });

  it('API-WB-19 Mixed 畸形数据清洗与单条容错', async () => {
    const session = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
    });
    const db = await getDb();
    const now = new Date();
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: session,
      interactionId: 'wb19-bad-toolcall',
      toolCall: 'not-an-object',
      options: [
        { optionId: 'ok', name: 'OK', kind: 'allow_once' },
        { optionId: 'dup', name: 'Dup1', kind: 'allow_once' },
        { optionId: 'dup', name: 'Dup2', kind: 'allow_once' },
        { optionId: 'bad', name: 'Bad', kind: 'unknown' },
        { optionId: '', name: 'Empty', kind: 'reject_once' },
        { optionId: 'reject', name: '', kind: 'reject_once' },
        null,
      ],
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: session,
      interactionId: 'wb19-bad-toolcall-empty-id',
      toolCall: { toolCallId: '' },
      options: 'not-array',
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId: session,
      interactionId: 'wb19-normal',
      toolCall: { toolCallId: 'tc-ok', title: 'Bash', kind: 'shell', rawInput: { a: 1 }, locations: [] },
    });
    await db.collection('sessioninteractions').insertOne({
      _id: new mongoose.Types.ObjectId(),
      userId: oid(main.userId), tenantId: oid(main.tenantId), sessionId: oid(session),
      interactionId: 'wb19-bad-elic', kind: 'ELICITATION', status: 'PENDING',
      mode: 'other', message: 123, url: { bad: true }, requestedSchema: ['array'],
      createdAt: now, updatedAt: now, expiresAt: new Date(now.getTime() + 10 * 60_000),
    } as never);
    await seedReviewDoc({
      userId: main.userId, tenantId: main.tenantId, sessionId: session,
      files: [
        { path: 'src/a.ts', absPath: '/w/a.ts' },
        { path: 'src/b.ts', absPath: '/w/b.ts' },
        'legacy.ts',
        null,
        12,
        { path: '' },
        { path: '   ' },
        { absPath: '/w/no-path' },
        { path: 123 },
        { path: 'src/a.ts', absPath: '/w/a.ts' },
        {},
      ],
      summary: 99,
    });

    const res = await inbox(main.token, { limit: 50, workspaceId: personalWs });
    expect(res.needsYouInbox.partial).toBe(false);
    const perm = res.needsYouInbox.items.find((i: any) => i.permission?.requestId === 'wb19-bad-toolcall');
    expect(perm.permission.toolCall).toBeNull();
    expect(perm.permission.options).toEqual([
      { optionId: 'ok', name: 'OK', kind: 'allow_once' },
      { optionId: 'dup', name: 'Dup1', kind: 'allow_once' },
    ]);
    const emptyId = res.needsYouInbox.items.find(
      (i: any) => i.permission?.requestId === 'wb19-bad-toolcall-empty-id',
    );
    expect(emptyId.permission).toMatchObject({ toolCall: null, options: [] });
    const normal = res.needsYouInbox.items.find((i: any) => i.permission?.requestId === 'wb19-normal');
    expect(normal.permission.toolCall).toMatchObject({ toolCallId: 'tc-ok', title: 'Bash', kind: 'shell' });
    const elic = res.needsYouInbox.items.find((i: any) => i.elicitation?.requestId === 'wb19-bad-elic');
    expect(elic.elicitation).toEqual({
      requestId: 'wb19-bad-elic', mode: null, message: null, requestedSchema: null, url: null,
    });
    const review = res.needsYouInbox.items.find((i: any) => i.kind === 'SESSION_REVIEW');
    expect(review.review).toEqual({
      reviewId: review.sourceId,
      files: ['src/a.ts', 'src/b.ts', 'legacy.ts'],
      summary: null,
    });
    expect(JSON.stringify(res)).not.toContain('not-an-object');
    expect(JSON.stringify(res)).not.toContain('Bad');
  });

  it('API-WB-20 跨工作区/跨租户隔离与全局工作区只读读权限', async () => {
    const adminSession = await createSessionOn(team.admin, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      tenantId: team.tenantId,
    });
    const devSession = await createSessionOn(team.developer, fake.controllerId, workingDirectoryId, {
      workspaceId: team.workspaceId,
      tenantId: team.tenantId,
    });
    const adminReview = await seedReviewDoc({
      userId: team.admin.userId, tenantId: team.tenantId, sessionId: adminSession,
    });
    const devReview = await seedReviewDoc({
      userId: team.developer.userId, tenantId: team.tenantId, sessionId: devSession,
    });
    void adminReview;
    const adminInbox = await inbox(team.admin.token, { workspaceId: team.workspaceId });
    expect(adminInbox.needsYouInbox.items.some((i: any) => i.key === `review:${adminReview._id}`)).toBe(true);
    expect(adminInbox.needsYouInbox.items.some((i: any) => i.key === `review:${devReview._id}`)).toBe(false);

    const devInbox = await inbox(team.developer.token, { workspaceId: team.workspaceId });
    expect(devInbox.needsYouInbox.items.some((i: any) => i.key === `review:${devReview._id}`)).toBe(true);
    expect(devInbox.needsYouInbox.items.some((i: any) => i.key === `review:${adminReview._id}`)).toBe(false);

    // 全局工作区 developer 可正常读取收件箱/计数（不被只读拦截），不泄露其他工作区
    const devGlobalInbox = await inbox(team.developer.token, { workspaceId: team.globalWorkspaceId });
    expect(devGlobalInbox.needsYouInbox.partial).toBe(false);
    expect(devGlobalInbox.needsYouInbox.items.some((i: any) => i.key === `review:${devReview._id}`)).toBe(false);
    const devGlobalHome = await homeCount(team.developer.token, team.globalWorkspaceId);
    expect(devGlobalHome.homeOverview.needsYouCount).toBe(devGlobalInbox.needsYouInbox.totalCount);

    const w2 = await inbox(team.admin.token, { workspaceId: team.workspace2Id });
    expect(w2.needsYouInbox.items.some((i: any) => i.key === `review:${adminReview._id}`)).toBe(false);

    const outsider = await createFrontUser();
    const outsiderInbox = await inbox(outsider.token);
    expect(outsiderInbox.needsYouInbox.items).toHaveLength(0);
    for (const item of [...adminInbox.needsYouInbox.items, ...devInbox.needsYouInbox.items]) {
      expect(item.route.startsWith('/')).toBe(true);
    }
  });

  it('API-WB-32 索引迁移 053 不变量与领域文档/既有集合保持', async () => {
    const db = await getDb();
    const indexes = await db.collection('sessioninteractions').indexes();
    const inboxIndex = indexes.find((i: any) => i.name === 'session_interaction_user_status_expires');
    expect(inboxIndex).toBeTruthy();
    expect(inboxIndex.key).toEqual({ tenantId: 1, userId: 1, status: 1, expiresAt: 1 });
    expect(inboxIndex.unique).toBeFalsy();
    expect(inboxIndex.expireAfterSeconds).toBeUndefined();
    expect(inboxIndex.partialFilterExpression).toBeUndefined();
    for (const name of [
      'uniq_session_interaction_id',
      'session_interaction_session_created',
      'session_interaction_session_status_expires',
      'session_interaction_elicitation',
    ]) {
      expect(indexes.some((i: any) => i.name === name), `missing ${name}`).toBe(true);
    }
    const reviewIndexes = await db.collection('sessionreviews').indexes();
    expect(reviewIndexes.some((i: any) => i.name === 'session_review_status_created')).toBe(true);
    expect(reviewIndexes.some((i: any) => i.name === 'session_interaction_user_status_expires')).toBe(false);
    const ledger = await db.collection('migrations').findOne({ name: '053-session-interaction-inbox-index' });
    expect(ledger).toBeTruthy();
    const doc = await import('node:fs/promises').then((fs) =>
      fs.readFile(
        new URL('../../../../docs/knowledges/domain/50-会话与交互/01-聚合与实体.md', import.meta.url),
        'utf8',
      ),
    );
    expect(doc).toContain('{tenantId,userId,status,expiresAt}');
  });
});
