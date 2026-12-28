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

/** 模拟触屏点按：pointerdown(touch) → focus → click（真实移动浏览器顺序） */
function tap(element: HTMLElement) {
  fireEvent.pointerDown(element, { pointerType: 'touch' });
  fireEvent.focus(element);
  fireEvent.click(element);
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

  it('T-HAO-WEB3: 触屏点按切换弹出/收起，点按外部收起', async () => {
    renderPopover();
    const badge = screen.getByTestId('session-auth-status-badge');

    tap(badge);
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    tap(badge);
    expect(screen.queryByTestId('session-auth-popover')).toBeNull();

    tap(badge);
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(screen.queryByTestId('session-auth-popover')).toBeNull());
  });

  it('T-HAO-WEB3b: focus + click 不再双翻转；悬停已打开后点击不关闭；Enter 激活不关闭', async () => {
    renderPopover();
    const badge = screen.getByTestId('session-auth-status-badge');

    // 真实浏览器路径：指针按下 → focus → click（鼠标/触屏）
    fireEvent.pointerDown(badge, { pointerType: 'mouse' });
    fireEvent.focus(badge);
    fireEvent.click(badge);
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    // 悬停打开后点击徽标保持打开
    fireEvent.pointerDown(badge, { pointerType: 'mouse' });
    fireEvent.click(badge);
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    // 键盘 Enter 激活：打开并进入首个可聚焦控件
    fireEvent.keyDown(badge, { key: 'Enter' });
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('session-auth-input-env')).toHaveFocus());
  });

  it('T-HAO-WEB3c: 页面滚动收起，浮层内部滚动不收起', async () => {
    renderPopover();
    hoverBadge();
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    fireEvent.scroll(screen.getByTestId('session-auth-popover-body'));
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    fireEvent.scroll(window);
    await waitFor(() => expect(screen.queryByTestId('session-auth-popover')).toBeNull());
  });

  it('T-HAO-WEB4: 键盘聚焦弹出、Tab 进入首个控件、Esc 收起并回焦；浮层内点击不误关；失焦收起', async () => {
    renderPopover();
    const badge = screen.getByTestId('session-auth-status-badge');

    fireEvent.focus(badge);
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    // Tab 从徽标进入浮层首个可聚焦控件（键盘用户可完成全部认证操作）
    fireEvent.keyDown(badge, { key: 'Tab' });
    await waitFor(() => expect(screen.getByTestId('session-auth-input-env')).toHaveFocus());

    // 浮层内按下鼠标不关闭（点击内部控件不误关）
    fireEvent.mouseDown(screen.getByTestId('session-auth-popover-body'));
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();

    fireEvent.keyDown(screen.getByTestId('session-auth-popover-body'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('session-auth-popover')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(badge));

    // 重新聚焦 → 焦点移到浮层外（如工具栏）收起
    fireEvent.focus(badge);
    expect(screen.getByTestId('session-auth-popover')).toBeInTheDocument();
    fireEvent.blur(screen.getByTestId('session-auth-popover-body'), { relatedTarget: document.body });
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
    expect(screen.getByTestId('session-auth-popover-body').className).toContain('max-h-[calc(var(--app-viewport-height)*0.7)]');
    expect(screen.getByTestId('session-auth-popover-body').className).toContain('overflow-y-auto');
  });

  it('T-HAO-WEB8b: 底部空间不足时真实翻转至上方（data-side 反映几何结果）', () => {
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function getRect() {
      const testId = this.getAttribute('data-testid');
      if (testId === 'session-auth-status-badge') {
        return { top: 680, bottom: 700, left: 100, right: 200, width: 100, height: 20, x: 100, y: 680, toJSON: () => ({}) } as DOMRect;
      }
      if (testId === 'session-auth-popover') {
        return { top: 0, bottom: 200, left: 0, right: 320, width: 320, height: 200, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
      }
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    };

    try {
      renderPopover();
      tap(screen.getByTestId('session-auth-status-badge'));
      const popover = screen.getByTestId('session-auth-popover');
      expect(popover).toHaveAttribute('data-side', 'top');
      // 680（触发点顶部） - 200（浮层高） - 4（间距）
      expect(popover.style.top).toBe('476px');
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });
});
