import type { ComponentProps } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SessionAuthPopover from '../SessionAuthPopover';
import type { AuthMethodInfoData } from '../../../graphql/types';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

const methods: AuthMethodInfoData[] = [
  { id: 'env', kind: 'env_var', name: '环境变量', description: '填写 API Key' },
  { id: 'terminal', kind: 'terminal', name: '终端登录', description: '在终端执行 demo login' },
  {
    id: 'oauth',
    kind: 'agent',
    name: '第三方授权',
    description: '在浏览器完成授权',
    url: 'https://example.com/authorize',
  },
];

function renderPopover(overrides: Partial<ComponentProps<typeof SessionAuthPopover>> = {}) {
  return render(
    <SessionAuthPopover
      authRequired
      authMethods={methods}
      onSubmit={vi.fn()}
      {...overrides}
    />,
  );
}

function hoverBadge() {
  fireEvent.pointerEnter(screen.getByTestId('session-auth-status-badge'), { pointerType: 'mouse' });
}

describe('SessionAuthPopover（T-HAO-WEB1~8）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-HAO-WEB1: 未登录默认不弹出，徽标携带对话框语义', () => {
    renderPopover();

    const badge = screen.getByTestId('session-auth-status-badge');
    expect(badge).toHaveTextContent('未登录');
    expect(badge).toHaveAttribute('title', '未登录');
    expect(badge).toHaveAttribute('aria-haspopup', 'dialog');
    expect(badge).toHaveAttribute('aria-expanded', 'false');
    expect(badge).toHaveAttribute('data-auth-required', 'true');
    expect(screen.queryByTestId('session-auth-popover')).toBeNull();
    expect(screen.queryByTestId('session-auth-card')).toBeNull();
  });

  it('T-HAO-WEB2: 悬停弹出、移出收起；指针进入浮层保持打开', async () => {
    renderPopover();

    hoverBadge();
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();
    expect(screen.getByTestId('session-auth-status-badge')).toHaveAttribute('aria-expanded', 'true');

    // 移出徽标、进入浮层：悬停桥保持打开
    fireEvent.pointerLeave(screen.getByTestId('session-auth-status-badge'), { pointerType: 'mouse' });
    fireEvent.pointerEnter(screen.getByTestId('session-auth-popover-body'), { pointerType: 'mouse' });
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    // 离开浮层：收起
    fireEvent.pointerLeave(screen.getByTestId('session-auth-popover-body'), { pointerType: 'mouse' });
    await waitFor(() => expect(screen.queryByTestId('session-auth-popover')).toBeNull());
  });

  it('T-HAO-WEB3: 点按切换弹出/收起，点按外部收起', async () => {
    renderPopover();
    const badge = screen.getByTestId('session-auth-status-badge');

    fireEvent.click(badge);
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    fireEvent.click(badge);
    expect(screen.queryByTestId('session-auth-popover')).toBeNull();

    fireEvent.click(badge);
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByTestId('session-auth-popover')).toBeNull());
  });

  it('T-HAO-WEB4: 键盘聚焦弹出、Esc 收起并回焦；浮层内点击不误关；失焦收起', async () => {
    renderPopover();
    const badge = screen.getByTestId('session-auth-status-badge');

    fireEvent.focus(badge);
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    // 浮层内按下鼠标不关闭（点击内部控件不误关）
    fireEvent.mouseDown(screen.getByTestId('session-auth-popover-body'));
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    fireEvent.keyDown(screen.getByTestId('session-auth-popover-body'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('session-auth-popover')).toBeNull());
    expect(document.activeElement).toBe(badge);

    // 重新聚焦 → 失焦到外部收起
    fireEvent.focus(badge);
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();
    fireEvent.blur(badge, { relatedTarget: document.body });
    await waitFor(() => expect(screen.queryByTestId('session-auth-popover')).toBeNull());
  });

  it('T-HAO-WEB5: 文案矩阵：未登录（徽标/浮层标题/aria）与已认证', () => {
    const { rerender } = renderPopover();
    hoverBadge();
    expect(screen.getByRole('dialog', { name: '未登录' })).toBeInTheDocument();
    expect(screen.getByTestId('session-auth-card')).toHaveAttribute('aria-label', '未登录');
    expect(screen.getByRole('heading', { name: '未登录' })).toBeInTheDocument();

    rerender(<SessionAuthPopover authRequired={false} authMethods={methods} onSubmit={vi.fn()} />);
    const authedBadge = screen.getByTestId('session-auth-status-badge');
    expect(authedBadge).toHaveTextContent('已认证');
    expect(authedBadge).toHaveAttribute('title', '已认证');
    expect(authedBadge).toHaveAttribute('data-auth-required', 'false');
    expect(screen.queryByTestId('session-auth-popover')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('T-HAO-WEB6: 认证成功徽标翻「已认证」并收起；后到 authRequired=true 不自动弹出', () => {
    const { rerender } = renderPopover();
    hoverBadge();
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    rerender(<SessionAuthPopover authRequired={false} authMethods={methods} onSubmit={vi.fn()} />);
    expect(screen.getByTestId('session-auth-status-badge')).toHaveTextContent('已认证');
    expect(screen.queryByTestId('session-auth-popover')).toBeNull();

    // 登出/后到 auth:required：只翻「未登录」，不自动重开
    rerender(<SessionAuthPopover authRequired authMethods={methods} onSubmit={vi.fn()} />);
    expect(screen.getByTestId('session-auth-status-badge')).toHaveTextContent('未登录');
    expect(screen.queryByTestId('session-auth-popover')).toBeNull();
  });

  it('T-HAO-WEB7: 失败原因持久、重开可见；进行中按钮禁用且能力零退化', async () => {
    const onSubmit = vi.fn();
    const { rerender } = renderPopover({ error: 'bad credentials', submittingMethodId: 'env', onSubmit });

    hoverBadge();
    expect(screen.getByTestId('session-auth-error')).toHaveTextContent('bad credentials');
    const submit = screen.getByTestId('session-auth-submit-env');
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('认证中...');

    fireEvent.click(screen.getByTestId('session-auth-submit-terminal'));
    expect(onSubmit).not.toHaveBeenCalled();

    // 进行中移开可收起，重开仍是最新状态
    fireEvent.pointerLeave(screen.getByTestId('session-auth-status-badge'), { pointerType: 'mouse' });
    await waitFor(() => expect(screen.queryByTestId('session-auth-card')).toBeNull());

    rerender(
      <SessionAuthPopover authRequired authMethods={methods} error="bad credentials" onSubmit={onSubmit} />,
    );
    hoverBadge();
    expect(screen.getByTestId('session-auth-error')).toHaveTextContent('bad credentials');
    expect(screen.getByTestId('session-auth-submit-terminal')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('session-auth-submit-terminal'));
    expect(onSubmit).toHaveBeenCalledWith('terminal');
  });

  it('T-HAO-WEB8: 无 authMethods 零展示；浮层具备防遮挡/防溢出约束', () => {
    const { container } = render(
      <SessionAuthPopover authRequired authMethods={[]} onSubmit={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();

    renderPopover();
    hoverBadge();
    const popover = screen.getByTestId('session-auth-popover');
    expect(popover).toHaveAttribute('role', 'dialog');
    expect(popover).toHaveAttribute('data-side', 'bottom');
    expect(popover.className).toContain('max-w-[calc(100vw-2rem)]');
    expect(popover.className).toContain('w-80');
    expect(screen.getByTestId('session-auth-popover-body').className).toContain('max-h-[70vh]');
    expect(screen.getByTestId('session-auth-popover-body').className).toContain('overflow-y-auto');
  });
});
