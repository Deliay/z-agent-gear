import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  CLOUD_HOST_STORAGE_QUERY_INDEXES,
  name as migrationName,
  run as runMigration,
} from './049-cloud-host-cloud-storage-query-indexes.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudStorage } from '../models/cloud-storage.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-049-test'));
  // 先完成模型 autoIndex，避免测试清理索引后模型异步初始化再次建索引。
  await Promise.all([CloudHost.init(), CloudStorage.init()]);
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

beforeEach(async () => {
  await Promise.all([
    db().collection('cloudhosts').deleteMany({}),
    db().collection('cloudstorages').deleteMany({}),
  ]);
  // 清理可能残留的索引集合状态（测试库复用同连接路径）
  for (const { collection } of ['cloudhosts', 'cloudstorages'].map((name) => ({ collection: name }))) {
    try {
      const indexes = await db().collection(collection).indexes();
      for (const index of indexes) {
        if (index.name && index.name !== '_id_') {
          await db().collection(collection).dropIndex(index.name);
        }
      }
    } catch {
      // 集合尚未创建时忽略
    }
  }
});

describe('migration 049-cloud-host-cloud-storage-query-indexes（T-CHLP-MODEL1）', () => {
  it('导出名、集合、固定索引名与键与实现方案一致', () => {
    expect(migrationName).toBe('049-cloud-host-cloud-storage-query-indexes');
    expect(CLOUD_HOST_STORAGE_QUERY_INDEXES).toEqual([
      {
        collection: 'cloudhosts',
        keys: { resourceWorkspaceId: 1, deletedAt: 1, createdAt: -1 },
        options: { name: 'cloud_host_workspace_deleted_created' },
      },
      {
        collection: 'cloudhosts',
        keys: { status: 1, deletedAt: 1 },
        options: { name: 'cloud_host_status_deleted' },
      },
      {
        collection: 'cloudstorages',
        keys: { status: 1, updatedAt: 1 },
        options: { name: 'cloud_storage_status_updated' },
      },
    ]);
  });

  it('模型声明与迁移清单逐条一致；cloudhosts 仅保留单一 {controllerId:1} 索引声明', () => {
    const modelIndexes = {
      cloudhosts: CloudHost.schema.indexes() as Array<[Record<string, unknown>, Record<string, unknown>]>,
      cloudstorages: CloudStorage.schema.indexes() as Array<[Record<string, unknown>, Record<string, unknown>]>,
    };
    for (const entry of CLOUD_HOST_STORAGE_QUERY_INDEXES) {
      const found = modelIndexes[entry.collection].find(
        ([, options]) => options.name === entry.options.name,
      );
      expect(found, `${entry.collection}.${entry.options.name}`).toBeDefined();
      expect(found?.[0]).toEqual(entry.keys);
    }
    const controllerIdIndexes = modelIndexes.cloudhosts.filter(([keys]) => {
      const entries = Object.entries(keys);
      return entries.length === 1 && entries[0][0] === 'controllerId' && entries[0][1] === 1;
    });
    expect(controllerIdIndexes).toHaveLength(1);
  });

  it('幂等创建全部固定名索引；重复执行索引集合不变', async () => {
    await runMigration();
    const snapshot = async () => {
      const result: Record<string, string[]> = {};
      for (const collection of ['cloudhosts', 'cloudstorages']) {
        result[collection] = (await db().collection(collection).indexes())
          .map((index) => String(index.name))
          .sort();
      }
      return result;
    };
    const first = await snapshot();
    for (const entry of CLOUD_HOST_STORAGE_QUERY_INDEXES) {
      const indexes = await db().collection(entry.collection).indexes();
      const found = indexes.find((index) => index.name === entry.options.name);
      expect(found, `${entry.collection}.${entry.options.name}`).toBeDefined();
      expect(found).toMatchObject({ key: entry.keys });
      expect(found?.unique).toBeUndefined();
      expect(found?.partialFilterExpression).toBeUndefined();
    }
    await runMigration();
    await runMigration();
    expect(await snapshot()).toEqual(first);
  });

  it('兼容同名键默认名旧索引并替换为固定名（不产生两个同键索引）', async () => {
    const beforeIndexes = await db().collection('cloudhosts').indexes();
    for (const index of beforeIndexes) {
      if (index.name && index.name !== '_id_') {
        await db().collection('cloudhosts').dropIndex(index.name);
      }
    }
    await db()
      .collection('cloudhosts')
      .createIndex({ resourceWorkspaceId: 1, deletedAt: 1, createdAt: -1 });
    const before = await db().collection('cloudhosts').indexes();
    expect(before.some((index) => index.name === 'resourceWorkspaceId_1_deletedAt_1_createdAt_-1')).toBe(true);

    await runMigration();

    const after = await db().collection('cloudhosts').indexes();
    const sameKey = after.filter((index) => {
      const keys = index.key as Record<string, unknown>;
      return (
        keys.resourceWorkspaceId === 1 &&
        keys.deletedAt === 1 &&
        keys.createdAt === -1
      );
    });
    expect(sameKey).toHaveLength(1);
    expect(sameKey[0].name).toBe('cloud_host_workspace_deleted_created');
    expect(after.some((index) => index.name === 'resourceWorkspaceId_1_deletedAt_1_createdAt_-1')).toBe(false);
  });

  it('非默认名冲突按既有逻辑暴露（不误删手工索引）', async () => {
    await db()
      .collection('cloudhosts')
      .createIndex(
        { resourceWorkspaceId: 1, deletedAt: 1, createdAt: -1 },
        { name: 'manual_conflict_index' },
      );
    await expect(runMigration()).rejects.toThrow();
    const indexes = await db().collection('cloudhosts').indexes();
    expect(indexes.some((index) => index.name === 'manual_conflict_index')).toBe(true);
    await db().collection('cloudhosts').dropIndex('manual_conflict_index');
    await runMigration();
    const after = await db().collection('cloudhosts').indexes();
    expect(after.some((index) => index.name === 'cloud_host_workspace_deleted_created')).toBe(true);
  });

  it('无数据回填/字段变更：已有文档保持不变', async () => {
    const doc = {
      _id: new mongoose.Types.ObjectId(),
      userId: new mongoose.Types.ObjectId(),
      tenantId: new mongoose.Types.ObjectId(),
      name: 'legacy-host',
      status: 'STOPPED',
      controllerId: new mongoose.Types.ObjectId(),
      keyId: new mongoose.Types.ObjectId(),
      deletedAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-02T00:00:00Z'),
    };
    await db().collection('cloudhosts').insertOne(doc);
    await runMigration();
    expect(await db().collection('cloudhosts').findOne({ _id: doc._id })).toEqual(doc);
  });
});
