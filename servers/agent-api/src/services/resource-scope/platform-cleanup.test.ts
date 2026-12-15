import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const mocks = vi.hoisted(() => ({
  closeByResourceScope: vi.fn(),
  transition: vi.fn(),
  publish: vi.fn(),
}));

vi.mock('../session.js', () => ({
  sessionService: { closeByResourceScope: mocks.closeByResourceScope },
}));
vi.mock('../workflow/engine.js', () => ({
  workflowEngine: { transition: mocks.transition },
}));
vi.mock('../../middleware/publish.js', () => ({
  publish: mocks.publish,
}));

import { Session } from '../../models/session.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Workgroup } from '../../models/workgroup.js';
import { WorkgroupMember } from '../../models/workgroup-member.js';
import { Gateway } from '../../models/gateway.js';
import { Controller } from '../../models/controller.js';
import { cleanupPlatformResources } from './platform-cleanup.js';
import type { ScopeLike } from './state-machine.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-resource-scope-cleanup-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const tenantId = new mongoose.Types.ObjectId();
const resourceWorkspaceId = new mongoose.Types.ObjectId();
const otherTenant = new mongoose.Types.ObjectId();
const otherWorkspace = new mongoose.Types.ObjectId();
const ownerId = new mongoose.Types.ObjectId();
const memberUserId = new mongoose.Types.ObjectId();

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.closeByResourceScope.mockImplementation(async (doc: Record<string, unknown>) => {
    await Session.findByIdAndUpdate(doc._id, { $set: { status: 'ended', endedAt: new Date() } });
    return true;
  });
  mocks.transition.mockResolvedValue({});
  mocks.publish.mockResolvedValue(1);
  await Promise.all([
    Session.deleteMany({}),
    WorkflowInstance.deleteMany({}),
    Workgroup.deleteMany({}),
    WorkgroupMember.deleteMany({}),
    Gateway.deleteMany({}),
    Controller.deleteMany({}),
  ]);
});

describe('平台侧递归清理（T-WFRS6）', () => {
  it('显式按 scope+tenant+workspace 过滤（团队租户/其他成员会话不漏清、不越界）', async () => {
    const scopeId = new mongoose.Types.ObjectId();
    const rootWorkflowId = new mongoose.Types.ObjectId();
    const scope: ScopeLike = {
      _id: scopeId,
      tenantId,
      resourceWorkspaceId,
      rootKind: 'WORKFLOW',
      rootId: rootWorkflowId,
      rootName: 'root',
      controllerId: new mongoose.Types.ObjectId(),
      isolationMode: 'SUB_WORKER',
      status: 'RELEASING',
      staleBindings: [],
    };
    const base = {
      controllerId: new mongoose.Types.ObjectId(),
      controllerName: 'ctrl',
      acpServerType: 'opencode',
    };
    const memberSession = await Session.create({
      ...base,
      userId: memberUserId,
      tenantId,
      workspaceId: resourceWorkspaceId,
      status: 'running',
      resourceScopeId: scopeId,
    });
    const otherTenantSession = await Session.create({
      ...base,
      userId: ownerId,
      tenantId: otherTenant,
      workspaceId: resourceWorkspaceId,
      status: 'running',
      resourceScopeId: scopeId,
    });
    const otherWorkspaceSession = await Session.create({
      ...base,
      userId: ownerId,
      tenantId,
      workspaceId: otherWorkspace,
      status: 'running',
      resourceScopeId: scopeId,
    });
    const childWorkflow = await WorkflowInstance.create({
      userId: ownerId,
      tenantId,
      controllerId: base.controllerId,
      workspaceId: new mongoose.Types.ObjectId(),
      resourceWorkspaceId,
      name: 'child',
      resourceScopeId: scopeId,
      nodes: [
        {
          nodeId: 'n1',
          nodeKey: 'n1',
          type: 'AI',
          name: '运行中',
          stage: 's',
          status: 'RUNNING',
        },
      ],
    });
    const otherWorkspaceWorkflow = await WorkflowInstance.create({
      userId: ownerId,
      tenantId,
      controllerId: base.controllerId,
      workspaceId: new mongoose.Types.ObjectId(),
      resourceWorkspaceId: otherWorkspace,
      name: 'child-other',
      resourceScopeId: scopeId,
      nodes: [
        {
          nodeId: 'n1',
          nodeKey: 'n1',
          type: 'AI',
          name: '运行中',
          stage: 's',
          status: 'RUNNING',
        },
      ],
    });
    const childGroup = await Workgroup.create({
      userId: ownerId,
      tenantId,
      workspaceId: resourceWorkspaceId,
      controllerWorkspaceId: new mongoose.Types.ObjectId(),
      controllerId: base.controllerId,
      name: 'child-group',
      goal: 'g',
      agentConfig: { acpServerType: 'opencode' },
      status: 'ACTIVE',
      resourceScopeId: scopeId,
    });
    const member = await WorkgroupMember.create({
      userId: ownerId,
      tenantId,
      workgroupId: childGroup._id,
      slug: 'worker',
      kind: 'MEMBER',
      subject: 'worker',
      state: 'ACTIVE',
      sessionId: memberSession._id,
    });
    const human = await WorkgroupMember.create({
      userId: ownerId,
      tenantId,
      workgroupId: childGroup._id,
      slug: 'human',
      kind: 'HUMAN',
      subject: 'human',
      state: 'ACTIVE',
    });
    const matchingGateway = await Gateway.create({
      controllerId: base.controllerId,
      userId: ownerId,
      tenantId,
      name: 'svc',
      port: 3000,
      resourceScopeId: scopeId,
    });
    const otherTenantGateway = await Gateway.create({
      controllerId: base.controllerId,
      userId: ownerId,
      tenantId: otherTenant,
      name: 'other',
      port: 3001,
      resourceScopeId: scopeId,
    });

    const result = await cleanupPlatformResources(scope);
    expect(result.success).toBe(true);
    expect(result.convergedWorkflows).toBe(1);
    expect(result.convergedWorkgroups).toBe(1);
    expect(result.deletedGateways).toBe(1);

    // 会话：仅匹配 tenant+workspace 的成员会话被关闭（userId 不同也清理）
    expect(mocks.closeByResourceScope).toHaveBeenCalledTimes(1);
    expect(String(mocks.closeByResourceScope.mock.calls[0][0]._id)).toBe(
      memberSession._id.toString(),
    );
    expect(mocks.closeByResourceScope.mock.calls[0][1]).toMatchObject({
      tenantId: tenantId.toString(),
      workspaceId: resourceWorkspaceId.toString(),
      reason: 'resource_scope_release',
    });
    expect((await Session.findById(memberSession._id).lean())?.status).toBe('ended');
    expect((await Session.findById(otherTenantSession._id).lean())?.status).toBe('running');
    expect((await Session.findById(otherWorkspaceSession._id).lean())?.status).toBe('running');

    // 子流程收敛（同 workspace）且不跨 workspace
    expect(mocks.transition).toHaveBeenCalledWith(
      childWorkflow._id.toString(),
      'n1',
      'fail',
      expect.objectContaining({ source: 'RESOURCE_SCOPE_RELEASED' }),
    );
    expect(mocks.transition).not.toHaveBeenCalledWith(
      otherWorkspaceWorkflow._id.toString(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );

    // 子组收敛：成员 DESTROYED，HUMAN 保持，组 ARCHIVED
    expect((await WorkgroupMember.findById(member._id).lean())?.state).toBe('DESTROYED');
    expect((await WorkgroupMember.findById(human._id).lean())?.state).toBe('ACTIVE');
    const archivedGroup = await Workgroup.findById(childGroup._id).lean();
    expect(archivedGroup?.status).toBe('ARCHIVED');
    expect(archivedGroup?.archivedAt).toBeTruthy();

    // Gateway：仅匹配租户删除并发 tunnel:close
    expect(await Gateway.findById(matchingGateway._id).lean()).toBeNull();
    expect(await Gateway.findById(otherTenantGateway._id).lean()).not.toBeNull();
    expect(mocks.publish).toHaveBeenCalledWith(
      'port-forward:command',
      expect.objectContaining({
        type: 'tunnel:close',
        controllerId: base.controllerId.toString(),
        port: 3000,
      }),
    );
  });

  it('单项失败继续其他项且重复执行幂等', async () => {
    const scopeId = new mongoose.Types.ObjectId();
    const scope: ScopeLike = {
      _id: scopeId,
      tenantId,
      resourceWorkspaceId,
      rootKind: 'WORKGROUP',
      rootId: new mongoose.Types.ObjectId(),
      rootName: 'root',
      controllerId: new mongoose.Types.ObjectId(),
      isolationMode: 'SUB_WORKER',
      status: 'RELEASING',
      staleBindings: [],
    };
    mocks.closeByResourceScope.mockImplementationOnce(async () => {
      throw new Error('close boom');
    });
    const base = {
      controllerId: new mongoose.Types.ObjectId(),
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      userId: ownerId,
      tenantId,
      workspaceId: resourceWorkspaceId,
      status: 'running',
      resourceScopeId: scopeId,
    };
    await Session.create({ ...base } as any);
    await Session.create({ ...base } as any);
    const first = await cleanupPlatformResources(scope);
    expect(first.success).toBe(false);
    expect(first.errors.some((e) => e.includes('close boom'))).toBe(true);
    expect(first.closedSessions).toBe(1);

    // 第二次：剩余未结束会话被清理，已结束的不重复
    mocks.closeByResourceScope.mockClear();
    const second = await cleanupPlatformResources(scope);
    expect(second.success).toBe(true);
    expect(mocks.closeByResourceScope).toHaveBeenCalledTimes(1);
    expect(await Session.countDocuments({ status: { $nin: ['ended'] } })).toBe(0);
    mocks.closeByResourceScope.mockClear();
    const third = await cleanupPlatformResources(scope);
    expect(third.success).toBe(true);
    expect(mocks.closeByResourceScope).not.toHaveBeenCalled();
  });

  it('控制器在线时 closeByResourceScope 启用 waitForStopAck；离线时跳过等待', async () => {
    const controllerId = new mongoose.Types.ObjectId();
    await Controller.create({
      _id: controllerId,
      userId: ownerId,
      tenantId,
      hostname: 'host',
      type: 'cloud',
      status: 'online',
      keyId: new mongoose.Types.ObjectId(),
      version: '2.32.0',
      resourceScopeCapabilities: { supported: true, cgroupV2: true, dockerProxy: true, platform: 'linux' },
    } as any);
    const scopeId = new mongoose.Types.ObjectId();
    const scope: ScopeLike = {
      _id: scopeId,
      tenantId,
      resourceWorkspaceId,
      rootKind: 'WORKFLOW',
      rootId: new mongoose.Types.ObjectId(),
      rootName: 'root',
      controllerId,
      isolationMode: 'SUB_WORKER',
      status: 'RELEASING',
      staleBindings: [],
    };
    const session = await Session.create({
      controllerId,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      userId: ownerId,
      tenantId,
      workspaceId: resourceWorkspaceId,
      status: 'running',
      resourceScopeId: scopeId,
    });
    await cleanupPlatformResources(scope);
    expect(mocks.closeByResourceScope).toHaveBeenCalledWith(
      expect.objectContaining({ _id: session._id }),
      expect.objectContaining({ reason: 'resource_scope_release', waitForStopAck: true }),
    );

    // 控制器离线：跳过等待，避免离线删除被 ack 超时阻塞
    mocks.closeByResourceScope.mockClear();
    await Controller.updateOne({ _id: controllerId }, { $set: { status: 'offline' } });
    const offlineScopeId = new mongoose.Types.ObjectId();
    const offlineSession = await Session.create({
      controllerId,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      userId: ownerId,
      tenantId,
      workspaceId: resourceWorkspaceId,
      status: 'running',
      resourceScopeId: offlineScopeId,
    });
    await cleanupPlatformResources({ ...scope, _id: offlineScopeId });
    expect(mocks.closeByResourceScope).toHaveBeenCalledWith(
      expect.objectContaining({ _id: offlineSession._id }),
      expect.objectContaining({ reason: 'resource_scope_release', waitForStopAck: false }),
    );
  });
});
