import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const addMessage = vi.fn(async (..._args: unknown[]) => ({}));
const enqueueEscalated = vi.fn(async (_input: unknown) => undefined);

vi.mock('../session.js', () => ({
  sessionService: {
    addMessage: (...args: unknown[]) => addMessage(...args),
    onSessionStatus: vi.fn(() => () => {}),
  },
}));

vi.mock('../notification/event-publisher.js', () => ({
  notificationEventPublisher: {
    enqueueWorkgroupIdleEscalated: (input: unknown) => enqueueEscalated(input),
  },
}));

const { Workgroup } = await import('../../models/workgroup.js');
const { WorkgroupMember } = await import('../../models/workgroup-member.js');
const { WorkgroupMessage } = await import('../../models/workgroup-message.js');
const { Session } = await import('../../models/session.js');
const { AcpMessage } = await import('../../models/acp-message.js');
const { scheduleIdleCheck, flushIdleCheck, resetWorkgroupIdleDetectorState } = await import(
  './member-idle-detector.js'
);

let server: MongoMemoryServer;
const USER_ID = new mongoose.Types.ObjectId();
const TENANT_ID = new mongoose.Types.ObjectId();
const WORKSPACE_ID = new mongoose.Types.ObjectId();
const CONTROLLER_ID = new mongoose.Types.ObjectId();
const CONTROLLER_WORKSPACE_ID = new mongoose.Types.ObjectId();

interface Fixture {
  groupId: string;
  memberId: string;
  sessionId: string;
  orchestratorMemberId: string;
  orchestratorSessionId: string;
  inputId: string;
}

async function seedSession(
  status: string,
  options: { workgroupId?: mongoose.Types.ObjectId; memberId?: mongoose.Types.ObjectId; statusSeq?: number } = {},
): Promise<mongoose.Types.ObjectId> {
  const _id = new mongoose.Types.ObjectId();
  await Session.create({
    _id,
    userId: USER_ID,
    tenantId: TENANT_ID,
    controllerId: CONTROLLER_ID,
    controllerName: 'ctrl',
    acpServerType: 'opencode',
    status: status as never,
    statusSeq: options.statusSeq ?? 1,
    ...(options.workgroupId ? { workgroupInstanceId: options.workgroupId } : {}),
    ...(options.memberId ? { workgroupMemberId: options.memberId } : {}),
  });
  return _id;
}

async function seedInput(sessionId: mongoose.Types.ObjectId, createdAt = new Date()): Promise<string> {
  const _id = new mongoose.Types.ObjectId();
  await AcpMessage.collection.insertOne({
    _id,
    sessionId,
    direction: 'input',
    type: 'text',
    content: 'do work',
    createdAt,
    updatedAt: createdAt,
  });
  return String(_id);
}

async function seedFixture(overrides: { memberState?: 'CREATING' | 'ACTIVE' | 'DESTROYED' | 'FAILED'; memberKind?: 'MEMBER' | 'HUMAN' | 'ORCHESTRATOR' } = {}): Promise<Fixture> {
  const group = await Workgroup.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    workspaceId: WORKSPACE_ID,
    controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
    controllerId: CONTROLLER_ID,
    name: 'Alpha',
    goal: 'ship it',
    agentConfig: { acpServerType: 'opencode', initNewWorktree: true },
    status: 'ACTIVE',
  });
  const orchestratorMemberId = new mongoose.Types.ObjectId();
  const orchestratorSessionId = await seedSession('idling', {
    workgroupId: group._id as mongoose.Types.ObjectId,
    memberId: orchestratorMemberId,
    statusSeq: 1,
  });
  await WorkgroupMember.create({
    _id: orchestratorMemberId,
    userId: USER_ID,
    tenantId: TENANT_ID,
    workgroupId: group._id,
    slug: 'orchestrator',
    kind: 'ORCHESTRATOR',
    subject: '@orchestrator',
    state: 'ACTIVE',
    sessionId: orchestratorSessionId,
  });

  const memberId = new mongoose.Types.ObjectId();
  const sessionId = await seedSession('idling', {
    workgroupId: group._id as mongoose.Types.ObjectId,
    memberId,
    statusSeq: 5,
  });
  await WorkgroupMember.create({
    _id: memberId,
    userId: USER_ID,
    tenantId: TENANT_ID,
    workgroupId: group._id,
    slug: 'dev',
    kind: overrides.memberKind ?? 'MEMBER',
    subject: '开发',
    state: overrides.memberState ?? 'ACTIVE',
    sessionId,
  });

  const inputId = await seedInput(sessionId, new Date(Date.now() - 5_000));
  return {
    groupId: String(group._id),
    memberId: String(memberId),
    sessionId: String(sessionId),
    orchestratorMemberId: String(orchestratorMemberId),
    orchestratorSessionId: String(orchestratorSessionId),
    inputId,
  };
}

function idleEvent(sessionId: string, statusSeq = 5, promptCompleted = true) {
  return { sessionId, status: 'idling', promptCompleted, statusSeq };
}

async function runOnce(sessionId: string, statusSeq = 5, promptCompleted = true): Promise<void> {
  await scheduleIdleCheck(idleEvent(sessionId, statusSeq, promptCompleted), 60_000);
  await flushIdleCheck(sessionId);
}

async function memberRow(memberId: string) {
  return WorkgroupMember.findById(memberId).lean();
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-member-idle-detector-test'));
  await Promise.all([
    Workgroup.syncIndexes(),
    WorkgroupMember.syncIndexes(),
    WorkgroupMessage.syncIndexes(),
  ]);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  addMessage.mockClear();
  enqueueEscalated.mockClear();
  resetWorkgroupIdleDetectorState();
  await Promise.all([
    Workgroup.deleteMany({}),
    WorkgroupMember.deleteMany({}),
    WorkgroupMessage.deleteMany({}),
    Session.deleteMany({}),
    AcpMessage.deleteMany({}),
  ]);
});

describe('member idle detector（T-WGID1~12）', () => {
  it('T-WGID1: 只处理 idling + promptCompleted 边沿（裸 idling 不触发）', async () => {
    const f = await seedFixture();
    await runOnce(f.sessionId, 5, false);
    expect((await memberRow(f.memberId))?.idleActionCount).toBe(0);
    expect(addMessage).not.toHaveBeenCalled();
  });

  it('T-WGID2: 同会话 8s 防抖去重，多次事件只处理一次', async () => {
    const f = await seedFixture();
    await scheduleIdleCheck(idleEvent(f.sessionId), 60_000);
    await scheduleIdleCheck(idleEvent(f.sessionId), 60_000);
    await scheduleIdleCheck(idleEvent(f.sessionId), 60_000);
    await flushIdleCheck(f.sessionId);

    expect((await memberRow(f.memberId))?.idleActionCount).toBe(1);
    expect(addMessage).toHaveBeenCalledTimes(1);
  });

  it('T-WGID3: statusSeq 前进来晚事件跳过；已处理序号不再重复', async () => {
    const f = await seedFixture();
    await runOnce(f.sessionId, 5);
    expect((await memberRow(f.memberId))?.idleActionCount).toBe(1);

    // 已处理序号 ≤ 游标 → 入队即跳过
    await scheduleIdleCheck(idleEvent(f.sessionId, 5), 60_000);
    expect(addMessage).toHaveBeenCalledTimes(1);

    // 会话 statusSeq 已前进 → 防抖后二次核验跳过
    await Session.updateOne({ _id: f.sessionId }, { $set: { statusSeq: 9 } });
    await scheduleIdleCheck(idleEvent(f.sessionId, 6), 60_000);
    await flushIdleCheck(f.sessionId);
    expect(addMessage).toHaveBeenCalledTimes(1);
    expect((await memberRow(f.memberId))?.idleActionCount).toBe(1);
  });

  it('T-WGID4: 事件后注入新 input（_id 游标变化）→ new-input-pending 跳过', async () => {
    const f = await seedFixture();
    await scheduleIdleCheck(idleEvent(f.sessionId), 60_000);
    await seedInput(new mongoose.Types.ObjectId(f.sessionId));
    await flushIdleCheck(f.sessionId);

    expect((await memberRow(f.memberId))?.idleActionCount).toBe(0);
    expect(addMessage).not.toHaveBeenCalled();
  });

  it('T-WGID5: 已汇报（statusUpdatedAt ≥ 回合基线）→ 跳过并复位', async () => {
    const f = await seedFixture();
    await WorkgroupMember.updateOne(
      { _id: f.memberId },
      { $set: { statusUpdatedAt: new Date(Date.now() + 1_000), idleActionCount: 1 } },
    );
    await runOnce(f.sessionId);
    const row = await memberRow(f.memberId);
    expect(row?.idleActionCount).toBe(0);
    expect(addMessage).not.toHaveBeenCalled();
  });

  it('T-WGID5b: 成员发出群消息（≥ 基线）→ 已汇报', async () => {
    const f = await seedFixture();
    await WorkgroupMessage.create({
      userId: USER_ID,
      workgroupId: f.groupId,
      slug: 'done',
      subject: '完成',
      description: '完成',
      body: 'done',
      senderSlug: 'dev',
      receiverSlugs: [],
    });
    await runOnce(f.sessionId);
    expect((await memberRow(f.memberId))?.idleActionCount).toBe(0);
    expect(addMessage).not.toHaveBeenCalled();
  });

  it('T-WGID6: 无 input 基线 → no-turn-baseline 跳过', async () => {
    const f = await seedFixture();
    await AcpMessage.deleteMany({ sessionId: new mongoose.Types.ObjectId(f.sessionId) });
    await runOnce(f.sessionId);
    expect((await memberRow(f.memberId))?.idleActionCount).toBe(0);
    expect(addMessage).not.toHaveBeenCalled();
  });

  it('T-WGID7: 非 ACTIVE / HUMAN / 编排者 / 归档组均跳过', async () => {
    const failed = await seedFixture({ memberState: 'FAILED' });
    await runOnce(failed.sessionId);
    expect((await memberRow(failed.memberId))?.idleActionCount).toBe(0);

    await Promise.all([WorkgroupMember.deleteMany({}), Session.deleteMany({}), Workgroup.deleteMany({}), AcpMessage.deleteMany({})]);
    const human = await seedFixture({ memberKind: 'HUMAN' });
    await runOnce(human.sessionId);
    expect((await memberRow(human.memberId))?.idleActionCount).toBe(0);

    await Promise.all([WorkgroupMember.deleteMany({}), Session.deleteMany({}), Workgroup.deleteMany({}), AcpMessage.deleteMany({})]);
    const archived = await seedFixture();
    await Workgroup.updateOne(
      { _id: archived.groupId },
      { $set: { status: 'ARCHIVED', archivedAt: new Date() } },
    );
    await runOnce(archived.sessionId);
    expect((await memberRow(archived.memberId))?.idleActionCount).toBe(0);
    expect(addMessage).not.toHaveBeenCalled();
  });

  it('T-WGID8: CAS 0→1 注入温和催促（不 cancel），不产生升级', async () => {
    const f = await seedFixture();
    await runOnce(f.sessionId);

    const row = await memberRow(f.memberId);
    expect(row?.idleActionCount).toBe(1);
    expect(row?.idleActionAt).toBeInstanceOf(Date);
    expect(addMessage).toHaveBeenCalledTimes(1);
    expect(addMessage.mock.calls[0]![0]).toBe(f.sessionId);
    expect(String((addMessage.mock.calls[0]![1] as { content: string }).content)).toContain(
      '请继续当前任务',
    );
    expect(enqueueEscalated).not.toHaveBeenCalled();
  });

  it('T-WGID8b（P1 回归）: 存量成员缺 idleActionCount 字段 → 0→1→2 全链路可达', async () => {
    const f = await seedFixture();
    // 模拟部署前存量文档：字段不存在（collection 直写，绕过 Mongoose 默认值）。
    await WorkgroupMember.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(f.memberId) },
      { $unset: { idleActionCount: '' } },
    );
    expect((await memberRow(f.memberId))?.idleActionCount).toBeUndefined();

    await runOnce(f.sessionId, 5);
    const afterLayer1 = await memberRow(f.memberId);
    expect(afterLayer1?.idleActionCount).toBe(1);
    expect(addMessage).toHaveBeenCalledTimes(1);
    expect(addMessage.mock.calls[0]![0]).toBe(f.sessionId);

    await runOnce(f.sessionId, 6);
    const afterLayer2 = await memberRow(f.memberId);
    expect(afterLayer2?.idleActionCount).toBe(2);
    expect(addMessage).toHaveBeenCalledTimes(2);
    expect(addMessage.mock.calls[1]![0]).toBe(f.orchestratorSessionId);
    expect(enqueueEscalated).toHaveBeenCalledTimes(1);
  });

  it('T-WGID8c: idleActionCount=null 的脏数据同样可被 CAS 归一为 1', async () => {
    const f = await seedFixture();
    await WorkgroupMember.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(f.memberId) },
      { $set: { idleActionCount: null } },
    );
    await runOnce(f.sessionId);
    expect((await memberRow(f.memberId))?.idleActionCount).toBe(1);
  });

  it('T-WGID9: CAS 1→2 同一分支唤醒编排者 + 入队升级（eventId 由 idleActionAt 派生）', async () => {
    const f = await seedFixture();
    await WorkgroupMember.updateOne({ _id: f.memberId }, { $set: { idleActionCount: 1 } });
    // 告警「最后活动时间」必须与读模型同源（MAX(acpmessages.createdAt)），而不是回合基线。
    const latestActivityAt = new Date(Date.now() - 1_000);
    await AcpMessage.collection.insertOne({
      sessionId: new mongoose.Types.ObjectId(f.sessionId),
      direction: 'output',
      type: 'text',
      content: 'latest activity',
      createdAt: latestActivityAt,
      updatedAt: latestActivityAt,
    });
    await runOnce(f.sessionId);

    const row = await memberRow(f.memberId);
    expect(row?.idleActionCount).toBe(2);
    expect(addMessage).toHaveBeenCalledTimes(1);
    expect(addMessage.mock.calls[0]![0]).toBe(f.orchestratorSessionId);
    const alertContent = String(
      (addMessage.mock.calls[0]![1] as { content: string }).content,
    );
    expect(alertContent).toContain('成员停滞告警');
    expect(alertContent).toContain(latestActivityAt.toISOString());
    expect(enqueueEscalated).toHaveBeenCalledTimes(1);
    const payload = enqueueEscalated.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload.eventId).toBe(
      `workgroup-idle:${f.memberId}:${(row?.idleActionAt as Date).getTime()}`,
    );
    expect(payload).toMatchObject({
      workgroupId: f.groupId,
      memberSlug: 'dev',
      title: '工作组需要人工介入',
    });
  });

  it('T-WGID10: 编排者不可达 → 跳过注入但仍升级', async () => {
    const f = await seedFixture();
    await WorkgroupMember.updateOne({ _id: f.memberId }, { $set: { idleActionCount: 1 } });
    await Session.updateOne({ _id: f.orchestratorSessionId }, { $set: { status: 'ended' } });
    await runOnce(f.sessionId);

    expect((await memberRow(f.memberId))?.idleActionCount).toBe(2);
    expect(addMessage).not.toHaveBeenCalled();
    expect(enqueueEscalated).toHaveBeenCalledTimes(1);
  });

  it('T-WGID11: 已达上限 CAS 失败 → capped，无重复动作/通知', async () => {
    const f = await seedFixture();
    await WorkgroupMember.updateOne({ _id: f.memberId }, { $set: { idleActionCount: 2 } });
    await runOnce(f.sessionId);

    expect((await memberRow(f.memberId))?.idleActionCount).toBe(2);
    expect(addMessage).not.toHaveBeenCalled();
    expect(enqueueEscalated).not.toHaveBeenCalled();
  });

  it('T-WGID12: 注入失败 best-effort（不抛、计数已自增）', async () => {
    const f = await seedFixture();
    addMessage.mockRejectedValueOnce(new Error('inject down'));
    await expect(runOnce(f.sessionId)).resolves.toBeUndefined();
    expect((await memberRow(f.memberId))?.idleActionCount).toBe(1);
  });
});
