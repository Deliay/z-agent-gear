import { describe, expect, it, vi } from 'vitest';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setAppViewportOverride,
  setViewport,
} from '@/test/browser';
import type {
  WorkgroupData,
  WorkgroupMemberData,
  WorkgroupMessageData,
} from '@/graphql/workgroup';
import WorkgroupEnvironmentSummary from '../WorkgroupEnvironmentSummary';
import WorkgroupMessagesTab from '../WorkgroupMessagesTab';
import WorkgroupDashboardTab from '../WorkgroupDashboardTab';
import WorkgroupGraphTab from '../WorkgroupGraphTab';

const LONG_GOAL = `超长目标${'目'.repeat(600)}`;
/** 契约允许的最大目标长度：用于验证展开后不挤占页签/内容区 */
const MAX_LENGTH_GOAL = '目'.repeat(32_000);
const LONG_PATH = `/home/worker/workspace/${'very-long-directory-name/'.repeat(12)}repo`;

const members: WorkgroupMemberData[] = [
  {
    id: 'm-1',
    slug: 'orchestrator',
    kind: 'ORCHESTRATOR',
    subject: '编排者',
    statusSubject: null,
    statusDescription: null,
    state: 'ACTIVE',
    sessionId: 's-1',
    agentConfig: null,
    worktreeMode: 'INHERIT',
    worktreeScope: 'MEMBER_ISOLATED',
    worktreePath: '/w/orchestrator',
    worktreeBranch: 'wg/orchestrator',
    createdAt: '2026-12-13T00:00:00.000Z',
    destroyedAt: null,
  },
  {
    id: 'm-2',
    slug: 'backend',
    kind: 'MEMBER',
    subject: '后端开发',
    statusSubject: null,
    statusDescription: null,
    state: 'FAILED',
    sessionId: null,
    failReason: '控制器离线',
    agentConfig: null,
    worktreeMode: 'INHERIT',
    worktreeScope: null,
    worktreePath: null,
    worktreeBranch: null,
    createdAt: '2026-12-13T00:01:00.000Z',
    destroyedAt: null,
  },
  {
    id: 'm-3',
    slug: 'frontend',
    kind: 'MEMBER',
    subject: '前端开发',
    statusSubject: null,
    statusDescription: null,
    state: 'DESTROYED',
    sessionId: 's-3',
    agentConfig: null,
    worktreeMode: 'INHERIT',
    worktreeScope: null,
    worktreePath: null,
    worktreeBranch: null,
    createdAt: '2026-12-13T00:02:00.000Z',
    destroyedAt: '2026-12-13T01:00:00.000Z',
  },
];

const messages: WorkgroupMessageData[] = [
  {
    id: 'msg-1',
    slug: 'm1',
    subject: `超长主题${'b'.repeat(120)}`,
    description: `超长摘要${'c'.repeat(120)}`,
    sender: 'orchestrator',
    receivers: ['backend', 'frontend'],
    unreadForHuman: true,
    delivery: 'QUEUE',
    createdAt: '2026-12-13T00:10:00.000Z',
  },
];

function workgroup(): WorkgroupData {
  return {
    id: 'wg-1',
    name: '窄视口协作组',
    status: 'ACTIVE',
    controllerId: 'ctrl-1',
    workspaceId: 'ws-1',
    worktreeMode: 'GROUP_SHARED',
    initNewWorktree: false,
    worktreePath: LONG_PATH,
    worktreeBranch: 'wg/narrow',
    worktreeCleanupState: 'NONE',
    worktreeCleanupError: null,
    worktreeCleanupAttemptedAt: null,
    worktreeRemovedAt: null,
    unreadForHuman: 1,
    createdAt: '2026-12-13T00:00:00.000Z',
    members,
    messages,
    goal: LONG_GOAL,
    agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null },
    workingDirectory: {
      id: 'ws-1',
      name: `超长项目名${'名'.repeat(120)}`,
      path: LONG_PATH,
      controllerName: '本机',
    },
  };
}

const VIEWPORT_WIDTHS = [320, 375];

describe('工作组 #765 窄视口布局（T-WGFB-WEB-B1）', () => {
  it.each(VIEWPORT_WIDTHS)('%ipx 环境摘要展开后长目标/长路径无横向溢出', async (width) => {
    await setViewport({ width, height: 812 });
    const screen = await renderWithProviders(
      <div data-testid="env-shell" className="w-full max-w-full" style={{ width }}>
        <WorkgroupEnvironmentSummary workgroup={workgroup()} />
      </div>,
      { withToaster: false },
    );

    await screen.getByTestId('workgroup-environment-toggle').click();
    await expect.element(screen.getByTestId('workgroup-environment-goal')).toBeVisible();
    await expect
      .element(screen.getByTestId('workgroup-environment-workspace'))
      .toHaveTextContent(LONG_PATH.slice(0, 24));

    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(screen.getByTestId('env-shell').element() as HTMLElement);
  });

  it.each(VIEWPORT_WIDTHS)('%ipx 群消息接收者面板与工具栏无横向溢出', async (width) => {
    await setViewport({ width, height: 812 });
    const screen = await renderWithProviders(
      <div data-testid="messages-shell" className="w-full max-w-full" style={{ width }}>
        <WorkgroupMessagesTab
          messages={messages}
          workgroupId="wg-1"
          members={members}
          unreadForHuman={1}
        />
      </div>,
      { withToaster: false },
    );

    await screen.getByTestId('workgroup-receiver-toggle').click();
    await screen.getByTestId('workgroup-receiver-inactive-toggle').click();
    await expect
      .element(screen.getByTestId('workgroup-receiver-inactive-frontend'))
      .toHaveTextContent('已销毁');

    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(screen.getByTestId('messages-shell').element() as HTMLElement);
  });

  it.each(VIEWPORT_WIDTHS)('%ipx 成员兜底按钮与拓扑节点不撑破容器', async (width) => {
    await setViewport({ width, height: 812 });
    const onSelectMember = vi.fn();
    const screen = await renderWithProviders(
      <div data-testid="fallback-shell" className="w-full max-w-full" style={{ width }}>
        <WorkgroupDashboardTab
          members={members}
          onSelectMember={vi.fn()}
          onRetryMember={vi.fn(async () => undefined)}
          onDestroyMember={vi.fn(async () => undefined)}
        />
        <div className="h-[420px]" data-testid="graph-shell">
          <WorkgroupGraphTab members={members} messages={messages} onSelectMember={onSelectMember} />
        </div>
      </div>,
      { withToaster: false },
    );

    await expect.element(screen.getByTestId('workgroup-member-retry-backend')).toBeVisible();
    const backendNode = screen.getByTestId('workgroup-graph-node-backend');
    await expect.element(backendNode).toBeVisible();
    // React Flow 的 fitView 过渡会让 locator 稳定性等待超时，直接派发 DOM 点击验证联动
    (backendNode.element() as HTMLElement).click();
    expect(onSelectMember).toHaveBeenCalledWith(expect.objectContaining({ slug: 'backend' }));

    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(screen.getByTestId('fallback-shell').element() as HTMLElement);
  });

  it('T-WGFB-WEB-B1b: 1280×900 展开 32,000 字目标后页签与内容区仍可达，目标内部滚动', async () => {
    await setViewport({ width: 1280, height: 900 });
    const screen = await renderWithProviders(
      <div
        data-testid="page-shell"
        className="flex h-[900px] min-h-0 flex-col overflow-hidden bg-background"
      >
        <div className="grid grid-cols-1 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_420px]">
          <section
            data-testid="session-pane"
            className="min-h-[calc(var(--app-viewport-height)*0.5)] min-w-0 border-b border-border lg:min-h-0 lg:border-b-0 lg:border-r"
          />
          <aside className="flex min-h-0 min-w-0 flex-col">
            <header className="shrink-0 space-y-2 border-b border-border bg-card px-4 py-3">
              <h1 className="min-w-0 max-w-full truncate text-base font-semibold text-foreground">
                窄视口协作组
              </h1>
              <WorkgroupEnvironmentSummary
                workgroup={{ ...workgroup(), goal: MAX_LENGTH_GOAL }}
              />
            </header>
            <div
              role="tablist"
              data-testid="shell-tablist"
              className="flex shrink-0 items-center gap-1 border-b border-border px-3"
            >
              <button type="button" role="tab" className="h-10 px-3 text-sm">
                成员概览
              </button>
              <button type="button" role="tab" className="h-10 px-3 text-sm">
                群消息
              </button>
            </div>
            <div
              data-testid="shell-tab-content"
              className="min-h-0 flex-1 overflow-y-auto p-4 text-sm"
            >
              页签内容区
            </div>
          </aside>
        </div>
      </div>,
      { withToaster: false },
    );

    await screen.getByTestId('workgroup-environment-toggle').click();

    const shell = screen.getByTestId('page-shell').element() as HTMLElement;
    const tablist = screen.getByTestId('shell-tablist').element() as HTMLElement;
    const content = screen.getByTestId('shell-tab-content').element() as HTMLElement;
    const goal = screen.getByTestId('workgroup-environment-goal').element() as HTMLElement;

    // 页签仍在视口内，且页签内容区保有可用高度
    expect(tablist.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      shell.getBoundingClientRect().bottom,
    );
    expect(content.getBoundingClientRect().height).toBeGreaterThan(200);
    // 目标区域内部滚动：完整文本可读但不会撑破 header
    expect(goal.scrollHeight).toBeGreaterThan(goal.clientHeight);
    expectNoHorizontalOverflow(shell);
  });
  it('注入有效视口高度时环境摘要 45% 比例区与移动分栏 50% 最小高度等比变化，固定 max-h-56 不变', async () => {
    await setViewport({ width: 390, height: 844 });
    setAppViewportOverride({ heightPx: 600, offsetTopPx: 40 });
    const screen = await renderWithProviders(
      <div className="w-full max-w-full">
        <WorkgroupEnvironmentSummary workgroup={workgroup()} />
        <section
          data-testid="mobile-pane"
          className="min-h-[calc(var(--app-viewport-height)*0.5)] min-w-0"
        />
      </div>,
      { withToaster: false },
    );
    await screen.getByTestId('workgroup-environment-toggle').click();
    await expect.element(screen.getByTestId('workgroup-environment-goal')).toBeVisible();
    const ratioArea = document.querySelector('[class*="0.45"]') as HTMLElement;
    expect(ratioArea).not.toBeNull();
    expect(Number.parseFloat(getComputedStyle(ratioArea).maxHeight)).toBeCloseTo(270, 0);
    const fixedTarget = document.querySelector('.max-h-56') as HTMLElement;
    expect(fixedTarget).not.toBeNull();
    expect(Number.parseFloat(getComputedStyle(fixedTarget).maxHeight)).toBeCloseTo(224, 0);
    const pane = screen.getByTestId('mobile-pane').element() as HTMLElement;
    expect(Number.parseFloat(getComputedStyle(pane).minHeight)).toBeCloseTo(300, 0);
    expectNoHorizontalOverflow(document.documentElement);
  });
});
