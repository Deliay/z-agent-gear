import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration from './031-issues-linkage-workspace-label-index.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-031-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const linkages = () => mongoose.connection.collection(migration.LINKAGE_COLLECTION);

beforeEach(async () => {
  await linkages()
    .drop()
    .catch(() => undefined);
});

describe('migration 031 issues linkage workspace label index', () => {
  it('T-MIG31 先建新唯一索引、后删旧索引', async () => {
    await linkages().createIndex(
      { controllerId: 1, labelNameLower: 1 },
      { unique: true, name: migration.OLD_INDEX_NAME },
    );

    await migration.run();

    const indexes = await linkages().indexes();
    const byName = new Map(indexes.map((index) => [index.name, index]));
    expect(byName.get(migration.NEW_INDEX_NAME)).toMatchObject({
      key: { controllerId: 1, controllerWorkspaceId: 1, labelNameLower: 1 },
      unique: true,
    });
    expect(byName.has(migration.OLD_INDEX_NAME)).toBe(false);
  });

  it('T-MIG31b 重复执行幂等（旧索引不存在时跳过 drop）', async () => {
    await migration.run();
    await expect(migration.run()).resolves.toBeUndefined();
    const indexes = await linkages().indexes();
    expect(indexes.filter((index) => index.name === migration.NEW_INDEX_NAME)).toHaveLength(1);
  });

  it('T-MIG31c 新索引按控制器 + 工作区划分标签唯一性；云主机行 null 视为普通值', async () => {
    await migration.run();
    const cloud = new mongoose.Types.ObjectId();
    const local = new mongoose.Types.ObjectId();
    const wsA = new mongoose.Types.ObjectId();
    const wsB = new mongoose.Types.ObjectId();

    await linkages().insertMany([
      { controllerId: cloud, controllerWorkspaceId: null, labelNameLower: 'start-a' },
      { controllerId: local, controllerWorkspaceId: wsA, labelNameLower: 'start-a' },
      { controllerId: local, controllerWorkspaceId: wsB, labelNameLower: 'start-a' },
    ]);

    await expect(
      linkages().insertOne({ controllerId: cloud, controllerWorkspaceId: null, labelNameLower: 'start-a' }),
    ).rejects.toMatchObject({ code: 11000 });
    await expect(
      linkages().insertOne({ controllerId: local, controllerWorkspaceId: wsA, labelNameLower: 'start-a' }),
    ).rejects.toMatchObject({ code: 11000 });
  });
});
