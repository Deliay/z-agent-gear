import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import SessionEnvInfoContent from '../SessionEnvInfoContent';
import SessionEnvInfoDialog from '../SessionEnvInfoDialog';

const session = {
  controllerName: 'My Dev Machine',
  acpServerType: 'opencode',
  cwd: '/home/user/project',
  worktreePath: '/home/user/.worktrees/feature/session-header-container-responsive',
  worktreeBranch: 'feature/20270101-session-header-container-responsive-frontend',
  createdAt: '2027-01-01T10:00:00.000Z',
};

describe('SessionEnvInfoContent（T-SHC-ENV）', () => {
  it('T-SHC-ENV1 展示完整字段：控制器 / Harness / 运行目录 / Worktree / 分支 / 创建时间', () => {
    render(<SessionEnvInfoContent session={session} />);
    const content = screen.getByTestId('session-env-info-content');
    expect(within(content).getByText('控制器')).toBeInTheDocument();
    expect(within(content).getByText('My Dev Machine')).toBeInTheDocument();
    expect(within(content).getByText('Harness')).toBeInTheDocument();
    expect(within(content).getByText('OpenCode')).toBeInTheDocument();
    expect(within(content).getByText('运行目录')).toBeInTheDocument();
    expect(within(content).getByText('/home/user/project')).toBeInTheDocument();
    expect(within(content).getByText('Worktree')).toBeInTheDocument();
    expect(within(content).getByText('分支')).toBeInTheDocument();
    expect(within(content).getByText('feature/20270101-session-header-container-responsive-frontend')).toBeInTheDocument();
    expect(within(content).getByText('创建时间')).toBeInTheDocument();
    expect(within(content).getByText(new Date(session.createdAt).toLocaleString())).toBeInTheDocument();
    expect(within(content).queryByText(session.createdAt)).toBeNull();
  });

  it('T-SHC-ENV2 空值字段按行隐藏；全空不渲染', () => {
    render(<SessionEnvInfoContent session={{ controllerName: 'only-controller' }} />);
    const content = screen.getByTestId('session-env-info-content');
    expect(within(content).getByText('only-controller')).toBeInTheDocument();
    expect(within(content).queryByText('Harness')).toBeNull();
    expect(within(content).queryByText('分支')).toBeNull();
    expect(within(content).queryByText('创建时间')).toBeNull();

    const { container } = render(<SessionEnvInfoContent session={{}} />);
    expect(container.querySelector('[data-testid="session-env-info-content"]')).toBeNull();
    const empty = render(<SessionEnvInfoContent session={null} />);
    expect(empty.container.firstChild).toBeNull();
  });

  it('T-SHC-ENV3 长路径 left truncate 且 title 保留完整路径', () => {
    const longPath = `/home/user/workspaces/${'a'.repeat(120)}/project`;
    render(<SessionEnvInfoContent session={{ ...session, worktreePath: longPath }} />);
    const dd = screen.getByTitle(longPath);
    expect(dd.textContent).toMatch(/^\.\.\./);
    expect(dd.textContent!.length).toBeLessThan(longPath.length);
  });

  it('T-SHC-ENV4 创建时间使用 tabular-nums', () => {
    render(<SessionEnvInfoContent session={session} />);
    const createdAt = screen.getByText(new Date(session.createdAt).toLocaleString());
    expect(createdAt.className).toContain('tabular-nums');
  });

  it('T-SHC-ENV5 SessionEnvInfoDialog 受控打开展示同一字段并可关闭', () => {
    const onOpenChange = vi.fn();
    render(<SessionEnvInfoDialog open onOpenChange={onOpenChange} session={session} />);
    const dialog = screen.getByTestId('session-env-dialog');
    expect(dialog).toHaveTextContent('环境信息');
    expect(dialog).toHaveTextContent('My Dev Machine');
    expect(dialog).toHaveTextContent('feature/20270101-session-header-container-responsive-frontend');
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    expect(onOpenChange).toHaveBeenCalled();
    expect(onOpenChange.mock.calls[0][0]).toBe(false);
  });

  it('T-SHC-ENV6 关闭态不渲染对话框内容', () => {
    render(<SessionEnvInfoDialog open={false} onOpenChange={vi.fn()} session={session} />);
    expect(screen.queryByTestId('session-env-dialog')).toBeNull();
  });
});
