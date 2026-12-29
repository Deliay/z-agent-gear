import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import BotsPage from '../BotsPage';

const { mockNavigate, access } = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  access: { readOnly: false },
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }));
vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => ({ readOnly: access.readOnly }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  access.readOnly = false;
});

describe('BotsPage', () => {
  it('展示工作区/项目 Bot 说明与创建入口', () => {
    render(<BotsPage />);
    expect(screen.getByTestId('bots-page')).toHaveTextContent('常驻 Bot');
    expect(screen.getByText('工作区 Bot')).toBeInTheDocument();
    expect(screen.getByText('项目 Bot')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('bots-page-create-workspace'));
    expect(mockNavigate).toHaveBeenCalledWith('/bots/new?scope=WORKSPACE');
    fireEvent.click(screen.getByTestId('bots-page-create-project'));
    expect(mockNavigate).toHaveBeenCalledWith('/bots/new?scope=PROJECT');
  });

  it('全局只读态展示只读说明并隐藏创建入口', () => {
    access.readOnly = true;
    render(<BotsPage />);
    expect(screen.getByTestId('bots-page-readonly')).toHaveTextContent('只读');
    expect(screen.queryByTestId('bots-page-create-workspace')).toBeNull();
    expect(screen.queryByTestId('bots-page-create-project')).toBeNull();
  });
});
