import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  GET_WORKGROUP,
  GET_WORKGROUP_SUMMARIES,
  type WorkgroupMemberData,
  type WorkgroupMessageData,
} from '@/graphql/workgroup';
import WorkgroupMessagesTab from '../WorkgroupMessagesTab';

const { sendMessageMock, markAllReadMock, refetchQueriesMock, loadBodyMock, toastSuccess, toastError } =
  vi.hoisted(() => ({
    sendMessageMock: vi.fn(async () => ({ data: {} })),
    markAllReadMock: vi.fn(async () => ({
      data: { markWorkgroupMessagesRead: { markedCount: 2, unreadForHuman: 0 } },
    })),
    refetchQueriesMock: vi.fn(),
    loadBodyMock: vi.fn(async (options?: { variables?: { id?: string } }) => ({
      data: {
        workgroupMessageBody: { id: options?.variables?.id ?? 'msg-1', body: '消息正文内容' },
      },
    })),
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
  }));

vi.mock('@apollo/client/react', () => ({
  useLazyQuery: () => [loadBodyMock, { loading: false }],
  useMutation: (doc: { definitions?: Array<{ name?: { value?: string } }> }) => {
    const name = doc?.definitions?.[0]?.name?.value ?? '';
    if (name === 'MarkWorkgroupMessagesRead') return [markAllReadMock, { loading: false }];
    return [sendMessageMock, { loading: false }];
  },
  useApolloClient: () => ({ refetchQueries: refetchQueriesMock }),
}));

vi.mock('sonner', () => ({
  toast: { success: toastSuccess, error: toastError },
}));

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
    worktreePath: '/w/backend',
    worktreeBranch: 'wg/backend',
    createdAt: '2026-11-28T00:01:00.000Z',
    destroyedAt: '2026-11-28T01:00:00.000Z',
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

describe('WorkgroupMessagesTab 消息与投递（T-WGSTB-WEB6~8 / T-WGC-WEB2）', () => {
  it('T-WGOW3/T-WGOW4: 仅填正文即可发送（默认 @orchestrator），未读消息高亮', async () => {
    sendMessageMock.mockClear();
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
    await waitFor(() =>
      expect(sendMessageMock).toHaveBeenCalledWith({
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
      }),
    );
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
    render(<WorkgroupMessagesTab messages={messages} workgroupId="wg-1" members={members} />);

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

/* ------------------------------------------------------------------------- */
/* #765 群消息面板交互（T-WGFB-WEB4/5）                                       */
/* ------------------------------------------------------------------------- */

function receiverMember(
  overrides: Partial<WorkgroupMemberData> & { id: string; slug: string },
): WorkgroupMemberData {
  return {
    kind: 'MEMBER',
    subject: overrides.slug,
    statusSubject: null,
    statusDescription: null,
    state: 'ACTIVE',
    sessionId: `s-${overrides.slug}`,
    agentConfig: null,
    worktreeMode: 'INHERIT',
    worktreeScope: null,
    worktreePath: null,
    worktreeBranch: null,
    createdAt: '2026-11-28T00:00:00.000Z',
    destroyedAt: null,
    ...overrides,
  };
}

const receiverMembers: WorkgroupMemberData[] = [
  { ...receiverMember({ id: 'm-1', slug: 'orchestrator' }), kind: 'ORCHESTRATOR' },
  receiverMember({ id: 'm-2', slug: 'backend' }),
  receiverMember({ id: 'm-3', slug: 'frontend', state: 'CREATING', sessionId: null }),
  receiverMember({ id: 'm-4', slug: 'qa', state: 'DESTROYED' }),
  receiverMember({ id: 'm-5', slug: 'ops', state: 'FAILED', sessionId: null }),
  receiverMember({ id: 'm-human', slug: 'human', kind: 'HUMAN', sessionId: null }),
];

describe('WorkgroupMessagesTab #765 交互', () => {
  beforeEach(() => {
    sendMessageMock.mockClear();
    markAllReadMock.mockClear();
    refetchQueriesMock.mockClear();
    toastSuccess.mockClear();
    toastError.mockClear();
  });

  it('T-WGFB-WEB4: 接收者多选、@all 互斥、创建中/失效不可选且失效默认折叠', async () => {
    render(
      <WorkgroupMessagesTab messages={messages} workgroupId="wg-1" members={receiverMembers} />,
    );

    // 默认接收者 @orchestrator
    expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('@orchestrator');
    fireEvent.click(screen.getByTestId('workgroup-receiver-toggle'));

    // 失效成员默认折叠、不可选；创建中展示但禁用
    expect(screen.queryByTestId('workgroup-receiver-inactive-qa')).not.toBeInTheDocument();
    expect(screen.getByTestId('workgroup-receiver-creating-frontend')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('workgroup-receiver-creating-frontend')).getByRole('checkbox'),
    ).toBeDisabled();

    fireEvent.click(screen.getByTestId('workgroup-receiver-inactive-toggle'));
    expect(
      within(screen.getByTestId('workgroup-receiver-inactive-qa')).getByText('已销毁'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('workgroup-receiver-inactive-ops')).getByText('拉起失败'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('workgroup-receiver-inactive-ops')).getByRole('checkbox'),
    ).toBeDisabled();

    // 多选具体成员
    fireEvent.click(screen.getByTestId('workgroup-receiver-option-backend'));
    expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('@orchestrator');
    expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('@backend');

    // 全部取消且存在可选成员时回退默认接收者（不产生空数组广播歧义）
    fireEvent.click(screen.getByTestId('workgroup-receiver-option-orchestrator'));
    fireEvent.click(screen.getByTestId('workgroup-receiver-option-backend'));
    expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('@orchestrator');
    expect(screen.getByTestId('workgroup-receiver-toggle')).not.toHaveTextContent('@backend');

    // 选择广播清空具体成员（互斥）
    fireEvent.click(screen.getByTestId('workgroup-receiver-option-@all'));
    expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('@all（全员广播）');
    expect(
      (screen.getByTestId('workgroup-receiver-option-backend') as HTMLInputElement).checked,
    ).toBe(false);

    // 选择具体成员又清空广播
    fireEvent.click(screen.getByTestId('workgroup-receiver-option-backend'));
    expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('@backend');
    expect(screen.getByTestId('workgroup-receiver-toggle')).not.toHaveTextContent('@all');

    fireEvent.change(screen.getByLabelText('消息正文'), { target: { value: '只看后端' } });
    fireEvent.click(screen.getByRole('button', { name: /发送消息/ }));

    await waitFor(() =>
      expect(sendMessageMock).toHaveBeenLastCalledWith({
        variables: {
          id: 'wg-1',
          input: {
            body: '只看后端',
            receivers: ['backend'],
            slug: undefined,
            subject: undefined,
            description: undefined,
            delivery: 'QUEUE',
          },
        },
      }),
    );
    // 发送成功恢复默认接收者
    await waitFor(() =>
      expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('@orchestrator'),
    );
  });

  it('T-WGFB-WEB4b: 无活跃成员时禁止发送并提示暂无可用接收者', () => {
    render(
      <WorkgroupMessagesTab
        messages={messages}
        workgroupId="wg-1"
        members={receiverMembers.filter(
          (member) => member.state === 'DESTROYED' || member.kind === 'HUMAN',
        )}
      />,
    );

    expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('选择接收者');
    expect(screen.getByText('暂无可用接收者，无法发送')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('消息正文'), { target: { value: '没人可收' } });
    expect(screen.getByRole('button', { name: /发送消息/ })).toBeDisabled();
  });

  it('T-WGFB-WEB4c: 成员状态变化后接收者实时收敛：剔除失效成员，全部失效时禁止发送', async () => {
    const opsActive = receiverMember({ id: 'm-6', slug: 'ops-active', subject: '运维' });
    const { rerender } = render(
      <WorkgroupMessagesTab
        messages={messages}
        workgroupId="wg-1"
        members={[...receiverMembers, opsActive]}
      />,
    );

    fireEvent.click(screen.getByTestId('workgroup-receiver-toggle'));
    fireEvent.click(screen.getByTestId('workgroup-receiver-option-backend'));
    expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('@orchestrator');
    expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('@backend');

    // 编排者 + backend 失效、仍有活跃 ops-active：显式选择过滤后回退默认活跃成员
    const degraded = [...receiverMembers, opsActive].map((member) =>
      member.slug === 'orchestrator' || member.slug === 'backend'
        ? { ...member, state: 'FAILED' as const, sessionId: null }
        : member,
    );
    rerender(
      <WorkgroupMessagesTab messages={messages} workgroupId="wg-1" members={degraded} />,
    );
    expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('@ops-active');
    expect(screen.getByTestId('workgroup-receiver-toggle')).not.toHaveTextContent('@backend');

    fireEvent.change(screen.getByLabelText('消息正文'), { target: { value: '收敛后发送' } });
    fireEvent.click(screen.getByRole('button', { name: /发送消息/ }));
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalled());
    expect(sendMessageMock).toHaveBeenLastCalledWith({
      variables: expect.objectContaining({
        input: expect.objectContaining({ receivers: ['ops-active'] }),
      }),
    });

    // 全部 Agent 成员失效：接收者为空并禁止发送，提示暂无可用接收者
    const allFailed = degraded.map((member) =>
      member.kind === 'HUMAN'
        ? member
        : { ...member, state: 'FAILED' as const, sessionId: null },
    );
    rerender(
      <WorkgroupMessagesTab messages={messages} workgroupId="wg-1" members={allFailed} />,
    );
    expect(screen.getByTestId('workgroup-receiver-toggle')).toHaveTextContent('选择接收者');
    expect(screen.getByText('暂无可用接收者，无法发送')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /发送消息/ })).toBeDisabled();
  });

  it('T-WGFB-WEB4d: 接收者浮层支持 Escape 与点击外部关闭', () => {
    render(
      <WorkgroupMessagesTab messages={messages} workgroupId="wg-1" members={receiverMembers} />,
    );
    const toggle = screen.getByTestId('workgroup-receiver-toggle');

    fireEvent.click(toggle);
    expect(screen.getByTestId('workgroup-receiver-panel')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('workgroup-receiver-panel')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(screen.getByTestId('workgroup-receiver-panel')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('workgroup-receiver-panel')).not.toBeInTheDocument();
  });

  it('T-WGFB-WEB5a: Ctrl/Cmd+Enter 发送；空正文/归档短路', async () => {
    const { unmount } = render(
      <WorkgroupMessagesTab messages={messages} workgroupId="wg-1" members={receiverMembers} />,
    );

    const textarea = screen.getByLabelText('消息正文');
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(sendMessageMock).not.toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: '快捷发送' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(sendMessageMock).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: expect.objectContaining({
          input: expect.objectContaining({ body: '快捷发送' }),
        }),
      }),
    );
    unmount();

    render(
      <WorkgroupMessagesTab
        messages={messages}
        workgroupId="wg-1"
        members={receiverMembers}
        archived
      />,
    );
    fireEvent.change(screen.getByLabelText('消息正文'), { target: { value: '归档不发' } });
    fireEvent.keyDown(screen.getByLabelText('消息正文'), { key: 'Enter', ctrlKey: true });
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
  });

  it('T-WGFB-WEB5e: IME 组合态下 Ctrl/Cmd+Enter 不误发送', async () => {
    render(
      <WorkgroupMessagesTab messages={messages} workgroupId="wg-1" members={receiverMembers} />,
    );

    const textarea = screen.getByLabelText('消息正文');
    fireEvent.change(textarea, { target: { value: '组合输入中' } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(sendMessageMock).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(1));
  });

  it('T-WGFB-WEB5b: 全部标为已读按未读数启用，成功后刷新详情与侧边栏', async () => {
    const { unmount } = render(
      <WorkgroupMessagesTab
        messages={[{ ...messages[0], unreadForHuman: true }]}
        workgroupId="wg-1"
        members={receiverMembers}
        unreadForHuman={1}
      />,
    );

    const button = screen.getByTestId('workgroup-mark-all-read');
    expect(button).toBeEnabled();
    fireEvent.click(button);

    await waitFor(() =>
      expect(markAllReadMock).toHaveBeenCalledWith({ variables: { id: 'wg-1' } }),
    );
    expect(toastSuccess).toHaveBeenCalledWith('已标记 2 条为已读');
    expect(refetchQueriesMock).toHaveBeenCalledWith({
      include: [GET_WORKGROUP, GET_WORKGROUP_SUMMARIES],
    });
    unmount();

    render(
      <WorkgroupMessagesTab
        messages={messages}
        workgroupId="wg-1"
        members={receiverMembers}
        unreadForHuman={0}
      />,
    );
    expect(screen.getByTestId('workgroup-mark-all-read')).toBeDisabled();
  });

  it('T-WGFB-WEB5c: 默认最新在前，可切换最早在前；仅看未读与按成员筛选（广播命中）', () => {
    const sortable: WorkgroupMessageData[] = [
      {
        ...messages[0],
        id: 'msg-a',
        slug: 'a',
        createdAt: '2026-11-28T00:00:00.000Z',
        unreadForHuman: true,
        receivers: ['backend'],
      },
      {
        ...messages[1],
        id: 'msg-b',
        slug: 'b',
        createdAt: '2026-11-28T00:01:00.000Z',
        unreadForHuman: false,
        receivers: [],
      },
      {
        ...messages[2],
        id: 'msg-c',
        slug: 'c',
        createdAt: '2026-11-28T00:02:00.000Z',
        unreadForHuman: false,
        receivers: ['qa'],
      },
    ];

    render(
      <WorkgroupMessagesTab messages={sortable} workgroupId="wg-1" members={receiverMembers} />,
    );

    const rowIds = () =>
      screen
        .getAllByTestId(/^workgroup-message-row-/)
        .map((element) => element.getAttribute('data-testid'));
    expect(rowIds()).toEqual([
      'workgroup-message-row-c',
      'workgroup-message-row-b',
      'workgroup-message-row-a',
    ]);

    fireEvent.click(screen.getByTestId('workgroup-message-order-toggle'));
    expect(screen.getByTestId('workgroup-message-order-toggle')).toHaveTextContent('最早在前');
    expect(rowIds()).toEqual([
      'workgroup-message-row-a',
      'workgroup-message-row-b',
      'workgroup-message-row-c',
    ]);

    fireEvent.click(screen.getByTestId('workgroup-message-filter-unread'));
    expect(rowIds()).toEqual(['workgroup-message-row-a']);

    fireEvent.change(screen.getByTestId('workgroup-message-filter-member'), {
      target: { value: 'backend' },
    });
    expect(rowIds()).toEqual(['workgroup-message-row-a']);
  });

  it('T-WGFB-WEB5d: 切换排序/筛选不卸载发送框、不清空已加载正文', async () => {
    const onLoadBody = vi.fn(async () => '消息正文内容');
    render(
      <WorkgroupMessagesTab
        messages={messages}
        workgroupId="wg-1"
        members={receiverMembers}
        onLoadBody={onLoadBody}
      />,
    );

    fireEvent.change(screen.getByLabelText('消息正文'), { target: { value: '草稿保留' } });
    fireEvent.click(screen.getByTestId('workgroup-message-row-m1'));
    await waitFor(() => expect(onLoadBody).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('workgroup-message-order-toggle'));
    expect((screen.getByLabelText('消息正文') as HTMLTextAreaElement).value).toBe('草稿保留');
    expect(screen.getByText('消息正文内容')).toBeInTheDocument();
  });
});
