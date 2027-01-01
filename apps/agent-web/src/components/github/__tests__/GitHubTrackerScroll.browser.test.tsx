import { beforeEach, describe, expect, it, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import GitHubTrackerPage from '@/pages/GitHubTrackerPage'
import { GET_GITHUB_ACCOUNTS } from '@/graphql/queries'
import {
  PR_FEEDBACK_TARGET_SESSIONS,
  REPO_ISSUES,
  REPO_ISSUE_DETAIL,
  REPO_LABELS,
  REPO_PULL_REQUESTS,
  REPO_PULL_REQUEST_DETAIL,
  WORKING_DIRECTORY_GITHUB_REPO,
} from '@/graphql/github-tracker'
import {
  clearAppViewportOverride,
  expectNoDocumentVerticalScroll,
  expectNoHorizontalOverflow,
  renderWithProviders,
  setAppViewportOverride,
  setViewport,
} from '@/test/browser'

const mockUseQuery = vi.fn()
const workspaceAccess = vi.hoisted(() => ({ readOnly: false }))
vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn().mockResolvedValue({ data: {} })],
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
  Toaster: () => null,
}))
vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => ({ readOnly: workspaceAccess.readOnly }),
  resetWorkspaceStore: vi.fn(),
}))

const FETCHED_AT = '2027-01-01T03:00:00.000Z'
const LONG_URL = `https://example.com/${'a'.repeat(160)}`
const LONG_BODY = `# Issue 长正文\n\n${Array.from({ length: 8 }, (_, index) => {
  const section = index + 1
  return `## 段落 ${section}\n\n${'这是用于验证详情纵向滚动的较长正文内容，确保总高度超过当前可视区域。'.repeat(4)}\n\n- 列表项 A\n- 列表项 B\n\n| 列一 | 列二 |\n|---|---|\n| ${'单元格'.repeat(12)} | ${LONG_URL} |`
}).join('\n\n')}`

function issueSummary(number: number, repoFullName = 'owner/repo') {
  return {
    id: `issue-${repoFullName}-${number}`,
    repoFullName,
    number,
    title: `Issue 标题 ${number}`,
    state: 'OPEN',
    authorLogin: 'alice',
    authorAvatarUrl: null,
    labels: [{ name: 'bug', color: 'ff0000', description: null }],
    commentCount: number === 2 ? 0 : 10,
    createdAt: '2026-12-23T01:00:00.000Z',
    updatedAt: '2026-12-24T01:00:00.000Z',
    url: `https://github.com/${repoFullName}/issues/${number}`,
  }
}

function issueDetailFor(number: number, repoFullName = 'owner/repo') {
  const short = number === 2
  return {
    repoFullName,
    source: 'GITHUB_APP',
    fetchedAt: FETCHED_AT,
    body: short ? '短正文' : LONG_BODY,
    commentsTruncated: false,
    issue: issueSummary(number, repoFullName),
    comments: short
      ? []
      : Array.from({ length: 10 }, (_, index) => ({
          id: `c-${number}-${index + 1}`,
          authorLogin: `user${index + 1}`,
          authorAvatarUrl: null,
          body: `评论 ${index + 1}：${'这是一段较长的评论内容，用于把评论区撑高。'.repeat(6)}`,
          createdAt: `2026-12-24T0${Math.min(index, 9)}:00:00.000Z`,
          updatedAt: `2026-12-24T0${Math.min(index, 9)}:00:00.000Z`,
          url: null,
        })),
  }
}

function prSummary(number: number, repoFullName = 'owner/repo') {
  return {
    id: `pr-${repoFullName}-${number}`,
    repoFullName,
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
    url: `https://github.com/${repoFullName}/pull/${number}`,
  }
}

function prDetailFor(number: number, repoFullName = 'owner/repo') {
  return {
    repoFullName,
    source: 'GITHUB_APP',
    fetchedAt: FETCHED_AT,
    body: `# PR 长正文\n\n${Array.from({ length: 6 }, (_, index) => `## 说明 ${index + 1}\n\n${'PR 正文内容用于撑高详情滚动区域，方便验证底部反馈区可达。'.repeat(5)}`).join('\n\n')}`,
    additions: 120,
    deletions: 45,
    changedFiles: 9,
    commits: 12,
    reviewThreadsTruncated: false,
    checkRunsTruncated: false,
    pullRequest: prSummary(number, repoFullName),
    comments: Array.from({ length: 8 }, (_, index) => ({
      id: `pr-c-${number}-${index + 1}`,
      authorLogin: `reviewer${index + 1}`,
      authorAvatarUrl: null,
      body: `PR 评论 ${index + 1}：${'评论内容较长以撑高详情区域，确保反馈选择区位于滚动底部。'.repeat(3)}`,
      createdAt: `2026-12-24T0${Math.min(index, 9)}:00:00.000Z`,
      updatedAt: `2026-12-24T0${Math.min(index, 9)}:00:00.000Z`,
      url: null,
    })),
    checkRuns: [
      { id: 'fail', name: 'unit-tests', status: 'COMPLETED', conclusion: 'FAILURE', summary: 'unit failed', failureExcerpt: 'Error: expected 1 to be 2', url: null, startedAt: null, completedAt: '2026-12-24T02:00:00.000Z' },
      ...Array.from({ length: 7 }, (_, index) => ({
        id: `ok-${index}`,
        name: `lint-${index + 1}`,
        status: 'COMPLETED',
        conclusion: 'SUCCESS',
        summary: null,
        failureExcerpt: null,
        url: null,
        startedAt: null,
        completedAt: '2026-12-24T01:00:00.000Z',
      })),
    ],
    reviewThreads: Array.from({ length: 5 }, (_, index) => ({
      id: `thread-${index + 1}`,
      path: `src/feature-${index + 1}.ts`,
      line: index + 10,
      side: 'RIGHT',
      diffHunk: `@@ -${index + 1} +${index + 1} @@`,
      body: `评审线程 ${index + 1}：${'请修复这里的问题，并补充测试覆盖。'.repeat(3)}`,
      authorLogin: `reviewer${index + 1}`,
      isResolved: index === 4,
      isOutdated: false,
      url: null,
      comments: [],
    })),
  }
}

const defaultAccounts = [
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
          {
            id: 'r1',
            repoId: 1,
            repoName: 'repo',
            fullName: 'owner/repo',
            private: false,
            permissions: { read: true, write: true },
          },
          {
            id: 'r2',
            repoId: 2,
            repoName: 'other',
            fullName: 'owner/other',
            private: false,
            permissions: { read: true, write: true },
          },
        ],
      },
    ],
  },
]

const targetSessions = [
  {
    id: 'sess-match',
    title: '匹配会话',
    status: 'idling',
    controllerId: 'ctrl-1',
    controllerName: '本机',
    workingDirectoryId: 'wd-1',
    worktreeBranch: 'feat/x',
    archived: false,
    readOnlyReason: null,
  },
]

const repoLabels = [
  { name: 'bug', color: 'd73a4a', description: '缺陷修复' },
  { name: 'docs', color: null, description: null },
]

function queueError(code: string, extra: Record<string, unknown> = {}) {
  return { graphQLErrors: [{ message: 'error', extensions: { code, ...extra } }] }
}

interface ScrollQueryState {
  accounts?: unknown[]
  accountsLoading?: boolean
  accountsError?: unknown
  contextRepo?: unknown
  contextLoading?: boolean
  contextError?: unknown
  issuePageErrors?: Record<number, unknown>
  issueRefreshError?: unknown
  issueDetailRefreshError?: unknown
  prDetailRefreshError?: unknown
}

let queryState: ScrollQueryState = {}
let issueListRefetch: ReturnType<typeof vi.fn>
let issueDetailRefetch: ReturnType<typeof vi.fn>
let prDetailRefetch: ReturnType<typeof vi.fn>
let accountsRefetch: ReturnType<typeof vi.fn>
let contextRefetch: ReturnType<typeof vi.fn>

function issueConnection(repoFullName: string, state: string, page: number) {
  let items: ReturnType<typeof issueSummary>[] = []
  if (state !== 'CLOSED') {
    if (repoFullName === 'owner/other') {
      items = page === 1 ? [issueSummary(99, repoFullName)] : []
    } else if (page === 1) {
      items = Array.from({ length: 20 }, (_, index) => issueSummary(index + 1, repoFullName))
    } else if (page === 2) {
      items = Array.from({ length: 20 }, (_, index) => issueSummary(index + 21, repoFullName))
    }
  }
  return {
    items,
    page,
    perPage: 20,
    hasMore: (repoFullName === 'owner/other' ? page === 1 : page === 1),
    source: 'GITHUB_APP',
    fetchedAt: FETCHED_AT,
  }
}

function prConnection(repoFullName: string, state: string, page: number) {
  let items: ReturnType<typeof prSummary>[] = []
  if (state !== 'CLOSED') {
    if (repoFullName === 'owner/other') {
      items = page === 1 ? [prSummary(199, repoFullName)] : []
    } else if (page === 1) {
      items = Array.from({ length: 20 }, (_, index) => prSummary(index + 9, repoFullName))
    }
  }
  return {
    items,
    page,
    perPage: 20,
    hasMore: false,
    source: 'GITHUB_APP',
    fetchedAt: FETCHED_AT,
  }
}

function installQueries() {
  accountsRefetch = vi.fn().mockResolvedValue({ data: undefined })
  contextRefetch = vi.fn().mockResolvedValue({ data: undefined })
  issueListRefetch = vi.fn(async (variables: Record<string, unknown> = {}) => {
    if (variables.refresh && queryState.issueRefreshError) {
      return { data: undefined, error: queryState.issueRefreshError }
    }
    const page = Number(variables.page ?? 1)
    const pageError = queryState.issuePageErrors?.[page]
    if (pageError) return { data: undefined, error: pageError }
    return {
      data: {
        repoIssues: issueConnection(
          String(variables.repoFullName ?? 'owner/repo'),
          String(variables.state ?? 'OPEN'),
          page,
        ),
      },
    }
  })
  issueDetailRefetch = vi.fn(async (variables: Record<string, unknown> = {}) => {
    if (queryState.issueDetailRefreshError) {
      return { data: undefined, error: queryState.issueDetailRefreshError }
    }
    return {
      data: {
        repoIssueDetail: issueDetailFor(
          Number(variables.number ?? 1),
          String(variables.repoFullName ?? 'owner/repo'),
        ),
      },
    }
  })
  prDetailRefetch = vi.fn(async (variables: Record<string, unknown> = {}) => {
    if (queryState.prDetailRefreshError) {
      return { data: undefined, error: queryState.prDetailRefreshError }
    }
    return {
      data: {
        repoPullRequestDetail: prDetailFor(
          Number(variables.number ?? 9),
          String(variables.repoFullName ?? 'owner/repo'),
        ),
      },
    }
  })

  mockUseQuery.mockImplementation(
    (query: unknown, options?: { skip?: boolean; variables?: Record<string, unknown> }) => {
      if (options?.skip) return { data: undefined, loading: false, error: undefined, refetch: vi.fn() }
      if (query === GET_GITHUB_ACCOUNTS) {
        return {
          data: queryState.accountsLoading
            ? undefined
            : { githubAccounts: queryState.accounts ?? defaultAccounts },
          loading: queryState.accountsLoading ?? false,
          error: queryState.accountsError,
          refetch: accountsRefetch,
        }
      }
      if (query === WORKING_DIRECTORY_GITHUB_REPO) {
        if (queryState.contextError) {
          return {
            data: undefined,
            loading: false,
            error: queryState.contextError,
            refetch: contextRefetch,
          }
        }
        return {
          data: queryState.contextRepo
            ? { workingDirectoryGitHubRepo: queryState.contextRepo }
            : undefined,
          loading: queryState.contextLoading ?? false,
          error: undefined,
          refetch: contextRefetch,
        }
      }
      if (query === REPO_ISSUES) {
        const variables = options?.variables ?? {}
        const page = Number(variables.page ?? 1)
        const repoFullName = String(variables.repoFullName ?? 'owner/repo')
        const state = String(variables.state ?? 'OPEN')
        const pageError = queryState.issuePageErrors?.[page]
        if (pageError) {
          return { data: undefined, loading: false, error: pageError, refetch: issueListRefetch }
        }
        return {
          data: { repoIssues: issueConnection(repoFullName, state, page) },
          loading: false,
          error: undefined,
          refetch: issueListRefetch,
        }
      }
      if (query === REPO_PULL_REQUESTS) {
        const variables = options?.variables ?? {}
        const page = Number(variables.page ?? 1)
        const repoFullName = String(variables.repoFullName ?? 'owner/repo')
        const state = String(variables.state ?? 'OPEN')
        return {
          data: { repoPullRequests: prConnection(repoFullName, state, page) },
          loading: false,
          error: undefined,
          refetch: vi.fn().mockResolvedValue({ data: undefined }),
        }
      }
      if (query === REPO_ISSUE_DETAIL) {
        const variables = options?.variables ?? {}
        const number = Number(variables.number ?? 1)
        const repoFullName = String(variables.repoFullName ?? 'owner/repo')
        return {
          data: { repoIssueDetail: issueDetailFor(number, repoFullName) },
          loading: false,
          error: undefined,
          refetch: issueDetailRefetch,
        }
      }
      if (query === REPO_PULL_REQUEST_DETAIL) {
        const variables = options?.variables ?? {}
        const number = Number(variables.number ?? 9)
        const repoFullName = String(variables.repoFullName ?? 'owner/repo')
        return {
          data: { repoPullRequestDetail: prDetailFor(number, repoFullName) },
          loading: false,
          error: undefined,
          refetch: prDetailRefetch,
        }
      }
      if (query === PR_FEEDBACK_TARGET_SESSIONS) {
        return {
          data: { sessions: targetSessions },
          loading: false,
          error: undefined,
          refetch: vi.fn().mockResolvedValue({ data: { sessions: targetSessions } }),
        }
      }
      if (query === REPO_LABELS) {
        return {
          data: {
            repoLabels: { items: repoLabels, source: 'GITHUB_APP', fetchedAt: FETCHED_AT, truncated: false },
          },
          loading: false,
          error: undefined,
          refetch: vi.fn().mockResolvedValue({ data: undefined }),
        }
      }
      return { data: undefined, loading: false, error: undefined, refetch: vi.fn() }
    },
  )
}

function BoundedTrackerPage() {
  return (
    <div className="flex h-app-viewport min-h-0 min-w-0 flex-col" data-testid="bounded-app-frame">
      <GitHubTrackerPage />
    </div>
  )
}

function withinPane(element: Element, pane: Element, tolerance = 1): boolean {
  const rect = element.getBoundingClientRect()
  const paneRect = pane.getBoundingClientRect()
  return (
    rect.top >= paneRect.top - tolerance &&
    rect.bottom <= paneRect.bottom + tolerance &&
    rect.left >= paneRect.left - tolerance &&
    rect.right <= paneRect.right + tolerance
  )
}

function pageHeader(): HTMLElement {
  return document.querySelector('[data-testid="github-tracker-page"] > header') as HTMLElement
}

function scrollableAncestor(element: Element): HTMLElement | null {
  let current = element.parentElement
  while (current) {
    if (current.classList.contains('overflow-y-auto')) return current
    current = current.parentElement
  }
  return null
}

function lastCommentElement(): HTMLElement | null {
  const comments = document.querySelectorAll('[data-testid="github-issue-comment"]')
  return (comments[comments.length - 1] as HTMLElement | undefined) ?? null
}

describe('GitHubTrackerScroll（browser · 真实布局滚动与位置语义）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    queryState = {}
    workspaceAccess.readOnly = false
    installQueries()
  })

  it('T-GITS-B1 桌面端长 Issue 详情可独立滚动到底部，固定工具条与短内容/占位不出现多余滚动', async () => {
    await setViewport('DESKTOP')
    const screen = await renderWithProviders(<BoundedTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    const detailPane = screen.getByTestId('github-detail-pane').element() as HTMLElement

    await expect.element(screen.getByTestId('github-detail-placeholder')).toBeVisible()
    expect(detailPane.scrollHeight).toBeLessThanOrEqual(detailPane.clientHeight + 1)

    await screen.getByTestId('github-list-item-2').click()
    await expect.element(screen.getByTestId('github-issue-title')).toHaveTextContent('Issue 标题 2')
    await expect
      .poll(() => (screen.getByTestId('github-detail-pane').element() as HTMLElement).scrollHeight)
      .toBeLessThanOrEqual((screen.getByTestId('github-detail-pane').element() as HTMLElement).clientHeight + 1)

    await screen.getByTestId('github-list-item-1').click()
    await expect.element(screen.getByTestId('github-issue-title')).toHaveTextContent('Issue 标题 1')
    await expect
      .poll(() => (screen.getByTestId('github-detail-pane').element() as HTMLElement).scrollHeight)
      .toBeGreaterThan((screen.getByTestId('github-detail-pane').element() as HTMLElement).clientHeight)

    await expect
      .poll(() => document.querySelectorAll('[data-testid="github-issue-comment"]').length)
      .toBeGreaterThan(0)
    detailPane.scrollTop = detailPane.scrollHeight
    await expect.poll(() => detailPane.scrollTop).toBeGreaterThan(0)
    const lastComment = lastCommentElement()
    expect(lastComment).not.toBeNull()
    await expect.poll(() => withinPane(lastComment as HTMLElement, detailPane)).toBe(true)

    const header = pageHeader()
    expect(header.scrollHeight).toBeLessThanOrEqual(header.clientHeight + 1)
    const headerRect = header.getBoundingClientRect()
    expect(headerRect.top).toBeGreaterThanOrEqual(-1)
    expect(headerRect.bottom).toBeLessThanOrEqual(window.innerHeight + 1)
    const refreshButton = screen.getByTestId('github-refresh').element() as HTMLElement
    const refreshRect = refreshButton.getBoundingClientRect()
    const detailRect = detailPane.getBoundingClientRect()
    expect(refreshRect.bottom).toBeLessThanOrEqual(detailRect.top + 1)
    expect(refreshRect.top).toBeGreaterThanOrEqual(-1)

    expectNoDocumentVerticalScroll()
    expectNoHorizontalOverflow(document.documentElement)
    expectNoHorizontalOverflow(detailPane)
  })

  it('T-GITS-B2 桌面端长 PR 详情可滚动到 Checks/Threads 与底部反馈区，滚动详情不影响列表', async () => {
    await setViewport('DESKTOP')
    const screen = await renderWithProviders(<BoundedTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo&controllerId=ctrl-1&workingDirectoryId=wd-1'],
    })
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    await screen.getByRole('radio', { name: 'Pull Requests' }).click()
    await expect.element(screen.getByTestId('github-list-item-9')).toBeVisible()
    await screen.getByTestId('github-list-item-9').click()
    await expect.element(screen.getByTestId('github-pr-detail')).toBeVisible()

    const listPane = screen.getByTestId('github-list-pane').element() as HTMLElement
    const detailPane = screen.getByTestId('github-detail-pane').element() as HTMLElement
    expect(listPane.scrollHeight).toBeGreaterThan(listPane.clientHeight)
    await expect.poll(() => detailPane.scrollHeight).toBeGreaterThan(detailPane.clientHeight)

    listPane.scrollTop = 80
    await expect.poll(() => listPane.scrollTop).toBe(80)

    const checkBox = screen.getByTestId('github-pr-check-checkbox-fail').element() as HTMLElement
    checkBox.scrollIntoView({ block: 'center' })
    await expect.poll(() => withinPane(checkBox, detailPane)).toBe(true)
    await screen.getByTestId('github-pr-check-checkbox-fail').click()
    await expect.element(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 1 项')

    const threadBox = screen.getByTestId('github-pr-thread-checkbox-thread-1').element() as HTMLElement
    threadBox.scrollIntoView({ block: 'center' })
    await expect.poll(() => withinPane(threadBox, detailPane)).toBe(true)
    await screen.getByTestId('github-pr-thread-checkbox-thread-1').click()
    await expect.element(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 2 项')

    detailPane.scrollTop = detailPane.scrollHeight
    await expect.poll(() => detailPane.scrollTop).toBeGreaterThan(0)
    const feedbackSlot = screen.getByTestId('github-pr-feedback-slot').element() as HTMLElement
    const queueButton = screen.getByTestId('pr-feedback-queue').element() as HTMLButtonElement
    const steerButton = screen.getByTestId('pr-feedback-steer').element() as HTMLButtonElement
    await expect.poll(() => withinPane(feedbackSlot, detailPane)).toBe(true)
    await expect.poll(() => withinPane(queueButton, detailPane)).toBe(true)
    await expect.poll(() => withinPane(steerButton, detailPane)).toBe(true)
    expect(queueButton.disabled).toBe(false)
    expect(steerButton.disabled).toBe(false)

    expect(listPane.scrollTop).toBe(80)
    expectNoDocumentVerticalScroll()
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('T-GITS-B3 桌面端长列表可滚动到加载更多，失败展示内联错误/重试且保留内容与详情位置', async () => {
    await setViewport('DESKTOP')
    queryState.issuePageErrors = { 2: queueError('GITHUB_UPSTREAM_ERROR') }
    const screen = await renderWithProviders(<BoundedTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    const listPane = screen.getByTestId('github-list-pane').element() as HTMLElement
    expect(listPane.scrollHeight).toBeGreaterThan(listPane.clientHeight)

    await screen.getByTestId('github-list-item-1').click()
    await expect.element(screen.getByTestId('github-issue-detail')).toBeVisible()
    const detailPane = screen.getByTestId('github-detail-pane').element() as HTMLElement
    await expect.poll(() => detailPane.scrollHeight).toBeGreaterThan(detailPane.clientHeight)
    detailPane.scrollTop = 50
    await expect.poll(() => detailPane.scrollTop).toBe(50)

    listPane.scrollTop = listPane.scrollHeight
    await expect.poll(() => listPane.scrollTop).toBeGreaterThan(0)
    const loadMore = screen.getByTestId('github-load-more')
    await expect.element(loadMore).toBeVisible()
    await expect.poll(() => withinPane(loadMore.element() as HTMLElement, listPane)).toBe(true)
    await loadMore.click()

    const inlineError = screen.getByTestId('github-list-inline-error')
    await expect.element(inlineError).toBeVisible()
    expect(document.querySelector('[data-testid="github-list-item-1"]')).not.toBeNull()
    listPane.scrollTop = listPane.scrollHeight
    await expect.poll(() => withinPane(inlineError.element() as HTMLElement, listPane)).toBe(true)
    const retry = screen.getByTestId('github-list-inline-retry')
    await expect.poll(() => withinPane(retry.element() as HTMLElement, listPane)).toBe(true)

    queryState.issuePageErrors = {}
    await retry.click()
    await expect
      .poll(() => document.querySelector('[data-testid="github-list-item-21"]') !== null)
      .toBe(true)
    await expect
      .poll(() => document.querySelector('[data-testid="github-list-inline-error"]') === null)
      .toBe(true)

    expect(detailPane.scrollTop).toBe(50)
    expectNoDocumentVerticalScroll()
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('T-GITS-B4 切换条目/仓库/页签后详情复位顶部，桌面列表滚动位置保持且上下文变化回到顶部', async () => {
    await setViewport('DESKTOP')
    const screen = await renderWithProviders(<BoundedTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    await screen.getByTestId('github-list-item-1').click()
    await expect.element(screen.getByTestId('github-issue-detail')).toBeVisible()

    const listPane = screen.getByTestId('github-list-pane').element() as HTMLElement
    const detailPane = screen.getByTestId('github-detail-pane').element() as HTMLElement
    listPane.scrollTop = 60
    await expect.poll(() => listPane.scrollTop).toBe(60)
    detailPane.scrollTop = 160
    await expect.poll(() => detailPane.scrollTop).toBeGreaterThan(0)

    await screen.getByTestId('github-list-item-3').click()
    await expect.element(screen.getByTestId('github-issue-title')).toHaveTextContent('Issue 标题 3')
    await expect.poll(() => detailPane.scrollTop).toBe(0)
    expect(listPane.scrollTop).toBe(60)

    await userEvent.selectOptions(
      screen.getByTestId('github-repo-select').element() as HTMLSelectElement,
      'owner/other',
    )
    await expect.element(screen.getByTestId('github-list-item-99')).toBeVisible()
    await expect.poll(() => listPane.scrollTop).toBe(0)
    await expect.element(screen.getByTestId('github-detail-placeholder')).toBeVisible()
    expect(detailPane.scrollTop).toBe(0)

    await screen.getByTestId('github-list-item-99').click()
    await expect.element(screen.getByTestId('github-issue-title')).toHaveTextContent('Issue 标题 99')
    await expect.poll(() => detailPane.scrollHeight).toBeGreaterThan(detailPane.clientHeight)
    detailPane.scrollTop = 120
    await expect.poll(() => detailPane.scrollTop).toBeGreaterThan(0)

    await screen.getByRole('radio', { name: 'Pull Requests' }).click()
    await expect.element(screen.getByTestId('github-list-item-199')).toBeVisible()
    await expect.poll(() => listPane.scrollTop).toBe(0)
    await expect.element(screen.getByTestId('github-detail-placeholder')).toBeVisible()
    expect(detailPane.scrollTop).toBe(0)

    expectNoDocumentVerticalScroll()
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('T-GITS-B5 矮窗口下页面级加载/错误/未授权/上下文不可浏览/无仓库状态可局部滚动查看恢复入口且 header 不裁切', async () => {
    await setViewport({ width: 1280, height: 180 })
    const scenarios: Array<{
      name: string
      url: string
      testId?: string
      recoveryTestId?: string
      recoveryFromState?: boolean
      configure: () => void
    }> = [
      {
        name: 'loading',
        url: '/github',
        testId: 'github-page-loading',
        configure: () => {
          queryState = { accountsLoading: true }
        },
      },
      {
        name: 'error',
        url: '/github',
        testId: 'github-page-error-state',
        recoveryFromState: true,
        configure: () => {
          queryState = {
            accounts: [],
            accountsError: queueError('GITHUB_GH_UNAVAILABLE'),
          }
        },
      },
      {
        name: 'unauthorized',
        url: '/github?repo=owner/blocked',
        testId: 'github-repo-unauthorized',
        recoveryTestId: 'github-repo-unauthorized-clear',
        configure: () => {
          queryState = {}
        },
      },
      {
        name: 'context-unavailable',
        url: '/github?repo=owner/blocked&controllerId=ctrl-1&workingDirectoryId=wd-1',
        testId: 'github-repo-context-unavailable',
        recoveryTestId: 'github-repo-context-clear',
        configure: () => {
          queryState = {
            contextRepo: {
              repoFullName: 'owner/blocked',
              canBrowse: false,
              code: 'GITHUB_SCOPE_INSUFFICIENT',
              source: 'GH_CLI',
            },
          }
        },
      },
      {
        name: 'empty',
        url: '/github',
        recoveryTestId: 'github-empty-go-settings',
        configure: () => {
          queryState = { accounts: [] }
        },
      },
    ]

    for (const scenario of scenarios) {
      scenario.configure()
      const screen = await renderWithProviders(<BoundedTrackerPage />, {
        initialEntries: [scenario.url],
      })
      if (scenario.testId) {
        await expect.element(screen.getByTestId(scenario.testId)).toBeVisible()
      } else {
        await expect.element(screen.getByTestId('github-empty-go-settings')).toBeVisible()
      }

      const header = pageHeader()
      expect(header.scrollHeight, `${scenario.name} header should not be clipped`).toBeLessThanOrEqual(
        header.clientHeight + 1,
      )
      const headerRect = header.getBoundingClientRect()
      expect(headerRect.top, `${scenario.name} header top`).toBeGreaterThanOrEqual(-1)
      expect(headerRect.bottom, `${scenario.name} header bottom`).toBeLessThanOrEqual(
        window.innerHeight + 1,
      )

      const state = scenario.testId
        ? (screen.getByTestId(scenario.testId).element() as HTMLElement)
        : scrollableAncestor(screen.getByTestId('github-empty-go-settings').element())
      expect(state, `${scenario.name} scrollable state container`).not.toBeNull()
      const stateEl = state as HTMLElement
      await expect.poll(() => stateEl.scrollHeight).toBeGreaterThan(stateEl.clientHeight)
      stateEl.scrollTop = stateEl.scrollHeight
      await expect.poll(() => stateEl.scrollTop).toBeGreaterThan(0)

      let recovery: HTMLElement | null = null
      if (scenario.recoveryTestId) {
        recovery = screen.getByTestId(scenario.recoveryTestId).element() as HTMLElement
      } else if (scenario.recoveryFromState) {
        recovery = stateEl.querySelector('button')
      }
      if (recovery) {
        const recoveryEl = recovery
        await expect.poll(() => withinPane(recoveryEl, stateEl)).toBe(true)
      }

      expectNoDocumentVerticalScroll()
      expectNoHorizontalOverflow(document.documentElement)
      await screen.unmount()
    }
  })

  it('T-GITS-B6 移动端 375px 长 Issue 详情可滚动到底部且返回栏始终固定在详情区顶部', async () => {
    await setViewport({ width: 375, height: 820 })
    const screen = await renderWithProviders(<BoundedTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    await screen.getByTestId('github-list-item-1').click()
    await expect.element(screen.getByTestId('github-issue-detail')).toBeVisible()

    const detailPane = screen.getByTestId('github-detail-pane').element() as HTMLElement
    await expect.poll(() => detailPane.scrollHeight).toBeGreaterThan(detailPane.clientHeight)
    const bar = screen.getByTestId('github-mobile-detail-bar').element() as HTMLElement
    const barTopAligned = () =>
      Math.abs(bar.getBoundingClientRect().top - detailPane.getBoundingClientRect().top) <= 1
    await expect.poll(barTopAligned).toBe(true)
    const barBackground = getComputedStyle(bar).backgroundColor
    expect(barBackground).not.toBe('rgba(0, 0, 0, 0)')
    expect(barBackground).not.toBe('transparent')
    const barRect = bar.getBoundingClientRect()
    const hit = document.elementFromPoint(
      barRect.left + barRect.width / 2,
      barRect.top + barRect.height / 2,
    )
    expect(hit === bar || bar.contains(hit)).toBe(true)

    detailPane.scrollTop = Math.floor(detailPane.scrollHeight / 2)
    await expect.poll(() => detailPane.scrollTop).toBeGreaterThan(0)
    await expect.poll(barTopAligned).toBe(true)

    detailPane.scrollTop = detailPane.scrollHeight
    await expect.poll(() => detailPane.scrollTop).toBeGreaterThan(0)
    await expect.poll(barTopAligned).toBe(true)
    const lastComment = lastCommentElement()
    expect(lastComment).not.toBeNull()
    await expect.poll(() => withinPane(lastComment as HTMLElement, detailPane)).toBe(true)
    await expect.element(screen.getByTestId('github-mobile-back-to-list')).toBeVisible()

    expectNoHorizontalOverflow(document.documentElement)
    expectNoDocumentVerticalScroll()
  })

  it('T-GITS-B7 移动端返回列表恢复进入前滚动位置并可继续滚动，上下文变化/跨断点不误恢复，桌面不被覆盖', async () => {
    await setViewport({ width: 375, height: 820 })
    const screen = await renderWithProviders(<BoundedTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    const listPane = screen.getByTestId('github-list-pane').element() as HTMLElement
    expect(listPane.scrollHeight).toBeGreaterThan(listPane.clientHeight)
    listPane.scrollTop = 120
    await expect.poll(() => listPane.scrollTop).toBe(120)
    const savedTop = listPane.scrollTop

    await screen.getByTestId('github-list-item-4').click()
    await expect.element(screen.getByTestId('github-issue-title')).toHaveTextContent('Issue 标题 4')
    await expect.element(screen.getByTestId('github-mobile-back-to-list')).toBeVisible()
    await screen.getByTestId('github-mobile-back-to-list').click()
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()

    const listPaneAfter = screen.getByTestId('github-list-pane').element() as HTMLElement
    await expect
      .poll(() => Math.abs(listPaneAfter.scrollTop - savedTop))
      .toBeLessThanOrEqual(1)
    listPaneAfter.scrollTop = savedTop + 40
    await expect.poll(() => listPaneAfter.scrollTop).toBeGreaterThan(savedTop)

    await screen.getByRole('radio', { name: 'Closed' }).click()
    await expect.element(screen.getByTestId('github-list-empty')).toBeVisible()
    await expect.poll(() => listPaneAfter.scrollTop).toBe(0)
    await screen.getByRole('radio', { name: 'Open' }).click()
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    await expect.poll(() => listPaneAfter.scrollTop).toBe(0)

    listPaneAfter.scrollTop = 100
    await expect.poll(() => listPaneAfter.scrollTop).toBe(100)
    await screen.getByTestId('github-list-item-4').click()
    await expect.element(screen.getByTestId('github-mobile-back-to-list')).toBeVisible()
    await setViewport('DESKTOP')
    await expect.poll(() => window.innerWidth).toBe(1280)
    listPaneAfter.scrollTop = 0
    await expect.poll(() => listPaneAfter.scrollTop).toBe(0)
    await setViewport({ width: 375, height: 820 })
    await expect.element(screen.getByTestId('github-mobile-back-to-list')).toBeVisible()
    await screen.getByTestId('github-mobile-back-to-list').click()
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    await expect.poll(() => listPaneAfter.scrollTop).toBe(0)
    await screen.unmount()

    await setViewport('DESKTOP')
    const desktop = await renderWithProviders(<BoundedTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(desktop.getByTestId('github-list-item-1')).toBeVisible()
    await desktop.getByTestId('github-list-item-1').click()
    await expect.element(desktop.getByTestId('github-issue-detail')).toBeVisible()
    const desktopList = desktop.getByTestId('github-list-pane').element() as HTMLElement
    desktopList.scrollTop = 80
    await expect.poll(() => desktopList.scrollTop).toBe(80)
    await desktop.getByTestId('github-list-item-3').click()
    await expect.element(desktop.getByTestId('github-issue-title')).toHaveTextContent('Issue 标题 3')
    expect(desktopList.scrollTop).toBe(80)

    expectNoDocumentVerticalScroll()
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('T-GITS-B8 移动端动态可用高度变化后详情与列表自动适配且仍可滚动', async () => {
    await setViewport({ width: 375, height: 820 })
    const screen = await renderWithProviders(<BoundedTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    await screen.getByTestId('github-list-item-1').click()
    await expect.element(screen.getByTestId('github-issue-detail')).toBeVisible()

    const detailPane = screen.getByTestId('github-detail-pane').element() as HTMLElement
    await expect.poll(() => detailPane.scrollHeight).toBeGreaterThan(detailPane.clientHeight)
    const initialHeight = detailPane.clientHeight

    setAppViewportOverride({ heightPx: 480, offsetTopPx: 0 })
    await expect.poll(() => detailPane.clientHeight).toBeLessThan(initialHeight - 100)
    expect(detailPane.scrollHeight).toBeGreaterThan(detailPane.clientHeight)
    const bar = screen.getByTestId('github-mobile-detail-bar').element() as HTMLElement
    await expect
      .poll(() => Math.abs(bar.getBoundingClientRect().top - detailPane.getBoundingClientRect().top))
      .toBeLessThanOrEqual(1)
    detailPane.scrollTop = detailPane.scrollHeight
    await expect.poll(() => detailPane.scrollTop).toBeGreaterThan(0)
    const lastComment = lastCommentElement()
    expect(lastComment).not.toBeNull()
    const footer = screen.getByTestId('github-issue-source').element() as HTMLElement
    await expect.poll(() => withinPane(footer, detailPane)).toBe(true)
    expectNoDocumentVerticalScroll()
    expectNoHorizontalOverflow(document.documentElement)

    clearAppViewportOverride()
    await setViewport({ width: 375, height: 520 })
    await expect.poll(() => detailPane.clientHeight).toBeLessThan(initialHeight - 100)
    await expect.poll(() => detailPane.scrollHeight).toBeGreaterThan(detailPane.clientHeight)
    detailPane.scrollTop = detailPane.scrollHeight
    await expect.poll(() => detailPane.scrollTop).toBeGreaterThan(0)
    await expect
      .poll(() => Math.abs(bar.getBoundingClientRect().top - detailPane.getBoundingClientRect().top))
      .toBeLessThanOrEqual(1)
    expectNoDocumentVerticalScroll()
    expectNoHorizontalOverflow(document.documentElement)

    await screen.getByTestId('github-mobile-back-to-list').click()
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    const listPane = screen.getByTestId('github-list-pane').element() as HTMLElement
    await expect.poll(() => listPane.clientHeight).toBeGreaterThan(100)
    expect(listPane.scrollHeight).toBeGreaterThan(listPane.clientHeight)
  })

  it('T-GITS-B9 列表刷新/加载更多/详情刷新失败后保留已展示内容并仍可滚动，内联错误与恢复入口可达', async () => {
    await setViewport('DESKTOP')
    queryState.issuePageErrors = { 2: queueError('GITHUB_UPSTREAM_ERROR') }
    const screen = await renderWithProviders(<BoundedTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    const listPane = screen.getByTestId('github-list-pane').element() as HTMLElement
    listPane.scrollTop = listPane.scrollHeight
    await expect.poll(() => listPane.scrollTop).toBeGreaterThan(0)
    await screen.getByTestId('github-load-more').click()
    await expect.element(screen.getByTestId('github-list-inline-error')).toBeVisible()
    expect(document.querySelector('[data-testid="github-list-item-1"]')).not.toBeNull()
    expect(listPane.scrollHeight).toBeGreaterThan(listPane.clientHeight)

    queryState.issueRefreshError = queueError('GITHUB_UPSTREAM_ERROR')
    await screen.getByTestId('github-refresh').click()
    const refreshError = screen.getByTestId('github-refresh-error')
    await expect.element(refreshError).toBeVisible()
    expect(refreshError.element().textContent).toContain('已保留当前内容')
    expect(document.querySelector('[data-testid="github-list-item-1"]')).not.toBeNull()
    expect(listPane.scrollHeight).toBeGreaterThan(listPane.clientHeight)

    await screen.getByTestId('github-list-item-1').click()
    await expect.element(screen.getByTestId('github-issue-detail')).toBeVisible()
    const detailPane = screen.getByTestId('github-detail-pane').element() as HTMLElement
    await expect.poll(() => detailPane.scrollHeight).toBeGreaterThan(detailPane.clientHeight)

    queryState.issueDetailRefreshError = queueError('GITHUB_SCOPE_INSUFFICIENT', {
      managementUrl: 'https://github.com/settings/installations/123',
    })
    await screen.getByTestId('github-issue-refresh').click()
    const detailError = screen.getByTestId('github-issue-refresh-error')
    await expect.element(detailError).toBeVisible()
    await expect.element(screen.getByTestId('github-issue-title')).toHaveTextContent('Issue 标题 1')
    expect(document.querySelectorAll('[data-testid="github-issue-comment"]').length).toBeGreaterThan(0)

    detailPane.scrollTop = 0
    await expect.poll(() => detailPane.scrollTop).toBe(0)
    await expect.poll(() => withinPane(detailError.element() as HTMLElement, detailPane)).toBe(true)
    const retry = screen.getByTestId('github-issue-refresh-retry').element() as HTMLElement
    const managementLink = screen
      .getByTestId('github-issue-refresh-management-link')
      .element() as HTMLElement
    await expect.poll(() => withinPane(retry, detailPane)).toBe(true)
    await expect.poll(() => withinPane(managementLink, detailPane)).toBe(true)
    expect(detailPane.scrollHeight).toBeGreaterThan(detailPane.clientHeight)

    expectNoDocumentVerticalScroll()
    expectNoHorizontalOverflow(document.documentElement)
  })

  it('T-GITS-B10 只读工作区下 Issue/PR 详情滚动行为一致，创建与反馈入口保持禁用及既有原因文案', async () => {
    workspaceAccess.readOnly = true
    await setViewport('DESKTOP')
    const screen = await renderWithProviders(<BoundedTrackerPage />, {
      initialEntries: ['/github?repo=owner/repo'],
    })
    await expect.element(screen.getByTestId('github-list-item-1')).toBeVisible()
    await screen.getByTestId('github-list-item-1').click()
    await expect.element(screen.getByTestId('github-issue-detail')).toBeVisible()

    const issuePane = screen.getByTestId('github-detail-pane').element() as HTMLElement
    await expect.poll(() => issuePane.scrollHeight).toBeGreaterThan(issuePane.clientHeight)
    issuePane.scrollTop = issuePane.scrollHeight
    await expect.poll(() => issuePane.scrollTop).toBeGreaterThan(0)
    const lastComment = lastCommentElement()
    expect(lastComment).not.toBeNull()
    await expect.poll(() => withinPane(lastComment as HTMLElement, issuePane)).toBe(true)

    const createSession = screen.getByTestId('github-issue-create-session').element() as HTMLButtonElement
    const createWorkflow = screen.getByTestId('github-issue-create-workflow').element() as HTMLButtonElement
    expect(createSession.disabled).toBe(true)
    expect(createWorkflow.disabled).toBe(true)
    expect(screen.getByTestId('github-issue-create-disabled-reason').element().textContent).toContain(
      '当前工作区只读，无法创建会话',
    )
    expect(
      screen.getByTestId('github-issue-create-workflow-disabled-reason').element().textContent,
    ).toContain('当前工作区只读，无法创建工作流')

    await screen.getByRole('radio', { name: 'Pull Requests' }).click()
    await expect.element(screen.getByTestId('github-list-item-9')).toBeVisible()
    await screen.getByTestId('github-list-item-9').click()
    await expect.element(screen.getByTestId('github-pr-detail')).toBeVisible()

    const prPane = screen.getByTestId('github-detail-pane').element() as HTMLElement
    await expect.poll(() => prPane.scrollHeight).toBeGreaterThan(prPane.clientHeight)
    prPane.scrollTop = prPane.scrollHeight
    await expect.poll(() => prPane.scrollTop).toBeGreaterThan(0)
    const feedbackSlot = screen.getByTestId('github-pr-feedback-slot').element() as HTMLElement
    await expect.poll(() => withinPane(feedbackSlot, prPane)).toBe(true)
    expect(screen.getByTestId('pr-feedback-readonly-reason').element().textContent).toContain(
      '当前工作区只读，无法回传反馈',
    )
    const queueButton = screen.getByTestId('pr-feedback-queue').element() as HTMLButtonElement
    const steerButton = screen.getByTestId('pr-feedback-steer').element() as HTMLButtonElement
    expect(queueButton.disabled).toBe(true)
    expect(steerButton.disabled).toBe(true)

    expectNoDocumentVerticalScroll()
    expectNoHorizontalOverflow(document.documentElement)
  })
})
