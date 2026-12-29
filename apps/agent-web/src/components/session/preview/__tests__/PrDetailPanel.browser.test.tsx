import { beforeEach, describe, expect, it, vi } from 'vitest'
import PrDetailPanel from '../PrDetailPanel'
import { SESSION_PULL_REQUEST } from '@/graphql/queries'
import { REPO_PULL_REQUEST_DETAIL } from '@/graphql/github-tracker'
import { expectNoHorizontalOverflow, renderWithProviders, setViewport } from '@/test/browser'
import type { RepoPullRequestDetailData } from '@/lib/github-tracker'

const mockUseQuery = vi.fn()
vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn().mockResolvedValue({ data: {} })],
}))

function makeDetail(): RepoPullRequestDetailData {
  return {
    repoFullName: 'owner/repo',
    source: 'GITHUB_APP',
    fetchedAt: '2026-12-24T03:00:00.000Z',
    body: `## 变更说明\n\n${'详细说明 '.repeat(180)}`,
    additions: 12,
    deletions: 3,
    changedFiles: 4,
    commits: 5,
    reviewThreadsTruncated: false,
    checkRunsTruncated: false,
    pullRequest: {
      id: 'pr-1',
      repoFullName: 'owner/repo',
      number: 42,
      title: '会话 PR 详情',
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
      { id: 'fail', name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE', summary: null, failureExcerpt: 'failed detail', url: null, startedAt: null, completedAt: null },
      { id: 'ok', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
    ],
    reviewThreads: [
      { id: 'thread-open', path: 'src/a.ts', line: 12, side: 'RIGHT', diffHunk: '@@ -1 +1 @@ hunk', body: '请修复', authorLogin: 'bob', isResolved: false, isOutdated: false, url: null, comments: [] },
    ],
  }
}

function installQuery() {
  const detail = makeDetail()
  const summary = {
    number: detail.pullRequest.number,
    url: detail.pullRequest.url,
    title: detail.pullRequest.title,
    state: 'open',
    draft: false,
    baseBranch: detail.pullRequest.baseBranch,
    headBranch: detail.pullRequest.headBranch,
    source: 'github_app',
  }
  mockUseQuery.mockImplementation((query: unknown, options?: { skip?: boolean }) => {
    if (options?.skip) return { data: undefined, loading: false, error: undefined, refetch: vi.fn(), networkStatus: 7 }
    if (query === SESSION_PULL_REQUEST) {
      return { data: { sessionPullRequest: summary }, loading: false, error: undefined, refetch: vi.fn(), networkStatus: 7 }
    }
    if (query === REPO_PULL_REQUEST_DETAIL) {
      return { data: { repoPullRequestDetail: detail }, loading: false, error: undefined, refetch: vi.fn(), networkStatus: 7 }
    }
    return { data: undefined, loading: false, error: undefined, refetch: vi.fn(), networkStatus: 7 }
  })
}

describe('PrDetailPanel（browser · 吸底反馈栏与详情列约束）', () => {
  beforeEach(() => {
    installQuery()
    localStorage.clear()
  })

  it('真实 CSS 下 PR 页签详情列内反馈栏 sticky 固定在详情列底部且无横向溢出', async () => {
    await setViewport({ width: 900, height: 700 })
    const screen = await renderWithProviders(
      <div style={{ width: '900px', height: '520px' }} data-testid="pr-browser-wrapper">
        <PrDetailPanel sessionId="sess-browser" pollingIntervalMs={0} />
      </div>,
      { initialEntries: ['/sessions/sess-browser'] },
    )
    await expect.element(screen.getByTestId('pr-detail-panel')).toBeVisible()
    await expect.element(screen.getByTestId('pr-feedback-selector')).toBeVisible()
    const panel = screen.getByTestId('pr-detail-panel').element() as HTMLElement
    const wrapper = screen.getByTestId('pr-browser-wrapper').element() as HTMLElement
    const slot = screen.getByTestId('github-pr-feedback-slot').element() as HTMLElement

    const slotStyle = getComputedStyle(slot)
    expect(slotStyle.position).toBe('sticky')
    expect(slotStyle.bottom).toBe('0px')

    const wrapperRect = wrapper.getBoundingClientRect()
    const panelRect = panel.getBoundingClientRect()
    const slotRect = slot.getBoundingClientRect()
    expect(slotRect.left).toBeGreaterThanOrEqual(panelRect.left - 1)
    expect(slotRect.right).toBeLessThanOrEqual(panelRect.right + 1)
    expect(slotRect.left).toBeGreaterThanOrEqual(wrapperRect.left - 1)
    expect(slotRect.right).toBeLessThanOrEqual(wrapperRect.right + 1)
    expect(slotRect.bottom).toBeLessThanOrEqual(wrapperRect.bottom + 1)
    // 长正文滚动时反馈栏仍吸附在详情列底部附近
    expect(slotRect.bottom).toBeGreaterThan(wrapperRect.bottom - 120)
    expectNoHorizontalOverflow(wrapper)
    expectNoHorizontalOverflow(document.documentElement)
  })
})
