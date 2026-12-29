import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { getWorkspaceContext, runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';
import {
  evaluateSessionCommandFence,
  evaluateWorkflowBoundAdmission,
  loadInstanceForFence,
} from './session-command-fence.js';

let server: MongoMemoryServer;

const oid = () => new mongoose.Types.ObjectId();

function context(id: string, tenantId: string): WorkspaceContext {
  return {
    id,
    tenantId,
    type: 'normal',
    role: 'admin',
    readOnly: false,
    globalWorkspaceId: `${id}-global`,
  };
}

async function seedInstance(overrides: {
  resourceWorkspaceId?: mongoose.Types.ObjectId | null;
  tenantId?: mongoose.Types.ObjectId;
  userId?: mongoose.Types.ObjectId;
  node?: Record<string, unknown>;
}) {
  const userId = overrides.userId ?? oid();
  const tenantId = overrides.tenantId ?? userId;
  const controllerId = oid();
  const resourceWorkspaceId =
    overrides.resourceWorkspaceId === undefined ? oid() : overrides.resourceWorkspaceId;
  const instance = await WorkflowInstance.create({
    userId,
    tenantId,
    controllerId,
    workingDirectoryId: oid(),
    workspaceId: oid(),
    resourceWorkspaceId,
    name: `fence-plugin-${Date.now().toString(36)}`,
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
        sessionId: oid(),
        executionEpoch: 3,
        retryPhase: 'RECONNECTING',
        ...(overrides.node ?? {}),
      },
    ],
  });
  return { instance, userId, tenantId, resourceWorkspaceId, controllerId };
}

describe('session-command-fence 真实 Mongoose 模型 + 插件集成', () => {
  beforeAll(async () => {
    server = await MongoMemoryServer.create({ instance: { args: ['--wiredTigerCacheSizeGB', '0.25'] } });
    await mongoose.connect(server.getUri('session-command-fence-plugin-test'));
  }, 60_000);

  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  beforeEach(async () => {
    await mongoose.connection.db!.collection('workflowinstances').deleteMany({});
  });

  it('T-SCF-P1: loadInstanceForFence 用 runWithWorkspace(undefined) 读取，不受调用方工作区过滤；普通请求查询保持工作区隔离', async () => {
    const wsA = oid();
    const tenantA = oid();
    const userA = oid();
    const sessionId = oid();
    const { instance } = await seedInstance({
      resourceWorkspaceId: wsA,
      tenantId: tenantA,
      userId: userA,
      node: { sessionId, executionEpoch: 3, retryPhase: 'RECONNECTING' },
    });
    const ctxA = context(String(wsA), String(tenantA));
    const ctxB = context(String(oid()), String(tenantA));

    // 普通请求（工作区 B）不能跨工作区读取 A 的实例
    const crossRead = await runWithWorkspace(ctxB, async () => {
      expect(getWorkspaceContext()?.id).toBe(ctxB.id);
      return WorkflowInstance.findById(instance._id).lean();
    });
    expect(crossRead).toBeNull();

    // 普通请求（工作区 A）正常可见
    const ownRead = await runWithWorkspace(ctxA, async () => WorkflowInstance.findById(instance._id).lean());
    expect(ownRead).toBeTruthy();

    // 围栏内部受控读取：在请求工作区 B 调用仍能按 _id 读取，且不改变调用方上下文
    let contextSeenDuringRead: WorkspaceContext | undefined;
    const doc = await runWithWorkspace(ctxB, async () => {
      const result = await loadInstanceForFence(String(instance._id));
      contextSeenDuringRead = getWorkspaceContext();
      return result;
    });
    expect(doc).toBeTruthy();
    expect(contextSeenDuringRead?.id).toBe(ctxB.id);
    expect(getWorkspaceContext()).toBeUndefined();
  });

  it('T-SCF-P2: 缺 resourceWorkspaceId 存量实例：围栏受控读取可用，普通请求工作区查询不可见（不获得跨工作区访问）', async () => {
    const tenant = oid();
    const user = oid();
    const legacySession = oid();
    const { instance } = await seedInstance({
      resourceWorkspaceId: null,
      tenantId: tenant,
      userId: user,
      node: { sessionId: legacySession, executionEpoch: 4, retryPhase: 'RECONNECTING', status: 'RUNNING' },
    });
    const requestCtx = context(String(oid()), String(tenant));
    const legacyDoc = await runWithWorkspace(requestCtx, async () => {
      const normalRead = await WorkflowInstance.findById(instance._id).lean();
      expect(normalRead).toBeNull();
      return loadInstanceForFence(String(instance._id));
    });
    expect(String(legacyDoc?.nodes[0].sessionId)).toBe(String(legacySession));

    const admission = await runWithWorkspace(requestCtx, () =>
      evaluateWorkflowBoundAdmission(String(instance._id), 'n1', String(legacySession)),
    );
    expect(admission).toEqual({ allowed: true });
  });

  it('T-SCF-P3: active-retry / retire / workflow-bound 准入基于真实持久化节点（epoch/session/status/phase/旧会话）', async () => {
    const userId = oid();
    const tenantId = userId;
    const ws = oid();
    const oldSession = oid();
    const newSession = oid();
    const { instance } = await seedInstance({
      resourceWorkspaceId: ws,
      tenantId,
      userId,
      node: { sessionId: oldSession, executionEpoch: 5, retryPhase: 'RECONNECTING', status: 'RUNNING' },
    });
    const id = String(instance._id);
    const ctx = context(String(ws), String(tenantId));

    const activeOk = await evaluateSessionCommandFence({
      fence: {
        mode: 'active-retry',
        instanceId: id,
        nodeId: 'n1',
        sessionId: String(oldSession),
        executionEpoch: 5,
        requireRetryPhase: 'RECONNECTING',
      },
      action: 'resume',
    });
    expect(activeOk.allowed).toBe(true);

    const activeStale = await evaluateSessionCommandFence({
      fence: {
        mode: 'active-retry',
        instanceId: id,
        nodeId: 'n1',
        sessionId: String(oldSession),
        executionEpoch: 4,
        requireRetryPhase: 'RECONNECTING',
      },
      action: 'resume',
    });
    expect(activeStale).toMatchObject({ allowed: false, reason: 'epoch_mismatch' });

    const retireOk = await evaluateSessionCommandFence({
      fence: {
        mode: 'retire',
        instanceId: id,
        nodeId: 'n1',
        oldSessionId: String(oldSession),
        expectedEpoch: 5,
      },
      action: 'close',
    });
    expect(retireOk.allowed).toBe(true);

    // 模拟阶段一已解绑旧 sessionId（仍停留在旧 epoch 的预保存 hook / 或已推进新 epoch）
    await WorkflowInstance.updateOne(
      { _id: instance._id },
      { $set: { 'nodes.0.status': 'REWORK', 'nodes.0.sessionId': null, 'nodes.0.executionEpoch': 6 } },
    );
    const retireAfterUnbind = await evaluateSessionCommandFence({
      fence: {
        mode: 'retire',
        instanceId: id,
        nodeId: 'n1',
        oldSessionId: String(oldSession),
        expectedEpoch: 6,
      },
      action: 'close',
    });
    expect(retireAfterUnbind.allowed).toBe(true);

    // 新会话绑定后，旧会话普通 workflow-bound resume/addMessage 被拒绝，新会话任意状态放行
    await WorkflowInstance.updateOne(
      { _id: instance._id },
      { $set: { 'nodes.0.status': 'DONE', 'nodes.0.sessionId': newSession } },
    );
    const oldDenied = await runWithWorkspace(ctx, () =>
      evaluateWorkflowBoundAdmission(id, 'n1', String(oldSession)),
    );
    expect(oldDenied).toMatchObject({ allowed: false, reason: 'session_changed' });
    const newAllowed = await runWithWorkspace(ctx, () =>
      evaluateWorkflowBoundAdmission(id, 'n1', String(newSession)),
    );
    expect(newAllowed).toEqual({ allowed: true });
  });
});
