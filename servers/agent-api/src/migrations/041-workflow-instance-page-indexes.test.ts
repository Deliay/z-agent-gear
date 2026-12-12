import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  WORKFLOW_INSTANCE_PAGE_INDEXES,
  name as migrationName,
  run as runMigration,
} from './041-workflow-instance-page-indexes.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-041-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

function indexMap(indexes: Array<Record<string, unknown>>) {
  return new Map(indexes.map((index) => [index.name as string, index]));
}

describe('migration 041-workflow-instance-page-indexes（T-WCLP-PAGEIDX1）', () => {
  it('导出名与实现计划一致', () => {
    expect(migrationName).toBe('041-workflow-instance-page-indexes');
  });

  it('创建覆盖 userId / resourceWorkspaceId 两种归属口径的分页索引', async () => {
    await runMigration();
    const indexes = indexMap((await db().collection('workflowinstances').indexes()) as never);
    const archivedNames = new Set([
      'workflow_instance_user_archived_created_id',
      'workflow_instance_resource_archived_created_id',
    ]);
    for (const entry of WORKFLOW_INSTANCE_PAGE_INDEXES) {
      const index = indexes.get(entry.options.name);
      expect(index, entry.options.name).toMatchObject({
        key: entry.keys,
      });
      if (archivedNames.has(entry.options.name)) {
        expect(index!.partialFilterExpression).toEqual({ archivedAt: { $type: 'date' } });
      } else {
        expect(index!.partialFilterExpression).toBeUndefined();
      }
    }
  });

  it('重复执行幂等（索引集合不变）', async () => {
    await runMigration();
    const first = (await db().collection('workflowinstances').indexes())
      .map((index) => index.name)
      .sort();
    await runMigration();
    const second = (await db().collection('workflowinstances').indexes())
      .map((index) => index.name)
      .sort();
    expect(second).toEqual(first);
  });

  it('已有默认名同键索引时替换为固定名且不冲突', async () => {
    const collection = db().collection('workflowinstances');
    await collection.dropIndexes();
    const target = WORKFLOW_INSTANCE_PAGE_INDEXES[0];
    await collection.createIndex(target.keys, {
      name: 'tenantId_1_userId_1_archivedAt_1_createdAt_-1__id_-1',
    });
    await runMigration();
    const indexes = indexMap((await collection.indexes()) as never);
    expect(indexes.has(target.options.name)).toBe(true);
    expect(indexes.has('tenantId_1_userId_1_archivedAt_1_createdAt_-1__id_-1')).toBe(false);
  });
});
