/**
 * API-SXPP1~5：多计划独立存储（SessionPlan）与实时增量。
 *
 * 计划不入消息流（acpmessages 不新增 plan 文档）；刷新经 GraphQL `Session.plans` 直读；
 * SSE `plan:changed` / `plan:removed` 原位替换/幂等收敛。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Socket as ClientSocket } from 'socket.io-client';
import {
  MONGODB_URI,
  collectSseEvents,
  connectDb,
  createFreshController,
  createFrontUser,
  createStartedSession,
  findMessages,
  findPlans,
  getMessages,
  getSession,
  sessionStreamUrl,
  waitFor,
  type FakeController,
} from './session-experience-support.js';

let token = '';
let controller: FakeController;

function sendUpdate(sessionId: string, update: Record<string, unknown>): void {
  controller.client.emit('acp:message', { sessionId, message: update });
}

beforeAll(async () => {
  const user = await createFrontUser();
  token = user.token;
  controller = await createFreshController(token);
  expect(token).toBeTruthy();
});

afterAll(() => {
  (controller?.client as ClientSocket | undefined)?.disconnect();
});

const itDb = MONGODB_URI ? it : it.skip;

describe('API-SXPP 多计划（sessionplans 独立存储）', () => {
  it('API-SXPP1: plan_update 多计划 upsert（items/markdown）+ GraphQL Session.plans 直读', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    sendUpdate(sessionId, {
      sessionUpdate: 'plan_update',
      plan: {
        type: 'items',
        planId: 'plan-a',
        entries: [{ content: '实现后端', priority: 'high', status: 'in_progress' }],
      },
    });
    sendUpdate(sessionId, {
      sessionUpdate: 'plan_update',
      plan: { type: 'markdown', planId: 'plan-b', content: '# Plan B', path: '/tmp/plan-b.md' },
    });

    const session = await waitFor(async () => {
      const current = await getSession(token, sessionId);
      return current?.plans?.length === 2 ? current : null;
    });

    const plans = session!.plans as Array<Record<string, any>>;
    const a = plans.find((plan) => plan.planId === 'plan-a');
    const b = plans.find((plan) => plan.planId === 'plan-b');
    expect(a).toMatchObject({
      planType: 'ITEMS',
      content: null,
      entries: [{ content: '实现后端', priority: 'high', status: 'in_progress' }],
    });
    expect(b).toMatchObject({ planType: 'MARKDOWN', content: '# Plan B', path: '/tmp/plan-b.md' });

    // 计划不走消息流：sessionMessages 不含 type=plan（新写入）
    const messages = await getMessages(token, sessionId);
    expect(messages.some((message) => message.type === 'plan')).toBe(false);
  });

  it('API-SXPP2: 同 planId 原位更新（无旧条目残留）', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    sendUpdate(sessionId, {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'plan-a', entries: [{ content: 'old', status: 'pending' }] },
    });
    sendUpdate(sessionId, {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'plan-a', entries: [{ content: 'new', status: 'completed' }] },
    });

    const session = await waitFor(async () => {
      const current = await getSession(token, sessionId);
      const entry = current?.plans?.[0]?.entries?.[0];
      return entry?.content === 'new' ? current : null;
    });
    expect((session!.plans as Array<Record<string, any>>)).toHaveLength(1);
    expect((session!.plans as Array<Record<string, any>>)[0].entries).toEqual([
      { content: 'new', priority: '', status: 'completed' },
    ]);
  });

  it('API-SXPP3: v1 plan 归一为 planId=default（与 v2 展示同形）', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    sendUpdate(sessionId, {
      sessionUpdate: 'plan',
      entries: [{ content: 'legacy-plan', status: 'in_progress' }],
    });

    const session = await waitFor(async () => {
      const current = await getSession(token, sessionId);
      return current?.plans?.length ? current : null;
    });
    expect(session!.plans[0]).toMatchObject({
      planId: 'default',
      planType: 'ITEMS',
      entries: [{ content: 'legacy-plan', status: 'in_progress' }],
    });
  });

  it('API-SXPP4: plan_removed 收敛 + 重复/未知 planId 零副作用', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    sendUpdate(sessionId, {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'plan-a', entries: [{ content: 'x', status: 'pending' }] },
    });
    await waitFor(async () => ((await getSession(token, sessionId))?.plans?.length ? true : null));

    sendUpdate(sessionId, { sessionUpdate: 'plan_removed', planId: 'plan-a' });
    const removed = await waitFor(async () => {
      const current = await getSession(token, sessionId);
      return current?.plans?.length === 0 ? current : null;
    });
    expect(removed!.plans).toEqual([]);

    // 重复移除 / 未知 planId：静默忽略（无错误、无二次副作用）
    sendUpdate(sessionId, { sessionUpdate: 'plan_removed', planId: 'plan-a' });
    sendUpdate(sessionId, { sessionUpdate: 'plan_removed', planId: 'ghost' });
    await new Promise((r) => setTimeout(r, 300));
    expect((await getSession(token, sessionId))!.plans).toEqual([]);
  });

  it('API-SXPP2b: SSE plan:changed / plan:removed 增量事件', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    const changedPromise = collectSseEvents(
      sessionStreamUrl(sessionId, token),
      (event) => event.type === 'plan:changed',
    );
    // 等 SSE 连接建立（history/status 先到）后再注入计划
    await new Promise((r) => setTimeout(r, 500));
    sendUpdate(sessionId, {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'sse-plan', entries: [{ content: 'sse', status: 'pending' }] },
    });
    const changed = await changedPromise;
    expect(changed.data).toMatchObject({
      sessionId,
      plan: { planId: 'sse-plan', planType: 'ITEMS' },
    });
  });

  itDb('API-SXPP5: 历史 type=plan 文档逐字不变 + 每 planId 恰一条 SessionPlan', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    // F8：直写历史 plan 文档（模拟存量）
    const mongoose = await connectDb();
    const historicalContent = {
      sessionUpdate: 'plan',
      entries: [{ content: '历史计划', priority: 'high', status: 'completed' }],
    };
    const inserted = await mongoose.connection.db!.collection('acpmessages').insertOne({
      sessionId: new mongoose.Types.ObjectId(sessionId),
      direction: 'output',
      type: 'plan',
      content: historicalContent,
      createdAt: new Date('2025-01-01T00:00:00Z'),
      updatedAt: new Date('2025-01-01T00:00:00Z'),
    });
    const before = await mongoose.connection.db!
      .collection('acpmessages')
      .findOne({ _id: inserted.insertedId });

    sendUpdate(sessionId, {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'plan-a', entries: [{ content: 'a', status: 'pending' }] },
    });
    sendUpdate(sessionId, {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'plan-a', entries: [{ content: 'a2', status: 'pending' }] },
    });
    await waitFor(async () => ((await findPlans(sessionId)).length === 1 ? true : null));

    const plans = await findPlans(sessionId);
    expect(plans).toHaveLength(1);
    expect(plans[0].planId).toBe('plan-a');

    // 历史文档零迁移零处理：数量与内容逐字不变
    const after = await mongoose.connection.db!
      .collection('acpmessages')
      .findOne({ _id: inserted.insertedId });
    expect(after).toEqual(before);
    const historicalCount = await mongoose.connection.db!
      .collection('acpmessages')
      .countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId), type: 'plan' });
    expect(historicalCount).toBe(1);
    // 新写入不走消息流（仅历史 1 条 plan）
    expect((await findMessages(sessionId)).filter((message) => message.type === 'plan')).toHaveLength(1);
  });
});
