import { describe, expect, it } from 'vitest';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import SessionsPanel from '../SessionsPanel';
import type { HomeOverviewControllerData, SessionData } from '@/graphql/types';

const controllers: HomeOverviewControllerData[] = [
  {
    id: 'ctrl-1',
    name: '主控机',
    hostname: 'localhost',
    type: 'local',
    status: 'online',
    keyId: 'key-1',
    version: '2.0.0',
    lastHeartbeatAt: null,
    createdAt: '',
    updatedAt: '',
    gateways: { gateways: [], total: 0, limit: 0 },
  } as HomeOverviewControllerData,
];

const sessions: SessionData[] = [
  {
    id: 'sess-cli',
    userId: 'u1',
    controllerId: 'ctrl-1',
    controllerName: '主控机',
    acpServerType: 'my_cli',
    status: 'running',
    protocolMode: 'PTY_CLI',
    cliAttentionActive: true,
    cliAttentionMessage: 'https://example.com/' + 'x'.repeat(300),
    title: '需要人工处理的终端 CLI 会话',
    externalSessionId: null,
    cwd: '/ws',
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    endedAt: null,
  },
];

describe('SessionsPanel CLI 关注态窄屏布局（browser）', () => {
  it('375px 桌面/移动列表展示需要关注与超长摘要无横向溢出', async () => {
    await setViewport({ width: 375, height: 700 });
    for (const mobile of [false, true]) {
      const screen = await renderWithProviders(
        <div className="w-[300px] min-w-0">
          <SessionsPanel
            sessions={sessions}
            controllers={controllers}
            filterQuery=""
            onClearFilter={() => undefined}
            resolveWorkingDirectoryName={() => '工作目录'}
            mobile={mobile}
          />
        </div>,
        { withToaster: false },
      );
      await expect.element(
        screen.getByTestId(mobile ? 'session-card-status-badge' : 'session-attention-badge'),
      ).toBeVisible();
      await expect.element(screen.getByTestId('session-attention-summary')).toBeVisible();
      expectNoHorizontalOverflow(document.documentElement);
      await screen.unmount();
    }
  });
});
