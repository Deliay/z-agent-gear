import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  listActiveGroupsForInbox,
  listActiveGroupsForQuickJump,
  listWorkgroupSummaries,
} from './summary.js';
import { Workgroup } from '../../models/workgroup.js';
import { WorkgroupMember } from '../../models/workgroup-member.js';
import { WorkgroupMessage } from '../../models/workgroup-message.js';
import { WorkgroupMessageRead } from '../../models/workgroup-message-read.js';
import { buildHumanUnreadFlags } from './human-unread.js';

const USER_ID = '507f1f77bcf86cd799439011';
const OTHER_USER_ID = '507f1f77bcf86cd799439099';
const TENANT_ID = USER_ID;
const WORKSPACE_ID = '507f1f77bcf86cd799439013';
const CONTROLLER_ID = '507f1f77bcf86cd799439014';
const CONTROLLER_WORKSPACE_ID = '507f1f77bcf86cd799439015';

let server: MongoMemoryServer;

async function createGroup(
  name: string,
  overrides: Record<string, unknown> = {},
): Promise<mongoose.Types.ObjectId> {
  const group = await Workgroup.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    workspaceId: WORKSPACE_ID,
    controllerWorkspaceId: CONTROLLER_WORKSPACE_ID,
    controllerId: CONTROLLER_ID,
    name,
    goal: 'goal',
    agentConfig: { acpServerType: 'opencode' },
    worktreeMode: 'PER_MEMBER',
    status: 'ACTIVE',
    ...overrides,
  });
  return group._id as mongoose.Types.ObjectId;
}

async function createMember(
  workgroupId: mongoose.Types.ObjectId,
  slug: string,
  kind: 'ORCHESTRATOR' | 'MEMBER' | 'HUMAN' = 'MEMBER',
  state: 'CREATING' | 'ACTIVE' | 'DESTROYED' | 'FAILED' = 'ACTIVE',
) {
  return WorkgroupMember.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    workgroupId,
    slug,
    kind,
    subject: slug,
    initialPrompt: '',
    state,
  });
}

async function createMessage(
  workgroupId: mongoose.Types.ObjectId,
  slug: string,
  overrides: Record<string, unknown> = {},
) {
  return WorkgroupMessage.create({
    userId: USER_ID,
    tenantId: TENANT_ID,
    workgroupId,
    slug,
    subject: 'subject',
    description: 'description',
    body: 'body',
    senderSlug: 'orchestrator',
    receiverSlugs: [],
    ...overrides,
  });
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-workgroup-summary-test'));
  await Promise.all([
    Workgroup.syncIndexes(),
    WorkgroupMember.syncIndexes(),
    WorkgroupMessage.syncIndexes(),
    WorkgroupMessageRead.syncIndexes(),
  ]);
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  await Promise.all([
    Workgroup.deleteMany({}),
    WorkgroupMember.deleteMany({}),
    WorkgroupMessage.deleteMany({}),
    WorkgroupMessageRead.deleteMany({}),
  ]);
});

describe('summary（T-WGSTB19~21）', () => {
  it('T-WGSTB19: 响应仅 6 字段，不含成员/消息明细；空列表短路，非空固定 3 次查询', async () => {
    const aggregateMember = vi.spyOn(WorkgroupMember, 'aggregate');
    const aggregateMessage = vi.spyOn(WorkgroupMessage, 'aggregate');

    expect(await listWorkgroupSummaries(USER_ID)).toEqual([]);
    expect(aggregateMember).not.toHaveBeenCalled();
    expect(aggregateMessage).not.toHaveBeenCalled();

    const groupId = await createGroup('Alpha');
    await createMember(groupId, 'orchestrator', 'ORCHESTRATOR');
    await createMember(groupId, 'human', 'HUMAN');
    await createMessage(groupId, 'm1');

    const summaries = await listWorkgroupSummaries(USER_ID);
    expect(summaries).toHaveLength(1);
    expect(Object.keys(summaries[0]).sort()).toEqual(
      ['createdAt', 'id', 'memberCount', 'name', 'status', 'unreadForHuman', 'resourceUnreleased'].sort(),
    );
    expect(summaries[0]).toMatchObject({ id: String(groupId), name: 'Alpha', status: 'ACTIVE' });
    expect(aggregateMember).toHaveBeenCalledTimes(1);
    expect(aggregateMessage).toHaveBeenCalledTimes(1);
  });

  it('T-WGSTB20: 未读与 buildHumanUnreadFlags 逐条一致（广播/定向/排除自己发送/已读）', async () => {
    const groupId = await createGroup('Unread');
    const broadcast = await createMessage(groupId, 'broadcast');
    await createMessage(groupId, 'directed-human', { receiverSlugs: ['human'] });
    await createMessage(groupId, 'directed-other', { receiverSlugs: ['worker'] });
    await createMessage(groupId, 'self', { senderSlug: 'human', receiverSlugs: ['human'] });
    const read = await createMessage(groupId, 'read', { receiverSlugs: ['human'] });
    await WorkgroupMessageRead.create({
      userId: USER_ID,
      tenantId: TENANT_ID,
      workgroupId: groupId,
      messageId: read._id,
      memberSlug: 'human',
      readAt: new Date(),
    });

    const messages = await WorkgroupMessage.find({ workgroupId: groupId }).lean();
    const readIds = new Set([String(read._id)]);
    const flags = buildHumanUnreadFlags(messages as never, readIds);
    expect(flags.count).toBe(2);

    const summaries = await listWorkgroupSummaries(USER_ID);
    expect(summaries[0].unreadForHuman).toBe(flags.count);
    expect(flags.messageUnread.get(String(broadcast._id))).toBe(true);
    expect(flags.messageUnread.get(String(read._id))).toBe(false);
  });

  it('T-WGSTB21: memberCount 排除 HUMAN；archived 三态；聚合显式 tenantId + ObjectId groupIds；排序稳定', async () => {
    const activeOld = await createGroup('Old', { createdAt: new Date('2026-01-01T00:00:00Z') });
    const activeNew = await createGroup('New', { createdAt: new Date('2026-02-01T00:00:00Z') });
    const archived = await createGroup('Archived', {
      status: 'ARCHIVED',
      archivedAt: new Date(),
      createdAt: new Date('2026-03-01T00:00:00Z'),
    });
    for (const groupId of [activeOld, activeNew, archived]) {
      await createMember(groupId, 'orchestrator', 'ORCHESTRATOR');
      await createMember(groupId, 'worker', 'MEMBER');
      await createMember(groupId, 'worker-destroyed', 'MEMBER', 'DESTROYED');
      await createMember(groupId, 'human', 'HUMAN');
    }

    const all = await listWorkgroupSummaries(USER_ID);
    expect(all.map((item) => item.name)).toEqual(['Archived', 'New', 'Old']);
    expect(all.every((item) => item.memberCount === 3)).toBe(true);

    expect((await listWorkgroupSummaries(USER_ID, true)).map((item) => item.name)).toEqual([
      'Archived',
    ]);
    expect((await listWorkgroupSummaries(USER_ID, false)).map((item) => item.name)).toEqual([
      'New',
      'Old',
    ]);

    // 他人不可见
    expect(await listWorkgroupSummaries(OTHER_USER_ID)).toEqual([]);

    // 聚合管道显式 tenantId + 已鉴权 groupIds（ObjectId 实例，不转字符串）
    const memberPipelineSpy = vi.spyOn(WorkgroupMember, 'aggregate');
    const messagePipelineSpy = vi.spyOn(WorkgroupMessage, 'aggregate');
    await listWorkgroupSummaries(USER_ID);
    const memberMatch = memberPipelineSpy.mock.calls[0][0][0] as {
      $match: { tenantId: { $in: unknown[] }; workgroupId: { $in: unknown[] } };
    };
    expect(memberMatch.$match.tenantId.$in).toHaveLength(1);
    expect(memberMatch.$match.tenantId.$in[0]).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(memberMatch.$match.workgroupId.$in.every((id) => id instanceof mongoose.Types.ObjectId)).toBe(
      true,
    );
    const messageMatch = messagePipelineSpy.mock.calls[0][0][0] as {
      $match: { tenantId: { $in: unknown[] }; senderSlug: { $ne: string } };
    };
    expect(messageMatch.$match.tenantId.$in[0]).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(messageMatch.$match.senderSlug).toEqual({ $ne: 'human' });
  });
});


describe('summary 轻量投影分离（NeedsYou / QuickJump）', () => {
  it('listActiveGroupsForInbox 仅 select _id name status，不读 goal/成员/消息', async () => {
    const groupId = await createGroup('InboxGroup', { goal: 'secret-goal' });
    await createMember(groupId, 'orchestrator', 'ORCHESTRATOR');
    const captured: string[] = [];
    const originalFind = Workgroup.find.bind(Workgroup);
    const findSpy = vi.spyOn(Workgroup, 'find').mockImplementation(((...args: unknown[]) => {
      const query = (originalFind as (...a: unknown[]) => any)(...args);
      const originalSelect = query.select.bind(query);
      query.select = (fields: string) => {
        captured.push(String(fields));
        return originalSelect(fields);
      };
      return query;
    }) as never);
    const aggregateMember = vi.spyOn(WorkgroupMember, 'aggregate');
    const messageFind = vi.spyOn(WorkgroupMessage, 'find');

    const rows = await listActiveGroupsForInbox(USER_ID);

    expect(rows).toEqual([{ id: String(groupId), name: 'InboxGroup', status: 'ACTIVE' }]);
    expect(captured).toEqual(['_id name status']);
    expect(Object.keys(rows[0]).sort()).toEqual(['id', 'name', 'status']);
    expect(aggregateMember).not.toHaveBeenCalled();
    expect(messageFind).not.toHaveBeenCalled();
    findSpy.mockRestore();
  });

  it('listActiveGroupsForQuickJump select 含 goal/tenantId/updatedAt + 一次非 HUMAN 成员计数聚合', async () => {
    const active = await createGroup('QuickGroup', {
      goal: '构建搜索功能',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });
    const archived = await createGroup('ArchivedGroup', { status: 'ARCHIVED' });
    const deleted = await createGroup('DeletedGroup', { deletedAt: new Date() });
    for (const groupId of [active, archived, deleted]) {
      await createMember(groupId, 'orchestrator', 'ORCHESTRATOR');
      await createMember(groupId, 'worker', 'MEMBER');
      await createMember(groupId, 'human', 'HUMAN');
    }

    const captured: string[] = [];
    const originalFind = Workgroup.find.bind(Workgroup);
    const findSpy = vi.spyOn(Workgroup, 'find').mockImplementation(((...args: unknown[]) => {
      const query = (originalFind as (...a: unknown[]) => any)(...args);
      const originalSelect = query.select.bind(query);
      query.select = (fields: string) => {
        captured.push(String(fields));
        return originalSelect(fields);
      };
      return query;
    }) as never);
    const aggregateMember = vi.spyOn(WorkgroupMember, 'aggregate');
    const messageFind = vi.spyOn(WorkgroupMessage, 'find');

    const rows = await listActiveGroupsForQuickJump(USER_ID);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: String(active),
      name: 'QuickGroup',
      goal: '构建搜索功能',
      status: 'ACTIVE',
      memberCount: 2,
    });
    expect(typeof rows[0].updatedAt).toBe('string');
    expect(captured).toHaveLength(1);
    expect(captured[0]).toContain('goal');
    expect(captured[0]).toContain('tenantId');
    expect(captured[0]).toContain('updatedAt');
    expect(aggregateMember).toHaveBeenCalledTimes(1);
    expect(messageFind).not.toHaveBeenCalled();
    const match = aggregateMember.mock.calls[0]![0][0] as {
      $match: { tenantId: { $in: unknown[] }; workgroupId: { $in: unknown[] }; kind: { $ne: string } };
    };
    expect(match.$match.kind).toEqual({ $ne: 'HUMAN' });
    expect(match.$match.workgroupId.$in).toHaveLength(1);
    expect(match.$match.tenantId.$in).toHaveLength(1);
    findSpy.mockRestore();
  });
});
