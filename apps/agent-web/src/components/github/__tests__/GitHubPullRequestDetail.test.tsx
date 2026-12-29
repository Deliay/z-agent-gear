import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import GitHubPullRequestDetail from '../GitHubPullRequestDetail'
import type { RepoPullRequestDetailData } from '@/lib/github-tracker'

function makeDetail(overrides: Partial<RepoPullRequestDetailData> = {}): RepoPullRequestDetailData {
  return {
    repoFullName: 'owner/repo',
    source: 'GITHUB_APP',
    fetchedAt: '2026-12-24T03:00:00.000Z',
    body: 'PR body **md**',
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
      title: '实现面板',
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
    comments: [
      { id: 'c1', authorLogin: 'bob', authorAvatarUrl: null, body: '普通评论', createdAt: '2026-12-24T02:00:00.000Z', updatedAt: '2026-12-24T02:00:00.000Z', url: null },
    ],
    checkRuns: [
      { id: 'ok', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: '2026-12-24T01:00:00.000Z' },
      { id: 'run', name: 'e2e', status: 'IN_PROGRESS', conclusion: null, summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
      { id: 'fail', name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE', summary: 'unit failed', failureExcerpt: 'Error: expected 1 to be 2', url: 'https://ci.test/unit', startedAt: null, completedAt: '2026-12-24T02:00:00.000Z' },
    ],
    reviewThreads: [
      { id: 'resolved', path: 'src/a.ts', line: 2, side: 'RIGHT', diffHunk: '@@ -1 +1 @@ resolved', body: 'resolved body', authorLogin: 'bob', isResolved: true, isOutdated: false, url: null, comments: [] },
      { id: 'open', path: 'src/b.ts', line: null, side: 'RIGHT', diffHunk: '@@ -3 +3 @@ broken', body: '请修复空行', authorLogin: 'carol', isResolved: false, isOutdated: true, url: 'https://github.com/owner/repo/pull/42#discussion', comments: [
        { id: 'r1', authorLogin: 'carol', authorAvatarUrl: null, body: '请修复空行', createdAt: '2026-12-24T01:00:00.000Z', url: null },
        { id: 'r2', authorLogin: 'dave', authorAvatarUrl: null, body: '已补充说明', createdAt: '2026-12-24T02:00:00.000Z', url: 'https://github.com/owner/repo/pull/42#discussion-2' },
      ] },
    ],
    ...overrides,
  }
}

describe('GitHubPullRequestDetail', () => {
  it('展示 PR 基础信息/分支/统计/外链安全属性与正文', () => {
    render(<GitHubPullRequestDetail detail={makeDetail()} />)
    expect(screen.getByTestId('github-pr-title')).toHaveTextContent('实现面板')
    expect(screen.getByTestId('github-pr-state')).toHaveTextContent('Open')
    expect(screen.getByText('feat/x')).toBeInTheDocument()
    expect(screen.getByText('main')).toBeInTheDocument()
    expect(screen.getByTestId('github-pr-stat-files')).toHaveTextContent('4')
    expect(screen.getByTestId('github-pr-stat-additions')).toHaveTextContent('+12')
    expect(screen.getByTestId('github-pr-stat-deletions')).toHaveTextContent('−3')
    expect(screen.getByTestId('github-pr-stat-commits')).toHaveTextContent('5')
    expect(screen.getByTestId('github-pr-body')).toHaveTextContent('PR body')
    expect(screen.getByTestId('github-pr-external-link')).toHaveAttribute('target', '_blank')
    expect(screen.getByTestId('github-pr-external-link')).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByTestId('github-pr-comment')).toHaveTextContent('普通评论')
  })

  it('CI Checks 失败优先排序，仅失败类已完成可勾选；摘要可展开', () => {
    const onToggleCheckRun = vi.fn()
    render(<GitHubPullRequestDetail detail={makeDetail()} onToggleCheckRun={onToggleCheckRun} />)
    const runs = screen.getAllByTestId('github-pr-check-run')
    expect(runs.map((run) => run.getAttribute('data-check-id'))).toEqual(['fail', 'ok', 'run'])

    const failBox = screen.getByTestId('github-pr-check-checkbox-fail')
    expect(failBox).not.toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(failBox)
    expect(onToggleCheckRun).toHaveBeenCalledWith('fail', true)

    expect(screen.getByTestId('github-pr-check-checkbox-ok')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('github-pr-check-checkbox-run')).toHaveAttribute('aria-disabled', 'true')
    expect(within(runs[2]).getByTestId('github-pr-check-non-selectable')).toHaveTextContent('检查进行中，暂不可选择')
    expect(within(runs[2]).getAllByText('进行中')).toHaveLength(1)
    expect(within(runs[0]).queryByTestId('github-pr-check-excerpt')).toBeNull()
    fireEvent.click(within(runs[0]).getByRole('button', { name: '展开摘要' }))
    expect(within(runs[0]).getByTestId('github-pr-check-excerpt')).toHaveTextContent('expected 1 to be 2')
    fireEvent.click(within(runs[0]).getByRole('button', { name: '收起摘要' }))
    expect(within(runs[0]).queryByTestId('github-pr-check-excerpt')).toBeNull()
  })

  it('QUEUED 检查项只展示单一状态且非可选说明区分排队中', () => {
    render(
      <GitHubPullRequestDetail
        detail={makeDetail({
          checkRuns: [
            { id: 'q', name: 'deploy', status: 'QUEUED', conclusion: null, summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
          ],
        })}
      />,
    )
    const run = screen.getByTestId('github-pr-check-run')
    expect(within(run).getAllByText('排队中')).toHaveLength(1)
    expect(within(run).getByTestId('github-pr-check-non-selectable')).toHaveTextContent('检查排队中，暂不可选择')
  })

  it('Review Threads 未解决优先、行号缺失/过期标注、Diff/回复折叠、已解决折叠且不可选', () => {
    const onToggleReviewThread = vi.fn()
    render(<GitHubPullRequestDetail detail={makeDetail()} onToggleReviewThread={onToggleReviewThread} />)
    const threads = screen.getAllByTestId('github-pr-review-thread')
    expect(threads.map((thread) => thread.getAttribute('data-thread-id'))).toEqual(['open', 'resolved'])

    const openThread = threads[0]
    expect(within(openThread).getByTestId('github-pr-thread-path')).toHaveTextContent('src/b.ts:行号不可用')
    expect(within(openThread).getByTestId('github-pr-thread-line-unavailable')).toBeInTheDocument()
    expect(within(openThread).getByTestId('github-pr-thread-outdated')).toHaveTextContent('已过期')
    expect(within(openThread).getByText('请修复空行')).toBeInTheDocument()
    expect(within(openThread).queryByTestId('github-pr-thread-diff')).toBeNull()
    fireEvent.click(within(openThread).getByTestId('github-pr-thread-diff-toggle-open'))
    expect(within(openThread).getByTestId('github-pr-thread-diff')).toHaveTextContent('@@ -3 +3 @@ broken')
    fireEvent.click(within(openThread).getByText('查看回复（1）'))
    expect(within(openThread).getByTestId('github-pr-thread-replies')).toHaveTextContent('已补充说明')

    const openBox = screen.getByTestId('github-pr-thread-checkbox-open')
    expect(openBox).not.toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(openBox)
    expect(onToggleReviewThread).toHaveBeenCalledWith('open', true)

    const resolvedThread = threads[1]
    expect(screen.getByTestId('github-pr-thread-checkbox-resolved')).toHaveAttribute('aria-disabled', 'true')
    expect(within(resolvedThread).queryByText('resolved body')).toBeNull()
    fireEvent.click(within(resolvedThread).getByTestId('github-pr-thread-resolved-toggle-resolved'))
    expect(within(resolvedThread).getByText('resolved body')).toBeInTheDocument()
  })

  it('截断提示/反馈插槽/刷新错误/草稿与合并徽标', () => {
    const onRefresh = vi.fn()
    render(
      <GitHubPullRequestDetail
        detail={makeDetail({ checkRunsTruncated: true, reviewThreadsTruncated: true })}
        feedbackSlot={<div data-testid="mock-feedback">反馈选择器</div>}
        onRefresh={onRefresh}
        refreshError="刷新失败"
      />,
    )
    expect(screen.getByTestId('github-pr-checks-truncated')).toHaveTextContent('100 条')
    expect(screen.getByTestId('github-pr-threads-truncated')).toHaveTextContent('100 条')
    expect(screen.getByTestId('github-pr-feedback-slot')).toContainElement(screen.getByTestId('mock-feedback'))
    fireEvent.click(screen.getByTestId('github-pr-refresh'))
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('github-pr-refresh-error')).toHaveTextContent('刷新失败')
  })

  it('已合并 PR 与草稿 PR 状态徽标', () => {
    const base = makeDetail()
    const { rerender } = render(
      <GitHubPullRequestDetail
        detail={{ ...base, pullRequest: { ...base.pullRequest, state: 'MERGED' } }}
      />,
    )
    expect(screen.getByTestId('github-pr-state')).toHaveTextContent('已合并')
    rerender(
      <GitHubPullRequestDetail
        detail={{ ...base, pullRequest: { ...base.pullRequest, draft: true } }}
      />,
    )
    expect(screen.getByTestId('github-pr-state')).toHaveTextContent('Open')
    expect(screen.getByTestId('github-pr-draft-badge')).toHaveTextContent('草稿')
    // 草稿仅保留一个独立徽标（不重复渲染「草稿」）
    expect(screen.getAllByText('草稿')).toHaveLength(1)
  })
})
