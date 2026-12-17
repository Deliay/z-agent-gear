import { describe, expect, it, vi } from 'vitest';
import NewSessionDialog from './NewSessionDialog';
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';
import {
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
    const card = (dialog.element() as HTMLElement).firstElementChild as HTMLElement;
    expect(getComputedStyle(card).overflowY).toBe('auto');
    expect(card.getBoundingClientRect().height).toBeLessThanOrEqual(720);
    expectNoHorizontalOverflow();

    // 移动端视口同样无横向溢出
    await setViewport('MOBILE');
    expectNoHorizontalOverflow();
  });
});
