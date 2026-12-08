import { useSyncExternalStore } from 'react';
import type { QueuedPromptData } from '../graphql/types';

/**
 * 会话级待发队列状态容器（T-PQW1）。
 *
 * GraphQL `Session.queuedPrompts`（摘要投影）初始化，SSE `queue:changed`
 * 全量快照整体覆盖（抗乱序/丢事件）；`queue:error` 独立留存，不复用
 * `session_error` / `configOptionError` 链路。
 *
 * 对齐 `stores/prompt-composer.ts` 既有惯例：手写 `useSyncExternalStore`
 * per-sessionId 注册表（不引入 zustand），按会话隔离并在卸载时 destroy。
 */

export type QueueErrorKind = 'dispatch_failed' | 'steer_timeout';

export interface SessionQueueError {
  queuedPromptId: string | null;
  kind: QueueErrorKind;
  message: string;
  /** 本地接收时间戳（同内容重复事件去重用） */
  at: number;
}

export interface SessionQueueSnapshot {
  prompts: QueuedPromptData[];
  error: SessionQueueError | null;
}

export interface SessionQueueApi {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => SessionQueueSnapshot;
  /** 全量覆盖（GraphQL 初始化 / SSE queue:changed 快照） */
  setPrompts: (prompts: QueuedPromptData[]) => void;
  /** 记录最近一次队列错误（queue:error） */
  setError: (error: Omit<SessionQueueError, 'at'> & { at?: number }) => void;
  clearError: () => void;
  destroy: () => void;
}

const EMPTY_SNAPSHOT: SessionQueueSnapshot = Object.freeze({
  prompts: Object.freeze([]) as unknown as QueuedPromptData[],
  error: null,
});

const queueStores = new Map<string, SessionQueueApi>();

function createQueueStore(): SessionQueueApi {
  let snapshot: SessionQueueSnapshot = EMPTY_SNAPSHOT;
  const listeners = new Set<() => void>();
  const emit = (next: SessionQueueSnapshot): void => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // getSnapshot 必须返回缓存引用（useSyncExternalStore 稳定性要求）
    getSnapshot: () => snapshot,
    setPrompts(prompts) {
      const next = [...prompts];
      // 快照未变化时不触发重渲染（SSE 重复快照）
      if (
        snapshot.prompts.length === next.length
        && snapshot.prompts.every((item, index) => item === next[index])
      ) {
        return;
      }
      emit({ prompts: next, error: snapshot.error });
    },
    setError(error) {
      emit({
        prompts: snapshot.prompts,
        error: {
          queuedPromptId: error.queuedPromptId ?? null,
          kind: error.kind,
          message: error.message,
          at: error.at ?? Date.now(),
        },
      });
    },
    clearError() {
      if (snapshot.error === null) return;
      emit({ prompts: snapshot.prompts, error: null });
    },
    destroy() {
      listeners.clear();
    },
  };
}

export function getSessionQueue(sessionId: string): SessionQueueApi {
  let store = queueStores.get(sessionId);
  if (!store) {
    store = createQueueStore();
    queueStores.set(sessionId, store);
  }
  return store;
}

export function destroySessionQueue(sessionId: string): void {
  const store = queueStores.get(sessionId);
  if (store) {
    store.destroy();
    queueStores.delete(sessionId);
  }
}

export function useSessionQueue(sessionId: string): SessionQueueApi & SessionQueueSnapshot {
  const store = getSessionQueue(sessionId);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, () => EMPTY_SNAPSHOT);
  return { ...snapshot, ...store };
}
