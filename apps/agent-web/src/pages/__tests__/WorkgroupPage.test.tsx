import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  GET_WORKGROUP_SUMMARIES,
  type WorkgroupData,
  type WorkgroupMemberData,
  type WorkgroupSharedWorktreeData,
  type WorkgroupWorktreeData,
} from '@/graphql/workgroup';

const {
  mockUseQuery,
  mockUseMutation,
  mockUseIsMobile,
  archiveMock,
  deleteMock,
  releaseMock,
  nudgeMock,
  switchMock,
  destroyMemberMock,
  retryMemberMock,
  refetchMock,
  toastSuccess,
  toastError,
  mutationConfigs,
} = vi.hoisted(() => ({
  mockUseQuery: vi.fn(),
  mockUseMutation: vi.fn(),
  mockUseIsMobile: vi.fn(() => false),
  archiveMock: vi.fn(async () => ({ data: {} })),
  deleteMock: vi.fn(async () => ({ data: { deleteWorkgroup: true } })),
  releaseMock: vi.fn(async () => ({ data: {} })),
  nudgeMock: vi.fn(async () => ({ data: {} })),
  switchMock: vi.fn(async () => ({ data: {} })),
  destroyMemberMock: vi.fn(async () => ({ data: {} })),
  retryMemberMock: vi.fn(async () => ({ data: {} })),
  refetchMock: vi.fn(async () => ({})),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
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
  toast: { success: toastSuccess, error: toastError },
}));

vi.mock('@/components/session/SessionView', () => ({
  default: ({
    sessionId,
    readOnlySyncToken,
  }: {
    sessionId: string;
    readOnlySyncToken?: string;
  }) => (
    <div
      data-testid="session-view-mock"
      data-session-id={sessionId}
      data-readonly-sync-token={readOnlySyncToken ?? ''}
    >
      {sessionId}
    </div>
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
    ReactFlow: ({
      nodes,
    }: {
      nodes: Array<{ id: string; data: { label: string; onSelect?: () => void } }>;
    }) => (
      <div data-testid="react-flow-mock">
        {nodes.map((node) => (
          <button
            key={node.id}
            type="button"
            data-testid={`graph-node-${node.id}`}
            onClick={() => node.data.onSelect?.()}
          >
            {node.data.label}
          </button>
        ))}
      </div>
    ),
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

function makeSwitchableMember(
  overrides: Partial<WorkgroupMemberData> = {},
): WorkgroupMemberData {
  return {
    id: 'm-2',
    slug: 'backend',
    kind: 'MEMBER',
    subject: '后端开发',
    statusSubject: null,
    statusDescription: null,
    state: 'ACTIVE',
    sessionId: 'sess-2',
    sessionStatus: 'idling',
    idleActionCount: 0,
    idleActionAt: null,
    idleStalled: false,
    agentConfig: {
      acpServerType: 'opencode',
      modeId: 'build',
      modelId: 'claude-sonnet-4',
    },
    effectiveModelId: 'claude-sonnet-4',
    effectiveModeId: 'build',
    availableModels: [
      { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', provider: 'anthropic' },
      { id: 'claude-opus-4', name: 'Claude Opus 4', provider: 'anthropic' },
    ],
    availableModes: [{ id: 'build', name: 'Build', description: '实现模式' }],
    worktreeMode: 'INHERIT',
    worktreeScope: null,
    worktreePath: null,
    worktreeBranch: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    destroyedAt: null,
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
        if (name === 'ReleaseResourceScope') return [releaseMock, { loading: false }];
        if (name === 'NudgeWorkgroupMember') return [nudgeMock, { loading: false }];
        if (name === 'SwitchWorkgroupMemberModel') return [switchMock, { loading: false }];
        if (name === 'DestroyWorkgroupMember') return [destroyMemberMock, { loading: false }];
        if (name === 'RetryWorkgroupMember') return [retryMemberMock, { loading: false }];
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

  it('T-WGSTB-WEB4a: 归档 mutation 以 DocumentNode 配置摘要刷新（真实请求行为见 WorkgroupsPanel.summariesRefetch.test.tsx）', async () => {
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

  it('T-WGWEB16: 更换模型提交 mutation 入参、成功后 toast 与 refetch 刷新成员行', async () => {
    const switchable = makeSwitchableMember();
    // mutation 返回成员视图：toast 模型名优先取服务端返回清单
    switchMock.mockResolvedValueOnce({
      data: {
        switchWorkgroupMemberModel: {
          ...switchable,
          effectiveModelId: 'claude-opus-4',
          availableModels: [
            { id: 'claude-opus-4', name: 'Claude Opus 4（服务端清单）', provider: 'anthropic' },
          ],
        },
      },
    });
    installQueries({ pageData: makeWorkgroup({ members: [switchable] }) });

    renderPage();

    fireEvent.click(screen.getByTestId('workgroup-member-switch-model-backend'));
    fireEvent.click(await screen.findByTestId('workgroup-switch-model-option-claude-opus-4'));
    fireEvent.change(screen.getByTestId('workgroup-switch-model-prompt'), {
      target: { value: '重点补齐测试' },
    });
    fireEvent.click(screen.getByTestId('workgroup-switch-model-submit'));

    await waitFor(() =>
      expect(switchMock).toHaveBeenCalledWith({
        variables: {
          id: 'wg-1',
          memberId: 'm-2',
          modelId: 'claude-opus-4',
          modeId: null,
          continuePrompt: '重点补齐测试',
        },
      }),
    );
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(
        '已更换为 Claude Opus 4（服务端清单），成员将继续当前任务',
      ),
    );
    expect(refetchMock).toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it('T-WGWEB16b: mutation 未返回清单时 toast 回退成员快照模型名', async () => {
    const switchable = makeSwitchableMember();
    switchMock.mockResolvedValueOnce({ data: {} });
    installQueries({ pageData: makeWorkgroup({ members: [switchable] }) });

    renderPage();

    fireEvent.click(screen.getByTestId('workgroup-member-switch-model-backend'));
    fireEvent.click(await screen.findByTestId('workgroup-switch-model-option-claude-opus-4'));
    fireEvent.click(screen.getByTestId('workgroup-switch-model-submit'));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith('已更换为 Claude Opus 4，成员将继续当前任务'),
    );
  });

  it('T-WGWEB17: 更换失败逐字透传原因给弹窗，不重复 toast 且弹窗保持打开', async () => {
    switchMock.mockRejectedValueOnce(
      Object.assign(new Error('模型已切换，但续跑提示发送失败，请手动让成员继续'), {
        graphQLErrors: [
          {
            message: '模型已切换，但续跑提示发送失败，请手动让成员继续',
            extensions: { code: 'CONTINUE_PROMPT_FAILED' },
          },
        ],
      }),
    );
    const switchable = makeSwitchableMember({
      sessionStatus: 'running',
      agentConfig: null,
      availableModes: [],
    });
    installQueries({ pageData: makeWorkgroup({ members: [switchable] }) });

    renderPage();

    fireEvent.click(screen.getByTestId('workgroup-member-switch-model-backend'));
    fireEvent.click(await screen.findByTestId('workgroup-switch-model-option-claude-opus-4'));
    fireEvent.click(screen.getByTestId('workgroup-switch-model-submit'));

    expect(await screen.findByTestId('workgroup-switch-model-error')).toHaveTextContent(
      '模型已切换',
    );
    expect(screen.getByTestId('workgroup-switch-model-step-continue')).toHaveAttribute(
      'data-state',
      'failed',
    );
    expect(screen.getByTestId('workgroup-switch-model-dialog')).toBeInTheDocument();
    expect(toastError).not.toHaveBeenCalled();
  });

  it('T-WGFB-WEB3: SessionView key 仅 sessionId；readOnlySyncToken 随运行态变化且不重挂载，切换成员加载目标会话', () => {
    const orchestrator = makeWorkgroup().members[0];
    const human = makeWorkgroup().members[1];
    const backend = makeSwitchableMember();
    const renderTree = () => (
      <MemoryRouter initialEntries={['/workgroups/wg-1']}>
        <Routes>
          <Route path="/workgroups/:id" element={<WorkgroupPage />} />
        </Routes>
      </MemoryRouter>
    );

    installQueries({ pageData: makeWorkgroup({ members: [orchestrator, human, backend] }) });
    const { rerender } = render(renderTree());

    const node = screen.getByTestId('session-view-mock');
    expect(node).toHaveAttribute('data-session-id', 'sess-1');
    expect(node).toHaveAttribute('data-readonly-sync-token', 'ACTIVE::ACTIVE');

    // 成员状态变化：key 不变（不重挂载），token 就地更新触发服务端只读态重拉
    installQueries({
      pageData: makeWorkgroup({
        members: [
          { ...orchestrator, state: 'FAILED', sessionStatus: 'ended' },
          human,
          backend,
        ],
      }),
    });
    rerender(renderTree());

    const updated = screen.getByTestId('session-view-mock');
    expect(updated).toBe(node);
    expect(updated).toHaveAttribute('data-readonly-sync-token', 'FAILED:ended:ACTIVE');

    // 切换成员仍按会话正常切换
    fireEvent.click(screen.getByTestId('workgroup-member-row-backend'));
    const switched = screen.getByTestId('session-view-mock');
    expect(switched).not.toBe(node);
    expect(switched).toHaveAttribute('data-session-id', 'sess-2');
  });

  it('T-WGFB-WEB1: 详情页头部挂载目标与环境摘要，继承成员展示组默认生效配置', () => {
    installQueries({
      pageData: makeWorkgroup({
        goal: '长目标第一行\n第二行完整说明',
        agentConfig: { acpServerType: 'codex', modeId: 'plan', modelId: 'gpt-5' },
        projectWorkspace: {
          id: 'ws-1',
          name: '主仓库',
          path: '/home/worker/workspace/repo',
          controllerName: '本机',
        },
      }),
    });
    renderPage();

    expect(screen.getByTestId('workgroup-environment-summary')).toBeInTheDocument();
    expect(screen.getByTestId('workgroup-environment-goal-summary')).toHaveTextContent(
      '长目标第一行',
    );
    const config = screen.getByTestId('workgroup-member-config-orchestrator');
    expect(config).toHaveTextContent('继承');
    expect(config).toHaveTextContent('Codex · plan · gpt-5');

    fireEvent.click(screen.getByTestId('workgroup-environment-toggle'));
    expect(screen.getByTestId('workgroup-environment-goal')).toHaveTextContent(
      '长目标第一行 第二行完整说明',
    );
    expect(screen.getByTestId('workgroup-environment-workspace')).toHaveTextContent('主仓库');
  });

  it('T-WGFB-WEB8: 拓扑点击成员切换左侧会话，点击人类参与者切群消息', () => {
    const human = makeWorkgroup().members[1];
    const backend = makeSwitchableMember();
    installQueries({
      pageData: makeWorkgroup({ members: [...makeWorkgroup().members, backend] }),
    });
    renderPage();

    fireEvent.click(screen.getByTestId('workgroup-tab-graph'));
    fireEvent.click(screen.getByTestId('graph-node-backend'));
    expect(screen.getByTestId('session-view-mock')).toHaveAttribute('data-session-id', 'sess-2');

    fireEvent.click(screen.getByTestId('graph-node-human'));
    expect(screen.getByTestId('workgroup-tab-messages')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('workgroup-message-composer')).toBeInTheDocument();
    expect(human.kind).toBe('HUMAN');
  });

  it('T-WGFB-WEB6: 成员「重试拉起」调用 retryWorkgroupMember 并刷新详情', async () => {
    retryMemberMock.mockClear();
    refetchMock.mockClear();
    const failed = makeSwitchableMember({
      id: 'm-3',
      slug: 'frontend',
      state: 'FAILED',
      sessionId: null,
      sessionStatus: null,
      failReason: '控制器离线',
    });
    installQueries({ pageData: makeWorkgroup({ members: [...makeWorkgroup().members, failed] }) });
    renderPage();

    fireEvent.click(screen.getByTestId('workgroup-member-retry-frontend'));

    await waitFor(() =>
      expect(retryMemberMock).toHaveBeenCalledWith({
        variables: { id: 'wg-1', memberId: 'm-3' },
      }),
    );
    expect(refetchMock).toHaveBeenCalled();
    expect(toastSuccess).toHaveBeenCalledWith('已重新拉起该成员，正在创建会话');
  });

  it('T-WGFB-WEB6b: 成员销毁经二次确认后调用 destroyWorkgroupMember 并刷新详情', async () => {
    destroyMemberMock.mockClear();
    refetchMock.mockClear();
    const backend = makeSwitchableMember();
    installQueries({ pageData: makeWorkgroup({ members: [...makeWorkgroup().members, backend] }) });
    renderPage();

    fireEvent.click(screen.getByTestId('workgroup-member-destroy-backend'));
    fireEvent.click(screen.getByTestId('workgroup-member-destroy-submit'));

    await waitFor(() =>
      expect(destroyMemberMock).toHaveBeenCalledWith({
        variables: { id: 'wg-1', memberId: 'm-2' },
      }),
    );
    expect(refetchMock).toHaveBeenCalled();
    expect(toastSuccess).toHaveBeenCalledWith('成员已销毁，会话转为只读回看');
  });

  it('T-WGFB-WEB5b: 群消息页签消费详情未读数驱动「全部标为已读」', () => {
    installQueries({ pageData: makeWorkgroup({ unreadForHuman: 3 }) });
    renderPage();

    fireEvent.click(screen.getByTestId('workgroup-tab-messages'));
    expect(screen.getByTestId('workgroup-mark-all-read')).toBeEnabled();
  });
});

describe('WorkgroupPage 资源进程域面板与归档提醒（T-WFRS-WEB5/6/7/8）', () => {
  function makeScope(overrides: Record<string, unknown> = {}) {
    return {
      id: 'scope-wg-1',
      rootKind: 'WORKGROUP',
      rootId: 'wg-1',
      rootName: '发布协作组',
      controllerId: 'ctrl-1',
      isolationMode: 'SUB_WORKER',
      status: 'ACTIVE',
      degradeReason: null,
      releaseError: null,
      activeSessionCount: 2,
      children: [{ kind: 'WORKFLOW', id: 'wf-child', name: '子流程' }],
      gateways: [
        {
          id: 'gw-1',
          controllerId: 'ctrl-1',
          name: 'api',
          port: 8080,
          status: 'active',
          createdAt: '',
          endpoint: 'https://host/api/gateway/ctrl-1/api/',
          resourceScopeId: 'scope-wg-1',
        },
      ],
      staleBindings: [],
      canRelease: true,
      canRetryRelease: false,
      resourceUnreleased: true,
      runtime: { cgroupV2: true, dockerProxy: true },
      releasedAt: null,
      createdAt: '',
      updatedAt: '',
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseIsMobile.mockReturnValue(false);
    mutationConfigs.length = 0;
    releaseMock.mockResolvedValue({ data: {} });
  });

  it('根工作组 OWNED 展示资源面板、头部未释放标识与释放入口', () => {
    installQueries({
      pageData: makeWorkgroup({
        resourceScopeRelation: 'OWNED',
        resourceUnreleased: true,
        resourceScope: makeScope() as never,
      }),
    });
    renderPage();

    expect(screen.getByTestId('workgroup-resource-scope-section')).toBeInTheDocument();
    expect(screen.getByTestId('workgroup-resource-unreleased-badge')).toHaveTextContent('资源未释放');
    expect(screen.getByTestId('resource-scope-active-sessions')).toHaveTextContent('2');
    expect(screen.getByTestId('resource-scope-release-button')).toBeInTheDocument();
  });

  it('子工作组 INHERITED 展示继承标识且无独立释放按钮', () => {
    installQueries({
      pageData: makeWorkgroup({
        resourceScopeRelation: 'INHERITED',
        resourceUnreleased: false,
        resourceScope: makeScope({ rootId: 'root-wg', rootName: '根工作组' }) as never,
      }),
    });
    renderPage();

    expect(screen.getByTestId('inherited-scope-badge')).toHaveTextContent('继承自根流程进程域');
    expect(screen.getByTestId('inherited-scope-badge')).toHaveTextContent('根工作组');
    expect(screen.queryByTestId('resource-scope-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('resource-scope-release-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-resource-unreleased-badge')).not.toBeInTheDocument();
  });

  it('已归档工作组保留未释放标识与资源面板，仍可手动释放/重试', () => {
    installQueries({
      pageData: makeWorkgroup({
        status: 'ARCHIVED',
        resourceScopeRelation: 'OWNED',
        resourceUnreleased: true,
        resourceScope: makeScope({
          status: 'RELEASE_FAILED',
          releaseError: '控制器离线',
          canRelease: false,
          canRetryRelease: true,
        }) as never,
      }),
    });
    renderPage();

    expect(screen.getByTestId('workgroup-resource-unreleased-badge')).toHaveTextContent('资源未释放');
    expect(screen.getByTestId('resource-scope-release-error')).toHaveTextContent('控制器离线');
    expect(screen.getByTestId('resource-scope-retry-button')).toBeInTheDocument();
  });

  it('归档仍有未释放资源的工作组：弹窗展示提醒与快捷释放，不自动归档；仍归档提交', async () => {
    installQueries({
      pageData: makeWorkgroup({
        resourceScopeRelation: 'OWNED',
        resourceUnreleased: true,
        resourceScope: makeScope() as never,
      }),
      worktrees: [makeWorktree()],
    });
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: '归档' }));
    expect(screen.getByTestId('workgroup-archive-resource-reminder')).toHaveTextContent(
      '该工作组仍有未释放的后台进程/服务、子流程或网关资源',
    );
    fireEvent.click(screen.getByTestId('workgroup-archive-quick-release'));
    await waitFor(() =>
      expect(releaseMock).toHaveBeenCalledWith({
        variables: { rootKind: 'WORKGROUP', rootId: 'wg-1' },
      }),
    );
    expect(archiveMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '仍要归档' }));
    await waitFor(() =>
      expect(archiveMock).toHaveBeenCalledWith({
        variables: { id: 'wg-1', destroyWorktrees: true },
      }),
    );
  });

  it('删除仍有未释放资源的工作组不展示归档提醒与快捷释放，文案说明删除会自动释放', async () => {
    installQueries({
      pageData: makeWorkgroup({
        resourceScopeRelation: 'OWNED',
        resourceUnreleased: true,
        resourceScope: makeScope() as never,
      }),
      worktrees: [makeWorktree()],
    });
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await screen.findByTestId('workgroup-destroy-worktrees');
    expect(screen.queryByTestId('workgroup-archive-resource-reminder')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-archive-quick-release')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('不会自动释放');
    expect(document.body.textContent).toContain('自动释放其进程域资源');
  });

  it('资源面板释放 mutation 成功后刷新工作组详情与归档/活跃摘要查询', async () => {
    const updated = makeScope({
      status: 'RELEASED',
      canRelease: false,
      resourceUnreleased: false,
      children: [],
      gateways: [],
      activeSessionCount: 0,
    });
    releaseMock.mockResolvedValueOnce({ data: { releaseResourceScope: updated } });
    installQueries({
      pageData: makeWorkgroup({
        resourceScopeRelation: 'OWNED',
        resourceUnreleased: true,
        resourceScope: makeScope() as never,
      }),
    });
    renderPage();

    fireEvent.click(screen.getByTestId('resource-scope-release-button'));
    await waitFor(() =>
      expect(releaseMock).toHaveBeenCalledWith({
        variables: { rootKind: 'WORKGROUP', rootId: 'wg-1' },
      }),
    );
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('已提交资源释放'));
    await waitFor(() => expect(refetchMock).toHaveBeenCalled());
    const releaseConfigs = mutationConfigs.filter((config) => config.name === 'ReleaseResourceScope');
    expect(releaseConfigs.length).toBeGreaterThan(0);
    for (const config of releaseConfigs) {
      expect(config.options?.refetchQueries).toEqual([GET_WORKGROUP_SUMMARIES]);
    }
  });
});
