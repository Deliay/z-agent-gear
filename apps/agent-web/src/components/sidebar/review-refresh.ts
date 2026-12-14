import { emitUserEvent, subscribeUserEvent, type UserSessionReviewEvent } from '../../lib/user-event-bus';

/**
 * 侧边栏 Review 收纳行 / 评审详情的 SSE 刷新信号（提案 §5.2 实现点 3）。
 *
 * `MainLayout` 的 `useUserEventStream.onSessionReview` 已负责 refetch `HOME_OVERVIEW`
 * （驱动收纳行出现/消失）；展开中的面板与进行中的评审详情需要按 reviewId 精准刷新，
 * 因此经模块级类型化事件总线传递信号——不新增轮询、不引入全局 store。
 *
 * 载荷 `UserSessionReviewEvent` 为追加式扩展：旧监听器忽略参数时行为不变。
 */
export type SessionReviewRefreshPayload = UserSessionReviewEvent;
type SessionReviewRefreshListener = (payload?: SessionReviewRefreshPayload) => void;

/** 订阅刷新信号，返回取消订阅函数 */
export function subscribeSessionReviewRefresh(listener: SessionReviewRefreshListener): () => void {
  return subscribeUserEvent('session-review', (payload) => listener(payload));
}

/** 用户级 SSE `session_review_requested` / `session_review_updated` 到达时广播 */
export function emitSessionReviewRefresh(payload?: SessionReviewRefreshPayload): void {
  // 兼容显式无载荷广播（测试 / 旧调用方）：reviewId 为空表示「整体刷新」
  emitUserEvent('session-review', payload ?? { reviewId: '', status: 'PENDING' });
}
