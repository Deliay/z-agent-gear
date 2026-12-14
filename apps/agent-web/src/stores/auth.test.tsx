import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { useAuth } from './auth';
import { AuthProvider } from './AuthProvider';
import { addReviewComment, getReviewDraftSnapshot, resetReviewDraftStore } from './review-draft';
import { reviewDraftKey } from '../lib/review-draft';
import type { ReactNode } from 'react';

const { mockUnsubscribePush, mockGetApiBase } = vi.hoisted(() => ({
  mockUnsubscribePush: vi.fn(),
  mockGetApiBase: vi.fn(),
}));

vi.mock('../lib/pwa', () => ({
  unsubscribePush: () => mockUnsubscribePush(),
}));

vi.mock('../lib/api-base', () => ({
  getApiBase: () => mockGetApiBase(),
}));

const originalFetch = globalThis.fetch;

function wrapper({ children }: { children: ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}

describe('useAuth', () => {
  beforeEach(() => {
    localStorage.clear();
    resetReviewDraftStore();
    mockUnsubscribePush.mockReset();
    mockUnsubscribePush.mockResolvedValue(null);
    mockGetApiBase.mockReset();
    mockGetApiBase.mockReturnValue('http://api.test');
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('should start with no user and no token', () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('should login and store token and user', () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    act(() => {
      result.current.login('test-token', {
        id: '1',
        name: 'testuser',
        tenant: { id: 't1', name: 'testuser', type: 'personal', memberCount: 1 },
      });
    });
    expect(result.current.token).toBe('test-token');
    expect(result.current.user).toEqual({
      id: '1',
      name: 'testuser',
      tenant: { id: 't1', name: 'testuser', type: 'personal', memberCount: 1 },
    });
    expect(localStorage.getItem('auth_token')).toBe('test-token');
    expect(JSON.parse(localStorage.getItem('auth_user')!)).toEqual({
      id: '1',
      name: 'testuser',
      tenant: { id: 't1', name: 'testuser', type: 'personal', memberCount: 1 },
    });
  });

  it('should logout and clear token and user', () => {
    const { result } = renderHook(() => useAuth(), { wrapper });
    act(() => {
      result.current.login('test-token', { id: '1', name: 'testuser' });
    });
    expect(result.current.token).toBe('test-token');
    act(() => {
      result.current.logout();
    });
    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    expect(localStorage.getItem('auth_token')).toBeNull();
    expect(localStorage.getItem('auth_user')).toBeNull();
  });

  it('T-RVDP40 登出清理评审草稿（内存 + 本地），保留其他键；SPA 重登不复活', () => {
    localStorage.setItem(reviewDraftKey('r1'), JSON.stringify({
      v: 1,
      reviewId: 'r1',
      fileReviews: {},
      summary: 'x',
      activeFile: null,
      updatedAt: Date.now(),
    }));
    localStorage.setItem('kb-doc-draft:kb:path', 'keep');
    addReviewComment('r1', ['a.ts'], 'a.ts', {
      id: 'c1',
      anchor: { kind: 'code', filePath: 'a.ts', startLine: 1, endLine: 1 },
      body: 'draft',
      createdAt: '',
    });
    const { result } = renderHook(() => useAuth(), { wrapper });

    act(() => {
      result.current.login('token-1', { id: '1', name: 'u1' });
    });
    expect(localStorage.getItem(reviewDraftKey('r1'))).toBeNull();
    expect(localStorage.getItem('kb-doc-draft:kb:path')).toBe('keep');
    expect(getReviewDraftSnapshot('r1', ['a.ts']).fileReviews).toEqual({});

    // 重新写入 → 登出再登入（SPA 不刷新）仍不复活
    addReviewComment('r1', ['a.ts'], 'a.ts', {
      id: 'c2',
      anchor: { kind: 'code', filePath: 'a.ts', startLine: 1, endLine: 1 },
      body: 'draft2',
      createdAt: '',
    });
    act(() => {
      result.current.logout();
    });
    expect(getReviewDraftSnapshot('r1', ['a.ts']).fileReviews).toEqual({});
    act(() => {
      result.current.login('token-2', { id: '2', name: 'u2' });
    });
    expect(getReviewDraftSnapshot('r1', ['a.ts']).fileReviews).toEqual({});
  });

  it('should restore token and user from localStorage on mount', () => {
    localStorage.setItem('auth_token', 'stored-token');
    localStorage.setItem('auth_user', JSON.stringify({ id: '1', name: 'stored-user' }));
    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.token).toBe('stored-token');
    expect(result.current.user).toEqual({ id: '1', name: 'stored-user' });
  });

  it('should map legacy username to name when restoring an old login state', () => {
    localStorage.setItem('auth_token', 'legacy-token');
    localStorage.setItem('auth_user', JSON.stringify({ id: '1', username: 'legacy-user' }));
    const { result } = renderHook(() => useAuth(), { wrapper });
    expect(result.current.user).toEqual({ id: '1', name: 'legacy-user', username: 'legacy-user' });
  });

  it('should throw when used outside AuthProvider', () => {
    expect(() => renderHook(() => useAuth())).toThrow('useAuth must be used within an AuthProvider');
  });

  it('登出时撤销当前浏览器推送订阅并用登出前 token 注销服务端记录', async () => {
    mockUnsubscribePush.mockResolvedValue('https://push.example/1');
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const { result } = renderHook(() => useAuth(), { wrapper });

    act(() => {
      result.current.login('token-a', { id: 'a', name: 'A' });
    });
    act(() => {
      result.current.logout();
    });

    expect(result.current.token).toBeNull();
    expect(localStorage.getItem('auth_token')).toBeNull();
    await waitFor(() => expect(mockUnsubscribePush).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://api.test/graphql');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token-a');
    expect(init.body).toContain('unregisterPushSubscription');
    expect(init.body).toContain('https://push.example/1');
  });

  it('切换账号时撤销旧账号订阅（本地无订阅则不请求服务端）', async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const { result } = renderHook(() => useAuth(), { wrapper });

    act(() => {
      result.current.login('token-a', { id: 'a', name: 'A' });
    });
    expect(mockUnsubscribePush).not.toHaveBeenCalled();

    act(() => {
      result.current.login('token-b', { id: 'b', name: 'B' });
    });

    await waitFor(() => expect(mockUnsubscribePush).toHaveBeenCalledTimes(1));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.token).toBe('token-b');
  });

  it('撤销订阅失败不得阻断登出', async () => {
    mockUnsubscribePush.mockRejectedValue(new Error('sw unavailable'));
    const { result } = renderHook(() => useAuth(), { wrapper });

    act(() => {
      result.current.login('token-a', { id: 'a', name: 'A' });
    });
    act(() => {
      result.current.logout();
    });

    expect(result.current.token).toBeNull();
    expect(result.current.user).toBeNull();
    await waitFor(() => expect(mockUnsubscribePush).toHaveBeenCalled());
  });
});
