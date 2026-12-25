import { describe, expect, it } from 'vitest'
import {
  EMPTY_PR_FEEDBACK_SELECTION,
  checkConclusionLabel,
  computeCiSummary,
  countUnresolvedReviewThreads,
  filterPrTargetSessions,
  formatCiSummary,
  formatFetchedAt,
  isSelectableCheckRun,
  isSelectableReviewThread,
  issueStateVisual,
  parseGitHubTrackerSearchParams,
  parseRepoFullNameFromPullRequestUrl,
  prFeedbackDraftKey,
  prTargetSessionStatusLabel,
  pullRequestStateVisual,
  reconcileSelection,
  resolvePrFeedbackReadOnlyReason,
  selectDefaultTargetSession,
  serializeGitHubTrackerSearchParams,
  sourceLabel,
  type PrTargetSession,
  type RepoPullRequestDetailData,
} from '../github-tracker'

type Detail = Pick<RepoPullRequestDetailData, 'checkRuns' | 'reviewThreads'>

function checkRun(overrides: Partial<RepoPullRequestDetailData['checkRuns'][number]> = {}) {
  return {
    id: 'check-1',
    name: 'ci/build',
    status: 'COMPLETED' as const,
    conclusion: 'FAILURE' as const,
    summary: null,
    failureExcerpt: null,
    url: null,
    startedAt: null,
    completedAt: null,
    ...overrides,
  }
}

function thread(overrides: Partial<RepoPullRequestDetailData['reviewThreads'][number]> = {}) {
  return {
    id: 'thread-1',
    path: 'src/a.ts',
    line: 10,
    side: 'RIGHT' as const,
    diffHunk: '@@ -1 +1 @@',
    body: 'comment',
    authorLogin: 'alice',
    isResolved: false,
    isOutdated: false,
    url: null,
    comments: [],
    ...overrides,
  }
}

function session(overrides: Partial<PrTargetSession> = {}): PrTargetSession {
  return {
    id: 'sess-1',
    title: '会话 A',
    status: 'idling',
    controllerId: 'ctrl-1',
    controllerName: '本机',
    workingDirectoryId: 'wd-1',
    worktreeBranch: 'feat/x',
    archived: false,
    readOnlyReason: null,
    ...overrides,
  }
}

describe('github-tracker helpers', () => {
  it('来源与状态文案/语义色映射', () => {
    expect(sourceLabel('GITHUB_APP')).toBe('平台 GitHub 授权')
    expect(sourceLabel('GH_CLI')).toBe('本地只读来源')
    expect(sourceLabel(null)).toBe('未知来源')
    expect(issueStateVisual('OPEN')).toEqual({ label: 'Open', variant: 'success' })
    expect(issueStateVisual('CLOSED')).toEqual({ label: 'Closed', variant: 'neutral' })
    expect(pullRequestStateVisual('MERGED')).toEqual({ label: '已合并', variant: 'info' })
    expect(pullRequestStateVisual('CLOSED')).toEqual({ label: 'Closed', variant: 'neutral' })
    // 状态徽标保持 Open，草稿由独立草稿标记表达（避免重复「草稿」徽标）
    expect(pullRequestStateVisual('OPEN', true)).toEqual({ label: 'Open', variant: 'success' })
    expect(pullRequestStateVisual('OPEN', false)).toEqual({ label: 'Open', variant: 'success' })
    expect(checkConclusionLabel('TIMED_OUT')).toBe('超时')
    expect(checkConclusionLabel(null)).toBeNull()
  })

  it('仅 COMPLETED + 失败类 Check 与未解决 Thread 可回传', () => {
    for (const conclusion of ['FAILURE', 'TIMED_OUT', 'ACTION_REQUIRED', 'CANCELLED', 'STARTUP_FAILURE'] as const) {
      expect(isSelectableCheckRun({ status: 'COMPLETED', conclusion })).toBe(true)
    }
    expect(isSelectableCheckRun({ status: 'IN_PROGRESS', conclusion: 'FAILURE' })).toBe(false)
    expect(isSelectableCheckRun({ status: 'COMPLETED', conclusion: 'SUCCESS' })).toBe(false)
    expect(isSelectableCheckRun({ status: 'COMPLETED', conclusion: 'SKIPPED' })).toBe(false)
    expect(isSelectableReviewThread({ isResolved: false })).toBe(true)
    expect(isSelectableReviewThread({ isResolved: true })).toBe(false)
  })

  it('reconcileSelection 保留有效项并移除已解决/成功/消失项', () => {
    const detail: Detail = {
      checkRuns: [
        checkRun({ id: 'failed' }),
        checkRun({ id: 'passed', conclusion: 'SUCCESS' }),
        checkRun({ id: 'running', status: 'IN_PROGRESS', conclusion: null }),
      ],
      reviewThreads: [thread({ id: 'open' }), thread({ id: 'resolved', isResolved: true })],
    }
    const result = reconcileSelection(detail, {
      checkRunIds: ['failed', 'passed', 'running', 'gone'],
      reviewThreadIds: ['open', 'resolved', 'missing'],
    })
    expect(result.selection).toEqual({ checkRunIds: ['failed'], reviewThreadIds: ['open'] })
    expect(result.removedCheckRunIds).toEqual(['passed', 'running', 'gone'])
    expect(result.removedReviewThreadIds).toEqual(['resolved', 'missing'])
    expect(result.removedCount).toBe(5)
    expect(reconcileSelection(null, { checkRunIds: ['a'], reviewThreadIds: ['b'] }).removedCount).toBe(2)
  })

  it('CI 汇总与未解决 Review 计数', () => {
    const runs = [
      checkRun({ id: '1', conclusion: 'SUCCESS', status: 'COMPLETED' }),
      checkRun({ id: '2', conclusion: 'SUCCESS', status: 'COMPLETED' }),
      checkRun({ id: '3', conclusion: 'FAILURE', status: 'COMPLETED' }),
      checkRun({ id: '4', conclusion: null, status: 'IN_PROGRESS' }),
      checkRun({ id: '5', conclusion: null, status: 'QUEUED' }),
      checkRun({ id: '6', conclusion: 'SKIPPED', status: 'COMPLETED' }),
    ]
    expect(computeCiSummary(runs)).toEqual({ total: 6, passed: 2, failed: 1, inProgress: 2, other: 1 })
    expect(formatCiSummary(runs)).toBe('CI：2 通过 · 1 失败 · 2 进行中 · 1 其他')
    expect(formatCiSummary([])).toBe('暂无检查项')
    expect(formatCiSummary([checkRun()])).toBe('CI：0 通过 · 1 失败 · 0 进行中')
    expect(countUnresolvedReviewThreads([thread({ id: 'a' }), thread({ id: 'b', isResolved: true })])).toBe(1)
  })

  it('URL 查询参数解析/序列化：上下文成对、tab/state/labels 恢复与非法值回退', () => {
    const parsed = parseGitHubTrackerSearchParams(
      '?controllerId=ctrl-1&workingDirectoryId=wd-1&repo=owner/repo&tab=pulls&state=CLOSED&labels=bug,p1',
    )
    expect(parsed).toEqual({
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      tab: 'pulls',
      repo: 'owner/repo',
      state: 'CLOSED',
      labels: ['bug', 'p1'],
    })
    const serialized = serializeGitHubTrackerSearchParams(parsed)
    expect(parseGitHubTrackerSearchParams(serialized)).toEqual(parsed)
    expect(parseGitHubTrackerSearchParams('?controllerId=only-one&workingDirectoryId=&tab=unknown&state=BAD&repo=bad repo')).toEqual({
      controllerId: null,
      workingDirectoryId: null,
      tab: 'issues',
      repo: null,
      state: 'OPEN',
      labels: [],
    })
    expect(parseGitHubTrackerSearchParams('?labels=a&labels=a,b&repo=owner/repo').labels).toEqual(['a', 'b'])
  })

  it('反馈草稿键按会话/项目 PR 隔离（含仓库与 PR 号，同会话换 PR/仓库不串草稿）', () => {
    const sessionKey = prFeedbackDraftKey({ sessionId: 'sess-1', repoFullName: 'Owner/Repo', pullRequestNumber: 42 })
    const sessionOtherPr = prFeedbackDraftKey({ sessionId: 'sess-1', repoFullName: 'Owner/Repo', pullRequestNumber: 43 })
    const sessionOtherRepo = prFeedbackDraftKey({ sessionId: 'sess-1', repoFullName: 'Owner/Other', pullRequestNumber: 42 })
    const otherSession = prFeedbackDraftKey({ sessionId: 'sess-2', repoFullName: 'Owner/Repo', pullRequestNumber: 42 })
    const projectKey = prFeedbackDraftKey({ repoFullName: 'Owner/Repo', pullRequestNumber: 42 })
    const otherPrKey = prFeedbackDraftKey({ repoFullName: 'Owner/Repo', pullRequestNumber: 43 })
    expect(sessionKey).toBe('zag:github-pr-feedback-draft:session:sess-1:repo:owner/repo:pr:42')
    expect(sessionKey).not.toBe(sessionOtherPr)
    expect(sessionKey).not.toBe(sessionOtherRepo)
    expect(sessionKey).not.toBe(otherSession)
    expect(projectKey).toBe('zag:github-pr-feedback-draft:repo:owner/repo:pr:42')
    expect(projectKey).not.toBe(otherPrKey)
    expect(projectKey).not.toBe(sessionKey)
  })

  it('PR URL 解析仓库与目标会话中文状态文案', () => {
    expect(parseRepoFullNameFromPullRequestUrl('https://github.com/Owner/Repo/pull/42')).toBe('Owner/Repo')
    expect(parseRepoFullNameFromPullRequestUrl('https://github.com/Owner/Repo/pull/42/files')).toBe('Owner/Repo')
    expect(parseRepoFullNameFromPullRequestUrl('https://gitlab.com/owner/repo/pull/42')).toBeNull()
    expect(parseRepoFullNameFromPullRequestUrl('not-a-url')).toBeNull()
    expect(parseRepoFullNameFromPullRequestUrl(null)).toBeNull()
    expect(prTargetSessionStatusLabel('idling')).toBe('空闲')
    expect(prTargetSessionStatusLabel('running')).toBe('运行中')
    expect(prTargetSessionStatusLabel('unexpected')).toBe('未知状态')
  })

  it('只读原因优先级：ended > SessionReadOnlyReason > workspaceReadOnly > 可写', () => {
    expect(resolvePrFeedbackReadOnlyReason({ sessionStatus: 'ended', workspaceReadOnly: true })).toContain('已结束')
    expect(
      resolvePrFeedbackReadOnlyReason({
        sessionStatus: 'running',
        readOnlyReason: 'CLOUD_HOST_DESTROYED',
        workspaceReadOnly: true,
      }),
    ).toContain('云容器已销毁')
    expect(
      resolvePrFeedbackReadOnlyReason({ sessionStatus: 'running', readOnlyReason: 'WORKGROUP_MEMBER_FAILED' }),
    ).toContain('会话已中断')
    expect(resolvePrFeedbackReadOnlyReason({ sessionStatus: 'running', workspaceReadOnly: true })).toBe(
      '当前工作区只读，无法回传反馈',
    )
    expect(resolvePrFeedbackReadOnlyReason({ sessionStatus: 'running' })).toBeNull()
    expect(EMPTY_PR_FEEDBACK_SELECTION).toEqual({ checkRunIds: [], reviewThreadIds: [] })
  })

  it('目标会话过滤与默认分支匹配：仅同一控制器 + 工作目录，无上下文不返回候选', () => {
    const sessions = [
      session({ id: 'ended', status: 'ended' }),
      session({ id: 'archived', archived: true }),
      session({ id: 'readonly', readOnlyReason: 'WORKSPACE_MISSING' }),
      session({ id: 'other-wd', workingDirectoryId: 'wd-2' }),
      session({ id: 'missing-wd', workingDirectoryId: null }),
      session({ id: 'other-controller', controllerId: 'ctrl-2', workingDirectoryId: 'wd-1' }),
      session({ id: 'match', worktreeBranch: 'feat/pr', workingDirectoryId: 'wd-1' }),
      session({ id: 'first', worktreeBranch: 'feat/other', workingDirectoryId: 'wd-1' }),
    ]
    const filtered = filterPrTargetSessions(sessions, { workingDirectoryId: 'wd-1', controllerId: 'ctrl-1' })
    expect(filtered.map((item) => item.id)).toEqual(['match', 'first'])
    expect(selectDefaultTargetSession(filtered, 'feat/pr')?.id).toBe('match')
    expect(selectDefaultTargetSession(filtered, 'feat/none')?.id).toBe('match')
    expect(selectDefaultTargetSession([], 'feat/pr')).toBeNull()

    // 全局 /github 入口（无上下文）不返回不受限候选
    expect(filterPrTargetSessions(sessions, {})).toEqual([])
    expect(filterPrTargetSessions(sessions, { controllerId: null, workingDirectoryId: null })).toEqual([])
    // 缺少任一上下文维度也不放宽范围
    expect(filterPrTargetSessions(sessions, { workingDirectoryId: 'wd-1' })).toEqual([])
    expect(filterPrTargetSessions(sessions, { controllerId: 'ctrl-1' })).toEqual([])
  })

  it('formatFetchedAt 安全处理 ISO/非法/空值', () => {
    expect(formatFetchedAt('2026-12-24T03:00:00.000Z')).not.toContain('T03')
    expect(formatFetchedAt('not-a-date')).toBe('not-a-date')
    expect(formatFetchedAt(null)).toBe('时间未知')
  })
})
