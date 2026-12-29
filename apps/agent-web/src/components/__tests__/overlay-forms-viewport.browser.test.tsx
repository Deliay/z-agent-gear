import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { MemoryRouter } from 'react-router-dom';
import GatewayDialog from '../GatewayDialog';
import CreateWorkgroupDialog from '../workgroup/CreateWorkgroupDialog';
import DirectoryPicker from '../ui/DirectoryPicker';
import {
  setViewport,
  setAppViewportOverride,
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';

const mutationFn = vi.hoisted(() => vi.fn().mockResolvedValue({ data: {} }));

vi.mock('@apollo/client/react', () => ({
  useQuery: (query: { definitions?: Array<{ name?: { value?: string } }> }, options?: { skip?: boolean }) => {
    if (options?.skip) return { data: undefined, loading: false };
    const name = query.definitions?.[0]?.name?.value ?? '';
    if (name.includes('GetControllers')) {
      return {
        data: {
          controllers: [
            {
              id: 'c-local',
              name: '本地主机',
              status: 'online',
              type: 'local',
              cloudHost: null,
              resourceScopeCapabilities: {
                supported: true,
                cgroupV2: true,
                dockerProxy: false,
                platform: 'linux',
              },
            },
          ],
        },
        loading: false,
      };
    }
    if (name.includes('GetAcpCapabilities')) {
      return { data: { acpCapabilities: [{ type: 'opencode', available: true }] }, loading: false };
    }
    if (name.includes('GetEnabledWorkingDirectories')) {
      return {
        data: { workingDirectories: [{ id: 'ws-1', name: '项目 A', path: '/tmp/a', controllerId: 'c-local' }] },
        loading: false,
      };
    }
    if (name.includes('GetAcpServerOptions')) {
      return {
        data: {
          acpServerOptions: {
            modes: [{ id: 'mode-1', name: 'Plan' }],
            models: [{ id: 'model-1', name: 'GPT' }],
          },
        },
        loading: false,
      };
    }
    if (name.includes('GetHomeDirectory')) {
      return { data: { getHomeDirectory: '/home/user' }, loading: false };
    }
    if (name.includes('BrowseFolder')) {
      return { data: { browseFolder: [] }, loading: false };
    }
    return { data: undefined, loading: false };
  },
  useMutation: () => [mutationFn, { loading: false }],
}));

beforeEach(() => {
  mutationFn.mockResolvedValue({ data: {} });
});

describe('迁移后的手写浮层（Dialog 原语 · L2 real Chromium 有效视口帧）', () => {
  it('GatewayDialog 在窄屏键盘覆盖帧内完整可见，具备 dialog 语义与关闭按钮/Escape', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    const onClose = vi.fn();
    const screen = await render(<GatewayDialog controllerId="c-local" onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: '新建网关暴露' });
    await expect.element(dialog).toBeVisible();
    const content = dialog.element() as HTMLElement;
    expect(content.getAttribute('aria-modal')).toBe('true');
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(content);
    await screen.getByRole('button', { name: '关闭' }).click();
    expect(onClose).toHaveBeenCalled();
  });

  it('CreateWorkgroupDialog 在窄屏键盘覆盖帧内完整落入帧内，内容仅内部滚动', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    const onClose = vi.fn();
    const screen = await render(
      <MemoryRouter>
        <CreateWorkgroupDialog onClose={onClose} />
      </MemoryRouter>,
    );
    const dialog = screen.getByRole('dialog', { name: '新建工作组' });
    await expect.element(dialog).toBeVisible();
    const content = dialog.element() as HTMLElement;
    expect(content.className).toContain('max-h-app-viewport-inset');
    expectElementWithinAppViewport(content);
    expect(getComputedStyle(content).overflowY).toBe('auto');
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(content);
    const close = screen.getByRole('button', { name: '关闭' });
    expectElementWithinAppViewport(close.element() as HTMLElement);
    await close.click();
    expect(onClose).toHaveBeenCalled();
  });

  it('DirectoryPicker 新建文件夹模态使用 Dialog 原语并落于有效视口帧内', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    const screen = await render(
      <DirectoryPicker controllerId="c-local" onSelect={vi.fn()} onClose={vi.fn()} />,
    );
    await page.getByRole('button', { name: '+ 新建文件夹' }).click();
    const dialog = screen.getByRole('dialog', { name: '新建文件夹' });
    await expect.element(dialog).toBeVisible();
    const content = dialog.element() as HTMLElement;
    expect(content.className).toContain('max-h-app-viewport-inset');
    expectElementWithinAppViewport(content);
    expect(content.querySelector('input[placeholder="文件夹名称"]')).not.toBeNull();
    expectNoHorizontalOverflow(document.documentElement);
    await screen.getByRole('button', { name: '取消' }).click();
    await expect.element(screen.getByRole('dialog', { name: '新建文件夹' })).not.toBeInTheDocument();
  });
});
