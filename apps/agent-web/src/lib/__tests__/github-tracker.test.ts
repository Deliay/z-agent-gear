import { describe, expect, it } from 'vitest'
import {
  EMPTY_PR_FEEDBACK_SELECTION,
  FILTER_LABEL_LENGTH_ERROR,
  FILTER_LABEL_MAX_ERROR,
  TRACKER_LABEL_MAX_CHARS,
  applyFilterLabelToggle,
  buildLabelLookup,
  buildLabelLookupFromIssues,
  checkConclusionLabel,
  computeCiSummary,
  countUnresolvedReviewThreads,
  filterPrTargetSessions,
  filterRepoLabels,
  formatCiSummary,
  formatFetchedAt,
  isLabelSelected,
  isSameLabel,
  isSelectableCheckRun,
  isSelectableReviewThread,
  issueStateVisual,
  labelCharLength,
  labelNameKey,
  parseGitHubTrackerSearchParams,
  parseRepoFullNameFromPullRequestUrl,
  prFeedbackDraftKey,
  prTargetSessionStatusLabel,
  pullRequestStateVisual,
  reconcileSelection,
  resolveFilterLabelColor,
  resolveLabelDotColor,
  resolvePrFeedbackReadOnlyReason,
  selectDefaultTargetSession,
  serializeGitHubTrackerSearchParams,
  sourceLabel,
  validateLabelDraft,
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

describe('github-tracker label helpers', () => {
  it('Unicode code point 长度与大小写不敏感键：emoji 代理对按 1 字符计数', () => {
    const emoji50 = '😀'.repeat(TRACKER_LABEL_MAX_CHARS)
    const emoji51 = '😀'.repeat(TRACKER_LABEL_MAX_CHARS + 1)
    expect(emoji50.length).toBe(100)
    expect(labelCharLength(`  ${emoji50}  `)).toBe(50)
    expect(labelCharLength(emoji51)).toBe(51)
    expect(labelNameKey('  Bug  ')).toBe('bug')
    expect(isSameLabel('BUG', 'bug')).toBe(true)
    expect(isLabelSelected(['BUG'], 'bug')).toBe(true)
    expect(isLabelSelected(['p1'], 'bug')).toBe(false)
  })

  it('深链 labels 大小写不敏感去重保留首次、Unicode 长度过滤与逗号格式兼容', () => {
    const emoji50 = '😀'.repeat(50)
    const emoji51 = '😀'.repeat(51)
    const parsed = parseGitHubTrackerSearchParams(
      `?labels=BUG,bug,p1,${encodeURIComponent(emoji50)},${encodeURIComponent(emoji51)},P1`,
    )
    expect(parsed.labels).toEqual(['BUG', 'p1', emoji50])
    expect(parseGitHubTrackerSearchParams('?labels=bug,p1').labels).toEqual(['bug', 'p1'])
    expect(
      serializeGitHubTrackerSearchParams({
        controllerId: null,
        workingDirectoryId: null,
        tab: 'issues',
        repo: 'owner/repo',
        state: 'OPEN',
        labels: ['BUG', 'p1'],
      }),
    ).toContain('labels=BUG%2Cp1')
  })

  it('filterRepoLabels 按名称/描述大小写不敏感包含过滤，空关键字保持原顺序', () => {
    const labels = [
      { name: 'beta', color: '00aaff', description: '性能优化' },
      { name: 'Alpha', color: 'd73a4a', description: '缺陷修复' },
      { name: 'docs', color: null, description: null },
    ]
    expect(filterRepoLabels(labels, '')).toEqual(labels)
    expect(filterRepoLabels(labels, '  ')).toEqual(labels)
    expect(filterRepoLabels(labels, 'BUG').map((label) => label.name)).toEqual([])
    expect(filterRepoLabels(labels, 'ALP').map((label) => label.name)).toEqual(['Alpha'])
    expect(filterRepoLabels(labels, '性能').map((label) => label.name)).toEqual(['beta'])
    expect(filterRepoLabels(labels, '不存在的描述')).toEqual([])
  })

  it('颜色归一/lookup 构建：大小写不敏感、重复保留首个、非法色值中性回退', () => {
    expect(resolveLabelDotColor('ABCDEF')).toBe('#abcdef')
    expect(resolveLabelDotColor('#00aAff')).toBe('#00aaff')
    expect(resolveLabelDotColor('red')).toBeNull()
    expect(resolveLabelDotColor('12345')).toBeNull()
    expect(resolveLabelDotColor('abcdef0')).toBeNull()
    expect(resolveLabelDotColor(null)).toBeNull()

    const lookup = buildLabelLookup([
      { name: 'Bug', color: 'ABCDEF', description: 'first' },
      { name: 'bug', color: '000000', description: 'duplicate' },
      { name: 'p1', color: 'red', description: null },
    ])
    expect(lookup.get('bug')).toEqual({ name: 'Bug', color: 'ABCDEF', description: 'first' })
    expect(resolveFilterLabelColor('BUG', lookup)).toBe('#abcdef')
    expect(resolveFilterLabelColor('p1', lookup)).toBeNull()
    expect(resolveFilterLabelColor('unknown', lookup)).toBeNull()

    const fromIssues = buildLabelLookupFromIssues([
      { labels: [{ name: 'bug', color: 'FF0000', description: null }] },
      { labels: [{ name: 'BUG', color: '000000', description: 'dup' }] },
      { title: 'pull request without labels' },
    ])
    expect(fromIssues.get('bug')).toEqual({ name: 'bug', color: 'FF0000', description: null })
    expect(resolveFilterLabelColor('Bug', fromIssues)).toBe('#ff0000')
  })

  it('applyFilterLabelToggle：点击切换、精确匹配复用仓库标签大小写、上限与长度校验', () => {
    expect(applyFilterLabelToggle([], '  ')).toEqual({ labels: [], error: null, action: 'unchanged' })
    expect(applyFilterLabelToggle([], 'bug')).toEqual({ labels: ['bug'], error: null, action: 'added' })
    expect(applyFilterLabelToggle(['bug'], 'BUG')).toEqual({ labels: [], error: null, action: 'removed' })
    expect(
      applyFilterLabelToggle([], 'BUG', [{ name: 'bug', color: 'd73a4a', description: null }]),
    ).toEqual({ labels: ['bug'], error: null, action: 'added' })

    const ten = Array.from({ length: 10 }, (_, index) => `label-${index}`)
    expect(applyFilterLabelToggle(ten, 'new-label')).toEqual({
      labels: ten,
      error: FILTER_LABEL_MAX_ERROR,
      action: 'unchanged',
    })
    // 达到上限仍允许取消已选标签（移除不受上限限制）
    expect(applyFilterLabelToggle(ten, 'LABEL-0')).toEqual({
      labels: ten.slice(1),
      error: null,
      action: 'removed',
    })
    const tooLong = '😀'.repeat(51)
    expect(applyFilterLabelToggle([], tooLong)).toEqual({
      labels: [],
      error: FILTER_LABEL_LENGTH_ERROR,
      action: 'unchanged',
    })
    expect(applyFilterLabelToggle([], '😀'.repeat(50)).action).toBe('added')
  })

  it('validateLabelDraft：手输兜底、精确匹配已有标签切换、自定义重复保持与校验提示', () => {
    const repoLabels = [
      { name: 'bug', color: 'd73a4a', description: null },
      { name: 'P1', color: '00aaff', description: null },
    ]
    expect(validateLabelDraft('  ', [], repoLabels)).toEqual({
      labels: [],
      error: null,
      action: 'unchanged',
    })
    // 与仓库标签名称完全匹配（忽略大小写）→ 切换已有标签（复用仓库大小写）
    expect(validateLabelDraft('BUG', [], repoLabels)).toEqual({
      labels: ['bug'],
      error: null,
      action: 'added',
    })
    expect(validateLabelDraft('bug', ['BUG'], repoLabels)).toEqual({
      labels: [],
      error: null,
      action: 'removed',
    })
    // 自定义新标签
    expect(validateLabelDraft('custom', [], repoLabels)).toEqual({
      labels: ['custom'],
      error: null,
      action: 'added',
    })
    // 自定义标签与已选大小写不敏感同名：保持已有筛选不重复添加、不报错
    expect(validateLabelDraft('CUSTOM', ['custom'], repoLabels)).toEqual({
      labels: ['custom'],
      error: null,
      action: 'unchanged',
    })
    const tooLong = '长'.repeat(51)
    expect(validateLabelDraft(tooLong, [], repoLabels)).toEqual({
      labels: [],
      error: FILTER_LABEL_LENGTH_ERROR,
      action: 'unchanged',
    })
    const ten = Array.from({ length: 10 }, (_, index) => `custom-${index}`)
    expect(validateLabelDraft('eleven', ten, repoLabels)).toEqual({
      labels: ten,
      error: FILTER_LABEL_MAX_ERROR,
      action: 'unchanged',
    })
  })
})
