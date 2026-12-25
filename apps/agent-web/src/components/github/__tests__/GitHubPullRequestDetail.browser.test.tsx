import { describe, expect, it, vi } from 'vitest'
import GitHubPullRequestDetail from '../GitHubPullRequestDetail'
import PrFeedbackSelector from '../PrFeedbackSelector'
import { expectNoHorizontalOverflow, renderWithProviders, setViewport } from '@/test/browser'
import { EMPTY_PR_FEEDBACK_SELECTION, type RepoPullRequestDetailData } from '@/lib/github-tracker'

const LONG_PATH = `src/${'deep-directory/'.repeat(12)}very-long-file-name-${'z'.repeat(60)}.tsx`
const LONG_HUNK = `@@ -1,2 +1,2 @@\n-${'const before = "a".repeat(200)'}\n+${'const after = "b".repeat(200)'}`
const LONG_BRANCH = `feature/${'nested-branch-'.repeat(8)}end`

function makeDetail(): RepoPullRequestDetailData {
  return {
    repoFullName: 'owner/repo',
    source: 'GITHUB_APP',
    fetchedAt: '2026-12-24T03:00:00.000Z',
    body: `| 列一 | 列二 |\n|---|---|\n| ${'长内容'.repeat(30)} | https://example.com/${'q'.repeat(200)} |`,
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
      title: `超长 PR 标题${'y'.repeat(150)}`,
      state: 'OPEN',
      draft: false,
      authorLogin: 'alice',
      authorAvatarUrl: null,
      headBranch: LONG_BRANCH,
      baseBranch: 'main',
      createdAt: '2026-12-23T01:00:00.000Z',
      updatedAt: '2026-12-24T01:00:00.000Z',
      url: 'https://github.com/owner/repo/pull/42',
    },
    comments: [],
    checkRuns: [
      { id: 'fail', name: `unit-${'k'.repeat(80)}`, status: 'COMPLETED', conclusion: 'FAILURE', summary: 'fail', failureExcerpt: `Error: ${'detail'.repeat(100)}`, url: 'https://ci.test/fail', startedAt: null, completedAt: null },
      { id: 'ok', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
    ],
    reviewThreads: [
      { id: 'thread-open', path: LONG_PATH, line: 12, side: 'RIGHT', diffHunk: LONG_HUNK, body: `请修复 https://example.com/${'r'.repeat(200)}`, authorLogin: 'carol', isResolved: false, isOutdated: false, url: null, comments: [] },
    ],
  }
}

describe('GitHubPullRequestDetail（browser · 窄视口溢出/可访问性）', () => {
  it('375px 窄视口展开失败摘录与 Diff 后无横向溢出；勾选框具备可读无障碍名称', async () => {
    await setViewport({ width: 375, height: 820 })
    const screen = await renderWithProviders(<GitHubPullRequestDetail detail={makeDetail()} />)
    await expect.element(screen.getByTestId('github-pr-detail')).toBeVisible()

    await screen.getByRole('button', { name: '展开摘要' }).click()
    await expect.element(screen.getByTestId('github-pr-check-excerpt')).toBeVisible()
    await screen.getByTestId('github-pr-thread-diff-toggle-thread-open').click()
    await expect.element(screen.getByTestId('github-pr-thread-diff')).toBeVisible()

    expectNoHorizontalOverflow(document.documentElement)
    expectNoHorizontalOverflow(screen.getByTestId('github-pr-detail').element() as HTMLElement)

    await expect.element(screen.getByRole('checkbox', { name: '选择检查项 unit-' })).toBeVisible()
    await expect
      .element(screen.getByRole('checkbox', { name: `选择评论线程 ${LONG_PATH}:12` }))
      .toBeVisible()
  })

  it('项目 PR 目标会话加载失败展示内联错误与重试（不误导为无候选会话）且无横向溢出', async () => {
    await setViewport({ width: 375, height: 820 })
    const detail = makeDetail()
    const onRetry = vi.fn()
    const screen = await renderWithProviders(
      <GitHubPullRequestDetail
        detail={detail}
        feedbackSlot={
          <PrFeedbackSelector
            detail={detail}
            selection={EMPTY_PR_FEEDBACK_SELECTION}
            onSelectionChange={() => {}}
            draftKey="browser-target-error"
            onDispatch={() => {}}
            showTargetSelector
            targetSessions={[]}
            targetSessionsError="GitHub 请求失败，请稍后重试"
            onRefreshTargetSessions={onRetry}
            targetSessionId={null}
          />
        }
      />,
    )
    await expect.element(screen.getByTestId('pr-feedback-target-error')).toBeVisible()
    await expect.element(screen.getByTestId('pr-feedback-target-empty')).not.toBeInTheDocument()
    await screen.getByTestId('pr-feedback-target-retry').click()
    expect(onRetry).toHaveBeenCalledTimes(1)
    expectNoHorizontalOverflow(document.documentElement)
    expectNoHorizontalOverflow(screen.getByTestId('github-pr-detail').element() as HTMLElement)
  })
})
