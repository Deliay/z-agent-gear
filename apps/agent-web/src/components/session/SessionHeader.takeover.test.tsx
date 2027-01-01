import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import SessionHeader from './SessionHeader';

const baseSession = {
  id: 'sess-1',
  userId: 'user-1',
  controllerId: 'ctrl-1',
  controllerName: 'My Dev Machine',
  acpServerType: 'opencode',
  status: 'idling',
  externalSessionId: null,
  cwd: '/home/user/project',
  createdAt: '2026-05-19T10:00:00.000Z',
  updatedAt: '2026-05-19T10:00:00.000Z',
  endedAt: null,
};

function renderHeader(overrides: Record<string, unknown> = {}) {
  return render(
    <SessionHeader
      session={baseSession}
      status="idling"
      onClose={vi.fn()}
      onDelete={vi.fn()}
      {...overrides}
    />,
  );
}

describe('SessionHeader 轨道 A/B 顶栏门控', () => {
  it('ACP 空闲且可接管：展示「在终端接管（TUI）」并触发', () => {
    const onBeginTakeover = vi.fn();
    renderHeader({
      protocolMode: 'ACP',
      tuiAttachAvailable: true,
      onBeginTakeover,
    });
    const button = screen.getByTestId('session-terminal-takeover');
    expect(button).toHaveTextContent('终端接管');
    expect(button).toHaveAttribute('aria-label', '在终端接管（TUI）');
    expect(button).toHaveAttribute('title', '在终端接管（TUI）');
    expect(button).not.toHaveAttribute('aria-disabled');
    fireEvent.click(button);
    expect(onBeginTakeover).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['tuiAttachAvailable=false', { tuiAttachAvailable: false }, '当前会话暂不可终端接管'],
    ['控制器不支持接管', { tuiAttachAvailable: true, takeoverUnavailableReason: '当前控制器不支持终端接管，请升级控制器' }, '当前控制器不支持终端接管'],
    ['只读', { tuiAttachAvailable: true, readOnly: true }, '会话无写权限'],
  ])('%s：置灰并给出可读原因且点击不触发', (_name, props, reason) => {
    const onBeginTakeover = vi.fn();
    renderHeader({ onBeginTakeover, ...props });
    const button = screen.getByTestId('session-terminal-takeover');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button.getAttribute('title')).toContain(reason);
    expect(document.getElementById('session-takeover-reason')?.textContent).toContain(reason);
    fireEvent.click(button);
    expect(onBeginTakeover).not.toHaveBeenCalled();
  });

  it('接管中/PTY_CLI：隐藏终端与接管入口，PTY_CLI 展示轮次快照空态入口', () => {
    const { rerender } = renderHeader({
      protocolMode: 'ACP',
      terminalTakeoverActive: true,
      tuiAttachAvailable: false,
      onBeginTakeover: vi.fn(),
      ptyAvailable: true,
      onOpenTerminal: vi.fn(),
    });
    expect(screen.queryByTestId('session-terminal-takeover')).toBeNull();
    expect(screen.queryByTestId('session-terminal')).toBeNull();
    expect(screen.getByTestId('session-takeover-active-badge')).toHaveTextContent('终端接管中');

    rerender(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        protocolMode="PTY_CLI"
        onBeginTakeover={vi.fn()}
        onOpenTerminal={vi.fn()}
        ptyAvailable
        checkpointUnsupported
      />,
    );
    expect(screen.queryByTestId('session-terminal-takeover')).toBeNull();
    expect(screen.queryByTestId('session-terminal')).toBeNull();
    const checkpoint = screen.getByTestId('session-checkpoints');
    expect(checkpoint).toHaveTextContent('轮次快照');
    fireEvent.click(checkpoint);
    expect(screen.getByTestId('checkpoints-empty-state')).toHaveTextContent('终端 CLI 会话不支持自动轮次快照');
  });

  it('cliAttentionActive：状态徽标切为「需要关注」警示并展示摘要', () => {
    renderHeader({
      cliAttentionActive: true,
      cliAttentionMessage: 'CLI 等待输入确认',
      protocolMode: 'PTY_CLI',
    });
    const badge = screen.getByTestId('session-status-badge');
    expect(badge).toHaveTextContent('需要关注');
    expect(badge).toHaveAttribute('data-attention', 'true');
    expect(screen.getByTestId('session-cli-attention-message')).toHaveTextContent('CLI 等待输入确认');
  });
});
