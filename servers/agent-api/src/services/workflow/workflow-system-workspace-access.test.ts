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
import { nodeSessionGate } from './node-session-gate.js';
import { callWorkflowTool } from './tool-handlers.js';
import { workflowConcurrencyScheduler } from './workflow-concurrency-scheduler.js';
import { McpServer } from '../../models/mcp-server.js';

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
    workflowEngine.clearHooks();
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

  it('T-WSW-ACCESS5: 引擎普通转移（rework/resume）全程持节点闸门 → 并发自动重试 schedule 等待且 epoch/session 失配安全 skipped，人工操作不因 retire fence 失败，旧会话零操作', async () => {
    vi.spyOn(workflowConcurrencyScheduler, 'gateControlledActivation').mockResolvedValue({
      outcome: 'INHERIT',
    } as never);
    for (const item of [
      { event: 'rework' as const, fromStatus: 'RUNNING', hookKey: 'onNodeRework' as const },
      { event: 'resume' as const, fromStatus: 'REJECT', hookKey: 'onNodeResume' as const },
    ]) {
      const sessionId = oid();
      const seeded = await seedLegacyInstance({
        userId: team.userId,
        tenantId: team.tenantId,
        controllerId: team.controllerId,
        sessionId,
        overrides: { 'nodes.0.status': item.fromStatus, 'nodes.0.executionEpoch': 0, 'nodes.0.retryPhase': null },
      });
      const instanceId = String(seeded._id);
      let releaseHook!: () => void;
      const hookGate = new Promise<void>((resolve) => {
        releaseHook = resolve;
      });
      let enteredResolve!: () => void;
      const hookEntered = new Promise<void>((resolve) => {
        enteredResolve = resolve;
      });
      let retireAllowed = false;
      workflowEngine.clearHooks();
      const hook = async (_inst: any, _node: any) => {
        const rawDuringHook = await rawNode(instanceId);
        // 引擎持闸门期间，并发自动重试无法推进 DB epoch
        expect(Number(rawDuringHook!.node.executionEpoch)).toBe(0);
        expect(rawDuringHook!.node.retryPhase).toBeNull();
        const decision = await evaluateSessionCommandFence({
          fence: {
            mode: 'retire',
            instanceId,
            nodeId: 'n1',
            oldSessionId: String(sessionId),
            expectedEpoch: 0,
          },
          action: 'close',
        });
        retireAllowed = decision.allowed;
        expect(decision.allowed).toBe(true);
        enteredResolve();
        await hookGate;
      };
      workflowEngine.registerHooks({ [item.hookKey]: hook } as never);

      const transitionPromise = workflowEngine.transition(
        instanceId,
        'n1',
        item.event,
        item.event === 'rework' ? { reason: '并发验证' } : {},
      );
      await hookEntered;
      // 在引擎 hook 阻塞期间，另一个异步上下文发起自动重试排期（期望旧 epoch 0）
      const scheduledPromise = scheduleInterruptionRetry({
        instanceId,
        nodeId: 'n1',
        sessionId: String(sessionId),
        trigger: 'ENDED',
        executionEpoch: 0,
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const rawWhileBlocked = await rawNode(instanceId);
      expect(Number(rawWhileBlocked!.node.executionEpoch)).toBe(0);
      expect(rawWhileBlocked!.node.retryPhase).toBeNull();
      expect(rawWhileBlocked!.node.retryCount).toBe(0);
      releaseHook();
      await transitionPromise;
      const scheduled = await scheduledPromise;

      expect(retireAllowed).toBe(true);
      expect(scheduled).toEqual({ status: 'skipped' });
      const after = await rawNode(instanceId);
      expect(after!.node.status).toBe(item.event === 'rework' ? 'REWORK' : 'RUNNING');
      expect(Number(after!.node.executionEpoch)).toBe(1);
      expect(after!.node.retryPhase).toBeNull();
      expect(after!.node.retryCount).toBe(0);
      expect(String(after!.node.sessionId)).toBe(String(sessionId));
      // 自动重试被闸门序列化后因 epoch 失配安全退出：无旧会话 close/resume/addMessage 操作
      expect(closeSpy).not.toHaveBeenCalled();
      expect(resumeSpy).not.toHaveBeenCalled();
      expect(addMessageSpy).not.toHaveBeenCalled();
      expect(todoSpy).not.toHaveBeenCalled();
    }
  });

  it('T-WSW-ACCESS6: 自动重试 claim 先入闸门推进 epoch 时，transitionFenced(fail/retryExhausted) applied:false 零写且不误建待办；execute claim/clear 均受闸门互斥', async () => {
    controlledSpy.mockReturnValue(true);
    for (const item of [
      { event: 'fail' as const },
      { event: 'retryExhausted' as const },
    ]) {
      const sessionId = oid();
      const seeded = await seedLegacyInstance({
        userId: team.userId,
        tenantId: team.tenantId,
        controllerId: team.controllerId,
        sessionId,
        overrides: {
          'nodes.0.status': 'RUNNING',
          'nodes.0.executionEpoch': 0,
          'nodes.0.retryCount': 1,
          'nodes.0.retryPhase': 'SCHEDULED',
          'nodes.0.retryTrigger': 'ENDED',
          'nodes.0.retryDeadlineAt': null,
          'nodes.0.nextRetryAt': new Date(Date.now() - 1_000),
        },
      });
      const instanceId = String(seeded._id);
      let releaseHolder!: () => void;
      const holderGate = new Promise<void>((resolve) => {
        releaseHolder = resolve;
      });
      const holder = nodeSessionGate.runExclusive(instanceId, 'n1', async () => {
        await holderGate;
      });
      await vi.waitFor(() => expect(nodeSessionGate.isHeld(instanceId, 'n1')).toBe(true));

      // FIFO：holder → execute claim（推进 epoch 0→1）→ transitionFenced/retryExhausted（期望 epoch0 失配）→ cancel 清理
      const executePromise = executeScheduledRetry(instanceId, 'n1', {
        executionEpoch: 0,
        sessionId: String(sessionId),
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      const fencedPromise = item.event === 'fail'
        ? workflowEngine.transitionFenced(instanceId, 'n1', 'fail', {
            reason: 'removed',
            source: 'SESSION_START_FAILED',
            expectedEpoch: 0,
            expectedSessionId: String(sessionId),
          })
        : exhaustInterruptionRetry({
            instanceId,
            nodeId: 'n1',
            sessionId: String(sessionId),
            retryCount: 10,
            executionEpoch: 0,
          });
      await new Promise((resolve) => setTimeout(resolve, 50));
      releaseHolder();
      await holder;
      const [fenced, _executed] = await Promise.all([fencedPromise, executePromise]);

      if (item.event === 'fail') {
        expect(fenced).toEqual({ applied: false, reason: 'epoch_mismatch' });
      } else {
        expect(fenced).toEqual({ applied: false });
      }
      expect(todoSpy).not.toHaveBeenCalled();
      const after = await rawNode(instanceId);
      // 不得误写 FAILED/RETRY_FAILED；claim 推进 epoch → cancel 清理调度并再推进，节点仍 RUNNING
      expect(after!.node.status).toBe('RUNNING');
      expect(after!.node.failInfo ?? null).toBeNull();
      expect(after!.node.retryPhase).toBeNull();
      expect(after!.node.retryCount).toBe(0);
      expect(Number(after!.node.executionEpoch)).toBe(2);
      // execute 的 close/resume/addMessage 未发生（controlledStop abort）
      expect(closeSpy).not.toHaveBeenCalled();
      expect(resumeSpy).not.toHaveBeenCalled();
      expect(addMessageSpy).not.toHaveBeenCalled();
    }
  });

  it('T-WSW-ACCESS7: removeBlackboardKey 字段级围栏保存不覆盖读取后并发推进的 nodes epoch/retry 字段', async () => {
    const sessionId = oid();
    const seeded = await seedLegacyInstance({
      userId: team.userId,
      tenantId: team.tenantId,
      controllerId: team.controllerId,
      sessionId,
      overrides: {
        'nodes.0.status': 'RUNNING',
        'nodes.0.executionEpoch': 0,
        blackboard: { 'bb-key': 'bb-value' },
        blackboardTrash: {},
        blackboardUpdatedAt: {},
      },
    });
    const instanceId = String(seeded._id);
    const originalFindById = WorkflowInstance.findById.bind(WorkflowInstance);
    let findCall = 0;
    const findSpy = vi.spyOn(WorkflowInstance, 'findById').mockImplementation(((id: any) => {
      findCall += 1;
      const query = originalFindById(id) as any;
      if (findCall <= 1) return query;
      // 第二次读取（withInstanceLock 内 fresh）完成后、字段级保存前，模拟自动重试把 nodes 推进到新状态；
      // 返回的文档仍是旧快照，若整文档 save/写 nodes 会覆盖新字段
      return {
        then(resolve: any, reject: any) {
          query.then(async (doc: any) => {
            await mongoose.connection.db!.collection('workflowinstances').updateOne(
              { _id: seeded._id },
              {
                $set: {
                  'nodes.0.executionEpoch': 17,
                  'nodes.0.retryCount': 5,
                  'nodes.0.retryPhase': 'RECONNECTING',
                  'nodes.0.nextRetryAt': new Date(Date.now() + 60_000),
                },
              },
            );
            resolve(doc);
          }, reject);
        },
      };
    }) as never);

    await expect(
      callWorkflowTool(
        { instanceId, nodeId: 'n1', userId: String(team.userId) },
        'removeBlackboardKey',
        { key: 'bb-key' },
      ),
    ).resolves.toEqual({ removed: true, key: 'bb-key' });
    findSpy.mockRestore();

    const after = await rawNode(instanceId);
    expect(Number(after!.node.executionEpoch)).toBe(17);
    expect(after!.node.retryCount).toBe(5);
    expect(after!.node.retryPhase).toBe('RECONNECTING');
    expect(after!.node.nextRetryAt).toBeInstanceOf(Date);
    expect(after!.raw.blackboard?.['bb-key']).toBeUndefined();
    expect(after!.raw.blackboardTrash?.['bb-key'] ?? after!.raw.blackboardTrash?.get?.('bb-key')).toBe('bb-value');
  });

  it('T-WSW-ACCESS8 (A25/A31): completeRework 级联下游 REJECT AI resume NEW_SESSION 预保存 hook 期间受控 ended/cancel 零写不推进 epoch；saveMidway 一次成功且级联节点全程持闸门', async () => {
    const oldSessionId = oid();
    const newSessionId = oid();
    const seeded = await WorkflowInstance.create({
      userId: team.userId,
      tenantId: team.tenantId,
      controllerId: team.controllerId,
      workingDirectoryId: oid(),
      workspaceId: oid(),
      resourceWorkspaceId: null,
      name: `a25-a31-${Date.now().toString(36)}`,
      nodes: [
        {
          nodeId: 'n1',
          nodeKey: 'up',
          type: 'HUMAN',
          name: '上游',
          stage: '阶段一',
          status: 'REWORK',
          dependsOn: [],
          reworkCount: 1,
          executionEpoch: 0,
          retryCount: 0,
          retryPhase: null,
          nextRetryAt: null,
          retryDeadlineAt: null,
          retryTrigger: null,
        },
        {
          nodeId: 'n2',
          nodeKey: 'down',
          type: 'AI',
          name: '下游',
          stage: '阶段二',
          status: 'REJECT',
          dependsOn: ['n1'],
          reworkCount: 0,
          sessionId: oldSessionId,
          executionEpoch: 2,
          retryCount: 0,
          retryPhase: null,
          nextRetryAt: null,
          retryDeadlineAt: null,
          retryTrigger: null,
          prompts: ['继续执行'],
          artifactTitles: ['结果'],
          requiresWorktree: false,
          agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
        },
      ],
    });
    const instanceId = String(seeded._id);

    vi.spyOn(workflowConcurrencyScheduler, 'gateControlledActivation').mockResolvedValue({
      outcome: 'INHERIT',
    } as never);
    vi.spyOn(McpServer, 'findOneAndUpdate').mockResolvedValue({ _id: oid() } as never);
    const createSpy = vi.spyOn(sessionService, 'create').mockResolvedValue({ id: String(newSessionId) } as never);
    const updateSpy = vi.spyOn(WorkflowInstance, 'updateOne');
    controlledSpy.mockReturnValue(true);

    let releaseResumeClose!: () => void;
    const resumeCloseRelease = new Promise<void>((resolve) => {
      releaseResumeClose = resolve;
    });
    let resumeClosePausedResolve!: () => void;
    const resumeClosePaused = new Promise<void>((resolve) => {
      resumeClosePausedResolve = resolve;
    });
    const closeCalls: Array<{ sessionId: string; options: any }> = [];
    closeSpy.mockImplementation(async (...args: any[]) => {
      observedContexts.push({ stage: 'close', ctx: getWorkspaceContext() });
      const options = args[2] as any;
      closeCalls.push({ sessionId: String(args[0]), options });
      if (options?.fence) {
        const decision = await evaluateSessionCommandFence({ fence: options.fence, action: 'close' });
        expect(decision.allowed).toBe(true);
      }
      if (options?.reason === 'workflow_node_resume') {
        resumeClosePausedResolve();
        await resumeCloseRelease;
      }
      return true;
    });
    const addMessageCalls: unknown[][] = [];
    addMessageSpy.mockImplementation(async (...args: any[]) => {
      observedContexts.push({ stage: 'addMessage', ctx: getWorkspaceContext() });
      addMessageCalls.push(args);
      return { id: 'msg-1' } as never;
    });

    let onNodeResumeCalls = 0;
    const orphanSpy = vi.fn();
    workflowEngine.clearHooks();
    workflowEngine.registerHooks({
      onNodeResume: async (onInstance: any, node: any) => {
        onNodeResumeCalls += 1;
        await workflowOrchestrator.resumeNodeSession(onInstance, node);
      },
      onNodeSessionOrphaned: orphanSpy as never,
      onNodeDone: async () => undefined,
    });

    const transitionPromise = workflowEngine.transition(instanceId, 'n1', 'completeRework', {
      artifacts: [{ title: '结果', value: 'done' }],
    });
    await resumeClosePaused;

    // 级联目标 n1 + 下游 n2 闸门均在整段转移期间持有
    expect(nodeSessionGate.isHeld(instanceId, 'n1')).toBe(true);
    expect(nodeSessionGate.isHeld(instanceId, 'n2')).toBe(true);
    const dbDuringHook = await rawNode(instanceId, 'n2');
    expect(dbDuringHook!.node.status).toBe('REJECT');
    expect(Number(dbDuringHook!.node.executionEpoch)).toBe(2);

    // 旧会话受控 ended（controller 事件）在预保存 hook 期间到达：节点非活动重试 → 零写、不推进 epoch
    await workflowOrchestrator.handleSessionEnded(String(oldSessionId));
    // 并发的自动重试排期 / 取消：必须等待级联节点闸门（引擎落库完成后才执行），期间零写
    let scheduleSettled = false;
    let cancelSettled = false;
    const schedulePromise = scheduleInterruptionRetry({
      instanceId,
      nodeId: 'n2',
      sessionId: String(oldSessionId),
      trigger: 'ENDED',
      executionEpoch: 2,
    });
    void schedulePromise.then(() => {
      scheduleSettled = true;
    });
    const cancelPromise = cancelInterruptionRetry({
      instanceId,
      nodeId: 'n2',
      sessionId: String(oldSessionId),
      executionEpoch: 2,
    });
    void cancelPromise.then(() => {
      cancelSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scheduleSettled).toBe(false);
    expect(cancelSettled).toBe(false);
    const stillLocked = await rawNode(instanceId, 'n2');
    expect(stillLocked!.node.status).toBe('REJECT');
    expect(stillLocked!.node.retryPhase).toBeNull();
    expect(Number(stillLocked!.node.executionEpoch)).toBe(2);

    releaseResumeClose();
    const [resultNode] = await Promise.all([transitionPromise, schedulePromise, cancelPromise]);
    const scheduled = await schedulePromise;
    expect(resultNode.status).toBe('DONE');
    expect(scheduled).toEqual({ status: 'skipped' });
    expect(scheduleSettled).toBe(true);
    expect(cancelSettled).toBe(true);

    expect(onNodeResumeCalls).toBe(1);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(addMessageCalls).toHaveLength(1);
    expect(orphanSpy).not.toHaveBeenCalled();
    expect(closeCalls.filter((call) => call.options?.reason === 'workflow_transition_rolled_back')).toHaveLength(0);
    expect(closeCalls.filter((call) => call.options?.reason === 'workflow_node_resume')).toHaveLength(1);
    // 中间条件保存一次成功（复用预保存 hook 创建的新会话，无整段重放/第二次 acp:start）；
    // cancel 守卫的零写 CAS 不计入字段级保存（无 arrayFilters）
    const fencedSaveCalls = updateSpy.mock.calls.filter(([, , options]) =>
      Array.isArray((options as any)?.arrayFilters),
    );
    expect(fencedSaveCalls).toHaveLength(1);
    const finalNode = await rawNode(instanceId, 'n2');
    expect(finalNode!.node.status).toBe('RUNNING');
    expect(String(finalNode!.node.sessionId)).toBe(String(newSessionId));
    expect(Number(finalNode!.node.executionEpoch)).toBe(3);
    expect(finalNode!.node.retryPhase).toBeNull();
    expect(finalNode!.node.retryCount).toBe(0);
    const finalUpstream = await rawNode(instanceId, 'n1');
    expect(finalUpstream!.node.status).toBe('DONE');
    expect(Number(finalUpstream!.node.executionEpoch)).toBe(1);
    expect(nodeSessionGate.isHeld(instanceId, 'n1')).toBe(false);
    expect(nodeSessionGate.isHeld(instanceId, 'n2')).toBe(false);
  });

});
