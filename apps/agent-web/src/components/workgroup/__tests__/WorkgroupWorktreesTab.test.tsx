import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within, act } from '@testing-library/react';
import type {
  WorkgroupSharedWorktreeData,
  WorkgroupWorktreeData,
} from '@/graphql/workgroup';

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  destroyOne: vi.fn(),
  destroyAll: vi.fn(),
  destroyShared: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  refetch: vi.fn(),
  startPolling: vi.fn(),
  stopPolling: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
  useMutation: (doc: { definitions?: Array<{ name?: { value?: string } }> }) => {
    const name = doc?.definitions?.[0]?.name?.value ?? '';
    if (name === 'DestroyWorkgroupWorktrees') return [mocks.destroyAll, { loading: false }];
    if (name === 'DestroyWorkgroupSharedWorktree') {
      return [mocks.destroyShared, { loading: false }];
    }
    return [mocks.destroyOne, { loading: false }];
  },
  useApolloClient: () => ({ refetchQueries: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

const { default: WorkgroupWorktreesTab } = await import('../WorkgroupWorktreesTab');

function worktree(overrides: Partial<WorkgroupWorktreeData> = {}): WorkgroupWorktreeData {
  return {
    id: 'm-1',
    memberSlug: 'orchestrator',
    subject: '编排者',
    kind: 'ORCHESTRATOR',
    memberState: 'ACTIVE',
    sessionId: 's-1',
    sessionStatus: 'idling',
    acpServerType: 'opencode',
    worktreeBranch: 'wg/orchestrator',
    worktreePath: '/home/worker/.zag/worktrees/ws/orchestrator',
    activeSessionCount: 1,
    cleanupState: 'NONE',
    cleanupError: null,
    cleanupAttemptedAt: null,
    removedAt: null,
    ...overrides,
  };
}

function sharedWorktree(
  overrides: Partial<WorkgroupSharedWorktreeData> = {},
): WorkgroupSharedWorktreeData {
  return {
    worktreePath: '/home/worker/.zag/worktrees/ws/group-shared',
    worktreeBranch: 'wg/group-shared',
    activeSessionCount: 2,
    cleanupState: 'NONE',
    cleanupError: null,
    cleanupAttemptedAt: null,
    removedAt: null,
    ...overrides,
  };
}

function installQuery(
  rows: WorkgroupWorktreeData[],
  shared: WorkgroupSharedWorktreeData | null = null,
) {
  mocks.useQuery.mockReturnValue({
    data: { workgroupWorktrees: rows, workgroupSharedWorktree: shared },
    loading: false,
    error: undefined,
    refetch: mocks.refetch,
    startPolling: mocks.startPolling,
    stopPolling: mocks.stopPolling,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.destroyOne.mockResolvedValue({
    data: {
      destroyWorkgroupWorktree: {
        destroyed: 1,
        failed: 0,
        skipped: 0,
        rejected: 0,
        results: [],
        shared: null,
      },
    },
  });
  mocks.destroyAll.mockResolvedValue({
    data: {
      destroyWorkgroupWorktrees: {
        destroyed: 2,
        failed: 0,
        skipped: 0,
        rejected: 0,
        results: [],
        shared: null,
      },
    },
  });
  mocks.destroyShared.mockResolvedValue({
    data: {
      destroyWorkgroupSharedWorktree: {
        success: true,
        skipped: false,
        rejected: false,
        error: null,
      },
    },
  });
  installQuery([worktree()]);
});

describe('WorkgroupWorktreesTab（T-WGWT-WEB1~7 + T-WGWTM-WEB3~5）', () => {
  it('T-WGWT-WEB1: 表格列齐全并渲染成员 / harness / 成员状态 / 会话状态 / 分支 / 路径 / 清理状态', () => {
    installQuery([
      worktree(),
      worktree({
        id: 'm-2',
        memberSlug: 'backend',
        subject: '后端开发',
        kind: 'MEMBER',
        memberState: 'DESTROYED',
        sessionStatus: 'ended',
        acpServerType: 'kimi_code',
        worktreeBranch: 'wg/backend',
        worktreePath: '/home/worker/.zag/worktrees/ws/backend',
        cleanupState: 'FAILED',
        cleanupError: 'controller offline',
      }),
    ]);

    render(<WorkgroupWorktreesTab workgroupId="wg-1" />);

    const table = screen.getByTestId('workgroup-worktrees-table');
    const header = within(table).getByTestId('workgroup-worktrees-header');
    for (const headerText of [
      '成员',
      'Harness',
      '成员状态',
      '会话状态',
      '分支',
      '路径',
      '清理状态',
      '操作',
    ]) {
      expect(within(header).getByText(headerText)).toBeInTheDocument();
    }

    const orchestratorRow = screen.getByTestId('workgroup-worktree-row-orchestrator');
    expect(within(orchestratorRow).getByText('OpenCode')).toBeInTheDocument();
    expect(within(orchestratorRow).getByText('工作中')).toBeInTheDocument();
    expect(within(orchestratorRow).getByText('空闲')).toBeInTheDocument();
    expect(within(orchestratorRow).getByText('wg/orchestrator')).toBeInTheDocument();
    expect(within(orchestratorRow).getByText('未清理')).toBeInTheDocument();

    const backendRow = screen.getByTestId('workgroup-worktree-row-backend');
    expect(within(backendRow).getByText('Kimi Code')).toBeInTheDocument();
    expect(within(backendRow).getByText('已销毁')).toBeInTheDocument();
    expect(within(backendRow).getByText('已结束')).toBeInTheDocument();
    expect(within(backendRow).getByText('待清理')).toBeInTheDocument();
    expect(within(backendRow).getByText('controller offline')).toBeInTheDocument();
    expect(within(backendRow).getByRole('button', { name: /重试/ })).toBeInTheDocument();
  });

  it('T-WGWT-WEB2: 全部强制销毁二次确认含数量与不可恢复警示，确认后统计并刷新', async () => {
    installQuery([worktree(), worktree({ id: 'm-2', memberSlug: 'backend' })]);

    render(<WorkgroupWorktreesTab workgroupId="wg-1" />);

    fireEvent.click(screen.getByRole('button', { name: '全部强制销毁' }));
    expect(
      screen.getByText(/将强制销毁 2 个 worktree，未提交的改动将丢失且不可恢复/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认销毁' }));

    await waitFor(() =>
      expect(mocks.destroyAll).toHaveBeenCalledWith({ variables: { id: 'wg-1' } }),
    );
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith('已清理 2 个，失败 0 个'),
    );
    expect(mocks.refetch).toHaveBeenCalled();
  });

  it('T-WGWT-WEB3: 行内销毁单条并使用单数警示文案', async () => {
    render(<WorkgroupWorktreesTab workgroupId="wg-1" />);

    fireEvent.click(screen.getByRole('button', { name: '销毁 orchestrator 的 worktree' }));
    expect(
      screen.getByText(/该 worktree 的未提交改动将丢失且不可恢复/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认销毁' }));

    await waitFor(() =>
      expect(mocks.destroyOne).toHaveBeenCalledWith({
        variables: { id: 'wg-1', memberId: 'm-1' },
      }),
    );
    expect(mocks.refetch).toHaveBeenCalled();
  });

  it('T-WGWT-WEB4: 待清理项重试走同一销毁 mutation', async () => {
    installQuery([
      worktree({
        id: 'm-9',
        memberSlug: 'tester',
        cleanupState: 'FAILED',
        cleanupError: 'git worktree remove timeout',
      }),
    ]);

    render(<WorkgroupWorktreesTab workgroupId="wg-1" />);

    fireEvent.click(screen.getByRole('button', { name: '重试 tester 的 worktree 清理' }));
    fireEvent.click(screen.getByRole('button', { name: '确认销毁' }));

    await waitFor(() =>
      expect(mocks.destroyOne).toHaveBeenCalledWith({
        variables: { id: 'wg-1', memberId: 'm-9' },
      }),
    );
  });

  it('T-WGWT-WEB5: 空态，归档后展示可继续清理提示', () => {
    installQuery([]);
    const { unmount } = render(
      <WorkgroupWorktreesTab workgroupId="wg-1" archived />,
    );

    expect(screen.getByTestId('workgroup-worktrees-archived-notice')).toHaveTextContent(
      '工作组已归档，仅支持查看与清理 worktree',
    );
    expect(screen.getByText('暂无成员独立 Worktree')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '全部强制销毁' })).not.toBeInTheDocument();
    unmount();
  });

  it('T-WGWTM-WEB4c: 空态按组级策略区分三种说明', () => {
    installQuery([]);
    const { unmount } = render(
      <WorkgroupWorktreesTab workgroupId="wg-1" worktreeMode="NONE" />,
    );
    expect(
      screen.getByText('该工作组未启用 Worktree，成员直接使用项目工作区目录'),
    ).toBeInTheDocument();
    expect(screen.queryByText('暂无成员独立 Worktree')).not.toBeInTheDocument();
    unmount();

    installQuery([]);
    const second = render(
      <WorkgroupWorktreesTab workgroupId="wg-1" worktreeMode="GROUP_SHARED" />,
    );
    expect(screen.getByText('工作组共享 Worktree 暂无记录')).toBeInTheDocument();
    second.unmount();

    installQuery([]);
    render(<WorkgroupWorktreesTab workgroupId="wg-1" worktreeMode="PER_MEMBER" />);
    expect(screen.getByText('暂无成员独立 Worktree')).toBeInTheDocument();
  });

  it('T-WGWT-WEB6: 「全部强制销毁」只统计未清理 / 待清理行，仅剩已清理行时不展示入口', () => {
    installQuery([
      worktree(),
      worktree({ id: 'm-2', memberSlug: 'backend', cleanupState: 'FAILED' }),
      worktree({ id: 'm-3', memberSlug: 'docs', cleanupState: 'REMOVED' }),
      worktree({ id: 'm-4', memberSlug: 'qa', cleanupState: 'PENDING' }),
    ]);

    const { unmount } = render(<WorkgroupWorktreesTab workgroupId="wg-1" />);

    fireEvent.click(screen.getByRole('button', { name: '全部强制销毁' }));
    expect(
      screen.getByText(/将强制销毁 2 个 worktree，未提交的改动将丢失且不可恢复/),
    ).toBeInTheDocument();
    unmount();

    installQuery([worktree({ id: 'm-3', memberSlug: 'docs', cleanupState: 'REMOVED' })]);
    render(<WorkgroupWorktreesTab workgroupId="wg-1" />);
    expect(screen.queryByRole('button', { name: '全部强制销毁' })).not.toBeInTheDocument();
  });

  it('T-WGWT-WEB7: 销毁进行中禁用确认 / 取消，不会并发提交', async () => {
    let resolveAll: (value: unknown) => void = () => {};
    mocks.destroyAll.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAll = resolve;
        }),
    );
    installQuery([worktree(), worktree({ id: 'm-2', memberSlug: 'backend' })]);

    render(<WorkgroupWorktreesTab workgroupId="wg-1" />);

    fireEvent.click(screen.getByRole('button', { name: '全部强制销毁' }));
    fireEvent.click(screen.getByRole('button', { name: '确认销毁' }));

    await waitFor(() => expect(mocks.destroyAll).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: '确认销毁' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '确认销毁' }));
    expect(mocks.destroyAll).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveAll({
        data: {
          destroyWorkgroupWorktrees: {
            destroyed: 2,
            failed: 0,
            skipped: 0,
            rejected: 0,
            results: [],
            shared: null,
          },
        },
      });
    });

    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '确认销毁' })).not.toBeInTheDocument();
  });

  it('T-WGWTM-WEB3: GROUP_SHARED 渲染共享行（活跃会话数 / 分支 / 路径），ACTIVE 时禁用并提示先归档', () => {
    installQuery([], sharedWorktree());
    render(<WorkgroupWorktreesTab workgroupId="wg-1" worktreeMode="GROUP_SHARED" />);

    const card = screen.getByTestId('workgroup-shared-worktree');
    expect(card).toHaveTextContent('工作组共享');
    expect(card).toHaveTextContent('引用 2 个活跃会话');
    expect(card).toHaveTextContent('wg/group-shared');
    expect(card).toHaveTextContent('/home/worker/.zag/worktrees/ws/group-shared');

    const destroy = screen.getByRole('button', { name: '销毁工作组共享 Worktree' });
    expect(destroy).toBeDisabled();
    expect(screen.getByTestId('workgroup-shared-worktree-active-hint')).toHaveTextContent(
      '请先归档或删除工作组后清理共享副本',
    );
  });

  it('T-WGWTM-WEB3b: 归档后允许销毁共享副本，结果提示合并到 toast', async () => {
    installQuery([], sharedWorktree());
    render(
      <WorkgroupWorktreesTab workgroupId="wg-1" worktreeMode="GROUP_SHARED" archived />,
    );

    fireEvent.click(screen.getByRole('button', { name: '销毁工作组共享 Worktree' }));
    expect(
      screen.getByText(/共享副本的未提交改动将丢失且不可恢复/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认销毁' }));

    await waitFor(() =>
      expect(mocks.destroyShared).toHaveBeenCalledWith({ variables: { id: 'wg-1' } }),
    );
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith('工作组共享副本已清理'),
    );
    expect(mocks.refetch).toHaveBeenCalled();
  });

  it('T-WGWTM-WEB3c: 共享副本路径越界拒绝单独提示（安全信号）', async () => {
    mocks.destroyShared.mockResolvedValueOnce({
      data: {
        destroyWorkgroupSharedWorktree: {
          success: false,
          skipped: false,
          rejected: true,
          error: 'worktree path is not managed by this workspace',
        },
      },
    });
    installQuery([], sharedWorktree({ cleanupState: 'FAILED' }));
    render(
      <WorkgroupWorktreesTab workgroupId="wg-1" worktreeMode="GROUP_SHARED" archived />,
    );

    fireEvent.click(screen.getByRole('button', { name: '重试工作组共享 Worktree 清理' }));
    fireEvent.click(screen.getByRole('button', { name: '确认销毁' }));

    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        '工作组共享副本路径越界，已拒绝，请人工核对登记路径',
      ),
    );
  });

  it('T-WGWTM-WEB4: 共享行 PENDING 触发轮询；成员行与共享行不重复', () => {
    installQuery([worktree({ memberSlug: 'backend' })], sharedWorktree({ cleanupState: 'PENDING' }));
    render(<WorkgroupWorktreesTab workgroupId="wg-1" worktreeMode="GROUP_SHARED" />);

    expect(mocks.startPolling).toHaveBeenCalledWith(5000);
    // 共享行独立展示，成员表格只含 workgroupWorktrees 行，不重复
    expect(screen.getByTestId('workgroup-shared-worktree')).toHaveAttribute(
      'data-cleanup-state',
      'PENDING',
    );
    expect(screen.getAllByTestId('workgroup-worktree-row-backend')).toHaveLength(1);
  });

  it('T-WGWTM-WEB4b: 非 GROUP_SHARED 不渲染共享行', () => {
    installQuery([], sharedWorktree());
    render(<WorkgroupWorktreesTab workgroupId="wg-1" worktreeMode="PER_MEMBER" />);
    expect(screen.queryByTestId('workgroup-shared-worktree')).not.toBeInTheDocument();
  });

  it('T-WGWTM-WEB5: 共享行二次确认取消不提交', () => {
    installQuery([], sharedWorktree());
    render(
      <WorkgroupWorktreesTab workgroupId="wg-1" worktreeMode="GROUP_SHARED" archived />,
    );

    fireEvent.click(screen.getByRole('button', { name: '销毁工作组共享 Worktree' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(mocks.destroyShared).not.toHaveBeenCalled();
  });

  it('仅在存在「清理中」行时按 5s 轮询，其余情况不常驻轮询', () => {
    installQuery([worktree()]);
    const { rerender } = render(<WorkgroupWorktreesTab workgroupId="wg-1" />);
    expect(mocks.startPolling).not.toHaveBeenCalled();
    expect(mocks.stopPolling).toHaveBeenCalled();

    installQuery([worktree({ cleanupState: 'PENDING' })]);
    rerender(<WorkgroupWorktreesTab workgroupId="wg-1" />);
    expect(mocks.startPolling).toHaveBeenCalledWith(5000);
  });
});
