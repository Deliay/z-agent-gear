/**
 * API-SXP-R1~R3：零回归。
 *
 * - R1：既有 v1 会话行为（session_info_update 标题链路）不变；
 * - R2：能力快照 23 项、顺序与 FEATURE_IDS 一致；
 * - R3：工作流 check-run 计划同步消费源迁移到 `session:plan` 后语义等价
 *   （whitelist/截断/entries 结构不变；旧 `session:message` plan 分支不再触发）。
 *
 * 注：`parseTodoEntries` 单测联跑（`T-SXPCK*`）属 `servers/agent-api` 套件，QA 节点统一执行。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Socket as ClientSocket } from 'socket.io-client';
import {
  FEATURE_IDS_23,
  collectSseEventsUntil,
  createFreshController,
  createFrontUser,
  createStartedSession,
  getMessages,
  getSession,
  gql,
  sessionStreamUrl,
  waitUntil,
  watchRedis,
  type FakeController,
} from './session-experience-support.js';

let token = '';
let controller: FakeController;

beforeAll(async () => {
  const user = await createFrontUser();
  token = user.token;
  controller = await createFreshController(token);
});

afterAll(() => {
  (controller?.client as ClientSocket | undefined)?.disconnect();
});

describe('API-SXP-R 零回归', () => {
  it('API-SXP-R1: v1 session_info_update 标题链路不变（写库 + SSE title:changed，不入消息流）', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const ssePromise = collectSseEventsUntil(
      sessionStreamUrl(sessionId, token),
      (events) => events.some((event) => event.type === 'title:changed'),
      15000,
    );
    await new Promise((r) => setTimeout(r, 400));

    controller.client.emit('acp:message', {
      sessionId,
      message: { sessionUpdate: 'session_info_update', title: '  Agent 侧标题  ' },
    });

    const events = await ssePromise;
    const titleEvent = events.find((event) => event.type === 'title:changed')!;
    expect(titleEvent.data).toEqual({ sessionId, title: 'Agent 侧标题' });
    expect((await getSession(token, sessionId))!.title).toBe('Agent 侧标题');
    // 元信息不进消息流
    expect((await getMessages(token, sessionId)).some((message) => message.type === 'plan')).toBe(false);
  });

  it('API-SXP-R2: 能力快照 23 项、顺序与 FEATURE_IDS 一致（含 fork/setTitle/systemPrompt）', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const features = (
      await gql<{ session: { features: Array<{ id: string; status: string; detail: string | null }> } }>(
        `query Session($id: ID!) { session(id: $id) { features { id status detail } } }`,
        { id: sessionId },
        token,
      )
    ).session.features;

    expect(features.map((feature) => feature.id)).toEqual(FEATURE_IDS_23);
    expect(features).toHaveLength(23);
    for (const feature of features) expect(feature.status).toBe('supported');
    expect(features.find((feature) => feature.id === 'session.fork')).toBeDefined();
    expect(features.find((feature) => feature.id === 'session.setTitle')).toBeDefined();
    expect(features.find((feature) => feature.id === 'session.systemPrompt')).toBeDefined();

    // 能力声明缺失 → unsupported（门控基线）
    const { sessionId: restrictedId } = await createStartedSession(token, controller, {
      unsupportedCapabilities: ['session.fork', 'session.setTitle', 'session.systemPrompt'],
    });
    const restricted = (
      await gql<{ session: { features: Array<{ id: string; status: string }> } }>(
        `query Session($id: ID!) { session(id: $id) { features { id status } } }`,
        { id: restrictedId },
        token,
      )
    ).session.features;
    expect(restricted.filter((feature) => feature.status === 'unsupported').map((feature) => feature.id)).toEqual([
      'session.fork',
      'session.setTitle',
      'session.systemPrompt',
    ]);
  });

  it('API-SXP-R3: check-run 消费源 `session:plan` 语义等价（白名单/截断/remove 收敛）', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const watcher = await watchRedis('session:plan');

    try {
      // v1 会话 plan（旧消费入口）→ session:plan（新消费源）
      controller.client.emit('acp:message', {
        sessionId,
        message: {
          sessionUpdate: 'plan',
          entries: [
            { content: 'c'.repeat(600), priority: 'high', status: 'in_progress' },
            ...Array.from({ length: 120 }, (_, i) => ({ content: `todo-${i}`, status: 'pending' })),
          ],
        },
      });
      const upsert = await watcher.waitFor(
        (event) => event.type === 'plan:upsert' && event.sessionId === sessionId,
      );
      const plan = upsert.plan as Record<string, any>;
      expect(plan.planId).toBe('default');
      expect(plan.entries).toHaveLength(100);
      expect(plan.entries[0].content).toHaveLength(500);
      expect(plan.entries[1].content).toBe('todo-0');
      // entries 结构可供 check-run 直接消费（content/status/priority 白名单）
      expect(Object.keys(plan.entries[0]).sort()).toEqual(['content', 'priority', 'status']);

      // 旧 `session:message` plan 分支不再触发（计划不入消息流）
      expect((await getMessages(token, sessionId)).some((message) => message.type === 'plan')).toBe(false);

      // remove 收敛
      controller.client.emit('acp:message', {
        sessionId,
        message: { sessionUpdate: 'plan_removed', planId: 'default' },
      });
      const removed = await watcher.waitFor(
        (event) => event.type === 'plan:remove' && event.sessionId === sessionId,
      );
      expect(removed.planId).toBe('default');
      await waitUntil(async () => {
        const current = await getSession(token, sessionId);
        return current?.plans?.length === 0 ? current : null;
      }, 'plan converged after remove');
    } finally {
      await watcher.close();
    }
  });
});
