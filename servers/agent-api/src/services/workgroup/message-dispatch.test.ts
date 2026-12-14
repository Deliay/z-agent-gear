import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CheckpointError } from '../checkpoint-service.js';
import {
  dispatchWorkgroupMessage,
  type WorkgroupDispatchDeps,
  type WorkgroupDispatchResult,
} from './message-dispatch.js';

/**
 * T-WGSTB4~7：投递编排（判决 → 会话域待发队列/纠偏），依赖注入纯替身，无真实 IO。
 */
function buildDeps(overrides: Partial<WorkgroupDispatchDeps> = {}): {
  deps: WorkgroupDispatchDeps;
  calls: string[];
} {
  const calls: string[] = [];
  const deps: WorkgroupDispatchDeps = {
    findTargets: vi.fn(async () => [{ memberSlug: 'worker', sessionId: 'sess-1' }]),
    findSession: vi.fn(async () => ({
      _id: 'sess-1',
      userId: 'owner-1',
      status: 'idling',
      workspaceId: 'ws-1',
    })),
    resolveWorkspace: vi.fn(async () => ({
      id: 'ws-1',
      tenantId: 'tenant-1',
      type: 'normal' as const,
      role: 'admin' as const,
      readOnly: false,
      globalWorkspaceId: 'ws-1',
    })),
    runWithWorkspace: vi.fn(async (_workspace, fn) => fn()),
    enqueue: vi.fn(async () => {
      calls.push('enqueue');
      return {};
    }),
    steer: vi.fn(async () => {
      calls.push('steer');
      return {};
    }),
    dispatch: vi.fn(async () => {
      calls.push('dispatch');
      return {};
    }),
    ...overrides,
  };
  return { deps, calls };
}

const message = {
  messageId: 'msg-1',
  slug: 'notice-1',
  subject: 'subject',
  description: 'description',
  receiverSlugs: [] as string[],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('message-dispatch（T-WGSTB4~7）', () => {
  it('T-WGSTB4: idling + QUEUE 先入队再派发，且不调用 steer（无 cancel）', async () => {
    const { deps, calls } = buildDeps();
    const results = await dispatchWorkgroupMessage(
      { workgroupId: 'wg-1', senderSlug: 'orchestrator', message, delivery: 'QUEUE' },
      deps,
    );

    expect(calls).toEqual(['enqueue', 'dispatch']);
    expect(deps.steer).not.toHaveBeenCalled();
    expect(deps.dispatch).toHaveBeenCalledWith('sess-1', 'enqueue');
    expect(results[0]).toMatchObject({ memberSlug: 'worker', action: 'ENQUEUE_DISPATCH' });
  });

  it('T-WGSTB5: running + QUEUE 仅入队（不派发、不打断）', async () => {
    const { deps, calls } = buildDeps({
      findSession: vi.fn(async () => ({ userId: 'owner-1', status: 'running' })),
    });
    const results = await dispatchWorkgroupMessage(
      { workgroupId: 'wg-1', senderSlug: 'orchestrator', message, delivery: 'QUEUE' },
      deps,
    );

    expect(calls).toEqual(['enqueue']);
    expect(deps.dispatch).not.toHaveBeenCalled();
    expect(deps.steer).not.toHaveBeenCalled();
    expect(results[0]).toMatchObject({ action: 'ENQUEUE' });
  });

  it('T-WGSTB6: running + INTERRUPT 走会话域纠偏（不在投递层自行 cancel）', async () => {
    const { deps, calls } = buildDeps({
      findSession: vi.fn(async () => ({ userId: 'owner-1', status: 'running' })),
    });
    const results = await dispatchWorkgroupMessage(
      { workgroupId: 'wg-1', senderSlug: 'orchestrator', message, delivery: 'INTERRUPT' },
      deps,
    );

    expect(calls).toEqual(['steer']);
    expect(deps.steer).toHaveBeenCalledWith('sess-1', 'owner-1', expect.objectContaining({ content: expect.any(String) }));
    expect(results[0]).toMatchObject({ action: 'STEER' });
  });

  it('T-WGSTB7a: creating/connecting/disconnected/ended 零写入跳过', async () => {
    for (const status of ['creating', 'connecting', 'disconnected', 'ended']) {
      const { deps, calls } = buildDeps({
        findSession: vi.fn(async () => ({ userId: 'owner-1', status })),
      });
      const results = await dispatchWorkgroupMessage(
        { workgroupId: 'wg-1', senderSlug: 'orchestrator', message, delivery: 'INTERRUPT' },
        deps,
      );
      expect(calls).toEqual([]);
      expect(deps.resolveWorkspace).not.toHaveBeenCalled();
      expect(results[0]).toMatchObject({ action: 'SKIP', outcome: 'skipped' });
    }
  });

  it('T-WGSTB7b: 会话文档缺失同样跳过', async () => {
    const { deps } = buildDeps({ findSession: vi.fn(async () => null) });
    const results = await dispatchWorkgroupMessage(
      { workgroupId: 'wg-1', senderSlug: 'orchestrator', message, delivery: 'QUEUE' },
      deps,
    );
    expect(results[0]).toMatchObject({ action: 'SKIP', outcome: 'skipped' });
  });

  it('T-WGSTB7c: REVERT_IN_PROGRESS 在 enqueue 派发与 steer 两条路径均保留入队并记延迟派发', async () => {
    for (const delivery of ['QUEUE', 'INTERRUPT'] as const) {
      const { deps } = buildDeps({
        findSession: vi.fn(async () => ({ userId: 'owner-1', status: 'idling' })),
        dispatch: vi.fn(async () => {
          throw new CheckpointError('revert in progress', 'REVERT_IN_PROGRESS');
        }),
        steer: vi.fn(async () => {
          throw new CheckpointError('revert in progress', 'REVERT_IN_PROGRESS');
        }),
      });
      const results = await dispatchWorkgroupMessage(
        { workgroupId: 'wg-1', senderSlug: 'orchestrator', message, delivery },
        deps,
      );
      expect(results[0].outcome).toBe('deferred');
      expect(results[0].error).toBeUndefined();
    }
  });

  it('T-WGSTB7d: 跨上下文还原工作区并以会话 userId 为归属主体；解析 null 视为不可写跳过', async () => {
    const { deps } = buildDeps();
    await dispatchWorkgroupMessage(
      { workgroupId: 'wg-1', senderSlug: 'orchestrator', message, delivery: 'QUEUE' },
      deps,
    );
    expect(deps.resolveWorkspace).toHaveBeenCalledTimes(1);
    expect(deps.runWithWorkspace).toHaveBeenCalledTimes(1);
    expect(deps.enqueue).toHaveBeenCalledWith('sess-1', 'owner-1', expect.anything());

    const blocked = buildDeps({ resolveWorkspace: vi.fn(async () => null) });
    const results = await dispatchWorkgroupMessage(
      { workgroupId: 'wg-1', senderSlug: 'orchestrator', message, delivery: 'QUEUE' },
      blocked.deps,
    );
    expect(blocked.calls).toEqual([]);
    expect(results[0]).toMatchObject({ outcome: 'skipped', reason: 'workspace-inaccessible' });
  });

  it('T-WGSTB7e: 同一接收者串行、不同接收者并行；单目标失败不影响其它目标', async () => {
    let active = 0;
    let maxActive = 0;
    const seenOrder: string[] = [];
    const { deps } = buildDeps({
      findTargets: vi.fn(async () => [
        { memberSlug: 'worker-a', sessionId: 'sess-a' },
        { memberSlug: 'worker-b', sessionId: 'sess-b' },
      ]),
      findSession: vi.fn(async (sessionId: string) => ({ userId: 'owner-1', status: 'idling' })),
      enqueue: vi.fn(async (sessionId: string) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
        seenOrder.push(`enqueue:${sessionId}`);
        return {};
      }),
      dispatch: vi.fn(async (sessionId: string) => {
        seenOrder.push(`dispatch:${sessionId}`);
        return {};
      }),
    });

    const results = await dispatchWorkgroupMessage(
      { workgroupId: 'wg-1', senderSlug: 'orchestrator', message, delivery: 'QUEUE' },
      deps,
    );
    expect(results).toHaveLength(2);
    // 不同接收者可并行（并发上限到达 2）
    expect(maxActive).toBe(2);
    // 同一接收者「入队 → 派发」顺序不变
    expect(seenOrder.indexOf('enqueue:sess-a')).toBeLessThan(seenOrder.indexOf('dispatch:sess-a'));
    expect(seenOrder.indexOf('enqueue:sess-b')).toBeLessThan(seenOrder.indexOf('dispatch:sess-b'));

    const failed = buildDeps({
      findTargets: vi.fn(async () => [
        { memberSlug: 'worker-a', sessionId: 'sess-a' },
        { memberSlug: 'worker-b', sessionId: 'sess-b' },
      ]),
      findSession: vi.fn(async (sessionId: string) => ({ userId: 'owner-1', status: 'idling' })),
      enqueue: vi.fn(async (sessionId: string) => {
        if (sessionId === 'sess-a') throw new Error('queue is full');
        return {};
      }),
    });
    const mixed: WorkgroupDispatchResult[] = await dispatchWorkgroupMessage(
      { workgroupId: 'wg-1', senderSlug: 'orchestrator', message, delivery: 'QUEUE' },
      failed.deps,
    );
    expect(mixed.find((item) => item.memberSlug === 'worker-a')?.outcome).toBe('failed');
    expect(mixed.find((item) => item.memberSlug === 'worker-b')?.outcome).toBe('queued');
  });

  it('无目标时零调用（消息落库由调用方保证）', async () => {
    const { deps } = buildDeps({ findTargets: vi.fn(async () => []) });
    const results = await dispatchWorkgroupMessage(
      { workgroupId: 'wg-1', senderSlug: 'human', message, delivery: 'QUEUE' },
      deps,
    );
    expect(results).toEqual([]);
    expect(deps.findSession).not.toHaveBeenCalled();
  });
});
