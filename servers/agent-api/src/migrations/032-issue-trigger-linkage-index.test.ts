import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration from './032-issue-trigger-linkage-index.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-032-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const triggers = () => mongoose.connection.collection(migration.TRIGGER_COLLECTION);

beforeEach(async () => {
  await triggers()
    .drop()
    .catch(() => undefined);
});

function row(overrides: Record<string, unknown> = {}) {
  return {
    controllerId: new mongoose.Types.ObjectId(),
    repoFullName: 'a/b',
    labelName: 'start-dev',
    issueId: 1,
    ...overrides,
  };
}

describe('migration 032 issue trigger linkage index', () => {
  it('T-MIG32 同名索引升级为含 linkageId 的唯一键（先删后建）', async () => {
    await triggers().createIndex(
      { controllerId: 1, repoFullName: 1, labelName: 1, issueId: 1 },
      { unique: true, name: migration.TRIGGER_INDEX_NAME },
    );

    await migration.run();

    const index = (await triggers().indexes()).find(
      (item) => item.name === migration.TRIGGER_INDEX_NAME,
    );
    expect(index).toMatchObject({
      key: { controllerId: 1, repoFullName: 1, labelName: 1, issueId: 1, linkageId: 1 },
      unique: true,
    });
  });

  it('T-MIG32b 重复执行幂等', async () => {
    await migration.run();
    await expect(migration.run()).resolves.toBeUndefined();
    expect(
      (await triggers().indexes()).filter((item) => item.name === migration.TRIGGER_INDEX_NAME),
    ).toHaveLength(1);
  });

  it('T-MIG32c 同控制器两工作区（linkageId 不同）+ 同仓库同标签 + 同 Issue 各自幂等', async () => {
    await migration.run();
    const controllerId = new mongoose.Types.ObjectId();
    const linkageA = new mongoose.Types.ObjectId();
    const linkageB = new mongoose.Types.ObjectId();

    await triggers().insertOne(row({ controllerId, linkageId: linkageA }));
    await expect(
      triggers().insertOne(row({ controllerId, linkageId: linkageB })),
    ).resolves.toMatchObject({ acknowledged: true });
    // 同一联动配置重复投递仍拒绝
    await expect(
      triggers().insertOne(row({ controllerId, linkageId: linkageA })),
    ).rejects.toMatchObject({ code: 11000 });
  });
});
