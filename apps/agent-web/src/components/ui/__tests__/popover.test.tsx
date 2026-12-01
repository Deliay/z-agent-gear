import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
});
