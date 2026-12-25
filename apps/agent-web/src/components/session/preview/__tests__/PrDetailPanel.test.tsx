import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import PrDetailPanel from '../PrDetailPanel'
import { SESSION_PULL_REQUEST } from '@/graphql/queries'
import { REPO_PULL_REQUEST_DETAIL } from '@/graphql/github-tracker'
import type { SessionReadOnlyReason } from '@/graphql/types'
import type { RepoPullRequestDetailData } from '@/lib/github-tracker'
import { destroyPreviewStore, getPreviewStore } from '@/stores/preview'

const mockUseQuery = vi.fn()
const mockUseMutation = vi.fn()
const dispatchMutate = vi.fn()
const mockToast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast: mockToast }))
vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}))

function makeDetail(overrides: Partial<RepoPullRequestDetailData> = {}): RepoPullRequestDetailData {
  return {
    repoFullName: 'owner/repo',
    source: 'GITHUB_APP',
    fetchedAt: '2026-12-24T03:00:00.000Z',
    body: 'PR body',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    commits: 1,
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
    checkRuns: [
      { id: 'fail', name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE', summary: null, failureExcerpt: 'fail log', url: null, startedAt: null, completedAt: null },
    ],
    reviewThreads: [
      { id: 'thread-open', path: 'src/a.ts', line: 1, side: 'RIGHT', diffHunk: 'hunk', body: '修复', authorLogin: 'bob', isResolved: false, isOutdated: false, url: null, comments: [] },
    ],
    ...overrides,
  }
}

type SummaryData = NonNullable<import('@/graphql/generated/operations').SessionPullRequestQuery['sessionPullRequest']>

function summaryFromDetail(detail: RepoPullRequestDetailData, overrides: Partial<SummaryData> = {}): SummaryData {
  return {
    number: detail.pullRequest.number,
    url: detail.pullRequest.url,
    title: detail.pullRequest.title,
    state: detail.pullRequest.state === 'MERGED' ? 'merged' : detail.pullRequest.state === 'CLOSED' ? 'closed' : 'open',
    draft: detail.pullRequest.draft,
    baseBranch: detail.pullRequest.baseBranch,
    headBranch: detail.pullRequest.headBranch,
    source: 'github_app',
    ...overrides,
  }
}

interface SetupOptions {
  summary?: SummaryData | null
  summaryLoading?: boolean
  summaryError?: unknown
  detail?: RepoPullRequestDetailData | null
  detailLoading?: boolean
  detailError?: unknown
  error?: unknown
  networkStatus?: number
}

interface QueryState {
  summaryData: { sessionPullRequest: SummaryData | null } | undefined
  summaryLoading: boolean
  summaryError: unknown
  detailData: { repoPullRequestDetail: RepoPullRequestDetailData } | undefined
  detailLoading: boolean
  detailError: unknown
  networkStatus: number
}

let summaryRefetchMock: ReturnType<typeof vi.fn>
let refetchMock: ReturnType<typeof vi.fn>
let queryState: QueryState

function setupQuery(options: SetupOptions = {}) {
  const defaultDetail = makeDetail()
  const baseDetail = options.detail === null ? null : options.detail ?? defaultDetail
  const summary =
    options.summary !== undefined
      ? options.summary
      : baseDetail
        ? summaryFromDetail(baseDetail)
        : null
  const sharedError = options.error
  summaryRefetchMock = vi.fn().mockResolvedValue({ data: { sessionPullRequest: summary } })
  refetchMock = vi.fn().mockResolvedValue({ data: { repoPullRequestDetail: baseDetail ?? defaultDetail } })
  queryState = {
    summaryData: options.summaryLoading ? undefined : { sessionPullRequest: summary },
    summaryLoading: options.summaryLoading ?? false,
    summaryError: options.summaryError ?? sharedError,
    detailData: baseDetail && !options.detailLoading ? { repoPullRequestDetail: baseDetail } : undefined,
    detailLoading: options.detailLoading ?? false,
    detailError: options.detailError ?? options.error,
    networkStatus: options.networkStatus ?? 7,
  }
  mockUseQuery.mockImplementation((query: unknown, queryOptions?: { skip?: boolean; pollInterval?: number }) => {
    if (queryOptions?.skip) {
      return { data: undefined, loading: false, error: undefined, refetch: vi.fn(), networkStatus: 7 }
    }
    if (query === SESSION_PULL_REQUEST) {
      return {
        data: queryState.summaryData,
        loading: queryState.summaryLoading,
        error: queryState.summaryError,
        refetch: summaryRefetchMock,
        networkStatus: queryState.summaryLoading ? 1 : 7,
      }
    }
    if (query === REPO_PULL_REQUEST_DETAIL) {
      return {
        data: queryState.detailData,
        loading: queryState.detailLoading,
        error: queryState.detailError,
        refetch: refetchMock,
        networkStatus: queryState.networkStatus,
      }
    }
    return { data: undefined, loading: false, error: undefined, refetch: vi.fn(), networkStatus: 7 }
  })
}

function renderPanel(overrides: Partial<React.ComponentProps<typeof PrDetailPanel>> = {}) {
  return render(<PrDetailPanel sessionId="sess-1" pollingIntervalMs={0} {...overrides} />)
}

function graphQLError(code: string, extensions: Record<string, unknown> = {}) {
  return { graphQLErrors: [{ message: 'error', extensions: { code, ...extensions } }] }
}

describe('PrDetailPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    destroyPreviewStore('sess-1')
    setupQuery()
    mockUseMutation.mockReturnValue([dispatchMutate])
    dispatchMutate.mockResolvedValue({ data: { dispatchPrFeedbackToSession: { id: 'qp-1' } } })
  })

  it('摘要加载中展示骨架；无关联 PR 展示空态并可前往 Git 变更面板', async () => {
    setupQuery({ summaryLoading: true })
    const { unmount } = renderPanel()
    expect(screen.getByTestId('pr-detail-skeleton')).toBeInTheDocument()
    unmount()

    setupQuery({ summary: null })
    renderPanel()
    expect(screen.getByTestId('pr-detail-empty')).toHaveTextContent('当前会话分支暂无关联 PR')
    fireEvent.click(screen.getByTestId('pr-detail-go-git'))
    expect(getPreviewStore('sess-1').getSnapshot().activeTabId).toBe('tab-git')
  })

  it('详情加载中展示骨架，已有详情时后台轮询不卸载内容，保留输入与勾选', () => {
    setupQuery({ summary: summaryFromDetail(makeDetail()), detailLoading: true })
    const { unmount } = renderPanel()
    expect(screen.getByTestId('pr-detail-skeleton')).toBeInTheDocument()
    unmount()

    setupQuery()
    const { rerender } = renderPanel({ controllerId: 'ctrl-1', workingDirectoryId: 'wd-1' })
    fireEvent.click(screen.getByTestId('github-pr-check-checkbox-fail'))
    const textarea = screen.getByTestId('pr-feedback-instruction')
    fireEvent.change(textarea, { target: { value: '草稿保留' } })
    textarea.focus()
    expect(textarea).toHaveFocus()

    queryState.detailLoading = true
    rerender(<PrDetailPanel sessionId="sess-1" pollingIntervalMs={0} controllerId="ctrl-1" workingDirectoryId="wd-1" />)
    expect(screen.getByTestId('pr-detail-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('pr-detail-skeleton')).toBeNull()
    expect(screen.getByTestId('pr-feedback-instruction')).toHaveValue('草稿保留')
    expect(screen.getByTestId('pr-feedback-instruction')).toHaveFocus()
    expect(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 1 项')
  })

  it('有 PR 时统一查询 repoPullRequestDetail（带会话上下文）并渲染固定当前会话反馈选择器；成功回传后刷新携带 refresh:true', async () => {
    renderPanel({ controllerId: 'ctrl-1', workingDirectoryId: 'wd-1' })
    const detailCall = mockUseQuery.mock.calls.find(([query]) => query === REPO_PULL_REQUEST_DETAIL)
    expect(detailCall?.[1]?.variables).toEqual({
      repoFullName: 'owner/repo',
      number: 42,
      refresh: false,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
    })
    expect(screen.getByTestId('pr-detail-panel')).toHaveTextContent('PR #42')
    expect(screen.getByTestId('pr-detail-panel')).toHaveTextContent('平台 GitHub 授权')
    expect(screen.getByTestId('github-pr-detail')).toHaveTextContent('会话 PR')
    expect(screen.queryByTestId('pr-feedback-target-session')).toBeNull()

    fireEvent.click(screen.getByTestId('github-pr-check-checkbox-fail'))
    fireEvent.click(screen.getByTestId('github-pr-thread-checkbox-thread-open'))
    fireEvent.change(screen.getByTestId('pr-feedback-instruction'), { target: { value: '请一起修复' } })
    expect(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 2 项')
    expect(dispatchMutate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('pr-feedback-steer'))
    await waitFor(() => expect(dispatchMutate).toHaveBeenCalledTimes(1))
    expect(dispatchMutate).toHaveBeenCalledWith({
      variables: {
        sessionId: 'sess-1',
        input: {
          repoFullName: 'owner/repo',
          pullRequestNumber: 42,
          checkRunIds: ['fail'],
          reviewThreadIds: ['thread-open'],
          customInstruction: '请一起修复',
          deliveryMode: 'STEER',
        },
      },
    })
    await waitFor(() => expect(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 0 项'))
    expect(mockToast.success).toHaveBeenCalledWith('已立即纠偏并发送反馈')
    await waitFor(() =>
      expect(refetchMock).toHaveBeenCalledWith({
        repoFullName: 'owner/repo',
        number: 42,
        refresh: true,
        controllerId: 'ctrl-1',
        workingDirectoryId: 'wd-1',
      }),
    )
  })

  it.each<[string, Partial<React.ComponentProps<typeof PrDetailPanel>>, string]>([
    ['ended', { sessionStatus: 'ended' }, '会话已结束'],
    ['WORKSPACE_MISSING', { readOnlyReason: 'WORKSPACE_MISSING' as SessionReadOnlyReason }, '工作目录已不存在'],
    ['CONTROLLER_MISSING', { readOnlyReason: 'CONTROLLER_MISSING' as SessionReadOnlyReason }, '控制器已不存在'],
    ['CLOUD_HOST_DESTROYED', { readOnlyReason: 'CLOUD_HOST_DESTROYED' as SessionReadOnlyReason }, '云容器已销毁'],
    ['WORKGROUP_MEMBER_DESTROYED', { readOnlyReason: 'WORKGROUP_MEMBER_DESTROYED' as SessionReadOnlyReason }, '角色已销毁'],
    ['WORKGROUP_MEMBER_FAILED', { readOnlyReason: 'WORKGROUP_MEMBER_FAILED' as SessionReadOnlyReason }, '会话已中断'],
    ['WORKGROUP_ARCHIVED', { readOnlyReason: 'WORKGROUP_ARCHIVED' as SessionReadOnlyReason }, '工作组已归档'],
    ['workspaceReadOnly', { workspaceReadOnly: true }, '当前工作区只读'],
  ])('只读态 %s 仍允许浏览 PR 详情，展示具体原因并禁用回传', async (_name, props, expected) => {
    renderPanel(props)
    expect(screen.getByTestId('github-pr-detail')).toBeInTheDocument()
    expect(screen.getByTestId('pr-feedback-readonly-reason')).toHaveTextContent(expected)
    fireEvent.click(screen.getByTestId('github-pr-check-checkbox-fail'))
    expect(screen.getByTestId('pr-feedback-queue')).toBeDisabled()
    expect(screen.getByTestId('pr-feedback-steer')).toBeDisabled()
  })

  it('手动刷新失败保留已渲染详情并展示内联错误；后续成功获取新 data 时清除错误', async () => {
    const fallback = 'https://github.com/settings/installations/123'
    setupQuery()
    const { rerender } = renderPanel({ managementUrlFallback: fallback, controllerId: 'ctrl-1', workingDirectoryId: 'wd-1' })
    refetchMock.mockRejectedValueOnce(graphQLError('GITHUB_RATE_LIMITED', { retryAfterSeconds: 5 }))
    fireEvent.click(screen.getByTestId('pr-detail-refresh'))
    const error = await screen.findByTestId('github-pr-refresh-error')
    expect(error).toHaveTextContent('GitHub 请求过于频繁')
    expect(within(error).queryByTestId('github-pr-refresh-management-link')).toBeNull()
    expect(screen.getByTestId('github-pr-detail')).toBeInTheDocument()

    // 后续轮询/后台成功返回新详情（fetchedAt/检查状态变化）后清除本地错误横幅
    queryState.detailData = {
      repoPullRequestDetail: makeDetail({
        fetchedAt: '2026-12-24T04:00:00.000Z',
        checkRuns: [
          { id: 'fail', name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
        ],
      }),
    }
    rerender(<PrDetailPanel sessionId="sess-1" pollingIntervalMs={0} managementUrlFallback={fallback} controllerId="ctrl-1" workingDirectoryId="wd-1" />)
    await waitFor(() => expect(screen.queryByTestId('github-pr-refresh-error')).toBeNull())
    expect(screen.getByTestId('pr-detail-panel')).toBeInTheDocument()
  })

  it('刷新请求携带 refresh:true；权限不足展示授权兜底外链，非权限码不展示链接', async () => {
    const fallback = 'https://github.com/settings/installations/123'
    setupQuery()
    const first = renderPanel({ managementUrlFallback: fallback, controllerId: 'ctrl-1', workingDirectoryId: 'wd-1' })
    refetchMock.mockRejectedValueOnce(graphQLError('GITHUB_SCOPE_INSUFFICIENT'))
    fireEvent.click(screen.getByTestId('pr-detail-refresh'))
    const refreshLink = await screen.findByTestId('github-pr-refresh-management-link')
    expect(refreshLink).toHaveAttribute('href', fallback)
    expect(refreshLink).toHaveAttribute('target', '_blank')
    expect(refreshLink).toHaveAttribute('rel', 'noopener noreferrer')
    expect(refetchMock).toHaveBeenCalledWith({
      repoFullName: 'owner/repo',
      number: 42,
      refresh: true,
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
    })
    first.unmount()

    setupQuery()
    const second = renderPanel({ managementUrlFallback: fallback })
    refetchMock.mockRejectedValueOnce(graphQLError('GITHUB_GH_UNAVAILABLE'))
    fireEvent.click(screen.getByTestId('pr-detail-refresh'))
    const ghError = await screen.findByTestId('github-pr-refresh-error')
    expect(ghError).toHaveTextContent('本地只读来源不可用')
    expect(within(ghError).queryByTestId('github-pr-refresh-management-link')).toBeNull()
    second.unmount()
  })

  it('详情错误态（含 detail=null+error）不落空态，可重试；权限不足展示兜底链接，非权限码不展示', async () => {
    const fallback = 'https://github.com/settings/installations/123'
    setupQuery({ summary: summaryFromDetail(makeDetail()), detail: null, detailError: graphQLError('GITHUB_SCOPE_INSUFFICIENT') })
    const scope = renderPanel({ managementUrlFallback: fallback })
    const error = await screen.findByTestId('pr-detail-error')
    expect(error).toHaveTextContent('GitHub 授权权限不足')
    expect(screen.queryByTestId('pr-detail-empty')).toBeNull()
    const link = within(error).getByTestId('pr-detail-management-link')
    expect(link).toHaveAttribute('href', fallback)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    fireEvent.click(within(error).getByRole('button', { name: '重试' }))
    await waitFor(() =>
      expect(refetchMock).toHaveBeenCalledWith(
        expect.objectContaining({ repoFullName: 'owner/repo', number: 42, refresh: true }),
      ),
    )
    scope.unmount()

    setupQuery({ summary: summaryFromDetail(makeDetail()), detail: null, detailError: graphQLError('GITHUB_GH_UNAVAILABLE') })
    const gh = renderPanel({ managementUrlFallback: fallback })
    const ghError = await screen.findByTestId('pr-detail-error')
    expect(ghError).toHaveTextContent('本地只读来源不可用')
    expect(within(ghError).queryByTestId('pr-detail-management-link')).toBeNull()
    expect(screen.queryByTestId('pr-detail-empty')).toBeNull()
    gh.unmount()

    // 摘要查询失败且无摘要数据：错误态 + 重试摘要查询
    setupQuery({ summary: null, summaryError: graphQLError('GITHUB_RATE_LIMITED', { retryAfterSeconds: 5 }) })
    renderPanel()
    const summaryError = await screen.findByTestId('pr-detail-error')
    expect(summaryError).toHaveTextContent('GitHub 请求过于频繁')
    expect(within(summaryError).queryByTestId('pr-detail-management-link')).toBeNull()
    fireEvent.click(within(summaryError).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(summaryRefetchMock).toHaveBeenCalled())
  })

  it('低频轮询：页面可见时详情查询使用配置间隔，0 表示关闭', () => {
    setupQuery()
    const { unmount } = render(<PrDetailPanel sessionId="sess-1" pollingIntervalMs={0} />)
    const detailCalls0 = mockUseQuery.mock.calls.filter(([query]) => query === REPO_PULL_REQUEST_DETAIL)
    const options0 = detailCalls0[detailCalls0.length - 1]?.[1] as { pollInterval?: number; variables?: unknown }
    expect(options0.variables).toEqual({ repoFullName: 'owner/repo', number: 42, refresh: false })
    expect(options0.pollInterval).toBe(0)
    unmount()

    setupQuery()
    render(<PrDetailPanel sessionId="sess-1" />)
    const detailCalls1 = mockUseQuery.mock.calls.filter(([query]) => query === REPO_PULL_REQUEST_DETAIL)
    const options1 = detailCalls1[detailCalls1.length - 1]?.[1] as { pollInterval?: number }
    expect(options1.pollInterval).toBe(30000)
  })
})
