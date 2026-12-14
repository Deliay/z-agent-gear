import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Session } from '../../models/session.js';
import { AcpMessage } from '../../models/acp-message.js';
import {
  MEMBER_RUNTIME_MAX_IDLE_ACTIONS,
  applyMemberRuntime,
  loadMemberRuntime,
} from './member-runtime.js';

let server: MongoMemoryServer;

const USER_ID = new mongoose.Types.ObjectId();
const TENANT_ID = new mongoose.Types.ObjectId();
const CONTROLLER_ID = new mongoose.Types.ObjectId();

async function seedSession(
  sessionId: mongoose.Types.ObjectId,
  status: string,
): Promise<mongoose.Types.ObjectId> {
  await Session.create({
    _id: sessionId,
    userId: USER_ID,
    tenantId: TENANT_ID,
    controllerId: CONTROLLER_ID,
    controllerName: 'ctrl',
    acpServerType: 'opencode',
    status: status as never,
  });
  return sessionId;
}

async function seedMessage(sessionId: mongoose.Types.ObjectId, createdAt: Date): Promise<void> {
  await AcpMessage.collection.insertOne({
    sessionId,
    direction: 'input',
    type: 'text',
    content: 'hi',
    createdAt,
    updatedAt: createdAt,
  });
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-member-runtime-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  await Promise.all([Session.deleteMany({}), AcpMessage.deleteMany({})]);
});

describe('member runtime 读模型（T-WGMR1~5）', () => {
  it('T-WGMR1: 批量装配会话状态；会话行缺失为 null，HUMAN 不参与查询', async () => {
    const running = await seedSession(new mongoose.Types.ObjectId(), 'running');
    const idling = await seedSession(new mongoose.Types.ObjectId(), 'idling');
    const missing = new mongoose.Types.ObjectId().toString();

    const runtime = await loadMemberRuntime([
      String(running),
      String(idling),
      missing,
    ]);
    expect(runtime.get(String(running))?.sessionStatus).toBe('running');
    expect(runtime.get(String(idling))?.sessionStatus).toBe('idling');
    expect(runtime.get(missing)?.sessionStatus).toBeNull();

    expect(
      applyMemberRuntime({ kind: 'MEMBER', sessionId: running }, runtime, 0),
    ).toMatchObject({ sessionStatus: 'running', idleStalled: false });
    expect(
      applyMemberRuntime({ kind: 'HUMAN', sessionId: null }, runtime, 0),
    ).toEqual({ sessionStatus: null, lastSessionActivityAt: null, idleStalled: false });
  });

  it('T-WGMR2: lastSessionActivityAt 取该会话最新消息时间（MAX createdAt）', async () => {
    const sessionId = await seedSession(new mongoose.Types.ObjectId(), 'idling');
    await seedMessage(sessionId, new Date('2026-12-12T07:00:00.000Z'));
    await seedMessage(sessionId, new Date('2026-12-12T08:00:00.000Z'));
    await seedMessage(sessionId, new Date('2026-12-12T07:30:00.000Z'));

    const runtime = await loadMemberRuntime([String(sessionId)]);
    expect(runtime.get(String(sessionId))?.lastSessionActivityAt).toBe(
      '2026-12-12T08:00:00.000Z',
    );
  });

  it('T-WGMR3: idleStalled = 计数达上限 && sessionStatus=idling（派生，不落库）', async () => {
    const sessionId = await seedSession(new mongoose.Types.ObjectId(), 'idling');
    const runtime = await loadMemberRuntime([String(sessionId)]);
    expect(
      applyMemberRuntime({ kind: 'MEMBER', sessionId }, runtime, MEMBER_RUNTIME_MAX_IDLE_ACTIONS)
        .idleStalled,
    ).toBe(true);
    expect(
      applyMemberRuntime({ kind: 'MEMBER', sessionId }, runtime, MEMBER_RUNTIME_MAX_IDLE_ACTIONS - 1)
        .idleStalled,
    ).toBe(false);

    await Session.updateOne({ _id: sessionId }, { $set: { status: 'running' } });
    const runningRuntime = await loadMemberRuntime([String(sessionId)]);
    expect(
      applyMemberRuntime({ kind: 'MEMBER', sessionId }, runningRuntime, MEMBER_RUNTIME_MAX_IDLE_ACTIONS)
        .idleStalled,
    ).toBe(false);
  });

  it('T-WGMR4: 批量映射保留成员字段并补齐运行态', async () => {
    const sessionId = await seedSession(new mongoose.Types.ObjectId(), 'idling');
    const runtime = await loadMemberRuntime([String(sessionId)]);
    const dev = applyMemberRuntime({ kind: 'MEMBER', sessionId }, runtime, 2);
    expect(dev).toMatchObject({
      sessionStatus: 'idling',
      idleStalled: true,
    });
    const human = applyMemberRuntime({ kind: 'HUMAN', sessionId: null }, runtime, 0);
    expect(human).toEqual({
      sessionStatus: null,
      lastSessionActivityAt: null,
      idleStalled: false,
    });
  });

  it('T-WGMR5: 空 sessionId 数组零查询（Session/AcpMessage 均不调用）', async () => {
    const sessionFind = vi.spyOn(Session, 'find');
    const aggregate = vi.spyOn(AcpMessage, 'aggregate');
    const runtime = await loadMemberRuntime([]);
    expect(runtime.size).toBe(0);
    expect(sessionFind).not.toHaveBeenCalled();
    expect(aggregate).not.toHaveBeenCalled();
    sessionFind.mockRestore();
    aggregate.mockRestore();
  });

  it('T-WGMR5b: 批量装配固定 2 次查询（与会话数无关）', async () => {
    const first = await seedSession(new mongoose.Types.ObjectId(), 'running');
    const second = await seedSession(new mongoose.Types.ObjectId(), 'idling');
    const third = await seedSession(new mongoose.Types.ObjectId(), 'idling');
    await seedMessage(second, new Date('2026-12-12T08:00:00.000Z'));

    const sessionFind = vi.spyOn(Session, 'find');
    const aggregate = vi.spyOn(AcpMessage, 'aggregate');
    await loadMemberRuntime([String(first), String(second), String(third)]);
    expect(sessionFind).toHaveBeenCalledTimes(1);
    expect(aggregate).toHaveBeenCalledTimes(1);
    sessionFind.mockRestore();
    aggregate.mockRestore();
  });
});

describe('member runtime 模型/模式读模型（T-WGMR6~9，#762）', () => {
  it('T-WGMR6: 扩展字段随同一批 sessions 查询返回，批量查询仍固定 2 次', async () => {
    const sessionId = new mongoose.Types.ObjectId();
    await Session.create({
      _id: sessionId,
      userId: USER_ID,
      tenantId: TENANT_ID,
      controllerId: CONTROLLER_ID,
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      status: 'idling',
      currentModelId: 'mimo',
      currentModeId: 'build',
      availableModels: [{ id: 'mimo', name: 'MiMo' }, { id: 'gpt', name: 'GPT', provider: 'openai' }],
      modes: [{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan', description: '规划' }],
    });

    const sessionFind = vi.spyOn(Session, 'find');
    const aggregate = vi.spyOn(AcpMessage, 'aggregate');
    const runtime = await loadMemberRuntime([String(sessionId)]);
    expect(sessionFind).toHaveBeenCalledTimes(1);
    expect(aggregate).toHaveBeenCalledTimes(1);

    expect(runtime.get(String(sessionId))).toMatchObject({
      sessionStatus: 'idling',
      hasSession: true,
      currentModelId: 'mimo',
      currentModeId: 'build',
      acpServerType: 'opencode',
      availableModels: [
        { id: 'mimo', name: 'MiMo' },
        { id: 'gpt', name: 'GPT', provider: 'openai' },
      ],
      modes: [
        { id: 'build', name: 'Build' },
        { id: 'plan', name: 'Plan', description: '规划' },
      ],
    });
    sessionFind.mockRestore();
    aggregate.mockRestore();
  });

  it('T-WGMR7: 会话行缺失 → hasSession=false 且模型/模式字段为 null', async () => {
    const missing = new mongoose.Types.ObjectId().toString();
    const runtime = await loadMemberRuntime([missing]);
    const snapshot = runtime.get(missing);
    expect(snapshot).toMatchObject({
      sessionStatus: null,
      hasSession: false,
      currentModelId: null,
      currentModeId: null,
      availableModels: null,
      modes: null,
      acpServerType: null,
    });
  });

  it('T-WGMR8: 会话存在但协商清单为空 → 空数组（不是 null）', async () => {
    const sessionId = await seedSession(new mongoose.Types.ObjectId(), 'idling');
    await Session.updateOne(
      { _id: sessionId },
      { $set: { availableModels: [], modes: [], currentModelId: null, currentModeId: null } },
    );
    const runtime = await loadMemberRuntime([String(sessionId)]);
    expect(runtime.get(String(sessionId))).toMatchObject({
      hasSession: true,
      availableModels: [],
      modes: [],
    });
  });

  it('T-WGMR9: acpServerType 取会话事实（供服务层回退到成员快照/组默认）', async () => {
    const sessionId = await seedSession(new mongoose.Types.ObjectId(), 'idling');
    await Session.updateOne({ _id: sessionId }, { $set: { acpServerType: 'kimi_code' } });
    const runtime = await loadMemberRuntime([String(sessionId)]);
    expect(runtime.get(String(sessionId))?.acpServerType).toBe('kimi_code');
  });
});
