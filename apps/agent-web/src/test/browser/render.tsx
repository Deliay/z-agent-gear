import type { ReactElement, ReactNode } from 'react';
import { MemoryRouter, type MemoryRouterProps } from 'react-router-dom';
import type { ApolloCache } from '@apollo/client/cache';
import type { ApolloLink } from '@apollo/client/link';
import type { MockLink } from '@apollo/client/testing';
import { MockedProvider } from '@apollo/client/testing/react';
import { Toaster } from 'sonner';
import { render, type ComponentRenderOptions, type RenderResult } from 'vitest-browser-react';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { AuthProvider } from '@/stores/AuthProvider';
import type { User } from '@/stores/auth';
import { TooltipProvider } from '@/components/ui/tooltip';

export interface RenderWithProvidersOptions extends Omit<ComponentRenderOptions, 'wrapper'> {
  /** 路由初始历史栈，默认 ['/'] */
  initialEntries?: MemoryRouterProps['initialEntries'];
  /** Apollo MockedProvider 的 GraphQL Mock 响应列表 */
  mocks?: ReadonlyArray<MockLink.MockedResponse<Record<string, unknown>, Record<string, unknown>>>;
  /** 可选自定义 ApolloLink（与 mocks 二选一，适合复杂动态 Mock 场景） */
  link?: ApolloLink;
  /** 可选自定义 ApolloCache */
  cache?: ApolloCache;
  /** 预置认证态（挂载前写入 localStorage，供 AuthProvider 恢复） */
  auth?: {
    token: string;
    user: User;
  };
  /** 预置主题（挂载前写入 localStorage） */
  theme?: 'light' | 'dark' | 'system';
  /** 是否挂载 sonner Toaster，默认 true */
  withToaster?: boolean;
}

/**
 * 在真实 Chromium 浏览器中挂载组件，统一注入：
 * - Apollo MockedProvider（支持 mocks 或自定义 link）
 * - MemoryRouter
 * - ThemeProvider
 * - AuthProvider
 * - TooltipProvider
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
    theme,
    withToaster = true,
    ...renderOptions
  } = options;

  if (theme) {
    localStorage.setItem('theme', theme);
  }
  if (auth) {
    localStorage.setItem('auth_token', auth.token);
    localStorage.setItem('auth_user', JSON.stringify(auth.user));
  }

  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MockedProvider mocks={link ? undefined : mocks} link={link} cache={cache}>
        <MemoryRouter initialEntries={initialEntries}>
          <ThemeProvider>
            <AuthProvider>
              {withToaster && <Toaster position="top-right" />}
              <TooltipProvider>{children}</TooltipProvider>
            </AuthProvider>
          </ThemeProvider>
        </MemoryRouter>
      </MockedProvider>
    );
  }

  return render(ui, { wrapper: Wrapper, ...renderOptions });
}
