import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import BotsPanel from '../BotsPanel';
import type { BotData } from '@/graphql/types';

const bots: BotData[] = [
  {
    id: 'bot-1',
    workspaceId: 'ws-1',
    scope: 'WORKSPACE',
    slug: 'ops-bot-with-a-very-long-identifier-for-mobile-layout-guard',
    name: '超长名称常驻运维助手用于移动端窄视口溢出守卫'.repeat(2),
    description: null,
    avatar: 'preset:ops',
    soulMarkdown: '',
    runtimeMode: 'HOSTED',
    controllerId: null,
    workingDirectoryId: null,
    controllerName: null,
    workingDirectoryName: null,
    controllerOnline: null,
    soulSyncedAt: null,
    memorySyncedAt: null,
    defaultHarnessKey: null,
    defaultModelId: null,
    defaultModeId: null,
    enabledToolGroups: ['control_plane'],
    autoDistillMemory: false,
    autoWakeCloudHost: false,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T01:00:00Z',
  },
  {
    id: 'bot-2',
    workspaceId: 'ws-1',
    scope: 'PROJECT',
    slug: 'proj-bot',
    name: '项目助手',
    description: '项目 Bot',
    avatar: null,
    soulMarkdown: '',
    runtimeMode: 'CONTROLLER',
    controllerId: 'ctrl-1',
    workingDirectoryId: 'wd-1',
    controllerName: '开发机',
    workingDirectoryName: '主仓库',
    controllerOnline: false,
    soulSyncedAt: '2026-12-24T03:00:00Z',
    memorySyncedAt: '2026-12-24T03:30:00Z',
    defaultHarnessKey: null,
    defaultModelId: null,
    defaultModeId: null,
    enabledToolGroups: ['control_plane'],
    autoDistillMemory: false,
    autoWakeCloudHost: false,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T02:00:00Z',
  },
];

const mockUseQuery = vi.fn(() => ({ data: { bots }, loading: false, error: undefined, refetch: vi.fn() }));
vi.mock('@apollo/client/react', () => ({
  useQuery: () => mockUseQuery(),
}));

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location-probe">{location.pathname}</output>;
}

describe('BotsPanel 移动端列表（L2 browser）', () => {
  it('移动端 320px 可进入 Bot 列表并打开 Bot（链接指向详情），长名称/绑定无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    render(
      <MemoryRouter initialEntries={['/bots']}>
        <div className="h-[640px] w-full min-w-0 overflow-y-auto bg-sidebar">
          <BotsPanel mobile />
          <LocationProbe />
        </div>
      </MemoryRouter>,
    );
    await expect.element(page.getByTestId('bot-list-item-bot-1')).toBeVisible();
    const link = document.querySelector('[data-testid="bot-list-item-bot-1"]') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/bots/bot-1');
    expect(link.textContent).toContain('@ops-bot-with-a-very-long-identifier');
    await page.getByTestId('bot-list-item-bot-1').click();
    await expect.element(page.getByTestId('location-probe')).toHaveTextContent('/bots/bot-1');
    expectNoHorizontalOverflow(document.documentElement);
  });
});
