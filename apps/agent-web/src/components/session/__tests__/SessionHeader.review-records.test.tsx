// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SessionHeader from '../SessionHeader';

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    session: {
      id: 's1',
      userId: 'u1',
      controllerId: 'c1',
      controllerName: 'ctrl',
      acpServerType: 'opencode',
      status: 'idling',
      externalSessionId: null,
      cwd: '/ws',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      endedAt: null,
      archived: false,
    },
    status: 'idling',
    onClose: vi.fn(),
    onDelete: vi.fn(),
    splitMode: 'chat' as const,
    onSplitModeChange: vi.fn(),
    live: false,
    onLiveChange: vi.fn(),
    wideEnoughForHorizontal: true,
    ...overrides,
  };
}

function setViewport(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'matchMedia', {
    value: (query: string) => {
      const minWidth = /min-width:\s*(\d+)px/.exec(query);
      return {
        matches: minWidth ? width >= Number(minWidth[1]) : false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
    },
    configurable: true,
  });
}

beforeEach(() => {
  cleanup();
  setViewport(1280);
});

describe('SessionHeader · 评审记录入口（T-RVDP38）', () => {
  it('hasAny=false 不渲染入口（会话从未产生评审）', () => {
    render(<SessionHeader {...baseProps({ reviewRecords: { pending: 0, hasAny: false }, onOpenReviewRecords: vi.fn() })} />);
    expect(screen.queryByTestId('session-review-records')).toBeNull();
  });

  it('存在评审时展示入口；待审计数徽标 + aria-label；点击回调', () => {
    const onOpenReviewRecords = vi.fn();
    render(
      <SessionHeader
        {...baseProps({ reviewRecords: { pending: 2, hasAny: true }, onOpenReviewRecords })}
      />,
    );
    const button = screen.getByTestId('session-review-records');
    expect(button.textContent).toContain('评审记录');
    expect(screen.getByTestId('session-review-records-badge').textContent).toBe('2');
    expect(button.getAttribute('aria-label')).toBe('评审记录，2 条待审查');
    fireEvent.click(button);
    expect(onOpenReviewRecords).toHaveBeenCalledTimes(1);
  });

  it('待审清零后入口仍在（历史可达），不展示徽标', () => {
    render(<SessionHeader {...baseProps({ reviewRecords: { pending: 0, hasAny: true }, onOpenReviewRecords: vi.fn() })} />);
    expect(screen.getByTestId('session-review-records')).toBeTruthy();
    expect(screen.queryByTestId('session-review-records-badge')).toBeNull();
  });

  it('入口位于 Git 变更之后（桌面工具栏顺序）', () => {
    render(
      <SessionHeader
        {...baseProps({
          gitChanges: { isGitRepo: true, totalCount: 3 },
          onOpenGitChanges: vi.fn(),
          reviewRecords: { pending: 1, hasAny: true },
          onOpenReviewRecords: vi.fn(),
        })}
      />,
    );
    const git = screen.getByTestId('session-git-changes');
    const records = screen.getByTestId('session-review-records');
    expect(git.compareDocumentPosition(records) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('窄屏收纳进「更多操作」菜单', async () => {
    setViewport(600);
    const onOpenReviewRecords = vi.fn();
    render(
      <MemoryRouter>
        <SessionHeader
          {...baseProps({ reviewRecords: { pending: 1, hasAny: true }, onOpenReviewRecords })}
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('session-header-overflow'));
    const item = await screen.findByTestId('overflow-review-records');
    expect(item.textContent).toContain('评审记录');
    fireEvent.click(item);
    expect(onOpenReviewRecords).toHaveBeenCalledTimes(1);
  });
});
