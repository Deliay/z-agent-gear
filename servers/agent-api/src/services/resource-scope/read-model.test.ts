import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ResourceScope } from '../../models/resource-scope.js';
import { Session } from '../../models/session.js';
import { Gateway } from '../../models/gateway.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Workgroup } from '../../models/workgroup.js';
import { Controller } from '../../models/controller.js';
import {
  loadResourceUnreleasedByRootIds,
  loadResourceUnreleasedForOwned,
  loadScopeSummaries,
} from './read-model.js';
import { deriveResourceUnreleased, deriveCanRetryRelease } from './state-machine.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-resource-scope-read-model-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const userId = new mongoose.Types.ObjectId();
const tenantId = new mongoose.Types.ObjectId();

beforeEach(async () => {
  await Promise.all([
    ResourceScope.deleteMany({}),
    Session.deleteMany({}),
    Gateway.deleteMany({}),
    WorkflowInstance.deleteMany({}),
    Workgroup.deleteMany({}),
    Controller.deleteMany({}),
  ]);
});

function childModels(user = userId, controllerId = new mongoose.Types.ObjectId()) {
  const workspaceId = new mongoose.Types.ObjectId();
  return {
    userId: user,
    tenantId,
    controllerId,
    workspaceId,
    resourceWorkspaceId: new mongoose.Types.ObjectId(),
  };
}

describe('ResourceScope 读模型（T-WFRS8）', () => {
  it('详情批量装配：活跃会话数/children/gateways/rootName 最新/stale 排序与 controllerName', async () => {
    const controller = await Controller.create({
      userId,
      tenantId,
      hostname: 'h',
      type: 'cloud',
      status: 'online',
      keyId: new mongoose.Types.ObjectId(),
      version: '2.32.0',
      name: '主控制器',
    });
    const deletedControllerId = new mongoose.Types.ObjectId();
    const base = childModels(userId, controller._id);
    const root = await WorkflowInstance.create({
      ...base,
      name: '改名后根流程',
      nodes: [],
    });
    const childWorkflow = await WorkflowInstance.create({
      ...base,
      name: '子流程',
      nodes: [],
      resourceScopeId: new mongoose.Types.ObjectId(),
    });
    const childGroup = await Workgroup.create({
      userId,
      tenantId,
      workspaceId: base.resourceWorkspaceId,
      controllerWorkspaceId: base.workspaceId,
      controllerId: controller._id,
      name: '子组',
      goal: 'g',
      agentConfig: { acpServerType: 'opencode' },
      status: 'ACTIVE',
      resourceScopeId: childWorkflow.resourceScopeId,
    });
    childWorkflow.resourceScopeId = undefined as never;
    await WorkflowInstance.updateOne(
      { _id: childWorkflow._id },
      { $set: { resourceScopeId: childGroup.resourceScopeId } },
    );
    const scope = await ResourceScope.create({
      userId,
      tenantId,
      resourceWorkspaceId: base.resourceWorkspaceId,
      rootKind: 'WORKFLOW',
      rootId: root._id,
      rootName: '旧快照',
      controllerId: controller._id,
      isolationMode: 'SUB_WORKER',
      status: 'ACTIVE',
      runtime: { generation: 1, cgroupV2: true, dockerProxy: true, tmpPath: '/secret', proxySocket: '/secret.sock' },
      staleBindings: [
        {
          controllerId: deletedControllerId,
          generation: 1,
          status: 'RELEASE_FAILED',
          error: 'offline',
          recordedAt: new Date('2026-12-14T02:00:00Z'),
        },
        {
          controllerId: controller._id,
          generation: 2,
          status: 'RELEASED',
          error: null,
          recordedAt: new Date('2026-12-14T01:00:00Z'),
        },
      ],
    });
    await WorkflowInstance.updateOne(
      { _id: childWorkflow._id },
      { $set: { resourceScopeId: scope._id } },
    );
    await Workgroup.updateOne({ _id: childGroup._id }, { $set: { resourceScopeId: scope._id } });
    await Session.create([
      {
        ...base,
        controllerName: 'c',
        acpServerType: 'opencode',
        status: 'running',
        resourceScopeId: scope._id,
      },
      {
        ...base,
        controllerName: 'c',
        acpServerType: 'opencode',
        status: 'idling',
        resourceScopeId: scope._id,
      },
      {
        ...base,
        controllerName: 'c',
        acpServerType: 'opencode',
        status: 'ended',
        resourceScopeId: scope._id,
      },
    ]);
    await Gateway.create([
      {
        controllerId: controller._id,
        userId,
        tenantId,
        name: 'svc',
        port: 8080,
        status: 'active',
        resourceScopeId: scope._id,
      },
    ]);

    const map = await loadScopeSummaries([scope._id.toString()]);
    const view = map.get(scope._id.toString())!;
    expect(view.activeSessionCount).toBe(2);
    expect(view.children.map((c) => `${c.kind}:${c.name}`).sort()).toEqual([
      'WORKFLOW:子流程',
      'WORKGROUP:子组',
    ]);
    expect(view.gateways).toHaveLength(1);
    expect(view.gateways[0]).toMatchObject({
      name: 'svc',
      port: 8080,
      resourceScopeId: scope._id.toString(),
    });
    expect(String(view.gateways[0].endpoint)).toContain('/api/gateway/');
    expect(view.rootName).toBe('改名后根流程');
    expect(view.staleBindings.map((b) => b.controllerId)).toEqual([
      controller._id.toString(),
      deletedControllerId.toString(),
    ]);
    expect(view.staleBindings[0].controllerName).toBe('主控制器');
    expect(view.staleBindings[1].controllerName).toBeNull();
    expect(view.runtime).toEqual({ cgroupV2: true, dockerProxy: true });
    expect(JSON.stringify(view)).not.toContain('/secret');
    expect(view.canRelease).toBe(true);
    expect(view.canRetryRelease).toBe(true);
  });

  it('rootName 根实体缺失回退快照；DEGRADED runtime=null', async () => {
    const scope = await ResourceScope.create({
      userId,
      tenantId,
      resourceWorkspaceId: null,
      rootKind: 'WORKFLOW',
      rootId: new mongoose.Types.ObjectId(),
      rootName: '快照名称',
      controllerId: new mongoose.Types.ObjectId(),
      isolationMode: 'SUB_WORKER',
      status: 'DEGRADED',
      runtime: { generation: 1, cgroupV2: true, dockerProxy: true },
    });
    const view = (await loadScopeSummaries([scope._id.toString()])).get(scope._id.toString())!;
    expect(view.rootName).toBe('快照名称');
    expect(view.runtime).toBeNull();
    expect(view.canRelease).toBe(true);
  });

  it('resourceUnreleased 列表口径：仅 OWNED 根命中，INHERITED 子流程/子组恒 false', async () => {
    const controllerId = new mongoose.Types.ObjectId();
    const rootId = new mongoose.Types.ObjectId();
    const scope = await ResourceScope.create({
      userId,
      tenantId,
      resourceWorkspaceId: null,
      rootKind: 'WORKFLOW',
      rootId,
      rootName: 'root',
      controllerId,
      isolationMode: 'SUB_WORKER',
      status: 'ACTIVE',
    });
    const roots = [
      { id: rootId.toString(), resourceScopeId: scope._id.toString(), resourceScopeRelation: 'OWNED' },
      { id: 'inherited-1', resourceScopeId: scope._id.toString(), resourceScopeRelation: 'INHERITED' },
      { id: 'shared-1', resourceScopeId: null, resourceScopeRelation: null },
    ];
    const map = await loadResourceUnreleasedForOwned('WORKFLOW', roots);
    expect(map.get(rootId.toString())).toBe(true);
    expect(map.get('inherited-1')).toBe(false);
    expect(map.get('shared-1')).toBe(false);

    await ResourceScope.updateOne(
      { _id: scope._id },
      { $set: { status: 'RELEASED', staleBindings: [] } },
    );
    const mapAfter = await loadResourceUnreleasedByRootIds([rootId.toString(), 'missing-root']);
    expect(mapAfter.get(rootId.toString())).toBe(false);
    expect(mapAfter.get('missing-root')).toBe(false);
  });

  it('派生布尔公式与读模型一致', () => {
    const released = { status: 'RELEASED' as const, staleBindings: [] };
    expect(deriveResourceUnreleased(released.status, released.staleBindings)).toBe(false);
    expect(deriveCanRetryRelease(released.status, released.staleBindings)).toBe(false);
  });

  it('纵深多租户隔离：同 scopeId 异租户会话/Gateway 不计入读模型', async () => {
    const otherTenant = new mongoose.Types.ObjectId();
    const controllerId = new mongoose.Types.ObjectId();
    const scope = await ResourceScope.create({
      userId,
      tenantId,
      resourceWorkspaceId: null,
      rootKind: 'WORKFLOW',
      rootId: new mongoose.Types.ObjectId(),
      rootName: 'root',
      controllerId,
      isolationMode: 'SUB_WORKER',
      status: 'ACTIVE',
    });
    const base = {
      controllerId,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      userId,
      workspaceId: new mongoose.Types.ObjectId(),
      resourceScopeId: scope._id,
    };
    await Session.create({ ...base, tenantId, status: 'running' });
    await Session.create({ ...base, tenantId: otherTenant, status: 'running' });
    await Gateway.create({
      controllerId,
      userId,
      tenantId,
      name: 'same-tenant',
      port: 4100,
      resourceScopeId: scope._id,
    });
    await Gateway.create({
      controllerId,
      userId,
      tenantId: otherTenant,
      name: 'other-tenant',
      port: 4101,
      resourceScopeId: scope._id,
    });
    const view = (await loadScopeSummaries([scope._id.toString()])).get(scope._id.toString())!;
    expect(view.activeSessionCount).toBe(1);
    expect(view.gateways.map((g) => g.name)).toEqual(['same-tenant']);
  });
});
