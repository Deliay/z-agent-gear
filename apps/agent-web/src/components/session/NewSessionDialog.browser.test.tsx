import { describe, expect, it, vi } from 'vitest';
import NewSessionDialog from './NewSessionDialog';
import {
  renderWithProviders,
  setViewport,
  setAppViewportOverride,
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';
import {
  DETECT_GIT_REPO,
  GET_ACP_CAPABILITIES,
  GET_ENABLED_WORKING_DIRECTORIES,
  GET_CUSTOM_MCP_SERVERS,
  GET_MCP_SERVERS,
  GET_MODELS,
} from '@/graphql/queries';

const controller = {
  id: 'ctrl-1',
  name: 'dev-host-01',
  hostname: 'dev-host-01',
  status: 'online',
  online: true,
  acpServers: [{ type: 'opencode', available: true, version: '1.0.0' }],
  enabledCustomMcpIds: [],
};

const mocks = [
  {
    request: { query: GET_ENABLED_WORKING_DIRECTORIES, variables: { controllerId: 'ctrl-1' } },
    result: {
      data: {
        workingDirectories: [
          { id: 'ws-1', controllerId: 'ctrl-1', path: '/workspace/demo', name: 'demo', isGitRepo: false, defaultBranch: null },
        ],
      },
    },
  },
  {
    request: { query: GET_MODELS },
    result: { data: { models: [] } },
  },
  {
    request: { query: GET_MCP_SERVERS },
    result: {
      data: {
        mcpServers: Array.from({ length: 12 }, (_, idx) => ({
          id: `mcp-${idx}`,
          name: `platform-mcp-server-${idx}-very-long-name-for-layout-guard`,
          description: 'desc',
          enabled: true,
          requiresAuth: false,
          hasSecret: false,
          secretKeys: [],
        })),
      },
    },
  },
  {
    request: { query: GET_CUSTOM_MCP_SERVERS },
    result: {
      data: {
        customMcpServers: Array.from({ length: 8 }, (_, idx) => ({
          id: `cmcp-${idx}`,
          name: `custom-mcp-${idx}`,
          endpoint: `https://mcp-${idx}.example.com/sse/very/long/path/for/overflow/check`,
          description: '',
          authType: 'none',
          bearerTokenMasked: null,
          bearerValutEntryId: null,
          customHeaders: [],
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        })),
      },
    },
  },
];

describe('NewSessionDialog (L2 real Chromium layout guard)', () => {
  it('720p 桌面端与移动端视口下弹窗可纵向滚动、创建会话按钮可达且无横向溢出', async () => {
    await setViewport({ width: 1280, height: 720 });
    const screen = await renderWithProviders(
      <NewSessionDialog
        controllers={[controller]}
        onClose={vi.fn()}
        onCreate={vi.fn()}
      />,
      { mocks },
    );

    const dialog = screen.getByRole('dialog', { name: '新建会话' });
    await expect.element(dialog).toBeVisible();

    const submitBtn = screen.getByRole('button', { name: '创建会话' });
    await expect.element(submitBtn).toBeVisible();
    // 弹窗容器限制在视口高度内并支持纵向滚动，避免 720p 下提交按钮溢出不可点
    const card = dialog.element() as HTMLElement;
    expect(card.className).toContain('max-h-app-viewport-inset');
    expect(getComputedStyle(card).overflowY).toBe('auto');
    expect(card.getBoundingClientRect().height).toBeLessThanOrEqual(720);
    expectNoHorizontalOverflow();

    // 移动端视口同样无横向溢出
    await setViewport('MOBILE');
    expectNoHorizontalOverflow();
  });

  it('工作目录选择器展示已选工作目录且无横向溢出', async () => {
    await setViewport({ width: 1280, height: 720 });
    const filledMocks = [
      ...mocks,
      {
        request: { query: GET_ACP_CAPABILITIES, variables: { controllerId: 'ctrl-1' } },
        result: { data: { acpCapabilities: [] } },
      },
      {
        request: { query: DETECT_GIT_REPO, variables: { controllerId: 'ctrl-1', workingDirectoryId: 'ws-1' } },
        result: { data: { detectGitRepo: { isGitRepo: false } } },
      },
    ];
    const screen = await renderWithProviders(
      <NewSessionDialog
        controllers={[controller]}
        onClose={vi.fn()}
        onCreate={vi.fn()}
        existingControllerId="ctrl-1"
        existingWorkingDirectoryId="ws-1"
      />,
      { mocks: filledMocks },
    );
    const select = screen.getByRole('combobox', { name: '工作目录' });
    await expect.element(select).toBeVisible();
    await expect.element(select).toHaveTextContent('demo');
    expectNoHorizontalOverflow();
  });

  it('工作目录空态与云容器未运行提示文案可见且窄视口无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    const cloudController = {
      id: 'ctrl-cloud',
      name: '云容器主机',
      status: 'online',
      type: 'cloud',
      cloudHost: { id: 'cloud-host-1', name: '云容器一', status: 'STOPPED', deletedAt: null },
    };
    const emptyMocks = [
      {
        request: { query: GET_ENABLED_WORKING_DIRECTORIES, variables: { controllerId: 'ctrl-cloud' } },
        result: { data: { workingDirectories: [] } },
      },
      {
        request: { query: GET_ACP_CAPABILITIES, variables: { controllerId: 'ctrl-cloud' } },
        result: { data: { acpCapabilities: [] } },
      },
      ...mocks.filter(
        (mock) =>
          mock.request.query === GET_MCP_SERVERS || mock.request.query === GET_CUSTOM_MCP_SERVERS,
      ),
    ];
    const screen = await renderWithProviders(
      <NewSessionDialog
        controllers={[cloudController as never]}
        onClose={vi.fn()}
        onCreate={vi.fn()}
        existingControllerId="ctrl-cloud"
      />,
      { mocks: emptyMocks },
    );

    await expect.element(screen.getByTestId('cloud-host-unavailable-hint')).toHaveTextContent(
      '该云容器未运行，无法创建会话',
    );
    await expect.element(screen.getByText(/^工作目录$/)).toBeVisible();
    await expect.element(
      screen.getByText('暂无工作目录，请先在设置中管理工作目录'),
    ).toBeVisible();
    expectNoHorizontalOverflow();
  });
  it('注入软键盘覆盖帧与 offsetTop 时弹窗完整落入有效视口帧，关闭按钮可点且仅内部滚动', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    const onClose = vi.fn();
    const screen = await renderWithProviders(
      <NewSessionDialog
        controllers={[controller]}
        onClose={onClose}
        onCreate={vi.fn()}
      />,
      { mocks },
    );
    const dialog = screen.getByRole('dialog', { name: '新建会话' });
    await expect.element(dialog).toBeVisible();
    const card = dialog.element() as HTMLElement;
    expectElementWithinAppViewport(card);
    expect(getComputedStyle(card).overflowY).toBe('auto');
    expect(card.scrollHeight).toBeGreaterThanOrEqual(card.clientHeight);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(card);
    const closeButton = screen.getByRole('button', { name: '关闭' });
    await expect.element(closeButton).toBeVisible();
    expectElementWithinAppViewport(closeButton.element() as HTMLElement);
    await closeButton.click();
    expect(onClose).toHaveBeenCalled();
  });
});
