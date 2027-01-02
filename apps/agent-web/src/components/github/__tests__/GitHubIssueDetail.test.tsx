import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import GitHubIssueDetail from '../GitHubIssueDetail'
import type { RepoIssueDetailData } from '@/lib/github-tracker'

function makeDetail(overrides: Partial<RepoIssueDetailData> = {}): RepoIssueDetailData {
  return {
    repoFullName: 'owner/repo',
    source: 'GITHUB_APP',
    fetchedAt: '2026-12-24T03:00:00.000Z',
    body: 'Issue body **markdown**\n\n<script>window.__pwned = true</script>',
    commentsTruncated: false,
    issue: {
      id: 'issue-1',
      repoFullName: 'owner/repo',
      number: 42,
      title: '修复登录问题',
      state: 'OPEN',
      authorLogin: 'alice',
      authorAvatarUrl: null,
      labels: [{ name: 'bug', color: 'ff0000', description: '缺陷' }],
      commentCount: 1,
      createdAt: '2026-12-23T01:00:00.000Z',
      updatedAt: '2026-12-24T01:00:00.000Z',
      url: 'https://github.com/owner/repo/issues/42',
    },
    comments: [
      {
        id: 'c-2',
        authorLogin: 'bob',
        authorAvatarUrl: null,
        body: '第二条评论',
        createdAt: '2026-12-24T02:00:00.000Z',
        updatedAt: '2026-12-24T02:00:00.000Z',
        url: 'https://github.com/owner/repo/issues/42#issuecomment-2',
      },
      {
        id: 'c-1',
        authorLogin: null,
        authorAvatarUrl: null,
        body: '第一条评论',
        createdAt: '2026-12-24T01:00:00.000Z',
        updatedAt: '2026-12-24T01:00:00.000Z',
        url: null,
      },
    ],
    ...overrides,
  }
}

describe('GitHubIssueDetail', () => {
  it('展示 Issue 基础信息/Markdown 正文/按时间升序评论与外链安全属性', () => {
    const { container } = render(<GitHubIssueDetail detail={makeDetail()} onCreateSession={vi.fn()} />)

    expect(screen.getByTestId('github-issue-title')).toHaveTextContent('修复登录问题')
    expect(screen.getByTestId('github-issue-state')).toHaveTextContent('Open')
    expect(screen.getByTestId('github-issue-author')).toHaveTextContent('alice')
    expect(screen.getByText('bug')).toBeInTheDocument()
    expect(screen.getByTestId('github-issue-body')).toHaveTextContent('Issue body')
    const comments = screen.getAllByTestId('github-issue-comment')
    expect(comments[0]).toHaveTextContent('第一条评论')
    expect(comments[0]).toHaveTextContent('未知作者')
    expect(comments[1]).toHaveTextContent('第二条评论')
    const link = screen.getByTestId('github-issue-external-link')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByTestId('github-issue-source')).toHaveTextContent('平台 GitHub 授权')
    // 危险 HTML 不执行也不注入 script 元素
    expect(container.querySelector('script')).toBeNull()
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined()
  })

  it('Closed Issue 展示已关闭提示且仍可创建会话', () => {
    const onCreateSession = vi.fn()
    const detail = makeDetail({
      issue: { ...makeDetail().issue, state: 'CLOSED' },
    })
    render(<GitHubIssueDetail detail={detail} onCreateSession={onCreateSession} />)

    expect(screen.getByTestId('github-issue-closed-notice')).toHaveTextContent('该 Issue 当前为已关闭状态')
    fireEvent.click(screen.getByTestId('github-issue-create-session'))
    expect(onCreateSession).toHaveBeenCalledWith(detail)
  })

  it('只读/禁用原因时禁用创建会话按钮并说明原因', () => {
    render(
      <GitHubIssueDetail
        detail={makeDetail()}
        readOnly
        createDisabledReason="当前工作区只读，无法创建会话"
        onCreateSession={vi.fn()}
      />,
    )
    expect(screen.getByTestId('github-issue-create-session')).toBeDisabled()
    expect(screen.getByTestId('github-issue-create-disabled-reason')).toHaveTextContent(
      '当前工作区只读，无法创建会话',
    )
  })

  it('提交中禁用创建按钮；评论截断时提示前往 GitHub 查看全部', () => {
    render(
      <GitHubIssueDetail
        detail={makeDetail({ commentsTruncated: true })}
        creating
        onCreateSession={vi.fn()}
      />,
    )
    expect(screen.getByTestId('github-issue-create-session')).toBeDisabled()
    expect(screen.getByTestId('github-issue-create-session')).toHaveTextContent('创建中')
    expect(screen.getByTestId('github-issue-comments-truncated')).toHaveTextContent('前往 GitHub 查看全部')
  })

  it('刷新按钮与刷新错误提示可见', () => {
    const onRefresh = vi.fn()
    render(
      <GitHubIssueDetail
        detail={makeDetail()}
        onCreateSession={vi.fn()}
        onRefresh={onRefresh}
        refreshError="GitHub 请求过于频繁，请稍后重试"
      />,
    )
    fireEvent.click(screen.getByTestId('github-issue-refresh'))
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('github-issue-refresh-error')).toHaveTextContent('GitHub 请求过于频繁')
  })

  it('存在 onCreateWorkflow 时展示「创建工作流」按钮并回传 detail', () => {
    const detail = makeDetail()
    const onCreateWorkflow = vi.fn()
    render(
      <GitHubIssueDetail detail={detail} onCreateSession={vi.fn()} onCreateWorkflow={onCreateWorkflow} />,
    )
    const button = screen.getByTestId('github-issue-create-workflow')
    expect(button).toHaveTextContent('创建工作流')
    expect(button).toBeEnabled()
    fireEvent.click(button)
    expect(onCreateWorkflow).toHaveBeenCalledWith(detail)
  })

  it('只读/禁用原因时创建工作流按钮禁用并展示区分文案，忙碌态互不阻塞', () => {
    const { rerender } = render(
      <GitHubIssueDetail
        detail={makeDetail()}
        readOnly
        createDisabledReason="当前工作区只读，无法创建会话"
        createWorkflowDisabledReason="当前工作区只读，无法创建工作流"
        onCreateSession={vi.fn()}
        onCreateWorkflow={vi.fn()}
      />,
    )
    expect(screen.getByTestId('github-issue-create-session')).toBeDisabled()
    expect(screen.getByTestId('github-issue-create-workflow')).toBeDisabled()
    expect(screen.getByTestId('github-issue-create-disabled-reason')).toHaveTextContent(
      '当前工作区只读，无法创建会话',
    )
    expect(screen.getByTestId('github-issue-create-workflow-disabled-reason')).toHaveTextContent(
      '当前工作区只读，无法创建工作流',
    )

    rerender(
      <GitHubIssueDetail
        detail={makeDetail()}
        creatingWorkflow
        onCreateSession={vi.fn()}
        onCreateWorkflow={vi.fn()}
      />,
    )
    expect(screen.getByTestId('github-issue-create-workflow')).toBeDisabled()
    expect(screen.getByTestId('github-issue-create-workflow')).toHaveTextContent('创建中')
    expect(screen.getByTestId('github-issue-create-session')).toBeEnabled()

    rerender(
      <GitHubIssueDetail
        detail={makeDetail()}
        creating
        onCreateSession={vi.fn()}
        onCreateWorkflow={vi.fn()}
      />,
    )
    expect(screen.getByTestId('github-issue-create-session')).toBeDisabled()
    expect(screen.getByTestId('github-issue-create-workflow')).toBeEnabled()
  })
})
