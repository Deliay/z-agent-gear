import type { ReactElement, ReactNode } from 'react';
import { MemoryRouter, type MemoryRouterProps } from 'react-router-dom';
import type { ApolloCache } from '@apollo/client/cache';
import type { ApolloLink } from '@apollo/client/link';
import type { MockLink } from '@apollo/client/testing';
import { MockedProvider } from '@apollo/client/testing/react';
import { Toaster } from 'sonner';
import { render, type ComponentRenderOptions, type RenderResult } from 'vitest-browser-react';
import { AuthProvider } from '@/stores/AuthProvider';
import type { AdminUser } from '@/stores/auth';
import { ADMIN_TOKEN_KEY, ADMIN_USER_KEY } from '@/lib/storage-keys';

export interface RenderWithProvidersOptions extends Omit<ComponentRenderOptions, 'wrapper'> {
  /** 路由初始历史栈，默认 ['/'] */
  initialEntries?: MemoryRouterProps['initialEntries'];
  /** Apollo MockedProvider 的 GraphQL Mock 响应列表 */
  mocks?: ReadonlyArray<MockLink.MockedResponse<Record<string, unknown>, Record<string, unknown>>>;
  /** 可选自定义 ApolloLink */
  link?: ApolloLink;
  /** 可选自定义 ApolloCache */
  cache?: ApolloCache;
  /** 预置管理员认证态（挂载前写入 localStorage，供 AuthProvider 恢复） */
  auth?: {
    token: string;
    admin: AdminUser;
  };
  /** 是否挂载 sonner Toaster，默认 true */
  withToaster?: boolean;
}

/**
 * 在真实 Chromium 浏览器中挂载管理后台组件，统一注入：
 * - Apollo MockedProvider（支持 mocks 或自定义 link）
 * - MemoryRouter
 * - AuthProvider
 * - Toaster（sonner）
 */
export async function renderWithProviders(
  ui: ReactElement,
  options: RenderWithProvidersOptions = {},
): Promise<RenderResult> {
  const {
    initialEntries = ['/'],
    mocks = [],
    link,
    cache,
    auth,
    withToaster = true,
    ...renderOptions
  } = options;

  if (auth) {
    localStorage.setItem(ADMIN_TOKEN_KEY, auth.token);
    localStorage.setItem(ADMIN_USER_KEY, JSON.stringify(auth.admin));
  }

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MockedProvider mocks={link ? undefined : mocks} link={link} cache={cache}>
        <MemoryRouter initialEntries={initialEntries}>
          <AuthProvider>
            {withToaster && <Toaster position="top-right" />}
            {children}
          </AuthProvider>
        </MemoryRouter>
      </MockedProvider>
    );
  }

  return render(ui, { wrapper: Wrapper, ...renderOptions });
}
