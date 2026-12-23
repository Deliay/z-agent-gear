import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import WorkflowTopBar from '../WorkflowTopBar';
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow';

vi.mock('@/components/MobileBackButton', () => ({
  default: () => null,
}));

function node(overrides: Partial<WorkflowNodeData> = {}): WorkflowNodeData {
  return {
    id: 'n1',
    nodeKey: 'review',
    type: 'HUMAN',
    name: '设计方案人工评审',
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
    createdAt: '2026-11-30T00:00:00Z',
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
    name: '前端视觉重构 Phase A',
    currentNodeNames: [],
    lastNodeName: null,
    lastNodeStatus: null,
    archived: false,
    workingDirectory: { id: 'ws-1', name: 'z-agent-gear' },
    controller: { id: 'ctrl-1', name: 'cloud-worker-01' },
    workflowWorktreePath: null,
    workflowWorktreeBranch: null,
    nodes: [node()],
    blackboard: [],
    blackboardTrash: [],
    additionalPrompts: [],
    pullRequestLinks: [],
    pendingInteractionSessionIds: [],
    createdAt: '2026-11-30T00:00:00Z',
    updatedAt: '2026-11-30T00:00:00Z',
    ...overrides,
  };
}

function renderTopBar(instance: WorkflowInstanceData, viewMode: 'list' | 'graph' = 'graph') {
  const onViewModeChange = vi.fn();
  const view = render(
    <WorkflowTopBar
      instance={instance}
      viewMode={viewMode}
      onViewModeChange={onViewModeChange}
      onOpenRename={vi.fn()}
      onOpenInspector={vi.fn()}
      onArchive={vi.fn()}
      onOpenDelete={vi.fn()}
    />,
  );
  return { ...view, onViewModeChange };
}

describe('WorkflowTopBar 待人工审批胶囊（D-06）', () => {
  it('人类节点处于 READY（待审批）时展示琥珀语义胶囊', () => {
    renderTopBar(makeInstance());

    const capsule = screen.getByTestId('workflow-pending-approval');
    expect(capsule).toHaveTextContent('待人工审批');
    expect(capsule.className).toContain('warning');
    expect(capsule).toHaveAttribute('aria-label', expect.stringContaining('待人工审批'));
    // Signal Amber 圆点（无 Emoji）
    expect(capsule.textContent).not.toContain('●');
  });

  it('存在会话待处理交互（pendingInteraction）时同样展示胶囊', () => {
    renderTopBar(
      makeInstance({
        nodes: [node({ id: 'n1', type: 'AI', status: 'RUNNING', sessionId: 'sess-1' })],
        pendingInteractionSessionIds: ['sess-1'],
      }),
    );

    const capsule = screen.getByTestId('workflow-pending-approval');
    expect(capsule).toHaveTextContent('待人工审批');
    expect(capsule).toHaveAttribute('title', expect.stringContaining('待处理交互'));
  });

  it('多个待审批来源合并统计（人类 READY 节点 + 待处理交互去重）', () => {
    renderTopBar(
      makeInstance({
        nodes: [
          node({ id: 'n1', type: 'HUMAN', status: 'READY', sessionId: 'sess-human' }),
          node({ id: 'n2', type: 'AI', status: 'RUNNING', sessionId: 'sess-ai' }),
        ],
        pendingInteractionSessionIds: ['sess-human', 'sess-ai'],
      }),
    );

    expect(screen.getByTestId('workflow-pending-approval')).toHaveTextContent('待人工审批 2');
  });

  it('无待人工介入来源时不渲染胶囊（不误报）', () => {
    renderTopBar(
      makeInstance({
        nodes: [node({ id: 'n1', type: 'AI', status: 'DONE' })],
      }),
    );
    expect(screen.queryByTestId('workflow-pending-approval')).not.toBeInTheDocument();
  });

  it('READY 的非人类节点（等待上游）不算待人工审批', () => {
    renderTopBar(makeInstance({ nodes: [node({ type: 'AI', status: 'READY' })] }));
    expect(screen.queryByTestId('workflow-pending-approval')).not.toBeInTheDocument();
  });
});

describe('WorkflowTopBar 视图切换（D-07）', () => {
  it('文案统一为「画布 / 列表」，不再出现「拓扑图」', () => {
    renderTopBar(makeInstance(), 'graph');

    const graphRadio = screen.getByRole('radio', { name: '画布' });
    const listRadio = screen.getByRole('radio', { name: '列表' });
    expect(graphRadio).toHaveAttribute('aria-checked', 'true');
    expect(listRadio).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('radio', { name: '拓扑图' })).not.toBeInTheDocument();
  });
});

describe('WorkflowTopBar 资源未释放标识（T-WFRS-WEB8）', () => {
  it('resourceUnreleased=true 顶栏展示标识，false 不展示', () => {
    const { unmount } = renderTopBar(makeInstance({ resourceUnreleased: true }));
    expect(screen.getByTestId('workflow-topbar-resource-unreleased')).toHaveTextContent('资源未释放');
    unmount();

    renderTopBar(makeInstance({ resourceUnreleased: false }));
    expect(screen.queryByTestId('workflow-topbar-resource-unreleased')).not.toBeInTheDocument();
  });
});
