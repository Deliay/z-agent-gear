import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Session } from '../../models/session.js';
import { SessionInteraction } from '../../models/session-interaction.js';
import { SessionReview } from '../../models/session-review.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Controller } from '../../models/controller.js';
import { Workgroup } from '../../models/workgroup.js';
import { WorkgroupMember } from '../../models/workgroup-member.js';
import { AcpMessage } from '../../models/acp-message.js';
import { runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';
import { getMcpReviewTimeoutMs } from '../session-review-service.js';
import { NeedsYouInboxService } from './needs-you-inbox-service.js';
import {
  elicitationKey,
  permissionKey,
  reviewKey,
  workflowHumanNodeKey,
  workgroupStalledKey,
} from './keys.js';

let server: MongoMemoryServer;

const USER_ID = new mongoose.Types.ObjectId().toString();
const OTHER_USER_ID = new mongoose.Types.ObjectId().toString();
const TENANT_ID = new mongoose.Types.ObjectId().toString();
const WS_ID = new mongoose.Types.ObjectId().toString();
const OTHER_WS_ID = new mongoose.Types.ObjectId().toString();
const CONTROLLER_ONLINE = new mongoose.Types.ObjectId();
const CONTROLLER_OFFLINE = new mongoose.Types.ObjectId();
const WD_ID = new mongoose.Types.ObjectId();

const ctx: WorkspaceContext = {
  id: WS_ID,
  tenantId: TENANT_ID,
  type: 'normal',
  role: 'admin',
  readOnly: false,
  globalWorkspaceId: WS_ID,
};

const service = new NeedsYouInboxService();

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-needs-you-inbox-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  const cols = await mongoose.connection.db!.collections();
  await Promise.all(cols.map((col) => col.deleteMany({})));
  await Controller.create({
    _id: CONTROLLER_ONLINE,
    userId: USER_ID,
    tenantId: TENANT_ID,
    workspaceId: WS_ID,
    keyId: new mongoose.Types.ObjectId(),
    name: 'online-controller',
    hostname: 'online',
    type: 'local',
    status: 'online',
    version: '1.0.0',
  });
  await Controller.create({
    _id: CONTROLLER_OFFLINE,
    userId: USER_ID,
    tenantId: TENANT_ID,
    workspaceId: WS_ID,
    keyId: new mongoose.Types.ObjectId(),
    name: 'offline-controller',
    hostname: 'offline',
    type: 'local',
    status: 'offline',
    version: '1.0.0',
  });
});

async function createSession(overrides: Record<string, unknown> = {}) {
  return Session.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    workspaceId: WS_ID,
    runtimeKind: 'HOSTED_TOOL_LOOP',
    title: 'Test session',
    status: 'idling',
    ...overrides,
  });
}

async function createInteraction(
  sessionId: mongoose.Types.ObjectId | string,
  overrides: Record<string, unknown> = {},
) {
  return SessionInteraction.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    sessionId,
    interactionId: `req-${new mongoose.Types.ObjectId().toString()}`,
    kind: 'PERMISSION',
    status: 'PENDING',
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    toolCall: { toolCallId: 'tc-1', title: 'Bash', kind: 'shell', rawInput: { command: 'ls' }, locations: [] },
    options: [
      { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
      { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' },
    ],
    ...overrides,
  });
}

async function createReview(
  sessionId: mongoose.Types.ObjectId | string,
  overrides: Record<string, unknown> = {},
) {
  return SessionReview.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    sessionId,
    controllerId: CONTROLLER_ONLINE,
    files: [{ path: 'src/a.ts', absPath: '/w/src/a.ts' }],
    summary: '请评审',
    status: 'PENDING',
    createdAt: new Date(),
    ...overrides,
  });
}

async function createInstance(overrides: Record<string, unknown> = {}) {
  return WorkflowInstance.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    controllerId: CONTROLLER_ONLINE,
    workingDirectoryId: WD_ID,
    workspaceId: WD_ID,
    resourceWorkspaceId: WS_ID,
    name: 'Workflow A',
    currentNodeNames: [],
    nodes: [],
    ...overrides,
  });
}

function node(overrides: Record<string, unknown> = {}) {
  return {
    nodeId: `node-${new mongoose.Types.ObjectId().toString().slice(-8)}`,
    nodeKey: `key-${new mongoose.Types.ObjectId().toString().slice(-8)}`,
    type: 'HUMAN',
    name: 'Human review',
    stage: '默认阶段',
    status: 'READY',
    dependsOn: [],
    createdAt: new Date(),
    ...overrides,
  };
}

async function createGroup(overrides: Record<string, unknown> = {}) {
  return Workgroup.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    workspaceId: WS_ID,
    workingDirectoryId: WD_ID,
    controllerId: CONTROLLER_ONLINE,
    name: `Group-${new mongoose.Types.ObjectId().toString().slice(-6)}`,
    goal: 'Build feature',
    agentConfig: { acpServerType: 'opencode' },
    status: 'ACTIVE',
    ...overrides,
  });
}

async function createMember(
  workgroupId: mongoose.Types.ObjectId | string,
  overrides: Record<string, unknown> = {},
) {
  return WorkgroupMember.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    workgroupId,
    slug: `member-${new mongoose.Types.ObjectId().toString().slice(-6)}`,
    kind: 'MEMBER',
    subject: 'Worker',
    state: 'ACTIVE',
    idleActionCount: 2,
    idleActionAt: new Date('2026-01-01T00:00:00.000Z'),
    statusSubject: 'working',
    statusDescription: 'Busy',
    ...overrides,
  });
}

describe('NeedsYouInboxService', () => {
  it('五类来源聚合、payload 精确映射、key/sourceId/排序/计数', async () => {
    const session = await createSession({ title: 'S1' });
    const permission = await createInteraction(session._id, {
      interactionId: 'perm-1',
      kind: 'PERMISSION',
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });
    const elicitation = await createInteraction(session._id, {
      interactionId: 'elic-1',
      kind: 'ELICITATION',
      mode: 'form',
      message: '请输入名称',
      requestedSchema: { type: 'object', properties: { name: { type: 'string' } } },
      toolCall: null,
      options: undefined,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      expiresAt: new Date(Date.now() + 20 * 60 * 1000),
    });
    const reviewCreatedAt = new Date(Date.now() - 30_000);
    const review = await createReview(session._id, {
      files: [
        { path: 'src/a.ts', absPath: '/w/src/a.ts' },
        { path: 'src/b.ts', absPath: '/w/src/b.ts' },
      ],
      createdAt: reviewCreatedAt,
    });
    const inst = await createInstance({
      name: 'Instance A',
      nodes: [
        node({
          nodeId: 'n-ready',
          name: 'Ready node',
          description: 'Do it',
          status: 'READY',
          dependsOn: [],
          startedAt: new Date('2026-01-04T00:00:00.000Z'),
        }),
        node({
          nodeId: 'n-review',
          status: 'REWORK',
          dependsOn: ['upstream'],
          startedAt: null,
          createdAt: new Date('2026-01-05T00:00:00.000Z'),
        }),
        node({ nodeId: 'n-done', status: 'DONE' }),
        node({ nodeId: 'n-ai', type: 'AI', status: 'RUNNING' }),
      ],
    });
    const group = await createGroup({ name: 'Group Stalled' });
    const member = await createMember(group._id, {
      slug: 'worker',
      sessionId: session._id,
      statusSubject: 'idling',
      statusDescription: 'Waiting',
    });
    await AcpMessage.create({
      sessionId: session._id,
      direction: 'output',
      type: 'text',
      content: 'hello',
      createdAt: new Date('2026-01-06T00:00:00.000Z'),
    });

    const result = await runWithWorkspace(ctx, () => service.list(USER_ID, 50));

    expect(result.partial).toBe(false);
    expect(result.totalCount).toBe(6);
    expect(result.items).toHaveLength(6);
    expect(result.truncated).toBe(false);
    const byKey = new Map(result.items.map((item) => [item.key, item]));
    expect(byKey.has(permissionKey('perm-1'))).toBe(true);
    expect(byKey.has(elicitationKey('elic-1'))).toBe(true);
    expect(byKey.has(reviewKey(String(review._id)))).toBe(true);
    expect(byKey.has(workflowHumanNodeKey(String(inst._id), 'n-ready'))).toBe(true);
    expect(byKey.has(workflowHumanNodeKey(String(inst._id), 'n-review'))).toBe(true);
    expect(byKey.has(workgroupStalledKey(String(group._id), 'worker'))).toBe(true);

    const permItem = byKey.get(permissionKey('perm-1'))!;
    expect(permItem).toMatchObject({
      kind: 'PERMISSION',
      sourceId: String(permission._id),
      sessionId: String(session._id),
      route: `/sessions/${session._id}#interaction-perm-1`,
    });
    expect(permItem.permission).toEqual({
      requestId: 'perm-1',
      toolCall: {
        toolCallId: 'tc-1',
        title: 'Bash',
        kind: 'shell',
        rawInput: { command: 'ls' },
        locations: [],
      },
      options: [
        { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
        { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' },
      ],
    });
    expect(permItem.elicitation).toBeNull();
    expect(permItem.review).toBeNull();

    const elicItem = byKey.get(elicitationKey('elic-1'))!;
    expect(elicItem.kind).toBe('ELICITATION');
    expect(elicItem.sourceId).toBe(String(elicitation._id));
    expect(elicItem.elicitation).toEqual({
      requestId: 'elic-1',
      mode: 'form',
      message: '请输入名称',
      requestedSchema: { type: 'object', properties: { name: { type: 'string' } } },
      url: null,
    });
    expect(elicItem.permission).toBeNull();

    const reviewItem = byKey.get(reviewKey(String(review._id)))!;
    expect(reviewItem).toMatchObject({
      kind: 'SESSION_REVIEW',
      sourceId: String(review._id),
      sessionId: String(session._id),
      route: `/sessions/${session._id}?review=${review._id}`,
      createdAt: reviewCreatedAt.toISOString(),
    });
    expect(reviewItem.review).toEqual({
      reviewId: String(review._id),
      files: ['src/a.ts', 'src/b.ts'],
      summary: '请评审',
    });
    expect(Date.parse(reviewItem.expiresAt!)).toBe(
      reviewCreatedAt.getTime() + getMcpReviewTimeoutMs(),
    );

    const readyItem = byKey.get(workflowHumanNodeKey(String(inst._id), 'n-ready'))!;
    expect(readyItem).toMatchObject({
      kind: 'WORKFLOW_HUMAN_NODE',
      sourceId: 'n-ready',
      title: 'Instance A',
      route: `/workflows/${inst._id}`,
      createdAt: new Date('2026-01-04T00:00:00.000Z').toISOString(),
      expiresAt: null,
    });
    expect(readyItem.workflowHumanNode).toEqual({
      instanceId: String(inst._id),
      nodeId: 'n-ready',
      instanceName: 'Instance A',
      nodeName: 'Ready node',
      nodeDescription: 'Do it',
      nodeStatus: 'READY',
      canReject: false,
      unavailableReason: null,
    });
    const reworkItem = byKey.get(workflowHumanNodeKey(String(inst._id), 'n-review'))!;
    expect(reworkItem.workflowHumanNode).toMatchObject({
      nodeStatus: 'REWORK',
      canReject: true,
      unavailableReason: null,
    });
    expect(reworkItem.createdAt).toBe(new Date('2026-01-05T00:00:00.000Z').toISOString());

    const wgItem = byKey.get(workgroupStalledKey(String(group._id), 'worker'))!;
    expect(wgItem).toMatchObject({
      kind: 'WORKGROUP_STALLED',
      sourceId: String(member._id),
      sessionId: String(session._id),
      route: `/workgroups/${group._id}`,
      createdAt: new Date('2026-01-01T00:00:00.000Z').toISOString(),
      expiresAt: null,
    });
    expect(wgItem.workgroupStalled).toMatchObject({
      workgroupId: String(group._id),
      workgroupName: 'Group Stalled',
      memberId: String(member._id),
      memberSlug: 'worker',
      memberSubject: 'Worker',
      statusSubject: 'idling',
      statusDescription: 'Waiting',
      lastSessionActivityAt: new Date('2026-01-06T00:00:00.000Z').toISOString(),
    });
    expect(wgItem.workgroupStalled?.idleActionAt).toBe(
      new Date('2026-01-01T00:00:00.000Z').toISOString(),
    );

    // 有截止组按 expiresAt 升序在前；无截止组在后按紧迫度（WORKGROUP_STALLED > WORKFLOW_HUMAN_NODE）
    expect(result.items.slice(0, 3).every((item) => item.expiresAt !== null)).toBe(true);
    expect(result.items[3]!.kind).toBe('WORKGROUP_STALLED');
    const workflowTail = result.items.slice(4).map((item) => item.kind);
    expect(workflowTail).toContain('WORKFLOW_HUMAN_NODE');
  });

  it('交互：过期/终态/他人/跨工作区/已删除会话排除；节点会话与归档会话保留', async () => {
    const normal = await createSession({ title: 'normal' });
    const archived = await createSession({ title: 'archived', archivedAt: new Date() });
    const workflowNode = await createSession({
      title: 'wf node',
      workflowInstanceId: new mongoose.Types.ObjectId(),
    });
    const workgroupNode = await createSession({
      title: 'wg node',
      workgroupInstanceId: new mongoose.Types.ObjectId(),
    });
    const otherWorkspaceSession = await createSession({ workspaceId: OTHER_WS_ID, title: 'other' });
    const deletedSessionId = new mongoose.Types.ObjectId();

    await createInteraction(normal._id, { interactionId: 'valid' });
    await createInteraction(archived._id, { interactionId: 'archived-valid' });
    await createInteraction(workflowNode._id, { interactionId: 'wf-node' });
    await createInteraction(workgroupNode._id, { interactionId: 'wg-node' });
    await createInteraction(normal._id, {
      interactionId: 'expired',
      expiresAt: new Date(Date.now() - 1000),
    });
    for (const status of ['ACCEPTED', 'DECLINED', 'CANCELLED', 'EXPIRED', 'FAILED']) {
      await createInteraction(normal._id, { interactionId: `status-${status}`, status });
    }
    await createInteraction(normal._id, { interactionId: 'other-user', userId: OTHER_USER_ID });
    await createInteraction(otherWorkspaceSession._id, { interactionId: 'other-ws' });
    await createInteraction(deletedSessionId, { interactionId: 'deleted-session' });

    const result = await runWithWorkspace(ctx, () => service.list(USER_ID, 50));
    const ids = result.items.map((item) => item.permission?.requestId).filter(Boolean);
    expect(ids.sort()).toEqual(['archived-valid', 'valid', 'wf-node', 'wg-node']);
    expect(result.totalCount).toBe(4);

    // 切换工作区后只看当前工作区
    const otherCtx = { ...ctx, id: OTHER_WS_ID, globalWorkspaceId: OTHER_WS_ID };
    const otherResult = await runWithWorkspace(otherCtx, () => service.list(USER_ID, 50));
    expect(otherResult.items.map((item) => item.permission?.requestId)).toEqual(['other-ws']);
  });

  it('Review：直查不受 listByUser 20/50 截断；过期/终态/他人/已删除会话排除；归档会话保留；派生 expiresAt 不落库', async () => {
    const session = await createSession();
    const archived = await createSession({ archivedAt: new Date() });
    const otherWs = await createSession({ workspaceId: OTHER_WS_ID });
    const deletedSessionId = new mongoose.Types.ObjectId();
    const now = Date.now();
    const timeout = getMcpReviewTimeoutMs();

    for (let index = 0; index < 25; index += 1) {
      await createReview(session._id, {
        createdAt: new Date(now - index * 1000),
        files: [{ path: `src/${index}.ts`, absPath: `/w/src/${index}.ts` }],
      });
    }
    await createReview(session._id, { createdAt: new Date(now - timeout - 60_000) });
    await createReview(session._id, { status: 'APPROVED' });
    await createReview(session._id, { status: 'REJECTED' });
    await createReview(session._id, { status: 'CANCELLED' });
    await createReview(archived._id, { createdAt: new Date(now - 5000) });
    await createReview(deletedSessionId, { createdAt: new Date(now - 5000) });
    await createReview(otherWs._id, { createdAt: new Date(now - 5000) });
    await createReview(session._id, { userId: OTHER_USER_ID, createdAt: new Date(now - 5000) });

    const result = await runWithWorkspace(ctx, () => service.list(USER_ID, 100));
    const reviews = result.items.filter((item) => item.kind === 'SESSION_REVIEW');
    expect(reviews).toHaveLength(26);
    expect(result.totalCount).toBe(26);
    expect(reviews.every((item) => item.review?.files.length === 1 && item.review.files[0].startsWith('src/'))).toBe(
      true,
    );
    for (const review of reviews) {
      expect(review.expiresAt).not.toBeNull();
      expect(Date.parse(review.expiresAt!)).toBe(Date.parse(review.createdAt) + timeout);
    }
    // 数据库文档没有 expiresAt 字段
    const raw = await SessionReview.findOne({ _id: reviews[0]!.sourceId }).lean();
    expect(raw).not.toHaveProperty('expiresAt');
  });

  it('Workflow human node：状态过滤、canReject、unavailableReason、归档/软删/完成排除', async () => {
    const active = await createInstance({
      name: 'Active',
      nodes: [
        node({ nodeId: 'ready', status: 'READY', dependsOn: [] }),
        node({ nodeId: 'running', status: 'RUNNING', dependsOn: ['x'] }),
      ],
    });
    await createInstance({
      name: 'DoneNode',
      nodes: [node({ nodeId: 'done', status: 'DONE' })],
    });
    await createInstance({
      name: 'Archived',
      archivedAt: new Date(),
      nodes: [node({ nodeId: 'arch' })],
    });
    await createInstance({
      name: 'Deleted',
      deletedAt: new Date(),
      nodes: [node({ nodeId: 'del' })],
    });
    await createInstance({
      name: 'Finished',
      finishedAt: new Date(),
      nodes: [node({ nodeId: 'fin' })],
    });
    await createInstance({
      name: 'Offline',
      controllerId: CONTROLLER_OFFLINE,
      nodes: [node({ nodeId: 'off', status: 'READY', startsWithBad: true })],
    });
    await createInstance({
      name: 'DeletedController',
      controllerId: new mongoose.Types.ObjectId(),
      nodes: [node({ nodeId: 'delctrl', status: 'READY' })],
    });
    await createInstance({
      name: 'OtherWs',
      resourceWorkspaceId: OTHER_WS_ID,
      nodes: [node({ nodeId: 'other' })],
    });

    const findSpy = vi.spyOn(Controller, 'find');
    const result = await runWithWorkspace(ctx, () => service.list(USER_ID, 50));
    const byNode = new Map(
      result.items
        .filter((item) => item.workflowHumanNode)
        .map((item) => [item.workflowHumanNode!.nodeId, item]),
    );
    expect(Array.from(byNode.keys()).sort()).toEqual(['delctrl', 'off', 'ready', 'running']);
    expect(byNode.get('ready')!.workflowHumanNode).toMatchObject({
      canReject: false,
      unavailableReason: null,
    });
    expect(byNode.get('running')!.workflowHumanNode).toMatchObject({
      canReject: true,
      unavailableReason: null,
    });
    expect(byNode.get('off')!.workflowHumanNode?.unavailableReason).toBe('CONTROLLER_OFFLINE');
    expect(byNode.get('delctrl')!.workflowHumanNode?.unavailableReason).toBe('CONTROLLER_DELETED');
    // 控制器批量查询（单条 Controller.find 查询，无逐节点 N+1）
    expect(findSpy.mock.calls.length).toBeLessThanOrEqual(2);
    void active;
  });

  it('Workgroup stalled：同源 idleStalled 过滤、归档/软删/损坏数据排除、只读零副作用', async () => {
    const sessionIdling = await createSession({ status: 'idling' });
    const sessionRunning = await createSession({ status: 'running' });
    const activeGroup = await createGroup({ name: 'Active Group' });
    const archivedGroup = await createGroup({ name: 'Archived', status: 'ARCHIVED' });
    const deletedGroup = await createGroup({ name: 'Deleted', deletedAt: new Date() });
    const otherGroup = await createGroup({ name: 'OtherWs', workspaceId: OTHER_WS_ID });

    const stalled = await createMember(activeGroup._id, { slug: 'stalled', sessionId: sessionIdling._id });
    await createMember(activeGroup._id, { slug: 'low-count', idleActionCount: 1, sessionId: sessionIdling._id });
    await createMember(activeGroup._id, { slug: 'running', sessionId: sessionRunning._id });
    await createMember(activeGroup._id, { slug: 'destroyd', state: 'DESTROYED', sessionId: sessionIdling._id });
    await createMember(activeGroup._id, { slug: 'human', kind: 'HUMAN', sessionId: sessionIdling._id });
    await createMember(activeGroup._id, { slug: 'no-idle-at', idleActionAt: null, sessionId: sessionIdling._id });
    await createMember(activeGroup._id, { slug: 'no-session', sessionId: null });
    await createMember(archivedGroup._id, { slug: 'arch', sessionId: sessionIdling._id });
    await createMember(deletedGroup._id, { slug: 'del', sessionId: sessionIdling._id });
    await createMember(otherGroup._id, { slug: 'other', sessionId: sessionIdling._id });

    const before = await WorkgroupMember.findOne({ _id: stalled._id }).lean();
    const result = await runWithWorkspace(ctx, () => service.list(USER_ID, 50));
    const stalledItems = result.items.filter((item) => item.kind === 'WORKGROUP_STALLED');
    expect(stalledItems.map((item) => item.workgroupStalled?.memberSlug)).toEqual(['stalled']);
    expect(stalledItems[0]!.workgroupStalled).toMatchObject({
      workgroupId: String(activeGroup._id),
      workgroupName: 'Active Group',
      memberId: String(stalled._id),
      memberSlug: 'stalled',
    });
    const after = await WorkgroupMember.findOne({ _id: stalled._id }).lean();
    expect(after).toMatchObject({
      idleActionCount: before!.idleActionCount,
      state: before!.state,
    });
  });

  it('Mixed 畸形数据：字段级清洗保留项，坏行跳过不拖垮整表；整次查询不报错', async () => {
    const session = await createSession();
    const rawInteractions = SessionInteraction.collection;
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
    await rawInteractions.insertOne({
      userId: new mongoose.Types.ObjectId(USER_ID),
      tenantId: new mongoose.Types.ObjectId(TENANT_ID),
      sessionId: session._id,
      interactionId: 'malformed-perm',
      kind: 'PERMISSION',
      status: 'PENDING',
      expiresAt,
      createdAt: new Date(),
      updatedAt: new Date(),
      toolCall: 'not-an-object',
      options: [
        { optionId: 'ok', name: 'OK', kind: 'allow_once' },
        { optionId: 'bad', name: 'Bad', kind: 'unknown' },
        null,
      ],
    });
    await rawInteractions.insertOne({
      userId: new mongoose.Types.ObjectId(USER_ID),
      tenantId: new mongoose.Types.ObjectId(TENANT_ID),
      sessionId: session._id,
      interactionId: 'malformed-elic',
      kind: 'ELICITATION',
      status: 'PENDING',
      expiresAt,
      createdAt: new Date(),
      updatedAt: new Date(),
      mode: 'other',
      message: 123,
      url: { bad: true },
      requestedSchema: ['array'],
    });
    await SessionReview.collection.insertOne({
      userId: new mongoose.Types.ObjectId(USER_ID),
      tenantId: new mongoose.Types.ObjectId(TENANT_ID),
      sessionId: session._id,
      controllerId: CONTROLLER_ONLINE,
      files: [
        { path: 'src/a.ts', absPath: '/w/a.ts' },
        'legacy.ts',
        null,
        { path: '' },
        { absPath: '/no-path' },
        { path: 123 },
      ],
      summary: 42,
      status: 'PENDING',
      createdAt: new Date(),
    });

    const result = await runWithWorkspace(ctx, () => service.list(USER_ID, 50));
    expect(result.partial).toBe(false);
    const perm = result.items.find((item) => item.permission?.requestId === 'malformed-perm')!;
    expect(perm.permission).toMatchObject({
      toolCall: null,
      options: [{ optionId: 'ok', name: 'OK', kind: 'allow_once' }],
    });
    const elic = result.items.find((item) => item.elicitation?.requestId === 'malformed-elic')!;
    expect(elic.elicitation).toEqual({
      requestId: 'malformed-elic',
      mode: null,
      message: null,
      requestedSchema: null,
      url: null,
    });
    const review = result.items.find((item) => item.kind === 'SESSION_REVIEW')!;
    expect(review.review).toEqual({
      reviewId: review.sourceId,
      files: ['src/a.ts', 'legacy.ts'],
      summary: null,
    });
  });

  it('count()/countOnly：同口径总数且最小 select，不装配 payload 字段', async () => {
    const session = await createSession();
    await createInteraction(session._id);
    await createReview(session._id);
    const group = await createGroup();
    const member = await createMember(group._id, { sessionId: session._id });

    const interactionSelects: string[] = [];
    const originalInteractionFind = SessionInteraction.find.bind(SessionInteraction);
    vi.spyOn(SessionInteraction, 'find').mockImplementation(((...args: unknown[]) => {
      const query = (originalInteractionFind as (...a: unknown[]) => any)(...args);
      const originalSelect = query.select.bind(query);
      query.select = (fields: string) => {
        interactionSelects.push(String(fields));
        return originalSelect(fields);
      };
      return query;
    }) as never);
    const reviewSelects: string[] = [];
    const originalReviewFind = SessionReview.find.bind(SessionReview);
    vi.spyOn(SessionReview, 'find').mockImplementation(((...args: unknown[]) => {
      const query = (originalReviewFind as (...a: unknown[]) => any)(...args);
      const originalSelect = query.select.bind(query);
      query.select = (fields: string) => {
        reviewSelects.push(String(fields));
        return originalSelect(fields);
      };
      return query;
    }) as never);

    const count = await runWithWorkspace(ctx, () => service.count(USER_ID));
    expect(count).toBe(3);
    expect(interactionSelects).toContain('_id sessionId expiresAt status');
    expect(reviewSelects).toContain('_id sessionId createdAt');
    expect(interactionSelects.every((fields) => !fields.includes('requestedSchema'))).toBe(true);
    expect(reviewSelects.every((fields) => !fields.includes('files'))).toBe(true);

    const list = await runWithWorkspace(ctx, () => service.list(USER_ID, 50));
    expect(interactionSelects).toContain(
      '_id interactionId kind mode message requestedSchema url toolCall options expiresAt createdAt sessionId',
    );
    expect(reviewSelects).toContain('_id sessionId files summary createdAt status tenantId userId');
    expect(list.totalCount).toBe(count);
    void member;
  });

  it('单源失败降级 partial=true 且其余来源正常；limit 截断与 totalCount；无上下文回退', async () => {
    const session = await createSession();
    await createInteraction(session._id, { interactionId: 'no-ctx' });
    await createReview(session._id);

    vi.spyOn(SessionReview, 'find').mockImplementationOnce((() => {
      throw new Error('review query failed');
    }) as never);
    const degraded = await runWithWorkspace(ctx, () => service.list(USER_ID, 50));
    expect(degraded.partial).toBe(true);
    expect(degraded.items.map((item) => item.kind)).toContain('PERMISSION');
    expect(degraded.items.some((item) => item.kind === 'SESSION_REVIEW')).toBe(false);

    const personalUser = new mongoose.Types.ObjectId().toString();
    const personalSession = await createSession({
      userId: personalUser,
      tenantId: personalUser,
      title: 'Personal session',
    });
    await createInteraction(personalSession._id, {
      userId: personalUser,
      tenantId: personalUser,
      interactionId: 'personal-interaction',
    });
    await createReview(personalSession._id, {
      userId: personalUser,
      tenantId: personalUser,
      createdAt: new Date(),
    });
    const noCtx = await service.list(personalUser, 1);
    expect(noCtx.partial).toBe(false);
    expect(noCtx.items).toHaveLength(1);
    expect(noCtx.totalCount).toBe(2);
  });
});
