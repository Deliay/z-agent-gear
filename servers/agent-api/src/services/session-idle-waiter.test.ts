import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./session.js', () => ({
  sessionService: {
    onSessionStatus: vi.fn(),
    getSessionStatusRaw: vi.fn(),
  },
}));

import {
  armSessionIdleWaiter,
  clearAllSessionIdleWaiters,
  cancelSessionIdleWaiters,
  SESSION_IDLE_HEARTBEAT_MS,
} from './session-idle-waiter.js';
import { sessionService } from './session.js';

type Listener = (event: { sessionId: string; status: string; promptCompleted?: boolean; error?: string }) => void | Promise<void>;

let listener: Listener | null = null;
const unsubscribe = vi.fn(() => {
  listener = null;
});

function emit(event: Parameters<Listener>[0]): void {
  listener?.(event);
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function arm(sessionId: string, timeoutMs: number, executionEpoch = 0) {
  return armSessionIdleWaiter({ sessionId, executionEpoch, timeoutMs });
}

describe('armSessionIdleWaiter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearAllSessionIdleWaiters();
    listener = null;
    vi.mocked(sessionService.onSessionStatus).mockImplementation(((cb: Listener) => {
      listener = cb;
      return unsubscribe;
    }) as never);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
  });

  afterEach(() => {
    clearAllSessionIdleWaiters();
    vi.useRealTimers();
  });

  it('T-IDLE1: 裸 idling（无 promptCompleted）→ idle，且以 DB 状态复核', async () => {
    const waiter = arm('sess-1', 60_000);
    emit({ sessionId: 'sess-1', status: 'idling' });
    await flush();

    await expect(waiter.promise).resolves.toBe('idle');
    expect(sessionService.getSessionStatusRaw).toHaveBeenCalledWith('sess-1');
  });

  it('T-IDLE2: close 引起的 ended（无 error、未见过 connecting）→ 忽略，继续等待', async () => {
    const waiter = arm('sess-1', 60_000);
    let settled = false;
    void waiter.promise.then(() => {
      settled = true;
    });

    emit({ sessionId: 'sess-1', status: 'ended' });
    await flush();
    expect(settled).toBe(false);

    emit({ sessionId: 'sess-1', status: 'idling' });
    await flush();
    await expect(waiter.promise).resolves.toBe('idle');
  });

  it('T-IDLE3: ended + error（CONTROLLER_OFFLINE）→ failed', async () => {
    const waiter = arm('sess-1', 60_000);
    emit({ sessionId: 'sess-1', status: 'ended', error: 'CONTROLLER_OFFLINE' });
    await expect(waiter.promise).resolves.toBe('failed');
  });

  it('T-IDLE4: 见过 connecting 后 ended（无 error）→ failed', async () => {
    const waiter = arm('sess-1', 60_000);
    emit({ sessionId: 'sess-1', status: 'connecting' });
    emit({ sessionId: 'sess-1', status: 'ended' });
    await expect(waiter.promise).resolves.toBe('failed');
  });

  it('T-IDLE5: removed → failed；超时 → timeout', async () => {
    const removed = arm('sess-1', 60_000);
    emit({ sessionId: 'sess-1', status: 'removed' });
    await expect(removed.promise).resolves.toBe('failed');

    vi.useFakeTimers();
    const timedOut = arm('sess-2', 5_000);
    await vi.advanceTimersByTimeAsync(5_001);
    await expect(timedOut.promise).resolves.toBe('timeout');
  });

  it('T-IDLE6: 事件丢失时 15s DB 心跳兜底（idling→idle；ended 仅在见 connecting 或临近 deadline 时判 failed）', async () => {
    vi.useFakeTimers();
    const ok = arm('sess-1', 120_000);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
    await vi.advanceTimersByTimeAsync(SESSION_IDLE_HEARTBEAT_MS);
    await expect(ok.promise).resolves.toBe('idle');

    const pending = arm('sess-2', 120_000);
    let pendingSettled = false;
    void pending.promise.then(() => {
      pendingSettled = true;
    });
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('ended');
    await vi.advanceTimersByTimeAsync(SESSION_IDLE_HEARTBEAT_MS);
    expect(pendingSettled).toBe(false);

    await vi.advanceTimersByTimeAsync(90_000);
    await expect(pending.promise).resolves.toBe('failed');
  });

  it('T-IDLE7: cancel() 立即以 cancelled settle 并清理监听器与定时器', async () => {
    vi.useFakeTimers();
    const waiter = arm('sess-1', 60_000);
    const resolved = waiter.promise;

    waiter.cancel();
    await expect(resolved).resolves.toBe('cancelled');
    expect(unsubscribe).toHaveBeenCalled();
    expect(listener).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(120_000);
  });

  it('T-IDLE8: 同作用域重复布防：旧 waiter 以 cancelled settle，不永久挂起', async () => {
    const first = arm('sess-1', 60_000, 1);
    const second = arm('sess-1', 60_000, 1);

    await expect(first.promise).resolves.toBe('cancelled');

    emit({ sessionId: 'sess-1', status: 'idling' });
    await flush();
    await expect(second.promise).resolves.toBe('idle');
  });

  it('T-IDLE9: 按 (sessionId, executionEpoch) 作用域取消，不误伤同会话新代次', async () => {
    const oldEpoch = arm('sess-1', 60_000, 1);
    const newEpoch = arm('sess-1', 60_000, 2);

    cancelSessionIdleWaiters({ sessionId: 'sess-1', executionEpoch: 1 });
    await expect(oldEpoch.promise).resolves.toBe('cancelled');

    emit({ sessionId: 'sess-1', status: 'idling' });
    await flush();
    await expect(newEpoch.promise).resolves.toBe('idle');

    const all = arm('sess-1', 60_000, 3);
    cancelSessionIdleWaiters({ sessionId: 'sess-1' });
    await expect(all.promise).resolves.toBe('cancelled');
  });

  it('T-IDLE10: clearAll 将所有未决 waiter 以 cancelled settle 并清理 Map/listener', async () => {
    const a = arm('sess-a', 60_000);
    const b = arm('sess-b', 60_000);
    clearAllSessionIdleWaiters();
    await expect(a.promise).resolves.toBe('cancelled');
    await expect(b.promise).resolves.toBe('cancelled');
    expect(listener).toBeNull();
  });
});
