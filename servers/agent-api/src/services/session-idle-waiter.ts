import { sessionService, type SessionStatusEvent } from './session.js';

/**
 * 会话空闲等待器（中断自动重试管线的「等会话可用」判据）。
 *
 * 按 `(sessionId, executionEpoch)` 作用域登记；取消必须立即以 `'cancelled'` settle，
 * 避免永久挂起占用调度器节点锁；发送前仍由调用方在闸门内复核代次/会话/阶段。
 */

export const SESSION_IDLE_HEARTBEAT_MS = 15_000;

export type SessionIdleWaitResult = 'idle' | 'failed' | 'timeout' | 'cancelled';

interface IdleWaiter {
  sessionId: string;
  scopeKey: string;
  executionEpoch: number;
  sawConnecting: boolean;
  settled: boolean;
  resolve: (value: SessionIdleWaitResult) => void;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  /** 布防时刻与截止时刻（心跳判失败用：临近 deadline 才把 ended 视为失败） */
  startedAt: number;
  deadline: number;
}

const HEARTBEAT_ENDED_FAIL_MARGIN_MS = 30_000;

const waiters = new Map<string, IdleWaiter>();
let unsubscribeStatus: (() => void) | null = null;

function scopeKeyOf(sessionId: string, executionEpoch: number): string {
  return `${sessionId}:${executionEpoch}`;
}

function ensureStatusListener(): void {
  if (unsubscribeStatus) return;
  unsubscribeStatus = sessionService.onSessionStatus((event) => {
    handleSessionStatus(event);
  });
}

function releaseStatusListenerIfIdle(): void {
  if (waiters.size === 0 && unsubscribeStatus) {
    unsubscribeStatus();
    unsubscribeStatus = null;
  }
}

function settle(waiter: IdleWaiter, result: SessionIdleWaitResult): void {
  if (waiter.settled) return;
  waiter.settled = true;
  if (waiter.timeoutTimer) clearTimeout(waiter.timeoutTimer);
  if (waiter.heartbeatTimer) clearInterval(waiter.heartbeatTimer);
  if (waiters.get(waiter.scopeKey) === waiter) {
    waiters.delete(waiter.scopeKey);
  }
  waiter.resolve(result);
  releaseStatusListenerIfIdle();
}

function handleSessionStatus(event: SessionStatusEvent): void {
  for (const waiter of [...waiters.values()]) {
    if (waiter.sessionId !== event.sessionId || waiter.settled) continue;

    if (event.status === 'removed') {
      settle(waiter, 'failed');
      continue;
    }
    if (event.status === 'idling') {
      // 防「上一轮残留 idling」误判：以 DB 会话状态复核一次
      void sessionService
        .getSessionStatusRaw(event.sessionId)
        .then((status) => {
          if (status === 'idling') settle(waiter, 'idle');
        })
        .catch(() => undefined);
      continue;
    }
    if (event.status === 'ended') {
      if (event.error) {
        settle(waiter, 'failed');
        continue;
      }
      if (waiter.sawConnecting) {
        settle(waiter, 'failed');
      }
      continue;
    }
    if (event.status === 'connecting' || event.status === 'running') {
      waiter.sawConnecting = true;
    }
  }
}

/**
 * 布防一个一次性空闲等待器。必须在 `resume` **之前**调用，以覆盖 close 侧 ended 与事件早到。
 */
export function armSessionIdleWaiter(args: {
  sessionId: string;
  executionEpoch: number;
  timeoutMs: number;
  heartbeatMs?: number;
}): { promise: Promise<SessionIdleWaitResult>; cancel: () => void } {
  const { sessionId, timeoutMs } = args;
  const executionEpoch = Number.isInteger(args.executionEpoch) && args.executionEpoch >= 0
    ? args.executionEpoch
    : 0;
  const scopeKey = scopeKeyOf(sessionId, executionEpoch);

  // 同作用域重复布防：先以 cancelled settle 旧 waiter，避免旧协程永久挂起并泄漏锁
  const existing = waiters.get(scopeKey);
  if (existing && !existing.settled) {
    settle(existing, 'cancelled');
  }

  let resolveFn!: (value: SessionIdleWaitResult) => void;
  const promise = new Promise<SessionIdleWaitResult>((resolve) => {
    resolveFn = resolve;
  });

  const heartbeatMs = args.heartbeatMs ?? SESSION_IDLE_HEARTBEAT_MS;
  const now = Date.now();
  const waiter: IdleWaiter = {
    sessionId,
    scopeKey,
    executionEpoch,
    sawConnecting: false,
    settled: false,
    resolve: resolveFn,
    timeoutTimer: null,
    heartbeatTimer: null,
    startedAt: now,
    deadline: now + timeoutMs,
  };

  waiter.timeoutTimer = setTimeout(() => settle(waiter, 'timeout'), timeoutMs);
  waiter.timeoutTimer.unref?.();
  waiter.heartbeatTimer = setInterval(() => {
    if (waiter.settled) return;
    void sessionService
      .getSessionStatusRaw(sessionId)
      .then((status) => {
        if (status === 'idling') {
          settle(waiter, 'idle');
          return;
        }
        if (!status || status === 'removed') {
          settle(waiter, 'failed');
          return;
        }
        if (status === 'ended' || status === 'disconnected') {
          const nearDeadline = Date.now() >= waiter.deadline - HEARTBEAT_ENDED_FAIL_MARGIN_MS;
          if (waiter.sawConnecting || nearDeadline) settle(waiter, 'failed');
        }
      })
      .catch(() => undefined);
  }, heartbeatMs);
  waiter.heartbeatTimer.unref?.();

  waiters.set(scopeKey, waiter);
  ensureStatusListener();

  return {
    promise,
    cancel: () => {
      settle(waiter, 'cancelled');
    },
  };
}

/**
 * 按作用域取消等待器：不传 executionEpoch 取消该会话全部代次；传则仅取消该代次。
 * 每个 waiter 均立即以 `'cancelled'` settle。
 */
export function cancelSessionIdleWaiters(scope: {
  sessionId: string;
  executionEpoch?: number;
}): void {
  const { sessionId, executionEpoch } = scope;
  for (const waiter of [...waiters.values()]) {
    if (waiter.sessionId !== sessionId) continue;
    if (executionEpoch !== undefined && waiter.executionEpoch !== executionEpoch) continue;
    settle(waiter, 'cancelled');
  }
}

/** 清理全部等待器（仅测试与进程退出使用）：所有 waiter 以 `'cancelled'` settle */
export function clearAllSessionIdleWaiters(): void {
  for (const waiter of [...waiters.values()]) {
    settle(waiter, 'cancelled');
  }
  waiters.clear();
  releaseStatusListenerIfIdle();
}
