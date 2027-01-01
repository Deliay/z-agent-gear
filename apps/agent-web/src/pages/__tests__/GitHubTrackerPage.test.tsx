import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import GitHubTrackerPage from '../GitHubTrackerPage'
import { GET_GITHUB_ACCOUNTS } from '@/graphql/queries'
import { WORKING_DIRECTORY_GITHUB_REPO } from '@/graphql/github-tracker'
import type { RepoIssueDetailData } from '@/lib/github-tracker'

const mockUseQuery = vi.fn()
const mockToast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }))
const panelProps = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }))
const dialogProps = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }))
const workflowDialogProps = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }))

vi.mock('sonner', () => ({ toast: mockToast }))
vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn()],
}))
vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => ({ readOnly: false }),
}))
vi.mock('@/components/github/GitHubTrackerPanel', () => ({
  default: (props: Record<string, unknown>) => {
    panelProps.current = props
    const onTabChange = props.onTabChange as (tab: 'issues' | 'pulls') => void
    const onStateChange = props.onStateChange as (state: string) => void
    const onLabelsChange = props.onLabelsChange as (labels: string[]) => void
    const onCreateSession = props.onCreateSession as (detail: RepoIssueDetailData) => void
    const onCreateWorkflow = props.onCreateWorkflow as (detail: RepoIssueDetailData) => void
    return (
      <div data-testid="mock-panel">
        <span data-testid="mock-panel-repo">{String(props.repo)}</span>
        <span data-testid="mock-panel-source">{String(props.source)}</span>
        <span data-testid="mock-panel-tab">{String(props.tab)}</span>
        <span data-testid="mock-panel-state">{String(props.state)}</span>
        <span data-testid="mock-panel-labels">{JSON.stringify(props.labels)}</span>
        <span data-testid="mock-panel-context">{JSON.stringify(props.context)}</span>
        <button type="button" onClick={() => onTabChange('pulls')}>mock-tab-pulls</button>
        <button type="button" onClick={() => onStateChange('CLOSED')}>mock-state-closed</button>
        <button type="button" onClick={() => onLabelsChange(['bug'])}>mock-label-bug</button>
        <button
          type="button"
          onClick={() =>
            onCreateSession({
              repoFullName: 'owner/repo',
              source: 'GITHUB_APP',
              fetchedAt: '2026-12-24T03:00:00.000Z',
              body: 'body',
              commentsTruncated: false,
              issue: {
                id: 'issue-42',
                repoFullName: 'owner/repo',
                number: 42,
                title: 'Issue 42',
                state: 'OPEN',
                authorLogin: 'alice',
                authorAvatarUrl: null,
                labels: [],
                commentCount: 0,
                createdAt: '2026-12-23T01:00:00.000Z',
                updatedAt: '2026-12-24T01:00:00.000Z',
                url: 'https://github.com/owner/repo/issues/42',
              },
              comments: [],
            })
          }
        >
          mock-create-session
        </button>
        <span data-testid="mock-panel-creating-workflow">
          {String(props.creatingWorkflowIssueNumber ?? '')}
        </span>
        <button
          type="button"
          onClick={() =>
            onCreateWorkflow({
              repoFullName: 'owner/repo',
              source: 'GITHUB_APP',
              fetchedAt: '2026-12-24T03:00:00.000Z',
              body: 'body',
              commentsTruncated: false,
              issue: {
                id: 'issue-42',
                repoFullName: 'owner/repo',
                number: 42,
                title: 'Issue 42',
                state: 'OPEN',
                authorLogin: 'alice',
                authorAvatarUrl: null,
                labels: [],
                commentCount: 0,
                createdAt: '2026-12-23T01:00:00.000Z',
                updatedAt: '2026-12-24T01:00:00.000Z',
                url: 'https://github.com/owner/repo/issues/42',
              },
              comments: [],
            })
          }
        >
          mock-create-workflow
        </button>
      </div>
    )
  },
}))

vi.mock('@/components/workflow/InstantiateWorkflowDialog', () => ({
  default: (props: Record<string, unknown>) => {
    workflowDialogProps.current = props
    if (!props.open) return null
    return (
      <div data-testid="mock-instantiate-workflow-dialog">
        <span data-testid="mock-workflow-dialog-issue">{JSON.stringify(props.issueContext)}</span>
        <button
          type="button"
          onClick={() => (props.onCreated as (instance: { id: string }) => void)({ id: 'wf-new' })}
        >
          mock-workflow-created-success
        </button>
        <button type="button" onClick={() => (props.onOpenChange as (open: boolean) => void)(false)}>
          mock-workflow-dialog-close
        </button>
      </div>
    )
  },
}))
vi.mock('@/components/github/IssueSessionDialog', () => ({
  default: (props: Record<string, unknown>) => {
    dialogProps.current = props
    if (!props.open) return null
    return (
      <div data-testid="mock-issue-session-dialog">
        <span data-testid="mock-dialog-detail">{JSON.stringify((props.detail as RepoIssueDetailData).issue.number)}</span>
        <button
          type="button"
          onClick={() =>
            (props.onCreated as (payload: Record<string, unknown>) => void)({
              contextAccepted: true,
              code: null,
              error: null,
              queuedPrompt: null,
              session: { id: 'sess-new' },
            })
          }
        >
          mock-created-success
        </button>
        <button
          type="button"
          onClick={() =>
            (props.onCreated as (payload: Record<string, unknown>) => void)({
              contextAccepted: false,
              code: 'GITHUB_ISSUE_CONTEXT_QUEUE_FAILED',
              error: 'enqueue failed',
              queuedPrompt: null,
              session: { id: 'sess-new' },
            })
          }
        >
          mock-created-context-failed
        </button>
        <button type="button" onClick={() => (props.onClose as () => void)()}>mock-dialog-close</button>
      </div>
    )
  },
}))

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location-probe">{`${location.pathname}${location.search}`}</div>
}

function renderPage(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <LocationProbe />
      <Routes>
        <Route path="/github" element={<GitHubTrackerPage />} />
        <Route path="/settings" element={<div data-testid="settings-page" />} />
        <Route path="/sessions/:id" element={<div data-testid="session-page" />} />
        <Route path="/workflows/:id" element={<div data-testid="workflow-instance-page" />} />
      </Routes>
    </MemoryRouter>,
  )
}

const accountsData = {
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
          managementUrl: 'https://github.com/settings/installations/123',
          repos: [
            { id: 'r1', repoId: 1, repoName: 'repo', fullName: 'owner/repo', private: false, permissions: { read: true, write: true } },
            { id: 'r2', repoId: 2, repoName: 'readonly', fullName: 'owner/readonly', private: false, permissions: { read: false, write: false } },
            { id: 'r3', repoId: 3, repoName: 'other', fullName: 'Owner/Other', private: true, permissions: { read: true, write: false } },
          ],
        },
      ],
    },
  ],
}

let accountsRefetch: ReturnType<typeof vi.fn>
let contextRefetch: ReturnType<typeof vi.fn>

function setupQueries(overrides: {
  accounts?: unknown[] | null
  accountsLoading?: boolean
  accountsError?: unknown
  contextRepo?: { repoFullName: string | null; source: 'GITHUB_APP' | 'GH_CLI' | null; canBrowse: boolean; code: string | null } | null
  contextLoading?: boolean
  contextError?: unknown
  requireContext?: boolean
} = {}) {
  accountsRefetch = vi.fn().mockResolvedValue({ data: undefined })
  contextRefetch = vi.fn().mockResolvedValue({ data: undefined })
  mockUseQuery.mockImplementation((query: unknown, options?: { skip?: boolean }) => {
    if (query === GET_GITHUB_ACCOUNTS) {
      return {
        data: overrides.accounts === undefined && !overrides.accountsLoading && !overrides.accountsError
          ? accountsData
          : overrides.accounts !== undefined
            ? { githubAccounts: overrides.accounts }
            : undefined,
        loading: overrides.accountsLoading ?? false,
        error: overrides.accountsError,
        refetch: accountsRefetch,
      }
    }
    if (query === WORKING_DIRECTORY_GITHUB_REPO) {
      if (options?.skip) return { data: undefined, loading: false, error: undefined, refetch: contextRefetch }
      return {
        data: overrides.contextRepo !== undefined
          ? { workingDirectoryGitHubRepo: overrides.contextRepo }
          : {
              workingDirectoryGitHubRepo: {
                repoFullName: 'owner/repo',
                source: 'GITHUB_APP',
                canBrowse: true,
                code: null,
              },
            },
        loading: overrides.contextLoading ?? false,
        error: overrides.contextError,
        refetch: contextRefetch,
      }
    }
    return { data: undefined, loading: false, error: undefined, refetch: vi.fn() }
  })
}

describe('GitHubTrackerPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    panelProps.current = null
    dialogProps.current = null
    workflowDialogProps.current = null
    setupQueries()
  })

  it('深链恢复仓库/页签/状态/标签/工作目录上下文，并只展示可读仓库', async () => {
    renderPage(
      '/github?controllerId=ctrl-1&workingDirectoryId=wd-1&repo=owner/repo&tab=pulls&state=CLOSED&labels=bug,p1',
    )
    expect(await screen.findByTestId('mock-panel')).toBeInTheDocument()
    expect(screen.getByTestId('mock-panel-repo')).toHaveTextContent('owner/repo')
    expect(screen.getByTestId('mock-panel-source')).toHaveTextContent('GITHUB_APP')
    expect(screen.getByTestId('mock-panel-tab')).toHaveTextContent('pulls')
    expect(screen.getByTestId('mock-panel-state')).toHaveTextContent('CLOSED')
    expect(screen.getByTestId('mock-panel-labels')).toHaveTextContent('["bug","p1"]')
    expect(screen.getByTestId('mock-panel-context')).toHaveTextContent('{"controllerId":"ctrl-1","workingDirectoryId":"wd-1"}')
    expect(screen.getByTestId('github-repo-source')).toHaveTextContent('平台 GitHub 授权')

    const repoSelect = screen.getByTestId('github-repo-select')
    const optionValues = Array.from(repoSelect.querySelectorAll('option')).map((option) => option.value)
    expect(optionValues).toEqual(['owner/repo', 'Owner/Other'])
    expect(screen.getByTestId('github-working-directory-context')).toHaveTextContent('已带入当前工作目录上下文')
  })

  it('深链 labels 大小写不敏感去重保留首次、Unicode 长度过滤并兼容逗号格式', async () => {
    const emoji50 = '😀'.repeat(50)
    const emoji51 = '😀'.repeat(51)
    renderPage(
      `/github?repo=owner/repo&labels=BUG,bug,p1,${encodeURIComponent(emoji50)},${encodeURIComponent(emoji51)}`,
    )
    expect(await screen.findByTestId('mock-panel')).toBeInTheDocument()
    expect(screen.getByTestId('mock-panel-labels')).toHaveTextContent(
      JSON.stringify(['BUG', 'p1', emoji50]),
    )
  })

  it('从工作目录入口自动定位上下文仓库（GH_CLI 本地只读来源）并保留上下文参数', async () => {
    setupQueries({
      accounts: [],
      contextRepo: { repoFullName: 'owner/local', source: 'GH_CLI', canBrowse: true, code: null },
    })
    renderPage('/github?controllerId=ctrl-1&workingDirectoryId=wd-1&tab=issues')
    expect(await screen.findByTestId('mock-panel')).toBeInTheDocument()
    expect(screen.getByTestId('mock-panel-repo')).toHaveTextContent('owner/local')
    expect(screen.getByTestId('mock-panel-source')).toHaveTextContent('GH_CLI')
    const repoSelect = screen.getByTestId('github-repo-select')
    expect(repoSelect.textContent).toContain('（本地只读来源）')
    expect(screen.getByTestId('github-repo-source')).toHaveTextContent('本地只读来源')
  })

  it('APP 授权命中上下文仓库时自动选中 App 源；无工作目录上下文全局入口仅展示 App 授权仓库', async () => {
    const { unmount } = renderPage('/github?controllerId=ctrl-1&workingDirectoryId=wd-1')
    await screen.findByTestId('mock-panel')
    expect(screen.getByTestId('mock-panel-repo')).toHaveTextContent('owner/repo')
    expect(screen.getByTestId('mock-panel-source')).toHaveTextContent('GITHUB_APP')
    unmount()

    setupQueries()
    renderPage('/github')
    await screen.findByTestId('mock-panel')
    expect(screen.getByTestId('mock-panel-context')).toHaveTextContent('null')
    expect(screen.getByTestId('mock-panel-repo')).toHaveTextContent('owner/repo')
    const contextCalls = mockUseQuery.mock.calls.filter(([query]) => query === WORKING_DIRECTORY_GITHUB_REPO)
    expect(contextCalls[contextCalls.length - 1]?.[1]?.skip).toBe(true)
  })

  it('上下文仓库不可浏览时展示降级原因且 App 授权仓库仍可浏览', async () => {
    setupQueries({
      contextRepo: { repoFullName: 'owner/local', source: null, canBrowse: false, code: 'GITHUB_GH_UNAVAILABLE' },
    })
    renderPage('/github?controllerId=ctrl-1&workingDirectoryId=wd-1&tab=pulls')
    expect(await screen.findByTestId('mock-panel')).toBeInTheDocument()
    expect(screen.getByTestId('github-context-unavailable')).toHaveTextContent('本地只读来源不可用')
    expect(screen.getByTestId('mock-panel-repo')).toHaveTextContent('owner/repo')
    expect(screen.getByTestId('mock-panel-tab')).toHaveTextContent('pulls')
  })

  it('无任何可浏览仓库时展示空态与设置绑定引导，点击跳转设置', async () => {
    setupQueries({
      accounts: [],
      contextRepo: { repoFullName: null, source: null, canBrowse: false, code: null },
    })
    renderPage('/github?controllerId=ctrl-1&workingDirectoryId=wd-1')
    expect(await screen.findByText('暂无可浏览的 GitHub 仓库')).toBeInTheDocument()
    expect(screen.queryByTestId('mock-panel')).toBeNull()
    fireEvent.click(screen.getByTestId('github-empty-go-settings'))
    expect(await screen.findByTestId('settings-page')).toBeInTheDocument()
  })

  it('显式深链未授权仓库展示统一拒绝文案且不静默替换为其他仓库，可返回可浏览仓库并规范化 URL', async () => {
    renderPage('/github?repo=owner/secret')
    const unauthorized = await screen.findByTestId('github-repo-unauthorized')
    expect(unauthorized).toHaveTextContent('仓库未授权或不存在')
    expect(screen.queryByTestId('mock-panel')).toBeNull()
    expect(screen.getByTestId('location-probe')).toHaveTextContent('repo=owner/secret')

    fireEvent.click(screen.getByTestId('github-repo-unauthorized-clear'))
    expect(await screen.findByTestId('mock-panel')).toBeInTheDocument()
    expect(screen.getByTestId('mock-panel-repo')).toHaveTextContent('owner/repo')
    await waitFor(() => expect(screen.getByTestId('location-probe')).not.toHaveTextContent('repo='))
  })

  it('显式深链指向上下文降级仓库时展示降级原因而非未授权，可切换可浏览仓库', async () => {
    setupQueries({
      contextRepo: { repoFullName: 'owner/local', source: null, canBrowse: false, code: 'GITHUB_GH_UNAVAILABLE' },
    })
    renderPage('/github?controllerId=ctrl-1&workingDirectoryId=wd-1&repo=owner/local')
    const degraded = await screen.findByTestId('github-repo-context-unavailable')
    expect(degraded).toHaveTextContent('当前工作目录仓库暂不可浏览')
    expect(degraded).toHaveTextContent('本地只读来源不可用')
    expect(screen.getByTestId('github-context-unavailable')).toBeInTheDocument()
    expect(screen.queryByTestId('github-repo-unauthorized')).toBeNull()
    expect(screen.queryByTestId('mock-panel')).toBeNull()

    fireEvent.click(screen.getByTestId('github-repo-context-clear'))
    expect(await screen.findByTestId('mock-panel')).toBeInTheDocument()
    expect(screen.getByTestId('mock-panel-repo')).toHaveTextContent('owner/repo')
    await waitFor(() => expect(screen.getByTestId('location-probe')).not.toHaveTextContent('repo='))
    expect(screen.getByTestId('location-probe')).toHaveTextContent('workingDirectoryId=wd-1')
  })

  it('页签/状态/标签/仓库变更同步到 URL 查询参数（保留上下文与历史）', async () => {
    renderPage('/github?controllerId=ctrl-1&workingDirectoryId=wd-1&repo=owner/repo&tab=issues&state=OPEN')
    await screen.findByTestId('mock-panel')
    fireEvent.click(screen.getByText('mock-tab-pulls'))
    await waitFor(() =>
      expect(screen.getByTestId('location-probe')).toHaveTextContent('tab=pulls'),
    )
    expect(screen.getByTestId('location-probe')).toHaveTextContent('controllerId=ctrl-1')
    expect(screen.getByTestId('location-probe')).toHaveTextContent('workingDirectoryId=wd-1')
    expect(screen.getByTestId('location-probe')).toHaveTextContent('repo=owner%2Frepo')

    fireEvent.click(screen.getByText('mock-state-closed'))
    await waitFor(() => expect(screen.getByTestId('location-probe')).toHaveTextContent('state=CLOSED'))
    fireEvent.click(screen.getByText('mock-label-bug'))
    await waitFor(() => expect(screen.getByTestId('location-probe')).toHaveTextContent('labels=bug'))

    fireEvent.change(screen.getByTestId('github-repo-select'), { target: { value: 'Owner/Other' } })
    await waitFor(() => expect(screen.getByTestId('location-probe')).toHaveTextContent('repo=Owner%2FOther'))
    expect(screen.getByTestId('mock-panel-repo')).toHaveTextContent('Owner/Other')
  })

  it('Issue 详情创建会话成功跳转新会话并提示', async () => {
    renderPage('/github?controllerId=ctrl-1&workingDirectoryId=wd-1&repo=owner/repo')
    await screen.findByTestId('mock-panel')
    fireEvent.click(screen.getByText('mock-create-session'))
    expect(await screen.findByTestId('mock-issue-session-dialog')).toBeInTheDocument()
    expect(dialogProps.current?.defaultControllerId).toBe('ctrl-1')
    expect(dialogProps.current?.defaultWorkingDirectoryId).toBe('wd-1')
    expect(dialogProps.current?.fallbackManagementUrl).toBe('https://github.com/settings/installations/123')

    fireEvent.click(screen.getByText('mock-created-success'))
    expect(await screen.findByTestId('session-page')).toBeInTheDocument()
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/sessions/sess-new')
    expect(mockToast.success).toHaveBeenCalledWith('已创建会话并加入 Issue 上下文')
  })

  it('Issue 详情创建工作流：打开弹窗带入 Issue 上下文/页面控制器目录/兜底授权地址，成功后提示并跳转详情页', async () => {
    renderPage('/github?controllerId=ctrl-1&workingDirectoryId=wd-1&repo=owner/repo')
    await screen.findByTestId('mock-panel')
    fireEvent.click(screen.getByText('mock-create-workflow'))
    expect(await screen.findByTestId('mock-instantiate-workflow-dialog')).toBeInTheDocument()
    expect(screen.getByTestId('mock-workflow-dialog-issue')).toHaveTextContent(
      JSON.stringify({ repoFullName: 'owner/repo', issueNumber: 42, title: 'Issue 42' }),
    )
    expect(workflowDialogProps.current?.controllerId).toBe('ctrl-1')
    expect(workflowDialogProps.current?.workingDirectoryId).toBe('wd-1')
    expect(workflowDialogProps.current?.fallbackManagementUrl).toBe(
      'https://github.com/settings/installations/123',
    )
    expect(screen.getByTestId('mock-panel-creating-workflow')).toHaveTextContent('42')

    fireEvent.click(screen.getByText('mock-workflow-created-success'))
    expect(await screen.findByTestId('workflow-instance-page')).toBeInTheDocument()
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/workflows/wf-new')
    expect(mockToast.success).toHaveBeenCalledWith('工作流实例已创建')
    expect(screen.queryByTestId('mock-instantiate-workflow-dialog')).not.toBeInTheDocument()
  })

  it('关闭创建工作流弹窗清空状态，不创建实例', async () => {
    renderPage('/github?controllerId=ctrl-1&workingDirectoryId=wd-1&repo=owner/repo')
    await screen.findByTestId('mock-panel')
    fireEvent.click(screen.getByText('mock-create-workflow'))
    expect(await screen.findByTestId('mock-instantiate-workflow-dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByText('mock-workflow-dialog-close'))
    await waitFor(() =>
      expect(screen.queryByTestId('mock-instantiate-workflow-dialog')).not.toBeInTheDocument(),
    )
    expect(screen.getByTestId('mock-panel-creating-workflow')).toHaveTextContent('')
  })

  it('会话创建成功但上下文入队失败：保留会话并跳转，同时警告提示', async () => {
    renderPage('/github?controllerId=ctrl-1&workingDirectoryId=wd-1&repo=owner/repo')
    await screen.findByTestId('mock-panel')
    fireEvent.click(screen.getByText('mock-create-session'))
    fireEvent.click(await screen.findByText('mock-created-context-failed'))
    expect(await screen.findByTestId('session-page')).toBeInTheDocument()
    expect(screen.getByTestId('location-probe')).toHaveTextContent('/sessions/sess-new')
    expect(mockToast.warning).toHaveBeenCalledWith('会话已创建，但 Issue 上下文未成功加入队列')
  })

  it('加载失败展示内联错误与重试，权限不足时展示管理链接', async () => {
    setupQueries({
      accountsError: {
        graphQLErrors: [
          {
            message: 'forbidden',
            extensions: {
              code: 'GITHUB_SCOPE_INSUFFICIENT',
              managementUrl: 'https://github.com/settings/installations/123',
            },
          },
        ],
      },
    })
    renderPage('/github')
    const banner = await screen.findByTestId('github-page-load-error')
    expect(banner).toHaveTextContent('GitHub 授权权限不足')
    expect(within(banner).getByText('前往更新 GitHub 授权')).toHaveAttribute(
      'href',
      'https://github.com/settings/installations/123',
    )
    fireEvent.click(within(banner).getByRole('button', { name: '重试' }))
    expect(accountsRefetch).toHaveBeenCalled()
  })

  it('加载失败且无仓库时不渲染空态：展示可重试错误态；限流即使有账号兜底地址也不渲染授权链接', async () => {
    setupQueries({
      accounts: accountsData.githubAccounts,
      accountsError: {
        graphQLErrors: [
          {
            message: 'rate',
            extensions: { code: 'GITHUB_RATE_LIMITED', retryAfterSeconds: 17 },
          },
        ],
      },
    })
    renderPage('/github')
    const banner = await screen.findByTestId('github-page-load-error')
    expect(banner).toHaveTextContent('GitHub 请求过于频繁')
    expect(banner).toHaveTextContent('17')
    expect(screen.queryByText('前往更新 GitHub 授权')).toBeNull()
    expect(screen.queryByText('暂无可浏览的 GitHub 仓库')).toBeNull()
    // 已有缓存仓库池时保留页面内容与错误横幅，不阻塞展示
    expect(screen.getByTestId('mock-panel')).toBeInTheDocument()
  })

  it('仓库池为空且加载失败展示错误态（非空态）；GH_UNAVAILABLE/工作目录不存在不渲染授权链接', async () => {
    setupQueries({
      accounts: [],
      accountsError: {
        graphQLErrors: [
          {
            message: 'gh unavailable',
            extensions: { code: 'GITHUB_GH_UNAVAILABLE', managementUrl: 'https://github.com/settings/installations/123' },
          },
        ],
      },
    })
    const first = renderPage('/github')
    expect(await screen.findByTestId('github-page-error-state')).toHaveTextContent('仓库列表加载失败')
    expect(screen.getByTestId('github-page-error-state')).toHaveTextContent('本地只读来源不可用')
    expect(screen.queryByText('暂无可浏览的 GitHub 仓库')).toBeNull()
    expect(screen.queryByText('前往更新 GitHub 授权')).toBeNull()
    fireEvent.click(within(screen.getByTestId('github-page-error-state')).getByRole('button', { name: '重试' }))
    expect(accountsRefetch).toHaveBeenCalled()
    first.unmount()

    setupQueries({
      accounts: [],
      contextRepo: null,
      contextError: new Error('Working directory not found'),
    })
    renderPage('/github?controllerId=ctrl-1&workingDirectoryId=wd-1')
    const contextErrorState = await screen.findByTestId('github-page-error-state')
    expect(contextErrorState).toHaveTextContent('工作目录不存在或不可见')
    expect(screen.queryByText('暂无可浏览的 GitHub 仓库')).toBeNull()
    expect(screen.queryByText('前往更新 GitHub 授权')).toBeNull()
  })

  it('初始加载展示骨架而非空态', () => {
    setupQueries({ accountsLoading: true })
    renderPage('/github')
    expect(screen.getByTestId('github-page-loading')).toBeInTheDocument()
    expect(screen.queryByText('暂无可浏览的 GitHub 仓库')).toBeNull()
  })
})
