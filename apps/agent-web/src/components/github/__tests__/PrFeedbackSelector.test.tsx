import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import PrFeedbackSelector, { type PrFeedbackSelectorProps } from '../PrFeedbackSelector'
import {
  EMPTY_PR_FEEDBACK_SELECTION,
  PR_FEEDBACK_MAX_INSTRUCTION_LENGTH,
  type PrFeedbackSelection,
  type PrTargetSession,
  type RepoPullRequestDetailData,
} from '@/lib/github-tracker'

const mockToast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast: mockToast }))

function makeDetail(overrides: Partial<RepoPullRequestDetailData> = {}): RepoPullRequestDetailData {
  return {
    repoFullName: 'owner/repo',
    source: 'GITHUB_APP',
    fetchedAt: '2026-12-24T03:00:00.000Z',
    body: '',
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
      title: 'PR',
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
      { id: 'fail', name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
      { id: 'ok', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
      { id: 'run', name: 'e2e', status: 'IN_PROGRESS', conclusion: null, summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
    ],
    reviewThreads: [
      { id: 'open', path: 'src/a.ts', line: 1, side: 'RIGHT', diffHunk: '', body: 'x', authorLogin: 'bob', isResolved: false, isOutdated: false, url: null, comments: [] },
      { id: 'resolved', path: 'src/b.ts', line: 2, side: 'RIGHT', diffHunk: '', body: 'y', authorLogin: 'bob', isResolved: true, isOutdated: false, url: null, comments: [] },
    ],
    ...overrides,
  }
}

const targetSessions: PrTargetSession[] = [
  { id: 'sess-1', title: '修复会话', status: 'idling', controllerId: 'ctrl-1', controllerName: '本机', workingDirectoryId: 'wd-1', worktreeBranch: 'feat/x', archived: false, readOnlyReason: null },
  { id: 'sess-2', title: '其他会话', status: 'running', controllerId: 'ctrl-1', controllerName: '本机', workingDirectoryId: 'wd-1', worktreeBranch: 'feat/y', archived: false, readOnlyReason: null },
]

type HarnessProps = Omit<PrFeedbackSelectorProps, 'selection' | 'onSelectionChange'> & {
  initialSelection?: PrFeedbackSelection
  onSelectionChange?: (next: PrFeedbackSelection) => void
}

function Harness({
  initialSelection = EMPTY_PR_FEEDBACK_SELECTION,
  onSelectionChange,
  ...props
}: HarnessProps) {
  const [selection, setSelection] = useState(initialSelection)
  return (
    <PrFeedbackSelector
      {...props}
      selection={selection}
      onSelectionChange={(next) => {
        setSelection(next)
        onSelectionChange?.(next)
      }}
    />
  )
}

describe('PrFeedbackSelector', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
  })

  it('全选未解决反馈/取消全选与已选数量；无选择且无说明时禁用按钮', () => {
    render(
      <Harness
        detail={makeDetail()}
        draftKey="draft-key"
        onDispatch={vi.fn()}
      />,
    )
    expect(screen.getByTestId('pr-feedback-queue')).toBeDisabled()
    expect(screen.getByTestId('pr-feedback-steer')).toBeDisabled()
    expect(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 0 项')

    fireEvent.click(screen.getByTestId('pr-feedback-select-all'))
    expect(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 2 项')
    expect(screen.getByTestId('pr-feedback-select-all')).toHaveTextContent('取消全选')
    expect(screen.getByTestId('pr-feedback-queue')).not.toBeDisabled()

    fireEvent.click(screen.getByTestId('pr-feedback-select-all'))
    expect(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 0 项')
  })

  it('补充说明 2000 字符上限并持久化草稿（刷新/切换不丢），成功回传后清空勾选与草稿', async () => {
    const onDispatch = vi.fn().mockResolvedValue({})
    const onSuccess = vi.fn()
    const draftKey = 'zag:github-pr-feedback-draft:session:sess-1'
    render(
      <Harness
        detail={makeDetail()}
        draftKey={draftKey}
        onDispatch={onDispatch}
        onSuccess={onSuccess}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: ['open'] }}
      />,
    )
    const textarea = screen.getByTestId('pr-feedback-instruction')
    expect(textarea).toHaveAttribute('maxlength', String(PR_FEEDBACK_MAX_INSTRUCTION_LENGTH))
    fireEvent.change(textarea, { target: { value: '请先修复失败检查' } })
    expect(localStorage.getItem(draftKey)).toBe('请先修复失败检查')
    expect(screen.getByTestId('pr-feedback-instruction-count')).toHaveTextContent('8/2000')

    fireEvent.click(screen.getByTestId('pr-feedback-queue'))
    await waitFor(() => expect(onDispatch).toHaveBeenCalledTimes(1))
    expect(onDispatch).toHaveBeenCalledWith({
      deliveryMode: 'QUEUE',
      customInstruction: '请先修复失败检查',
      checkRunIds: ['fail'],
      reviewThreadIds: ['open'],
    })
    await waitFor(() => expect(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 0 项'))
    expect(screen.getByTestId('pr-feedback-instruction')).toHaveValue('')
    expect(localStorage.getItem(draftKey)).toBeNull()
    expect(onSuccess).toHaveBeenCalledWith('QUEUE')
    expect(mockToast.success).toHaveBeenCalledWith('已加入队列并发送反馈')
  })

  it('立即纠偏以 STEER 投递', async () => {
    const onDispatch = vi.fn().mockResolvedValue({})
    render(
      <Harness
        detail={makeDetail()}
        draftKey="steer-key"
        onDispatch={onDispatch}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: [] }}
      />,
    )
    fireEvent.click(screen.getByTestId('pr-feedback-steer'))
    await waitFor(() =>
      expect(onDispatch).toHaveBeenCalledWith(
        expect.objectContaining({ deliveryMode: 'STEER', customInstruction: null }),
      ),
    )
  })

  it('展示具体只读原因并禁用两按钮（不是仅置灰）', () => {
    render(
      <Harness
        detail={makeDetail()}
        draftKey="ro-key"
        readOnlyReason="会话已结束，仅供只读回看"
        onDispatch={vi.fn()}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: [] }}
      />,
    )
    expect(screen.getByTestId('pr-feedback-readonly-reason')).toHaveTextContent('会话已结束，仅供只读回看')
    expect(screen.getByTestId('pr-feedback-queue')).toBeDisabled()
    expect(screen.getByTestId('pr-feedback-steer')).toBeDisabled()
    expect(screen.getByTestId('pr-feedback-queue')).toHaveAttribute('title', '会话已结束，仅供只读回看')
  })

  it('项目 PR 目标会话选择器：候选展示/切换/无候选禁用并引导', () => {
    const onTargetChange = vi.fn()
    const { rerender } = render(
      <Harness
        detail={makeDetail()}
        draftKey="project-key"
        onDispatch={vi.fn()}
        showTargetSelector
        targetSessions={targetSessions}
        targetSessionId="sess-1"
        onTargetSessionChange={onTargetChange}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: [] }}
      />,
    )
    const select = screen.getByTestId('pr-feedback-target-session')
    const options = within(select).getAllByRole('option')
    expect(options).toHaveLength(3)
    expect(options[1]).toHaveTextContent('修复会话 · feat/x · 空闲')
    expect(options[1]).not.toHaveTextContent('idling')
    expect(options[2]).toHaveTextContent('其他会话 · feat/y · 运行中')
    fireEvent.change(select, { target: { value: 'sess-2' } })
    expect(onTargetChange).toHaveBeenCalledWith('sess-2')

    rerender(
      <Harness
        detail={makeDetail()}
        draftKey="project-key"
        onDispatch={vi.fn()}
        showTargetSelector
        targetSessions={[]}
        targetSessionId={null}
        onTargetSessionChange={onTargetChange}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: [] }}
      />,
    )
    expect(screen.getByTestId('pr-feedback-target-empty')).toHaveTextContent('请先打开与 PR 分支匹配的会话')
    expect(screen.getByTestId('pr-feedback-queue')).toBeDisabled()
  })

  it('目标会话加载失败展示内联错误与重试，而不是无候选引导', () => {
    const onRefreshTarget = vi.fn()
    render(
      <Harness
        detail={makeDetail()}
        draftKey="target-error-key"
        onDispatch={vi.fn()}
        showTargetSelector
        targetSessions={[]}
        targetSessionsError="GitHub 请求失败，请稍后重试"
        onRefreshTargetSessions={onRefreshTarget}
        targetSessionId={null}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: [] }}
      />,
    )
    expect(screen.getByTestId('pr-feedback-target-error')).toHaveTextContent('GitHub 请求失败，请稍后重试')
    expect(screen.queryByTestId('pr-feedback-target-empty')).toBeNull()
    expect(screen.getByTestId('pr-feedback-queue')).toBeDisabled()
    expect(screen.getByTestId('pr-feedback-disabled-reason')).toHaveTextContent('目标会话加载失败，请重试')
    fireEvent.click(screen.getByTestId('pr-feedback-target-retry'))
    expect(onRefreshTarget).toHaveBeenCalledTimes(1)
  })

  it('GITHUB_FEEDBACK_STALE 提示并自动刷新详情；QUEUE_FULL 保留勾选与草稿', async () => {
    const onRefresh = vi.fn()
    const staleError = {
      graphQLErrors: [{ message: 'stale', extensions: { code: 'GITHUB_FEEDBACK_STALE' } }],
    }
    const onDispatch = vi.fn().mockRejectedValueOnce(staleError)
    render(
      <Harness
        detail={makeDetail()}
        draftKey="stale-key"
        onDispatch={onDispatch}
        onRefresh={onRefresh}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: ['open'] }}
      />,
    )
    fireEvent.click(screen.getByTestId('pr-feedback-queue'))
    await waitFor(() => expect(screen.getByTestId('pr-feedback-stale-notice')).toHaveTextContent('所选反馈已更新或已解决'))
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('pr-feedback-selected-count')).toHaveTextContent('已选 2 项')

    const queueFullError = new Error('queue is full')
    onDispatch.mockRejectedValueOnce(queueFullError)
    render(
      <Harness
        detail={makeDetail()}
        draftKey="queue-full-key"
        onDispatch={onDispatch}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: [] }}
      />,
    )
    const secondInstruction = screen.getAllByTestId('pr-feedback-instruction')[1]
    fireEvent.change(secondInstruction, { target: { value: '保留草稿' } })
    fireEvent.click(screen.getAllByTestId('pr-feedback-queue')[1])
    await waitFor(() =>
      expect(screen.getAllByTestId('pr-feedback-error')[0]).toHaveTextContent('待发队列已满（最多 20 条）'),
    )
    expect(screen.getAllByTestId('pr-feedback-selected-count')[1]).toHaveTextContent('已选 1 项')
    expect(secondInstruction).toHaveValue('保留草稿')
    expect(screen.getAllByTestId('pr-feedback-queue')[1]).not.toBeDisabled()
  })

  it('权限不足回传失败展示授权更新链接（优先 extension，缺失用兜底）；非权限错误不展示链接', async () => {
    const fallback = 'https://github.com/settings/installations/123'
    const scopeError = {
      graphQLErrors: [
        {
          message: 'forbidden',
          extensions: {
            code: 'GITHUB_SCOPE_INSUFFICIENT',
            managementUrl: 'https://github.com/settings/installations/ext',
          },
        },
      ],
    }
    const onDispatch = vi.fn().mockRejectedValueOnce(scopeError)
    const first = render(
      <Harness
        detail={makeDetail()}
        draftKey="scope-link-key"
        managementUrlFallback={fallback}
        onDispatch={onDispatch}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: [] }}
      />,
    )
    fireEvent.click(screen.getByTestId('pr-feedback-queue'))
    const link = await screen.findByTestId('pr-feedback-management-link')
    expect(link).toHaveAttribute('href', 'https://github.com/settings/installations/ext')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    first.unmount()

    const fallbackDispatch = vi.fn().mockRejectedValueOnce({
      graphQLErrors: [{ message: 'forbidden', extensions: { code: 'GITHUB_SCOPE_INSUFFICIENT' } }],
    })
    const second = render(
      <Harness
        detail={makeDetail()}
        draftKey="scope-fallback-key"
        managementUrlFallback={fallback}
        onDispatch={fallbackDispatch}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: [] }}
      />,
    )
    fireEvent.click(screen.getByTestId('pr-feedback-queue'))
    expect(await screen.findByTestId('pr-feedback-management-link')).toHaveAttribute('href', fallback)
    second.unmount()

    const rateDispatch = vi.fn().mockRejectedValueOnce({
      graphQLErrors: [
        {
          message: 'rate',
          extensions: {
            code: 'GITHUB_RATE_LIMITED',
            retryAfterSeconds: 9,
            managementUrl: fallback,
          },
        },
      ],
    })
    render(
      <Harness
        detail={makeDetail()}
        draftKey="rate-no-link-key"
        managementUrlFallback={fallback}
        onDispatch={rateDispatch}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: [] }}
      />,
    )
    fireEvent.click(screen.getByTestId('pr-feedback-queue'))
    const error = await screen.findByTestId('pr-feedback-error')
    expect(error).toHaveTextContent('GitHub 请求过于频繁')
    expect(within(error).queryByTestId('pr-feedback-management-link')).toBeNull()
  })

  it('详情刷新后自动取消失效勾选并提示', async () => {
    const onSelectionChange = vi.fn()
    render(
      <Harness
        detail={makeDetail()}
        draftKey="reconcile-key"
        onDispatch={vi.fn()}
        onSelectionChange={onSelectionChange}
        initialSelection={{ checkRunIds: ['fail', 'gone'], reviewThreadIds: ['open'] }}
      />,
    )
    await waitFor(() => expect(onSelectionChange).toHaveBeenCalledWith({ checkRunIds: ['fail'], reviewThreadIds: ['open'] }))
    expect(screen.getByTestId('pr-feedback-removed-notice')).toHaveTextContent('已自动取消 1 项')
  })

  it('GITHUB_FEEDBACK_STALE 提示在刷新取回新详情后自动清除', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    const onDispatch = vi
      .fn()
      .mockRejectedValue({ graphQLErrors: [{ message: 'stale', extensions: { code: 'GITHUB_FEEDBACK_STALE' } }] })
    const { rerender } = render(
      <Harness
        detail={makeDetail()}
        draftKey="stale-clear-key"
        onDispatch={onDispatch}
        onRefresh={onRefresh}
        initialSelection={{ checkRunIds: ['fail'], reviewThreadIds: ['open'] }}
      />,
    )
    fireEvent.click(screen.getByTestId('pr-feedback-queue'))
    await waitFor(() => expect(screen.getByTestId('pr-feedback-stale-notice')).toBeInTheDocument())
    expect(onRefresh).toHaveBeenCalledTimes(1)

    const refreshed = makeDetail({
      fetchedAt: '2026-12-24T04:00:00.000Z',
      checkRuns: [
        { id: 'fail', name: 'unit', status: 'COMPLETED', conclusion: 'FAILURE', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
        { id: 'new-fail', name: 'build', status: 'COMPLETED', conclusion: 'FAILURE', summary: null, failureExcerpt: null, url: null, startedAt: null, completedAt: null },
      ],
    })
    rerender(
      <Harness
        detail={refreshed}
        draftKey="stale-clear-key"
        onDispatch={onDispatch}
        onRefresh={onRefresh}
        initialSelection={{ checkRunIds: ['fail', 'new-fail'], reviewThreadIds: [] }}
      />,
    )
    await waitFor(() => expect(screen.queryByTestId('pr-feedback-stale-notice')).toBeNull())
    expect(screen.queryByTestId('pr-feedback-error')).toBeNull()
  })
})
