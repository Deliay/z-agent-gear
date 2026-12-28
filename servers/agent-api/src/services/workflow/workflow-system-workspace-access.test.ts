import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { sessionService } from '../session.js';
import { todoService } from '../todo-service.js';
import { workflowEngine } from './engine.js';
import { workflowOrchestrator } from './orchestrator.js';
import { evaluateSessionCommandFence } from './session-command-fence.js';
import {
  cancelInterruptionRetry,
  exhaustInterruptionRetry,
  executeScheduledRetry,
  scheduleInterruptionRetry,
} from './interrupt-retry.js';
import { runWithInstanceSystemWorkspace } from './workflow-system-workspace.js';
import { getWorkspaceContext, runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';
import { clearAllSessionIdleWaiters } from '../session-idle-waiter.js';

let server: MongoMemoryServer;
const oid = () => new mongoose.Types.ObjectId();

function requestContext(id: string): WorkspaceContext {
  return {
    id,
    tenantId: 'other-request-tenant',
    type: 'normal',
    role: 'admin',
    readOnly: false,
    globalWorkspaceId: `${id}-global`,
  };
}

async function seedTeamContext() {
  const userId = oid();
  const tenantId = oid();
  const globalWs = oid();
  const controllerId = oid();
  const db = mongoose.connection.db!;
  await db.collection('workspaces').insertOne({
    _id: globalWs,
    tenantId,
    type: 'global',
    name: 'team-global',
  });
  await db.collection('controllers').insertOne({
    _id: controllerId,
    userId,
    tenantId,
    workspaceId: globalWs,
    hostname: 'team-host',
    type: 'local',
    status: 'online',
    keyId: oid(),
    version: '1.0.0',
    maxConcurrentWorkflows: 1,
  });
  return { userId, tenantId, globalWs, controllerId };
}

async function seedLegacyInstance(input: {
  userId: mongoose.Types.ObjectId;
  tenantId: mongoose.Types.ObjectId;
  controllerId: mongoose.Types.ObjectId;
  sessionId: mongoose.Types.ObjectId;
  overrides?: Record<string, unknown>;
}) {
  const doc = await WorkflowInstance.create({
    userId: input.userId,
    tenantId: input.tenantId,
    controllerId: input.controllerId,
    workingDirectoryId: oid(),
    workspaceId: oid(),
    resourceWorkspaceId: null,
    name: `legacy-team-${Date.now().toString(36)}`,
    nodes: [
      {
        nodeId: 'n1',
        nodeKey: 'ai',
        type: 'AI',
        name: '执行',
        stage: '阶段',
        status: 'RUNNING',
        dependsOn: [],
        reworkCount: 0,
        sessionId: input.sessionId,
        executionEpoch: 0,
        retryCount: 0,
        retryPhase: null,
        nextRetryAt: null,
        retryDeadlineAt: null,
        retryTrigger: null,
        agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
        prompts: ['执行'],
        artifactTitles: ['结果'],
      },
    ],
  });
  if (input.overrides) {
    await WorkflowInstance.collection.updateOne(
      { _id: doc._id },
      { $set: input.overrides },
    );
  }
  return doc;
}

async function rawNode(instanceId: mongoose.Types.ObjectId | string, nodeId = 'n1') {
  const db = mongoose.connection.db!;
  const raw = await db.collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(String(instanceId)) });
  if (!raw) return null;
  return { raw, node: (raw.nodes ?? []).find((n: any) => n.nodeId === nodeId) ?? null };
}

describe('workflow-system-workspace-access 真实模型+插件全链路（团队/缺失 resourceWorkspaceId）', () => {
  let team: Awaited<ReturnType<typeof seedTeamContext>>;
  let listener: ((event: any) => void | Promise<void>) | null = null;
  let observedContexts: Array<{ stage: string; ctx: WorkspaceContext | undefined }> = [];
  let closeSpy: ReturnType<typeof vi.spyOn>;
  let resumeSpy: ReturnType<typeof vi.spyOn>;
  let addMessageSpy: ReturnType<typeof vi.spyOn>;
  let statusSpy: ReturnType<typeof vi.spyOn>;
  let controlledSpy: ReturnType<typeof vi.spyOn>;
  let onStatusSpy: ReturnType<typeof vi.spyOn>;
  let todoSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    server = await MongoMemoryServer.create({ instance: { args: ['--wiredTigerCacheSizeGB', '0.25'] } });
    await mongoose.connect(server.getUri('workflow-system-workspace-access-test'));
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      mongoose.connection.db!.collection('workflowinstances').deleteMany({}),
      mongoose.connection.db!.collection('workspaces').deleteMany({}),
      mongoose.connection.db!.collection('controllers').deleteMany({}),
      mongoose.connection.db!.collection('sessions').deleteMany({}),
    ]);
    team = await seedTeamContext();
    observedContexts = [];
    listener = null;
    clearAllSessionIdleWaiters();
    closeSpy = vi.spyOn(sessionService, 'close').mockImplementation(async (...args: any[]) => {
      observedContexts.push({ stage: 'close', ctx: getWorkspaceContext() });
      const options = args[2] as any;
      expect(options?.fence).toMatchObject({ mode: 'active-retry', requireRetryPhase: 'RECONNECTING' });
      return true;
    });
    resumeSpy = vi.spyOn(sessionService, 'resume').mockImplementation(async (...args: any[]) => {
      observedContexts.push({ stage: 'resume', ctx: getWorkspaceContext() });
      const options = args[4] as any;
      expect(options?.fence).toMatchObject({ mode: 'active-retry', requireRetryPhase: 'RECONNECTING' });
      // 模拟 controller-api 在 resume 成功后发布裸 idling（经真实 session-idle-waiter 事件路径结算）
      void listener?.({ sessionId: String(args[0]), status: 'idling' });
      return { success: true, status: 'connecting' };
    });
    addMessageSpy = vi.spyOn(sessionService, 'addMessage').mockImplementation(async (...args: any[]) => {
      observedContexts.push({ stage: 'addMessage', ctx: getWorkspaceContext() });
      const options = args[3] as any;
      expect(options?.fence).toMatchObject({ mode: 'active-retry', requireRetryPhase: 'RECONNECTING' });
      return { id: 'msg-1' };
    });
    statusSpy = vi.spyOn(sessionService, 'getSessionStatusRaw').mockResolvedValue('idling');
    controlledSpy = vi.spyOn(sessionService, 'isControlledStop').mockReturnValue(false);
    onStatusSpy = vi.spyOn(sessionService, 'onSessionStatus').mockImplementation(((cb: any) => {
      listener = cb;
      return () => {
        if (listener === cb) listener = null;
      };
    }) as never);
    todoSpy = vi.spyOn(todoService, 'createWorkflowInterventionTodo').mockResolvedValue({} as never);
  });

  afterEach(() => {
    closeSpy.mockRestore();
    resumeSpy.mockRestore();
    addMessageSpy.mockRestore();
    statusSpy.mockRestore();
    controlledSpy.mockRestore();
    onStatusSpy.mockRestore();
    todoSpy.mockRestore();
    clearAllSessionIdleWaiters();
    vi.restoreAllMocks();
  });

  it('T-WSW-ACCESS1: 团队系统上下文（缺失 resourceWorkspaceId）schedule→execute(真实 sessionId close/resume/addMessage)→清理全链路通过且写入 ObjectId 正确；普通请求不跨工作区读取', async () => {
    const sessionId = oid();
    await mongoose.connection.db!.collection('sessions').insertOne({
      _id: sessionId,
      userId: team.userId,
      tenantId: team.tenantId,
      controllerId: team.controllerId,
      status: 'idling',
    });
    const instance = await seedLegacyInstance({
      userId: team.userId,
      tenantId: team.tenantId,
      controllerId: team.controllerId,
      sessionId,
    });
    const instanceId = String(instance._id);

    // 普通请求上下文（其他工作区）不能跨工作区读取该实例
    const crossRead = await runWithWorkspace(requestContext(String(oid())), async () =>
      WorkflowInstance.findById(instance._id).lean(),
    );
    expect(crossRead).toBeNull();

    // 在团队系统工作区上下文里调用 schedule；内部仍再次还原目标实例系统上下文
    await runWithWorkspace(
      { ...requestContext(String(team.globalWs)), tenantId: String(team.tenantId) },
      async () => {
        const scheduled = await scheduleInterruptionRetry({
          instanceId,
          nodeId: 'n1',
          sessionId: String(sessionId),
          trigger: 'ENDED',
          executionEpoch: 0,
        });
        expect(scheduled).toEqual({ status: 'scheduled', executionEpoch: 1 });
      },
    );
    // 首次立即执行（异步）走 close/resume/等待 idling/addMessage/清理；等待节点计划清理完成
    const deadline = Date.now() + 10_000;
    let node: any = null;
    while (Date.now() < deadline) {
      node = (await rawNode(instance._id))?.node;
      if (node && node.retryCount === 1 && node.retryPhase === null && node.retryDeadlineAt === null) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(node).toBeTruthy();
    expect(node.retryCount).toBe(1);
    expect(node.retryPhase).toBeNull();
    expect(node.nextRetryAt).toBeNull();
    expect(node.retryDeadlineAt).toBeNull();
    expect(node.retryTrigger).toBeNull();
    expect(node.status).toBe('RUNNING');
    expect(Number(node.executionEpoch)).toBeGreaterThanOrEqual(3);
    expect(String(node.sessionId)).toBe(String(sessionId));
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(addMessageSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy.mock.calls[0][0]).toBe(String(sessionId));
    expect(addMessageSpy.mock.calls[0][3]).toMatchObject({
      fence: { mode: 'active-retry', sessionId: String(sessionId), requireRetryPhase: 'RECONNECTING' },
    });

    // 所有会话操作均发生在目标团队系统上下文（workspace 回退全局 + 团队 tenantId）
    expect(observedContexts.length).toBe(3);
    for (const entry of observedContexts) {
      expect(entry.ctx).toMatchObject({
        id: String(team.globalWs),
        tenantId: String(team.tenantId),
      });
    }

    // 重试字段级 unscoped CAS 不破坏原有 ObjectId 绑定类型
    const raw = (await rawNode(instance._id))!.raw;
    expect(raw.nodes[0].sessionId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(String(raw.nodes[0].sessionId)).toBe(String(sessionId));
  });

  it('T-WSW-ACCESS2: 团队上下文下 cancel / transitionFenced(fail/retryExhausted) / retire + active-retry fence 均基于真实存量 null 实例通过，失配不误判 instance_deleted', async () => {
    const sessionId = oid();
    await seedLegacyInstance({
      userId: team.userId,
      tenantId: team.tenantId,
      controllerId: team.controllerId,
      sessionId,
      overrides: {
        'nodes.0.retryCount': 2,
        'nodes.0.retryPhase': 'SCHEDULED',
        'nodes.0.nextRetryAt': new Date(Date.now() - 1_000),
      },
    });
    const instance = await WorkflowInstance.findOne({}).lean();
    const instanceId = String(instance!._id);

    await runWithInstanceSystemWorkspace(instanceId, async () => {
      // active-retry / retire fence 对存量 null 实例放行
      const active = await evaluateSessionCommandFence({
        fence: {
          mode: 'active-retry',
          instanceId,
          nodeId: 'n1',
          sessionId: String(sessionId),
          executionEpoch: 0,
        },
        action: 'resume',
      });
      expect(active.allowed).toBe(true);
      const retire = await evaluateSessionCommandFence({
        fence: {
          mode: 'retire',
          instanceId,
          nodeId: 'n1',
          oldSessionId: String(sessionId),
          expectedEpoch: 0,
        },
        action: 'close',
      });
      expect(retire.allowed).toBe(true);
    });

    // cancelInterruptionRetry 在团队系统上下文下受控 unscoped 写入
    await runWithWorkspace(requestContext(String(oid())), async () => {
      await cancelInterruptionRetry({
        instanceId,
        nodeId: 'n1',
        sessionId: String(sessionId),
      });
    });
    let node = (await rawNode(instanceId))!.node;
    expect(node.retryCount).toBe(0);
    expect(node.retryPhase).toBeNull();
    expect(node.nextRetryAt).toBeNull();
    expect(Number(node.executionEpoch)).toBe(1);

    // transitionFenced('fail') 在团队系统上下文命中真实存量 null 实例（非 instance_deleted）
    await runWithInstanceSystemWorkspace(instanceId, async () => {
      expect(getWorkspaceContext()).toMatchObject({
        id: String(team.globalWs),
        tenantId: String(team.tenantId),
      });
      const applied = await workflowEngine.transitionFenced(instanceId, 'n1', 'fail', {
        reason: '会话被移除',
        source: 'SESSION_START_FAILED',
        expectedEpoch: 1,
        expectedSessionId: String(sessionId),
      });
      expect(applied.applied).toBe(true);
    });
    const failedRaw = await rawNode(instanceId);
    node = failedRaw!.node;
    expect(node.status).toBe('FAILED');
    expect(node.failInfo?.source).toBe('SESSION_START_FAILED');
    expect(Number(node.executionEpoch)).toBe(2);
    // 引擎 saveInstanceWithFence 受控 unscoped 写：缺失工作区绑定为 ObjectId，sessionId 仍 ObjectId
    expect(failedRaw!.raw.resourceWorkspaceId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(String(failedRaw!.raw.resourceWorkspaceId)).toBe(String(team.globalWs));
    expect(node.sessionId).toBeInstanceOf(mongoose.Types.ObjectId);

    // 失配场景（节点仍活跃但 epoch 过期）应返回真实原因 epoch_mismatch，而不是 instance_deleted
    await WorkflowInstance.collection.updateOne(
      { _id: instance!._id },
      { $set: { 'nodes.0.status': 'RUNNING', 'nodes.0.retryCount': 10, 'nodes.0.failInfo': null } },
    );
    const mismatch = await workflowEngine.transitionFenced(instanceId, 'n1', 'retryExhausted', {
      reason: '失配',
      expectedEpoch: 1,
      expectedSessionId: String(sessionId),
    });
    expect(mismatch).toMatchObject({ applied: false, reason: 'epoch_mismatch' });
    expect(todoSpy).not.toHaveBeenCalled();
    const nodeBeforeExhaust = (await rawNode(instanceId))!.node;
    const exhaustResult = await exhaustInterruptionRetry({
      instanceId,
      nodeId: 'n1',
      sessionId: String(sessionId),
      retryCount: 10,
      executionEpoch: Number(nodeBeforeExhaust.executionEpoch),
    });
    expect(exhaustResult.applied).toBe(true);
    node = (await rawNode(instanceId))!.node;
    expect(node.status).toBe('RETRY_FAILED');
    expect(node.failInfo?.source).toBe('RETRY_EXHAUSTED');
    expect(todoSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: String(team.userId),
        instanceId,
        nodeId: 'n1',
        sessionId: String(sessionId),
      }),
    );
  });

  it('T-WSW-ACCESS3: 团队上下文 executeScheduledRetry 对存量 null 实例仅凭快照 CAS 也能走通（不依赖请求 ALS）', async () => {
    const sessionId = oid();
    await seedLegacyInstance({
      userId: team.userId,
      tenantId: team.tenantId,
      controllerId: team.controllerId,
      sessionId,
      overrides: {
        'nodes.0.executionEpoch': 5,
        'nodes.0.retryCount': 1,
        'nodes.0.retryPhase': 'SCHEDULED',
        'nodes.0.nextRetryAt': new Date(Date.now() - 1_000),
        'nodes.0.retryTrigger': 'ENDED',
      },
    });
    const instance = await WorkflowInstance.findOne({}).lean();
    const instanceId = String(instance!._id);

    await runWithWorkspace(requestContext(String(oid())), async () => {
      await executeScheduledRetry(instanceId, 'n1', {
        executionEpoch: 5,
        sessionId: String(sessionId),
      });
    });
    const deadline = Date.now() + 10_000;
    let node: any = null;
    while (Date.now() < deadline) {
      node = (await rawNode(instanceId))!.node;
      if (node && node.retryPhase === null) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(node.retryPhase).toBeNull();
    expect(node.retryCount).toBe(1);
    expect(Number(node.executionEpoch)).toBeGreaterThanOrEqual(7);
    expect(closeSpy).toHaveBeenCalled();
    expect(resumeSpy).toHaveBeenCalled();
    expect(addMessageSpy).toHaveBeenCalled();
    expect(observedContexts.every((entry) => entry.ctx?.tenantId === String(team.tenantId))).toBe(true);
  });
  it('T-WSW-ACCESS4: orchestrator.handleSessionRemoved 在真实团队系统上下文还原下对存量 null 实例锁内条件 fail（非 instance_deleted）', async () => {
    const sessionId = oid();
    await seedLegacyInstance({
      userId: team.userId,
      tenantId: team.tenantId,
      controllerId: team.controllerId,
      sessionId,
    });
    const instance = await WorkflowInstance.findOne({}).lean();
    const instanceId = String(instance!._id);
    const original = workflowEngine.transitionFenced.bind(workflowEngine);
    const fenceSpy = vi
      .spyOn(workflowEngine, 'transitionFenced')
      .mockImplementation(async (...args: any[]) => {
        observedContexts.push({ stage: 'orchestrator-transitionFenced', ctx: getWorkspaceContext() });
        return await (original as any)(...args);
      });

    await workflowOrchestrator.handleSessionRemoved(String(sessionId));

    expect(fenceSpy).toHaveBeenCalledWith(
      instanceId,
      'n1',
      'fail',
      expect.objectContaining({
        expectedEpoch: 0,
        expectedSessionId: String(sessionId),
        source: 'SESSION_START_FAILED',
      }),
    );
    expect(observedContexts.find((entry) => entry.stage === 'orchestrator-transitionFenced')?.ctx).toMatchObject({
      id: String(team.globalWs),
      tenantId: String(team.tenantId),
    });
    const raw = await rawNode(instanceId);
    expect(raw!.node.status).toBe('FAILED');
    expect(raw!.node.failInfo?.source).toBe('SESSION_START_FAILED');
    expect(Number(raw!.node.executionEpoch)).toBe(1);
    expect(todoSpy).not.toHaveBeenCalled();
  });

});
