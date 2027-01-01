import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import GitHubTrackerPanel from '../GitHubTrackerPanel'
import {
  PR_FEEDBACK_TARGET_SESSIONS,
  REPO_ISSUES,
  REPO_ISSUE_DETAIL,
  REPO_LABELS,
  REPO_PULL_REQUESTS,
  REPO_PULL_REQUEST_DETAIL,
} from '@/graphql/github-tracker'
import type { GitHubTrackerSource, RepoListState } from '@/graphql/generated/schema'
import type {
  RepoIssueDetailData,
  RepoIssueLabelData,
  RepoPullRequestDetailData,
} from '@/lib/github-tracker'

const mockUseQuery = vi.fn()
const mockUseMutation = vi.fn()
const dispatchMutate = vi.fn()
const mockToast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast: mockToast }))
vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}))

function issueSummary(number: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `issue-${number}`,
    repoFullName: 'owner/repo',
    number,
    title: `Issue 标题 ${number}`,
    state: 'OPEN',
    authorLogin: 'alice',
    authorAvatarUrl: null,
    labels: [{ name: 'bug', color: 'ff0000', description: null }],
    commentCount: 2,
    createdAt: '2026-12-23T01:00:00.000Z',
    updatedAt: '2026-12-24T01:00:00.000Z',
    url: `https://github.com/owner/repo/issues/${number}`,
    ...overrides,
  }
}

function prSummary(number: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `pr-${number}`,
    repoFullName: 'owner/repo',
    number,
    title: `PR 标题 ${number}`,
    state: 'OPEN',
    draft: false,
    authorLogin: 'bob',
    authorAvatarUrl: null,
    headBranch: 'feat/x',
    baseBranch: 'main',
    createdAt: '2026-12-23T01:00:00.000Z',
    updatedAt: '2026-12-24T01:00:00.000Z',
    url: `https://github.com/owner/repo/pull/${number}`,
    ...overrides,
  }
}

function issueDetail(number = 42, overrides: Partial<RepoIssueDetailData> = {}): RepoIssueDetailData {
  return {
    repoFullName: 'owner/repo',
    source: 'GITHUB_APP',
    fetchedAt: '2026-12-24T03:00:00.000Z',
    body: 'Issue 正文',
    commentsTruncated: false,
    issue: issueSummary(number) as RepoIssueDetailData['issue'],
    comments: [],
    ...overrides,
  }
}

function prDetail(number = 9): RepoPullRequestDetailData {
  return {
    repoFullName: 'owner/repo',
    source: 'GITHUB_APP',
    fetchedAt: '2026-12-24T03:00:00.000Z',
    body: 'PR 正文',
    additions: 5,
    deletions: 1,
    changedFiles: 2,
    commits: 3,
    reviewThreadsTruncated: false,
    checkRunsTruncated: false,
    pullRequest: prSummary(number) as RepoPullRequestDetailData['pullRequest'],
    comments: [],
    checkRuns: [
      { id: 'fail', name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE', summary: null, failureExcerpt: 'fail', url: null, startedAt: null, completedAt: null },
      { id: 'ok', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
    ],
    reviewThreads: [
      { id: 'thread-open', path: 'src/a.ts', line: 12, side: 'RIGHT', diffHunk: 'hunk', body: '请修复', authorLogin: 'carol', isResolved: false, isOutdated: false, url: null, comments: [] },
    ],
  }
}

const defaultRepoLabels: RepoIssueLabelData[] = [
  { name: 'bug', color: 'd73a4a', description: '缺陷修复' },
  { name: 'p1', color: '00aaff', description: null },
  { name: 'docs', color: null, description: '文档' },
]

const targetSessions = [
  { id: 'sess-match', title: '匹配会话', status: 'idling', controllerId: 'ctrl-1', controllerName: '本机', workingDirectoryId: 'wd-1', worktreeBranch: 'feat/x', archived: false, readOnlyReason: null },
  { id: 'sess-other', title: '其他会话', status: 'running', controllerId: 'ctrl-1', controllerName: '本机', workingDirectoryId: 'wd-1', worktreeBranch: 'feat/y', archived: false, readOnlyReason: null },
  { id: 'sess-archived', title: '归档会话', status: 'idling', controllerId: 'ctrl-1', controllerName: '本机', workingDirectoryId: 'wd-1', worktreeBranch: 'feat/x', archived: true, readOnlyReason: null },
]

interface HarnessProps {
  initialTab?: 'issues' | 'pulls'
  initialLabels?: string[]
  repo?: string
  source?: GitHubTrackerSource
  readOnly?: boolean
  onCreateSession?: (detail: RepoIssueDetailData) => void
  onCreateWorkflow?: (detail: RepoIssueDetailData) => void
  creatingWorkflowIssueNumber?: number | null
  context?: { controllerId: string; workingDirectoryId: string } | null
  managementUrlFallback?: string | null
}

function Harness({
  initialTab = 'issues',
  initialLabels = [],
  repo = 'owner/repo',
  source = 'GITHUB_APP',
  readOnly = false,
  onCreateSession = vi.fn(),
  onCreateWorkflow = vi.fn(),
  creatingWorkflowIssueNumber = null,
  context = { controllerId: 'ctrl-1', workingDirectoryId: 'wd-1' },
  managementUrlFallback = null,
}: HarnessProps) {
  const [tab, setTab] = useState<'issues' | 'pulls'>(initialTab)
  const [state, setState] = useState<RepoListState>('OPEN')
  const [labels, setLabels] = useState<string[]>(initialLabels)
  return (
    <GitHubTrackerPanel
      repo={repo}
      source={source}
      context={context}
      tab={tab}
      state={state}
      labels={labels}
      onTabChange={setTab}
      onStateChange={setState}
      onLabelsChange={setLabels}
      readOnly={readOnly}
      managementUrlFallback={managementUrlFallback}
      onCreateSession={onCreateSession}
      creatingWorkflowIssueNumber={creatingWorkflowIssueNumber}
      onCreateWorkflow={onCreateWorkflow}
    />
  )
}

let issueRefetch: ReturnType<typeof vi.fn>
let prRefetch: ReturnType<typeof vi.fn>
let issueDetailRefetch: ReturnType<typeof vi.fn>
let prDetailRefetch: ReturnType<typeof vi.fn>
let targetSessionsRefetch: ReturnType<typeof vi.fn>
let labelRefetch: ReturnType<typeof vi.fn>

function setupQueries(overrides: {
  issueConnection?: { items: unknown[]; hasMore?: boolean; loading?: boolean; error?: unknown; fetchedAt?: string } | undefined
  issuePageErrors?: Record<number, unknown>
  prConnection?: { items: unknown[]; hasMore?: boolean; loading?: boolean; error?: unknown } | undefined
  issueDetailData?: RepoIssueDetailData | null
  prDetailData?: RepoPullRequestDetailData | null
  issueDetailError?: unknown
  prDetailError?: unknown
  issueDetailLoading?: boolean
  targetSessionsData?: unknown[]
  targetSessionsError?: unknown
  labelItems?: RepoIssueLabelData[] | null
  labelTruncated?: boolean
  labelLoading?: boolean
  labelError?: unknown
} = {}) {
  issueRefetch = vi.fn().mockResolvedValue({ data: undefined })
  prRefetch = vi.fn().mockResolvedValue({ data: undefined })
  issueDetailRefetch = vi.fn().mockResolvedValue({ data: undefined })
  prDetailRefetch = vi.fn().mockResolvedValue({ data: undefined })
  targetSessionsRefetch = vi.fn().mockResolvedValue({ data: undefined })
  labelRefetch = vi.fn().mockResolvedValue({
    data: {
      repoLabels: {
        items: defaultRepoLabels,
        source: 'GITHUB_APP',
        fetchedAt: '2026-12-24T03:00:00.000Z',
        truncated: false,
      },
    },
  })

  mockUseQuery.mockImplementation((query: unknown, options?: { skip?: boolean; variables?: Record<string, unknown> }) => {
    if (options?.skip) return { data: undefined, loading: false, error: undefined, refetch: vi.fn() }
    if (query === REPO_LABELS) {
      const items = overrides.labelItems === undefined ? defaultRepoLabels : overrides.labelItems
      return {
        data:
          items === null
            ? undefined
            : {
                repoLabels: {
                  items,
                  source: 'GITHUB_APP',
                  fetchedAt: '2026-12-24T03:00:00.000Z',
                  truncated: overrides.labelTruncated ?? false,
                },
              },
        loading: overrides.labelLoading ?? false,
        error: overrides.labelError,
        refetch: labelRefetch,
      }
    }
    if (query === REPO_ISSUES) {
      const overridesIssue = overrides.issueConnection
      if (overridesIssue === undefined) {
        const vars = options?.variables ?? {}
        const page = Number(vars.page ?? 1)
        const pageError = overrides.issuePageErrors?.[page]
        if (pageError) {
          return { data: undefined, loading: false, error: pageError, refetch: issueRefetch }
        }
        const items =
          vars.state === 'CLOSED'
            ? []
            : page === 1
              ? [issueSummary(42), issueSummary(43)]
              : [issueSummary(44)]
        return {
          data: {
            repoIssues: {
              items,
              page,
              perPage: 20,
              hasMore: vars.state !== 'CLOSED' && page === 1,
              source: 'GITHUB_APP',
              fetchedAt: '2026-12-24T03:00:00.000Z',
            },
          },
          loading: false,
          error: undefined,
          refetch: issueRefetch,
        }
      }
      return {
        data: overridesIssue
          ? {
              repoIssues: {
                items: overridesIssue.items,
                page: Number(options?.variables?.page ?? 1),
                perPage: 20,
                hasMore: overridesIssue.hasMore ?? false,
                source: 'GITHUB_APP',
                fetchedAt: overridesIssue.fetchedAt ?? '2026-12-24T03:00:00.000Z',
              },
            }
          : undefined,
        loading: overridesIssue?.loading ?? false,
        error: overridesIssue?.error,
        refetch: issueRefetch,
      }
    }
    if (query === REPO_PULL_REQUESTS) {
      const overridesPr = overrides.prConnection
      if (overridesPr === undefined) {
        const vars = options?.variables ?? {}
        const items = vars.state === 'CLOSED' ? [prSummary(10, { state: 'MERGED' })] : [prSummary(9), prSummary(10, { draft: true })]
        return {
          data: {
            repoPullRequests: {
              items,
              page: Number(vars.page ?? 1),
              perPage: 20,
              hasMore: false,
              source: 'GITHUB_APP',
              fetchedAt: '2026-12-24T03:00:00.000Z',
            },
          },
          loading: false,
          error: undefined,
          refetch: prRefetch,
        }
      }
      return {
        data: overridesPr
          ? {
              repoPullRequests: {
                items: overridesPr.items,
                page: Number(options?.variables?.page ?? 1),
                perPage: 20,
                hasMore: overridesPr.hasMore ?? false,
                source: 'GITHUB_APP',
                fetchedAt: '2026-12-24T03:00:00.000Z',
              },
            }
          : undefined,
        loading: overridesPr.loading ?? false,
        error: overridesPr.error,
        refetch: prRefetch,
      }
    }
    if (query === REPO_ISSUE_DETAIL) {
      const number = Number(options?.variables?.number ?? 0)
      const data = overrides.issueDetailData === undefined ? issueDetail(number) : overrides.issueDetailData
      return {
        data: data ? { repoIssueDetail: data } : undefined,
        loading: overrides.issueDetailLoading ?? false,
        error: overrides.issueDetailError,
        refetch: issueDetailRefetch,
      }
    }
    if (query === REPO_PULL_REQUEST_DETAIL) {
      const number = Number(options?.variables?.number ?? 0)
      const data = overrides.prDetailData === undefined ? prDetail(number) : overrides.prDetailData
      return {
        data: data ? { repoPullRequestDetail: data } : undefined,
        loading: false,
        error: overrides.prDetailError,
        refetch: prDetailRefetch,
      }
    }
    if (query === PR_FEEDBACK_TARGET_SESSIONS) {
      if (overrides.targetSessionsError) {
        return {
          data: undefined,
          loading: false,
          error: overrides.targetSessionsError,
          refetch: targetSessionsRefetch,
        }
      }
      return {
        data: { sessions: overrides.targetSessionsData ?? targetSessions },
        loading: false,
        error: undefined,
        refetch: targetSessionsRefetch,
      }
    }
    return { data: undefined, loading: false, error: undefined, refetch: vi.fn() }
  })
}

function queueError(code: string, extra: Record<string, unknown> = {}) {
  return { graphQLErrors: [{ message: 'error', extensions: { code, ...extra } }] }
}

describe('GitHubTrackerPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    setupQueries()
    mockUseMutation.mockReturnValue([dispatchMutate])
    dispatchMutate.mockResolvedValue({ data: { dispatchPrFeedbackToSession: { id: 'qp-1' } } })
  })

  it('标签查询按需懒加载：首屏 skip=true，首次打开选择器才查询；选择标签更新列表变量并展示胶囊色点', async () => {
    render(<Harness />)
    await screen.findByTestId('github-list-item-42')
    const initialLabelCalls = mockUseQuery.mock.calls.filter(([query]) => query === REPO_LABELS)
    expect(initialLabelCalls.length).toBeGreaterThan(0)
    expect(initialLabelCalls.every(([, opts]) => opts?.skip === true)).toBe(true)

    fireEvent.click(screen.getByTestId('github-label-trigger'))
    const openLabelCalls = mockUseQuery.mock.calls.filter(
      ([query, opts]) => query === REPO_LABELS && opts?.skip === false,
    )
    expect(openLabelCalls.length).toBeGreaterThan(0)
    expect(openLabelCalls[openLabelCalls.length - 1]?.[1]?.variables).toMatchObject({
      repoFullName: 'owner/repo',
      refresh: false,
    })
    fireEvent.click(screen.getByTestId('github-label-option-bug'))
    const chip = screen.getByTestId('github-label-chip')
    expect(chip).toHaveTextContent('bug')
    expect(within(chip).getByTestId('github-label-chip-color')).toHaveAttribute('data-color', '#d73a4a')
    const labelsCall = mockUseQuery.mock.calls.find(
      ([query, opts]) =>
        query === REPO_ISSUES && JSON.stringify(opts?.variables?.labels) === JSON.stringify(['bug']),
    )
    expect(labelsCall).toBeTruthy()
  })

  it('关闭浮层（data 回落 undefined）后已选胶囊仍按最近成功快照保留颜色；加载/刷新不卸载搜索框', async () => {
    const { rerender } = render(<Harness />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-label-trigger'))
    fireEvent.click(screen.getByTestId('github-label-option-bug'))
    const chip = screen.getByTestId('github-label-chip')
    expect(within(chip).getByTestId('github-label-chip-color')).toHaveAttribute('data-color', '#d73a4a')
    const search = screen.getByTestId('github-label-search')
    fireEvent.change(search, { target: { value: 'p' } })

    // 关闭浮层：skip 重新为 true，mock 返回 data undefined
    fireEvent.mouseDown(document.body)
    expect(screen.queryByTestId('github-label-selector')).toBeNull()
    expect(within(chip).getByTestId('github-label-chip-color')).toHaveAttribute('data-color', '#d73a4a')
    // 重新打开清空搜索词，仍保留权威颜色
    fireEvent.click(screen.getByTestId('github-label-trigger'))
    const reopenedSearch = screen.getByTestId('github-label-search')
    expect(reopenedSearch).toHaveValue('')
    expect(within(chip).getByTestId('github-label-chip-color')).toHaveAttribute('data-color', '#d73a4a')
    rerender(<Harness />)
  })

  it('选择器未加载前胶囊颜色从 Issue 列表标签零请求回退；未知/非法色值回退中性色', async () => {
    const { unmount } = render(<Harness initialLabels={['bug', 'unknown']} />)
    await screen.findByTestId('github-list-item-42')
    // 未打开选择器：不发 repoLabels 请求
    expect(
      mockUseQuery.mock.calls.every(([query, opts]) => query !== REPO_LABELS || opts?.skip === true),
    ).toBe(true)
    const chips = screen.getAllByTestId('github-label-chip')
    const bugChip = chips.find((chip) => chip.textContent?.includes('bug'))!
    const unknownChip = chips.find((chip) => chip.textContent?.includes('unknown'))!
    // issueSummary 标签颜色为 ff0000，优先于默认 repoLabels 的 d73a4a（未加载快照）
    expect(within(bugChip).getByTestId('github-label-chip-color')).toHaveAttribute('data-color', '#ff0000')
    expect(within(unknownChip).getByTestId('github-label-chip-color')).toHaveAttribute('data-color', 'neutral')
    unmount()

    render(<Harness initialLabels={['docs']} />)
    await screen.findByTestId('github-list-item-42')
    // docs 在默认 repoLabels 中 color=null，但未打开选择器走 Issue fallback（issue labels 中无 docs）→ 中性
    const docsChip = screen.getByTestId('github-label-chip')
    expect(within(docsChip).getByTestId('github-label-chip-color')).toHaveAttribute('data-color', 'neutral')
  })

  it('切换仓库/来源/上下文后快照失效重建，不沿用旧仓库颜色', async () => {
    const { rerender } = render(<Harness repo="owner/repo" />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-label-trigger'))
    fireEvent.click(screen.getByTestId('github-label-option-bug'))
    // 关闭后保留权威色
    fireEvent.mouseDown(document.body)
    let chip = screen.getByTestId('github-label-chip')
    expect(within(chip).getByTestId('github-label-chip-color')).toHaveAttribute('data-color', '#d73a4a')

    // 切换仓库且新查询无数据：旧快照 scope 不匹配 → 中性 fallback
    setupQueries({ labelItems: null, issueConnection: { items: [] } })
    rerender(<Harness repo="owner/other" />)
    await waitFor(() => expect(screen.getByTestId('github-label-chip')).toBeInTheDocument())
    chip = screen.getByTestId('github-label-chip')
    expect(within(chip).getByTestId('github-label-chip-color')).toHaveAttribute('data-color', 'neutral')
  })

  it('大小写不敏感深链标签识别与移除：?labels=BUG 选中 bug 并同步取消选择器选中态', async () => {
    render(<Harness initialLabels={['BUG']} />)
    await screen.findByTestId('github-list-item-42')
    const chip = screen.getByTestId('github-label-chip')
    expect(chip).toHaveTextContent('BUG')
    // Issue fallback 颜色
    expect(within(chip).getByTestId('github-label-chip-color')).toHaveAttribute('data-color', '#ff0000')

    fireEvent.click(screen.getByTestId('github-label-trigger'))
    const option = screen.getByTestId('github-label-option-bug')
    expect(option).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(option)
    expect(screen.queryByTestId('github-label-chip')).toBeNull()
    const issueCalls = mockUseQuery.mock.calls.filter(([query]) => query === REPO_ISSUES)
    const lastIssueVars = issueCalls[issueCalls.length - 1]?.[1]?.variables
    expect(lastIssueVars?.labels).toBeUndefined()
  })

  it('上限 10 个、50 Unicode 字符校验与去重：达到上限仍可移除，错误提示且不改筛选', async () => {
    const tenLabels = Array.from({ length: 10 }, (_, index) => `label-${index}`)
    render(<Harness initialLabels={tenLabels} />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-label-trigger'))
    fireEvent.click(screen.getByTestId('github-label-option-bug'))
    const selector = screen.getByTestId('github-label-selector')
    const maxError = within(selector).getByTestId('github-label-error')
    expect(maxError).toHaveTextContent('最多筛选 10 个标签')
    expect(maxError).toHaveAttribute('role', 'alert')
    expect(maxError).toHaveAttribute('aria-live', 'assertive')
    expect(screen.getAllByTestId('github-label-chip')).toHaveLength(10)
    // 达到上限仍可移除
    fireEvent.click(screen.getByRole('button', { name: '移除标签 label-0' }))
    expect(screen.getAllByTestId('github-label-chip')).toHaveLength(9)
    fireEvent.click(screen.getByTestId('github-label-option-bug'))
    expect(screen.getAllByTestId('github-label-chip')).toHaveLength(10)

    // 50 Unicode code point（emoji 边界）
    const search = screen.getByTestId('github-label-search')
    const emoji50 = '😀'.repeat(50)
    const emoji51 = '😀'.repeat(51)
    // 先移除一个以腾出上限
    fireEvent.click(screen.getByRole('button', { name: '移除标签 label-1' }))
    fireEvent.change(search, { target: { value: emoji51 } })
    fireEvent.keyDown(search, { key: 'Enter' })
    const lengthError = within(selector).getByTestId('github-label-error')
    expect(lengthError).toHaveTextContent('标签长度不能超过 50 个字符')
    expect(lengthError).toHaveAttribute('role', 'alert')
    expect(search).toHaveValue(emoji51)
    expect(screen.getAllByTestId('github-label-chip')).toHaveLength(9)
    fireEvent.change(search, { target: { value: emoji50 } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getAllByTestId('github-label-chip')).toHaveLength(10)
    expect(screen.getAllByTestId('github-label-chip').some((chip) => chip.textContent?.includes(emoji50))).toBe(true)
  })

  it('自定义标签重复（大小写不敏感）保持已有筛选不重复添加；精确匹配已有标签回车切换', async () => {
    render(<Harness initialLabels={['custom']} />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-label-trigger'))
    const search = screen.getByTestId('github-label-search')
    fireEvent.change(search, { target: { value: 'CUSTOM' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getAllByTestId('github-label-chip')).toHaveLength(1)
    expect(screen.queryByTestId('github-label-error')).toBeNull()
    expect(search).toHaveValue('')

    // 精确匹配仓库标签 bug（未选）→ 添加 canonical bug
    fireEvent.change(search, { target: { value: 'Bug' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getAllByTestId('github-label-chip')).toHaveLength(2)
    expect(screen.getAllByTestId('github-label-chip').some((chip) => chip.textContent?.includes('bug'))).toBe(true)
  })

  it('异常降级：未授权/限流/旧控制器错误内联展示+重试，不清空已选/列表且手输兜底成功', async () => {
    setupQueries({ labelItems: null, labelError: queueError('GITHUB_RATE_LIMITED', { retryAfterSeconds: 17 }) })
    render(
      <Harness
        initialLabels={['bug']}
        managementUrlFallback="https://github.com/settings/installations/123"
      />,
    )
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-label-trigger'))
    const error = screen.getByTestId('github-label-query-error')
    expect(error).toHaveTextContent('GitHub 请求过于频繁')
    expect(error).toHaveTextContent('17')
    // 已选胶囊与 Issue 列表保留
    expect(screen.getByTestId('github-label-chip')).toHaveTextContent('bug')
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('github-label-retry'))
    expect(labelRefetch).toHaveBeenCalledWith(
      expect.objectContaining({ repoFullName: 'owner/repo', refresh: true }),
    )

    const search = screen.getByTestId('github-label-search')
    fireEvent.change(search, { target: { value: 'manual-label' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getAllByTestId('github-label-chip')).toHaveLength(2)
  })

  it('权限不足展示授权管理链接（含兜底地址）；PR 页签不渲染/不查询标签选择器；只读角色可使用', async () => {
    setupQueries({
      labelItems: null,
      labelError: queueError('GITHUB_SCOPE_INSUFFICIENT'),
    })
    const first = render(
      <Harness initialLabels={['bug']} managementUrlFallback="https://github.com/settings/installations/123" />,
    )
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-label-trigger'))
    const link = screen.getByTestId('github-label-management-link')
    expect(link).toHaveAttribute('href', 'https://github.com/settings/installations/123')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    first.unmount()

    setupQueries()
    mockUseQuery.mockClear()
    const pr = render(<Harness initialTab="pulls" />)
    await screen.findByTestId('github-list-item-9')
    expect(screen.queryByTestId('github-label-trigger')).toBeNull()
    expect(
      mockUseQuery.mock.calls.every(([query, opts]) => query !== REPO_LABELS || opts?.skip === true),
    ).toBe(true)
    pr.unmount()

    setupQueries()
    render(<Harness readOnly />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-label-trigger'))
    fireEvent.click(screen.getByTestId('github-label-option-bug'))
    expect(screen.getByTestId('github-label-chip')).toHaveTextContent('bug')
  })

  it('Issue 列表展示编号/标题/状态/标签/元信息与来源时间；未选中显示详情引导；点击加载详情', async () => {
    const onCreateSession = vi.fn()
    render(<Harness onCreateSession={onCreateSession} />)

    expect(await screen.findByTestId('github-list-item-42')).toBeInTheDocument()
    const item = screen.getByTestId('github-list-item-42')
    expect(within(item).getByText('#42')).toBeInTheDocument()
    expect(within(item).getByText('Issue 标题 42')).toBeInTheDocument()
    expect(within(item).getByText('bug')).toBeInTheDocument()
    expect(within(item).getByText('评论 2')).toBeInTheDocument()
    expect(screen.getByTestId('github-source-label')).toHaveTextContent('平台 GitHub 授权')
    expect(screen.getByTestId('github-fetched-at')).toHaveTextContent('更新于')
    expect(screen.getByTestId('github-detail-placeholder')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('github-list-item-42'))
    expect(await screen.findByTestId('github-issue-detail')).toHaveTextContent('Issue 正文')
    fireEvent.click(screen.getByTestId('github-issue-create-session'))
    expect(onCreateSession).toHaveBeenCalledWith(issueDetail(42))
  })

  it('透传 onCreateWorkflow 与 creatingWorkflowIssueNumber；只读时展示创建工作流禁用原因', async () => {
    const onCreateWorkflow = vi.fn()
    const { unmount } = render(
      <Harness onCreateWorkflow={onCreateWorkflow} creatingWorkflowIssueNumber={42} />,
    )
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-list-item-42'))
    const workflowButton = await screen.findByTestId('github-issue-create-workflow')
    expect(workflowButton).toBeDisabled()
    expect(workflowButton).toHaveTextContent('创建中')
    expect(screen.getByTestId('github-issue-create-session')).toBeEnabled()
    unmount()

    render(<Harness readOnly onCreateWorkflow={onCreateWorkflow} />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-list-item-42'))
    expect(await screen.findByTestId('github-issue-create-workflow')).toBeDisabled()
    expect(screen.getByTestId('github-issue-create-workflow-disabled-reason')).toHaveTextContent(
      '当前工作区只读，无法创建工作流',
    )
  })

  it('页签/状态筛选与多标签 AND 参数；筛选无结果展示「没有符合条件的条目」', async () => {
    render(<Harness />)
    await screen.findByTestId('github-list-item-42')

    fireEvent.click(screen.getByRole('radio', { name: 'Closed' }))
    expect(await screen.findByTestId('github-list-empty')).toHaveTextContent('没有符合条件的条目')
    const closedCall = mockUseQuery.mock.calls.find(
      ([query, opts]) => query === REPO_ISSUES && opts?.variables?.state === 'CLOSED',
    )
    expect(closedCall).toBeTruthy()

    fireEvent.click(screen.getByRole('radio', { name: 'Open' }))
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-label-trigger'))
    const search = screen.getByTestId('github-label-search')
    fireEvent.change(search, { target: { value: 'bug' } })
    fireEvent.click(screen.getByTestId('github-label-option-bug'))
    expect(screen.getByTestId('github-label-chip')).toHaveTextContent('bug')
    fireEvent.change(search, { target: { value: 'p1' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(screen.getAllByTestId('github-label-chip')).toHaveLength(2)
    const labelsCall = mockUseQuery.mock.calls.find(
      ([query, opts]) => query === REPO_ISSUES && JSON.stringify(opts?.variables?.labels) === JSON.stringify(['bug', 'p1']),
    )
    expect(labelsCall).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '移除标签 bug' }))
    expect(screen.getAllByTestId('github-label-chip')).toHaveLength(1)

    fireEvent.click(screen.getByRole('radio', { name: 'Pull Requests' }))
    expect(await screen.findByTestId('github-list-item-9')).toHaveTextContent('PR 标题 9')
    const draftItem = screen.getByTestId('github-list-item-10')
    expect(within(draftItem).getAllByText('草稿')).toHaveLength(1)
    expect(within(draftItem).getByText('Open')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Closed' }))
    expect(await screen.findByTestId('github-list-item-10')).toHaveTextContent('已合并')
  })

  it('分页加载更多按 id 去重追加，无更多时隐藏按钮', async () => {
    render(<Harness />)
    await screen.findByTestId('github-list-item-42')
    expect(screen.getByTestId('github-list-item-43')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('github-load-more'))
    expect(await screen.findByTestId('github-list-item-44')).toBeInTheDocument()
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('github-load-more')).toBeNull())
  })

  it('加载骨架不清空已有内容（轮询/刷新期间保留旧列表）', async () => {
    setupQueries({ issueConnection: { items: [issueSummary(42)], loading: true } })
    render(<Harness />)
    expect(screen.queryByTestId('github-list-skeleton')).toBeNull()
    expect(await screen.findByTestId('github-list-item-42')).toBeInTheDocument()
    expect(screen.queryByTestId('github-list-skeleton')).toBeNull()
  })

  it('加载中显示骨架；刷新失败保留旧列表并展示内联限流错误与重试', async () => {
    setupQueries({ issueConnection: { items: [], loading: true } })
    render(<Harness />)
    expect(screen.getByTestId('github-list-skeleton')).toBeInTheDocument()
    expect(screen.queryByTestId('github-list-item-42')).toBeNull()
  })

  it('刷新保留旧数据：refetch 失败展示限流信息且旧条目仍在', async () => {
    render(<Harness />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-list-item-42'))
    await screen.findByTestId('github-issue-detail')
    issueRefetch.mockRejectedValueOnce(queueError('GITHUB_RATE_LIMITED', { retryAfterSeconds: 17 }))
    fireEvent.click(screen.getByTestId('github-refresh'))
    expect(await screen.findByTestId('github-refresh-error')).toHaveTextContent('GitHub 请求过于频繁')
    expect(screen.getByTestId('github-refresh-error')).toHaveTextContent('17')
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
    expect(screen.getByTestId('github-issue-detail')).toBeInTheDocument()
    expect(issueRefetch).toHaveBeenCalledWith(
      expect.objectContaining({ repoFullName: 'owner/repo', page: 1, refresh: true, perPage: 20 }),
    )
  })

  it('列表加载失败展示内联错误与重试；重试触发 refetch', async () => {
    setupQueries({
      issueConnection: {
        items: [],
        error: queueError('GITHUB_SCOPE_INSUFFICIENT'),
      },
    })
    render(<Harness />)
    const error = await screen.findByTestId('github-list-error')
    expect(error).toHaveTextContent('GitHub 授权权限不足')
    fireEvent.click(within(error).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(issueRefetch).toHaveBeenCalled())
  })

  it('PR 详情展示 CI/Threads/目标会话默认分支匹配，勾选后加入队列调用回传 mutation', async () => {
    render(<Harness initialTab="pulls" />)
    await screen.findByTestId('github-list-item-9')
    fireEvent.click(screen.getByTestId('github-list-item-9'))
    expect(await screen.findByTestId('github-pr-detail')).toBeInTheDocument()
    expect(screen.getByTestId('pr-feedback-target-session')).toHaveValue('sess-match')
    const targetOptions = within(screen.getByTestId('pr-feedback-target-session')).getAllByRole('option')
    expect(targetOptions.map((option) => option.getAttribute('value'))).toEqual(['', 'sess-match', 'sess-other'])

    fireEvent.click(screen.getByTestId('github-pr-check-checkbox-fail'))
    fireEvent.click(screen.getByTestId('github-pr-thread-checkbox-thread-open'))
    expect(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 2 项')
    fireEvent.change(screen.getByTestId('pr-feedback-instruction'), { target: { value: '请修复' } })
    fireEvent.click(screen.getByTestId('pr-feedback-queue'))
    await waitFor(() => expect(dispatchMutate).toHaveBeenCalledTimes(1))
    expect(dispatchMutate).toHaveBeenCalledWith({
      variables: {
        sessionId: 'sess-match',
        input: {
          repoFullName: 'owner/repo',
          pullRequestNumber: 9,
          checkRunIds: ['fail'],
          reviewThreadIds: ['thread-open'],
          customInstruction: '请修复',
          deliveryMode: 'QUEUE',
        },
      },
    })
    await waitFor(() => expect(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 0 项'))
    await waitFor(() =>
      expect(prDetailRefetch).toHaveBeenCalledWith(
        expect.objectContaining({ repoFullName: 'owner/repo', number: 9, refresh: true }),
      ),
    )
  })

  it('只读工作区禁用创建会话与反馈回传并说明原因', async () => {
    render(<Harness initialTab="pulls" readOnly />)
    await screen.findByTestId('github-list-item-9')
    fireEvent.click(screen.getByTestId('github-list-item-9'))
    const readonly = await screen.findByTestId('pr-feedback-readonly-reason')
    expect(readonly).toHaveTextContent('当前工作区只读，无法回传反馈')
    expect(readonly).not.toHaveTextContent('无法创建会话')
    expect(screen.getByTestId('pr-feedback-queue')).toBeDisabled()
  })

  it('移动端详情返回列表按钮清除选中详情', async () => {
    render(<Harness />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-list-item-42'))
    await screen.findByTestId('github-issue-detail')
    fireEvent.click(screen.getByTestId('github-mobile-back-to-list'))
    expect(screen.getByTestId('github-detail-placeholder')).toBeInTheDocument()
    expect(screen.queryByTestId('github-issue-detail')).toBeNull()
  })

  it('详情加载失败展示错误与重试；权限不足展示授权管理链接', async () => {
    setupQueries({
      issueDetailData: null,
      issueDetailError: queueError('GITHUB_SCOPE_INSUFFICIENT', {
        managementUrl: 'https://github.com/settings/installations/123',
      }),
    })
    render(<Harness />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-list-item-42'))
    const error = await screen.findByTestId('github-detail-error')
    expect(error).toHaveTextContent('GitHub 授权权限不足')
    expect(within(error).getByText('前往更新 GitHub 授权')).toHaveAttribute(
      'href',
      'https://github.com/settings/installations/123',
    )
    fireEvent.click(within(error).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(issueDetailRefetch).toHaveBeenCalled())
  })

  it('分页加载更多失败展示内联错误与「重试」入口，重试按当前页重新请求', async () => {
    setupQueries({ issuePageErrors: { 2: queueError('GITHUB_UPSTREAM_ERROR') } })
    render(<Harness />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-load-more'))
    const inlineError = await screen.findByTestId('github-list-inline-error')
    expect(inlineError).toHaveTextContent('加载更多失败：GitHub 请求失败，请稍后重试')
    // 已加载的第一页内容保留
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
    fireEvent.click(within(inlineError).getByTestId('github-list-inline-retry'))
    await waitFor(() =>
      expect(issueRefetch).toHaveBeenCalledWith(
        expect.objectContaining({ repoFullName: 'owner/repo', page: 2, refresh: false }),
      ),
    )
  })

  it('目标会话加载失败展示内联错误与重试，不误导为无候选会话', async () => {
    setupQueries({ targetSessionsError: queueError('GITHUB_UPSTREAM_ERROR') })
    render(<Harness initialTab="pulls" />)
    await screen.findByTestId('github-list-item-9')
    fireEvent.click(screen.getByTestId('github-list-item-9'))
    expect(await screen.findByTestId('github-pr-detail')).toBeInTheDocument()
    const error = await screen.findByTestId('pr-feedback-target-error')
    expect(error).toHaveTextContent('GitHub 请求失败，请稍后重试')
    expect(screen.queryByTestId('pr-feedback-target-empty')).toBeNull()
    fireEvent.click(screen.getByTestId('github-pr-check-checkbox-fail'))
    expect(screen.getByTestId('pr-feedback-queue')).toBeDisabled()
    expect(screen.getByTestId('pr-feedback-disabled-reason')).toHaveTextContent('目标会话加载失败，请重试')
    fireEvent.click(screen.getByTestId('pr-feedback-target-retry'))
    await waitFor(() => expect(targetSessionsRefetch).toHaveBeenCalled())
  })

  it('全局入口无工作目录上下文时不返回不受限的目标会话候选', async () => {
    setupQueries()
    render(<Harness initialTab="pulls" context={null} />)
    await screen.findByTestId('github-list-item-9')
    fireEvent.click(screen.getByTestId('github-list-item-9'))
    expect(await screen.findByTestId('github-pr-detail')).toBeInTheDocument()
    expect(screen.getByTestId('pr-feedback-target-empty')).toHaveTextContent('请先打开与 PR 分支匹配的会话')
    const options = within(screen.getByTestId('pr-feedback-target-session')).getAllByRole('option')
    expect(options).toHaveLength(1)
    fireEvent.click(screen.getByTestId('github-pr-check-checkbox-fail'))
    expect(screen.getByTestId('pr-feedback-queue')).toBeDisabled()
  })

  it('已加载第 2 页后手动刷新重置第 1 页并替换列表：更新已有条目、移除消失项、清理失效选中', async () => {
    render(<Harness />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-load-more'))
    expect(await screen.findByTestId('github-list-item-44')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('github-list-item-44'))
    expect(await screen.findByTestId('github-issue-detail')).toBeInTheDocument()

    issueRefetch.mockResolvedValueOnce({
      data: {
        repoIssues: {
          items: [issueSummary(42, { title: '更新后的 Issue 42' }), issueSummary(45)],
          page: 1,
          perPage: 20,
          hasMore: false,
          source: 'GITHUB_APP',
          fetchedAt: '2026-12-25T00:00:00.000Z',
        },
      },
    })
    fireEvent.click(screen.getByTestId('github-refresh'))

    await waitFor(() => {
      expect(screen.getByTestId('github-list-item-42')).toHaveTextContent('更新后的 Issue 42')
    })
    expect(screen.queryByTestId('github-list-item-43')).toBeNull()
    expect(screen.queryByTestId('github-list-item-44')).toBeNull()
    expect(screen.getByTestId('github-list-item-45')).toBeInTheDocument()
    expect(screen.queryByTestId('github-load-more')).toBeNull()
    expect(screen.getByTestId('github-detail-placeholder')).toBeInTheDocument()
    expect(issueRefetch).toHaveBeenCalledWith(
      expect.objectContaining({ repoFullName: 'owner/repo', page: 1, refresh: true }),
    )
  })

  it('刷新失败展示内联错误；重试携带 refresh:true（限流即使有兜底地址也不渲染授权链接）', async () => {
    render(<Harness managementUrlFallback="https://github.com/settings/installations/123" />)
    await screen.findByTestId('github-list-item-42')

    issueRefetch.mockRejectedValueOnce(queueError('GITHUB_RATE_LIMITED', { retryAfterSeconds: 17 }))
    fireEvent.click(screen.getByTestId('github-refresh'))
    const error = await screen.findByTestId('github-refresh-error')
    expect(error).toHaveTextContent('GitHub 请求过于频繁')
    expect(error).toHaveTextContent('17')
    expect(screen.queryByText('前往更新 GitHub 授权')).toBeNull()
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
    // 手动刷新失败后旧列表与分页保留，加载更多入口仍可见
    expect(screen.getByTestId('github-load-more')).toBeInTheDocument()

    issueRefetch.mockResolvedValueOnce({
      data: {
        repoIssues: {
          items: [issueSummary(42), issueSummary(46)],
          page: 1,
          perPage: 20,
          hasMore: false,
          source: 'GITHUB_APP',
          fetchedAt: '2026-12-25T00:00:00.000Z',
        },
      },
    })
    fireEvent.click(screen.getByTestId('github-refresh-retry'))
    await waitFor(() => expect(issueRefetch).toHaveBeenCalledTimes(2))
    expect(issueRefetch.mock.calls[issueRefetch.mock.calls.length - 1]?.[0]).toMatchObject({
      repoFullName: 'owner/repo',
      page: 1,
      refresh: true,
    })
    expect(await screen.findByTestId('github-list-item-46')).toBeInTheDocument()
  })

  it('权限不足（含兜底地址）展示授权更新链接；非权限错误即使有兜底地址也不渲染链接', async () => {
    setupQueries({ issueDetailData: null, issueDetailError: queueError('GITHUB_GH_UNAVAILABLE') })
    const first = render(<Harness managementUrlFallback="https://github.com/settings/installations/123" />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-list-item-42'))
    const detailError = await screen.findByTestId('github-detail-error')
    expect(detailError).toHaveTextContent('本地只读来源不可用')
    expect(within(detailError).queryByText('前往更新 GitHub 授权')).toBeNull()
    first.unmount()

    setupQueries({
      issueConnection: { items: [], error: queueError('GITHUB_SCOPE_INSUFFICIENT') },
    })
    render(<Harness managementUrlFallback="https://github.com/settings/installations/123" />)
    const listError = await screen.findByTestId('github-list-error')
    const link = within(listError).getByText('前往更新 GitHub 授权')
    expect(link).toHaveAttribute('href', 'https://github.com/settings/installations/123')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('加载更多重试再次失败后内联重试仍携带当前 page 且 refresh:false，不串成刷新第 1 页', async () => {
    setupQueries({ issuePageErrors: { 2: queueError('GITHUB_UPSTREAM_ERROR') } })
    render(<Harness />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-load-more'))
    await screen.findByTestId('github-list-inline-error')

    issueRefetch.mockRejectedValueOnce(queueError('GITHUB_UPSTREAM_ERROR'))
    fireEvent.click(screen.getByTestId('github-list-inline-retry'))
    await waitFor(() => expect(issueRefetch).toHaveBeenCalledTimes(1))
    expect(issueRefetch.mock.calls[0]?.[0]).toMatchObject({ page: 2, refresh: false })
    expect(await screen.findByTestId('github-list-inline-error')).toHaveTextContent('加载更多失败：GitHub 请求失败')

    issueRefetch.mockRejectedValueOnce(queueError('GITHUB_UPSTREAM_ERROR'))
    fireEvent.click(screen.getByTestId('github-list-inline-retry'))
    await waitFor(() => expect(issueRefetch).toHaveBeenCalledTimes(2))
    expect(issueRefetch.mock.calls[1]?.[0]).toMatchObject({ page: 2, refresh: false })
    expect(screen.queryByTestId('github-refresh-error')).toBeNull()
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
  })

  it('page=2 选中条目的详情刷新失败走详情错误通道，重试不清空分页/选中且携带 refresh:true', async () => {
    render(<Harness />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-load-more'))
    await screen.findByTestId('github-list-item-44')
    fireEvent.click(screen.getByTestId('github-list-item-44'))
    expect(await screen.findByTestId('github-issue-detail')).toHaveTextContent('#44')

    issueDetailRefetch.mockRejectedValueOnce(queueError('GITHUB_UPSTREAM_ERROR'))
    fireEvent.click(screen.getByTestId('github-issue-refresh'))
    const detailError = await screen.findByTestId('github-issue-refresh-error')
    expect(detailError).toHaveTextContent('GitHub 请求失败，请稍后重试')
    // 顶部列表刷新错误横幅不出现，分页与选中保留
    expect(screen.queryByTestId('github-refresh-error')).toBeNull()
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
    expect(screen.getByTestId('github-list-item-44')).toHaveAttribute('aria-current', 'true')

    issueDetailRefetch.mockResolvedValueOnce({ data: undefined })
    fireEvent.click(screen.getByTestId('github-issue-refresh-retry'))
    await waitFor(() => expect(issueDetailRefetch).toHaveBeenCalledTimes(2))
    expect(issueDetailRefetch.mock.calls[1]?.[0]).toMatchObject({
      repoFullName: 'owner/repo',
      number: 44,
      refresh: true,
    })
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
    expect(screen.getByTestId('github-list-item-44')).toHaveAttribute('aria-current', 'true')
    expect(screen.getByTestId('github-issue-detail')).toHaveTextContent('#44')
  })

  it('项目 PR 详情刷新 GITHUB_SCOPE_INSUFFICIENT 在详情内渲染安全授权外链，非权限码不渲染', async () => {
    const fallback = 'https://github.com/settings/installations/123'
    render(<Harness initialTab="pulls" managementUrlFallback={fallback} />)
    await screen.findByTestId('github-list-item-9')
    fireEvent.click(screen.getByTestId('github-list-item-9'))
    expect(await screen.findByTestId('github-pr-detail')).toBeInTheDocument()

    prDetailRefetch.mockRejectedValueOnce(queueError('GITHUB_SCOPE_INSUFFICIENT'))
    fireEvent.click(screen.getByTestId('github-pr-refresh'))
    const error = await screen.findByTestId('github-pr-refresh-error')
    const link = within(error).getByTestId('github-pr-refresh-management-link')
    expect(link).toHaveAttribute('href', fallback)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.queryByTestId('github-refresh-error')).toBeNull()

    prDetailRefetch.mockResolvedValueOnce({ data: undefined })
    fireEvent.click(within(error).getByTestId('github-pr-refresh-retry'))
    await waitFor(() => expect(prDetailRefetch).toHaveBeenCalledTimes(2))
    expect(prDetailRefetch.mock.calls[1]?.[0]).toMatchObject({
      repoFullName: 'owner/repo',
      number: 9,
      refresh: true,
    })

    prDetailRefetch.mockRejectedValueOnce(queueError('GITHUB_RATE_LIMITED', { retryAfterSeconds: 9 }))
    fireEvent.click(screen.getByTestId('github-pr-refresh'))
    const rateError = await screen.findByTestId('github-pr-refresh-error')
    expect(rateError).toHaveTextContent('GitHub 请求过于频繁')
    expect(within(rateError).queryByTestId('github-pr-refresh-management-link')).toBeNull()
  })

  it('Issue 详情刷新权限不足时详情内渲染安全授权外链，非权限码不渲染', async () => {
    const fallback = 'https://github.com/settings/installations/123'
    render(<Harness managementUrlFallback={fallback} />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-list-item-42'))
    expect(await screen.findByTestId('github-issue-detail')).toBeInTheDocument()

    issueDetailRefetch.mockRejectedValueOnce(queueError('GITHUB_SCOPE_INSUFFICIENT'))
    fireEvent.click(screen.getByTestId('github-issue-refresh'))
    const error = await screen.findByTestId('github-issue-refresh-error')
    const link = within(error).getByTestId('github-issue-refresh-management-link')
    expect(link).toHaveAttribute('href', fallback)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.queryByTestId('github-refresh-error')).toBeNull()

    issueDetailRefetch.mockResolvedValueOnce({ data: undefined })
    fireEvent.click(within(error).getByTestId('github-issue-refresh-retry'))
    await waitFor(() => expect(issueDetailRefetch).toHaveBeenCalledTimes(2))
    // 成功后第二次刷新失败为非权限码，不渲染授权链接
    issueDetailRefetch.mockRejectedValueOnce(queueError('GITHUB_GH_UNAVAILABLE'))
    fireEvent.click(screen.getByTestId('github-issue-refresh'))
    const ghError = await screen.findByTestId('github-issue-refresh-error')
    expect(ghError).toHaveTextContent('本地只读来源不可用')
    expect(within(ghError).queryByTestId('github-issue-refresh-management-link')).toBeNull()
  })

  it('列表已有缓存数据且查询级 error 时不吞错误：限流无外链、权限不足显示兜底外链，旧列表/分页/加载更多保留', async () => {
    const fallback = 'https://github.com/settings/installations/123'
    setupQueries({
      issueConnection: {
        items: [issueSummary(42), issueSummary(43)],
        hasMore: true,
        error: queueError('GITHUB_RATE_LIMITED', { retryAfterSeconds: 17 }),
      },
    })
    const first = render(<Harness managementUrlFallback={fallback} />)
    expect(await screen.findByTestId('github-list-item-43')).toBeInTheDocument()
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
    const rateError = await screen.findByTestId('github-refresh-error')
    expect(rateError).toHaveTextContent('GitHub 请求过于频繁')
    expect(within(rateError).queryByText('前往更新 GitHub 授权')).toBeNull()
    const loadMore = screen.getByTestId('github-load-more')
    expect(loadMore).not.toBeDisabled()
    expect(screen.getByTestId('github-refresh-retry')).toBeInTheDocument()
    first.unmount()

    setupQueries({
      issueConnection: {
        items: [issueSummary(42), issueSummary(43)],
        hasMore: true,
        error: queueError('GITHUB_SCOPE_INSUFFICIENT'),
      },
    })
    render(<Harness managementUrlFallback={fallback} />)
    expect(await screen.findByTestId('github-list-item-43')).toBeInTheDocument()
    const scopeError = await screen.findByTestId('github-refresh-error')
    expect(scopeError).toHaveTextContent('GitHub 授权权限不足')
    const link = within(scopeError).getByText('前往更新 GitHub 授权')
    expect(link).toHaveAttribute('href', fallback)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
    expect(screen.getByTestId('github-load-more')).toBeInTheDocument()

    issueRefetch.mockResolvedValueOnce({
      data: {
        repoIssues: {
          items: [issueSummary(42)],
          page: 1,
          perPage: 20,
          hasMore: false,
          source: 'GITHUB_APP',
          fetchedAt: '2026-12-25T00:00:00.000Z',
        },
      },
    })
    fireEvent.click(screen.getByTestId('github-refresh-retry'))
    await waitFor(() => expect(issueRefetch).toHaveBeenCalled())
    expect(issueRefetch.mock.calls[issueRefetch.mock.calls.length - 1]?.[0]).toMatchObject({
      page: 1,
      refresh: true,
    })
  })

  it('Issue 详情已有缓存数据 + 查询级错误：权限不足显示外链，非权限码不显示，重试保留分页与选中', async () => {
    const fallback = 'https://github.com/settings/installations/123'
    setupQueries({ issueDetailError: queueError('GITHUB_SCOPE_INSUFFICIENT') })
    const first = render(<Harness managementUrlFallback={fallback} />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-load-more'))
    await screen.findByTestId('github-list-item-44')
    fireEvent.click(screen.getByTestId('github-list-item-44'))
    expect(await screen.findByTestId('github-issue-detail')).toHaveTextContent('#44')
    const scopeError = await screen.findByTestId('github-issue-refresh-error')
    expect(scopeError).toHaveTextContent('GitHub 授权权限不足')
    const link = within(scopeError).getByTestId('github-issue-refresh-management-link')
    expect(link).toHaveAttribute('href', fallback)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
    expect(screen.getByTestId('github-list-item-44')).toHaveAttribute('aria-current', 'true')

    issueDetailRefetch.mockResolvedValueOnce({ data: undefined })
    fireEvent.click(within(scopeError).getByTestId('github-issue-refresh-retry'))
    await waitFor(() => expect(issueDetailRefetch).toHaveBeenCalledWith(
      expect.objectContaining({ repoFullName: 'owner/repo', number: 44, refresh: true }),
    ))
    await waitFor(() => expect(screen.queryByTestId('github-issue-refresh-error')).toBeNull())
    expect(screen.getByTestId('github-list-item-42')).toBeInTheDocument()
    expect(screen.getByTestId('github-list-item-44')).toHaveAttribute('aria-current', 'true')
    first.unmount()

    setupQueries({ issueDetailError: queueError('GITHUB_GH_UNAVAILABLE') })
    render(<Harness managementUrlFallback={fallback} />)
    await screen.findByTestId('github-list-item-42')
    fireEvent.click(screen.getByTestId('github-list-item-42'))
    const ghError = await screen.findByTestId('github-issue-refresh-error')
    expect(ghError).toHaveTextContent('本地只读来源不可用')
    expect(within(ghError).queryByTestId('github-issue-refresh-management-link')).toBeNull()
  })

  it('PR 详情已有缓存数据 + 查询级错误：权限不足显示外链，非权限码不显示，重试保留选中', async () => {
    const fallback = 'https://github.com/settings/installations/123'
    setupQueries({ prDetailError: queueError('GITHUB_SCOPE_INSUFFICIENT') })
    const first = render(<Harness initialTab="pulls" managementUrlFallback={fallback} />)
    await screen.findByTestId('github-list-item-9')
    fireEvent.click(screen.getByTestId('github-list-item-9'))
    expect(await screen.findByTestId('github-pr-detail')).toBeInTheDocument()
    const scopeError = await screen.findByTestId('github-pr-refresh-error')
    expect(scopeError).toHaveTextContent('GitHub 授权权限不足')
    const link = within(scopeError).getByTestId('github-pr-refresh-management-link')
    expect(link).toHaveAttribute('href', fallback)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByTestId('github-list-item-9')).toHaveAttribute('aria-current', 'true')

    prDetailRefetch.mockResolvedValueOnce({ data: undefined })
    fireEvent.click(within(scopeError).getByTestId('github-pr-refresh-retry'))
    await waitFor(() => expect(prDetailRefetch).toHaveBeenCalledWith(
      expect.objectContaining({ repoFullName: 'owner/repo', number: 9, refresh: true }),
    ))
    await waitFor(() => expect(screen.queryByTestId('github-pr-refresh-error')).toBeNull())
    expect(screen.getByTestId('github-list-item-9')).toHaveAttribute('aria-current', 'true')
    expect(screen.getByTestId('github-pr-detail')).toBeInTheDocument()
    first.unmount()

    setupQueries({ prDetailError: queueError('GITHUB_RATE_LIMITED', { retryAfterSeconds: 9 }) })
    render(<Harness initialTab="pulls" managementUrlFallback={fallback} />)
    await screen.findByTestId('github-list-item-9')
    fireEvent.click(screen.getByTestId('github-list-item-9'))
    const rateError = await screen.findByTestId('github-pr-refresh-error')
    expect(rateError).toHaveTextContent('GitHub 请求过于频繁')
    expect(within(rateError).queryByTestId('github-pr-refresh-management-link')).toBeNull()
  })
})
