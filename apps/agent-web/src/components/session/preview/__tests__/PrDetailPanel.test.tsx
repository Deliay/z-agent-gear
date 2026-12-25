import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import PrDetailPanel from '../PrDetailPanel'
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

let refetchMock: ReturnType<typeof vi.fn>

function setupQuery(options: {
  detail?: RepoPullRequestDetailData | null
  loading?: boolean
  error?: unknown
  networkStatus?: number
} = {}) {
  refetchMock = vi.fn().mockResolvedValue({ data: { sessionPullRequestDetails: options.detail ?? makeDetail() } })
  mockUseQuery.mockImplementation(() => ({
    data:
      options.detail !== undefined
        ? options.detail === null
          ? { sessionPullRequestDetails: null }
          : { sessionPullRequestDetails: options.detail }
        : { sessionPullRequestDetails: makeDetail() },
    loading: options.loading ?? false,
    error: options.error,
    refetch: refetchMock,
    networkStatus: options.networkStatus ?? 7,
  }))
}

function renderPanel(overrides: Partial<React.ComponentProps<typeof PrDetailPanel>> = {}) {
  return render(<PrDetailPanel sessionId="sess-1" pollingIntervalMs={0} {...overrides} />)
}

interface GraphQLErrorLike {
  graphQLErrors: Array<{ message: string; extensions: Record<string, unknown> }>
}

function graphQLError(code: string, extensions: Record<string, unknown> = {}): GraphQLErrorLike {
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

  it('loading && !data 展示骨架；无关联 PR 展示空态并可前往 Git 变更面板', async () => {
    setupQuery({ detail: null, loading: true })
    const { unmount } = renderPanel()
    expect(screen.getByTestId('pr-detail-skeleton')).toBeInTheDocument()
    unmount()

    setupQuery({ detail: null })
    renderPanel()
    expect(screen.getByTestId('pr-detail-empty')).toHaveTextContent('当前会话分支暂无关联 PR')
    fireEvent.click(screen.getByTestId('pr-detail-go-git'))
    expect(getPreviewStore('sess-1').getSnapshot().activeTabId).toBe('tab-git')
  })

  it('有 PR 时渲染详情与固定当前会话的反馈选择器（不展示目标会话选择器），成功回传后清空选择', async () => {
    renderPanel()
    expect(screen.getByTestId('pr-detail-panel')).toBeInTheDocument()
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
    await waitFor(() => expect(refetchMock).toHaveBeenCalled())
  })

  it('loading=true 且已有 data 时后台轮询不卸载内容，保留输入与勾选', () => {
    const { rerender } = renderPanel()
    fireEvent.click(screen.getByTestId('github-pr-check-checkbox-fail'))
    const textarea = screen.getByTestId('pr-feedback-instruction')
    fireEvent.change(textarea, { target: { value: '草稿保留' } })
    textarea.focus()
    expect(textarea).toHaveFocus()

    mockUseQuery.mockImplementation(() => ({
      data: { sessionPullRequestDetails: makeDetail() },
      loading: true,
      error: undefined,
      refetch: refetchMock,
      networkStatus: 7,
    }))
    rerender(<PrDetailPanel sessionId="sess-1" pollingIntervalMs={0} />)
    expect(screen.getByTestId('pr-detail-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('pr-detail-skeleton')).toBeNull()
    expect(screen.getByTestId('pr-feedback-instruction')).toHaveValue('草稿保留')
    expect(screen.getByTestId('pr-feedback-instruction')).toHaveFocus()
    expect(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 1 项')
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

  it('刷新失败保留已渲染详情并展示内联错误；无 data 错误态可重试', async () => {
    setupQuery()
    renderPanel()
    refetchMock.mockRejectedValueOnce({
      graphQLErrors: [{ message: 'rate', extensions: { code: 'GITHUB_RATE_LIMITED', retryAfterSeconds: 5 } }],
    })
    fireEvent.click(screen.getByTestId('pr-detail-refresh'))
    expect(await screen.findByTestId('github-pr-refresh-error')).toHaveTextContent('GitHub 请求过于频繁')
    expect(screen.getByTestId('github-pr-detail')).toBeInTheDocument()

    mockUseQuery.mockImplementation(() => ({
      data: undefined,
      loading: false,
      error: {
        graphQLErrors: [{ message: 'err', extensions: { code: 'GITHUB_PR_NOT_FOUND' } }],
      },
      refetch: refetchMock,
      networkStatus: 7,
    }))
    const { unmount } = renderPanel()
    expect(screen.getByTestId('pr-detail-error')).toHaveTextContent('PR 不存在或不可见')
    unmount()
  })

  it('详情曾成功返回 null 后刷新失败不吞错误：展示错误态与重试，不落到空态', async () => {
    setupQuery({ detail: null, error: graphQLError('GITHUB_RATE_LIMITED', { retryAfterSeconds: 5 }) })
    renderPanel()
    expect(screen.getByTestId('pr-detail-error')).toHaveTextContent('GitHub 请求过于频繁')
    expect(screen.queryByTestId('pr-detail-empty')).toBeNull()
    fireEvent.click(within(screen.getByTestId('pr-detail-error')).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(refetchMock).toHaveBeenCalled())
  })

  it('权限不足错误展示授权更新链接（含兜底），限流/gh 不可用不误显示链接', async () => {
    const fallback = 'https://github.com/settings/installations/123'
    setupQuery({ detail: null, error: graphQLError('GITHUB_SCOPE_INSUFFICIENT') })
    const scope = renderPanel({ managementUrlFallback: fallback })
    const link = await screen.findByTestId('pr-detail-management-link')
    expect(link).toHaveAttribute('href', fallback)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    scope.unmount()

    setupQuery({ detail: null, error: graphQLError('GITHUB_GH_UNAVAILABLE') })
    const gh = renderPanel({ managementUrlFallback: fallback })
    const ghError = await screen.findByTestId('pr-detail-error')
    expect(ghError).toHaveTextContent('本地只读来源不可用')
    expect(within(ghError).queryByTestId('pr-detail-management-link')).toBeNull()
    gh.unmount()

    setupQuery()
    renderPanel({ managementUrlFallback: fallback })
    refetchMock.mockRejectedValueOnce(graphQLError('GITHUB_SCOPE_INSUFFICIENT'))
    fireEvent.click(screen.getByTestId('pr-detail-refresh'))
    const refreshLink = await screen.findByTestId('github-pr-refresh-management-link')
    expect(refreshLink).toHaveAttribute('href', fallback)
    expect(refreshLink).toHaveAttribute('target', '_blank')
    expect(refreshLink).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('低频轮询：页面可见时使用配置间隔，0 表示关闭', () => {
    setupQuery()
    const { unmount } = render(<PrDetailPanel sessionId="sess-1" pollingIntervalMs={0} />)
    const options0 = mockUseQuery.mock.calls[mockUseQuery.mock.calls.length - 1]?.[1] as { pollInterval?: number; variables?: unknown }
    expect(options0.variables).toEqual({ sessionId: 'sess-1' })
    expect(options0.pollInterval).toBe(0)
    unmount()

    setupQuery()
    render(<PrDetailPanel sessionId="sess-1" />)
    const options1 = mockUseQuery.mock.calls[mockUseQuery.mock.calls.length - 1]?.[1] as { pollInterval?: number }
    expect(options1.pollInterval).toBe(30000)
  })
})
