// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  toast.error.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('apollo 鉴权失效清理（T-RVDP41）', () => {
  it('Not authenticated：跳转前清空评审草稿（内存 + 本地）与凭据', async () => {
    const store = await import('../../stores/review-draft');
    const draft = await import('../review-draft');
    store.resetReviewDraftStore();
    localStorage.setItem(
      draft.reviewDraftKey('r1'),
      JSON.stringify({
        v: 1,
        reviewId: 'r1',
        fileReviews: {},
        summary: '',
        activeFile: null,
        updatedAt: Date.now(),
      }),
    );
    localStorage.setItem('auth_token', 'token');
    localStorage.setItem('auth_user', '{}');
    store.addReviewComment('r1', ['a.ts'], 'a.ts', {
      id: 'c1',
      anchor: { kind: 'code', filePath: 'a.ts', startLine: 1, endLine: 1 },
      body: 'draft',
      createdAt: '',
    });
    expect(store.getReviewDraftSnapshot('r1', ['a.ts']).fileReviews['a.ts']).toHaveLength(1);

    const apollo = await import('../apollo');
    expect(() => apollo.handleNotAuthenticated()).not.toThrow();

    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('auth_user')).toBeNull();
    expect(localStorage.getItem(draft.reviewDraftKey('r1'))).toBeNull();
    expect(store.getReviewDraftSnapshot('r1', ['a.ts']).fileReviews).toEqual({});
    expect(toast.error).toHaveBeenCalledWith('Session expired. Please login again.');
  });

  it('重复拦截只执行一次（isRedirecting 守卫）', async () => {
    const apollo = await import('../apollo');
    apollo.handleNotAuthenticated();
    apollo.handleNotAuthenticated();
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});
