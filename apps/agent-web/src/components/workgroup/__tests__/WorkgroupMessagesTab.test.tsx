import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  GET_WORKGROUP,
  GET_WORKGROUP_SUMMARIES,
  type WorkgroupMemberData,
  type WorkgroupMessageData,
} from '@/graphql/workgroup';
import WorkgroupMessagesTab from '../WorkgroupMessagesTab';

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
