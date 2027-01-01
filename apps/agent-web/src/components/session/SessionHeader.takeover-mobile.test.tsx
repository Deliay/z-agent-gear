import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => true }));

import SessionHeader from './SessionHeader';

const baseSession = {
  id: 'sess-1',
  userId: 'user-1',
  controllerId: 'ctrl-1',
  controllerName: 'My Dev Machine',
  acpServerType: 'my_cli',
  status: 'idling',
  externalSessionId: null,
  cwd: '/home/user/project',
  createdAt: '2026-05-19T10:00:00.000Z',
  updatedAt: '2026-05-19T10:00:00.000Z',
  endedAt: null,
};

describe('SessionHeader 移动端轮次快照空态', () => {
  it('移动端溢出菜单打开空态说明弹层并可见到关闭', () => {
    render(
      <MemoryRouter>
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        protocolMode="PTY_CLI"
        checkpointUnsupported
        layout="narrow"
      />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('session-header-overflow'));
    const item = screen.getByTestId('overflow-checkpoints');
    expect(item.textContent).toContain('轮次快照');
    fireEvent.click(item);
    const modal = screen.getByTestId('checkpoints-empty-state');
    expect(modal).toHaveTextContent('终端 CLI 会话不支持自动轮次快照');
    fireEvent.click(screen.getByTestId('checkpoints-empty-close'));
    expect(screen.queryByTestId('checkpoints-empty-state')).toBeNull();
  });
});
