import { useState, type ReactNode } from 'react';
import { AuthContext, type User } from './auth';
import { resetWorkspaceStore } from './workspace';
import { clearAllReviewDrafts } from './review-draft';
import { unsubscribePush } from '../lib/pwa';
import { getApiBase } from '../lib/api-base';
import { logger } from '../lib/logger';

function restoreUser(): User | null {
  const raw = localStorage.getItem('auth_user');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as User & { username?: string };
    // 升级前持久化的登录态只有 username：按迁移后语义（name=原 username）回填展示名
    if (!parsed.name && parsed.username) parsed.name = parsed.username;
    return parsed;
  } catch { return null; }
}

const COOKIE_OPTIONS = 'path=/; max-age=86400; SameSite=Lax';

function setTokenCookie(value: string) {
  document.cookie = `token=${value}; ${COOKIE_OPTIONS}`;
}

function clearTokenCookie() {
  document.cookie = 'token=; path=/; max-age=0';
}

const UNREGISTER_PUSH_MUTATION = `mutation UnregisterPushSubscription($endpoint: String!) {
  unregisterPushSubscription(endpoint: $endpoint)
}`;

/**
 * 登出/切换账号时撤销当前浏览器的推送订阅（best-effort，失败静默）。
 *
 * 时序：先注销本地订阅止血；再用「登出前的 token」显式鉴权调用后端注销，
 * 避免 authLink 读取 localStorage 时 token 已被清除。请求不阻塞登出。
 */
function revokeBrowserPushSubscription(token: string): void {
  void (async () => {
    try {
      const endpoint = await unsubscribePush();
      if (!endpoint) return;
      // 启动期已完成解析（lastResolved/cached），同步取 API 基址；无则退回同源 /graphql。
      const apiBase = getApiBase();
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(3000)
          : undefined;
      const response = await fetch(`${apiBase}/graphql`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          query: UNREGISTER_PUSH_MUTATION,
          variables: { endpoint },
        }),
        signal,
      });
      if (!response.ok) {
        logger.warn({ status: response.status }, '[auth] unregister push subscription failed');
      }
    } catch (error) {
      logger.warn({ err: error }, '[auth] revoke browser push subscription failed');
    }
  })();
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUserState] = useState<User | null>(() => restoreUser());
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('auth_token'));
  const [loading] = useState(false);

  const login = (newToken: string, newUser: User) => {
    // 切换账号：撤销旧账号在该浏览器的推送订阅，避免跨账号推送泄露
    if (token) revokeBrowserPushSubscription(token);
    // 切换账号：先清空上一个账号的工作区上下文，随后由 myWorkspaces 同步重建
    resetWorkspaceStore();
    // #757 D3：同时清空评审草稿（内存 store + 本地前缀键），避免 SPA 切号后旧草稿复活
    clearAllReviewDrafts();
    localStorage.setItem('auth_token', newToken);
    localStorage.setItem('auth_user', JSON.stringify(newUser));
    setTokenCookie(newToken);
    setToken(newToken);
    setUserState(newUser);
  };

  const logout = () => {
    // 撤销当前浏览器的推送订阅（本地立即止血 + 服务端按旧 token 注销），失败静默
    if (token) revokeBrowserPushSubscription(token);
    resetWorkspaceStore();
    // #757 D3：登出不刷新页面，必须同时清空内存 store 与本地草稿
    clearAllReviewDrafts();
    localStorage.removeItem('auth_token');
    localStorage.removeItem('auth_user');
    clearTokenCookie();
    setToken(null);
    setUserState(null);
  };

  const setUser = (newUser: User) => {
    localStorage.setItem('auth_user', JSON.stringify(newUser));
    setUserState(newUser);
  };

  return (
    <AuthContext.Provider value={{ user, token, loading, login, logout, setUser }}>
      {children}
    </AuthContext.Provider>
  );
}
