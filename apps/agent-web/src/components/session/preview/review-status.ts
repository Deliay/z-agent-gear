import type { SessionReviewStatus } from '../../../graphql/preview';

/**
 * Review 状态呈现单一来源（契约 `SessionReviewStatus` 五态）：
 * - `REVIEW_STATUS_CLASSES`：图标/文字语义色（预览标签栏与侧边栏收纳行共用，禁止第二套映射）
 * - `REVIEW_STATUS_DOT_CLASSES`：状态圆点底色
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

/** 取消原因中文标注（契约 `cancelReason`: timeout | session_closed | user_cancelled） */
export const REVIEW_CANCEL_REASON_LABELS: Record<string, string> = {
  timeout: '等待超时',
  session_closed: '会话已关闭',
  user_cancelled: '用户取消',
};

export function reviewStatusLabel(status: SessionReviewStatus): string {
  return REVIEW_STATUS_LABELS[status];
}

export function reviewCancelReasonLabel(reason?: string | null): string | null {
  if (!reason) return null;
  return REVIEW_CANCEL_REASON_LABELS[reason] ?? reason;
}
