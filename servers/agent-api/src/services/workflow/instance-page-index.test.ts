import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { runWithWorkspace } from '../workspace-context.js';
import { run as runMigration } from '../../migrations/041-workflow-instance-page-indexes.js';
import { WORKFLOW_INSTANCE_PAGE_INDEXES } from '../../migrations/041-workflow-instance-page-indexes.js';

/**
 * T-WCLP-PAGEIDX2：分页 explain 验证。
 *
 * 5000 条同用户实例下，首页 / 第 N 页 / 项目工作区 / 控制器 / 工作区上下文
 * 均为索引扫描 + LIMIT，不出现内存 SORT，扫描文档数约等于 first+1。
 */
let server: MongoMemoryServer;
const userId = new mongoose.Types.ObjectId();
// personal 期 tenantId == userId；无请求工作区上下文时 tenant-scope 注入 tenantId=userId
const tenantId = userId;
const resourceWorkspaceId = new mongoose.Types.ObjectId();
const controllerId = new mongoose.Types.ObjectId();
const workspaceId = new mongoose.Types.ObjectId();
const baseTime = new Date('2026-12-12T10:00:00.000Z');
const FIRST = 20;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-instance-page-index-test'));
  const docs = Array.from({ length: 5000 }, (_, index) => ({
    userId,
    tenantId,
    controllerId,
    workspaceId,
    resourceWorkspaceId,
    name: `instance-${index}`,
    nodes: [],
    blackboard: {},
    blackboardTrash: {},
    additionalPrompts: {},
    deletedAt: null,
    // 归档实例放在最新时间端，避免归档 true 用例扫描 5000 条
    archivedAt: index >= 4990 ? new Date(baseTime.getTime() + index * 1000 + 1) : null,
    createdAt: new Date(baseTime.getTime() + index * 1000),
    updatedAt: new Date(baseTime.getTime() + index * 1000),
  }));
  await mongoose.connection.collection('workflowinstances').insertMany(docs);
  await WorkflowInstance.init();
  // 先删掉模型 autoIndex 建出的 8 个分页索引，再仅由迁移 041 重建，
  // 保证后续 explain 的索引来源可归因于迁移而非模型 init。
  const collection = mongoose.connection.collection('workflowinstances');
  for (const entry of WORKFLOW_INSTANCE_PAGE_INDEXES) {
    await collection.dropIndex(entry.options.name).catch(() => undefined);
  }
  await runMigration();
  expect(await WorkflowInstance.countDocuments({})).toBe(5000);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

function hasSortStage(plan: unknown): boolean {
  if (!plan || typeof plan !== 'object') return false;
  const record = plan as Record<string, unknown>;
  if (record.stage === 'SORT') return true;
  return Object.values(record).some((value) =>
    Array.isArray(value)
      ? value.some((item) => hasSortStage(item))
      : hasSortStage(value),
  );
}

async function explain(findFilter: Record<string, unknown>) {
  return (await WorkflowInstance.find(findFilter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(FIRST + 1)
    .explain('executionStats')) as unknown as {
    queryPlanner: { winningPlan: unknown };
    executionStats: { totalDocsExamined: number; totalKeysExamined: number; nReturned: number };
  };
}

function planIndexNames(plan: unknown): string[] {
  const names = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.indexName === 'string') names.add(record.indexName);
    for (const value of Object.values(record)) {
      if (Array.isArray(value)) value.forEach(walk);
      else walk(value);
    }
  };
  walk(plan);
  return [...names];
}

function expectIndexedPlan(stats: Awaited<ReturnType<typeof explain>>, threshold = 60) {
  expect(hasSortStage(stats.queryPlanner.winningPlan), JSON.stringify(stats.queryPlanner.winningPlan)).toBe(false);
  const indexNames = planIndexNames(stats.queryPlanner.winningPlan);
  expect(indexNames.length).toBeGreaterThan(0);
  for (const name of indexNames) expect(name).toMatch(/^workflow_instance_/);
  expect(stats.executionStats.nReturned).toBeGreaterThan(0);
  expect(stats.executionStats.nReturned).toBeLessThanOrEqual(FIRST + 1);
  expect(stats.executionStats.totalDocsExamined).toBeLessThanOrEqual(threshold);
  expect(stats.executionStats.totalKeysExamined).toBeLessThanOrEqual(threshold);
}

describe('workflowinstances 分页 explain（T-WCLP-PAGEIDX2）', () => {
  it('首页：无 SORT，扫描 ≈ first+1', async () => {
    const stats = await explain({ userId, deletedAt: null, archivedAt: null });
    expectIndexedPlan(stats);
  });

  it('第 N 页（$or 游标）：无 SORT，扫描与页大小同阶', async () => {
    const anchor = await mongoose.connection
      .collection('workflowinstances')
      .findOne({ userId }, { sort: { createdAt: -1, _id: -1 }, skip: 40 });
    const stats = await explain({
      userId,
      deletedAt: null,
      archivedAt: null,
      $or: [
        { createdAt: { $lt: anchor!.createdAt } },
        { createdAt: anchor!.createdAt, _id: { $lt: anchor!._id } },
      ],
    });
    expectIndexedPlan(stats, 120);
  });

  it('项目工作区筛选：无 SORT', async () => {
    const stats = await explain({ userId, workspaceId, deletedAt: null, archivedAt: null });
    expectIndexedPlan(stats);
  });

  it('控制器筛选：无 SORT', async () => {
    const stats = await explain({ userId, controllerId, deletedAt: null, archivedAt: null });
    expectIndexedPlan(stats);
  });

  it('归档 true：命中归档 partial 索引，无 SORT', async () => {
    const stats = await explain({ userId, deletedAt: null, archivedAt: { $type: 'date' } });
    expect(hasSortStage(stats.queryPlanner.winningPlan)).toBe(false);
    expect(planIndexNames(stats.queryPlanner.winningPlan)).toContain(
      'workflow_instance_user_archived_created_id',
    );
    expect(stats.executionStats.nReturned).toBeGreaterThan(0);
    expect(stats.executionStats.nReturned).toBeLessThanOrEqual(FIRST + 1);
    // 夹具仅 10 条归档文档，partial 索引应只扫描这 10 条
    expect(stats.executionStats.totalDocsExamined).toBe(10);
    expect(stats.executionStats.totalKeysExamined).toBe(10);
  });

  it('请求工作区上下文（resourceWorkspaceId 注入）：无 SORT', async () => {
    const context = {
      id: resourceWorkspaceId.toString(),
      tenantId: tenantId.toString(),
      type: 'global' as const,
      role: 'admin' as const,
      readOnly: false,
      globalWorkspaceId: resourceWorkspaceId.toString(),
    };
    const stats = await runWithWorkspace(context, () =>
      explain({ deletedAt: null, archivedAt: null }),
    );
    expectIndexedPlan(stats);
  });
});
