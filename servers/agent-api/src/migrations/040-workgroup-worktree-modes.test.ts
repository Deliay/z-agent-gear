import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration040 from './040-workgroup-worktree-modes.js';

/** T-MIG40：040 幂等回填（只补缺失字段、HUMAN 跳过、重复执行零变化） */
let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-040-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  await mongoose.connection.collection('workgroups').deleteMany({});
  await mongoose.connection.collection('workgroupmembers').deleteMany({});
});

async function seedLegacyGroup(id: string, initNewWorktree: boolean) {
  await mongoose.connection.collection('workgroups').insertOne({
    _id: new mongoose.Types.ObjectId(id),
    name: `group-${id}`,
    goal: 'goal',
    status: 'ACTIVE',
    agentConfig: { acpServerType: 'opencode', initNewWorktree },
  });
}

async function seedLegacyMember(id: string, overrides: Record<string, unknown>) {
  await mongoose.connection.collection('workgroupmembers').insertOne({
    _id: new mongoose.Types.ObjectId(id),
    slug: `member-${id}`,
    kind: 'MEMBER',
    subject: 'subject',
    state: 'ACTIVE',
    ...overrides,
  });
}

async function groupDoc(id: string) {
  return mongoose.connection
    .collection('workgroups')
    .findOne({ _id: new mongoose.Types.ObjectId(id) });
}

async function memberDoc(id: string) {
  return mongoose.connection
    .collection('workgroupmembers')
    .findOne({ _id: new mongoose.Types.ObjectId(id) });
}

describe('040-workgroup-worktree-modes（T-MIG40）', () => {
  it('组：initNewWorktree true → PER_MEMBER、false → NONE，并回填兼容镜像', async () => {
    const trueId = '507f1f77bcf86cd799439001';
    const falseId = '507f1f77bcf86cd799439002';
    await seedLegacyGroup(trueId, true);
    await seedLegacyGroup(falseId, false);

    await migration040.run();

    const trueGroup = await groupDoc(trueId);
    expect(trueGroup?.worktreeMode).toBe('PER_MEMBER');
    expect(trueGroup?.agentConfig.initNewWorktree).toBe(true);
    const falseGroup = await groupDoc(falseId);
    expect(falseGroup?.worktreeMode).toBe('NONE');
    expect(falseGroup?.agentConfig.initNewWorktree).toBe(false);
  });

  it('成员：branch → MEMBER_ISOLATED、仅 path → GROUP_SHARED、皆无 → null；worktreeMode=INHERIT', async () => {
    const isolatedId = '507f1f77bcf86cd799439011';
    const sharedId = '507f1f77bcf86cd799439012';
    const noneId = '507f1f77bcf86cd799439013';
    await seedLegacyMember(isolatedId, {
      worktreePath: '/data/wt/a',
      worktreeBranch: 'ws/a',
    });
    await seedLegacyMember(sharedId, { worktreePath: '/data/wt/shared' });
    await seedLegacyMember(noneId, {});

    await migration040.run();

    expect(await memberDoc(isolatedId)).toMatchObject({
      worktreeMode: 'INHERIT',
      worktreeScope: 'MEMBER_ISOLATED',
    });
    expect(await memberDoc(sharedId)).toMatchObject({
      worktreeMode: 'INHERIT',
      worktreeScope: 'GROUP_SHARED',
    });
    expect(await memberDoc(noneId)).toMatchObject({
      worktreeMode: 'INHERIT',
      worktreeScope: null,
    });
  });

  it('HUMAN 跳过回填', async () => {
    const humanId = '507f1f77bcf86cd799439021';
    await seedLegacyMember(humanId, { kind: 'HUMAN' });
    await migration040.run();
    const human = await memberDoc(humanId);
    expect(human?.worktreeMode).toBeUndefined();
    expect(human?.worktreeScope).toBeUndefined();
  });

  it('只补缺失字段：已有值不被覆盖', async () => {
    const groupId = '507f1f77bcf86cd799439031';
    await seedLegacyGroup(groupId, true);
    await mongoose.connection
      .collection('workgroups')
      .updateOne(
        { _id: new mongoose.Types.ObjectId(groupId) },
        { $set: { worktreeMode: 'GROUP_SHARED', 'agentConfig.initNewWorktree': false } },
      );
    const memberId = '507f1f77bcf86cd799439032';
    await seedLegacyMember(memberId, {
      worktreeMode: 'WORKSPACE',
      worktreeScope: 'GROUP_SHARED',
      worktreePath: '/data/wt/x',
    });

    await migration040.run();

    expect((await groupDoc(groupId))?.worktreeMode).toBe('GROUP_SHARED');
    expect(await memberDoc(memberId)).toMatchObject({
      worktreeMode: 'WORKSPACE',
      worktreeScope: 'GROUP_SHARED',
    });
  });

  it('重复执行幂等（第二次零变化）', async () => {
    const groupId = '507f1f77bcf86cd799439041';
    const memberId = '507f1f77bcf86cd799439042';
    await seedLegacyGroup(groupId, false);
    await seedLegacyMember(memberId, { worktreePath: '/data/wt/y' });

    await migration040.run();
    const firstGroup = await groupDoc(groupId);
    const firstMember = await memberDoc(memberId);
    const firstUpdatedAt = firstMember?.updatedAt;

    await migration040.run();
    expect(await groupDoc(groupId)).toMatchObject({
      worktreeMode: firstGroup?.worktreeMode,
      agentConfig: firstGroup?.agentConfig,
    });
    expect(await memberDoc(memberId)).toMatchObject({
      worktreeMode: firstMember?.worktreeMode,
      worktreeScope: firstMember?.worktreeScope,
    });
    expect((await memberDoc(memberId))?.updatedAt).toEqual(firstUpdatedAt);
  });
});
