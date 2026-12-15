import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  WorkgroupSharedWorktreeData,
  WorkgroupWorktreeData,
} from '@/graphql/workgroup';

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
}));

const { default: WorkgroupArchiveDialog } = await import('../WorkgroupArchiveDialog');

function defaultRetryable(cleanupState: WorkgroupWorktreeData['cleanupState']): boolean {
  return cleanupState === 'NONE' || cleanupState === 'FAILED';
}

function row(
  cleanupState: WorkgroupWorktreeData['cleanupState'],
  cleanupRetryable = defaultRetryable(cleanupState),
): WorkgroupWorktreeData {
  return {
    id: `m-${cleanupState}`,
    memberSlug: `member-${cleanupState}`,
    subject: '成员',
    kind: 'MEMBER',
    memberState: 'ACTIVE',
    sessionId: null,
    sessionStatus: null,
    acpServerType: 'opencode',
    worktreeBranch: 'wg/x',
    worktreePath: '/w/x',
    activeSessionCount: 0,
    cleanupState,
    cleanupError: null,
    cleanupAttemptedAt: null,
    removedAt: null,
    cleanupRetryable,
  };
}

function shared(
  cleanupState: WorkgroupSharedWorktreeData['cleanupState'],
  cleanupRetryable = defaultRetryable(cleanupState),
): WorkgroupSharedWorktreeData {
  return {
    worktreePath: '/w/group',
    worktreeBranch: 'wg/group',
    activeSessionCount: 1,
    cleanupState,
    cleanupError: null,
    cleanupAttemptedAt: null,
    removedAt: null,
    cleanupRetryable,
  };
}

function installQuery(options: {
  rows?: WorkgroupWorktreeData[];
  shared?: WorkgroupSharedWorktreeData | null;
  error?: boolean;
}) {
  mocks.useQuery.mockReturnValue({
    data: options.error
      ? undefined
      : {
          workgroupWorktrees: options.rows ?? [],
          workgroupSharedWorktree: options.shared ?? null,
        },
    loading: false,
    error: options.error ? new Error('worktrees unavailable') : undefined,
  });
}

function renderDialog(onConfirm = vi.fn()) {
  return {
    onConfirm,
    ...render(
      <WorkgroupArchiveDialog
        open
        onOpenChange={vi.fn()}
        mode="archive"
        workgroupId="wg-1"
        workgroupName="发布组"
        onConfirm={onConfirm}
      />,
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('WorkgroupArchiveDialog（T-WGWTM-WEB8）', () => {
  it('待销毁数量排除 REMOVED / PENDING，并合并组共享行', () => {
    installQuery({
      rows: [row('NONE'), row('FAILED'), row('REMOVED'), row('PENDING')],
      shared: shared('NONE'),
    });
    renderDialog();

    const checkbox = screen.getByTestId('workgroup-destroy-worktrees');
    expect(checkbox).toBeChecked();
    expect(screen.getByText(/同时强制销毁 3 个 worktree（未提交改动将丢失）/)).toBeInTheDocument();
  });

  it('共享行已清理 / 清理中不计入数量', () => {
    installQuery({ rows: [row('NONE')], shared: shared('REMOVED') });
    renderDialog();
    expect(screen.getByText(/同时强制销毁 1 个 worktree/)).toBeInTheDocument();
  });

  it('取消勾选提交 destroyWorktrees=false，默认勾选提交 true', () => {
    installQuery({ rows: [row('NONE'), row('FAILED')] });
    const { onConfirm, unmount } = renderDialog();

    fireEvent.click(screen.getByTestId('workgroup-destroy-worktrees'));
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }));
    expect(onConfirm).toHaveBeenCalledWith(false);
    unmount();

    installQuery({ rows: [row('NONE')] });
    const second = renderDialog(vi.fn());
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }));
    expect(second.onConfirm).toHaveBeenCalledWith(true);
  });

  it('统计失败降级为 0 但保留警示，确认可用', () => {
    installQuery({ error: true });
    const { onConfirm } = renderDialog();

    expect(
      screen.getByText(/无法统计 worktree 数量，归档后可在 Worktrees 页签清理/),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-destroy-worktrees')).not.toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: '确认归档' });
    expect(confirm).not.toBeDisabled();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  it('无可销毁项时不展示勾选项', () => {
    installQuery({ rows: [row('REMOVED')], shared: shared('PENDING') });
    renderDialog();
    expect(screen.getByText(/当前没有可销毁的 worktree/)).toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-destroy-worktrees')).not.toBeInTheDocument();
  });
});

describe('WorkgroupArchiveDialog 可销毁口径按 cleanupRetryable（T-WGSTB-WEB12）', () => {
  it('仅剩超租约 PENDING（cleanupRetryable=true）时仍展示勾选并默认勾选', () => {
    installQuery({
      rows: [row('PENDING', true), row('REMOVED')],
      shared: shared('PENDING', true),
    });
    renderDialog();

    const checkbox = screen.getByTestId('workgroup-destroy-worktrees');
    expect(checkbox).toBeChecked();
    expect(screen.getByText(/同时强制销毁 2 个 worktree（未提交改动将丢失）/)).toBeInTheDocument();
  });

  it('租约内 PENDING（在飞）不计入', () => {
    installQuery({ rows: [row('PENDING', false)], shared: shared('PENDING', false) });
    renderDialog();
    expect(screen.getByText(/当前没有可销毁的 worktree/)).toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-destroy-worktrees')).not.toBeInTheDocument();
  });

  it('全部 REMOVED 时不展示勾选项，也不产生默认勾选', () => {
    installQuery({
      rows: [row('REMOVED'), row('REMOVED')],
      shared: shared('REMOVED'),
    });
    const { onConfirm } = renderDialog();
    expect(screen.queryByTestId('workgroup-destroy-worktrees')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }));
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

});

describe('WorkgroupArchiveDialog 资源未释放提醒（T-WFRS-WEB7）', () => {
  function renderWithResource(options: {
    resourceUnreleased?: boolean;
    onReleaseResource?: () => void | Promise<void>;
  } = {}) {
    installQuery({ rows: [row('NONE')] });
    const onConfirm = vi.fn();
    const onReleaseResource = options.onReleaseResource ?? vi.fn();
    const view = render(
      <WorkgroupArchiveDialog
        open
        onOpenChange={vi.fn()}
        mode="archive"
        workgroupId="wg-1"
        workgroupName="发布组"
        resourceUnreleased={options.resourceUnreleased}
        onReleaseResource={onReleaseResource}
        onConfirm={onConfirm}
      />,
    );
    return { ...view, onConfirm, onReleaseResource };
  }

  it('resourceUnreleased=true 展示提醒与快捷释放入口；仍归档不自动释放', async () => {
    const { onConfirm, onReleaseResource } = renderWithResource({ resourceUnreleased: true });
    expect(screen.getByTestId('workgroup-archive-resource-reminder')).toHaveTextContent(
      '该工作组仍有未释放的后台进程/服务、子流程或网关资源',
    );
    const quick = screen.getByTestId('workgroup-archive-quick-release');
    expect(quick).toHaveTextContent('立即释放资源');
    fireEvent.click(quick);
    expect(onReleaseResource).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(quick).not.toBeDisabled());

    fireEvent.click(screen.getByRole('button', { name: '仍要归档' }));
    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it('resourceUnreleased=false 不展示提醒', () => {
    renderWithResource({ resourceUnreleased: false });
    expect(screen.queryByTestId('workgroup-archive-resource-reminder')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-archive-quick-release')).not.toBeInTheDocument();
  });

  it('勾选销毁 Worktree 且资源未释放时展示次级提示但不阻断提交', () => {
    const { onConfirm } = renderWithResource({ resourceUnreleased: true });
    const checkbox = screen.getByTestId('workgroup-destroy-worktrees');
    expect(checkbox).toBeChecked();
    expect(screen.getByTestId('workgroup-archive-worktree-resource-hint')).toHaveTextContent(
      '域内活跃进程可能占用目录句柄导致 Worktree 清理失败，建议先释放进程域',
    );

    fireEvent.click(checkbox);
    expect(
      screen.queryByTestId('workgroup-archive-worktree-resource-hint'),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '仍要归档' }));
    expect(onConfirm).toHaveBeenCalledWith(false);
  });

  it('删除模式即使传入 resourceUnreleased=true 也不展示归档提醒与快捷释放，文案说明真实自动释放行为', () => {
    installQuery({ rows: [row('NONE')] });
    const onConfirm = vi.fn();
    const onReleaseResource = vi.fn();
    render(
      <WorkgroupArchiveDialog
        open
        onOpenChange={vi.fn()}
        mode="delete"
        workgroupId="wg-1"
        workgroupName="发布组"
        resourceUnreleased
        onReleaseResource={onReleaseResource}
        onConfirm={onConfirm}
      />,
    );

    expect(screen.queryByTestId('workgroup-archive-resource-reminder')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-archive-quick-release')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('不会自动释放');
    expect(document.body.textContent).toContain('自动释放其进程域资源');
    expect(onReleaseResource).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(onConfirm).toHaveBeenCalledWith(true);
  });

  it('归档模式 resourceUnreleased=true 时确认文案统一为「仍要归档」', () => {
    renderWithResource({ resourceUnreleased: true });
    expect(screen.getByText(/归档不会自动释放进程域/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '仍要归档' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认归档' })).not.toBeInTheDocument();
  });
});
