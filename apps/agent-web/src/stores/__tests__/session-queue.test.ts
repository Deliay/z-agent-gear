import { describe, it, expect, vi } from 'vitest';
import {
  getSessionQueue,
  destroySessionQueue,
} from '../session-queue';
import type { QueuedPromptData } from '../../graphql/types';

function prompt(id: string, overrides: Partial<QueuedPromptData> = {}): QueuedPromptData {
  return {
    id,
    sessionId: 'sess-1',
    content: `内容 ${id}`,
    parts: [{ type: 'text', text: `内容 ${id}` }],
    mode: 'QUEUE',
    status: 'PENDING',
    error: null,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

describe('session-queue store', () => {
  it('T-PQW1: GraphQL 初始化后按 SSE 全量快照整体覆盖', () => {
    const store = getSessionQueue('sess-1');
    store.setPrompts([prompt('a'), prompt('b')]);
    expect(store.getSnapshot().prompts.map((item) => item.id)).toEqual(['a', 'b']);

    // 全量覆盖语义：SSE 快照中的项整体替换本地状态（含乱序/删除）
    store.setPrompts([prompt('c')]);
    expect(store.getSnapshot().prompts.map((item) => item.id)).toEqual(['c']);
    destroySessionQueue('sess-1');
  });

  it('T-PQW1: 快照变化触发订阅者，重复快照不触发', () => {
    const store = getSessionQueue('sess-2');
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    const item = prompt('a');
    store.setPrompts([item]);
    expect(listener).toHaveBeenCalledTimes(1);

    store.setPrompts([item]);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.setPrompts([prompt('b')]);
    expect(listener).toHaveBeenCalledTimes(1);
    destroySessionQueue('sess-2');
  });

  it('T-PQW7: queue:error 独立留存，不混入 prompts，可单独清除', () => {
    const store = getSessionQueue('sess-3');
    store.setPrompts([prompt('a')]);
    store.setError({ queuedPromptId: 'a', kind: 'steer_timeout', message: '纠偏未能中断，已保留队首' });

    const snapshot = store.getSnapshot();
    expect(snapshot.prompts.map((item) => item.id)).toEqual(['a']);
    expect(snapshot.error).toMatchObject({ queuedPromptId: 'a', kind: 'steer_timeout' });
    expect(snapshot.error?.at).toEqual(expect.any(Number));

    // 后续快照不冲掉错误（错误由独立事件与快照成对推送）
    store.setPrompts([prompt('a'), prompt('b')]);
    expect(store.getSnapshot().error?.kind).toBe('steer_timeout');

    store.clearError();
    expect(store.getSnapshot().error).toBeNull();
    destroySessionQueue('sess-3');
  });

  it('T-PQW1: 不同会话状态相互隔离，destroy 后清空订阅', () => {
    const first = getSessionQueue('sess-a');
    const second = getSessionQueue('sess-b');
    first.setPrompts([prompt('x')]);
    expect(second.getSnapshot().prompts).toEqual([]);

    const listener = vi.fn();
    first.subscribe(listener);
    destroySessionQueue('sess-a');
    getSessionQueue('sess-a').setPrompts([prompt('y')]);
    expect(listener).not.toHaveBeenCalled();
    destroySessionQueue('sess-b');
  });

  it('P3 返工: 同内容 queue:error 重复推送不重复触发订阅者', () => {
    const store = getSessionQueue('sess-4');
    const listener = vi.fn();
    store.subscribe(listener);
    const payload = { queuedPromptId: null, kind: 'steer_timeout' as const, message: '纠偏超时' };
    store.setError(payload);
    store.setError(payload);
    expect(listener).toHaveBeenCalledTimes(1);
    store.setError({ ...payload, message: '另一条纠偏超时' });
    expect(listener).toHaveBeenCalledTimes(2);
    destroySessionQueue('sess-4');
  });
});
