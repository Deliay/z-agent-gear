// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REVIEW_DRAFT_DEBOUNCE_MS,
  REVIEW_DRAFT_KEY_PREFIX,
  REVIEW_DRAFT_MAX_BYTES,
  REVIEW_DRAFT_TTL_MS,
  cancelScheduledReviewDraft,
  clearAllReviewDraftStorage,
  flushReviewDraft,
  getLastReviewDraftWriteResult,
  pruneExpiredReviewDrafts,
  readReviewDraft,
  removeReviewDraft,
  resetReviewDraftScheduler,
  reviewDraftKey,
  sanitizeReviewDraft,
  scheduleReviewDraft,
  writeReviewDraft,
  type ReviewDraftState,
} from '../review-draft';
import type { ReviewComment } from '../preview/types';

const FILES = ['src/a.ts', 'src/b.ts'];

function comment(overrides: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id: 'c1',
    anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 1, endLine: 2 },
    body: '需要修改',
    createdAt: '2026-12-14T00:00:00Z',
    ...overrides,
  };
}

function state(overrides: Partial<ReviewDraftState> = {}): ReviewDraftState {
  return {
    fileReviews: { 'src/a.ts': [comment()] },
    summary: '总体意见',
    activeFile: 'src/a.ts',
    ...overrides,
  };
}

function envelope(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    v: 1,
    reviewId: 'r1',
    fileReviews: { 'src/a.ts': [comment()] },
    summary: '总体意见',
    activeFile: 'src/a.ts',
    updatedAt: Date.now(),
    ...overrides,
  });
}

beforeEach(() => {
  localStorage.clear();
  resetReviewDraftScheduler();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('review-draft 存储层（T-RVDP1~12）', () => {
  it('T-RVDP1 键规则：reviewId 隔离', () => {
    expect(REVIEW_DRAFT_KEY_PREFIX).toBe('zag:review-draft:v1:');
    expect(reviewDraftKey('r1')).toBe('zag:review-draft:v1:r1');
    localStorage.setItem(reviewDraftKey('r1'), envelope({ reviewId: 'r1' }));
    localStorage.setItem(reviewDraftKey('r2'), envelope({ reviewId: 'r2', summary: '第二个' }));
    expect(readReviewDraft('r1', FILES)?.summary).toBe('总体意见');
    expect(readReviewDraft('r2', FILES)?.summary).toBe('第二个');
  });

  it('T-RVDP2 读取容错：坏 JSON / 版本不符 / 缺字段 / reviewId 不匹配 → null', () => {
    localStorage.setItem(reviewDraftKey('r1'), '{not-json');
    expect(readReviewDraft('r1', FILES)).toBeNull();

    localStorage.setItem(reviewDraftKey('r1'), envelope({ v: 2 }));
    expect(readReviewDraft('r1', FILES)).toBeNull();

    localStorage.setItem(reviewDraftKey('r1'), envelope({ summary: 123 }));
    expect(readReviewDraft('r1', FILES)).toBeNull();

    localStorage.setItem(reviewDraftKey('r1'), envelope({ reviewId: 'other' }));
    expect(readReviewDraft('r1', FILES)).toBeNull();
  });

  it('T-RVDP3 读取清洗：非法锚点 / 空正文 / 未声明文件丢弃；activeFile 回退', () => {
    const sanitized = sanitizeReviewDraft(
      {
        v: 1,
        reviewId: 'r1',
        updatedAt: Date.now(),
        summary: 's',
        activeFile: 'src/removed.ts',
        fileReviews: {
          'src/a.ts': [
            comment({ id: 'ok' }),
            comment({ id: 'empty', body: '   ' }),
            { id: 'bad-anchor', anchor: { kind: 'unknown' }, body: 'x', createdAt: '' },
            { id: 'missing-body', anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 1, endLine: 1 }, createdAt: '' },
          ],
          'src/removed.ts': [comment({ id: 'removed' })],
        },
      },
      'r1',
      FILES,
    );
    expect(Object.keys(sanitized!.fileReviews)).toEqual(['src/a.ts']);
    expect(sanitized!.fileReviews['src/a.ts'].map((item) => item.id)).toEqual(['ok']);
    expect(sanitized!.activeFile).toBe('src/a.ts');
  });

  it('T-RVDP4 去抖合并：300ms 内连续 3 次只落最后一次', () => {
    vi.useFakeTimers();
    localStorage.setItem(reviewDraftKey('r1'), envelope({ reviewId: 'r1' }));
    scheduleReviewDraft('r1', state({ summary: '1' }));
    scheduleReviewDraft('r1', state({ summary: '2' }));
    scheduleReviewDraft('r1', state({ summary: '3' }));
    expect(JSON.parse(localStorage.getItem(reviewDraftKey('r1'))!).summary).toBe('总体意见');
    vi.advanceTimersByTime(REVIEW_DRAFT_DEBOUNCE_MS);
    expect(JSON.parse(localStorage.getItem(reviewDraftKey('r1'))!).summary).toBe('3');
  });

  it('T-RVDP5 强制 flush：立即落盘', () => {
    vi.useFakeTimers();
    scheduleReviewDraft('r1', state({ summary: 'flushed' }));
    flushReviewDraft('r1');
    expect(JSON.parse(localStorage.getItem(reviewDraftKey('r1'))!).summary).toBe('flushed');
    vi.advanceTimersByTime(REVIEW_DRAFT_DEBOUNCE_MS);
    // flush 后计时器已取消，不重复写入
    expect(JSON.parse(localStorage.getItem(reviewDraftKey('r1'))!).summary).toBe('flushed');
  });

  it('T-RVDP6 清理防复活：取消在途后不再写入；再次 schedule 可正常落盘', () => {
    vi.useFakeTimers();
    scheduleReviewDraft('r1', state({ summary: 'stale' }));
    cancelScheduledReviewDraft('r1');
    vi.advanceTimersByTime(REVIEW_DRAFT_DEBOUNCE_MS);
    expect(localStorage.getItem(reviewDraftKey('r1'))).toBeNull();

    scheduleReviewDraft('r1', state({ summary: 'fresh' }));
    vi.advanceTimersByTime(REVIEW_DRAFT_DEBOUNCE_MS);
    expect(JSON.parse(localStorage.getItem(reviewDraftKey('r1'))!).summary).toBe('fresh');
  });

  it('T-RVDP7 TTL：过期键删除，仅枚举前缀键', () => {
    const now = Date.now();
    localStorage.setItem('auth_token', 'token');
    localStorage.setItem('kb-doc-draft:kb:path', '{"content":"x"}');
    localStorage.setItem(reviewDraftKey('expired'), envelope({ reviewId: 'expired', updatedAt: now - REVIEW_DRAFT_TTL_MS - 1 }));
    localStorage.setItem(reviewDraftKey('alive'), envelope({ reviewId: 'alive', updatedAt: now - 1000 }));

    expect(readReviewDraft('expired', FILES, now)).toBeNull();
    expect(localStorage.getItem(reviewDraftKey('expired'))).toBeNull();

    localStorage.setItem(reviewDraftKey('expired2'), envelope({ reviewId: 'expired2', updatedAt: now - REVIEW_DRAFT_TTL_MS - 1 }));
    expect(pruneExpiredReviewDrafts(now)).toBe(1);
    expect(localStorage.getItem(reviewDraftKey('expired2'))).toBeNull();
    expect(localStorage.getItem(reviewDraftKey('alive'))).toBeTruthy();
    expect(localStorage.getItem('auth_token')).toBe('token');
    expect(localStorage.getItem('kb-doc-draft:kb:path')).toBe('{"content":"x"}');
  });

  it('T-RVDP8 体积上限：超过 256 KiB 不写存储并返回 oversize', () => {
    const huge = 'x'.repeat(REVIEW_DRAFT_MAX_BYTES);
    const result = writeReviewDraft('r1', state({ summary: huge }));
    expect(result).toBe('oversize');
    expect(localStorage.getItem(reviewDraftKey('r1'))).toBeNull();
    expect(getLastReviewDraftWriteResult()).toBe('ok');
  });

  it('T-RVDP9 存储不可用：读取/写入异常降级且不抛错', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceeded');
    });
    expect(writeReviewDraft('r1', state())).toBe('unavailable');

    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readReviewDraft('r1', FILES)).toBeNull();
  });

  it('T-RVDP10 批量清理（存储层）：仅删前缀键 + 取消在途', () => {
    vi.useFakeTimers();
    localStorage.setItem('auth_token', 'token');
    localStorage.setItem('kb-doc-draft:kb:path', 'x');
    localStorage.setItem(reviewDraftKey('r1'), envelope({ reviewId: 'r1' }));
    localStorage.setItem(reviewDraftKey('r2'), envelope({ reviewId: 'r2' }));
    scheduleReviewDraft('r2', state({ summary: 'pending' }));

    clearAllReviewDraftStorage();
    expect(localStorage.getItem(reviewDraftKey('r1'))).toBeNull();
    expect(localStorage.getItem(reviewDraftKey('r2'))).toBeNull();
    expect(localStorage.getItem('auth_token')).toBe('token');
    expect(localStorage.getItem('kb-doc-draft:kb:path')).toBe('x');
    vi.advanceTimersByTime(REVIEW_DRAFT_DEBOUNCE_MS);
    expect(localStorage.getItem(reviewDraftKey('r2'))).toBeNull();
  });

  it('T-RVDP11 信封 reviewId 一致性：与键不匹配丢弃（防串稿）', () => {
    localStorage.setItem(reviewDraftKey('r1'), envelope({ reviewId: 'r2' }));
    expect(readReviewDraft('r1', FILES)).toBeNull();
  });

  it('T-RVDP12 测试隔离：reset 清计时器与 pending，不清 localStorage', () => {
    vi.useFakeTimers();
    localStorage.setItem(reviewDraftKey('r1'), envelope({ reviewId: 'r1' }));
    scheduleReviewDraft('r1', state({ summary: 'pending' }));
    resetReviewDraftScheduler();
    vi.advanceTimersByTime(REVIEW_DRAFT_DEBOUNCE_MS);
    expect(JSON.parse(localStorage.getItem(reviewDraftKey('r1'))!).summary).toBe('总体意见');
  });

  it('单个删除取消在途写入', () => {
    vi.useFakeTimers();
    localStorage.setItem(reviewDraftKey('r1'), envelope({ reviewId: 'r1' }));
    scheduleReviewDraft('r1', state({ summary: 'pending' }));
    removeReviewDraft('r1');
    vi.advanceTimersByTime(REVIEW_DRAFT_DEBOUNCE_MS);
    expect(localStorage.getItem(reviewDraftKey('r1'))).toBeNull();
  });
});
