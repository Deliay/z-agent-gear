import type { SessionInteractionEventPayload } from '../graphql/types';
import type { SessionReviewStatus } from '../graphql/preview';

/**
 * 用户级 SSE 事件的模块级类型化事件总线（#759）。
 *
 * `MainLayout` 持有全站唯一 `useUserEventStream` 连接，收到事件后经本总线分发；
 * `SessionView` / `WorkflowInstancePage` / 侧边栏收纳行只订阅，不再各自建连。
 * 仅内存 pub/sub：不引入全局 store、不新增轮询、不跨会话持久化。
 */

/** `session_review_requested` / `session_review_updated` 载荷（`data.review` 投影） */
export interface UserSessionReviewEvent {
  reviewId: string;
  /** 事件恒含 sessionId（旧后端缺失时为空，消费方需判空） */
  sessionId?: string;
  status: SessionReviewStatus;
  files?: string[];
  summary?: string | null;
  cancelReason?: string | null;
}

export interface UserEventMap {
  'session-review': UserSessionReviewEvent;
  'session-interaction': SessionInteractionEventPayload;
  'needs-you-invalidate': { reason: 'interaction' | 'review' | 'local-resolve' | 'action-conflict' };
}

type Listener<K extends keyof UserEventMap> = (payload: UserEventMap[K]) => void;

const listeners: { [K in keyof UserEventMap]: Set<Listener<K>> } = {
  'session-review': new Set(),
  'session-interaction': new Set(),
  'needs-you-invalidate': new Set(),
};

export function emitUserEvent<K extends keyof UserEventMap>(event: K, payload: UserEventMap[K]): void {
  // 复制一份快照：监听器内取消订阅/新增订阅不破坏本轮遍历
  for (const listener of Array.from(listeners[event])) {
    try {
      listener(payload);
    } catch {
      // 单个监听器异常不得阻断其他监听器（轮询兜底仍会收敛）
    }
  }
}

export function subscribeUserEvent<K extends keyof UserEventMap>(
  event: K,
  listener: Listener<K>,
): () => void {
  listeners[event].add(listener);
  return () => {
    listeners[event].delete(listener);
  };
}
