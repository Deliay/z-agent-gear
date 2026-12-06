import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockSubscriber = {
  subscribe: vi.fn().mockResolvedValue(undefined),
  unsubscribe: vi.fn().mockResolvedValue(undefined),
  on: vi.fn(),
  disconnect: vi.fn(),
};
const mockRedis = { duplicate: vi.fn(() => mockSubscriber) };

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: () => mockRedis,
}));

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: { findOne: vi.fn() },
}));

vi.mock('./pr-handler-registry.js', () => ({
  prHandlerRegistry: { findByNode: vi.fn() },
}));

vi.mock('./pr-check-run-sync.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./pr-check-run-sync.js')>();
  return {
    ...actual,
    captureSnapshot: vi.fn(),
    syncTodoPanel: vi.fn(),
  };
});

import { PrCheckRunSubscriber } from './pr-check-run-subscriber.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { prHandlerRegistry } from './pr-handler-registry.js';
import { captureSnapshot, syncTodoPanel, type PrSyncSnapshot } from './pr-check-run-sync.js';

const SESSION_ID = 'sess-1';
const planPayload = (entries: unknown[]) =>
  JSON.stringify({
    type: 'plan:upsert',
    sessionId: SESSION_ID,
    plan: { planId: 'default', planType: 'items', entries },
  });

const entries = [{ content: '任务一', status: 'in_progress', priority: 'high' }];

function instance(sessionId = SESSION_ID) {
  return {
    _id: { toString: () => 'inst-1' },
    name: '需求工作流',
    nodes: [
      {
        nodeId: 'n1',
        name: '代码实现',
        status: 'RUNNING',
        stage: '实现阶段',
        sessionId: { toString: () => sessionId },
      },
    ],
  };
}

const snapshot = { handlerId: 'h1', lastCheckRunId: 1001 } as PrSyncSnapshot;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance() as never);
  vi.mocked(prHandlerRegistry.findByNode).mockResolvedValue({ _id: 'h1' } as never);
  vi.mocked(captureSnapshot).mockReturnValue(snapshot);
  vi.mocked(syncTodoPanel).mockResolvedValue(undefined);
});

describe('PrCheckRunSubscriber.handlePlanEvent', () => {
  it('非计划事件直接忽略（不查库）', async () => {
    const subscriber = new PrCheckRunSubscriber();
    await subscriber.handlePlanEvent(
      JSON.stringify({ type: 'plan:unknown', sessionId: SESSION_ID }),
    );

    expect(WorkflowInstance.findOne).not.toHaveBeenCalled();
    expect(syncTodoPanel).not.toHaveBeenCalled();
  });

  it('非法载荷丢弃（不查库）', async () => {
    const subscriber = new PrCheckRunSubscriber();
    await subscriber.handlePlanEvent('not-json');

    expect(WorkflowInstance.findOne).not.toHaveBeenCalled();
    expect(syncTodoPanel).not.toHaveBeenCalled();
  });

  it('markdown 型计划不投影 todo（零写入）', async () => {
    const subscriber = new PrCheckRunSubscriber();
    await subscriber.handlePlanEvent(
      JSON.stringify({
        type: 'plan:upsert',
        sessionId: SESSION_ID,
        plan: { planId: 'p', planType: 'markdown', content: '# plan' },
      }),
    );

    expect(WorkflowInstance.findOne).not.toHaveBeenCalled();
    expect(syncTodoPanel).not.toHaveBeenCalled();
  });

  it('plan:remove 收敛为空清单（仅作用于当前活动计划）', async () => {
    const subscriber = new PrCheckRunSubscriber();
    await subscriber.handlePlanEvent(planPayload(entries));
    vi.mocked(syncTodoPanel).mockClear();
    await subscriber.handlePlanEvent(
      JSON.stringify({ type: 'plan:remove', sessionId: SESSION_ID, planId: 'default' }),
    );

    expect(syncTodoPanel).toHaveBeenCalledWith(snapshot, []);
  });

  it('多计划：default 优先，非活动计划 upsert/remove 不干扰面板', async () => {
    const subscriber = new PrCheckRunSubscriber();
    await subscriber.handlePlanEvent(planPayload(entries));
    expect(vi.mocked(syncTodoPanel).mock.calls.length).toBe(1);

    // 非 default 计划：default 已活动时忽略，不覆盖面板
    await subscriber.handlePlanEvent(
      JSON.stringify({
        type: 'plan:upsert',
        sessionId: SESSION_ID,
        plan: {
          planId: 'plan-b',
          planType: 'items',
          updatedAt: '2026-12-06T00:00:00.000Z',
          entries: [{ content: 'other', status: 'pending' }],
        },
      }),
    );
    expect(vi.mocked(syncTodoPanel).mock.calls.length).toBe(1);

    // 移除非活动计划：面板不变
    await subscriber.handlePlanEvent(
      JSON.stringify({ type: 'plan:remove', sessionId: SESSION_ID, planId: 'plan-b' }),
    );
    expect(vi.mocked(syncTodoPanel).mock.calls.length).toBe(1);
  });

  it('多计划：无 default 时选择最近更新的非默认 items 计划', async () => {
    const subscriber = new PrCheckRunSubscriber();
    const upsert = (planId: string, updatedAt: string, content: string) =>
      JSON.stringify({
        type: 'plan:upsert',
        sessionId: SESSION_ID,
        plan: { planId, planType: 'items', updatedAt, entries: [{ content, status: 'pending' }] },
      });

    await subscriber.handlePlanEvent(upsert('plan-a', '2026-12-06T00:00:00.000Z', 'a'));
    await subscriber.handlePlanEvent(upsert('plan-b', '2026-12-06T01:00:00.000Z', 'b'));
    expect(vi.mocked(syncTodoPanel).mock.calls.at(-1)?.[1]).toEqual([{ content: 'b', status: 'pending' }]);

    // 旧的 plan-a 更新不得覆盖较新的 plan-b
    await subscriber.handlePlanEvent(upsert('plan-a', '2026-12-05T23:00:00.000Z', 'a-old'));
    expect(vi.mocked(syncTodoPanel).mock.calls.at(-1)?.[1]).toEqual([{ content: 'b', status: 'pending' }]);
  });

  it('条目白名单/截断与旧 parseTodoEntries 口径一致（100 条 / 500 字符）', async () => {
    const subscriber = new PrCheckRunSubscriber();
    const many: Array<Record<string, unknown>> = Array.from({ length: 120 }, (_, i) => ({
      content: i === 0 ? 'x'.repeat(600) : 'task-' + String(i),
      status: 'pending',
    }));
    many.push({ content: 'bad-status', status: 'weird' });
    await subscriber.handlePlanEvent(planPayload(many));

    const synced = vi.mocked(syncTodoPanel).mock.calls[0][1];
    expect(synced).toHaveLength(100);
    expect(synced[0].content).toHaveLength(500);
    expect(synced.some((entry: { status: string }) => entry.status === 'weird')).toBe(false);
  });

  it('条件 2 不满足：会话不属于工作流实例 → 零写入', async () => {
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(null);
    const subscriber = new PrCheckRunSubscriber();

    await subscriber.handlePlanEvent(planPayload(entries));

    expect(prHandlerRegistry.findByNode).not.toHaveBeenCalled();
    expect(syncTodoPanel).not.toHaveBeenCalled();
  });

  it('条件 2 不满足：实例内无匹配 sessionId 节点 → 零写入', async () => {
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance('other-session') as never);
    const subscriber = new PrCheckRunSubscriber();

    await subscriber.handlePlanEvent(planPayload(entries));

    expect(prHandlerRegistry.findByNode).not.toHaveBeenCalled();
    expect(syncTodoPanel).not.toHaveBeenCalled();
  });

  it('条件 3 不满足：节点未绑定 PR → 零写入', async () => {
    vi.mocked(prHandlerRegistry.findByNode).mockResolvedValue(null);
    const subscriber = new PrCheckRunSubscriber();

    await subscriber.handlePlanEvent(planPayload(entries));

    expect(syncTodoPanel).not.toHaveBeenCalled();
  });

  it('条件 4 不满足：当前提交未写入 check-run → 零写入', async () => {
    vi.mocked(captureSnapshot).mockReturnValue({ handlerId: 'h1', lastCheckRunId: null } as PrSyncSnapshot);
    const subscriber = new PrCheckRunSubscriber();

    await subscriber.handlePlanEvent(planPayload(entries));

    expect(syncTodoPanel).not.toHaveBeenCalled();
  });

  it('四条件满足 → 解析 entries 并调用 syncTodoPanel', async () => {
    const subscriber = new PrCheckRunSubscriber();

    await subscriber.handlePlanEvent(planPayload(entries));

    expect(WorkflowInstance.findOne).toHaveBeenCalledWith({
      'nodes.sessionId': SESSION_ID,
      deletedAt: null,
    });
    expect(prHandlerRegistry.findByNode).toHaveBeenCalledWith('inst-1', 'n1');
    expect(syncTodoPanel).toHaveBeenCalledWith(snapshot, [
      { content: '任务一', status: 'in_progress', priority: 'high' },
    ]);
  });

  it('start 可重复调用不重复订阅', () => {
    const subscriber = new PrCheckRunSubscriber();
    subscriber.start();
    subscriber.start();

    expect(mockRedis.duplicate).toHaveBeenCalledTimes(1);
    expect(mockSubscriber.subscribe).toHaveBeenCalledWith('session:plan');
  });
});
