/**
 * 侧边栏 Review 收纳行的 SSE 刷新信号（提案 §5.2 实现点 3）。
 *
 * `MainLayout` 的 `useUserEventStream.onSessionReview` 已负责 refetch `HOME_OVERVIEW`
 * （驱动收纳行出现/消失）；展开中的面板需要同步刷新，但面板状态在组件内部，
 * 因此经模块级轻量 pub/sub 传递信号——不新增轮询、不引入全局 store。
 */
type SessionReviewRefreshListener = () => void;

const listeners = new Set<SessionReviewRefreshListener>();

/** 订阅刷新信号，返回取消订阅函数 */
export function subscribeSessionReviewRefresh(listener: SessionReviewRefreshListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 用户级 SSE `session_review_requested` / `session_review_updated` 到达时广播 */
export function emitSessionReviewRefresh(): void {
  for (const listener of Array.from(listeners)) {
    listener();
  }
}
