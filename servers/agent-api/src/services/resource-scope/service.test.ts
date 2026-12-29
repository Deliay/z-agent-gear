import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const commandState = vi.hoisted(() => ({
  send: vi.fn(),
}));
const cleanupState = vi.hoisted(() => ({
  cleanup: vi.fn(),
}));
const traceState = vi.hoisted(() => ({
  spans: [] as Array<{ name: string; attrs: Record<string, unknown> }>,
}));

vi.mock('./command-client.js', () => ({
  SCOPE_INIT_TIMEOUT_MS: 30_000,
  SCOPE_RELEASE_TIMEOUT_MS: 60_000,
  sendScopeCommandAndWait: commandState.send,
}));

vi.mock('./platform-cleanup.js', () => ({
  cleanupPlatformResources: cleanupState.cleanup,
}));
vi.mock('../../observability/trace.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../observability/trace.js')>();
  return {
    ...actual,
    withSpan: vi.fn(
      async (name: string, attrs: Record<string, unknown>, fn: () => Promise<unknown>) => {
        traceState.spans.push({ name, attrs });
        return fn();
      },
    ),
  };
});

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
  traceState.spans.length = 0;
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

  it('ISSUE_TRIGGER 顶层根可创建 SUB_WORKER OWNED 根', async () => {
    const controller = await createController();
    const rootId = oid().toString();
    const result = await resourceScopeService.resolveRootForCreation({
      origin: 'ISSUE_TRIGGER',
      userId,
      rootKind: 'WORKFLOW',
      rootId,
      rootName: 'issue-trigger',
      controllerId: controller._id.toString(),
      isolationMode: 'SUB_WORKER',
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
    });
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

  it('onControllerAdopted：ACTIVE 且 runtime=null 时收到 scope:adopted 整体写入完整 runtime（不触发点路径 Mongo 报错）', async () => {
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
      runtime: null,
      generation: 1,
    });

    await resourceScopeService.onControllerAdopted(controller._id.toString(), [
      { scopeId: scope._id.toString(), generation: 3, active: true, dockerProxyEnabled: true },
    ]);

    const fresh = await ResourceScope.findById(scope._id).lean();
    expect(fresh?.status).toBe('ACTIVE');
    expect(fresh?.runtime).toMatchObject({
      generation: 3,
      cgroupV2: true,
      dockerProxy: true,
      proxySocket: null,
      tmpPath: null,
    });
    expect(fresh?.runtime?.boundAt).toBeTruthy();
  });

  it('onControllerAdopted：本地上报 active:false 不写 runtime 且收敛 DEGRADED', async () => {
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
      runtime: null,
      generation: 1,
    });

    await resourceScopeService.onControllerAdopted(controller._id.toString(), [
      { scopeId: scope._id.toString(), generation: 3, active: false, dockerProxyEnabled: true },
    ]);

    const fresh = await ResourceScope.findById(scope._id).lean();
    expect(fresh?.status).toBe('DEGRADED');
    expect(fresh?.runtime).toBeNull();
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

  it('跨控制器旧绑定补清后 RELEASE_FAILED 域自动收敛 RELEASED（A→B 接续、根软删）', async () => {
    const controllerA = await createController();
    const controllerB = await createController();
    const root: any = await WorkflowInstance.create({
      userId,
      tenantId: userId,
      controllerId: controllerB._id,
      workspaceId: oid(),
      name: 'deleted-root',
      nodes: [],
      deletedAt: new Date(),
      resourceScopeRelation: 'OWNED',
      isolationMode: 'SUB_WORKER',
    } as any);
    const scope = await createScope({
      controllerId: controllerB._id,
      rootId: root._id,
      status: 'RELEASE_FAILED',
      degradeReason: null,
      releaseError: 'stale controller offline',
      generation: 2,
      runtime: null,
      staleBindings: [
        {
          controllerId: controllerA._id,
          generation: 2,
          status: 'RELEASE_FAILED',
          error: 'A offline',
          recordedAt: new Date(),
        },
      ],
    });
    commandState.send.mockResolvedValue({ success: true, requestId: 'r' });
    // 旧控制器 A 重连空清单对账：当前 controllerId 是 B，旧绑定 A 成功补清后须触发完整收敛
    await resourceScopeService.onControllerAdopted(controllerA._id.toString(), []);
    const fresh = await ResourceScope.findById(scope._id).lean();
    expect(fresh?.status).toBe('RELEASED');
    expect(fresh?.releaseError).toBeNull();
    expect(fresh?.staleBindings[0]).toMatchObject({ status: 'RELEASED', error: null });
    const commandControllers = commandState.send.mock.calls.map(
      (call) => (call[0] as { controllerId: string }).controllerId,
    );
    expect(commandControllers).toContain(controllerA._id.toString());
    expect(commandControllers).toContain(controllerB._id.toString());
  });

  it('RELEASE_FAILED 当前控制器不支持隔离/无宿主域时不误发 scope:release（避免 60s 超时）', async () => {
    const unsupportedController = await createController({ resourceScopeCapabilities: null });
    const oldControllerId = oid();
    const scope = await createScope({
      controllerId: unsupportedController._id,
      status: 'RELEASE_FAILED',
      degradeReason: 'RESOURCE_SCOPE_UNSUPPORTED: 控制器不支持进程域隔离',
      runtime: null,
      generation: 0,
      releaseError: 'old binding offline',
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
    commandState.send.mockResolvedValueOnce({ success: true, requestId: 'r' });
    const result = await resourceScopeService.retryRelease(scope._id.toString());
    expect(result?.status).toBe('RELEASED');
    expect(commandState.send).toHaveBeenCalledTimes(1);
    expect(commandState.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'scope:release',
        controllerId: oldControllerId.toString(),
        scopeId: scope._id.toString(),
      }),
      60_000,
    );
    expect(commandState.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ controllerId: unsupportedController._id.toString() }),
      60_000,
    );
  });
});

describe('ResourceScopeService 手动释放与并发收敛（Review P1）', () => {
  it('manualReleaseScope 状态校验在锁内：非法状态 INVALID_STATE，RELEASING/RELEASED 幂等', async () => {
    const controller = await createController();
    const noneScope = await createScope({ controllerId: controller._id, status: 'NONE' });
    await expect(
      resourceScopeService.manualReleaseScope(noneScope._id.toString(), 'MANUAL'),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });
    const provisioningScope = await createScope({
      controllerId: controller._id,
      status: 'PROVISIONING',
    });
    await expect(
      resourceScopeService.manualReleaseScope(provisioningScope._id.toString(), 'MANUAL'),
    ).rejects.toMatchObject({ code: 'INVALID_STATE' });

    const releasingScope = await createScope({
      controllerId: controller._id,
      status: 'RELEASING',
    });
    const releasing = await resourceScopeService.manualReleaseScope(
      releasingScope._id.toString(),
      'MANUAL',
    );
    expect(releasing?.status).toBe('RELEASING');
    const releasedScope = await createScope({
      controllerId: controller._id,
      status: 'RELEASED',
    });
    const released = await resourceScopeService.manualReleaseScope(
      releasedScope._id.toString(),
      'MANUAL',
    );
    expect(released?.status).toBe('RELEASED');
    expect(commandState.send).not.toHaveBeenCalled();
    expect(cleanupState.cleanup).not.toHaveBeenCalled();

    await expect(
      resourceScopeService.manualReleaseScope(oid().toString(), 'MANUAL'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('并发 manualReleaseScope 幂等只执行一次清理与命令', async () => {
    const controller = await createController();
    const scope = await createScope({ controllerId: controller._id, status: 'ACTIVE' });
    const results = await Promise.all([
      resourceScopeService.manualReleaseScope(scope._id.toString(), 'MANUAL'),
      resourceScopeService.manualReleaseScope(scope._id.toString(), 'MANUAL'),
      resourceScopeService.manualReleaseScope(scope._id.toString(), 'MANUAL'),
    ]);
    expect(results.every((r) => r?.status === 'RELEASED')).toBe(true);
    expect(cleanupState.cleanup).toHaveBeenCalledTimes(1);
    expect(commandState.send).toHaveBeenCalledTimes(1);
  });

  it('并发 retryRelease stale-only 幂等（后到请求不误抛 INVALID_STATE）', async () => {
    const controller = await createController();
    const oldControllerId = oid();
    const scope = await createScope({
      controllerId: controller._id,
      status: 'ACTIVE',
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
    commandState.send.mockResolvedValue({ success: true, requestId: 'r' });
    const results = await Promise.all([
      resourceScopeService.retryRelease(scope._id.toString()),
      resourceScopeService.retryRelease(scope._id.toString()),
      resourceScopeService.retryRelease(scope._id.toString()),
    ]);
    expect(results.every((r) => r?.status === 'ACTIVE')).toBe(true);
    expect(commandState.send).toHaveBeenCalledTimes(1);
    const fresh = await ResourceScope.findById(scope._id).lean();
    expect(fresh?.staleBindings[0].status).toBe('RELEASED');
  });

  it('withSpan 覆盖 init/release/reconcile/continuation 四条链路', async () => {
    const controllerA = await createController();
    const controllerB = await createController();
    const initScope = await createScope({
      controllerId: controllerA._id,
      status: 'NONE',
    });
    commandState.send.mockResolvedValue({
      success: true,
      requestId: 'r',
      runtime: { cgroupV2: true, dockerProxy: true },
    });
    await resourceScopeService.ensureProvisioned(initScope._id.toString());
    const releaseScopeDoc = await createScope({
      controllerId: controllerA._id,
      status: 'ACTIVE',
    });
    await resourceScopeService.manualReleaseScope(releaseScopeDoc._id.toString(), 'MANUAL');
    const continuationScope = await createScope({
      controllerId: controllerA._id,
      status: 'ACTIVE',
      generation: 1,
    });
    await resourceScopeService.handleContinuation(
      {
        resourceScopeId: continuationScope._id,
        resourceScopeRelation: 'OWNED',
        isolationMode: 'SUB_WORKER',
      },
      controllerA._id.toString(),
      controllerB._id.toString(),
    );
    await resourceScopeService.onControllerAdopted(controllerA._id.toString(), []);
    const names = traceState.spans.map((span) => span.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'resource-scope.init',
        'resource-scope.release',
        'resource-scope.reconcile',
        'resource-scope.continuation',
      ]),
    );
    const releaseSpan = traceState.spans.find((span) => span.name === 'resource-scope.release');
    expect(releaseSpan?.attrs).toMatchObject({
      resourceScopeId: releaseScopeDoc._id.toString(),
      releaseReason: 'MANUAL',
      rootKind: 'WORKFLOW',
    });
  });
});
