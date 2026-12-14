import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  GET_WORKGROUP,
  GET_WORKGROUP_SUMMARIES,
  type WorkgroupMemberData,
  type WorkgroupMessageData,
} from '@/graphql/workgroup';
import WorkgroupDashboardTab from '../WorkgroupDashboardTab';
import WorkgroupMessagesTab from '../WorkgroupMessagesTab';
import WorkgroupGraphTab from '../WorkgroupGraphTab';

const { sendMessageMock, refetchQueriesMock, loadBodyMock } = vi.hoisted(() => ({
  sendMessageMock: vi.fn(async () => ({ data: {} })),
  refetchQueriesMock: vi.fn(),
  loadBodyMock: vi.fn(async (options?: { variables?: { id?: string } }) => ({
    data: {
      workgroupMessageBody: { id: options?.variables?.id ?? 'msg-1', body: '消息正文内容' },
    },
  })),
}));

vi.mock('@apollo/client/react', () => ({
  useLazyQuery: () => [loadBodyMock, { loading: false }],
  useMutation: () => [sendMessageMock, { loading: false }],
  useApolloClient: () => ({ refetchQueries: refetchQueriesMock }),
}));

vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>();
  return {
    ...actual,
    ReactFlow: ({
      nodes,
      edges,
    }: {
      nodes: Array<{ id: string; data: { label: string } }>;
      edges: Array<{ id: string; label?: string }>;
    }) => (
      <div data-testid="react-flow-mock">
        {nodes.map((node) => (
          <span key={node.id} data-testid={`graph-node-${node.id}`}>
            {node.data.label}
          </span>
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
    worktreeMode: 'WORKSPACE',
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
    expect(inherited).toHaveTextContent('继承组默认配置');
    expect(inherited.querySelector('button')).toBeNull();

    const overridden = screen.getByTestId('workgroup-member-config-backend');
    expect(overridden).toHaveTextContent('覆盖');
    expect(overridden).toHaveTextContent('OpenCode');
    expect(overridden).toHaveTextContent('默认模式');
    expect(overridden).toHaveTextContent('gpt-5');

    expect(screen.getByTestId('workgroup-member-config-frontend')).toHaveTextContent('继承');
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

  it('T-WGWTM-WEB6: 成员卡展示工作目录类型与生效范围（跟随 / 独立 / 直接工作区 / 共享复用）', () => {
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
    expect(frontend).toHaveTextContent('直接工作区');
    expect(frontend).toHaveTextContent('直接使用项目工作区目录');

    const shared = screen.getByTestId('workgroup-member-worktree-shared');
    expect(shared).toHaveTextContent('跟随组默认');
    expect(shared).toHaveTextContent('组共享 · 复用组共享副本');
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
      worktreeMode: 'WORKSPACE',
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
});

describe('WorkgroupMessagesTab', () => {
  it('T-WGOW3/T-WGOW4: 仅填正文即可发送（默认 @orchestrator），未读消息高亮', async () => {
    const sendMessage = sendMessageMock;
    sendMessage.mockClear();
    render(
      <WorkgroupMessagesTab
        messages={[{ ...messages[0], unreadForHuman: true }]}
        workgroupId="wg-1"
        members={members}
      />,
    );
    expect(screen.getByTestId('workgroup-message-unread-m1')).toBeInTheDocument();
    const composer = screen.getByTestId('workgroup-message-composer');
    fireEvent.change(within(composer).getByLabelText('消息正文'), {
      target: { value: '请帮忙看一下' },
    });
    fireEvent.click(within(composer).getByText('发送消息'));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith({
      variables: {
        id: 'wg-1',
        input: {
          body: '请帮忙看一下',
          receivers: ['orchestrator'],
          slug: undefined,
          subject: undefined,
          description: undefined,
          delivery: 'QUEUE',
        },
      },
    }));
  });

  it('渲染消息元数据（发送者 → 接收者 / 全员），展开时按需加载正文', async () => {
    const onLoadBody = vi.fn(async () => '消息正文内容');
    render(<WorkgroupMessagesTab messages={messages} onLoadBody={onLoadBody} />);

    expect(screen.getByTestId('workgroup-message-row-m1')).toBeInTheDocument();
    expect(screen.getAllByText('审查代码')).toHaveLength(2);
    expect(screen.getByText('请检查依赖图实现')).toBeInTheDocument();
    // 定向消息展示接收者；广播展示「全员」
    expect(screen.getByTestId('workgroup-message-row-m2')).toHaveTextContent('全员');
    expect(onLoadBody).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('workgroup-message-row-m1'));

    await waitFor(() => expect(onLoadBody).toHaveBeenCalledWith('msg-1'));
    expect(await screen.findByText('消息正文内容')).toBeInTheDocument();
    expect(screen.getByTestId('workgroup-message-body-m1')).toBeInTheDocument();
  });

  it('正文加载失败时就地展示错误（不吞错）', async () => {
    const onLoadBody = vi.fn(async () => {
      throw new Error('正文加载失败');
    });
    render(<WorkgroupMessagesTab messages={messages} onLoadBody={onLoadBody} />);

    fireEvent.click(screen.getByTestId('workgroup-message-row-m2'));

    expect(await screen.findByText('正文加载失败')).toBeInTheDocument();
  });

  it('无消息时展示空态', () => {
    render(<WorkgroupMessagesTab messages={[]} />);
    expect(screen.getByText('暂无消息')).toBeInTheDocument();
  });

  it('T-WGSTB-WEB6: 投递方式默认普通、切换紧急不丢正文、提交变量含 delivery', async () => {
    sendMessageMock.mockClear();
    render(
      <WorkgroupMessagesTab messages={messages} workgroupId="wg-1" members={members} />,
    );

    const normal = screen.getByRole('radio', { name: /普通/ });
    const urgent = screen.getByRole('radio', { name: /紧急/ });
    expect(normal).toBeChecked();
    expect(urgent).not.toBeChecked();
    expect(screen.getByText('回合结束后送达，不打断当前任务')).toBeInTheDocument();
    expect(screen.getByText('立即打断并等待成员停下')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('消息正文'), {
      target: { value: '立刻停下，有紧急情况' },
    });
    fireEvent.click(urgent);

    expect(urgent).toBeChecked();
    expect(normal).not.toBeChecked();
    // 切换投递方式不丢已输入正文
    expect((screen.getByLabelText('消息正文') as HTMLTextAreaElement).value).toBe(
      '立刻停下，有紧急情况',
    );

    fireEvent.click(screen.getByRole('button', { name: /发送消息/ }));

    await waitFor(() =>
      expect(sendMessageMock).toHaveBeenCalledWith({
        variables: {
          id: 'wg-1',
          input: {
            body: '立刻停下，有紧急情况',
            receivers: ['orchestrator'],
            slug: undefined,
            subject: undefined,
            description: undefined,
            delivery: 'INTERRUPT',
          },
        },
      }),
    );
    // 发送后回到安全默认（普通）
    await waitFor(() => expect(screen.getByRole('radio', { name: /普通/ })).toBeChecked());
  });

  it('T-WGSTB-WEB7: 消息条目展示投递方式标记，历史缺字段按普通', () => {
    render(<WorkgroupMessagesTab messages={messages} />);

    const normal = screen.getByTestId('workgroup-message-delivery-m1');
    expect(normal).toHaveTextContent('普通');
    expect(normal.className).toContain('text-xs');

    const urgent = screen.getByTestId('workgroup-message-delivery-m2');
    expect(urgent).toHaveTextContent('紧急');
    expect(urgent.className).toContain('text-xs');

    // 历史消息（无 delivery 字段）按普通展示
    expect(screen.getByTestId('workgroup-message-delivery-m3')).toHaveTextContent('普通');
  });

  it('T-WGSTB-WEB8: 展开人类未读正文后刷新详情 + 侧边栏摘要（徽标立即收敛）', async () => {
    refetchQueriesMock.mockClear();
    loadBodyMock.mockClear();
    render(
      <WorkgroupMessagesTab
        messages={[{ ...messages[0], unreadForHuman: true }]}
        workgroupId="wg-1"
        members={members}
      />,
    );

    fireEvent.click(screen.getByTestId('workgroup-message-row-m1'));

    await waitFor(() => expect(loadBodyMock).toHaveBeenCalledWith({ variables: { id: 'msg-1' } }));
    await waitFor(() =>
      expect(refetchQueriesMock).toHaveBeenCalledWith({
        include: [GET_WORKGROUP, GET_WORKGROUP_SUMMARIES],
      }),
    );
  });

  it('T-WGC-WEB2: 已归档工作组禁用发送表单并提示只读', () => {
    render(
      <WorkgroupMessagesTab messages={messages} workgroupId="wg-1" members={members} archived />,
    );

    expect(screen.getByTestId('workgroup-messages-archived-notice')).toHaveTextContent(
      '工作组已归档，无法发送消息',
    );
    expect(screen.getByLabelText('消息正文')).toBeDisabled();
    expect(screen.getByLabelText('接收者')).toBeDisabled();
    expect(screen.getByRole('radio', { name: /普通/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /紧急/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /发送消息/ })).toBeDisabled();
    // 历史消息仍可只读展开
    fireEvent.click(screen.getByTestId('workgroup-message-row-m1'));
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
});
