import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { expectNoHorizontalOverflow, renderWithProviders, setViewport } from '@/test/browser';
import SessionHeader from './SessionHeader';

const session = {
  id: 'sess-env',
  userId: 'user-1',
  controllerId: 'ctrl-1',
  controllerName: 'My Dev Machine',
  acpServerType: 'opencode',
  status: 'running',
  externalSessionId: null,
  cwd: '/home/user/project',
  worktreePath: '/home/user/.worktrees/wt-1',
  worktreeBranch: 'feature/header-945',
  createdAt: '2026-12-17T10:00:00.000Z',
  updatedAt: '2026-12-17T10:00:00.000Z',
  endedAt: null,
};

describe('SessionHeader 环境信息胶囊（browser）', () => {
  it('展开显示「运行目录」与 Worktree，无横向溢出', async () => {
    await setViewport('DESKTOP');
    await renderWithProviders(
      <SessionHeader session={session} status="idling" onClose={vi.fn()} onDelete={vi.fn()} />,
      { withToaster: false },
    );

    await page.getByTestId('session-env-capsule').click();
    const popover = page.getByTestId('session-env-popover');
    await expect.element(popover).toBeVisible();
    await expect.element(popover).toHaveTextContent('运行目录');
    await expect.element(popover).toHaveTextContent('/home/user/project');
    await expect.element(popover).toHaveTextContent('Worktree');
    await expect.element(popover).toHaveTextContent('/home/user/.worktrees/wt-1');
    await expect.element(popover).toHaveTextContent('分支');
    await expect.element(popover).toHaveTextContent('feature/header-945');
    expectNoHorizontalOverflow();
  });
});
