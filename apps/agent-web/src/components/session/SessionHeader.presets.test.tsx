import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SessionHeader from './SessionHeader';

const baseSession = {
  id: 'sess-1',
  userId: 'user-1',
  controllerId: 'ctrl-1',
  controllerName: 'My Dev Machine',
  acpServerType: 'opencode',
  status: 'running',
  externalSessionId: null,
  cwd: '/home/user/project',
  createdAt: '2026-05-19T10:00:00.000Z',
  updatedAt: '2026-05-19T10:00:00.000Z',
  endedAt: null,
};

describe('SessionHeader 布局预设入口（F12）', () => {
  it('桌面端展示编码/前端调试/Review/专注对话预设入口，点击回调并标记当前预设', () => {
    const onApplyPreset = vi.fn();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, media: '', addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    render(
      <MemoryRouter>
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        splitMode="horizontal"
        onSplitModeChange={vi.fn()}
        presetId="frontend"
        onApplyPreset={onApplyPreset}
        wideEnoughForHorizontal
      />,
      </MemoryRouter>
    );
    expect(screen.getByTestId('session-presets')).toBeInTheDocument();
    expect(screen.getByTestId('session-preset-coding')).toHaveAttribute('aria-label', '布局预设：编码');
    expect(screen.getByTestId('session-preset-frontend')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('session-preset-review'));
    expect(onApplyPreset).toHaveBeenCalledWith('review');
    fireEvent.click(screen.getByTestId('session-preset-focus'));
    expect(onApplyPreset).toHaveBeenCalledWith('focus');
    // 既有 split-mode 契约按钮保留
    expect(screen.getByTestId('split-mode-chat')).toBeInTheDocument();
    expect(screen.getByTestId('split-mode-horizontal')).toBeInTheDocument();
    expect(screen.getByTestId('split-mode-vertical')).toBeInTheDocument();
  });

  it('移动端隐藏多窗格预设编排控件', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: true, media: '', addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    });
    render(
      <MemoryRouter>
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        splitMode="horizontal"
        onSplitModeChange={vi.fn()}
        presetId={null}
        onApplyPreset={vi.fn()}
        wideEnoughForHorizontal
      />,
      </MemoryRouter>
    );
    expect(screen.queryByTestId('session-presets')).toBeNull();
    fireEvent.click(screen.getByTestId('session-header-overflow'));
    expect(screen.queryByTestId('overflow-preset-coding')).toBeNull();
    expect(screen.queryByTestId('overflow-preset-frontend')).toBeNull();
    expect(screen.queryByTestId('overflow-split-mode-chat')).toBeNull();
    expect(screen.queryByTestId('overflow-split-mode-horizontal')).toBeNull();
    expect(screen.queryByTestId('overflow-split-mode-vertical')).toBeNull();
  });
});
