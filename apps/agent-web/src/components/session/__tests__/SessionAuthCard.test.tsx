import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import SessionAuthCard from '../SessionAuthCard';
import { authMethodFormOf } from '../auth-method-form';
import type { AuthMethodInfoData } from '../../../graphql/types';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const methods: AuthMethodInfoData[] = [
  { id: 'env', kind: 'env_var', name: '环境变量', description: '填写 API Key 后完成认证' },
  { id: 'terminal', kind: 'terminal', name: '终端登录', description: '在终端执行 demo login' },
  {
    id: 'oauth',
    kind: 'agent',
    name: '第三方授权',
    description: '在浏览器完成授权',
    url: 'https://example.com/authorize',
  },
  { id: 'legacy', kind: null, name: '未知方式', description: '按说明完成认证' },
];

describe('SessionAuthCard（T-WEB1 / T-WEB2）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-WEB1: 按 kind 渲染三形态 + 未知 kind 降级', () => {
    render(<SessionAuthCard authMethods={methods} onSubmit={vi.fn()} />);

    const env = screen.getByTestId('session-auth-method-env');
    expect(env).toHaveAttribute('data-kind', 'env_var');
    const envInput = within(env).getByTestId('session-auth-input-env');
    expect(envInput).toHaveAttribute('type', 'password');
    expect(within(env).getByTestId('session-auth-submit-env')).toHaveTextContent('提交认证');

    const terminal = screen.getByTestId('session-auth-method-terminal');
    expect(terminal).toHaveAttribute('data-kind', 'terminal');
    expect(within(terminal).getByText('在终端执行 demo login')).toBeInTheDocument();
    expect(within(terminal).getByTestId('session-auth-submit-terminal')).toHaveTextContent('已完成，发起认证');
    expect(within(terminal).getByTestId('session-auth-copy-terminal')).toBeInTheDocument();

    const agent = screen.getByTestId('session-auth-method-oauth');
    expect(agent).toHaveAttribute('data-kind', 'agent');
    const link = within(agent).getByTestId('session-auth-link-oauth');
    expect(link).toHaveAttribute('href', 'https://example.com/authorize');
    expect(link).toHaveAttribute('target', '_blank');
    expect(within(agent).getByTestId('session-auth-submit-oauth')).toHaveTextContent('已完成授权，发起认证');

    const generic = screen.getByTestId('session-auth-method-legacy');
    expect(generic).toHaveAttribute('data-kind', 'unknown');
    expect(within(generic).getByTestId('session-auth-submit-legacy')).toHaveTextContent('发起认证');
  });

  it('T-WEB1b: authMethodFormOf 未知/缺失 kind 归通用形态', () => {
    expect(authMethodFormOf('env_var')).toBe('env_var');
    expect(authMethodFormOf('terminal')).toBe('terminal');
    expect(authMethodFormOf('agent')).toBe('agent');
    expect(authMethodFormOf(null)).toBe('generic');
    expect(authMethodFormOf(undefined)).toBe('generic');
    expect(authMethodFormOf('future_kind')).toBe('generic');
  });

  it('T-WEB2: env_var 提交带 input 且提交后清空（不回显）', () => {
    const onSubmit = vi.fn();
    render(<SessionAuthCard authMethods={[methods[0]]} onSubmit={onSubmit} />);

    const input = screen.getByTestId('session-auth-input-env') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'sk-secret-value' } });
    expect(input.value).toBe('sk-secret-value');

    fireEvent.click(screen.getByTestId('session-auth-submit-env'));

    expect(onSubmit).toHaveBeenCalledWith('env', { value: 'sk-secret-value' });
    expect((screen.getByTestId('session-auth-input-env') as HTMLInputElement).value).toBe('');
  });

  it('T-WEB2b: env_var 空值不可提交', () => {
    const onSubmit = vi.fn();
    render(<SessionAuthCard authMethods={[methods[0]]} onSubmit={onSubmit} />);

    expect(screen.getByTestId('session-auth-submit-env')).toBeDisabled();
    fireEvent.click(screen.getByTestId('session-auth-submit-env'));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('T-WEB2c: 进行中禁用全部提交按钮（防重复提交）', () => {
    render(<SessionAuthCard authMethods={methods} submittingMethodId="terminal" onSubmit={vi.fn()} />);

    expect(screen.getByTestId('session-auth-submit-env')).toBeDisabled();
    expect(screen.getByTestId('session-auth-submit-terminal')).toBeDisabled();
    expect(screen.getByTestId('session-auth-submit-oauth')).toBeDisabled();
    expect(screen.getByTestId('session-auth-submit-terminal')).toHaveTextContent('认证中...');
  });

  it('T-WEB2d: 失败原因原样展示（角色 alert）', () => {
    render(
      <SessionAuthCard authMethods={methods} error="bad credentials" onSubmit={vi.fn()} />,
    );

    const alert = screen.getByTestId('session-auth-error');
    expect(alert).toHaveTextContent('bad credentials');
    expect(alert).toHaveAttribute('role', 'alert');
  });

  it('terminal / agent / 通用形态直接发起认证（不带 input）', () => {
    const onSubmit = vi.fn();
    render(<SessionAuthCard authMethods={methods} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByTestId('session-auth-submit-terminal'));
    expect(onSubmit).toHaveBeenLastCalledWith('terminal');

    fireEvent.click(screen.getByTestId('session-auth-submit-oauth'));
    expect(onSubmit).toHaveBeenLastCalledWith('oauth');

    fireEvent.click(screen.getByTestId('session-auth-submit-legacy'));
    expect(onSubmit).toHaveBeenLastCalledWith('legacy');
  });
});
