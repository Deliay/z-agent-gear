import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ModeSwitcher from '../ModeSwitcher';

const defaultModes = [
  { id: 'code', name: 'Code', description: 'Coding mode' },
  { id: 'ask', name: 'Ask', description: 'Ask questions' },
];

describe('ModeSwitcher', () => {
  it('should display current mode name', () => {
    render(
      <ModeSwitcher
        currentModeId="code"
        modes={defaultModes}
        status="idling"
        onSetMode={vi.fn()}
      />,
    );

    expect(screen.getByText('Code')).toBeDefined();
  });

  it('should display "模式" placeholder when no current mode', () => {
    render(
      <ModeSwitcher
        currentModeId={null}
        modes={defaultModes}
        status="idling"
        onSetMode={vi.fn()}
      />,
    );

    expect(screen.getByText('模式')).toBeDefined();
  });

  it('should be disabled when status is not idling', () => {
    render(
      <ModeSwitcher
        currentModeId="code"
        modes={defaultModes}
        status="running"
        onSetMode={vi.fn()}
      />,
    );

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(true);
  });

  it('should be disabled when modes list is empty', () => {
    render(
      <ModeSwitcher
        currentModeId={null}
        modes={[]}
        status="idling"
        onSetMode={vi.fn()}
      />,
    );

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(true);
  });

  it('should be enabled when status is idling and modes exist', () => {
    render(
      <ModeSwitcher
        currentModeId="code"
        modes={defaultModes}
        status="idling"
        onSetMode={vi.fn()}
      />,
    );

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(false);
  });

  it('should open ModeSelectDialog on click', () => {
    render(
      <ModeSwitcher
        currentModeId="code"
        modes={defaultModes}
        status="idling"
        onSetMode={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByText('切换模式')).toBeDefined();
  });
});

describe('ModeSwitcher - 弹窗打开态上报', () => {
  it('onDialogOpenChange 随打开/关闭/卸载清理上报', () => {
    const onDialogOpenChange = vi.fn();
    const { unmount } = render(
      <ModeSwitcher
        currentModeId="code"
        modes={defaultModes}
        status="idling"
        onSetMode={vi.fn()}
        onDialogOpenChange={onDialogOpenChange}
      />,
    );
    expect(onDialogOpenChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole('button'));
    expect(onDialogOpenChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('切换模式')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onDialogOpenChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole('button'));
    expect(onDialogOpenChange).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onDialogOpenChange).toHaveBeenLastCalledWith(false);
  });
});

describe('ModeSwitcher - 能力门控', () => {
  it('T-W10: config.mode unsupported 时禁用并显示 detail', () => {
    render(
      <ModeSwitcher
        currentModeId="code"
        modes={defaultModes}
        status="idling"
        onSetMode={vi.fn()}
        blocked
        blockedReason="未声明 configOptions(category=mode)/modes"
      />,
    );

    const button = screen.getByRole('button');
    expect(button.hasAttribute('disabled')).toBe(true);
    expect(button.getAttribute('title')).toContain('未声明');
  });
});
