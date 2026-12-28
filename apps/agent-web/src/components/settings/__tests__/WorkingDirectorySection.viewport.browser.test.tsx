import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import WorkingDirectorySection from '../WorkingDirectorySection';
import {
  setViewport,
  setAppViewportOverride,
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';

const impactFn = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ data: { workingDirectoryArchiveImpact: { sessionCount: 2 } } }),
);

vi.mock('@/lib/api-base', () => ({ getApiBase: () => 'http://127.0.0.1:1' }));

vi.mock('@apollo/client/react', () => ({
  useQuery: (query: { definitions?: Array<{ name?: { value?: string } }> }, options?: { skip?: boolean }) => {
    if (options?.skip) return { data: undefined, loading: false };
    const name = query.definitions?.[0]?.name?.value ?? '';
    if (name.includes('GetWorkingDirectories')) {
      return {
        data: {
          workingDirectories: [
            {
              id: 'ws-1',
              userId: 'user-1',
              controllerId: 'ctrl-1',
              name: 'Project A',
              path: '/home/user/project-a',
              isEnabled: true,
              defaultBranch: null,
              isGitRepo: false,
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          ],
        },
        loading: false,
        error: null,
        refetch: vi.fn(),
      };
    }
    if (name.includes('GetHomeDirectory')) {
      return { data: { getHomeDirectory: '/home/user' }, loading: false };
    }
    if (name.includes('BrowseFolder')) {
      return { data: { browseFolder: [] }, loading: false };
    }
    return { data: undefined, loading: false, refetch: vi.fn() };
  },
  useMutation: () => [impactFn, { loading: false }],
}));

describe('WorkingDirectorySection 两处模态（Dialog 原语 · L2 real Chromium 有效视口帧）', () => {
  it('删除确认模态落于有效视口帧内，取消可关闭且无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    const screen = await render(<WorkingDirectorySection controllerId="ctrl-1" />);
    await expect.element(page.getByText('Project A')).toBeVisible();
    await page.getByRole('button', { name: '删除' }).first().click();
    const dialog = screen.getByRole('dialog', { name: '删除工作目录' });
    await expect.element(dialog).toBeVisible();
    const content = dialog.element() as HTMLElement;
    expect(content.className).toContain('max-h-app-viewport-inset');
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(content);
    await screen.getByRole('button', { name: '取消' }).click();
    await expect.element(screen.getByRole('dialog', { name: '删除工作目录' })).not.toBeInTheDocument();
  });

  it('选择 Worktree 工作目录模态落于有效视口帧内并嵌套 DirectoryPicker', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    const screen = await render(<WorkingDirectorySection controllerId="ctrl-1" />);
    await expect.element(page.getByText('Project A')).toBeVisible();
    await page.getByRole('button', { name: '修改' }).click();
    const dialog = screen.getByRole('dialog', { name: '选择 Worktree 工作目录' });
    await expect.element(dialog).toBeVisible();
    const content = dialog.element() as HTMLElement;
    expectElementWithinAppViewport(content);
    expect(dialog.getByRole('button', { name: '选择此目录' })).toBeDefined();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(content);
    await dialog.getByRole('button', { name: '+ 新建文件夹' }).click();
    const nested = screen.getByRole('dialog', { name: '新建文件夹' });
    await expect.element(nested).toBeVisible();
    expectElementWithinAppViewport(nested.element() as HTMLElement);
    expectNoHorizontalOverflow(document.documentElement);
    await nested.getByRole('button', { name: '取消' }).click();
    await expect.element(screen.getByRole('dialog', { name: '新建文件夹' })).not.toBeInTheDocument();
    await dialog.getByRole('button', { name: '关闭' }).click();
    await expect.element(screen.getByRole('dialog', { name: '选择 Worktree 工作目录' })).not.toBeInTheDocument();
  });
});
