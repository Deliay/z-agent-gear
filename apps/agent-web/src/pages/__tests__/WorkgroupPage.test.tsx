import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  GET_WORKGROUP_SUMMARIES,
  type WorkgroupData,
  type WorkgroupSharedWorktreeData,
  type WorkgroupWorktreeData,
} from '@/graphql/workgroup';

const {
  mockUseQuery,
  mockUseMutation,
  mockUseIsMobile,
  archiveMock,
  deleteMock,
  nudgeMock,
  refetchMock,
  toastSuccess,
  mutationConfigs,
} = vi.hoisted(() => ({
  mockUseQuery: vi.fn(),
  mockUseMutation: vi.fn(),
  mockUseIsMobile: vi.fn(() => false),
  archiveMock: vi.fn(async () => ({ data: {} })),
  deleteMock: vi.fn(async () => ({ data: { deleteWorkgroup: true } })),
  nudgeMock: vi.fn(async () => ({ data: {} })),
  refetchMock: vi.fn(async () => ({})),
  toastSuccess: vi.fn(),
  mutationConfigs: [] as Array<{ name: string; options: Record<string, unknown> | undefined }>,
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
  useLazyQuery: () => [vi.fn(), { loading: false }],
  useApolloClient: () => ({ refetchQueries: vi.fn() }),
}));

vi.mock('@/hooks/useIsMobile', () => ({
  useIsMobile: () => mockUseIsMobile(),
}));

vi.mock('sonner', () => ({
  toast: { success: toastSuccess, error: vi.fn() },
}));

vi.mock('@/components/session/SessionView', () => ({
  default: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="session-view-mock">{sessionId}</div>
  ),
}));

vi.mock('@/components/workgroup/WorkgroupWorktreesTab', () => ({
  default: ({
    workgroupId,
    archived,
    worktreeMode,
  }: {
    workgroupId: string;
    archived?: boolean;
    worktreeMode?: string;
  }) => (
    <div
      data-testid="workgroup-worktrees-mock"
      data-archived={String(Boolean(archived))}
      data-worktree-mode={worktreeMode ?? ''}
    >
      {workgroupId}
    </div>
  ),
}));

vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>();
  return {
    ...actual,
    ReactFlow: () => <div data-testid="react-flow-mock" />,
    Background: () => null,
    Controls: () => null,
  };
});

import WorkgroupPage from '../WorkgroupPage';

function makeWorkgroup(overrides: Partial<WorkgroupData> = {}): WorkgroupData {
  return {
    id: 'wg-1',
    name: '发布协作组',
    controllerId: 'ctrl-1',
    workspaceId: 'ws-1',
    status: 'ACTIVE',
    worktreeMode: 'PER_MEMBER',
    initNewWorktree: true,
    worktreePath: null,
    worktreeBranch: null,
    worktreeCleanupState: 'NONE',
    worktreeCleanupError: null,
    worktreeCleanupAttemptedAt: null,
    worktreeRemovedAt: null,
    unreadForHuman: 0,
    createdAt: '2026-11-30T00:00:00.000Z',
    members: [
      {
        id: 'm-1',
        slug: 'orchestrator',
        kind: 'ORCHESTRATOR',
        subject: '编排者',
        statusSubject: '拆解任务',
        statusDescription: '正在协调',
        state: 'ACTIVE',
        sessionId: 'sess-1',
        agentConfig: null,
        worktreeMode: 'INHERIT',
        worktreeScope: 'MEMBER_ISOLATED',
        worktreePath: '/home/worker/.zag/worktrees/ws/orchestrator',
        worktreeBranch: 'wg/orchestrator',
        createdAt: '2026-11-30T00:00:00.000Z',
        destroyedAt: null,
      },
      {
        id: 'm-2',
        slug: 'human',
        kind: 'HUMAN',
        subject: '人工审核',
        statusSubject: null,
        statusDescription: null,
        state: 'ACTIVE',
        sessionId: null,
        agentConfig: null,
        worktreeMode: 'INHERIT',
        worktreeScope: null,
        worktreePath: null,
        worktreeBranch: null,
        createdAt: '2026-11-30T00:00:00.000Z',
        destroyedAt: null,
      },
    ],
    messages: [],
    ...overrides,
  };
}

function defaultRetryable(state: WorkgroupWorktreeData['cleanupState']): boolean {
  return state === 'NONE' || state === 'FAILED';
}

function makeWorktree(overrides: Partial<WorkgroupWorktreeData> = {}): WorkgroupWorktreeData {
  const cleanupState = overrides.cleanupState ?? 'NONE';
  return {
    id: 'm-1',
    memberSlug: 'orchestrator',
    subject: '编排者',
    kind: 'ORCHESTRATOR',
    memberState: 'ACTIVE',
    sessionId: 'sess-1',
    sessionStatus: 'idling',
    acpServerType: 'opencode',
    worktreeBranch: 'wg/orchestrator',
    worktreePath: '/home/worker/.zag/worktrees/ws/orchestrator',
    activeSessionCount: 1,
    cleanupState,
    cleanupError: null,
    cleanupAttemptedAt: null,
    removedAt: null,
    cleanupRetryable: defaultRetryable(cleanupState),
    ...overrides,
  };
}

function makeSharedWorktree(
  overrides: Partial<WorkgroupSharedWorktreeData> = {},
): WorkgroupSharedWorktreeData {
  const cleanupState = overrides.cleanupState ?? 'NONE';
  return {
    worktreePath: '/home/worker/.zag/worktrees/ws/group-shared',
    worktreeBranch: 'wg/group-shared',
    activeSessionCount: 2,
    cleanupState,
    cleanupError: null,
    cleanupAttemptedAt: null,
    removedAt: null,
    cleanupRetryable: defaultRetryable(cleanupState),
    ...overrides,
  };
}

interface PageState {
  pageData?: WorkgroupData;
  pageLoading?: boolean;
  worktrees?: WorkgroupWorktreeData[];
  sharedWorktree?: WorkgroupSharedWorktreeData | null;
  worktreesLoading?: boolean;
  worktreesError?: boolean;
}

function installQueries(state: PageState = {}) {
  mockUseQuery.mockImplementation(
    (doc: { definitions?: Array<{ name?: { value?: string } }> }) => {
      const name = doc?.definitions?.[0]?.name?.value ?? '';
      if (name === 'GetWorkgroupWorktreesOverview') {
        return {
          data: state.worktreesLoading || state.worktreesError
            ? undefined
            : {
                workgroupWorktrees: state.worktrees ?? [makeWorktree()],
                workgroupSharedWorktree: state.sharedWorktree ?? null,
              },
          loading: state.worktreesLoading ?? false,
          error: state.worktreesError ? new Error('worktrees unavailable') : undefined,
          refetch: refetchMock,
        };
      }
      return {
        data: state.pageData
          ? { workgroup: state.pageData }
          : state.pageLoading
            ? undefined
            : { workgroup: makeWorkgroup() },
        loading: state.pageLoading ?? false,
        refetch: refetchMock,
      };
    },
  );
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/workgroups/wg-1']}>
      <Routes>
        <Route path="/workgroups/:id" element={<WorkgroupPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('WorkgroupPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseIsMobile.mockReturnValue(false);
    installQueries();
    mutationConfigs.length = 0;
    mockUseMutation.mockImplementation(
      (
        doc: { definitions?: Array<{ name?: { value?: string } }> },
        options?: Record<string, unknown>,
      ) => {
        const name = doc?.definitions?.[0]?.name?.value ?? '';
        mutationConfigs.push({ name, options });
        if (name === 'ArchiveWorkgroup') return [archiveMock, { loading: false }];
        if (name === 'NudgeWorkgroupMember') return [nudgeMock, { loading: false }];
        return [deleteMock, { loading: false }];
      },
    );
  });

  it('渲染简体中文页签（成员概览 / 群消息 / 协作拓扑 / Worktrees）并在桌面端全部可见', () => {
    renderPage();

    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      '成员概览',
      '群消息',
      '协作拓扑',
      'Worktrees',
    ]);

    fireEvent.click(screen.getByTestId('workgroup-tab-graph'));
    expect(screen.getByTestId('workgroup-graph')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('workgroup-tab-worktrees'));
    expect(screen.getByTestId('workgroup-worktrees-mock')).toHaveTextContent('wg-1');
  });

  it('T-WGWTM-WEB7: 头部展示策略徽标；GROUP_SHARED 展示共享分支/路径并传给 Worktrees 页签', () => {
    installQueries({
      pageData: makeWorkgroup({
        worktreeMode: 'GROUP_SHARED',
        initNewWorktree: false,
        worktreeBranch: 'wg/group-shared',
        worktreePath: '/home/worker/.zag/worktrees/ws/group-shared',
      }),
    });
    renderPage();

    expect(screen.getByTestId('workgroup-worktree-mode-badge')).toHaveTextContent(
      '工作组共享 Worktree',
    );
    expect(screen.getByTestId('workgroup-shared-worktree-summary')).toHaveTextContent(
      'wg/group-shared',
    );

    fireEvent.click(screen.getByTestId('workgroup-tab-worktrees'));
    expect(screen.getByTestId('workgroup-worktrees-mock')).toHaveAttribute(
      'data-worktree-mode',
      'GROUP_SHARED',
    );
  });

  it('T-WGWTM-WEB7b: 共享副本已清理给空态说明；PER_MEMBER 不展示共享路径', () => {
    installQueries({
      pageData: makeWorkgroup({
        worktreeMode: 'GROUP_SHARED',
        initNewWorktree: false,
        worktreeCleanupState: 'REMOVED',
      }),
    });
    const { unmount } = renderPage();
    expect(screen.getByTestId('workgroup-shared-worktree-summary')).toHaveTextContent('共享副本已清理');
    unmount();

    installQueries({ pageData: makeWorkgroup({ worktreeMode: 'PER_MEMBER' }) });
    renderPage();
    expect(screen.getByTestId('workgroup-worktree-mode-badge')).toHaveTextContent(
      '每个成员独立 Worktree',
    );
    expect(screen.queryByTestId('workgroup-shared-worktree-summary')).not.toBeInTheDocument();
  });

  it('移动端（<768px）隐藏协作拓扑页签，保留成员概览 / 群消息 / Worktrees', () => {
    mockUseIsMobile.mockReturnValue(true);
    renderPage();

    expect(screen.getByTestId('workgroup-tab-dashboard')).toHaveTextContent('成员概览');
    expect(screen.getByTestId('workgroup-tab-messages')).toHaveTextContent('群消息');
    expect(screen.queryByTestId('workgroup-tab-graph')).not.toBeInTheDocument();
    expect(screen.getByTestId('workgroup-tab-worktrees')).toHaveTextContent('Worktrees');

    fireEvent.click(screen.getByTestId('workgroup-tab-messages'));
    expect(screen.getByTestId('workgroup-message-composer')).toBeInTheDocument();
  });

  it('Apollo 轮询保活：loading && !workgroup 时展示加载态；已有数据时不卸载页面', () => {
    installQueries({ pageLoading: true });

    const { rerender } = renderPage();
    expect(screen.getByRole('status', { name: '加载中' })).toBeInTheDocument();

    installQueries({ pageData: makeWorkgroup(), pageLoading: true });
    rerender(
      <MemoryRouter initialEntries={['/workgroups/wg-1']}>
        <Routes>
          <Route path="/workgroups/:id" element={<WorkgroupPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('workgroup-page')).toBeInTheDocument();
  });

  it('已归档工作组：消息发送表单整块禁用且 Worktrees 页签保留可清理', () => {
    installQueries({
      pageData: makeWorkgroup({
        status: 'ARCHIVED',
        members: makeWorkgroup().members.map((member) => ({
          ...member,
          state: member.kind === 'HUMAN' ? 'ACTIVE' : 'DESTROYED',
        })),
      }),
    });

    renderPage();

    fireEvent.click(screen.getByTestId('workgroup-tab-messages'));
    expect(screen.getByTestId('workgroup-messages-archived-notice')).toBeInTheDocument();
    expect(screen.getByLabelText('消息正文')).toBeDisabled();

    fireEvent.click(screen.getByTestId('workgroup-tab-worktrees'));
    expect(screen.getByTestId('workgroup-worktrees-mock')).toHaveAttribute(
      'data-archived',
      'true',
    );
  });

  it('归档弹窗展示 worktree 数量（含共享行）并默认勾选强制销毁，提交显式 destroyWorktrees', async () => {
    installQueries({
      worktrees: [makeWorktree()],
      sharedWorktree: makeSharedWorktree(),
    });

    renderPage();

    fireEvent.click(screen.getByRole('button', { name: '归档' }));

    const checkbox = await screen.findByTestId('workgroup-destroy-worktrees');
    expect(checkbox).toBeChecked();
    expect(screen.getByText(/同时强制销毁 2 个 worktree（未提交改动将丢失）/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认归档' }));

    await waitFor(() =>
      expect(archiveMock).toHaveBeenCalledWith({
        variables: { id: 'wg-1', destroyWorktrees: true },
      }),
    );
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(refetchMock).toHaveBeenCalled();
  });

  it('取消勾选时归档不销毁 worktree；数量为 0 时不展示勾选项', async () => {
    installQueries({ worktrees: [makeWorktree()] });

    const { unmount } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: '归档' }));
    fireEvent.click(await screen.findByTestId('workgroup-destroy-worktrees'));
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }));
    await waitFor(() =>
      expect(archiveMock).toHaveBeenCalledWith({
        variables: { id: 'wg-1', destroyWorktrees: false },
      }),
    );
    unmount();

    archiveMock.mockClear();
    installQueries({ worktrees: [] });
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '归档' }));
    expect(await screen.findByText(/当前没有可销毁的 worktree/)).toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-destroy-worktrees')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }));
    await waitFor(() =>
      expect(archiveMock).toHaveBeenCalledWith({
        variables: { id: 'wg-1', destroyWorktrees: false },
      }),
    );
  });

  it('worktree 统计失败时降级为 N=0 但保留警示，确认仍可用', async () => {
    installQueries({ worktreesError: true });

    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '归档' }));

    expect(
      await screen.findByText(/无法统计 worktree 数量，归档后可在 Worktrees 页签清理/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/当前没有可销毁的 worktree/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-destroy-worktrees')).not.toBeInTheDocument();

    const confirm = screen.getByRole('button', { name: '确认归档' });
    expect(confirm).not.toBeDisabled();

    fireEvent.click(confirm);
    await waitFor(() =>
      expect(archiveMock).toHaveBeenCalledWith({
        variables: { id: 'wg-1', destroyWorktrees: false },
      }),
    );
  });

  it('T-WGWEB7: 空闲成员一键催促提交 note、成功后 refetch 刷新', async () => {
    const idleMember = {
      ...makeWorkgroup().members[0],
      id: 'm-2',
      slug: 'backend',
      kind: 'MEMBER' as const,
      subject: '后端开发',
      state: 'ACTIVE' as const,
      sessionStatus: 'idling',
      lastSessionActivityAt: '2026-12-01T00:00:00.000Z',
      idleActionCount: 1,
      idleActionAt: '2026-12-01T00:01:00.000Z',
      idleStalled: false,
      agentConfig: null,
    };
    installQueries({ pageData: makeWorkgroup({ members: [idleMember] }) });

    renderPage();

    fireEvent.click(screen.getByTestId('workgroup-member-nudge-backend'));
    fireEvent.change(await screen.findByTestId('workgroup-nudge-note'), {
      target: { value: '请继续补充测试' },
    });
    fireEvent.click(screen.getByTestId('workgroup-nudge-submit'));

    await waitFor(() =>
      expect(nudgeMock).toHaveBeenCalledWith({
        variables: {
          id: 'wg-1',
          memberId: 'm-2',
          note: '请继续补充测试',
        },
      }),
    );
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(refetchMock).toHaveBeenCalled();
  });

  it('删除弹窗同样联动 worktree 清理并导航回首页', async () => {
    installQueries({ worktrees: [makeWorktree()] });

    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '删除' }));

    const checkbox = await screen.findByTestId('workgroup-destroy-worktrees');
    expect(checkbox).toBeChecked();
    const dialogConfirm = screen.getByRole('button', { name: '确认删除' });

    fireEvent.click(dialogConfirm);

    await waitFor(() =>
      expect(deleteMock).toHaveBeenCalledWith({
        variables: { id: 'wg-1', destroyWorktrees: true },
        refetchQueries: [GET_WORKGROUP_SUMMARIES],
      }),
    );
    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
  });

  it('T-WGSTB-WEB4: 归档以 DocumentNode 触发摘要刷新（不含成员/消息明细查询）', async () => {
    installQueries({ worktrees: [makeWorktree()] });
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: '归档' }));
    await screen.findByTestId('workgroup-destroy-worktrees');
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }));

    await waitFor(() => expect(archiveMock).toHaveBeenCalled());
    const archiveConfig = mutationConfigs.find((config) => config.name === 'ArchiveWorkgroup');
    // DocumentNode 直传、不显式给 variables：Apollo 按活跃/已展开的归档查询各自变量重取
    expect(archiveConfig?.options?.refetchQueries).toEqual([GET_WORKGROUP_SUMMARIES]);
  });
});
