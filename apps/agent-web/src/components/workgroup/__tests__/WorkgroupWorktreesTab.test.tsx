import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within, act } from '@testing-library/react';
import type { WorkgroupWorktreeData } from '@/graphql/workgroup';

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  destroyOne: vi.fn(),
  destroyAll: vi.fn(),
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
    return name.includes('Worktrees')
      ? [mocks.destroyAll, { loading: false }]
      : [mocks.destroyOne, { loading: false }];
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
    cleanupState: 'NONE',
    cleanupError: null,
    cleanupAttemptedAt: null,
    removedAt: null,
    ...overrides,
  };
}

function installQuery(rows: WorkgroupWorktreeData[]) {
  mocks.useQuery.mockReturnValue({
    data: { workgroupWorktrees: rows },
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
      },
    },
  });
  installQuery([worktree()]);
});

describe('WorkgroupWorktreesTab（T-WGWT-WEB1~7）', () => {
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

  it('T-WGWT-WEB5: 空态「暂无 worktree」，归档后展示可继续清理提示', () => {
    installQuery([]);
    const { unmount } = render(
      <WorkgroupWorktreesTab workgroupId="wg-1" archived />,
    );

    expect(screen.getByTestId('workgroup-worktrees-archived-notice')).toHaveTextContent(
      '工作组已归档，仅支持查看与清理 worktree',
    );
    expect(screen.getByText('暂无 worktree')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '全部强制销毁' })).not.toBeInTheDocument();
    unmount();
  });

  it('T-WGTW2: initNewWorktree=false 空态区分「未启用独立 Worktree」', () => {
    installQuery([]);
    const { unmount } = render(
      <WorkgroupWorktreesTab workgroupId="wg-1" initNewWorktree={false} />,
    );
    expect(screen.getByText('该工作组未启用独立 Worktree')).toBeInTheDocument();
    expect(screen.queryByText('暂无 worktree')).not.toBeInTheDocument();
    unmount();

    installQuery([]);
    render(<WorkgroupWorktreesTab workgroupId="wg-1" initNewWorktree />);
    expect(screen.getByText('暂无 worktree')).toBeInTheDocument();
    expect(screen.queryByText('该工作组未启用独立 Worktree')).not.toBeInTheDocument();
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
          },
        },
      });
    });

    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '确认销毁' })).not.toBeInTheDocument();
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
