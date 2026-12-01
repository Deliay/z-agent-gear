import { describe, it, expect } from 'vitest';
import { gql } from '@apollo/client';
import { Route, Routes } from 'react-router-dom';
import LoginPage from './LoginPage';
import { ADMIN_LOGIN } from '@/graphql/mutations';
import { ADMIN_TOKEN_KEY } from '@/lib/storage-keys';
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
  expectElementWithinViewport,
} from '@/test/browser';

const ADMIN_AUTH_PROVIDERS = gql`
  query AdminAuthProviders {
    adminAuthProviders {
      id
      type
      displayName
    }
  }
`;

const emptyProvidersMock = {
  request: { query: ADMIN_AUTH_PROVIDERS },
  result: { data: { adminAuthProviders: [] } },
};

describe('Admin LoginPage (real Chromium browser)', () => {
  it('在桌面端与 320px 超窄移动端均无横向溢出且登录卡片居中不越界', async () => {
    await setViewport('DESKTOP');
    const screen = await renderWithProviders(<LoginPage />, {
      initialEntries: ['/login'],
      mocks: [emptyProvidersMock],
    });

    await expect.element(screen.getByText('管理后台登录')).toBeVisible();
    expectNoHorizontalOverflow();

    await setViewport('MOBILE_NARROW');
    expectNoHorizontalOverflow();
    const submitBtn = screen.getByRole('button', { name: '登录' }).element() as HTMLElement;
    expectElementWithinViewport(submitBtn);
  });

  it('管理员登录失败展示错误告警，登录成功后持久化 token 并跳转到模型页', async () => {
    await setViewport('DESKTOP');
    const screen = await renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/models" element={<div data-testid="models-landing">模型管理</div>} />
      </Routes>,
      {
        initialEntries: ['/login'],
        mocks: [
          emptyProvidersMock,
          {
            request: {
              query: ADMIN_LOGIN,
              variables: { username: 'admin', password: 'bad' },
            },
            error: new Error('Invalid credentials'),
          },
          {
            request: {
              query: ADMIN_LOGIN,
              variables: { username: 'admin', password: 'good-password' },
            },
            result: {
              data: {
                adminLogin: {
                  token: 'admin-jwt-token',
                  admin: {
                    id: 'a-1',
                    username: 'admin',
                    mustChangePassword: false,
                  },
                },
              },
            },
          },
        ],
      },
    );

    await screen.getByLabelText('用户名').fill('admin');
    await screen.getByLabelText('密码').fill('bad');
    await screen.getByRole('button', { name: '登录' }).click();
    await expect.element(screen.getByRole('alert')).toHaveTextContent('Invalid credentials');

    await screen.getByLabelText('密码').fill('good-password');
    await screen.getByRole('button', { name: '登录' }).click();
    await expect.element(screen.getByTestId('models-landing')).toHaveTextContent('模型管理');
    expect(localStorage.getItem(ADMIN_TOKEN_KEY)).toBe('admin-jwt-token');
  });
});
