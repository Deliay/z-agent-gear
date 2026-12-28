import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    find: vi.fn(),
  },
}));

vi.mock('./interrupt-retry.js', () => ({
  executeScheduledRetry: vi.fn().mockResolvedValue(undefined),
  scheduleInterruptionRetry: vi.fn().mockResolvedValue('scheduled'),
}));

import { InterruptRetryScheduler, INTERRUPT_RETRY_POLL_INTERVAL_MS } from './interrupt-retry-scheduler.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { executeScheduledRetry, scheduleInterruptionRetry } from './interrupt-retry.js';

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

function node(overrides: Record<string, unknown> = {}) {
  return {
    nodeId: 'n1',
    status: 'RUNNING',
    sessionId: 'sess-1',
    retryPhase: 'SCHEDULED',
    retryTrigger: 'ENDED',
    nextRetryAt: new Date(Date.now() - 1_000),
    retryDeadlineAt: null,
    ...overrides,
  };
}

function instance(nodes: Record<string, unknown>[], id = 'inst-1') {
  return { _id: oid(id), nodes };
}

function stubFindOnce(rows: unknown[]) {
  vi.mocked(WorkflowInstance.find).mockImplementationOnce(
    (() => ({
      sort: () => ({ limit: () => ({ lean: async () => rows }) }),
      limit: () => ({ lean: async () => rows }),
    })) as never,
  );
}

describe('InterruptRetryScheduler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('T-SCH1: 扫描 A 执行到期计划，未到期跳过', async () => {
    stubFindOnce([
      instance([
        node({ nodeId: 'due' }),
        node({ nodeId: 'future', nextRetryAt: new Date(Date.now() + 60_000) }),
      ]),
    ]);
    stubFindOnce([]);

    await new InterruptRetryScheduler().scan();

    expect(executeScheduledRetry).toHaveBeenCalledTimes(1);
    expect(executeScheduledRetry).toHaveBeenCalledWith('inst-1', 'due', { executionEpoch: 0, sessionId: 'sess-1' });
  });

  it('T-SCH2: 扫描 B：RECONNECTING 且 deadline 过期 → 重排（带 expectedPhase）', async () => {
    stubFindOnce([]);
    stubFindOnce([
      instance([
        node({
          nodeId: 'stale',
          retryPhase: 'RECONNECTING',
          retryTrigger: 'IDLED',
          retryDeadlineAt: new Date(Date.now() - 1_000),
        }),
      ]),
    ]);

    await new InterruptRetryScheduler().scan();

    expect(scheduleInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'stale',
      sessionId: 'sess-1',
      trigger: 'IDLED',
      expectedPhase: 'RECONNECTING',
      executionEpoch: 0,
    });
    expect(executeScheduledRetry).not.toHaveBeenCalled();
  });

  it('T-SCH3: 单轮不重叠（scanning 互斥）', async () => {
    let release!: () => void;
    vi.mocked(executeScheduledRetry).mockImplementationOnce(
      () => new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    stubFindOnce([instance([node({ nodeId: 'n1' })])]);
    stubFindOnce([]);

    const scheduler = new InterruptRetryScheduler();
    try {
      const first = scheduler.scan();
      const second = scheduler.scan(); // 同一轮未完成 → 直接返回，不再发起查询
      await second;
      await vi.waitFor(() => {
        expect(executeScheduledRetry).toHaveBeenCalledTimes(1);
      });
      expect(WorkflowInstance.find).toHaveBeenCalledTimes(2);

      release();
      await first;
    } finally {
      release?.();
    }
    expect(executeScheduledRetry).toHaveBeenCalledTimes(1);
  });

  it('T-SCH3b: 单条执行异常只告警，不拖垮其余条目', async () => {
    vi.mocked(executeScheduledRetry)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(undefined);
    stubFindOnce([instance([node({ nodeId: 'bad' }), node({ nodeId: 'good' })])]);
    stubFindOnce([]);

    await new InterruptRetryScheduler().scan();

    expect(executeScheduledRetry).toHaveBeenCalledTimes(2);
  });

  it('T-SCH4: start() 立即扫一轮、定时周期为 30s、stop() 清理定时器', async () => {
    vi.useFakeTimers();
    stubFindOnce([]);
    stubFindOnce([]);
    const scheduler = new InterruptRetryScheduler();

    scheduler.start();
    expect(INTERRUPT_RETRY_POLL_INTERVAL_MS).toBe(30_000);
    expect(vi.getTimerCount()).toBe(1);

    stubFindOnce([]);
    stubFindOnce([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(WorkflowInstance.find).toHaveBeenCalledTimes(4); // 启动 2 次查询 + 定时 2 次查询

    scheduler.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('T-SCH6: 扫描 B 不再跳过 sessionId 缺失的 RECONNECTING 节点（透传 null 消耗预算）', async () => {
    stubFindOnce([]);
    stubFindOnce([
      instance([
        node({
          nodeId: 'orphan',
          sessionId: null,
          retryPhase: 'RECONNECTING',
          retryTrigger: 'ENDED',
          retryDeadlineAt: new Date(Date.now() - 1_000),
        }),
      ]),
    ]);

    await new InterruptRetryScheduler().scan();

    expect(scheduleInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'orphan',
      sessionId: null,
      trigger: 'ENDED',
      expectedPhase: 'RECONNECTING',
      executionEpoch: 0,
    });
  });

  it('T-SCH7: 到期节点受控并发派发，单个慢节点不阻塞其他节点', async () => {
    let release!: () => void;
    vi.mocked(executeScheduledRetry).mockImplementationOnce(
      () => new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    stubFindOnce([instance([node({ nodeId: 'slow' }), node({ nodeId: 'fast' })])]);
    stubFindOnce([]);

    const scanPromise = new InterruptRetryScheduler().scan();
    try {
      await vi.waitFor(() => {
        expect(executeScheduledRetry).toHaveBeenCalledTimes(2);
      });
      expect(executeScheduledRetry).toHaveBeenCalledWith('inst-1', 'fast', { executionEpoch: 0, sessionId: 'sess-1' });
    } finally {
      release?.();
      await scanPromise;
    }
  });

  it('T-SCH9: 扫描快照携带 executionEpoch 与归一 sessionId（缺失 epoch 按 0）', async () => {
    stubFindOnce([instance([node({ nodeId: 'e5', executionEpoch: 5, sessionId: null })])]);
    stubFindOnce([
      instance([
        node({
          nodeId: 'stale5',
          executionEpoch: 7,
          retryPhase: 'RECONNECTING',
          retryDeadlineAt: new Date(Date.now() - 1_000),
        }),
      ]),
    ]);

    await new InterruptRetryScheduler().scan();

    expect(executeScheduledRetry).toHaveBeenCalledWith('inst-1', 'e5', { executionEpoch: 5, sessionId: null });
    expect(scheduleInterruptionRetry).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: 'stale5', executionEpoch: 7, sessionId: 'sess-1', expectedPhase: 'RECONNECTING' }),
    );
  });

  it('T-SCH8: 扫描查询按 nextRetryAt / retryDeadlineAt 升序，异常文档不饿死正常实例', async () => {
    const sortSpy = vi.fn(() => ({ limit: () => ({ lean: async () => [] }) }));
    vi.mocked(WorkflowInstance.find)
      .mockImplementationOnce((() => ({ sort: sortSpy })) as never)
      .mockImplementationOnce((() => ({ sort: sortSpy })) as never);

    await new InterruptRetryScheduler().scan();

    expect(sortSpy).toHaveBeenNthCalledWith(1, { 'nodes.nextRetryAt': 1 });
    expect(sortSpy).toHaveBeenNthCalledWith(2, { 'nodes.retryDeadlineAt': 1 });
  });

  it('T-SCH5: 已删除 / 节点非 RUNNING、REWORK 的条目跳过', async () => {
    stubFindOnce([
      instance([node({ nodeId: 'done', status: 'DONE' })]),
      instance([node({ nodeId: 'retry', status: 'RETRY_FAILED' })], 'inst-2'),
    ]);
    stubFindOnce([instance([node({ nodeId: 'bad', retryPhase: 'RECONNECTING', retryDeadlineAt: null })], 'inst-3')]);

    await new InterruptRetryScheduler().scan();

    expect(executeScheduledRetry).not.toHaveBeenCalled();
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();
  });
});
