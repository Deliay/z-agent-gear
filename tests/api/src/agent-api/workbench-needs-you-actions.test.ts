import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import {
  HAS_WORKBENCH_ENV,
  HOME_NEEDS_YOU_COUNT,
  NEEDS_YOU_INBOX,
  assertWorkbenchEnv,
  createFreshController,
  createFrontUser,
  createOfflineController,
  createStalledWorkgroup,
  createSessionOn,
  createWorkbenchTeamFixture,
  createWorkingDirectory,
  createWorkflowHumanInstance,
  gql,
  gqlError,
  getDb,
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

const RESPOND_PERMISSION = `
  mutation RespondPermission($requestId: String!, $outcome: String!, $optionId: String) {
    respondPermission(requestId: $requestId, outcome: $outcome, optionId: $optionId)
  }
`;

const RESPOND_ELICITATION = `
  mutation RespondElicitation($requestId: String!, $action: ElicitationAction!, $values: JSON) {
    respondElicitation(requestId: $requestId, action: $action, values: $values)
  }
`;

const RESPOND_ELICITATION_RAW = `
  mutation RespondElicitationRaw($requestId: String!, $action: String!, $values: JSON) {
    respondElicitation(requestId: $requestId, action: $action, values: $values)
  }
`;

const SUBMIT_REVIEW = `
  mutation SubmitReview($id: ID!, $input: SubmitSessionReviewInput!) {
    submitSessionReview(id: $id, input: $input) { id status comment resolvedAt fileReviews }
  }
`;

const SUBMIT_REVIEW_RAW = `
  mutation SubmitReviewRaw($id: ID!, $input: JSON!) {
    submitSessionReview(id: $id, input: $input) { id status comment resolvedAt }
  }
`;

const COMPLETE_HUMAN = `
  mutation CompleteHuman($instanceId: ID!, $nodeId: ID!, $input: String) {
    completeHumanNode(instanceId: $instanceId, nodeId: $nodeId, input: $input) { id status }
  }
`;

const REJECT_NODE = `
  mutation RejectNode($instanceId: ID!, $nodeId: ID!, $reason: String!) {
    rejectNode(instanceId: $instanceId, nodeId: $nodeId, reason: $reason) { id status }
  }
`;

const NUDGE = `
  mutation Nudge($id: ID!, $memberId: ID!, $note: String) {
    nudgeWorkgroupMember(id: $id, memberId: $memberId, note: $note) { id slug subject description sender receivers unreadForHuman }
  }
`;

describe.skipIf(!HAS_WORKBENCH_ENV)('Needs You 动作复用既有 mutation（API-WB-21 ~ API-WB-27）', () => {
  let main: FrontUser;
  let fake: FakeController;
  let workingDirectoryId = '';
  let personalWs = '';
  let offlineControllerId = '';
  let team: WorkbenchTeamFixture;
  let teamController: FakeController;
  let teamWorkingDirectoryId = '';
  let teamControllerG: FakeController;

  beforeAll(async () => {
    assertWorkbenchEnv();
    main = await createFrontUser();
    fake = await createFreshController(main, { tag: 'act' });
    workingDirectoryId = await createWorkingDirectory(main, fake.controllerId);
    personalWs = String(await personalGlobalWorkspaceId(await getDb(), main.userId));
    offlineControllerId = await createOfflineController(main);
    team = await createWorkbenchTeamFixture();
    teamController = await createFreshController(team.admin, {
      workspaceId: team.workspaceId,
      tag: 'act-team',
    });
    teamWorkingDirectoryId = await createWorkingDirectory(team.admin, teamController.controllerId, {
      workspaceId: team.workspaceId,
    });
    teamControllerG = await createFreshController(team.admin, {
      workspaceId: team.globalWorkspaceId,
      tag: 'act-g',
    });
  }, 120_000);

  afterAll(() => {
    fake?.disconnect();
    teamController?.disconnect();
    teamControllerG?.disconnect();
  });

  beforeEach(async () => {
    const db = await getDb();
    const userIds = [
      oid(main.userId),
      oid(team.admin.userId),
      oid(team.developer.userId),
      oid(team.admin2.userId),
    ];
    await Promise.all([
      db.collection('sessioninteractions').deleteMany({
        $or: [{ userId: { $in: userIds } }, { interactionId: { $regex: '^wb[0-9]+-' } }],
      }),
      db.collection('sessionreviews').deleteMany({ userId: { $in: userIds } }),
      db.collection('sessions').deleteMany({ userId: { $in: userIds } }),
      db.collection('workflowinstances').deleteMany({ userId: { $in: userIds } }),
      db.collection('workgroups').deleteMany({ userId: { $in: userIds } }),
      db.collection('workgroupmembers').deleteMany({ userId: { $in: userIds } }),
      db.collection('todoitems').deleteMany({ userId: { $in: userIds } }),
    ]);
  });

  function inbox(token: string, workspaceId?: string): Promise<{ needsYouInbox: any }> {
    return gql(
      NEEDS_YOU_INBOX,
      { limit: 50 },
      token,
      workspaceId ? { 'x-workspace-id': workspaceId } : undefined,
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

  it('API-WB-21 respondPermission 成功/冲突/他用户/无选项只读入箱', async () => {
    const sessionId = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId, interactionId: 'wb21-perm',
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId, interactionId: 'wb21-no-options',
      options: [],
    });
    const before = await (await getDb()).collection('sessioninteractions').findOne({ interactionId: 'wb21-perm' });
    expect(before?.status).toBe('PENDING');

    const ok = await gql<{ respondPermission: boolean }>(
      RESPOND_PERMISSION,
      { requestId: 'wb21-perm', outcome: 'selected', optionId: 'allow_once' },
      main.token,
    );
    expect(ok.respondPermission).toBe(true);
    const db = await getDb();
    const row = await db.collection('sessioninteractions').findOne({ interactionId: 'wb21-perm' });
    expect(row?.status).toBe('ACCEPTED');
    expect(row?.response).toMatchObject({ outcome: 'selected', optionId: 'allow_once' });

    const afterInbox = await inbox(main.token, personalWs);
    expect(afterInbox.needsYouInbox.items.some((i: any) => i.key === 'permission:wb21-perm')).toBe(false);
    expect(afterInbox.needsYouInbox.items.some((i: any) => i.key === 'permission:wb21-no-options')).toBe(true);
    const noOpt = afterInbox.needsYouInbox.items.find((i: any) => i.key === 'permission:wb21-no-options');
    expect(noOpt.permission.options).toEqual([]);

    const dup = await gqlError(
      RESPOND_PERMISSION,
      { requestId: 'wb21-perm', outcome: 'selected', optionId: 'allow_once' },
      main.token,
    );
    expect(dup.message).toBe('Todo item not found or already handled');
    const rowAfterDup = await db.collection('sessioninteractions').findOne({ interactionId: 'wb21-perm' });
    expect(rowAfterDup?.respondedAt).toEqual(row?.respondedAt);

    const other = await gqlError(
      RESPOND_PERMISSION,
      { requestId: 'wb21-no-options', outcome: 'selected', optionId: 'allow_once' },
      team.admin2.token,
    );
    expect(other.message).toBe('Todo item not found or already handled');
    const untouched = await db.collection('sessioninteractions').findOne({ interactionId: 'wb21-no-options' });
    expect(untouched?.status).toBe('PENDING');
  });

  it('API-WB-22 respondElicitation 表单/链接/终态/重复/过期/他用户/非法枚举', async () => {
    const sessionId = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
    });
    await seedElicitationInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId, interactionId: 'wb22-form',
      requestedSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    });
    await seedElicitationInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId, interactionId: 'wb22-url', mode: 'url',
      url: 'https://example.com/form',
    });
    await seedElicitationInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId, interactionId: 'wb22-decline',
    });
    await seedElicitationInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId, interactionId: 'wb22-cancel',
    });
    await seedElicitationInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId, interactionId: 'wb22-expired',
      expiresAt: new Date(Date.now() - 1000),
    });
    await seedElicitationInteraction({
      userId: team.admin2.userId, tenantId: main.tenantId, sessionId, interactionId: 'wb22-other',
    });
    const db = await getDb();

    const form = await gql<{ respondElicitation: boolean }>(
      RESPOND_ELICITATION,
      { requestId: 'wb22-form', action: 'accept', values: { name: 'Alice' } },
      main.token,
    );
    expect(form.respondElicitation).toBe(true);
    const formRow = await db.collection('sessioninteractions').findOne({ interactionId: 'wb22-form' });
    expect(formRow?.status).toBe('ACCEPTED');
    expect(formRow?.response).toMatchObject({ action: 'accept', values: { name: 'Alice' } });

    const url = await gql<{ respondElicitation: boolean }>(
      RESPOND_ELICITATION,
      { requestId: 'wb22-url', action: 'accept', values: null },
      main.token,
    );
    expect(url.respondElicitation).toBe(true);
    const urlRow = await db.collection('sessioninteractions').findOne({ interactionId: 'wb22-url' });
    expect(urlRow?.status).toBe('ACCEPTED');
    expect(urlRow?.response).toMatchObject({ action: 'accept' });

    const declined = await gql<{ respondElicitation: boolean }>(
      RESPOND_ELICITATION,
      { requestId: 'wb22-decline', action: 'decline', values: null },
      main.token,
    );
    expect(declined.respondElicitation).toBe(true);
    const declinedRow = await db.collection('sessioninteractions').findOne({ interactionId: 'wb22-decline' });
    expect(declinedRow?.status).toBe('DECLINED');
    expect(declinedRow?.response).toMatchObject({ action: 'decline' });

    const cancelled = await gql<{ respondElicitation: boolean }>(
      RESPOND_ELICITATION,
      { requestId: 'wb22-cancel', action: 'cancel', values: null },
      main.token,
    );
    expect(cancelled.respondElicitation).toBe(true);
    const cancelledRow = await db.collection('sessioninteractions').findOne({ interactionId: 'wb22-cancel' });
    expect(cancelledRow?.status).toBe('CANCELLED');
    expect(cancelledRow?.response).toMatchObject({ action: 'cancel' });

    const after = await inbox(main.token, personalWs);
    for (const id of ['wb22-form', 'wb22-url', 'wb22-decline', 'wb22-cancel']) {
      expect(after.needsYouInbox.items.some((i: any) => i.key === `elicitation:${id}`)).toBe(false);
    }
    expect(after.needsYouInbox.items.some((i: any) => i.key === 'elicitation:wb22-other')).toBe(false);
    expect(after.needsYouInbox.items.some((i: any) => i.key === 'elicitation:wb22-expired')).toBe(false);

    for (const requestId of ['wb22-form', 'wb22-expired', 'wb22-other']) {
      const err = await gqlError(
        RESPOND_ELICITATION,
        { requestId, action: 'accept', values: null },
        main.token,
      );
      expect(err.message).toBe('Todo item not found or already handled');
    }
    const otherRow = await db.collection('sessioninteractions').findOne({ interactionId: 'wb22-other' });
    expect(otherRow?.status).toBe('PENDING');

    const enumErr = await gqlError(
      RESPOND_ELICITATION_RAW,
      { requestId: 'wb22-cancel', action: 'approve', values: null },
      main.token,
    );
    expect(enumErr.message).toMatch(/ElicitationAction|approve/);
    const valuesErr = await gqlError(
      RESPOND_ELICITATION_RAW,
      { requestId: 'wb22-other', action: 'accept', values: ['not', 'object'] },
      team.admin2.token,
    );
    expect(valuesErr.errors.length).toBeGreaterThan(0);
  });

  it('API-WB-23 submitSessionReview approve/reject/comment、冲突与非法载荷/枚举', async () => {
    const sessionId = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
    });
    const review1 = await seedReviewDoc({
      userId: main.userId, tenantId: main.tenantId, sessionId,
      files: [
        { path: 'src/a.ts', absPath: '/w/src/a.ts' },
        { path: 'src/b.ts', absPath: '/w/src/b.ts' },
      ],
    });
    const review2 = await seedReviewDoc({ userId: main.userId, tenantId: main.tenantId, sessionId });
    const review3 = await seedReviewDoc({ userId: main.userId, tenantId: main.tenantId, sessionId });

    const approved = await gql<{ submitSessionReview: any }>(
      SUBMIT_REVIEW,
      { id: String(review1._id), input: { fileReviews: {}, comment: '通过意见', status: 'approve' } },
      main.token,
    );
    expect(approved.submitSessionReview).toMatchObject({
      status: 'APPROVED', comment: '通过意见', fileReviews: {},
    });
    expect(approved.submitSessionReview.resolvedAt).toBeTruthy();
    const db = await getDb();
    const row1 = await db.collection('sessionreviews').findOne({ _id: review1._id });
    expect(row1).toMatchObject({ status: 'APPROVED', comment: '通过意见', fileReviews: {} });

    const rejected = await gql<{ submitSessionReview: any }>(
      SUBMIT_REVIEW,
      { id: String(review2._id), input: { fileReviews: {}, comment: '驳回意见', status: 'reject' } },
      main.token,
    );
    expect(rejected.submitSessionReview.status).toBe('REJECTED');
    const commented = await gql<{ submitSessionReview: any }>(
      SUBMIT_REVIEW,
      { id: String(review3._id), input: { fileReviews: {}, comment: '仅评论意见', status: 'comment' } },
      main.token,
    );
    expect(commented.submitSessionReview.status).toBe('COMMENTED');

    const inboxData = await inbox(main.token, personalWs);
    for (const review of [review1, review2, review3]) {
      expect(inboxData.needsYouInbox.items.some((i: any) => i.key === `review:${review._id}`)).toBe(false);
    }
    expect((await homeCount(main.token, personalWs)).homeOverview.needsYouCount).toBe(0);

    const dup = await gqlError(
      SUBMIT_REVIEW,
      { id: String(review1._id), input: { fileReviews: {}, comment: '重复', status: 'approve' } },
      main.token,
    );
    expect(dup.message).toBe('Review not found or already resolved');

    // 非法载荷（键域不在 files / 超长文本）→ 既有校验拒绝且不改状态
    const pendingReview = await seedReviewDoc({ userId: main.userId, tenantId: main.tenantId, sessionId });
    const badKey = await gqlError(
      SUBMIT_REVIEW,
      { id: String(pendingReview._id), input: { fileReviews: { 'not-a-file.ts': [] }, comment: 'x', status: 'approve' } },
      main.token,
    );
    expect(badKey.errors.length).toBeGreaterThan(0);
    const tooLong = await gqlError(
      SUBMIT_REVIEW,
      { id: String(pendingReview._id), input: { fileReviews: {}, comment: 'a'.repeat(10001), status: 'approve' } },
      main.token,
    );
    expect(tooLong.errors.length).toBeGreaterThan(0);
    const stillPending = await db.collection('sessionreviews').findOne({ _id: pendingReview._id });
    expect(stillPending?.status).toBe('PENDING');

    // 错误枚举值（APPROVED 非 SessionReviewAction）由 GraphQL 校验拒绝
    const enumErr = await gqlError(
      SUBMIT_REVIEW_RAW,
      { id: String(pendingReview._id), input: JSON.stringify({ fileReviews: {}, comment: 'x', status: 'APPROVED' }) },
      main.token,
    );
    expect(enumErr.errors.length).toBeGreaterThan(0);
    const enumErr2 = await gqlError(
      `mutation Bad($id: ID!, $input: SubmitSessionReviewInput!) { submitSessionReview(id: $id, input: $input) { id } }`,
      { id: String(pendingReview._id), input: { fileReviews: {}, comment: 'x', status: 'APPROVED' } },
      main.token,
    );
    expect(enumErr2.errors.length).toBeGreaterThan(0);
    const stillPending2 = await db.collection('sessionreviews').findOne({ _id: pendingReview._id });
    expect(stillPending2?.status).toBe('PENDING');
  });

  it('API-WB-24 completeHumanNode/rejectNode 成功、REWORK、离线实例、首节点与非 HUMAN 拒绝', async () => {
    const wf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB24 flow',
    });
    const aiNodeId = String(wf.nodes.find((node) => node.type === 'AI')!.nodeId);
    const complete = await gql<{ completeHumanNode: any }>(
      COMPLETE_HUMAN,
      { instanceId: wf.instanceId, nodeId: wf.humanNodeId, input: '产物A' },
      main.token,
    );
    expect(complete.completeHumanNode.status).toBe('DONE');
    const inboxAfterComplete = await inbox(main.token, personalWs);
    expect(
      inboxAfterComplete.needsYouInbox.items.some(
        (i: any) => i.key === `workflow:${wf.instanceId}:${wf.humanNodeId}`,
      ),
    ).toBe(false);

    const reworkWf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB24 rework',
    });
    await updateWorkflowNodes(reworkWf.instanceId, (nodes) =>
      nodes.map((node) =>
        node.type === 'HUMAN' ? { ...node, status: 'REWORK', dependsOn: ['upstream'] } : node,
      ),
    );
    const reworked = await gql<{ completeHumanNode: any }>(
      COMPLETE_HUMAN,
      { instanceId: reworkWf.instanceId, nodeId: reworkWf.humanNodeId, input: '返工产物' },
      main.token,
    );
    expect(reworked.completeHumanNode.status).toBe('DONE');

    const rejectWf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB24 reject',
    });
    await updateWorkflowNodes(rejectWf.instanceId, (nodes) => {
      const template = nodes.find((node) => node.type === 'HUMAN')!;
      return nodes.map((node) =>
        node.type === 'HUMAN'
          ? { ...node, status: 'RUNNING', dependsOn: ['upstream-node'] }
          : node,
      ).concat([]).map((node) => node);
    });
    // 添加一个上游人类节点以便 verify 状态变化
    await updateWorkflowNodes(rejectWf.instanceId, (nodes) => {
      const human = nodes.find((node) => node.type === 'HUMAN')!;
      return [
        { ...human, nodeId: 'upstream-node', name: 'Upstream', status: 'RUNNING', dependsOn: [] },
        { ...human, status: 'RUNNING', dependsOn: ['upstream-node'] },
        ...nodes.filter((node) => node.type !== 'HUMAN'),
      ];
    });
    const rejectNodes = (await (await getDb()).collection('workflowinstances').findOne({ _id: oid(rejectWf.instanceId) }))?.nodes as any[];
    const targetNode = rejectNodes.find((n) => n.dependsOn?.includes('upstream-node'))!;
    const rejected = await gql<{ rejectNode: any }>(
      REJECT_NODE,
      { instanceId: rejectWf.instanceId, nodeId: String(targetNode.nodeId), reason: '需重做' },
      main.token,
    );
    expect(rejected.rejectNode.status).toBe('REJECT');
    const rejectInbox = await inbox(main.token, personalWs);
    expect(
      rejectInbox.needsYouInbox.items.some(
        (i: any) => i.key === `workflow:${rejectWf.instanceId}:${targetNode.nodeId}`,
      ),
    ).toBe(false);

    // 离线实例（控制器 offline/已删除）→ 拒绝且状态不变
    const offlineWf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB24 offline',
    });
    const db = await getDb();
    await db.collection('workflowinstances').updateOne(
      { _id: oid(offlineWf.instanceId) },
      { $set: { controllerId: oid(offlineControllerId) } },
    );
    const offlineErr = await gqlError(
      COMPLETE_HUMAN,
      { instanceId: offlineWf.instanceId, nodeId: offlineWf.humanNodeId, input: 'x' },
      main.token,
    );
    expect(offlineErr.message).toContain('工作流实例不可用（控制器离线或已删除）');
    const offlineAfter = await db.collection('workflowinstances').findOne({ _id: oid(offlineWf.instanceId) });
    expect(offlineAfter?.nodes.find((n: any) => n.nodeId === offlineWf.humanNodeId)?.status).not.toBe('DONE');
    const offlineRejectErr = await gqlError(
      REJECT_NODE,
      { instanceId: offlineWf.instanceId, nodeId: offlineWf.humanNodeId, reason: 'x' },
      main.token,
    );
    expect(offlineRejectErr.message).toContain('工作流实例不可用（控制器离线或已删除）');

    // 首节点 reject 被拒
    const firstWf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB24 first',
    });
    const firstErr = await gqlError(
      REJECT_NODE,
      { instanceId: firstWf.instanceId, nodeId: firstWf.humanNodeId, reason: 'x' },
      main.token,
    );
    expect(firstErr.message).toContain('首节点，没有上游节点可打回');

    // 非 HUMAN 节点 complete 被拒
    const nonHumanErr = await gqlError(
      COMPLETE_HUMAN,
      { instanceId: wf.instanceId, nodeId: aiNodeId, input: 'x' },
      main.token,
    );
    expect(nonHumanErr.message).toContain('不是人类节点，不能人工完成');
  });

  it('API-WB-25 nudgeWorkgroupMember 成功/状态变化/归档/销毁/跨租户/note 限制', async () => {
    const group = await createStalledWorkgroup(main, fake, workingDirectoryId, {
      workspaceId: personalWs,
      name: 'WB25 stalled',
    });
    const db = await getDb();
    const inboxBefore = await inbox(main.token, personalWs);
    expect(inboxBefore.needsYouInbox.items.some((i: any) => i.key === `workgroup:${group.groupId}:${group.memberSlug}`)).toBe(true);

    const nudged = await gql<{ nudgeWorkgroupMember: any }>(
      NUDGE,
      { id: group.groupId, memberId: group.memberId, note: '请继续补充测试' },
      main.token,
    );
    expect(nudged.nudgeWorkgroupMember).toMatchObject({ sender: 'human', receivers: [group.memberSlug] });
    expect(`${nudged.nudgeWorkgroupMember.subject}${nudged.nudgeWorkgroupMember.description}`).toContain('请继续补充测试');
    const memberAfter = await db.collection('workgroupmembers').findOne({ _id: oid(group.memberId) });
    expect(memberAfter?.idleActionCount).toBe(0);

    const inboxAfter = await inbox(main.token, personalWs);
    expect(inboxAfter.needsYouInbox.items.some((i: any) => i.key === `workgroup:${group.groupId}:${group.memberSlug}`)).toBe(false);

    // 已恢复（会话 running）→ INVALID_STATE
    await db.collection('sessions').updateOne({ _id: oid(group.memberSessionId) }, { $set: { status: 'running' } });
    const restoredErr = await gqlError(
      NUDGE,
      { id: group.groupId, memberId: group.memberId, note: null },
      main.token,
    );
    expect(restoredErr.code).toBe('INVALID_STATE');
    await db.collection('sessions').updateOne({ _id: oid(group.memberSessionId) }, { $set: { status: 'idling' } });

    // note > 500
    const longNoteErr = await gqlError(
      NUDGE,
      { id: group.groupId, memberId: group.memberId, note: 'a'.repeat(501) },
      main.token,
    );
    expect(longNoteErr.errors.length).toBeGreaterThan(0);

    // 归档组拒绝且零副作用
    const archivedGroup = await createStalledWorkgroup(main, fake, workingDirectoryId, {
      workspaceId: personalWs,
      name: 'WB25 archived',
    });
    await gql(
      `mutation Archive($id: ID!) { archiveWorkgroup(id: $id, destroyWorktrees: false) { id status } }`,
      { id: archivedGroup.groupId },
      main.token,
    );
    const archivedErr = await gqlError(
      NUDGE,
      { id: archivedGroup.groupId, memberId: archivedGroup.memberId, note: null },
      main.token,
    );
    expect(archivedErr.code).toBe('INVALID_STATE');

    // 软删组拒绝且成员状态零副作用，收件箱不返回该项
    const softDeletedGroup = await createStalledWorkgroup(main, fake, workingDirectoryId, {
      workspaceId: personalWs,
      name: 'WB25 soft deleted',
    });
    const softMemberBefore = await db
      .collection('workgroupmembers')
      .findOne({ _id: oid(softDeletedGroup.memberId) });
    await db.collection('workgroups').updateOne(
      { _id: oid(softDeletedGroup.groupId) },
      { $set: { deletedAt: new Date() } },
    );
    const softErr = await gqlError(
      NUDGE,
      { id: softDeletedGroup.groupId, memberId: softDeletedGroup.memberId, note: null },
      main.token,
    );
    expect(softErr.errors.length).toBeGreaterThan(0);
    const softMemberAfter = await db
      .collection('workgroupmembers')
      .findOne({ _id: oid(softDeletedGroup.memberId) });
    expect(softMemberAfter?.idleActionCount).toBe(softMemberBefore?.idleActionCount);
    const softInbox = await inbox(main.token, personalWs);
    expect(
      softInbox.needsYouInbox.items.some(
        (i: any) => i.key === `workgroup:${softDeletedGroup.groupId}:${softDeletedGroup.memberSlug}`,
      ),
    ).toBe(false);

    // 跨租户/不存在组（无存在性泄露，拒绝）
    const outsider = await createFrontUser();
    const crossErr = await gqlError(
      NUDGE,
      { id: group.groupId, memberId: group.memberId, note: null },
      outsider.token,
    );
    expect(crossErr.errors.length).toBeGreaterThan(0);

    // 不存在/销毁成员
    const badMemberErr = await gqlError(
      NUDGE,
      { id: group.groupId, memberId: new mongoose.Types.ObjectId().toString(), note: null },
      main.token,
    );
    expect(badMemberErr.code).toBe('NOT_FOUND');
  });

  it('API-WB-26 跨用户/跨工作区拒绝、全局工作区 developer 只读与个人归属拆分', async () => {
    // W1 普通工作区 developer 对工作区资源写动作（nudge）可成功
    const w1Group = await createStalledWorkgroup(team.admin, teamController, teamWorkingDirectoryId, {
      workspaceId: team.workspaceId,
      name: 'WB26 W1 group',
    });
    const w1Nudge = await gql<{ nudgeWorkgroupMember: any }>(
      NUDGE,
      { id: w1Group.groupId, memberId: w1Group.memberId, note: 'W1 催促' },
      team.developer.token,
      { 'x-workspace-id': team.workspaceId },
    );
    expect(w1Nudge.nudgeWorkgroupMember.sender).toBe('human');

    // 全局工作区 G：admin 创建工作流人类节点实例与工作组/停滞成员
    const gWd = await createWorkingDirectory(team.admin, teamControllerG.controllerId, {
      workspaceId: team.globalWorkspaceId,
      path: `/tmp/wb-g-${Date.now().toString(36)}`,
    });
    const gWf = await createWorkflowHumanInstance(team.admin, teamControllerG.controllerId, gWd, {
      workspaceId: team.globalWorkspaceId,
      name: 'WB26 G workflow',
    });
    const gGroup = await createStalledWorkgroup(team.admin, teamControllerG, gWd, {
      workspaceId: team.globalWorkspaceId,
      name: 'WB26 G group',
    });

    // developer 在 G 对工作区资源写动作全部拒绝（只读）且零副作用
    const db = await getDb();
    const wfBefore = await db.collection('workflowinstances').findOne({ _id: oid(gWf.instanceId) });
    const memberBefore = await db.collection('workgroupmembers').findOne({ _id: oid(gGroup.memberId) });
    for (const [mutation, variables] of [
      [COMPLETE_HUMAN, { instanceId: gWf.instanceId, nodeId: gWf.humanNodeId, input: 'x' }],
      [REJECT_NODE, { instanceId: gWf.instanceId, nodeId: gWf.humanNodeId, reason: 'x' }],
      [NUDGE, { id: gGroup.groupId, memberId: gGroup.memberId, note: 'x' }],
    ] as const) {
      const err = await gqlError(mutation, variables as Record<string, unknown>, team.developer.token, {
        'x-workspace-id': team.globalWorkspaceId,
      });
      expect(err.message).toMatch(/read-only|FORBIDDEN/);
    }
    const wfAfter = await db.collection('workflowinstances').findOne({ _id: oid(gWf.instanceId) });
    const memberAfter = await db.collection('workgroupmembers').findOne({ _id: oid(gGroup.memberId) });
    expect(wfAfter?.nodes).toEqual(wfBefore?.nodes);
    expect(memberAfter?.idleActionCount).toBe(memberBefore?.idleActionCount);

    // developer 在 G 读取收件箱正常
    const devGlobalInbox = await inbox(team.developer.token, team.globalWorkspaceId);
    expect(devGlobalInbox.needsYouInbox.partial).toBe(false);
    expect(devGlobalInbox.needsYouInbox.items.some((i: any) => i.workflowHumanNode?.instanceId === gWf.instanceId)).toBe(true);

    // 个人归属拆分：admin 托管会话在 G 的 PERMISSION/ELICITATION/Review 对 developer 不可见且不可响应
    const adminSession = await createSessionOn(team.admin, teamControllerG.controllerId, gWd, {
      workspaceId: team.globalWorkspaceId,
      tenantId: team.tenantId,
      title: 'WB26 admin G session',
    });
    const adminPerm = await seedPermissionInteraction({
      userId: team.admin.userId, tenantId: team.tenantId, sessionId: adminSession,
      interactionId: 'wb26-admin-perm',
    });
    const adminElic = await seedElicitationInteraction({
      userId: team.admin.userId, tenantId: team.tenantId, sessionId: adminSession,
      interactionId: 'wb26-admin-elic',
    });
    const adminReview = await seedReviewDoc({
      userId: team.admin.userId, tenantId: team.tenantId, sessionId: adminSession,
    });
    // developer 本人托管会话在 G 的个人归属项
    const devSession = await createSessionOn(team.developer, teamControllerG.controllerId, gWd, {
      workspaceId: team.globalWorkspaceId,
      tenantId: team.tenantId,
      title: 'WB26 dev G session',
    });
    const devPerm = await seedPermissionInteraction({
      userId: team.developer.userId, tenantId: team.tenantId, sessionId: devSession,
      interactionId: 'wb26-dev-perm',
    });
    await seedElicitationInteraction({
      userId: team.developer.userId, tenantId: team.tenantId, sessionId: devSession,
      interactionId: 'wb26-dev-elic',
    });
    const devReview = await seedReviewDoc({
      userId: team.developer.userId, tenantId: team.tenantId, sessionId: devSession,
    });

    const devInbox = await inbox(team.developer.token, team.globalWorkspaceId);
    const devKeys = devInbox.needsYouInbox.items.map((i: any) => i.key);
    expect(devKeys).toContain('permission:wb26-dev-perm');
    expect(devKeys).toContain('elicitation:wb26-dev-elic');
    expect(devKeys).toContain(`review:${devReview._id}`);
    expect(devKeys).not.toContain('permission:wb26-admin-perm');
    expect(devKeys).not.toContain('elicitation:wb26-admin-elic');
    expect(devKeys).not.toContain(`review:${adminReview._id}`);
    for (const item of devInbox.needsYouInbox.items) {
      if (item.permission) expect(item.permission.requestId).not.toBe('wb26-admin-perm');
      if (item.elicitation) expect(item.elicitation.requestId).not.toBe('wb26-admin-elic');
    }
    void adminPerm; void adminElic;

    // developer 用 admin 的 requestId/reviewId 提交 → 逐字拒绝且零副作用
    const otherPermErr = await gqlError(
      RESPOND_PERMISSION,
      { requestId: 'wb26-admin-perm', outcome: 'selected', optionId: 'allow_once' },
      team.developer.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(otherPermErr.message).toBe('Todo item not found or already handled');
    const otherElicErr = await gqlError(
      RESPOND_ELICITATION,
      { requestId: 'wb26-admin-elic', action: 'accept', values: null },
      team.developer.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(otherElicErr.message).toBe('Todo item not found or already handled');
    const otherReviewErr = await gqlError(
      SUBMIT_REVIEW,
      { id: String(adminReview._id), input: { fileReviews: {}, comment: 'x', status: 'approve' } },
      team.developer.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(otherReviewErr.message).toBe('Review not found or already resolved');
    expect((await db.collection('sessioninteractions').findOne({ interactionId: 'wb26-admin-perm' }))?.status).toBe('PENDING');
    expect((await db.collection('sessionreviews').findOne({ _id: adminReview._id }))?.status).toBe('PENDING');

    // developer 本人 G 项允许响应/提交（不被只读拦截）
    const countBefore = (await homeCount(team.developer.token, team.globalWorkspaceId)).homeOverview.needsYouCount;
    const devPermOk = await gql<{ respondPermission: boolean }>(
      RESPOND_PERMISSION,
      { requestId: 'wb26-dev-perm', outcome: 'selected', optionId: 'allow_once' },
      team.developer.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(devPermOk.respondPermission).toBe(true);
    const devElicOk = await gql<{ respondElicitation: boolean }>(
      RESPOND_ELICITATION,
      { requestId: 'wb26-dev-elic', action: 'accept', values: { name: 'Dev' } },
      team.developer.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(devElicOk.respondElicitation).toBe(true);
    const devReviewOk = await gql<{ submitSessionReview: any }>(
      SUBMIT_REVIEW,
      { id: String(devReview._id), input: { fileReviews: {}, comment: 'dev ok', status: 'approve' } },
      team.developer.token,
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(devReviewOk.submitSessionReview.status).toBe('APPROVED');
    const devInboxAfter = await inbox(team.developer.token, team.globalWorkspaceId);
    expect(devInboxAfter.needsYouInbox.items.some((i: any) => i.key === 'permission:wb26-dev-perm')).toBe(false);
    expect(devInboxAfter.needsYouInbox.items.some((i: any) => i.key === 'elicitation:wb26-dev-elic')).toBe(false);
    expect(devInboxAfter.needsYouInbox.items.some((i: any) => i.key === `review:${devReview._id}`)).toBe(false);
    const countAfter = (await homeCount(team.developer.token, team.globalWorkspaceId)).homeOverview.needsYouCount;
    expect(countAfter).toBe(countBefore - 3);
    void devPerm; void devSession;
  });

  it('API-WB-27 跨入口处理收敛（详情页 mutation → 收件箱/计数）', async () => {
    const sessionId = await createSessionOn(main, fake.controllerId, workingDirectoryId, {
      workspaceId: personalWs,
    });
    await seedPermissionInteraction({
      userId: main.userId, tenantId: main.tenantId, sessionId, interactionId: 'wb27-perm',
    });
    const review = await seedReviewDoc({ userId: main.userId, tenantId: main.tenantId, sessionId });
    const wf = await createWorkflowHumanInstance(main, fake.controllerId, workingDirectoryId, {
      name: 'WB27 flow',
    });
    const before = await inbox(main.token, personalWs);
    expect(before.needsYouInbox.totalCount).toBe(3);
    const beforeHome = await homeCount(main.token, personalWs);
    expect(beforeHome.homeOverview.needsYouCount).toBe(3);

    await gql(
      RESPOND_PERMISSION,
      { requestId: 'wb27-perm', outcome: 'selected', optionId: 'allow_once' },
      main.token,
    );
    await gql(
      SUBMIT_REVIEW,
      { id: String(review._id), input: { fileReviews: {}, comment: '通过', status: 'approve' } },
      main.token,
    );
    await gql(
      COMPLETE_HUMAN,
      { instanceId: wf.instanceId, nodeId: wf.humanNodeId, input: '完成' },
      main.token,
    );

    const after = await inbox(main.token, personalWs);
    expect(after.needsYouInbox.totalCount).toBe(0);
    expect(after.needsYouInbox.items).toHaveLength(0);
    expect((await homeCount(main.token, personalWs)).homeOverview.needsYouCount).toBe(0);

    for (const [mutation, variables] of [
      [RESPOND_PERMISSION, { requestId: 'wb27-perm', outcome: 'selected', optionId: 'allow_once' }],
      [SUBMIT_REVIEW, { id: String(review._id), input: { fileReviews: {}, comment: '重复', status: 'approve' } }],
      [COMPLETE_HUMAN, { instanceId: wf.instanceId, nodeId: wf.humanNodeId, input: '重复' }],
    ] as const) {
      const err = await gqlError(mutation, variables as Record<string, unknown>, main.token);
      expect(err.errors.length).toBeGreaterThan(0);
    }
    const afterDup = await inbox(main.token, personalWs);
    expect(afterDup.needsYouInbox.totalCount).toBe(0);
  });
});
