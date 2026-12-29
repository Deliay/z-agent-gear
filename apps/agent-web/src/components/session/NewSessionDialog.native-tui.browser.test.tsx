import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import NewSessionDialog from './NewSessionDialog';
import {
  GET_ACP_CAPABILITIES,
  GET_CUSTOM_MCP_SERVERS,
  GET_ENABLED_WORKING_DIRECTORIES,
  GET_MCP_SERVERS,
} from '../../graphql/queries';

describe('NewSessionDialog PTY_CLI 能力门控（browser）', () => {
  it('控制器支持 ptyCliHook 时可选 PTY_CLI Harness 并成功提交创建', async () => {
    await setViewport('DESKTOP');
    const onCreate = vi.fn();
    const onClose = vi.fn();
    const screen = await renderWithProviders(
      <NewSessionDialog
        controllers={[{
          id: 'ctrl-1',
          name: '本机',
          status: 'online',
          ptyAvailable: true,
          ptyFeatures: { tuiAttach: true, ptyCliHook: true },
        }]}
        onClose={onClose}
        onCreate={onCreate}
        existingWorktreePath="/repo/.worktrees/feat-a"
        existingControllerId="ctrl-1"
        existingWorkingDirectoryId="ws-1"
      />,
      {
        withToaster: false,
        mocks: [
          {
            request: { query: GET_ACP_CAPABILITIES, variables: { controllerId: 'ctrl-1' } },
            result: {
              data: {
                acpCapabilities: [{
                  type: 'aider_cli',
                  available: true,
                  version: '1.2.0',
                  checkedAt: null,
                  protocolMode: 'PTY_CLI',
                  displayName: 'Aider CLI',
                  tuiAttachAvailable: false,
                }],
              },
            },
          },
          {
            request: { query: GET_ENABLED_WORKING_DIRECTORIES, variables: { controllerId: 'ctrl-1' } },
            result: {
              data: {
                workingDirectories: [{
                  id: 'ws-1',
                  name: 'demo',
                  path: '/repo',
                  isEnabled: true,
                  isGitRepo: true,
                }],
              },
            },
          },
          { request: { query: GET_MCP_SERVERS }, result: { data: { mcpServers: [] } } },
          { request: { query: GET_CUSTOM_MCP_SERVERS }, result: { data: { customMcpServers: [] } } },
        ],
      },
    );
    await expect.element(screen.getByText('Aider CLI · 终端 CLI')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    const submit = screen.getByRole('button', { name: '创建会话' });
    expect((submit.element() as HTMLButtonElement).disabled).toBe(false);
    await submit.click();
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(onCreate.mock.calls[0].slice(0, 3)).toEqual(['ctrl-1', 'aider_cli', 'ws-1']);
  });
});
