import { describe, it, expect } from 'vitest';
import {
  mergeReviewStatus,
  mergeReviewStatuses,
  reviewCancelReasonLabel,
  TERMINAL_REVIEW_STATUSES,
} from '../review-status';
import type { SessionReviewStatus } from '../../../../graphql/preview';

describe('review-status（T-RLH-WEB1~4 取消原因与状态合并单一来源）', () => {
  it('T-RLH-WEB1 取消原因中文映射；未知原因返回 null 不泄露英文枚举', () => {
    expect(reviewCancelReasonLabel('timeout')).toBe('等待超时');
    expect(reviewCancelReasonLabel('session_closed')).toBe('会话已关闭');
    expect(reviewCancelReasonLabel('generation_cancelled')).toBe('已停止生成');
    expect(reviewCancelReasonLabel('user_cancelled')).toBe('用户取消');
    expect(reviewCancelReasonLabel('legacy_reason')).toBeNull();
    expect(reviewCancelReasonLabel(null)).toBeNull();
    expect(reviewCancelReasonLabel(undefined)).toBeNull();
  });

  it('T-RLH-WEB2 合并新增/覆盖/值相等短路；窗口内以列表为准', () => {
    const prev: Record<string, SessionReviewStatus> = { a: 'PENDING' };

    // 值相等返回原对象（短路，避免无谓渲染）
    expect(mergeReviewStatus(prev, 'a', 'PENDING')).toBe(prev);

    // 新增键直接写入
    const withNew = mergeReviewStatus(prev, 'b', 'APPROVED');
    expect(withNew).not.toBe(prev);
    expect(withNew).toEqual({ a: 'PENDING', b: 'APPROVED' });

    // 窗口内覆盖，窗口外键保留
    const merged = mergeReviewStatuses({ a: 'PENDING', outside: 'REJECTED' }, [
      { id: 'a', status: 'COMMENTED' },
    ]);
    expect(merged).toEqual({ a: 'COMMENTED', outside: 'REJECTED' });
  });

  it('T-RLH-WEB3 终态单调：APPROVED/REJECTED/COMMENTED/CANCELLED 不被 PENDING 回退', () => {
    for (const terminal of ['APPROVED', 'REJECTED', 'COMMENTED', 'CANCELLED'] as const) {
      const prev: Record<string, SessionReviewStatus> = { r: terminal };
      expect(mergeReviewStatus(prev, 'r', 'PENDING')).toBe(prev);
      expect(TERMINAL_REVIEW_STATUSES.has(terminal)).toBe(true);
    }
    expect(TERMINAL_REVIEW_STATUSES.has('PENDING')).toBe(false);
  });

  it('T-RLH-WEB4 批量合并幂等、窗口外键保留、空 rows 返回原对象', () => {
    const prev: Record<string, SessionReviewStatus> = { a: 'APPROVED', b: 'PENDING' };
    const rows = [{ id: 'b', status: 'COMMENTED' as const }];

    const once = mergeReviewStatuses(prev, rows);
    expect(once).toEqual({ a: 'APPROVED', b: 'COMMENTED' });
    expect(mergeReviewStatuses(once, rows)).toBe(once);
    expect(mergeReviewStatuses(prev, [])).toBe(prev);
  });
});
