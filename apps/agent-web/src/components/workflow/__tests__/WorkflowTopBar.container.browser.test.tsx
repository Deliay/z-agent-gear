import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import WorkflowTopBar from '../WorkflowTopBar';
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow';

function node(overrides: Partial<WorkflowNodeData> = {}): WorkflowNodeData {
  return {
    id: 'n1',
    nodeKey: 'review',
    type: 'HUMAN',
    name: '人工评审',
    description: null,
    status: 'READY',
    stage: '评审',
    sessionId: null,
    prompts: null,
    artifactTitles: null,
    agentConfig: null,
    requiresWorktree: null,
    linkUpstreamPullRequest: false,
    sortOrder: 1,
    dependsOn: [],
    createdAt: '2026-11-27T00:00:00Z',
    startedAt: null,
    reworkedAt: null,
    reworkCount: 0,
    retryCount: 0,
    nextRetryAt: null,
    rejectInfo: null,
    failInfo: null,
    tokenUsage: null,
    queuedAt: null,
    queuePosition: null,
    ...overrides,
  };
}

function makeInstance(overrides: Partial<WorkflowInstanceData> = {}): WorkflowInstanceData {
  return {
    id: 'inst-1',
    configuredWorkflowId: 'cfg-1',
    controllerId: 'ctrl-1',
    workingDirectoryId: 'ws-1',
    name: '超长工作流实例名称' + 'a'.repeat(120),
    currentNodeNames: [],
    lastNodeName: '人工评审',
    lastNodeStatus: 'READY',
    archived: false,
    workingDirectory: { id: 'ws-1', name: 'z-agent-gear' },
    controller: { id: 'ctrl-1', name: 'cloud-dev-01' },
    workflowWorktreePath: '/repo/.worktrees/ui-refactor',
    workflowWorktreeBranch: 'feat/ui-refactor',
    nodes: [
      node({ id: 'n0', type: 'AI', name: '代码实现', status: 'DONE' }),
      node({ id: 'n1', type: 'HUMAN', name: '人工评审', status: 'READY' }),
    ],
    blackboard: [{ key: 'k', value: 'v', updatedAt: '' }],
    blackboardTrash: [],
    additionalPrompts: [{ key: 'p', value: '提示' }],
    pullRequestLinks: [],
    pendingInteractionSessionIds: [],
    resourceUnreleased: true,
    createdAt: '2026-11-27T00:00:00Z',
    updatedAt: '2026-11-27T05:00:00Z',
    ...overrides,
  };
}

async function waitLayout(expected: string) {
  await expect
    .poll(() => document.querySelector('[data-testid="workflow-top-bar"]')?.getAttribute('data-layout'))
    .toBe(expected);
}

async function renderTopBar(width: number, instance = makeInstance(), viewMode: 'list' | 'graph' = 'graph') {
  const onOpenPendingApproval = vi.fn();
  const onOpenResourceScope = vi.fn();
  const onOpenRename = vi.fn();
  const onOpenInspector = vi.fn();
  const onArchive = vi.fn();
  const onOpenDelete = vi.fn();
  const onViewModeChange = vi.fn();
  const view = await renderWithProviders(
    <div style={{ width: `${width}px` }} data-testid="topbar-host">
      <WorkflowTopBar
        instance={instance}
        viewMode={viewMode}
        onViewModeChange={onViewModeChange}
        onOpenRename={onOpenRename}
        onOpenInspector={onOpenInspector}
        onOpenPendingApproval={onOpenPendingApproval}
        onArchive={onArchive}
        onOpenDelete={onOpenDelete}
        onOpenResourceScope={onOpenResourceScope}
      />
    </div>,
    { withToaster: false },
  );
  return {
    ...view,
    onOpenPendingApproval,
    onOpenResourceScope,
    onOpenRename,
    onOpenInspector,
    onArchive,
    onOpenDelete,
    onViewModeChange,
  };
}

describe('WorkflowTopBar 容器档位适配（browser，T-SHC-B39~52）', () => {
  it('1440/1104/1024 wide：名称截断、进度/待审批常驻、环境胶囊与完整视图切换无溢出', async () => {
    await setViewport({ width: 1600, height: 900 });
    for (const width of [1440, 1104, 1024]) {
      const screen = await renderTopBar(width);
      await waitLayout('wide');
      const header = document.querySelector('[data-testid="workflow-top-bar"]') as HTMLElement;
      const title = header.querySelector('h1') as HTMLElement;
      expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
      await expect.element(screen.getByTestId('workflow-progress-badge')).toHaveTextContent('1/2');
      await expect.element(screen.getByTestId('workflow-pending-approval')).toBeVisible();
      await screen.getByTestId('workflow-pending-approval').click();
      expect(screen.onOpenPendingApproval).toHaveBeenCalledTimes(1);
      await expect.element(screen.getByTestId('workflow-inspector-toggle')).toHaveTextContent('实例资源');
      await expect.element(screen.getByTestId('workflow-inspector-toggle')).toHaveTextContent('2');
      await screen.getByTestId('workflow-inspector-toggle').click();
      expect(screen.onOpenInspector).toHaveBeenCalledTimes(1);
      await expect.element(screen.getByTestId('workflow-topbar-resource-unreleased')).toHaveTextContent('资源未释放');
      await screen.getByTestId('workflow-topbar-resource-unreleased').click();
      expect(screen.onOpenResourceScope).toHaveBeenCalledTimes(1);
      await expect.element(screen.getByRole('radio', { name: '画布' })).toBeVisible();
      await expect.element(screen.getByRole('radio', { name: '列表' })).toBeVisible();
      await expect.element(screen.getByTestId('env-capsule-trigger')).toBeVisible();
      await screen.getByTestId('env-capsule-trigger').click();
      const content = screen.getByTestId('env-capsule-content');
      await expect.element(content).toHaveTextContent('cloud-dev-01');
      await expect.element(content).toHaveTextContent('工作目录');
      await expect.element(content).toHaveTextContent('feat/ui-refactor');
      await expect.element(content).toHaveTextContent('创建时间');
      expect(content.element().textContent).not.toContain('2026-11-27T00:00:00Z');
      expect(content.element().querySelector('.tabular-nums')).not.toBeNull();
      await screen.getByTestId('env-capsule-trigger').click();
      expectNoHorizontalOverflow(header);
      await screen.unmount();
    }
  });

  it('896/768 compact：保留进度/待审批/紧凑环境图标与资源入口；最近节点状态进菜单；无溢出', async () => {
    await setViewport({ width: 1600, height: 900 });
    for (const width of [896, 768]) {
      const screen = await renderTopBar(width);
      await waitLayout('compact');
      const header = document.querySelector('[data-testid="workflow-top-bar"]') as HTMLElement;
      await expect.element(screen.getByTestId('workflow-progress-badge')).toBeVisible();
      await expect.element(screen.getByTestId('workflow-pending-approval')).toBeVisible();
      expect(document.querySelector('[data-testid="workflow-last-node-status"]')).toBeNull();
      const envTrigger = screen.getByTestId('env-capsule-trigger');
      await expect.element(envTrigger).toBeVisible();
      expect(envTrigger.element().getAttribute('data-variant')).toBe('compact');
      expect(envTrigger.element().getAttribute('aria-label')).toBe('环境信息');
      await envTrigger.click();
      const content = screen.getByTestId('env-capsule-content');
      await expect.element(content).toHaveTextContent('feat/ui-refactor');
      await userEvent.keyboard('{Escape}');

      const unreleased = screen.getByTestId('workflow-topbar-resource-unreleased');
      expect(unreleased.element().getAttribute('data-variant')).toBe('compact');
      expect(unreleased.element().getAttribute('aria-label')).toContain('资源未释放');
      await unreleased.click();
      expect(screen.onOpenResourceScope).toHaveBeenCalledTimes(1);

      const inspector = screen.getByTestId('workflow-inspector-toggle');
      expect(inspector.element().getAttribute('aria-label')).toContain('实例资源');
      expect(inspector.element().getAttribute('aria-label')).toContain('2');
      await expect.element(screen.getByRole('radio', { name: '画布' })).toBeVisible();
      await screen.getByTestId('workflow-more-actions').click();
      await expect.element(screen.getByTestId('workflow-overflow-last-node-status')).toHaveTextContent(
        '人工评审 · 待审批',
      );
      expect(document.querySelector('[data-testid="workflow-overflow-env-info"]')).toBeNull();
      await userEvent.keyboard('{Escape}');
      expectNoHorizontalOverflow(header);
      await screen.unmount();
    }
  });

  it('639 narrow 桌面：紧凑视图切换可切换画布/列表；菜单承载环境信息/最近节点/资源警示/重命名；Dialog 字段完整且无实例级 Harness', async () => {
    await setViewport({ width: 1600, height: 900 });
    const screen = await renderTopBar(639);
    await waitLayout('narrow');
    const header = document.querySelector('[data-testid="workflow-top-bar"]') as HTMLElement;
    await expect.element(screen.getByTestId('workflow-progress-badge')).toBeVisible();
    await expect.element(screen.getByTestId('workflow-pending-approval')).toBeVisible();
    expect(document.querySelector('[data-testid="env-capsule-trigger"]')).toBeNull();
    expect(document.querySelector('[data-testid="workflow-topbar-resource-unreleased"]')).toBeNull();
    const compactToggle = screen.getByTestId('workflow-view-toggle-compact');
    await expect.element(compactToggle).toBeVisible();
    await screen.getByRole('button', { name: '列表' }).click();
    expect(screen.onViewModeChange).toHaveBeenCalledWith('list');
    await screen.getByRole('button', { name: '画布' }).click();
    expect(screen.onViewModeChange).toHaveBeenCalledWith('graph');

    const inspector = screen.getByTestId('workflow-inspector-toggle');
    expect(inspector.element().getAttribute('aria-label')).toContain('实例资源');
    expect(inspector.element().getAttribute('aria-label')).toContain('2');

    await screen.getByTestId('workflow-more-actions').click();
    await expect.element(screen.getByTestId('workflow-overflow-last-node-status')).toBeVisible();
    await expect.element(screen.getByTestId('workflow-overflow-resource-unreleased')).toHaveTextContent('资源未释放');
    await screen.getByTestId('workflow-overflow-resource-unreleased').click();
    expect(screen.onOpenResourceScope).toHaveBeenCalledTimes(1);

    await screen.getByTestId('workflow-more-actions').click();
    await screen.getByTestId('workflow-overflow-rename').click();
    expect(screen.onOpenRename).toHaveBeenCalledTimes(1);

    await screen.getByTestId('workflow-more-actions').click();
    await screen.getByTestId('workflow-overflow-env-info').click();
    await expect.element(screen.getByTestId('workflow-more-menu')).not.toBeInTheDocument();
    const dialog = screen.getByTestId('workflow-env-dialog');
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog).toHaveTextContent('cloud-dev-01');
    await expect.element(dialog).toHaveTextContent('工作目录');
    await expect.element(dialog).toHaveTextContent('z-agent-gear');
    await expect.element(dialog).toHaveTextContent('feat/ui-refactor');
    await expect.element(dialog).toHaveTextContent('创建时间');
    expect(dialog.element().textContent).not.toContain('2026-11-27T00:00:00Z');
    expect(dialog.element().textContent).not.toContain('Harness');
    await userEvent.keyboard('{Escape}');
    await expect.element(dialog).not.toBeInTheDocument();

    await screen.getByTestId('workflow-more-actions').click();
    await screen.getByTestId('workflow-menu-archive').click();
    expect(screen.onArchive).toHaveBeenCalledTimes(1);
    await screen.getByTestId('workflow-more-actions').click();
    await screen.getByTestId('workflow-menu-delete').click();
    expect(screen.onOpenDelete).toHaveBeenCalledTimes(1);
    expectNoHorizontalOverflow(header);
  });

  it('360/390 移动端：仅列表视图（不渲染视图切换），菜单保留环境/警示/重命名且待审批常驻', async () => {
    await setViewport({ width: 390, height: 844 });
    const screen = await renderTopBar(390, makeInstance({ archived: true }));
    await waitLayout('narrow');
    const header = document.querySelector('[data-testid="workflow-top-bar"]') as HTMLElement;
    expect(document.querySelector('[data-testid="workflow-view-toggle-compact"]')).toBeNull();
    expect(document.querySelector('[role="radiogroup"][aria-label="视图切换"]')).toBeNull();
    await expect.element(screen.getByTestId('workflow-pending-approval')).toBeVisible();
    await screen.getByTestId('workflow-more-actions').click();
    await expect.element(screen.getByTestId('workflow-menu-archive')).toHaveTextContent('取消归档');
    await expect.element(screen.getByTestId('workflow-overflow-env-info')).toBeVisible();
    await expect.element(screen.getByTestId('workflow-overflow-resource-unreleased')).toBeVisible();
    await expect.element(screen.getByTestId('workflow-overflow-rename')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expectNoHorizontalOverflow(header);
  });
});
