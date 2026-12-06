/**
 * API-SXPP1~5：多计划独立存储（SessionPlan）与实时增量。
 *
 * 计划不入消息流（acpmessages 不新增 plan 文档）；刷新经 GraphQL `Session.plans` 直读；
 * SSE `plan:changed` / `plan:removed` 原位替换/幂等收敛；Redis `session:plan` 为消费源。
 *
 * 环境：Aspire 编排（API_URL / CONTROLLER_API_URL / INTERNAL_API_TOKEN / MONGODB_URI / REDIS_URL）。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Socket as ClientSocket } from 'socket.io-client';
import mongoose from 'mongoose';
import {
  collectSseEventsUntil,
  connectDb,
  createFreshController,
  createFrontUser,
  createStartedSession,
  findMessages,
  findPlans,
  getMessages,
  getSession,
  sessionStreamUrl,
  waitUntil,
  watchRedis,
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

describe('API-SXPP 多计划（sessionplans 独立存储）', () => {
  // 核心用例（spec §5.4）：不允许 skip，缺 MONGODB_URI 时由 connectDb 显式失败。
  it('API-SXPP1: plan_update 多计划 upsert + 截断 + 唯一键 + 不入消息流 + Redis plan:upsert', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const watcher = await watchRedis('session:plan');

    try {
      const longEntry = { content: 'x'.repeat(600), priority: 'high', status: 'pending' };
      const entries120 = [
        longEntry,
        ...Array.from({ length: 119 }, (_, i) => ({
          content: `entry-${i}`,
          priority: 'medium',
          status: 'pending',
        })),
      ];
      sendUpdate(sessionId, {
        sessionUpdate: 'plan_update',
        plan: { type: 'items', planId: 'plan-a', entries: entries120 },
      });
      sendUpdate(sessionId, {
        sessionUpdate: 'plan_update',
        plan: { type: 'items', planId: 'plan-b', entries: [{ content: 'B', status: 'in_progress' }] },
      });
      sendUpdate(sessionId, {
        sessionUpdate: 'plan_update',
        plan: { type: 'markdown', planId: 'plan-c', content: 'm'.repeat(600), path: '/tmp/plan-c.md' },
      });

      const session = await waitUntil(async () => {
        const current = await getSession(token, sessionId);
        return current?.plans?.length === 3 ? current : null;
      }, 'session.plans 3 items', 15000);

      const plans = session!.plans as Array<Record<string, any>>;
      const a = plans.find((plan) => plan.planId === 'plan-a')!;
      const b = plans.find((plan) => plan.planId === 'plan-b')!;
      const c = plans.find((plan) => plan.planId === 'plan-c')!;

      // 截断：entries ≤100、entry content ≤500
      expect(a.planType).toBe('ITEMS');
      expect(a.entries).toHaveLength(100);
      expect(a.entries[0].content).toHaveLength(500);
      expect(a.entries[1].content).toBe('entry-0');
      expect(a.content).toBeNull();
      expect(a.path).toBeNull();

      expect(b).toMatchObject({
        planType: 'ITEMS',
        entries: [{ content: 'B', priority: '', status: 'in_progress' }],
      });
      // markdown 仅存 content/path
      expect(c).toMatchObject({ planType: 'MARKDOWN', content: 'm'.repeat(600), path: '/tmp/plan-c.md' });
      expect(c.entries).toEqual([]);

      // DB：恰 3 文档、{sessionId,planId} 唯一、类型小写入库
      const docs = await findPlans(sessionId);
      expect(docs).toHaveLength(3);
      const keys = docs.map((doc) => `${String(doc.sessionId)}:${doc.planId}`);
      expect(new Set(keys).size).toBe(3);
      expect(docs.map((doc) => doc.planType).sort()).toEqual(['items', 'items', 'markdown']);

      // 计划不入消息流
      const messages = await getMessages(token, sessionId);
      expect(messages.some((message) => message.type === 'plan')).toBe(false);
      expect((await findMessages(sessionId)).filter((message) => message.type === 'plan')).toHaveLength(0);

      // Redis `session:plan` 发布 plan:upsert ×3（消费源）
      for (const planId of ['plan-a', 'plan-b', 'plan-c']) {
        await watcher.waitFor(
          (event) =>
            event.type === 'plan:upsert' && event.sessionId === sessionId && event.plan?.planId === planId,
        );
      }
      await new Promise((r) => setTimeout(r, 300));
      expect(
        watcher.events.filter((event) => event.type === 'plan:upsert' && event.sessionId === sessionId),
      ).toHaveLength(3);
    } finally {
      await watcher.close();
    }
  });

  it('API-SXPP2: 同 planId 原位更新 + SSE plan:changed 全量状态 + 高频连发最终态一致', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    sendUpdate(sessionId, {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId: 'plan-a', entries: [{ content: 'old', status: 'pending' }] },
    });
    const first = await waitUntil(async () => {
      const current = await getSession(token, sessionId);
      return current?.plans?.[0]?.entries?.[0]?.content === 'old' ? current : null;
    }, 'initial plan');

    const updates = Array.from({ length: 20 }, (_, i) => ({
      content: `final-${i}`,
      status: i === 19 ? 'completed' : 'in_progress',
    }));

    const ssePromise = collectSseEventsUntil(
      sessionStreamUrl(sessionId, token),
      (events) => events.filter((event) => event.type === 'plan:changed').length >= updates.length,
      20000,
    );
    // 等 SSE 建立后再连发，覆盖「高频事件最终态」而非竞态
    await new Promise((r) => setTimeout(r, 400));
    for (const entry of updates) {
      sendUpdate(sessionId, {
        sessionUpdate: 'plan_update',
        plan: { type: 'items', planId: 'plan-a', entries: [entry] },
      });
    }

    const events = await ssePromise;
    const changed = events.filter((event) => event.type === 'plan:changed');
    expect(changed.length).toBeGreaterThanOrEqual(updates.length);
    const last = changed.at(-1)!;
    // SSE 载荷为 SessionPlan 全量状态（可原位替换）
    expect(last.data).toMatchObject({
      sessionId,
      plan: {
        planId: 'plan-a',
        planType: 'ITEMS',
        entries: [{ content: 'final-19', priority: '', status: 'completed' }],
        content: null,
        path: null,
      },
    });
    expect(last.data.plan.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const final = await waitUntil(async () => {
      const current = await getSession(token, sessionId);
      return current?.plans?.[0]?.entries?.[0]?.content === 'final-19' ? current : null;
    }, 'final plan state');
    expect(final!.plans).toHaveLength(1);
    expect(final!.plans[0].entries).toEqual([
      { content: 'final-19', priority: '', status: 'completed' },
    ]);
    // updatedAt 刷新
    expect(Date.parse(final!.plans[0].updatedAt)).toBeGreaterThanOrEqual(
      Date.parse(first!.plans[0].updatedAt),
    );

    const docs = await findPlans(sessionId);
    expect(docs).toHaveLength(1);
    expect(docs[0].entries).toMatchObject([{ content: 'final-19', status: 'completed' }]);
  });

  it('API-SXPP3: v1 plan 映射 planId=default + 刷新直读（不依赖 history/消息分页）', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    sendUpdate(sessionId, {
      sessionUpdate: 'plan',
      entries: [
        { content: 'legacy-plan', priority: 'high', status: 'in_progress' },
        { content: 'legacy-done', status: 'completed' },
      ],
    });

    // 仅调用 Session.plans 直读（未调用 sessionMessages/history）
    const session = await waitUntil(async () => {
      const current = await getSession(token, sessionId);
      return current?.plans?.length ? current : null;
    }, 'v1 default plan');
    expect(session!.plans).toHaveLength(1);
    expect(session!.plans[0]).toMatchObject({
      planId: 'default',
      planType: 'ITEMS',
      content: null,
      path: null,
      entries: [
        { content: 'legacy-plan', priority: 'high', status: 'in_progress' },
        { content: 'legacy-done', priority: '', status: 'completed' },
      ],
    });

    const docs = await findPlans(sessionId);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ planId: 'default', planType: 'items' });
    // v1 plan 也不进入消息流
    expect((await findMessages(sessionId)).filter((message) => message.type === 'plan')).toHaveLength(0);
  });

  it('API-SXPP4: plan_removed 收敛 + SSE plan:removed + 重复/未知 planId 零副作用', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const watcher = await watchRedis('session:plan');

    try {
      sendUpdate(sessionId, {
        sessionUpdate: 'plan_update',
        plan: { type: 'items', planId: 'plan-a', entries: [{ content: 'x', status: 'pending' }] },
      });
      await watcher.waitFor(
        (event) => event.type === 'plan:upsert' && event.sessionId === sessionId && event.plan?.planId === 'plan-a',
      );

      const ssePromise = collectSseEventsUntil(
        sessionStreamUrl(sessionId, token),
        (events) => events.some((event) => event.type === 'plan:removed'),
        15000,
      );
      await new Promise((r) => setTimeout(r, 400));
      sendUpdate(sessionId, { sessionUpdate: 'plan_removed', planId: 'plan-a' });

      const events = await ssePromise;
      const removedEvent = events.find((event) => event.type === 'plan:removed')!;
      expect(removedEvent.data).toEqual({ sessionId, planId: 'plan-a' });
      await waitUntil(async () => {
        const current = await getSession(token, sessionId);
        return current?.plans?.length === 0 ? current : null;
      }, 'plan removed');

      // 重复移除 / 未知 planId：静默忽略（无事件、无错误、文档不变）
      sendUpdate(sessionId, { sessionUpdate: 'plan_removed', planId: 'plan-a' });
      sendUpdate(sessionId, { sessionUpdate: 'plan_removed', planId: 'ghost' });
      await new Promise((r) => setTimeout(r, 500));
      expect((await getSession(token, sessionId))!.plans).toEqual([]);
      const removeEvents = watcher.events.filter(
        (event) => event.type === 'plan:remove' && event.sessionId === sessionId,
      );
      expect(removeEvents).toHaveLength(1);
      expect(await findPlans(sessionId)).toHaveLength(0);
    } finally {
      await watcher.close();
    }
  });

  it('API-SXPP5: 历史 type=plan 文档逐字不变 + history 原样回放 + 每 planId 恰一条 (需 MONGODB_URI)', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    // F8：直写历史 plan 文档（模拟存量）
    const db = await connectDb();
    const historicalContent = {
      sessionUpdate: 'plan',
      entries: [{ content: '历史计划', priority: 'high', status: 'completed' }],
    };
    const inserted = await db.connection.db!.collection('acpmessages').insertOne({
      sessionId: new mongoose.Types.ObjectId(sessionId),
      direction: 'output',
      type: 'plan',
      content: historicalContent,
      createdAt: new Date('2025-01-01T00:00:00Z'),
      updatedAt: new Date('2025-01-01T00:00:00Z'),
    });
    const before = await db.connection.db!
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
    await waitUntil(async () => ((await findPlans(sessionId)).length === 1 ? true : null), 'plan upsert');

    const plans = await findPlans(sessionId);
    expect(plans).toHaveLength(1);
    expect(plans[0].planId).toBe('plan-a');

    // 历史文档零迁移零处理：数量与内容逐字不变
    const after = await db.connection.db!
      .collection('acpmessages')
      .findOne({ _id: inserted.insertedId });
    expect(after).toEqual(before);
    const historicalCount = await db.connection.db!
      .collection('acpmessages')
      .countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId), type: 'plan' });
    expect(historicalCount).toBe(1);

    // history 回放原样存在，但不产生 plan:changed / 不参与 Session.plans
    const events = await collectSseEventsUntil(
      sessionStreamUrl(sessionId, token),
      (items) => items.some((event) => event.type === 'history'),
      10000,
    );
    const history = events.find((event) => event.type === 'history')!.data as Array<Record<string, any>>;
    const historicalMessage = history.find((message) => message.type === 'plan');
    expect(historicalMessage).toBeDefined();
    expect(historicalMessage!.content).toEqual(historicalContent);
    expect(events.some((event) => event.type === 'plan:changed')).toBe(false);
    expect((await getSession(token, sessionId))!.plans.map((plan: any) => plan.planId)).toEqual(['plan-a']);
    expect((await findMessages(sessionId)).filter((message) => message.type === 'plan')).toHaveLength(1);
  });
});
