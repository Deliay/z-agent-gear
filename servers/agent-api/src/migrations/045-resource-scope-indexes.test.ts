import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  RESOURCE_SCOPE_INDEXES,
  name as migrationName,
  run as runMigration,
} from './045-resource-scope-indexes.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-045-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

describe('migration 045-resource-scope-indexes（T-WFRS16）', () => {
  it('导出名与实现计划一致', () => {
    expect(migrationName).toBe('045-resource-scope-indexes');
  });

  it('幂等创建全部索引（含 unique root 与 staleBindings 复合索引）', async () => {
    await runMigration();
    for (const entry of RESOURCE_SCOPE_INDEXES) {
      const indexes = await db().collection(entry.collection).indexes();
      const found = indexes.find((index) => index.name === entry.options.name);
      expect(found, `${entry.collection}.${entry.options.name}`).toMatchObject({
        key: entry.keys,
      });
      if ('unique' in entry.options && entry.options.unique) {
        expect(found!.unique).toBe(true);
      }
    }
  });

  it('重复执行索引集合不变', async () => {
    const snapshot = async () => {
      const result: Record<string, string[]> = {};
      for (const collection of new Set(RESOURCE_SCOPE_INDEXES.map((entry) => entry.collection))) {
        result[collection] = (await db().collection(collection).indexes())
          .map((index) => String(index.name))
          .sort();
      }
      return result;
    };
    const first = await snapshot();
    await runMigration();
    await runMigration();
    expect(await snapshot()).toEqual(first);
  });

  it('无数据回填：迁移不改变已有文档', async () => {
    const before = await db().collection('workflowinstances').countDocuments();
    await runMigration();
    expect(await db().collection('workflowinstances').countDocuments()).toBe(before);
  });
});
