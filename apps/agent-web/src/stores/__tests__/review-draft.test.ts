// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  addReviewComment,
  clearAllReviewDrafts,
  clearReviewDraft,
  enterReviewDraftProtection,
  getReviewDraftSnapshot,
  removeReviewComment,
  resetReviewDraftStore,
  setReviewDraftSummary,
  subscribeReviewDraft,
  updateReviewComment,
  useReviewDraft,
} from '../review-draft';
import { readReviewDraft, reviewDraftKey, type ReviewDraftState } from '../../lib/review-draft';
import type { ReviewComment } from '../../lib/preview/types';

const FILES = ['src/a.ts'];

function comment(id: string, body = 'body'): ReviewComment {
  return {
    id,
    anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 1, endLine: 1 },
    body,
    createdAt: '2026-12-14T00:00:00Z',
  };
}

function seedLocal(reviewId: string, state: ReviewDraftState, updatedAt = Date.now()): void {
  localStorage.setItem(
    reviewDraftKey(reviewId),
    JSON.stringify({ v: 1, reviewId, ...state, updatedAt }),
  );
}

beforeEach(() => {
  localStorage.clear();
  resetReviewDraftStore();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('review-draft store（T-RVDP13~18、45）', () => {
  it('T-RVDP13 按 reviewId 隔离：批注 / 总体意见互不影响；模块级 store 不随组件卸载销毁', () => {
    addReviewComment('r1', FILES, 'src/a.ts', comment('c1', 'r1 comment'));
    setReviewDraftSummary('r1', FILES, 'r1 summary');
    addReviewComment('r2', FILES, 'src/a.ts', comment('c2', 'r2 comment'));
    setReviewDraftSummary('r2', FILES, 'r2 summary');

    const r1 = getReviewDraftSnapshot('r1', FILES);
    const r2 = getReviewDraftSnapshot('r2', FILES);
    expect(r1.fileReviews['src/a.ts'].map((item) => item.body)).toEqual(['r1 comment']);
    expect(r1.summary).toBe('r1 summary');
    expect(r2.fileReviews['src/a.ts'].map((item) => item.body)).toEqual(['r2 comment']);
    expect(r2.summary).toBe('r2 summary');
  });

  it('T-RVDP14 快照稳定与通知：无写入引用不变；写入后引用变化且订阅触发', () => {
    const first = getReviewDraftSnapshot('r1', FILES);
    expect(getReviewDraftSnapshot('r1', FILES)).toBe(first);

    const listener = vi.fn();
    const unsubscribe = subscribeReviewDraft('r1', listener);
    addReviewComment('r1', FILES, 'src/a.ts', comment('c1'));
    expect(listener).toHaveBeenCalledTimes(1);
    const second = getReviewDraftSnapshot('r1', FILES);
    expect(second).not.toBe(first);
    expect(getReviewDraftSnapshot('r1', FILES)).toBe(second);

    unsubscribe();
    addReviewComment('r1', FILES, 'src/a.ts', comment('c2'));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('T-RVDP15 增删改与总体意见均调度持久化', () => {
    vi.useFakeTimers();
    addReviewComment('r1', FILES, 'src/a.ts', comment('c1', 'first'));
    vi.advanceTimersByTime(300);
    expect(readReviewDraft('r1', FILES)?.fileReviews['src/a.ts'][0].body).toBe('first');

    updateReviewComment('r1', FILES, 'src/a.ts', 'c1', 'edited');
    vi.advanceTimersByTime(300);
    expect(readReviewDraft('r1', FILES)?.fileReviews['src/a.ts'][0].body).toBe('edited');

    setReviewDraftSummary('r1', FILES, 'summary');
    vi.advanceTimersByTime(300);
    expect(readReviewDraft('r1', FILES)?.summary).toBe('summary');

    removeReviewComment('r1', FILES, 'src/a.ts', 'c1');
    vi.advanceTimersByTime(300);
    expect(readReviewDraft('r1', FILES)?.fileReviews).toEqual({});
  });

  it('T-RVDP16 hydrate：首次访问读存储并按 files 清洗；损坏/过期按空草稿', () => {
    seedLocal('r1', {
      fileReviews: { 'src/a.ts': [comment('c1')], 'src/removed.ts': [comment('c2')] },
      summary: 'restored',
      activeFile: 'src/removed.ts',
    });
    const snapshot = getReviewDraftSnapshot('r1', FILES);
    expect(snapshot.summary).toBe('restored');
    expect(Object.keys(snapshot.fileReviews)).toEqual(['src/a.ts']);
    expect(snapshot.activeFile).toBe('src/a.ts');

    localStorage.setItem(reviewDraftKey('broken'), '{bad');
    expect(getReviewDraftSnapshot('broken', FILES)).toMatchObject({ summary: '', fileReviews: {}, activeFile: 'src/a.ts' });

    seedLocal('expired', { fileReviews: {}, summary: 'old', activeFile: null }, Date.now() - 8 * 24 * 3600_000);
    expect(getReviewDraftSnapshot('expired', FILES).summary).toBe('');
  });

  it('T-RVDP17 clear 单条：清内存 + 删键 + 通知 + 取消在途；其他 reviewId 不受影响', () => {
    vi.useFakeTimers();
    addReviewComment('r1', FILES, 'src/a.ts', comment('c1'));
    addReviewComment('r2', FILES, 'src/a.ts', comment('c2'));
    vi.advanceTimersByTime(300);
    const listener = vi.fn();
    subscribeReviewDraft('r1', listener);

    addReviewComment('r1', FILES, 'src/a.ts', comment('c3'));
    clearReviewDraft('r1');
    expect(listener).toHaveBeenCalled();
    expect(localStorage.getItem(reviewDraftKey('r1'))).toBeNull();
    expect(getReviewDraftSnapshot('r1', FILES).fileReviews).toEqual({});
    expect(getReviewDraftSnapshot('r2', FILES).fileReviews['src/a.ts']).toHaveLength(1);

    vi.advanceTimersByTime(300);
    expect(localStorage.getItem(reviewDraftKey('r1'))).toBeNull();
  });

  it('T-RVDP18 保护态：editable=false 语义（protection=true），草稿仍可读', () => {
    addReviewComment('r1', FILES, 'src/a.ts', comment('c1', 'keep'));
    enterReviewDraftProtection('r1', FILES);
    const snapshot = getReviewDraftSnapshot('r1', FILES);
    expect(snapshot.protection).toBe(true);
    expect(snapshot.fileReviews['src/a.ts'][0].body).toBe('keep');
  });

  it('T-RVDP43 页面隐藏 / pagehide 立即落盘', () => {
    const onHide = vi.fn();
    renderHook(() => useReviewDraft('r1', FILES));
    act(() => {
      addReviewComment('r1', FILES, 'src/a.ts', comment('c1', 'flush me'));
    });
    expect(readReviewDraft('r1', FILES)).toBeNull();

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(readReviewDraft('r1', FILES)?.fileReviews['src/a.ts'][0].body).toBe('flush me');

    // pagehide 同样立即落盘
    act(() => {
      addReviewComment('r1', FILES, 'src/a.ts', comment('c2', 'pagehide'));
    });
    expect(readReviewDraft('r1', FILES)?.fileReviews['src/a.ts']).toHaveLength(1);
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(readReviewDraft('r1', FILES)?.fileReviews['src/a.ts']).toHaveLength(2);
    onHide.mockRestore();
  });

  it('T-RVDP45 全局清空：内存 + 本地 + 在途 + 订阅通知；reset 不触碰 localStorage', () => {
    vi.useFakeTimers();
    addReviewComment('r1', FILES, 'src/a.ts', comment('c1'));
    addReviewComment('r2', FILES, 'src/a.ts', comment('c2'));
    vi.advanceTimersByTime(300);
    const listener1 = vi.fn();
    const listener2 = vi.fn();
    subscribeReviewDraft('r1', listener1);
    subscribeReviewDraft('r2', listener2);
    addReviewComment('r1', FILES, 'src/a.ts', comment('c3'));
    addReviewComment('r2', FILES, 'src/a.ts', comment('c4'));

    clearAllReviewDrafts();
    expect(listener1).toHaveBeenCalled();
    expect(listener2).toHaveBeenCalled();
    expect(localStorage.getItem(reviewDraftKey('r1'))).toBeNull();
    expect(localStorage.getItem(reviewDraftKey('r2'))).toBeNull();
    expect(getReviewDraftSnapshot('r1', FILES).fileReviews).toEqual({});
    expect(getReviewDraftSnapshot('r2', FILES).fileReviews).toEqual({});
    vi.advanceTimersByTime(300);
    expect(localStorage.getItem(reviewDraftKey('r1'))).toBeNull();

    addReviewComment('r3', FILES, 'src/a.ts', comment('c5'));
    vi.advanceTimersByTime(300);
    expect(localStorage.getItem(reviewDraftKey('r3'))).toBeTruthy();
    resetReviewDraftStore();
    expect(localStorage.getItem(reviewDraftKey('r3'))).toBeTruthy();
  });
});
