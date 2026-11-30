import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '../stores/AuthProvider';
import { ThemeProvider } from '../contexts/ThemeContext';
import LoginPage from './LoginPage';

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
}));

vi.mock('@apollo/client', () => ({
  gql: vi.fn(() => ''),
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: vi.fn(() => [
    vi.fn(),
    { loading: false, error: undefined, data: undefined },
  ]),
  useQuery: mocks.useQuery,
}));

function renderLogin(entry = '/login') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <ThemeProvider>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </ThemeProvider>
    </MemoryRouter>,
  );
}

describe('LoginPage', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mocks.useQuery.mockReturnValue({
      data: { authProviders: [] },
      loading: false,
      error: undefined,
    });
  });

  it('should render login form', () => {
    renderLogin();
    expect(screen.getByRole('button', { name: '登录控制台' })).toBeDefined();
    expect(screen.getByLabelText('用户名 / 邮箱')).toBeDefined();
    expect(screen.getByLabelText('密码')).toBeDefined();
  });

  it('D-14：登录文案统一为「用户名 / 邮箱」「登录控制台」并展示 AUTH v2 角标', () => {
    renderLogin();
    expect(screen.getByText('用户名 / 邮箱')).toBeDefined();
    expect(screen.getByRole('button', { name: '登录控制台' })).toBeDefined();
    expect(screen.getByText('AUTH v2')).toBeDefined();
  });

  it('D-13：左栏渲染节点实时拓扑装饰卡、版本胶囊与 MESH READY 状态胶囊', () => {
    renderLogin();
    expect(screen.getByText('v0.9.4-preview')).toBeDefined();
    expect(screen.getByText('MESH READY')).toBeDefined();
    expect(screen.getByText('节点实时拓扑')).toBeDefined();
    expect(screen.getByText(/ACTIVE TOPOLOGY/)).toBeDefined();
    expect(screen.getByText('MacBook Pro 宿主')).toBeDefined();
    expect(screen.getByText('Cloud Runner #04')).toBeDefined();
    expect(screen.getByText('DAG 调度通道: READY')).toBeDefined();
  });

  it('should not expose any registration entry (注册已硬关闭)', () => {
    renderLogin();
    expect(screen.queryByText(/注册/)).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText(/没有账号/)).toBeNull();
  });

  it('should render enabled third-party providers as login buttons', () => {
    mocks.useQuery.mockReturnValue({
      data: {
        authProviders: [
          { id: 'p1', type: 'oidc', displayName: '公司 SSO' },
          { id: 'p2', type: 'github_oauth', displayName: 'GitHub' },
        ],
      },
      loading: false,
      error: undefined,
    });
    renderLogin();
    expect(screen.getByRole('button', { name: '使用 公司 SSO 登录' })).toBeDefined();
    expect(screen.getByRole('button', { name: '使用 GitHub 登录' })).toBeDefined();
  });

  it('should silently fall back to password login when provider query fails', () => {
    mocks.useQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: new Error('network'),
    });
    renderLogin();
    expect(screen.getByRole('button', { name: '登录控制台' })).toBeDefined();
    expect(screen.queryByText('或使用第三方帐号登录')).toBeNull();
  });

  it('T-AUTH-CARD: 居中单卡片 max-w-[400px]，第三方登录按钮统一样式且无注册入口', () => {
    mocks.useQuery.mockReturnValue({
      data: {
        authProviders: [
          { id: 'p1', type: 'oidc', displayName: '公司 SSO' },
          { id: 'p2', type: 'github_oauth', displayName: 'GitHub' },
        ],
      },
      loading: false,
      error: undefined,
    });
    const { container } = renderLogin();

    const card = container.querySelector('.max-w-\\[400px\\]');
    expect(card).not.toBeNull();
    expect(card?.className).toContain('w-full');
    // 桌面端 50/50 分栏 + 右侧卡片区居中
    expect(container.firstElementChild?.className).toContain('lg:grid-cols-2');
    expect(card?.parentElement?.className).toContain('justify-center');

    const oidc = screen.getByRole('button', { name: '使用 公司 SSO 登录' });
    const github = screen.getByRole('button', { name: '使用 GitHub 登录' });
    for (const button of [oidc, github]) {
      expect(button.className).toContain('w-full');
      expect(button.className).toContain('border');
    }
    expect(screen.queryByText(/注册/)).toBeNull();
  });

  it.each([
    ['access_denied', '已取消授权'],
    ['invalid_state', '登录状态已过期，请重试'],
    ['provider_error', '第三方登录服务不可用，请稍后重试'],
    ['provider_unavailable', '该登录方式已停用'],
    ['provision_failed', '账户开通失败，请联系管理员'],
    ['unknown_code', 'unknown_code'],
  ])('should map oauth error %s to friendly text', (code, expected) => {
    renderLogin(`/login?error=${code}`);
    expect(screen.getByRole('alert').textContent).toContain(expected);
  });
});
