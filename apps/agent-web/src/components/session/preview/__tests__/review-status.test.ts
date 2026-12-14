import { describe, it, expect } from 'vitest';
import {
  REVIEW_CANCEL_REASON_LABELS,
  REVIEW_STATUS_BADGE_CLASSES,
  REVIEW_STATUS_LABELS,
  reviewCancelReasonLabel,
  reviewCancelReasonTitle,
  reviewStatusLabel,
} from '../review-status';

describe('review-status 单一来源（T-RXP-WEB1）', () => {
  it('状态词中文口径一致（PENDING 待审查）', () => {
    expect(reviewStatusLabel('PENDING')).toBe('待审查');
    expect(reviewStatusLabel('APPROVED')).toBe('已通过');
    expect(reviewStatusLabel('REJECTED')).toBe('已驳回');
    expect(reviewStatusLabel('COMMENTED')).toBe('仅评论');
    expect(reviewStatusLabel('CANCELLED')).toBe('已取消');
    expect(Object.keys(REVIEW_STATUS_LABELS)).toHaveLength(5);
  });

  it('取消原因含 user_cancelled 中文，未知原因降级「其他原因」并保留原值 title', () => {
    expect(REVIEW_CANCEL_REASON_LABELS.user_cancelled).toBe('用户取消');
    expect(reviewCancelReasonLabel('user_cancelled')).toBe('用户取消');
    expect(reviewCancelReasonLabel('timeout')).toBe('等待超时');
    expect(reviewCancelReasonLabel('session_closed')).toBe('会话已关闭');
    expect(reviewCancelReasonLabel('generation_cancelled')).toBe('已停止生成');
    expect(reviewCancelReasonLabel('legacy_reason')).toBe('其他原因');
    expect(reviewCancelReasonTitle('legacy_reason')).toBe('legacy_reason');
    expect(reviewCancelReasonLabel(null)).toBeNull();
    expect(reviewCancelReasonLabel(undefined)).toBeNull();
    expect(reviewCancelReasonTitle(null)).toBeNull();
  });

  it('状态徽标 classes 覆盖五态且 PENDING 使用 warning 语义色', () => {
    expect(Object.keys(REVIEW_STATUS_BADGE_CLASSES)).toHaveLength(5);
    expect(REVIEW_STATUS_BADGE_CLASSES.PENDING).toContain('warning');
    expect(REVIEW_STATUS_BADGE_CLASSES.APPROVED).toContain('success');
    expect(REVIEW_STATUS_BADGE_CLASSES.REJECTED).toContain('destructive');
  });
});
