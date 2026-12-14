import { ApolloClient, HttpLink, ApolloLink, from } from '@apollo/client';
import { onError } from '@apollo/client/link/error';
import { CombinedGraphQLErrors } from '@apollo/client/errors';
import { toast } from 'sonner';
import { getCurrentWorkspaceId } from '../stores/workspace';
import { clearAllReviewDrafts } from '../stores/review-draft';
import { createAgentGearCache } from './apollo-cache';

let isRedirecting = false;

/**
 * 鉴权失效统一处置（#757 D3）：清评审草稿（内存 + 本地）→ 清凭据 → 跳登录。
 * 导出以便单测直接验证「跳转前内存已清空」。
 */
export function handleNotAuthenticated(): void {
  if (isRedirecting) return;
  isRedirecting = true;
  // 跳转前同步清空评审草稿（内存 + 本地），避免返回后旧草稿复活
  clearAllReviewDrafts();
  localStorage.removeItem('auth_token');
  localStorage.removeItem('auth_user');
  document.cookie = 'token=; path=/; max-age=0';
  toast.error('Session expired. Please login again.');
  window.location.href = '/login';
}

const errorLink = onError(({ error }) => {
  const isAuthError = CombinedGraphQLErrors.is(error)
    && error.errors.some((e) => e.message === 'Not authenticated');

  if (isAuthError) handleNotAuthenticated();
});

const authLink = new ApolloLink((operation, forward) => {
  const token = localStorage.getItem('auth_token');
  operation.setContext(({ headers = {} }: { headers?: Record<string, string> }) => ({
    headers: {
      ...headers,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  }));
  return forward(operation);
});

/**
 * 注入当前租户工作区上下文（多租户二期）。
 * 无选择时不发头 → 服务端回退个人租户全局工作区（与一期行为等价）。
 */
const workspaceLink = new ApolloLink((operation, forward) => {
  const workspaceId = getCurrentWorkspaceId();
  if (!workspaceId) return forward(operation);
  operation.setContext(({ headers = {} }: { headers?: Record<string, string> }) => ({
    headers: {
      ...headers,
      'x-workspace-id': workspaceId,
    },
  }));
  return forward(operation);
});

export function createApolloClient(apiBase: string): ApolloClient {
  const httpLink = new HttpLink({
    uri: `${apiBase}/graphql`,
  });
  return new ApolloClient({
    link: from([errorLink, authLink, workspaceLink, httpLink]),
    cache: createAgentGearCache(),
  });
}
