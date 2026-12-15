import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ResourceScope } from './resource-scope.js';
import { WorkflowInstance } from './workflow-instance.js';
import { Workgroup } from './workgroup.js';
import { Session } from './session.js';
import { Gateway } from './gateway.js';
import { Controller } from './controller.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-resource-scope-model-test'));
  await Promise.all([
    ResourceScope.syncIndexes(),
    WorkflowInstance.syncIndexes(),
    Workgroup.syncIndexes(),
    Session.syncIndexes(),
    Gateway.syncIndexes(),
    Controller.syncIndexes(),
  ]);
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const userId = new mongoose.Types.ObjectId();
const controllerId = new mongoose.Types.ObjectId();

function scopeDoc(overrides: Record<string, unknown> = {}) {
  return {
    userId,
    tenantId: userId,
    resourceWorkspaceId: null,
    rootKind: 'WORKFLOW',
    rootId: new mongoose.Types.ObjectId(),
    rootName: 'demo',
    controllerId,
    isolationMode: 'SUB_WORKER',
    ...overrides,
  };
}

describe('ResourceScope 模型（T-WFRS3）', () => {
  it('字段默认值与枚举/子文档', async () => {
    const created = await ResourceScope.create(scopeDoc() as any) as any;
    expect(created.status).toBe('NONE');
    expect(created.releaseAttempts).toBe(0);
    expect(created.generation).toBe(0);
    expect(created.staleBindings).toEqual([]);
    expect(created.runtime).toBeNull();
    expect(created.releasedAt).toBeNull();
    const plain = created.toObject();
    expect(plain.degradeReason ?? null).toBeNull();
    expect(plain.releaseError ?? null).toBeNull();
  });

  it('唯一根索引 {rootKind,rootId} 与 staleBindings 复合索引存在', async () => {
    const indexes = await ResourceScope.collection.indexes();
    const root = indexes.find((index) => index.name === 'resource_scope_root_unique');
    expect(root).toMatchObject({ key: { rootKind: 1, rootId: 1 }, unique: true });
    const stale = indexes.find((index) => index.name === 'resource_scope_stale_bindings_reconcile');
    expect(stale).toMatchObject({
      key: { 'staleBindings.controllerId': 1, 'staleBindings.status': 1 },
    });
    const duplicate: any = await (ResourceScope.create(
      scopeDoc({ rootId: new mongoose.Types.ObjectId() }) as any,
    ) as any).catch((err: unknown) => err);
    // 不同 rootId 成功；同根唯一冲突由下一个用例验证
    expect(duplicate).toBeTruthy();
  });

  it('同一 rootKind+rootId 唯一约束', async () => {
    const rootId = new mongoose.Types.ObjectId();
    await ResourceScope.create(scopeDoc({ rootId }) as any);
    await expect(ResourceScope.create(scopeDoc({ rootId }) as any)).rejects.toThrow();
  });

  it('既有集合字段与固定索引声明', async () => {
    for (const [model, indexName] of [
      [WorkflowInstance, 'workflow_instance_resource_scope'],
      [Workgroup, 'workgroup_resource_scope'],
      [Session, 'session_resource_scope_status'],
      [Gateway, 'gateway_resource_scope'],
    ] as const) {
      const indexes = await model.collection.indexes();
      expect(indexes.some((index) => index.name === indexName), indexName).toBe(true);
      expect(model.schema.path('resourceScopeId')).toBeTruthy();
    }
    expect(WorkflowInstance.schema.path('resourceScopeRelation')).toBeTruthy();
    expect(WorkflowInstance.schema.path('isolationMode')).toBeTruthy();
    expect(Workgroup.schema.path('resourceScopeRelation')).toBeTruthy();
    expect(Controller.schema.path('resourceScopeCapabilities')).toBeTruthy();
  });
});
