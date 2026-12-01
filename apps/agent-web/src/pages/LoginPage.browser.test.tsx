import { describe, it, expect } from 'vitest';
import { gql } from '@apollo/client';
import { Route, Routes } from 'react-router-dom';
import LoginPage from './LoginPage';
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
  expectElementWithinViewport,
} from '@/test/browser';

const AUTH_PROVIDERS_QUERY = gql`
  query AuthProviders {
    authProviders {
      id
      type
      displayName
    }
  }
`;

const LOGIN_MUTATION = gql`
  mutation Login($username: String!, $password: String!) {
    login(username: $username, password: $password) {
      token
      user {
        id
        name
        tenant {
          id
          name
          type
          memberCount
        }
      }
    }
  }
`;

const emptyProvidersMock = {
  request: { query: AUTH_PROVIDERS_QUERY },
  result: { data: { authProviders: [] } },
};

describe('LoginPage (real Chromium browser)', () => {
  it('桌面端展示双栏品牌画布，移动端折叠左栏且无横向溢出', async () => {
    await setViewport('DESKTOP');
    const screen = await renderWithProviders(<LoginPage />, {
      initialEntries: ['/login'],
      mocks: [emptyProvidersMock],
    });

    const aside = screen.container.querySelector('aside');
    expect(aside).not.toBeNull();
    expect(getComputedStyle(aside!).display).toBe('flex');
    expect(aside!.getBoundingClientRect().width).toBeGreaterThan(300);
    expectNoHorizontalOverflow();

    // 切换到移动端标准视口（390px）
    await setViewport('MOBILE');
    expect(getComputedStyle(aside!).display).toBe('none');
    expectNoHorizontalOverflow();

    // 切换到超窄视口（320px）验证卡片完全落在视口内
    await setViewport('MOBILE_NARROW');
    expectNoHorizontalOverflow();
    const submitBtn = screen.getByRole('button', { name: '登录控制台' }).element() as HTMLElement;
    expectElementWithinViewport(submitBtn);
  });

  it('登录失败时在真实表单提交后展示错误告警', async () => {
    await setViewport('DESKTOP');
    const screen = await renderWithProviders(<LoginPage />, {
      initialEntries: ['/login'],
      mocks: [
        emptyProvidersMock,
        {
          request: {
            query: LOGIN_MUTATION,
            variables: { username: 'alice', password: 'wrong-password' },
          },
          error: new Error('用户名或密码错误'),
        },
      ],
    });

    await screen.getByLabelText('用户名 / 邮箱').fill('alice');
    await screen.getByLabelText('密码').fill('wrong-password');
    await screen.getByRole('button', { name: '登录控制台' }).click();

    await expect.element(screen.getByRole('alert')).toHaveTextContent('用户名或密码错误');
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('登录成功后持久化 token 并跳转到首页路由', async () => {
    await setViewport('DESKTOP');
    const screen = await renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<div data-testid="home-landing">控制台首页</div>} />
      </Routes>,
      {
        initialEntries: ['/login'],
        mocks: [
          emptyProvidersMock,
          {
            request: {
              query: LOGIN_MUTATION,
              variables: { username: 'alice', password: 'correct-password' },
            },
            result: {
              data: {
                login: {
                  token: 'jwt-mock-token',
                  user: {
                    id: 'u-1',
                    name: 'Alice',
                    tenant: {
                      id: 't-1',
                      name: 'Alice 个人空间',
                      type: 'personal',
                      memberCount: 1,
                    },
                  },
                },
              },
            },
          },
        ],
      },
    );

    await screen.getByLabelText('用户名 / 邮箱').fill('alice');
    await screen.getByLabelText('密码').fill('correct-password');
    await screen.getByRole('button', { name: '登录控制台' }).click();

    await expect.element(screen.getByTestId('home-landing')).toHaveTextContent('控制台首页');
    expect(localStorage.getItem('auth_token')).toBe('jwt-mock-token');
  });

  it('第三方登录按钮在窄视口下正常渲染且不造成横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    const screen = await renderWithProviders(<LoginPage />, {
      initialEntries: ['/login'],
      mocks: [
        {
          request: { query: AUTH_PROVIDERS_QUERY },
          result: {
            data: {
              authProviders: [
                { id: 'p1', type: 'oidc', displayName: '企业统一身份认证 SSO' },
                { id: 'p2', type: 'github_oauth', displayName: 'GitHub' },
              ],
            },
          },
        },
      ],
    });

    await expect
      .element(screen.getByRole('button', { name: '使用 企业统一身份认证 SSO 登录' }))
      .toBeVisible();
    await expect.element(screen.getByRole('button', { name: '使用 GitHub 登录' })).toBeVisible();
    expectNoHorizontalOverflow();
  });
});
