import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { createWorkgroupMock, navigateMock } = vi.hoisted(() => ({
  createWorkgroupMock: vi.fn(),
  navigateMock: vi.fn(),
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
  useMutation: () => [createWorkgroupMock, { loading: false }],
}));

const { default: CreateWorkgroupDialog } = await import('../CreateWorkgroupDialog');

beforeEach(() => {
  vi.clearAllMocks();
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

  it('T-WGTW1: 「每个成员独立 Worktree」默认勾选，取消勾选提交 initNewWorktree=false', async () => {
    renderDialog();
    const checkbox = screen.getByRole('checkbox', { name: '每个成员独立 Worktree' });
    expect(checkbox).toBeChecked();
    expect(screen.getByText(/成员并行改动可能相互干扰/)).toBeInTheDocument();
    expect(screen.getByText(/仅创建时生效，创建后不可修改/)).toBeInTheDocument();

    fireEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();

    fireEvent.change(screen.getByLabelText('工作组名称'), { target: { value: '共享组' } });
    fireEvent.change(screen.getByLabelText('工作组目标'), { target: { value: '串行接力' } });
    fireEvent.change(screen.getByLabelText('控制器'), { target: { value: 'c-local' } });
    fireEvent.click(screen.getByText('创建工作组'));

    await waitFor(() =>
      expect(createWorkgroupMock).toHaveBeenCalledWith({
        variables: {
          input: expect.objectContaining({ initNewWorktree: false }),
        },
      }),
    );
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
            initNewWorktree: true,
          },
        },
      }),
    );
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/workgroups/wg-1'));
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
});
