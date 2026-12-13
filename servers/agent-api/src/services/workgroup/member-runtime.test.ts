import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Session } from '../../models/session.js';
import { AcpMessage } from '../../models/acp-message.js';
import {
  MEMBER_RUNTIME_MAX_IDLE_ACTIONS,
  applyMemberRuntime,
  loadMemberRuntime,
  withRuntime,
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
      applyMemberRuntime({ kind: 'MEMBER', sessionId: running }, runtime, 0, null),
    ).toMatchObject({ sessionStatus: 'running', idleStalled: false });
    expect(
      applyMemberRuntime({ kind: 'HUMAN', sessionId: null }, runtime, 0, null),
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
      applyMemberRuntime({ kind: 'MEMBER', sessionId }, runtime, MEMBER_RUNTIME_MAX_IDLE_ACTIONS, null)
        .idleStalled,
    ).toBe(true);
    expect(
      applyMemberRuntime({ kind: 'MEMBER', sessionId }, runtime, MEMBER_RUNTIME_MAX_IDLE_ACTIONS - 1, null)
        .idleStalled,
    ).toBe(false);

    await Session.updateOne({ _id: sessionId }, { $set: { status: 'running' } });
    const runningRuntime = await loadMemberRuntime([String(sessionId)]);
    expect(
      applyMemberRuntime({ kind: 'MEMBER', sessionId }, runningRuntime, MEMBER_RUNTIME_MAX_IDLE_ACTIONS, null)
        .idleStalled,
    ).toBe(false);
  });

  it('T-WGMR4: withRuntime 批量映射保留成员字段并补齐运行态', async () => {
    const sessionId = await seedSession(new mongoose.Types.ObjectId(), 'idling');
    const runtime = await loadMemberRuntime([String(sessionId)]);
    const result = withRuntime(
      [
        { slug: 'dev', kind: 'MEMBER', sessionId, idleActionCount: 2 },
        { slug: 'human', kind: 'HUMAN', sessionId: null, idleActionCount: 0 },
      ],
      runtime,
    );
    expect(result[0]).toMatchObject({
      slug: 'dev',
      sessionStatus: 'idling',
      idleStalled: true,
    });
    expect(result[1]).toMatchObject({
      slug: 'human',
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
