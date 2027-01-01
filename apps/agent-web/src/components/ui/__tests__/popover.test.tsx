import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { Popover, PopoverTrigger, PopoverContent } from '../popover';

function renderPopoverInFilteredHeader() {
  return render(
    // 会话顶栏使用 backdrop-blur（backdrop-filter）装饰，会为 fixed 子元素建立包含块与层叠上下文
    <div data-testid="filtered-header" style={{ backdropFilter: 'blur(4px)' }}>
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" data-testid="env-capsule">
            环境信息
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" data-testid="env-popover">
          工作目录 /home/user/project
        </PopoverContent>
      </Popover>
    </div>,
  );
}

function makeRect(input: { top: number; left: number; width: number; height: number }): DOMRect {
  const right = input.left + input.width;
  const bottom = input.top + input.height;
  return {
    top: input.top,
    left: input.left,
    right,
    bottom,
    width: input.width,
    height: input.height,
    x: input.left,
    y: input.top,
    toJSON: () => ({}),
  } as DOMRect;
}

function setViewportVars(heightPx: number | null, offsetTopPx: number | null) {
  const style = document.documentElement.style;
  if (heightPx === null) style.removeProperty('--app-viewport-height');
  else style.setProperty('--app-viewport-height', `${heightPx}px`);
  if (offsetTopPx === null) style.removeProperty('--app-viewport-offset-top');
  else style.setProperty('--app-viewport-offset-top', `${offsetTopPx}px`);
}

afterEach(() => {
  setViewportVars(null, null);
  vi.restoreAllMocks();
});

describe('Popover', () => {
  it('renders content into a body-level portal instead of the filtered ancestor (#665)', () => {
    renderPopoverInFilteredHeader();

    expect(screen.queryByTestId('env-popover')).toBeNull();
    fireEvent.click(screen.getByTestId('env-capsule'));

    const popover = screen.getByTestId('env-popover');
    // 渲染在 body 下，脱离任何 backdrop-filter / transform 祖先的包含块与层叠上下文
    expect(document.body.contains(popover)).toBe(true);
    expect(popover.closest('[data-testid="filtered-header"]')).toBeNull();
    expect(popover.parentElement).toBe(document.body);
  });

  it('closes again when the trigger is clicked a second time', () => {
    renderPopoverInFilteredHeader();
    const trigger = screen.getByTestId('env-capsule');

    fireEvent.click(trigger);
    expect(screen.getByTestId('env-popover')).toBeInTheDocument();

    // 真实浏览器一次点击会先派发 mousedown，再派发 click；
    // mousedown 不能把弹层关掉后又被 click 重新打开
    fireEvent.mouseDown(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByTestId('env-popover')).toBeNull();
  });

  it('有效视口帧约束内翻转/限高（软键盘覆盖场景）并响应 app-viewport-frame-change 重算', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === 'env-capsule') {
        return makeRect({ top: 400, left: 20, width: 80, height: 30 });
      }
      if (this.dataset.testid === 'env-popover') {
        return makeRect({ top: 0, left: 0, width: 320, height: 200 });
      }
      return makeRect({ top: 0, left: 0, width: 0, height: 0 });
    });
    setViewportVars(480, 40);
    renderPopoverInFilteredHeader();
    fireEvent.click(screen.getByTestId('env-capsule'));
    const popover = screen.getByTestId('env-popover');
    expect(popover).toHaveAttribute('data-side', 'top');
    // 约束在有效视口帧 [offsetTop+4, offsetTop+height-4] 内
    const top = Number.parseFloat(popover.style.top);
    expect(top).toBeGreaterThanOrEqual(44);
    expect(top + 200).toBeLessThanOrEqual(476);
    expect(popover.style.maxHeight).toContain('--app-viewport-height');
    expect(popover.style.overflowY).toBe('auto');

    // 打开状态下动态收缩有效视口：事件触发重算
    setViewportVars(260, 10);
    act(() => {
      window.dispatchEvent(new Event('app-viewport-frame-change'));
    });
    const nextTop = Number.parseFloat(popover.style.top);
    expect(nextTop).toBeGreaterThanOrEqual(14);
    // 有效视口底部 = offsetTop(10) + height(260) - 4
    expect(nextTop + 200).toBeLessThanOrEqual(266);
  });

  it('无有效视口注入时回退 window.innerHeight 既有行为且不附加限高', () => {
    setViewportVars(null, null);
    renderPopoverInFilteredHeader();
    fireEvent.click(screen.getByTestId('env-capsule'));
    const popover = screen.getByTestId('env-popover');
    expect(popover.style.maxHeight).toBe('');
    expect(popover.style.overflowY).toBe('');
  });

  it('默认不抢占关闭后的焦点（避免触发依赖 onFocus 打开的消费方回归）', () => {
    renderPopoverInFilteredHeader();
    const trigger = screen.getByTestId('env-capsule');
    fireEvent.click(trigger);
    expect(screen.getByTestId('env-popover')).toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('env-popover')).toBeNull();
    expect(document.activeElement).toBe(document.body);
    expect(trigger).not.toHaveFocus();
  });

  it('显式启用 restoreFocusOnClose 时关闭后焦点归还触发按钮', () => {
    render(
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" data-testid="restorable-trigger">
            打开
          </button>
        </PopoverTrigger>
        <PopoverContent restoreFocusOnClose data-testid="restorable-popover">
          内容
        </PopoverContent>
      </Popover>,
    );
    const trigger = screen.getByTestId('restorable-trigger');
    fireEvent.click(trigger);
    expect(screen.getByTestId('restorable-popover')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('restorable-popover')).toBeNull();
    expect(trigger).toHaveFocus();
  });
});
