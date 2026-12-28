import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import SessionsPanel from '../SessionsPanel';
import type {
  HomeOverviewControllerData,
  SessionData,
  TodoItemData,
} from '@/graphql/types';

vi.mock('react-router-dom', () => ({
  NavLink: ({ children, to, title, className }: {
    children: React.ReactNode;
    to: string;
    title?: string;
    className?: string | ((state: { isActive: boolean; isPending: boolean }) => string);
  }) => (
    <a
      href={to}
      title={title}
      className={typeof className === 'function' ? className({ isActive: false, isPending: false }) : className}
    >
      {children}
    </a>
  ),
}));

function makeController(overrides: Partial<HomeOverviewControllerData> = {}): HomeOverviewControllerData {
  return {
    id: 'ctrl-1',
    name: '主控机',
    hostname: 'localhost',
    type: 'local',
    status: 'online',
    keyId: 'key-1',
    version: '2.0.0',
    agentGearVersion: null,
    cloudHost: null,
    ...overrides,
  } as HomeOverviewControllerData;
}

const RECENT_ACTIVITY_AT = new Date(Date.now() - 5 * 60_000).toISOString();

function makeSession(overrides: Partial<SessionData> = {}): SessionData {
  return {
    id: 'sess-1',
    userId: 'u-1',
    controllerId: 'ctrl-1',
    controllerName: '主控机',
    acpServerType: 'opencode',
    status: 'running',
    title: '开发会话',
    externalSessionId: null,
    cwd: null,
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    createdAt: RECENT_ACTIVITY_AT,
    updatedAt: RECENT_ACTIVITY_AT,
    endedAt: null,
    ...overrides,
  };
}

function makeTodo(overrides: Partial<TodoItemData> = {}): TodoItemData {
  return {
    id: 'todo-1',
    type: 'permission_request',
    priority: 'immediate',
    title: '权限请求',
    description: null,
    isRead: false,
    data: {
      requestId: 'perm-1',
      sessionId: 'sess-1',
      toolCallId: 'tc-1',
      options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }],
    },
    createdAt: '2026-11-27T01:00:00Z',
    ...overrides,
  };
}

function renderPanel(overrides: {
  sessions?: SessionData[];
  todos?: TodoItemData[];
  mobile?: boolean;
} = {}) {
  const {
    sessions = [makeSession()],
    todos = [],
    mobile = false,
  } = overrides;
  return render(
    <SessionsPanel
      sessions={sessions}
      controllers={[makeController()]}
      filterQuery=""
      onClearFilter={vi.fn()}
      resolveWorkingDirectoryName={() => 'z-agent-gear'}
      todos={todos}
      mobile={mobile}
    />,
  );
}

describe('SessionsPanel 会话卡状态/待介入徽标（D-01 / D-05 / D-12）', () => {
  it('托管 Bot 会话不显示未知工作目录，展示「服务端托管」', () => {
    renderPanel({
      sessions: [
        makeSession({
          id: 'sess-hosted-bot',
          botId: 'bot-1',
          runtimeKind: 'HOSTED_TOOL_LOOP',
          controllerId: null,
          controllerName: null,
          acpServerType: null,
          cwd: null,
        }),
      ],
    });
    const card = screen.getByTestId('sidebar-session-list').querySelector('li')!;
    expect(within(card).getByTestId('session-hosted-bot-label')).toHaveTextContent('服务端托管');
    expect(card.textContent).not.toContain('未知工作目录');
    expect(within(card).getByTestId('session-bot-badge')).toHaveTextContent('Bot');
  });

  it('Bot 会话展示 Bot 标识并可进入会话详情（含历史回看）', () => {
    renderPanel({
      sessions: [makeSession({ id: 'sess-bot', botId: 'bot-1', runtimeKind: 'HOSTED_TOOL_LOOP' })],
    });
    const card = screen.getByTestId('sidebar-session-list').querySelector('li')!;
    expect(within(card).getByTestId('session-bot-badge')).toHaveTextContent('Bot');
    expect(card.querySelector('a')).toHaveAttribute('href', '/sessions/sess-bot');
  });

  it('T-D01：移动端会话卡行 1 渲染 SESSION_STATUS_MATRIX 状态徽标', () => {
    renderPanel({ mobile: true, sessions: [makeSession({ status: 'running' })] });
    const card = screen.getByTestId('sidebar-session-list').querySelector('li')!;
    const badge = within(card).getByTestId('session-card-status-badge');
    expect(badge).toHaveAttribute('data-status', 'running');
    expect(badge.textContent).toBe('工作中');
  });

  it('T-D01b：移动端六态状态文案全部来自状态矩阵', () => {
    const statuses = [
      ['creating', '创建中'],
      ['connecting', '连接中'],
      ['idling', '空闲'],
      ['running', '工作中'],
      ['disconnected', '已断连'],
      ['ended', '已结束'],
    ] as const;
    renderPanel({
      mobile: true,
      sessions: statuses.map(([status], index) => makeSession({ id: `s-${index}`, status })),
    });
    const badges = screen.getAllByTestId('session-card-status-badge');
    expect(badges.map((badge) => badge.textContent)).toEqual(statuses.map(([, label]) => label));
  });

  it('T-D01d：桌面会话卡保持 Stitch 02 布局——不显示状态文字徽标，时间仍在行 1', () => {
    renderPanel({ mobile: false, sessions: [makeSession({ status: 'running' })] });
    const card = screen.getByTestId('sidebar-session-list').querySelector('li')!;
    expect(within(card).queryByTestId('session-card-status-badge')).toBeNull();
    const firstRow = card.querySelector('.truncate')?.parentElement;
    expect(firstRow?.textContent).toMatch(/\d+m|刚刚|昨天|\d+h|\d+d/);
  });

  it('T-D05：存在待处理权限审批的会话显示「待介入」徽标（桌面会话卡同源）', () => {
    renderPanel({
      sessions: [makeSession({ id: 'sess-1' }), makeSession({ id: 'sess-2', title: '无审批会话' })],
      todos: [makeTodo({ data: { requestId: 'perm-1', sessionId: 'sess-1', toolCallId: 'tc-1', options: [] } })],
    });
    const cards = screen.getByTestId('sidebar-session-list').querySelectorAll('li');
    expect(within(cards[0] as HTMLElement).getByTestId('session-pending-badge').textContent).toBe('待介入');
    expect(within(cards[1] as HTMLElement).queryByTestId('session-pending-badge')).toBeNull();
    // 桌面卡不加状态文字徽标（仅移动端）
    expect(within(cards[0] as HTMLElement).queryByTestId('session-card-status-badge')).toBeNull();
  });

  it('T-D01c：已解决/已过期的审批不再标记待介入', () => {
    renderPanel({
      sessions: [makeSession({ id: 'sess-1' }), makeSession({ id: 'sess-2', title: '过期会话' })],
      todos: [
        makeTodo({ id: 't-resolved', resolution: 'accepted', data: { requestId: 'p1', sessionId: 'sess-1', toolCallId: 'tc', options: [] } }),
        makeTodo({
          id: 't-expired',
          type: 'elicitation_request',
          data: null,
          elicitationData: {
            requestId: 'e1',
            sessionId: 'sess-2',
            mode: 'form',
            message: '过期问询',
          },
          expiresAt: '2020-01-01T00:00:00Z',
        }),
      ],
    });
    expect(screen.queryByTestId('session-pending-badge')).toBeNull();
  });

  it('T-D12：移动端列表置顶「N 项待处理审批 需人工裁决」琥珀横幅', () => {
    renderPanel({
      mobile: true,
      todos: [
        makeTodo({ id: 't1' }),
        makeTodo({
          id: 't2',
          type: 'elicitation_request',
          data: null,
          elicitationData: { requestId: 'e2', sessionId: 'sess-1', mode: 'form', message: '请选择环境' },
        }),
      ],
    });
    const banner = screen.getByTestId('mobile-pending-approvals-banner');
    expect(banner.textContent).toContain('2 项待处理审批');
    expect(banner.textContent).toContain('需人工裁决');
  });

  it('T-D12b：桌面端不渲染移动端横幅；无待审批时移动端也不渲染', () => {
    const { unmount } = renderPanel({ mobile: false, todos: [makeTodo()] });
    expect(screen.queryByTestId('mobile-pending-approvals-banner')).toBeNull();
    unmount();

    renderPanel({ mobile: true, todos: [] });
    expect(screen.queryByTestId('mobile-pending-approvals-banner')).toBeNull();
  });

  it('工作目录筛选标签展示目录名并能清除筛选', () => {
    const onClear = vi.fn();
    render(
      <SessionsPanel
        sessions={[makeSession()]}
        controllers={[makeController()]}
        filterQuery=""
        onClearFilter={vi.fn()}
        resolveWorkingDirectoryName={() => 'z-agent-gear'}
        workingDirectoryFilterLabel="project"
        onClearWorkingDirectoryFilter={onClear}
      />,
    );
    expect(screen.getByTestId('working-directory-filter-chip')).toHaveTextContent('project');
    fireEvent.click(screen.getByTestId('working-directory-filter-clear'));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

});

describe('SessionsPanel cliAttentionActive 警示状态', () => {
  it('桌面端展示需要关注徽标与摘要，圆点切 warning 语义', () => {
    renderPanel({
      sessions: [makeSession({
        id: 'sess-cli',
        status: 'running',
        protocolMode: 'PTY_CLI',
        cliAttentionActive: true,
        cliAttentionMessage: '需要确认继续部署',
      })],
    });
    const card = screen.getByTestId('sidebar-session-list').querySelector('li')!;
    expect(within(card).getByTestId('session-attention-badge')).toHaveTextContent('需要关注');
    expect(within(card).getByTestId('session-attention-summary')).toHaveTextContent('需要确认继续部署');
    expect(card.querySelector('.bg-warning')).not.toBeNull();
    expect(card.querySelector('a')).toHaveAttribute('href', '/sessions/sess-cli');
  });

  it('移动端状态徽标文案切「需要关注」', () => {
    renderPanel({
      mobile: true,
      sessions: [makeSession({
        id: 'sess-cli',
        status: 'running',
        protocolMode: 'PTY_CLI',
        cliAttentionActive: true,
        cliAttentionMessage: '等待处理',
      })],
    });
    const badge = screen.getByTestId('session-card-status-badge');
    expect(badge).toHaveTextContent('需要关注');
    expect(badge).toHaveAttribute('data-status', 'needs_attention');
  });
});
