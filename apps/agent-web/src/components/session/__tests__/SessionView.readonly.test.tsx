import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_CONTROLLERS, GET_GITHUB_ACCOUNTS, GET_SESSION, SESSION_PULL_REQUEST } from '../../../graphql/queries';
import { RESUME_SESSION } from '../../../graphql/mutations';
import { REPO_PULL_REQUEST_DETAIL } from '../../../graphql/github-tracker';
import { destroyPreviewStore, getPreviewStore } from '../../../stores/preview';
import type { ControllerData, SessionData, SessionReadOnlyReason } from '../../../graphql/types';

const mockWorkspaceAccess = vi.hoisted(() => ({ readOnly: false }));
vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => ({
    workspace: null,
    tenant: null,
    role: null,
    isAdmin: false,
    isDeveloper: false,
    isGlobal: false,
    isTeamTenant: false,
    readOnly: mockWorkspaceAccess.readOnly,
    tenantId: null,
  }),
}));

const mockUseQuery = vi.fn();
const mockRefetchSession = vi.fn();
const resumeMutationMock = vi.fn();
// 其余 mutation 使用稳定引用：避免 mock 每次渲染新建函数导致 SSE effect 重跑
const stableMutationMock = vi.fn(async () => ({ data: {} }));
// Apollo client 使用稳定引用（真实环境为单例；mock 每次新建会连带 SSE effect 重跑）
const apolloClientMock = { query: vi.fn() };

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  // 仅拦截 resumeSession（「继续」链路），其余 mutation 保持稳定成功函数
  useMutation: (mutation: unknown) => [
    mutation === RESUME_SESSION ? resumeMutationMock : stableMutationMock,
  ],
  useApolloClient: () => apolloClientMock,
}));

vi.mock('../MessageList', () => ({
  default: () => <div data-testid="message-list">历史消息</div>,
}));

vi.mock('../InputBox', () => ({
  default: () => <textarea data-testid="input-box" />,
}));

vi.mock('../ResumeConfirmDialog', () => ({
  default: () => null,
}));

class MockEventSource {
  static instances: MockEventSource[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  url: string;
  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }
}

vi.stubGlobal('EventSource', MockEventSource);

/** 模拟服务端经 SSE 推送的会话状态 */
function emitStatus(status: string) {
  const source = MockEventSource.instances[MockEventSource.instances.length - 1];
  expect(source).toBeDefined();
  act(() => {
    source.onmessage?.({ data: JSON.stringify({ type: 'status', data: { status } }) } as MessageEvent);
  });
}

function makeSession(overrides: Partial<SessionData> = {}): SessionData {
  return {
    id: 'session-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: '本机',
    controllerType: 'local',
    cloudHost: null,
    acpServerType: 'opencode',
    status: 'ended',
    title: '会话一',
    externalSessionId: null,
    cwd: '/home/user/project',
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    readOnlyReason: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    endedAt: '2026-01-01T01:00:00Z',
    ...overrides,
  };
}

function makeController(overrides: Partial<ControllerData> = {}): ControllerData {
  return {
    id: 'ctrl-1',
    name: '本机',
    hostname: 'host-a',
    type: 'local',
    status: 'online',
    keyId: 'key-1',
    version: '1.0.0',
    lastHeartbeatAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    cloudHost: null,
    ...overrides,
  };
}

function mockQueries(session: SessionData, controllers: ControllerData[]) {
  mockUseQuery.mockImplementation((query: unknown) => {
    if (query === GET_SESSION) {
      return { data: { session }, loading: false, refetch: mockRefetchSession };
    }
    if (query === GET_CONTROLLERS) {
      return { data: { controllers }, loading: false };
    }
    return { data: null, loading: false };
  });
}

const READ_ONLY_CASES: Array<{
  reason: SessionReadOnlyReason;
  notice: string;
  cloud?: boolean;
}> = [
  { reason: 'WORKSPACE_MISSING', notice: '工作目录已不存在，会话记录仅供只读回看。' },
  { reason: 'CONTROLLER_MISSING', notice: '控制器已不存在，会话记录仅供只读回看。' },
  { reason: 'CLOUD_HOST_DESTROYED', notice: '云容器已销毁，会话记录仅供只读回看。', cloud: true },
  { reason: 'WORKGROUP_MEMBER_DESTROYED', notice: '角色已销毁，会话记录仅供只读回看。' },
  { reason: 'WORKGROUP_ARCHIVED', notice: '工作组已归档，会话记录仅供只读回看。' },
];

/**
 * 只读提示与输入区收起由本文件既有 T-WEB3/T-WGRW* 用例覆盖；
 * 草稿保留/恢复写后还原由 InputBox 按 `sessionId` 的 localStorage 既有用例覆盖，
 * 本文件聚焦 `readOnlySyncToken` / SSE 边沿驱动的服务端只读态重拉与连接稳定性。
 */
describe('SessionView 只读收敛 readOnlyReason（T-WEB3）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    MockEventSource.instances = [];
    mockRefetchSession.mockReset().mockResolvedValue({ data: null });
    resumeMutationMock.mockReset().mockResolvedValue({ data: { resumeSession: { success: true } } });
    mockWorkspaceAccess.readOnly = false;
    destroyPreviewStore('session-1');
  });

  it.each(READ_ONLY_CASES)(
    'T-WEB3 $reason 展示分文案提示条并隐藏输入框与「继续」',
    ({ reason, notice, cloud }) => {
      mockQueries(
        makeSession({ readOnlyReason: reason }),
        cloud ? [] : [makeController()],
      );

      render(<SessionView sessionId="session-1" />);

      expect(screen.getByTestId('session-readonly-notice')).toHaveTextContent(notice);
      expect(screen.queryByTestId('input-box')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '继续' })).not.toBeInTheDocument();
      expect(screen.getByTestId('message-list')).toBeInTheDocument();
      if (cloud) {
        // 云容器场景回归：旧 testid 保留且含文案（D10）
        expect(screen.getByTestId('cloud-host-readonly-notice')).toHaveTextContent(notice);
      } else {
        expect(screen.queryByTestId('cloud-host-readonly-notice')).not.toBeInTheDocument();
      }
    },
  );

  it('T-WGRW2: WORKGROUP_MEMBER_FAILED 仍只读但放行「继续」，点击后进入继续中', () => {
    mockQueries(
      makeSession({ readOnlyReason: 'WORKGROUP_MEMBER_FAILED', status: 'ended' }),
      [makeController()],
    );

    render(<SessionView sessionId="session-1" />);

    expect(screen.getByTestId('session-readonly-notice')).toHaveTextContent(
      '会话已中断，可点击「继续」恢复。',
    );
    expect(screen.queryByTestId('input-box')).not.toBeInTheDocument();
    const continueButton = screen.getByRole('button', { name: '继续' });
    fireEvent.click(continueButton);
    expect(screen.getByRole('button', { name: '继续中...' })).toBeDisabled();
  });

  it('T-WGRW3: 恢复成功后只读收敛——SSE 进入活跃态后提示消失、输入框出现、「继续」入口消失', async () => {
    mockQueries(
      makeSession({ readOnlyReason: 'WORKGROUP_MEMBER_FAILED', status: 'ended' }),
      [makeController()],
    );

    render(<SessionView sessionId="session-1" />);

    fireEvent.click(screen.getByRole('button', { name: '继续' }));

    // 受理成功即重拉会话（network-only 收敛服务端 readOnlyReason）
    await waitFor(() => expect(mockRefetchSession).toHaveBeenCalledTimes(1));
    // 本地立即放行只读，输入框恢复（会话活跃后可用）
    await waitFor(() => expect(screen.queryByTestId('session-readonly-notice')).not.toBeInTheDocument());
    expect(screen.getByTestId('input-box')).toBeInTheDocument();

    // SSE status 推进到 idling：恢复完成，「继续」入口消失
    emitStatus('idling');

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '继续' })).not.toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: '继续中...' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('session-readonly-notice')).not.toBeInTheDocument();
    expect(screen.getByTestId('input-box')).toBeInTheDocument();
  });

  it('T-WGRW3b: 仅 SSE 状态推进（resume 受理未回执）也会放行只读并重拉会话', async () => {
    // 恢复受理挂起：模拟服务端已把会话推进到 running，但 mutation 回执尚未返回
    resumeMutationMock.mockImplementation(() => new Promise(() => undefined));
    mockQueries(
      makeSession({ readOnlyReason: 'WORKGROUP_MEMBER_FAILED', status: 'ended' }),
      [makeController()],
    );

    render(<SessionView sessionId="session-1" />);
    fireEvent.click(screen.getByRole('button', { name: '继续' }));

    emitStatus('running');

    await waitFor(() => expect(mockRefetchSession).toHaveBeenCalled());
    expect(screen.queryByTestId('session-readonly-notice')).not.toBeInTheDocument();
    expect(screen.getByTestId('input-box')).toBeInTheDocument();
  });

  it('T-WGRW3c: 恢复失败（success=false）展示原因、保持只读且「继续」可重试', async () => {
    resumeMutationMock.mockResolvedValueOnce({
      data: { resumeSession: { success: false, status: null, error: 'CONTROLLER_OFFLINE' } },
    });
    mockQueries(
      makeSession({ readOnlyReason: 'WORKGROUP_MEMBER_FAILED', status: 'ended' }),
      [makeController()],
    );

    render(<SessionView sessionId="session-1" />);
    fireEvent.click(screen.getByRole('button', { name: '继续' }));

    await waitFor(() => expect(resumeMutationMock).toHaveBeenCalledTimes(1));

    expect(screen.getByTestId('session-readonly-notice')).toHaveTextContent(
      '会话已中断，可点击「继续」恢复。',
    );
    expect(screen.queryByTestId('input-box')).not.toBeInTheDocument();
    const retryButton = screen.getByRole('button', { name: '继续' });
    expect(retryButton).toBeEnabled();
    // 失败不触发会话重拉（服务端只读原因未被推翻）
    expect(mockRefetchSession).not.toHaveBeenCalled();
  });

  it('T-WGRW3d: 恢复请求抛错时保持只读且入口可重试', async () => {
    resumeMutationMock.mockRejectedValueOnce(new Error('network down'));
    mockQueries(
      makeSession({ readOnlyReason: 'WORKGROUP_MEMBER_FAILED', status: 'ended' }),
      [makeController()],
    );

    render(<SessionView sessionId="session-1" />);
    fireEvent.click(screen.getByRole('button', { name: '继续' }));

    await waitFor(() => expect(screen.getByRole('button', { name: '继续' })).toBeEnabled());
    expect(screen.getByTestId('session-readonly-notice')).toBeInTheDocument();
    expect(screen.queryByTestId('input-box')).not.toBeInTheDocument();
  });

  it('T-WEB3 运行环境完好的会话不展示只读提示条，输入框与「继续」可用', () => {
    mockQueries(makeSession({ readOnlyReason: null }), [makeController()]);

    render(<SessionView sessionId="session-1" />);

    expect(screen.queryByTestId('session-readonly-notice')).not.toBeInTheDocument();
    expect(screen.queryByTestId('cloud-host-readonly-notice')).not.toBeInTheDocument();
    expect(screen.getByTestId('input-box')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '继续' })).toBeInTheDocument();
  });

  it('T-WGFB-SESS1: readOnlySyncToken 变化触发一次 network 重拉，首次挂载不重复且不重建 EventSource', async () => {
    mockQueries(makeSession({ readOnlyReason: null, status: 'running' }), [makeController()]);

    const { rerender } = render(
      <SessionView sessionId="session-1" readOnlySyncToken="ACTIVE:running:ACTIVE" />,
    );

    // 首次挂载交给 GET_SESSION 的 cache-and-network 首拉
    expect(mockRefetchSession).not.toHaveBeenCalled();
    const initialSourceCount = MockEventSource.instances.length;
    expect(initialSourceCount).toBeGreaterThan(0);

    // 同 props 重渲染不得重建连接（基线）
    rerender(<SessionView sessionId="session-1" readOnlySyncToken="ACTIVE:running:ACTIVE" />);
    expect(MockEventSource.instances).toHaveLength(initialSourceCount);

    rerender(<SessionView sessionId="session-1" readOnlySyncToken="FAILED:ended:ACTIVE" />);

    await waitFor(() => expect(mockRefetchSession).toHaveBeenCalledTimes(1));
    // 仅 token 变化：不得新增任何 SSE 连接（PRD「不重新建立实时连接」）
    expect(MockEventSource.instances).toHaveLength(initialSourceCount);

    // 同一 token 再次渲染不产生重复请求
    rerender(<SessionView sessionId="session-1" readOnlySyncToken="FAILED:ended:ACTIVE" />);
    expect(mockRefetchSession).toHaveBeenCalledTimes(1);
  });

  it('T-WGFB-SESS2: SSE 进入终态与从终态恢复均重拉；工作组 token 下同一 token 边沿去重', async () => {
    mockQueries(makeSession({ readOnlyReason: null, status: 'running' }), [makeController()]);

    const { rerender } = render(
      <SessionView sessionId="session-1" readOnlySyncToken="ACTIVE:running:ACTIVE" />,
    );

    // 建立活跃基线（首次 status 不算边沿）
    emitStatus('running');
    expect(mockRefetchSession).not.toHaveBeenCalled();

    emitStatus('ended');
    await waitFor(() => expect(mockRefetchSession).toHaveBeenCalledTimes(1));

    // 同一 token + 同一终态边沿去重
    emitStatus('ended');
    expect(mockRefetchSession).toHaveBeenCalledTimes(1);

    // 从终态恢复：同样重拉
    emitStatus('idling');
    await waitFor(() => expect(mockRefetchSession).toHaveBeenCalledTimes(2));

    // token 变化（GraphQL 轮询驱动）→ 再次重拉，仍不重建 EventSource
    const sourceCount = MockEventSource.instances.length;
    rerender(<SessionView sessionId="session-1" readOnlySyncToken="ACTIVE:idling:ACTIVE" />);
    await waitFor(() => expect(mockRefetchSession).toHaveBeenCalledTimes(3));
    expect(MockEventSource.instances).toHaveLength(sourceCount);
  });

  it('T-WGFB-SESS2b: 独立会话（无 token）不参与 token 去重，每条终态边沿都重拉', async () => {
    mockQueries(makeSession({ readOnlyReason: null, status: 'running' }), [makeController()]);

    render(<SessionView sessionId="session-1" />);

    emitStatus('running');
    emitStatus('ended');
    await waitFor(() => expect(mockRefetchSession).toHaveBeenCalledTimes(1));
    emitStatus('running');
    await waitFor(() => expect(mockRefetchSession).toHaveBeenCalledTimes(2));
    emitStatus('ended');
    await waitFor(() => expect(mockRefetchSession).toHaveBeenCalledTimes(3));
  });

  it('T-PR-READONLY SessionView → PreviewPane → PrDetailPanel → 反馈选择器透传只读原因与状态', async () => {
    const prDetail = {
      repoFullName: 'owner/repo',
      source: 'GITHUB_APP',
      fetchedAt: '2026-12-24T03:00:00.000Z',
      body: '',
      additions: 0,
      deletions: 0,
      changedFiles: 0,
      commits: 0,
      reviewThreadsTruncated: false,
      checkRunsTruncated: false,
      pullRequest: {
        id: 'pr-1',
        repoFullName: 'owner/repo',
        number: 42,
        title: '会话 PR',
        state: 'OPEN',
        draft: false,
        authorLogin: 'alice',
        authorAvatarUrl: null,
        headBranch: 'feat/x',
        baseBranch: 'main',
        createdAt: '2026-12-23T01:00:00.000Z',
        updatedAt: '2026-12-24T01:00:00.000Z',
        url: 'https://github.com/owner/repo/pull/42',
      },
      comments: [],
      reviewThreads: [],
      checkRuns: [],
    };
    const summary = {
      number: 42,
      url: 'https://github.com/owner/repo/pull/42',
      title: '会话 PR',
      state: 'open',
      draft: false,
      baseBranch: 'main',
      headBranch: 'feat/x',
      source: 'github_app',
    };
    const setup = (session: SessionData, workspaceReadOnly: boolean) => {
      mockWorkspaceAccess.readOnly = workspaceReadOnly;
      mockUseQuery.mockImplementation((query: unknown) => {
        if (query === GET_SESSION) return { data: { session }, loading: false, refetch: mockRefetchSession };
        if (query === GET_CONTROLLERS) return { data: { controllers: [makeController()] }, loading: false };
        if (query === SESSION_PULL_REQUEST) return { data: { sessionPullRequest: summary }, loading: false, refetch: vi.fn() };
        if (query === REPO_PULL_REQUEST_DETAIL) {
          return { data: { repoPullRequestDetail: prDetail }, loading: false, error: undefined, refetch: vi.fn() };
        }
        if (query === GET_GITHUB_ACCOUNTS) return { data: { githubAccounts: [] }, loading: false };
        return { data: null, loading: false };
      });
    };

    getPreviewStore('session-1').openPr();
    setup(makeSession({ readOnlyReason: 'WORKSPACE_MISSING', status: 'running' }), false);
    const first = render(<SessionView sessionId="session-1" />);
    expect(await screen.findByTestId('pr-detail-panel')).toBeInTheDocument();
    expect(screen.getByTestId('pr-feedback-readonly-reason')).toHaveTextContent('工作目录已不存在');
    expect(screen.getByTestId('pr-feedback-queue')).toBeDisabled();
    first.unmount();

    destroyPreviewStore('session-1');
    getPreviewStore('session-1').openPr();
    setup(makeSession({ readOnlyReason: null, status: 'ended' }), false);
    const second = render(<SessionView sessionId="session-1" />);
    expect(await screen.findByTestId('pr-feedback-readonly-reason')).toHaveTextContent('会话已结束');
    expect(screen.getByTestId('pr-feedback-steer')).toBeDisabled();
    second.unmount();

    destroyPreviewStore('session-1');
    getPreviewStore('session-1').openPr();
    setup(makeSession({ readOnlyReason: null, status: 'running' }), true);
    render(<SessionView sessionId="session-1" />);
    expect(await screen.findByTestId('pr-feedback-readonly-reason')).toHaveTextContent('当前工作区只读');
    expect(screen.getByTestId('pr-feedback-queue')).toBeDisabled();
  });

  it('T-PR-FALLBACK SessionView → PreviewPane → PrDetailPanel 注入会话上下文与账号授权兜底；仅权限不足展示外链', async () => {
    const summary = {
      number: 42,
      url: 'https://github.com/owner/repo/pull/42',
      title: '会话 PR',
      state: 'open',
      draft: false,
      baseBranch: 'main',
      headBranch: 'feat/x',
      source: 'github_app',
    };
    const fallback = 'https://github.com/settings/installations/abc';
    const accounts = {
      githubAccounts: [
        {
          id: 'acc-1',
          githubUserId: 1,
          githubLogin: 'octo',
          githubAvatarUrl: null,
          workspaceId: 'ws-1',
          createdAt: '',
          installations: [
            {
              id: 'inst-1',
              installationId: 123,
              managementUrl: fallback,
              repos: [],
            },
          ],
        },
      ],
    };

    const setupWithError = (error: unknown) => {
      mockUseQuery.mockImplementation((query: unknown, options?: { skip?: boolean; variables?: Record<string, unknown> }) => {
        if (options?.skip) return { data: undefined, loading: false, error: undefined, refetch: vi.fn() };
        if (query === GET_SESSION) {
          return {
            data: { session: makeSession({ readOnlyReason: null, status: 'running', controllerId: 'ctrl-1', workingDirectoryId: 'wd-1' }) },
            loading: false,
            refetch: mockRefetchSession,
          };
        }
        if (query === GET_CONTROLLERS) return { data: { controllers: [makeController()] }, loading: false };
        if (query === GET_GITHUB_ACCOUNTS) return { data: accounts, loading: false };
        if (query === SESSION_PULL_REQUEST) return { data: { sessionPullRequest: summary }, loading: false, refetch: vi.fn() };
        if (query === REPO_PULL_REQUEST_DETAIL) {
          return { data: undefined, loading: false, error, refetch: vi.fn() };
        }
        return { data: null, loading: false };
      });
    };

    getPreviewStore('session-1').openPr();
    setupWithError({
      graphQLErrors: [{ message: 'forbidden', extensions: { code: 'GITHUB_SCOPE_INSUFFICIENT' } }],
    });
    const first = render(<SessionView sessionId="session-1" />);
    const error = await screen.findByTestId('pr-detail-error');
    const link = within(error).getByTestId('pr-detail-management-link');
    expect(link).toHaveAttribute('href', fallback);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // SessionView 透传的 controllerId/workingDirectoryId 进入 repoPullRequestDetail 查询上下文
    const detailCall = mockUseQuery.mock.calls.find(([query]) => query === REPO_PULL_REQUEST_DETAIL);
    expect(detailCall?.[1]?.variables).toMatchObject({
      repoFullName: 'owner/repo',
      number: 42,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
    });
    first.unmount();

    destroyPreviewStore('session-1');
    getPreviewStore('session-1').openPr();
    setupWithError({
      graphQLErrors: [{ message: 'rate', extensions: { code: 'GITHUB_RATE_LIMITED', retryAfterSeconds: 5 } }],
    });
    render(<SessionView sessionId="session-1" />);
    const rateError = await screen.findByTestId('pr-detail-error');
    expect(rateError).toHaveTextContent('GitHub 请求过于频繁');
    expect(within(rateError).queryByTestId('pr-detail-management-link')).toBeNull();
  });
});
