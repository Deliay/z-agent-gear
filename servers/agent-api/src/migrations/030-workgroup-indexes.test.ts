import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration from './030-workgroup-indexes.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-030-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

function indexMap(indexes: Array<Record<string, unknown>>) {
  return new Map(indexes.map((index) => [index.name as string, index]));
}

describe('migration 030-workgroup-indexes（T-WGMIG1）', () => {
  it('创建四集合全部索引（唯一约束逐字）', async () => {
    await migration.run();

    const members = indexMap((await db().collection('workgroupmembers').indexes()) as never);
    expect(members.get('uniq_workgroup_member_slug')).toMatchObject({
      key: { workgroupId: 1, slug: 1 },
      unique: true,
    });
    expect(members.get('workgroupmembers_group_state')).toMatchObject({
      key: { workgroupId: 1, state: 1 },
    });

    const messages = indexMap((await db().collection('workgroupmessages').indexes()) as never);
    expect(messages.get('uniq_workgroup_message_slug')).toMatchObject({
      key: { workgroupId: 1, slug: 1 },
      unique: true,
    });
    expect(messages.get('workgroupmessages_group_created')).toMatchObject({
      key: { workgroupId: 1, createdAt: 1 },
    });

    const reads = indexMap((await db().collection('workgroupmessagereads').indexes()) as never);
    expect(reads.get('uniq_workgroup_message_read')).toMatchObject({
      key: { messageId: 1, memberSlug: 1 },
      unique: true,
    });

    const groups = indexMap((await db().collection('workgroups').indexes()) as never);
    expect(groups.get('workgroups_tenant_created')).toMatchObject({
      key: { tenantId: 1, createdAt: -1 },
    });
  });

  it('重复执行幂等（索引集合不变）', async () => {
    await migration.run();
    const first = (await db().collection('workgroups').indexes()).map((index) => index.name).sort();
    await expect(migration.run()).resolves.toBeUndefined();
    const second = (await db().collection('workgroups').indexes()).map((index) => index.name).sort();
    expect(second).toEqual(first);
  });

  it('成员/消息 slug 唯一约束生效', async () => {
    await migration.run();
    const workgroupId = new mongoose.Types.ObjectId();
    const base = { workgroupId, slug: 'orchestrator', subject: 's', initialPrompt: '' };
    await db().collection('workgroupmembers').insertOne({
      ...base,
      _id: new mongoose.Types.ObjectId(),
      userId: new mongoose.Types.ObjectId(),
      tenantId: new mongoose.Types.ObjectId(),
    });
    await expect(
      db().collection('workgroupmembers').insertOne({
        ...base,
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(),
        tenantId: new mongoose.Types.ObjectId(),
      }),
    ).rejects.toThrow(/duplicate key/i);
  });
});
