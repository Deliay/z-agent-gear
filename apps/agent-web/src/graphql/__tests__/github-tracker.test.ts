import { describe, expect, it } from 'vitest'
import { print } from 'graphql'
import {
  CREATE_SESSION_FROM_ISSUE,
  DISPATCH_PR_FEEDBACK_TO_SESSION,
  PR_FEEDBACK_TARGET_SESSIONS,
  REPO_LABELS,
  REPO_ISSUES,
  REPO_ISSUE_DETAIL,
  REPO_PULL_REQUESTS,
  REPO_PULL_REQUEST_DETAIL,
  SESSION_PULL_REQUEST_DETAILS,
  WORKING_DIRECTORY_GITHUB_REPO,
} from '../github-tracker'
import { GET_GITHUB_ACCOUNTS } from '../queries'

describe('github-tracker GraphQL 文档守卫（L1）', () => {
  it('Tracker 查询/变更选择集覆盖契约字段并使用标准 fragment', () => {
    const repoIssues = print(REPO_ISSUES)
    expect(repoIssues).toContain('query RepoIssues')
    expect(repoIssues).toContain('fragment RepoIssueConnectionFields')
    expect(repoIssues).toContain('fragment RepoIssueSummaryFields')
    expect(repoIssues).toContain('fragment RepoIssueLabelFields')
    expect(repoIssues).toContain('repoIssues(')
    for (const field of ['repoFullName', 'state', 'labels', 'page', 'perPage', 'refresh', 'controllerId', 'workingDirectoryId']) {
      expect(repoIssues).toContain(field)
    }
    for (const field of ['hasMore', 'source', 'fetchedAt', 'commentCount', 'updatedAt', 'url']) {
      expect(repoIssues).toContain(field)
    }

    const issueDetail = print(REPO_ISSUE_DETAIL)
    expect(issueDetail).toContain('repoIssueDetail(')
    for (const field of ['commentsTruncated', 'comments', 'body', 'authorAvatarUrl', 'updatedAt']) {
      expect(issueDetail).toContain(field)
    }

    const prs = print(REPO_PULL_REQUESTS)
    expect(prs).toContain('fragment RepoPullRequestConnectionFields')
    expect(prs).toContain('draft')
    expect(prs).toContain('headBranch')
    expect(prs).toContain('baseBranch')

    const prDetail = print(REPO_PULL_REQUEST_DETAIL)
    expect(prDetail).toContain('fragment RepoPullRequestDetailFields')
    expect(prDetail).toContain('fragment RepoCheckRunFields')
    expect(prDetail).toContain('fragment RepoReviewThreadFields')
    for (const field of [
      'additions',
      'deletions',
      'changedFiles',
      'commits',
      'reviewThreads',
      'checkRuns',
      'failureExcerpt',
      'diffHunk',
      'isResolved',
      'isOutdated',
      'reviewThreadsTruncated',
      'checkRunsTruncated',
    ]) {
      expect(prDetail).toContain(field)
    }
    expect(prDetail).not.toContain('commentsTruncated')
  })

  it('REPO_LABELS 查询复用 RepoIssueLabelFields 并展开 items/source/fetchedAt/truncated', () => {
    const labels = print(REPO_LABELS)
    expect(labels).toContain('query RepoLabels')
    expect(labels).toContain('repoLabels(')
    expect(labels).toContain('fragment RepoIssueLabelFields')
    for (const variable of ['repoFullName', 'refresh', 'controllerId', 'workingDirectoryId']) {
      expect(labels).toContain(`$${variable}`)
    }
    for (const field of ['items', 'source', 'fetchedAt', 'truncated']) {
      expect(labels).toContain(field)
    }
    expect(labels).toContain('refresh: Boolean = false')
  })

  it('工作目录发现、会话 PR 详情与建会话/回传 mutation 参数正确', () => {
    const workingDirectory = print(WORKING_DIRECTORY_GITHUB_REPO)
    expect(workingDirectory).toContain('workingDirectoryGitHubRepo(')
    expect(workingDirectory).toContain('controllerId: $controllerId')
    expect(workingDirectory).toContain('workingDirectoryId: $workingDirectoryId')
    for (const field of ['repoFullName', 'source', 'canBrowse', 'code']) expect(workingDirectory).toContain(field)

    const sessionPr = print(SESSION_PULL_REQUEST_DETAILS)
    expect(sessionPr).toContain('sessionPullRequestDetails(')
    expect(sessionPr).toContain('sessionId: $sessionId')
    expect(sessionPr).toContain('fragment RepoPullRequestDetailFields')

    const createSession = print(CREATE_SESSION_FROM_ISSUE)
    expect(createSession).toContain('createSessionFromIssue(input: $input)')
    expect(createSession).toContain('fragment GitHubCreateSessionPayloadFields')
    expect(createSession).toContain('fragment GitHubQueuedPromptFields')
    for (const field of ['contextAccepted', 'code', 'error', 'queuedPrompt', 'worktreePath', 'worktreeBranch']) {
      expect(createSession).toContain(field)
    }

    const dispatch = print(DISPATCH_PR_FEEDBACK_TO_SESSION)
    expect(dispatch).toContain('dispatchPrFeedbackToSession(')
    expect(dispatch).toContain('sessionId: $sessionId')
    expect(dispatch).toContain('input: $input')
    expect(dispatch).toContain('fragment GitHubQueuedPromptFields')

    const targetSessions = print(PR_FEEDBACK_TARGET_SESSIONS)
    for (const field of ['workingDirectoryId', 'worktreeBranch', 'readOnlyReason', 'archived']) {
      expect(targetSessions).toContain(field)
    }
  })

  it('复用 GET_GITHUB_ACCOUNTS 作为 App 授权仓库池（含 permissions.read 字段）', () => {
    const accounts = print(GET_GITHUB_ACCOUNTS)
    expect(accounts).toContain('githubAccounts')
    expect(accounts).toContain('fullName')
    expect(accounts).toContain('permissions')
    expect(accounts).toContain('managementUrl')
    expect(accounts).toContain('installations')
    expect(accounts).toContain('repos')
  })
})
