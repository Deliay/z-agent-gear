import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const commandState = vi.hoisted(() => ({
  send: vi.fn(),
}));
const cleanupState = vi.hoisted(() => ({
  cleanup: vi.fn(),
}));

vi.mock('./command-client.js', () => ({
  SCOPE_INIT_TIMEOUT_MS: 30_000,
  SCOPE_RELEASE_TIMEOUT_MS: 60_000,
  sendScopeCommandAndWait: commandState.send,
}));

vi.mock('./platform-cleanup.js', () => ({
  cleanupPlatformResources: cleanupState.cleanup,
}));

import { ResourceScope } from '../../models/resource-scope.js';
import { Controller } from '../../models/controller.js';
import { Session } from '../../models/session.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { resourceScopeService } from './service.js';
import { ResourceScopeError } from './errors.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-resource-scope-service-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const userId = '507f1f77bcf86cd799439011';
const otherUserId = '507f1f77bcf86cd799439012';

function oid() {
  return new mongoose.Types.ObjectId();
}

async function createController(overrides: Record<string, unknown> = {}): Promise<any> {
  return Controller.create({
    _id: oid(),
    userId,
    tenantId: userId,
    hostname: 'host',
    type: 'cloud',
    status: 'online',
    keyId: oid(),
    version: '2.32.0',
    resourceScopeCapabilities: {
      supported: true,
      cgroupV2: true,
      dockerProxy: true,
      platform: 'linux',
    },
    ...overrides,
  } as any) as any;
}

async function createScope(overrides: Record<string, unknown> = {}): Promise<any> {
  const controllerId = overrides.controllerId ?? oid();
  const rootId = overrides.rootId ?? oid();
  return ResourceScope.create({
    userId,
    tenantId: userId,
    resourceWorkspaceId: null,
    rootKind: 'WORKFLOW',
    rootId,
    rootName: 'root',
    controllerId,
    isolationMode: 'SUB_WORKER',
    status: 'ACTIVE',
    ...overrides,
  } as any) as any;
}

const successCleanup = {
  success: true,
  errors: [],
  closedSessions: 0,
  convergedWorkflows: 0,
  convergedWorkgroups: 0,
  deletedGateways: 0,
};

beforeEach(async () => {
  vi.clearAllMocks();
  commandState.send.mockResolvedValue({
    success: true,
    requestId: 'req',
    runtime: { cgroupV2: true, dockerProxy: true, tmpPath: '/tmp/s', proxySocket: '/tmp/s.sock' },
  });
  cleanupState.cleanup.mockResolvedValue(successCleanup);
  await Promise.all([
    ResourceScope.deleteMany({}),
    Controller.deleteMany({}),
    Session.deleteMany({}),
    WorkflowInstance.deleteMany({}),
  ]);
});

describe('ResourceScopeService 归属与继承（T-WFRS2）', () => {
  it('USER 云电脑默认创建 SUB_WORKER OWNED 根', async () => {
    const controller = await createController();
    const rootId = oid().toString();
    const result = await resourceScopeService.resolveRootForCreation({
      origin: 'USER',
      userId,
      rootKind: 'WORKFLOW',
      rootId,
      rootName: 'demo',
      controllerId: controller._id.toString(),
    });
    expect(result.isolationMode).toBe('SUB_WORKER');
    expect(result.resourceScopeRelation).toBe('OWNED');
    expect(result.resourceScopeId).toBeTruthy();
    const scope = await ResourceScope.findById(result.resourceScopeId).lean();
    expect(scope).toMatchObject({
      rootKind: 'WORKFLOW',
      rootId: expect.anything(),
      status: 'NONE',
      controllerId: controller._id,
      isolationMode: 'SUB_WORKER',
      rootName: 'demo',
    });
  });

  it('显式 SHARED 与非云电脑默认不创建 ResourceScope', async () => {
    const cloud = await createController();
    const local = await createController({ type: 'local' });
    const shared = await resourceScopeService.resolveRootForCreation({
      origin: 'USER',
      userId,
      rootKind: 'WORKFLOW',
      rootId: oid().toString(),
      rootName: 'shared',
      controllerId: cloud._id.toString(),
      isolationMode: 'SHARED',
    });
    expect(shared).toEqual({ resourceScopeId: null, resourceScopeRelation: null, isolationMode: 'SHARED' });

    const localDefault = await resourceScopeService.resolveRootForCreation({
      origin: 'USER',
      userId,
      rootKind: 'WORKFLOW',
      rootId: oid().toString(),
      rootName: 'local',
      controllerId: local._id.toString(),
    });
    expect(localDefault).toEqual({ resourceScopeId: null, resourceScopeRelation: null, isolationMode: 'SHARED' });
    expect(await ResourceScope.countDocuments({})).toBe(0);
  });

  it('AUTOMATION（含 control-plane）不建域', async () => {
    const controller = await createController();
    const result = await resourceScopeService.resolveRootForCreation({
      origin: 'AUTOMATION',
      userId,
      rootKind: 'WORKFLOW',
      rootId: oid().toString(),
      rootName: 'auto',
      controllerId: controller._id.toString(),
    });
    expect(result.resourceScopeId).toBeNull();
    expect(result.resourceScopeRelation).toBeNull();
    expect(await ResourceScope.countDocuments({})).toBe(0);
  });

  it('SESSION 继承同 scopeId 且忽略 isolationMode；跨控制器显式拒绝', async () => {
    const controllerA = await createController();
    const controllerB = await createController();
    const scope = await createScope({ controllerId: controllerA._id });
    const session = await Session.create({
      userId,
      tenantId: userId,
      controllerId: controllerA._id,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      resourceScopeId: scope._id,
    });
    const inherited = await resourceScopeService.resolveRootForCreation({
      origin: 'SESSION',
      userId,
      rootKind: 'WORKFLOW',
      rootId: oid().toString(),
      rootName: 'child',
      controllerId: controllerA._id.toString(),
      callerSessionId: session._id.toString(),
      isolationMode: 'SHARED',
    });
    expect(inherited).toEqual({
      resourceScopeId: scope._id.toString(),
      resourceScopeRelation: 'INHERITED',
      isolationMode: 'SUB_WORKER',
    });
    await expect(
      resourceScopeService.resolveRootForCreation({
        origin: 'SESSION',
        userId,
        rootKind: 'WORKFLOW',
        rootId: oid().toString(),
        rootName: 'child-b',
        controllerId: controllerB._id.toString(),
        callerSessionId: session._id.toString(),
      }),
    ).rejects.toMatchObject({ code: 'RESOURCE_SCOPE_CONTROLLER_MISMATCH' });
  });

  it('SESSION 调用会话无 scope 不建域', async () => {
    const controller = await createController();
    const session = await Session.create({
      userId,
      tenantId: userId,
      controllerId: controller._id,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
    });
    const result = await resourceScopeService.resolveRootForCreation({
      origin: 'SESSION',
      userId,
      rootKind: 'WORKFLOW',
      rootId: oid().toString(),
      rootName: 'child',
      controllerId: controller._id.toString(),
      callerSessionId: session._id.toString(),
    });
    expect(result.resourceScopeId).toBeNull();
  });
});

describe('ResourceScopeService ensureProvisioned（T-WFRS4）', () => {
  it('能力不支持直接 DEGRADED 且不下发 init', async () => {
    const controller = await createController({ resourceScopeCapabilities: null });
    const scope = await createScope({ controllerId: controller._id, status: 'NONE' });
    const result = await resourceScopeService.ensureProvisioned(scope._id.toString());
    expect(result?.status).toBe('DEGRADED');
    expect(String(result?.degradeReason)).toContain('UNSUPPORTED');
    expect(commandState.send).not.toHaveBeenCalled();
  });

  it('init 成功 CAS → ACTIVE 且 generation+1；重复调用不再下发', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id, status: 'NONE', generation: 0 });
    const result = await resourceScopeService.ensureProvisioned(scope._id.toString());
    expect(result?.status).toBe('ACTIVE');
    expect(result?.generation).toBe(1);
    expect(result?.runtime).toMatchObject({ generation: 1, cgroupV2: true, dockerProxy: true });
    expect(commandState.send).toHaveBeenCalledTimes(1);
    expect(commandState.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'scope:init',
        controllerId: controller._id.toString(),
        scopeId: scope._id.toString(),
        generation: 1,
      }),
      30_000,
      undefined,
    );
    await resourceScopeService.ensureProvisioned(scope._id.toString());
    expect(commandState.send).toHaveBeenCalledTimes(1);
  });

  it('init 失败/超时 → DEGRADED 并记录原因', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id, status: 'NONE' });
    commandState.send.mockResolvedValueOnce({ success: false, error: 'CGROUP_UNAVAILABLE' });
    const result = await resourceScopeService.ensureProvisioned(scope._id.toString());
    expect(result?.status).toBe('DEGRADED');
    expect(String(result?.degradeReason)).toContain('CGROUP_UNAVAILABLE');
  });

  it('并发单飞只发一次 init', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id, status: 'NONE' });
    let resolve!: (value: unknown) => void;
    commandState.send.mockImplementationOnce(
      () => new Promise((r) => { resolve = r; }),
    );
    const p1 = resourceScopeService.ensureProvisioned(scope._id.toString());
    const p2 = resourceScopeService.ensureProvisioned(scope._id.toString());
    await vi.waitFor(() => expect(commandState.send).toHaveBeenCalledTimes(1));
    resolve({ success: true, requestId: 'r', runtime: { cgroupV2: true, dockerProxy: false } });
    await Promise.all([p1, p2]);
    expect(commandState.send).toHaveBeenCalledTimes(1);
    expect((await ResourceScope.findById(scope._id).lean())?.status).toBe('ACTIVE');
  });

  it('PROVISIONING→ACTIVE CAS 失败强制补偿重发 scope:release（即使已 RELEASED 不短路）', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id, status: 'NONE' });
    let resolveInit!: (value: unknown) => void;
    commandState.send
      .mockImplementationOnce(() => new Promise((r) => { resolveInit = r; }))
      .mockResolvedValue({ success: true, requestId: 'rel' });
    const ensure = resourceScopeService.ensureProvisioned(scope._id.toString());
    await vi.waitFor(() => expect(commandState.send).toHaveBeenCalledTimes(1));
    await ResourceScope.updateOne({ _id: scope._id }, { $set: { status: 'RELEASED' } });
    resolveInit({ success: true, requestId: 'r', runtime: { cgroupV2: true, dockerProxy: true } });
    await ensure;
    expect(commandState.send).toHaveBeenCalledTimes(2);
    expect(commandState.send.mock.calls[1][0]).toMatchObject({
      type: 'scope:release',
      controllerId: controller._id.toString(),
      scopeId: scope._id.toString(),
      generation: 1,
    });
    expect((await ResourceScope.findById(scope._id).lean())?.status).toBe('RELEASED');
  });

  it('RELEASED 重新激活新建域（generation+1）', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id, status: 'RELEASED', generation: 3 });
    const result = await resourceScopeService.ensureProvisioned(scope._id.toString());
    expect(result?.status).toBe('ACTIVE');
    expect(result?.generation).toBe(4);
    expect(commandState.send.mock.calls[0][0]).toMatchObject({ type: 'scope:init', generation: 4 });
  });
});

describe('ResourceScopeService 释放与重试（T-WFRS5）', () => {
  it('ACTIVE 释放：平台清理 + scope:release → RELEASED；重复幂等', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id });
    const first = await resourceScopeService.releaseScope(scope._id.toString(), 'MANUAL');
    expect(first?.status).toBe('RELEASED');
    expect(first?.releaseReason).toBe('MANUAL');
    expect(first?.releaseAttempts).toBe(1);
    expect(first?.releasedAt).toBeTruthy();
    expect(cleanupState.cleanup).toHaveBeenCalledTimes(1);
    expect(commandState.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'scope:release', controllerId: controller._id.toString() }),
      60_000,
    );
    const second = await resourceScopeService.releaseScope(scope._id.toString(), 'MANUAL');
    expect(second?.status).toBe('RELEASED');
    expect(commandState.send).toHaveBeenCalledTimes(1);
    expect(cleanupState.cleanup).toHaveBeenCalledTimes(1);
  });

  it('PROVISIONING 在途必须下发 scope:release', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id, status: 'PROVISIONING', runtime: null });
    const result = await resourceScopeService.releaseScope(scope._id.toString(), 'MANUAL');
    expect(result?.status).toBe('RELEASED');
    expect(commandState.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'scope:release', scopeId: scope._id.toString() }),
      60_000,
    );
  });

  it('DEGRADED 释放仅平台侧（无失败旧绑定不向控制器发命令）', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id, status: 'DEGRADED' });
    const result = await resourceScopeService.releaseScope(scope._id.toString(), 'MANUAL');
    expect(result?.status).toBe('RELEASED');
    expect(commandState.send).not.toHaveBeenCalled();
    expect(cleanupState.cleanup).toHaveBeenCalledTimes(1);
  });

  it('DEGRADED/NONE 带失败旧绑定不可直接 RELEASED：旧控制器成功才收敛', async () => {
    const controller = await createController();
    const oldControllerId = oid();
    const scope = await createScope({
      controllerId: controller._id,
      status: 'DEGRADED',
      staleBindings: [
        {
          controllerId: oldControllerId,
          generation: 1,
          status: 'RELEASE_FAILED',
          error: 'offline',
          recordedAt: new Date(),
        },
      ],
    });
    commandState.send.mockResolvedValueOnce({ success: false, error: 'CONTROLLER_OFFLINE' });
    const failed = await resourceScopeService.releaseScope(scope._id.toString(), 'MANUAL');
    expect(failed?.status).toBe('RELEASE_FAILED');
    expect(String(failed?.releaseError)).toContain('CONTROLLER_OFFLINE');
    const still = await ResourceScope.findById(scope._id).lean();
    expect(still?.staleBindings[0].status).toBe('RELEASE_FAILED');

    commandState.send.mockResolvedValueOnce({ success: true, requestId: 'r' });
    const retried = await resourceScopeService.retryRelease(scope._id.toString());
    expect(retried?.status).toBe('RELEASED');
    const done = await ResourceScope.findById(scope._id).lean();
    expect(done?.staleBindings[0].status).toBe('RELEASED');
    expect(done?.staleBindings[0].error).toBeNull();
  });

  it('释放失败收敛 RELEASE_FAILED 且不回滚平台清理；retry 全量重跑成功', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id });
    commandState.send.mockResolvedValueOnce({ success: false, error: 'CONTROLLER_OFFLINE' });
    const failed = await resourceScopeService.releaseScope(scope._id.toString(), 'MANUAL');
    expect(failed?.status).toBe('RELEASE_FAILED');
    expect(failed?.releaseError).toContain('CONTROLLER_OFFLINE');
    expect(failed?.releaseAttempts).toBe(1);
    expect(cleanupState.cleanup).toHaveBeenCalledTimes(1);

    commandState.send.mockResolvedValueOnce({ success: true, requestId: 'r' });
    const retried = await resourceScopeService.retryRelease(scope._id.toString());
    expect(retried?.status).toBe('RELEASED');
    expect(retried?.releaseAttempts).toBe(2);
    expect(retried?.releaseError).toBeNull();
    expect(cleanupState.cleanup).toHaveBeenCalledTimes(2);
  });

  it('ACTIVE 带失败旧绑定：retry 仅重试旧绑定，不销毁当前域', async () => {
    const controller = await createController();
    const oldControllerId = oid();
    const scope = await createScope({
      controllerId: controller._id,
      status: 'ACTIVE',
      staleBindings: [
        {
          controllerId: oldControllerId,
          generation: 2,
          status: 'RELEASE_FAILED',
          error: 'offline',
          recordedAt: new Date(),
        },
      ],
    });
    commandState.send.mockResolvedValueOnce({ success: true, requestId: 'r' });
    const result = await resourceScopeService.retryRelease(scope._id.toString());
    expect(result?.status).toBe('ACTIVE');
    expect(commandState.send).toHaveBeenCalledTimes(1);
    expect(commandState.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'scope:release',
        controllerId: oldControllerId.toString(),
        scopeId: scope._id.toString(),
        generation: 2,
      }),
      60_000,
    );
    const fresh = await ResourceScope.findById(scope._id).lean();
    expect(fresh?.status).toBe('ACTIVE');
    expect(fresh?.staleBindings[0]).toMatchObject({ status: 'RELEASED', error: null });
  });

  it('并发释放幂等只有一个赢家只发一次命令', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id });
    const results = await Promise.all([
      resourceScopeService.releaseScope(scope._id.toString(), 'MANUAL'),
      resourceScopeService.releaseScope(scope._id.toString(), 'MANUAL'),
      resourceScopeService.releaseScope(scope._id.toString(), 'MANUAL'),
    ]);
    expect(results.every((r) => r?.status === 'RELEASED')).toBe(true);
    expect(commandState.send).toHaveBeenCalledTimes(1);
    expect(cleanupState.cleanup).toHaveBeenCalledTimes(1);
  });

  it('无效状态 retry 抛 INVALID_STATE，不存在抛 NOT_FOUND', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id, status: 'ACTIVE' });
    await expect(resourceScopeService.retryRelease(scope._id.toString())).rejects.toBeInstanceOf(
      ResourceScopeError,
    );
    await expect(resourceScopeService.retryRelease(oid().toString())).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('ResourceScopeService 接续与对账（T-WFRS14）', () => {
  it('handleContinuation 写 staleBindings / 清 runtime / 更新 controllerId / generation+1', async () => {
    const oldController = await createController();
    const newController = await createController();
    const scope: any = await createScope({
      controllerId: oldController._id,
      status: 'ACTIVE',
      generation: 2,
      runtime: { generation: 2, cgroupV2: true, dockerProxy: true },
    });
    commandState.send.mockResolvedValueOnce({ success: true, requestId: 'r' });
    await resourceScopeService.handleContinuation(
      { resourceScopeId: scope._id, resourceScopeRelation: 'OWNED', isolationMode: 'SUB_WORKER' },
      oldController._id.toString(),
      newController._id.toString(),
    );
    const fresh = await ResourceScope.findById(scope._id).lean();
    expect(String(fresh?.controllerId)).toBe(newController._id.toString());
    expect(fresh?.status).toBe('NONE');
    expect(fresh?.runtime).toBeNull();
    expect(fresh?.generation).toBe(3);
    expect(fresh?.staleBindings).toHaveLength(1);
    expect(fresh?.staleBindings[0]).toMatchObject({
      controllerId: oldController._id,
      generation: 2,
      status: 'RELEASED',
      error: null,
    });
  });

  it('handleContinuation 旧控制器失败记录 RELEASE_FAILED + error 不阻断', async () => {
    const oldController = await createController();
    const newController = await createController();
    const scope = await createScope({ controllerId: oldController._id, generation: 1 });
    commandState.send.mockResolvedValueOnce({ success: false, error: 'offline' });
    await resourceScopeService.handleContinuation(
      { resourceScopeId: scope._id, resourceScopeRelation: 'OWNED', isolationMode: 'SUB_WORKER' },
      oldController._id.toString(),
      newController._id.toString(),
    );
    const fresh = await ResourceScope.findById(scope._id).lean();
    expect(fresh?.staleBindings[0]).toMatchObject({
      status: 'RELEASE_FAILED',
      error: 'offline',
    });
  });

  it('onControllerAdopted：活跃根保留、空清单收敛 DEGRADED', async () => {
    const controller = await createController();
    const root: any = await WorkflowInstance.create({
      userId,
      tenantId: userId,
      controllerId: controller._id,
      workspaceId: oid(),
      name: 'root',
      nodes: [],
    } as any);
    const scope = await createScope({
      controllerId: controller._id,
      rootId: root._id,
      status: 'ACTIVE',
      runtime: { generation: 1, cgroupV2: true, dockerProxy: true },
    });
    await resourceScopeService.onControllerAdopted(controller._id.toString(), [
      { scopeId: scope._id.toString(), generation: 1, active: true, dockerProxyEnabled: true },
    ]);
    expect((await ResourceScope.findById(scope._id).lean())?.status).toBe('ACTIVE');
    expect(commandState.send).not.toHaveBeenCalled();

    await resourceScopeService.onControllerAdopted(controller._id.toString(), []);
    const degraded = await ResourceScope.findById(scope._id).lean();
    expect(degraded?.status).toBe('DEGRADED');
    expect(String(degraded?.degradeReason)).toContain('LOCAL_MISSING');
  });

  it('onControllerAdopted：当前控制器 RELEASE_FAILED 域自动补清', async () => {
    const controller = await createController();
    const scope = await createScope({
      controllerId: controller._id,
      status: 'RELEASE_FAILED',
      releaseError: 'offline',
      runtime: { generation: 1, cgroupV2: true, dockerProxy: true },
    });
    commandState.send.mockResolvedValue({ success: true, requestId: 'r' });
    await resourceScopeService.onControllerAdopted(controller._id.toString(), []);
    expect((await ResourceScope.findById(scope._id).lean())?.status).toBe('RELEASED');
  });

  it('onControllerAdopted：匹配本控制器失败旧绑定自动补清（含空清单）', async () => {
    const controller = await createController();
    const otherController = oid();
    const scope = await createScope({
      controllerId: oid(),
      status: 'ACTIVE',
      staleBindings: [
        {
          controllerId: controller._id,
          generation: 1,
          status: 'RELEASE_FAILED',
          error: 'offline',
          recordedAt: new Date(),
        },
        {
          controllerId: otherController,
          generation: 2,
          status: 'RELEASE_FAILED',
          error: 'still offline',
          recordedAt: new Date(),
        },
      ],
    });
    commandState.send.mockResolvedValue({ success: true, requestId: 'r' });
    await resourceScopeService.onControllerAdopted(controller._id.toString(), []);
    const fresh = await ResourceScope.findById(scope._id).lean();
    expect(fresh?.status).toBe('ACTIVE');
    expect(fresh?.staleBindings[0].status).toBe('RELEASED');
    expect(fresh?.staleBindings[1].status).toBe('RELEASE_FAILED');
    expect(commandState.send).toHaveBeenCalledWith(
      expect.objectContaining({ controllerId: controller._id.toString(), generation: 1 }),
      60_000,
    );
  });
});
