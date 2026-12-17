import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WorkgroupMemberData, WorkgroupMessageData } from '@/graphql/workgroup';
import WorkgroupDashboardTab from '../WorkgroupDashboardTab';
import WorkgroupGraphTab from '../WorkgroupGraphTab';

vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>();
  return {
    ...actual,
    ReactFlow: ({
      nodes,
      edges,
    }: {
      nodes: Array<{
        id: string;
        data: { label: string; selected?: boolean; onSelect?: () => void };
      }>;
      edges: Array<{ id: string; label?: string }>;
    }) => (
      <div data-testid="react-flow-mock">
        {nodes.map((node) => (
          <button
            key={node.id}
            type="button"
            data-testid={`graph-node-${node.id}`}
            data-selected={String(Boolean(node.data.selected))}
            onClick={() => node.data.onSelect?.()}
          >
            {node.data.label}
          </button>
        ))}
        {edges.map((edge) => (
          <span key={edge.id} data-testid={`graph-edge-${edge.id}`}>
            {edge.label}
          </span>
        ))}
      </div>
    ),
    Background: () => null,
    Controls: () => null,
  };
});

const members: WorkgroupMemberData[] = [
  {
    id: 'm-1',
    slug: 'orchestrator',
    kind: 'ORCHESTRATOR',
    subject: '编排者',
    statusSubject: '拆解任务',
    statusDescription: '正在安排角色',
    state: 'ACTIVE',
    sessionId: 's-1',
    statusUpdatedAt: '2026-11-28T00:00:30.000Z',
    sessionStatus: 'running',
    lastSessionActivityAt: '2026-11-28T00:00:30.000Z',
    idleActionCount: 0,
    idleActionAt: null,
    idleStalled: false,
    agentConfig: null,
    worktreeMode: 'INHERIT',
    worktreeScope: 'MEMBER_ISOLATED',
    worktreePath: '/home/worker/.zag/worktrees/ws/orchestrator',
    worktreeBranch: 'wg/orchestrator',
    createdAt: '2026-11-28T00:00:00.000Z',
    destroyedAt: null,
  },
  {
    id: 'm-2',
    slug: 'backend',
    kind: 'MEMBER',
    subject: '后端开发',
    statusSubject: null,
    statusDescription: null,
    state: 'DESTROYED',
    sessionId: 's-2',
    agentConfig: { acpServerType: 'opencode', modeId: '', modelId: 'gpt-5' },
    worktreeMode: 'ISOLATED',
    worktreeScope: 'MEMBER_ISOLATED',
    worktreePath: '/home/worker/.zag/worktrees/ws/backend',
    worktreeBranch: 'wg/backend',
    createdAt: '2026-11-28T00:01:00.000Z',
    destroyedAt: '2026-11-28T01:00:00.000Z',
  },
  {
    id: 'm-3',
    slug: 'frontend',
    kind: 'MEMBER',
    subject: '前端开发',
    statusSubject: null,
    statusDescription: null,
    state: 'FAILED',
    sessionId: null,
    agentConfig: null,
    worktreeMode: 'WORKING_DIRECTORY',
    worktreeScope: null,
    worktreePath: null,
    worktreeBranch: null,
    createdAt: '2026-11-28T00:01:30.000Z',
    destroyedAt: null,
  },
];

const messages: WorkgroupMessageData[] = [
  {
    id: 'msg-1',
    slug: 'm1',
    subject: '审查代码',
    description: '请检查依赖图实现',
    sender: 'orchestrator',
    receivers: ['backend'],
    unreadForHuman: false,
    delivery: 'QUEUE',
    createdAt: '2026-11-28T00:02:00.000Z',
  },
  {
    id: 'msg-2',
    slug: 'm2',
    subject: '全员通告',
    description: '今天 18:00 收工',
    sender: 'orchestrator',
    receivers: [],
    unreadForHuman: false,
    delivery: 'INTERRUPT',
    createdAt: '2026-11-28T00:03:00.000Z',
  },
  {
    id: 'msg-3',
    slug: 'm3',
    subject: '审查代码',
    description: '再次审查',
    sender: 'orchestrator',
    receivers: ['backend'],
    unreadForHuman: false,
    // 历史消息缺字段（服务端兜底 QUEUE）：前端按普通展示
    delivery: undefined as unknown as WorkgroupMessageData['delivery'],
    createdAt: '2026-11-28T00:04:00.000Z',
  },
];

describe('WorkgroupDashboardTab', () => {
  it('T-WGOW5: @人类 行展示人类参与者徽标，点击切 Messages tab 而不切会话', () => {
    const onSelectHuman = vi.fn();
    render(
      <WorkgroupDashboardTab
        members={[
          ...members,
          {
            id: 'm-human',
            slug: 'human',
            kind: 'HUMAN',
            subject: '@人类',
            statusSubject: null,
            statusDescription: null,
            state: 'ACTIVE',
            sessionId: null,
            agentConfig: null,
            worktreeMode: 'INHERIT',
            worktreeScope: null,
            worktreePath: null,
            worktreeBranch: null,
            createdAt: '2026-11-28T00:05:00.000Z',
            destroyedAt: null,
          },
        ]}
        onSelectMember={vi.fn()}
        onSelectHuman={onSelectHuman}
      />,
    );
    const row = screen.getByTestId('workgroup-member-row-human');
    expect(within(row).getByText('人类参与者')).toBeInTheDocument();
    expect(within(row).getByText('人类参与者 · 点击查看消息')).toBeInTheDocument();
    fireEvent.click(row);
    expect(onSelectHuman).toHaveBeenCalledWith(expect.objectContaining({ slug: 'human' }));
  });

  it('T-WGWEB8: 渲染成员行、角色徽标、运行态与当前状态描述，并支持行点击切换', () => {
    const onSelectMember = vi.fn();
    render(
      <WorkgroupDashboardTab
        members={members}
        selectedSlug="orchestrator"
        onSelectMember={onSelectMember}
      />,
    );

    expect(screen.getByTestId('workgroup-member-row-orchestrator')).toBeInTheDocument();
    expect(screen.getByTestId('workgroup-member-row-backend')).toBeInTheDocument();

    const orchestratorRow = screen.getByTestId('workgroup-member-row-orchestrator');
    // 编排者徽标 + 角色主题（同文案）
    expect(within(orchestratorRow).getAllByText('编排者')).toHaveLength(2);
    expect(within(orchestratorRow).getByText('执行中')).toBeInTheDocument();
    expect(within(orchestratorRow).getByText('拆解任务')).toBeInTheDocument();

    const backendRow = screen.getByTestId('workgroup-member-row-backend');
    expect(within(backendRow).getByText('后端开发')).toBeInTheDocument();
    expect(within(backendRow).getByText('已销毁')).toBeInTheDocument();
    expect(within(backendRow).getByText('会话已结束，可只读回看。')).toBeInTheDocument();
    expect(within(screen.getByTestId('workgroup-member-row-frontend')).getByText('异常')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('workgroup-member-row-backend'));
    expect(onSelectMember).toHaveBeenCalledWith(expect.objectContaining({ slug: 'backend' }));
  });

  it('归档时展示只读提示', () => {
    render(
      <WorkgroupDashboardTab members={members} onSelectMember={vi.fn()} archived />,
    );
    expect(screen.getByTestId('workgroup-dashboard-archived')).toBeInTheDocument();
  });

  it('T-WGC-WEB1: 成员配置只读展示「继承 / 覆盖」与快照值（模式留空显示默认）', () => {
    render(<WorkgroupDashboardTab members={members} onSelectMember={vi.fn()} />);

    const inherited = screen.getByTestId('workgroup-member-config-orchestrator');
    expect(inherited).toHaveTextContent('继承');
    // #765：组默认配置缺失时降级为「未记录」，不臆造生效值
    expect(inherited).toHaveTextContent('组默认配置未记录');
    expect(inherited.querySelector('button')).toBeNull();

    const overridden = screen.getByTestId('workgroup-member-config-backend');
    expect(overridden).toHaveTextContent('覆盖');
    expect(overridden).toHaveTextContent('OpenCode');
    expect(overridden).toHaveTextContent('默认模式');
    expect(overridden).toHaveTextContent('gpt-5');

    expect(screen.getByTestId('workgroup-member-config-frontend')).toHaveTextContent('继承');
  });

  it('T-WGFB-WEB2: 继承成员展示组默认的实际 Harness / 模式 / 模型', () => {
    render(
      <WorkgroupDashboardTab
        members={[members[0]]}
        onSelectMember={vi.fn()}
        groupAgentConfig={{
          acpServerType: 'codex',
          modeId: 'plan',
          modelId: 'gpt-5',
        }}
      />,
    );

    const inherited = screen.getByTestId('workgroup-member-config-orchestrator');
    expect(inherited).toHaveTextContent('继承');
    expect(inherited).toHaveTextContent('Codex');
    expect(inherited).toHaveTextContent('plan');
    expect(inherited).toHaveTextContent('gpt-5');
    expect(inherited).toHaveAttribute('title', '继承自组默认配置：Codex · plan · gpt-5');
  });

  it('T-WGC-WEB2: @人类 行不展示成员配置', () => {
    render(
      <WorkgroupDashboardTab
        members={[
          ...members,
          {
            id: 'm-human',
            slug: 'human',
            kind: 'HUMAN',
            subject: '@人类',
            statusSubject: null,
            statusDescription: null,
            state: 'ACTIVE',
            sessionId: null,
            agentConfig: null,
            worktreeMode: 'INHERIT',
            worktreeScope: null,
            worktreePath: null,
            worktreeBranch: null,
            createdAt: '2026-11-28T00:05:00.000Z',
            destroyedAt: null,
          },
        ]}
        onSelectMember={vi.fn()}
        onSelectHuman={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('workgroup-member-config-human')).not.toBeInTheDocument();
  });

  it('T-WGWTM-WEB6: 成员卡展示工作目录类型与生效范围（跟随 / 独立 / 直接工作目录 / 共享复用）', () => {
    const sharedMember: WorkgroupMemberData = {
      ...members[1],
      id: 'm-shared',
      slug: 'shared',
      subject: '共享成员',
      worktreeMode: 'INHERIT',
      worktreeScope: 'GROUP_SHARED',
      worktreeBranch: null,
      worktreePath: '/home/worker/.zag/worktrees/ws/group',
    };
    render(
      <WorkgroupDashboardTab
        members={[...members, sharedMember]}
        onSelectMember={vi.fn()}
      />,
    );

    const orchestrator = screen.getByTestId('workgroup-member-worktree-orchestrator');
    expect(orchestrator).toHaveTextContent('跟随组默认');
    expect(orchestrator).toHaveTextContent('成员独立 · 独立副本');

    const backend = screen.getByTestId('workgroup-member-worktree-backend');
    expect(backend).toHaveTextContent('独立副本');
    expect(backend).toHaveTextContent('成员独立 · 独立副本');

    const frontend = screen.getByTestId('workgroup-member-worktree-frontend');
    expect(frontend).toHaveTextContent('直接工作目录');
    expect(frontend).toHaveTextContent('直接使用工作目录');

    const shared = screen.getByTestId('workgroup-member-worktree-shared');
    expect(shared).toHaveTextContent('跟随组默认');
    expect(shared).toHaveTextContent('组共享 · 复用组共享副本');
  });

  it('T-WGWTM-WEB6b: 旧枚举 WORKSPACE 兼容读回退为「直接工作目录」', () => {
    const legacyMember: WorkgroupMemberData = {
      ...members[2],
      id: 'm-legacy',
      slug: 'legacy',
      subject: '旧值成员',
      worktreeMode: 'WORKSPACE',
      worktreeScope: null,
      worktreePath: null,
      worktreeBranch: null,
    };
    render(
      <WorkgroupDashboardTab
        members={[legacyMember]}
        onSelectMember={vi.fn()}
      />,
    );

    const capsule = screen.getByTestId('workgroup-member-worktree-legacy');
    expect(capsule).toHaveTextContent('直接工作目录');
    expect(capsule).toHaveTextContent('直接使用工作目录');
  });

  it('T-WGRW1: FAILED 且有 sessionId 展示失败原因与「继续」，重复点击仅触发一次', async () => {
    let resolveResume: () => void = () => undefined;
    const onResumeMember = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveResume = resolve;
        }),
    );
    render(
      <WorkgroupDashboardTab
        members={[
          ...members,
          {
            id: 'm-4',
            slug: 'tester',
            kind: 'MEMBER',
            subject: '测试',
            statusSubject: null,
            statusDescription: null,
            state: 'FAILED',
            sessionId: 's-4',
            failReason: '控制器离线',
            agentConfig: null,
            worktreeMode: 'ISOLATED',
            worktreeScope: 'MEMBER_ISOLATED',
            worktreePath: '/home/worker/.zag/worktrees/ws/tester',
            worktreeBranch: 'wg/tester',
            createdAt: '2026-11-28T00:06:00.000Z',
            destroyedAt: null,
          },
        ]}
        onSelectMember={vi.fn()}
        onResumeMember={onResumeMember}
      />,
    );

    const row = screen.getByTestId('workgroup-member-row-tester');
    expect(row).toHaveTextContent('失败原因：控制器离线');
    expect(row).toHaveTextContent('可点击「继续」恢复');

    const continueButton = screen.getByTestId('workgroup-member-continue-tester');
    fireEvent.click(continueButton);
    fireEvent.click(continueButton);
    expect(onResumeMember).toHaveBeenCalledTimes(1);
    expect(continueButton).toHaveTextContent('继续中...');
    expect(continueButton).toBeDisabled();

    resolveResume();
    await waitFor(() => expect(continueButton).toHaveTextContent('继续'));
  });

  it('T-WGRW1b: FAILED 但无 sessionId 不展示「继续」，提示由编排者重建角色', () => {
    render(
      <WorkgroupDashboardTab
        members={members}
        onSelectMember={vi.fn()}
        onResumeMember={vi.fn()}
      />,
    );

    const row = screen.getByTestId('workgroup-member-row-frontend');
    expect(within(row).getByText('异常')).toBeInTheDocument();
    expect(row).toHaveTextContent('需编排者重建角色');
    expect(screen.queryByTestId('workgroup-member-continue-frontend')).not.toBeInTheDocument();
  });

  it('T-WGRW1d: 恢复进行中互斥——其余成员的「继续」同步禁用且不会被重复触发', async () => {
    let resolveResume: () => void = () => undefined;
    const onResumeMember = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveResume = resolve;
        }),
    );
    const failedMember = (slug: string, id: string): WorkgroupMemberData => ({
      id,
      slug,
      kind: 'MEMBER',
      subject: slug,
      statusSubject: null,
      statusDescription: null,
      state: 'FAILED',
      sessionId: `s-${slug}`,
      failReason: '控制器离线',
      agentConfig: null,
      worktreeMode: 'WORKING_DIRECTORY',
      worktreeScope: null,
      worktreePath: null,
      worktreeBranch: null,
      createdAt: '2026-11-28T00:08:00.000Z',
      destroyedAt: null,
    });

    render(
      <WorkgroupDashboardTab
        members={[failedMember('alpha', 'm-6'), failedMember('beta', 'm-7')]}
        onSelectMember={vi.fn()}
        onResumeMember={onResumeMember}
      />,
    );

    const alphaButton = screen.getByTestId('workgroup-member-continue-alpha');
    const betaButton = screen.getByTestId('workgroup-member-continue-beta');
    expect(betaButton).toBeEnabled();

    fireEvent.click(alphaButton);

    // 恢复 A 期间：A 展示进行中，B 同样禁用并给出「请稍候」提示，点击被忽略
    expect(alphaButton).toHaveTextContent('继续中...');
    expect(alphaButton).toBeDisabled();
    expect(betaButton).toBeDisabled();
    expect(betaButton).toHaveAttribute('title', '正在恢复其他成员，请稍候');
    fireEvent.click(betaButton);
    expect(onResumeMember).toHaveBeenCalledTimes(1);
    expect(onResumeMember).toHaveBeenCalledWith(expect.objectContaining({ slug: 'alpha' }));

    resolveResume();
    await waitFor(() => expect(betaButton).toBeEnabled());
    expect(alphaButton).toHaveTextContent('继续');
  });

  it('T-WGRW1c: 已归档工作组不展示「继续」', () => {
    render(
      <WorkgroupDashboardTab
        members={[
          {
            id: 'm-5',
            slug: 'reviewer',
            kind: 'MEMBER',
            subject: '评审',
            statusSubject: null,
            statusDescription: null,
            state: 'FAILED',
            sessionId: 's-5',
            failReason: '控制器离线',
            agentConfig: null,
            worktreeMode: 'ISOLATED',
            worktreeScope: 'MEMBER_ISOLATED',
            worktreePath: '/home/worker/.zag/worktrees/ws/reviewer',
            worktreeBranch: 'wg/reviewer',
            createdAt: '2026-11-28T00:07:00.000Z',
            destroyedAt: null,
          },
        ]}
        onSelectMember={vi.fn()}
        onResumeMember={vi.fn()}
        archived
      />,
    );

    expect(screen.queryByTestId('workgroup-member-continue-reviewer')).not.toBeInTheDocument();
  });

  it('T-WGFB-WEB6: 无会话 FAILED（含历史失败编排者）展示「重试拉起」；有会话 FAILED 仅「继续」；编排者/人类不展示销毁', async () => {
    let resolveRetry: () => void = () => undefined;
    const onRetryMember = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRetry = resolve;
        }),
    );
    const failedOrchestrator: WorkgroupMemberData = {
      ...members[0],
      id: 'm-old-orchestrator',
      slug: 'orchestrator-old',
      state: 'FAILED',
      sessionId: null,
      failReason: '会话拉起失败',
    };
    const failedWithoutSession: WorkgroupMemberData = {
      ...members[2],
      failReason: '会话拉起失败',
    };
    const failedWithSession: WorkgroupMemberData = {
      ...members[1],
      id: 'm-with-session',
      slug: 'tester',
      state: 'FAILED',
      sessionId: 's-tester',
    };
    render(
      <WorkgroupDashboardTab
        members={[failedOrchestrator, failedWithoutSession, failedWithSession]}
        onSelectMember={vi.fn()}
        onResumeMember={vi.fn()}
        onRetryMember={onRetryMember}
        onDestroyMember={vi.fn()}
      />,
    );

    // 无会话失败成员（普通成员 + 历史编排者）均可重试拉起
    expect(screen.getByTestId('workgroup-member-retry-frontend')).toBeInTheDocument();
    expect(screen.getByTestId('workgroup-member-retry-orchestrator-old')).toBeInTheDocument();
    expect(
      screen.getByTestId('workgroup-member-row-orchestrator-old'),
    ).toHaveTextContent('可点击「重试拉起」恢复');
    // 有会话失败成员只走「继续」，不展示重试
    expect(screen.getByTestId('workgroup-member-continue-tester')).toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-member-retry-tester')).not.toBeInTheDocument();
    // 销毁仅对 MEMBER 开放：历史失败编排者不提供
    expect(screen.queryByTestId('workgroup-member-destroy-orchestrator-old')).not.toBeInTheDocument();
    expect(screen.getByTestId('workgroup-member-destroy-frontend')).toBeInTheDocument();

    const retryButton = screen.getByTestId('workgroup-member-retry-frontend');
    fireEvent.click(retryButton);
    fireEvent.click(retryButton);
    expect(onRetryMember).toHaveBeenCalledTimes(1);
    expect(retryButton).toHaveTextContent('重试中...');
    expect(retryButton).toBeDisabled();
    // 互斥：其余成员操作入口同步禁用
    expect(screen.getByTestId('workgroup-member-retry-orchestrator-old')).toBeDisabled();

    resolveRetry();
    await waitFor(() => expect(retryButton).toHaveTextContent('重试拉起'));
  });

  it('T-WGFB-WEB6d: 重试拉起失败行内展示错误，按钮恢复可用可再次重试', async () => {
    const onRetryMember = vi.fn(async () => {
      throw new Error('控制器离线，无法拉起会话');
    });
    render(
      <WorkgroupDashboardTab
        members={[members[2]]}
        onSelectMember={vi.fn()}
        onRetryMember={onRetryMember}
      />,
    );

    const retryButton = screen.getByTestId('workgroup-member-retry-frontend');
    fireEvent.click(retryButton);

    expect(
      await screen.findByTestId('workgroup-member-action-error-frontend'),
    ).toHaveTextContent('控制器离线，无法拉起会话');
    expect(retryButton).toBeEnabled();
    expect(retryButton).toHaveTextContent('重试拉起');

    fireEvent.click(retryButton);
    await waitFor(() => expect(onRetryMember).toHaveBeenCalledTimes(2));
  });

  it('T-WGFB-WEB6b: 归档组不提供重试/销毁；已销毁成员不再提供销毁；销毁需二次确认且取消不提交', () => {
    const onDestroyMember = vi.fn();
    const { unmount } = render(
      <WorkgroupDashboardTab
        members={[members[1], members[2]]}
        onSelectMember={vi.fn()}
        onRetryMember={vi.fn()}
        onDestroyMember={onDestroyMember}
        archived
      />,
    );
    expect(screen.queryByTestId('workgroup-member-retry-frontend')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-member-destroy-frontend')).not.toBeInTheDocument();
    unmount();

    // 已销毁成员幂等，不再提供销毁入口
    const { unmount: unmountDestroyed } = render(
      <WorkgroupDashboardTab
        members={[members[1]]}
        onSelectMember={vi.fn()}
        onDestroyMember={onDestroyMember}
      />,
    );
    expect(screen.queryByTestId('workgroup-member-destroy-backend')).not.toBeInTheDocument();
    unmountDestroyed();

    render(
      <WorkgroupDashboardTab
        members={[members[2]]}
        onSelectMember={vi.fn()}
        onDestroyMember={onDestroyMember}
      />,
    );
    fireEvent.click(screen.getByTestId('workgroup-member-destroy-frontend'));
    expect(screen.getByTestId('workgroup-member-destroy-dialog')).toHaveTextContent(
      '不会删除其工作副本',
    );
    fireEvent.click(screen.getByText('取消'));
    expect(onDestroyMember).not.toHaveBeenCalled();
  });

  it('T-WGFB-WEB6c: 销毁失败在弹窗内就地展示服务端文案', async () => {
    const onDestroyMember = vi.fn(async () => {
      throw new Error('mutation 已拒绝：请刷新后重试');
    });
    render(
      <WorkgroupDashboardTab
        members={[members[2]]}
        onSelectMember={vi.fn()}
        onDestroyMember={onDestroyMember}
      />,
    );

    fireEvent.click(screen.getByTestId('workgroup-member-destroy-frontend'));
    fireEvent.click(screen.getByTestId('workgroup-member-destroy-submit'));

    await waitFor(() => expect(onDestroyMember).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('workgroup-member-destroy-error')).toHaveTextContent(
      'mutation 已拒绝：请刷新后重试',
    );
    expect(screen.getByTestId('workgroup-member-destroy-dialog')).toBeInTheDocument();
  });
});

describe('WorkgroupGraphTab', () => {
  it('按成员渲染节点、按同向消息聚合边并展示主题 ×次数', () => {
    render(<WorkgroupGraphTab members={members} messages={messages} />);

    expect(screen.getByTestId('react-flow-mock')).toBeInTheDocument();
    expect(screen.getByTestId('graph-node-orchestrator')).toHaveTextContent('编排者');
    expect(screen.getByTestId('graph-node-backend')).toHaveTextContent('后端开发');
    // m1 + m2（广播）+ m3 同向聚合为一条，label 为主题 ×条数
    expect(screen.getByTestId('graph-edge-orchestrator->backend')).toHaveTextContent('审查代码 ×3');
    expect(screen.getByText(/共 3 个角色、2 条依赖边/)).toBeInTheDocument();
  });

  it('无成员时展示空态', () => {
    render(<WorkgroupGraphTab members={[]} messages={[]} />);
    expect(screen.getByText('暂无成员')).toBeInTheDocument();
  });

  it('T-WGFB-WEB8: 点击成员节点回到页面切换左侧会话，人类节点回调切群消息，当前成员高亮', () => {
    const onSelectMember = vi.fn();
    const human: WorkgroupMemberData = {
      id: 'm-human',
      slug: 'human',
      kind: 'HUMAN',
      subject: '@人类',
      statusSubject: null,
      statusDescription: null,
      state: 'ACTIVE',
      sessionId: null,
      agentConfig: null,
      worktreeMode: 'INHERIT',
      worktreeScope: null,
      worktreePath: null,
      worktreeBranch: null,
      createdAt: '2026-11-28T00:05:00.000Z',
      destroyedAt: null,
    };

    render(
      <WorkgroupGraphTab
        members={[...members, human]}
        messages={messages}
        selectedSlug="backend"
        onSelectMember={onSelectMember}
      />,
    );

    expect(screen.getByTestId('graph-node-backend')).toHaveAttribute('data-selected', 'true');
    expect(screen.getByTestId('graph-node-orchestrator')).toHaveAttribute(
      'data-selected',
      'false',
    );

    fireEvent.click(screen.getByTestId('graph-node-backend'));
    expect(onSelectMember).toHaveBeenCalledWith(expect.objectContaining({ slug: 'backend' }));

    fireEvent.click(screen.getByTestId('graph-node-human'));
    expect(onSelectMember).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'HUMAN' }),
    );
  });
});
