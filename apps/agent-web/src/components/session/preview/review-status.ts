import type { SessionReviewStatus } from '../../../graphql/preview';

/**
 * Review 状态呈现单一来源（契约 `SessionReviewStatus` 五态）：
 * - `REVIEW_STATUS_CLASSES`：图标/文字语义色（预览标签栏与侧边栏收纳行共用，禁止第二套映射）
 * - `REVIEW_STATUS_DOT_CLASSES`：状态圆点底色
 * - `REVIEW_STATUS_BADGE_CLASSES`：徽标底色 + 文字色（评审面板 / 记录弹层 / 移动评审共用）
 * - `REVIEW_STATUS_LABELS`：中文状态词（颜色之外的第二通道，保证无障碍）
 *
 * PENDING 黄 / APPROVED 绿 / REJECTED 红 / COMMENTED·CANCELLED 灰（ui-ux-standards §3.2）。
 */
export const REVIEW_STATUS_CLASSES: Record<SessionReviewStatus, string> = {
  PENDING: 'text-warning-text',
  APPROVED: 'text-success-text',
  REJECTED: 'text-destructive-text',
  COMMENTED: 'text-muted-foreground',
  CANCELLED: 'text-muted-foreground italic',
};

export const REVIEW_STATUS_DOT_CLASSES: Record<SessionReviewStatus, string> = {
  PENDING: 'bg-warning',
  APPROVED: 'bg-success',
  REJECTED: 'bg-destructive',
  COMMENTED: 'bg-muted-foreground/60',
  CANCELLED: 'bg-muted-foreground/40',
};

export const REVIEW_STATUS_LABELS: Record<SessionReviewStatus, string> = {
  PENDING: '待审查',
  APPROVED: '已通过',
  REJECTED: '已驳回',
  COMMENTED: '仅评论',
  CANCELLED: '已取消',
};

/** Review 状态徽标底色/文字（ReviewPanel 与移动评审共用，禁止第二套映射） */
export const REVIEW_STATUS_BADGE_CLASSES: Record<SessionReviewStatus, string> = {
  PENDING: 'bg-warning/15 text-warning-text',
  APPROVED: 'bg-success/15 text-success-text',
  REJECTED: 'bg-destructive/15 text-destructive-text',
  COMMENTED: 'bg-muted text-muted-foreground',
  CANCELLED: 'bg-muted text-muted-foreground italic',
};

/** 取消原因中文标注（契约 `cancelReason`: timeout | session_closed | user_cancelled | generation_cancelled） */
export const REVIEW_CANCEL_REASON_LABELS: Record<string, string> = {
  timeout: '等待超时',
  session_closed: '会话已关闭',
  user_cancelled: '用户取消',
  generation_cancelled: '已停止生成',
};

/** 未映射取消原因的降级文案（不回显英文原值；原值走 `reviewCancelReasonTitle`） */
export const REVIEW_CANCEL_REASON_FALLBACK = '其他原因';

/**
 * 终态集合（除 PENDING 外五态中的四个）。
 * 终态不可逆：迟到的列表轮询 / SSE 不得把终态回退为 PENDING（见 `mergeReviewStatus`）。
 */
export const TERMINAL_REVIEW_STATUSES: ReadonlySet<SessionReviewStatus> = new Set([
  'APPROVED',
  'REJECTED',
  'COMMENTED',
  'CANCELLED',
]);

/**
 * 单条状态迁移规则（唯一权威）：终态不被迟到的 PENDING 回退，其余以新值为准。
 * `mergeReviewStatus` / 列表合并 / SSE 行级 upsert 共用，避免多处各写一套判定。
 */
export function nextReviewStatus(
  current: SessionReviewStatus | undefined,
  incoming: SessionReviewStatus,
): SessionReviewStatus {
  if (incoming === 'PENDING' && current !== undefined && TERMINAL_REVIEW_STATUSES.has(current)) {
    return current;
  }
  return incoming;
}

/**
 * 合并单条评审状态（`SessionView.reviewStatuses` 唯一写入口）：
 * - 值相等返回原对象（短路，避免无谓重渲染）；
 * - 终态不被迟到的 PENDING 回退；
 * - 其余情况返回新对象（新增键 / 终态覆盖）。
 */
export function mergeReviewStatus(
  prev: Record<string, SessionReviewStatus>,
  reviewId: string,
  status: SessionReviewStatus,
): Record<string, SessionReviewStatus> {
  const current = prev[reviewId];
  const next = nextReviewStatus(current, status);
  if (current === next) return prev;
  return { ...prev, [reviewId]: next };
}

/**
 * 合并列表轮询/SSE 批量结果（窗口内以列表为准，窗口外保留已知状态）：
 * 逐条委托 `mergeReviewStatus`，重复应用同一批 rows 幂等；空 rows 返回原对象。
 */
export function mergeReviewStatuses(
  prev: Record<string, SessionReviewStatus>,
  rows: ReadonlyArray<{ id: string; status: SessionReviewStatus }> | null | undefined,
): Record<string, SessionReviewStatus> {
  if (!rows || rows.length === 0) return prev;
  let next = prev;
  for (const row of rows) {
    next = mergeReviewStatus(next, row.id, row.status);
  }
  return next;
}

export function reviewStatusLabel(status: SessionReviewStatus): string {
  return REVIEW_STATUS_LABELS[status];
}

/**
 * 取消原因中文标签：未命中映射时返回「其他原因」，原值通过 `title` 展示。
 * 侧边栏收纳行与评审面板共用同一函数（单一来源，未知原因同步降级）。
 */
export function reviewCancelReasonLabel(reason?: string | null): string | null {
  if (!reason) return null;
  return REVIEW_CANCEL_REASON_LABELS[reason] ?? REVIEW_CANCEL_REASON_FALLBACK;
}

/** 取消原因悬浮提示：保留服务端原值（供 title 展示）；空值返回 null */
export function reviewCancelReasonTitle(reason?: string | null): string | null {
  if (!reason) return null;
  return reason;
}
