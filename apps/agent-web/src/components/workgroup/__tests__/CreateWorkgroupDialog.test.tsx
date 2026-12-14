import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GET_WORKGROUP_SUMMARIES } from '@/graphql/workgroup';

const { createWorkgroupMock, navigateMock, mutationOptions } = vi.hoisted(() => ({
  createWorkgroupMock: vi.fn(),
  navigateMock: vi.fn(),
  mutationOptions: [] as Array<Record<string, unknown> | undefined>,
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navigateMock };
});

vi.mock('@apollo/client/react', () => ({
  useQuery: (query: {
    definitions?: Array<{ name?: { value?: string } }>;
  }) => {
    const name = query.definitions?.[0]?.name?.value ?? '';
    if (name.includes('GetControllers')) {
      return {
        data: {
          controllers: [
            {
              id: 'c-local',
              name: '本地主机',
              status: 'online',
              type: 'local',
              cloudHost: null,
            },
            {
              id: 'c-cloud',
              name: '云电脑可用',
              status: 'online',
              type: 'cloud',
              cloudHost: { status: 'RUNNING', deletedAt: null },
            },
            {
              id: 'c-cloud-stopped',
              name: '云电脑已停止',
              status: 'online',
              type: 'cloud',
              cloudHost: { status: 'STOPPED', deletedAt: null },
            },
            { id: 'c-offline', name: '离线主机', status: 'offline', type: 'local' },
          ],
        },
        loading: false,
      };
    }
    if (name.includes('GetAcpCapabilities')) {
      return { data: { acpCapabilities: [{ type: 'opencode', available: true }] }, loading: false };
    }
    if (name.includes('GetControllerWorkspacesEnabled')) {
      return {
        data: {
          controllerWorkspaces: [
            { id: 'ws-1', name: '项目 A', path: '/tmp/a', controllerId: 'c-local' },
          ],
        },
        loading: false,
      };
    }
    if (name.includes('GetAcpServerOptions')) {
      return {
        data: {
          acpServerOptions: {
            modes: [{ id: 'mode-1', name: 'Plan' }],
            models: [{ id: 'model-1', name: 'GPT' }],
          },
        },
        loading: false,
      };
    }
    return { data: undefined, loading: false };
  },
  useMutation: (_doc: unknown, options?: Record<string, unknown>) => {
    mutationOptions.push(options);
    return [createWorkgroupMock, { loading: false }];
  },
}));

const { default: CreateWorkgroupDialog } = await import('../CreateWorkgroupDialog');

beforeEach(() => {
  vi.clearAllMocks();
  mutationOptions.length = 0;
  createWorkgroupMock.mockResolvedValue({ data: { createWorkgroup: { id: 'wg-1' } } });
});

function renderDialog() {
  return render(
    <MemoryRouter>
      <CreateWorkgroupDialog onClose={vi.fn()} />
    </MemoryRouter>,
  );
}

describe('CreateWorkgroupDialog（T-WGOW1）', () => {
  it('控制器按 online + 云电脑 RUNNING 过滤，Harness/工作区自动选择', () => {
    renderDialog();
    const controllerSelect = screen.getByLabelText('控制器') as HTMLSelectElement;
    const options = Array.from(controllerSelect.options).map((option) => option.text);
    expect(options).toContain('本地主机');
    expect(options).toContain('云电脑可用');
    expect(options).not.toContain('云电脑已停止');
    expect(options).not.toContain('离线主机');

    fireEvent.change(controllerSelect, { target: { value: 'c-local' } });
    expect((screen.getByLabelText('Harness') as HTMLSelectElement).value).toBe('opencode');
    expect((screen.getByLabelText('项目工作区') as HTMLSelectElement).value).toBe('ws-1');
  });

  it('T-WGWTM-WEB2: 三选一默认 PER_MEMBER、互斥切换、提交只传 worktreeMode', async () => {
    renderDialog();
    const perMember = screen.getByRole('radio', { name: '每个成员独立 Worktree' });
    const shared = screen.getByRole('radio', { name: '工作组共享一个 Worktree' });
    const none = screen.getByRole('radio', { name: '不建 Worktree（直接使用项目工作区目录）' });

    expect(perMember).toBeChecked();
    expect(shared).not.toBeChecked();
    expect(none).not.toBeChecked();
    // 每个选项都有场景 / 风险说明，并声明仅创建时生效
    expect(screen.getByText(/成员越多产生的分支与目录越多/)).toBeInTheDocument();
    expect(screen.getByText(/组内并行改动会相互可见/)).toBeInTheDocument();
    expect(screen.getByText(/并行改动可能互相干扰/)).toBeInTheDocument();
    expect(screen.getByText(/仅创建时生效，创建后不可修改/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('工作组名称'), { target: { value: '共享组' } });
    fireEvent.change(screen.getByLabelText('工作组目标'), { target: { value: '串行接力' } });
    fireEvent.change(screen.getByLabelText('控制器'), { target: { value: 'c-local' } });

    fireEvent.click(shared);
    expect(shared).toBeChecked();
    expect(perMember).not.toBeChecked();
    // 切换策略不影响其他字段
    expect((screen.getByLabelText('工作组名称') as HTMLInputElement).value).toBe('共享组');

    fireEvent.click(screen.getByText('创建工作组'));

    await waitFor(() => expect(createWorkgroupMock).toHaveBeenCalledTimes(1));
    const input = createWorkgroupMock.mock.calls[0][0].variables.input;
    expect(input.worktreeMode).toBe('GROUP_SHARED');
    expect(input).not.toHaveProperty('initNewWorktree');
    expect(input.name).toBe('共享组');
  });

  it('提交透传显式参数，成功 navigate 到详情页', async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText('工作组名称'), { target: { value: '  前端组  ' } });
    fireEvent.change(screen.getByLabelText('工作组目标'), { target: { value: '交付功能' } });
    fireEvent.change(screen.getByLabelText('控制器'), { target: { value: 'c-local' } });
    fireEvent.change(screen.getByLabelText('模式'), { target: { value: 'mode-1' } });
    fireEvent.click(screen.getByText('创建工作组'));

    await waitFor(() =>
      expect(createWorkgroupMock).toHaveBeenCalledWith({
        variables: {
          input: {
            name: '前端组',
            goal: '交付功能',
            controllerId: 'c-local',
            acpServerType: 'opencode',
            controllerWorkspaceId: 'ws-1',
            modeId: 'mode-1',
            modelId: null,
            worktreeMode: 'PER_MEMBER',
          },
        },
      }),
    );
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/workgroups/wg-1'));
  });

  it('T-WGSTB-WEB5a: 建组 after-mutation 以 DocumentNode 配置摘要刷新（真实请求行为见 WorkgroupsPanel.summariesRefetch.test.tsx）', async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText('工作组名称'), { target: { value: '新组' } });
    fireEvent.change(screen.getByLabelText('工作组目标'), { target: { value: '目标' } });
    fireEvent.change(screen.getByLabelText('控制器'), { target: { value: 'c-local' } });
    fireEvent.click(screen.getByText('创建工作组'));

    await waitFor(() => expect(createWorkgroupMock).toHaveBeenCalled());
    expect(mutationOptions.at(-1)?.refetchQueries).toEqual([GET_WORKGROUP_SUMMARIES]);
  });

  it('服务端错误原样展示且对话框保持打开', async () => {
    createWorkgroupMock.mockRejectedValueOnce(new Error('Workspace not found'));
    renderDialog();
    fireEvent.change(screen.getByLabelText('工作组名称'), { target: { value: '组' } });
    fireEvent.change(screen.getByLabelText('工作组目标'), { target: { value: '目标' } });
    fireEvent.change(screen.getByLabelText('控制器'), { target: { value: 'c-local' } });
    fireEvent.click(screen.getByText('创建工作组'));

    expect(await screen.findByTestId('create-workgroup-error')).toHaveTextContent(
      'Workspace not found',
    );
    expect(screen.getByTestId('create-workgroup-dialog')).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('T-WGFB-WEB9: 目标上限 32,000，展示字数计数与接近/达到上限提示，超限错误保留对话框', async () => {
    renderDialog();
    const goal = screen.getByLabelText('工作组目标') as HTMLTextAreaElement;
    expect(goal).toHaveAttribute('maxLength', '32000');
    expect(screen.getByTestId('create-workgroup-goal-counter')).toHaveTextContent('0 / 32000');
    expect(screen.getByTestId('create-workgroup-goal-limit')).toHaveTextContent('最长 32000 字符');

    // 接近上限：warning 语义提示
    fireEvent.change(goal, { target: { value: 'x'.repeat(31_000) } });
    expect(screen.getByTestId('create-workgroup-goal-counter')).toHaveTextContent(
      '31000 / 32000',
    );
    expect(screen.getByTestId('create-workgroup-goal-limit')).toHaveTextContent('接近上限');
    expect(screen.getByTestId('create-workgroup-goal-limit').className).toContain(
      'text-warning-text',
    );

    fireEvent.change(goal, { target: { value: 'x'.repeat(32_000) } });
    expect(screen.getByTestId('create-workgroup-goal-limit')).toHaveTextContent('已达上限');

    // 服务端超限拒绝：错误就地展示，对话框保持打开
    createWorkgroupMock.mockRejectedValueOnce(
      new Error('工作组目标不能超过 32000 字符（当前 32001）'),
    );
    fireEvent.change(screen.getByLabelText('工作组名称'), { target: { value: '长目标组' } });
    fireEvent.change(goal, { target: { value: 'x'.repeat(32_001) } });
    fireEvent.change(screen.getByLabelText('控制器'), { target: { value: 'c-local' } });
    fireEvent.click(screen.getByText('创建工作组'));

    expect(await screen.findByTestId('create-workgroup-error')).toHaveTextContent(
      '工作组目标不能超过 32000 字符',
    );
    expect(screen.getByTestId('create-workgroup-dialog')).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();
  });
});
