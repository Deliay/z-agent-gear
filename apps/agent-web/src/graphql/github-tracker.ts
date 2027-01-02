import { gql } from '@apollo/client'

/**
 * 应用内 GitHub Issue / PR 面板契约操作（docs/engineering/plan/20261224-feat-in-app-github-issue-pr-panel.md §3.3.1）。
 * 复用既有 GET_GITHUB_ACCOUNTS 作为 App 授权仓库池，所有新增字段以标准 GraphQL fragment 复用。
 */

export const REPO_ISSUE_LABEL_FIELDS = gql`
  fragment RepoIssueLabelFields on RepoIssueLabel {
    name
    color
    description
  }
`

export const REPO_ISSUE_SUMMARY_FIELDS = gql`
  fragment RepoIssueSummaryFields on RepoIssueSummary {
    id
    repoFullName
    number
    title
    state
    authorLogin
    authorAvatarUrl
    labels {
      ...RepoIssueLabelFields
    }
    commentCount
    createdAt
    updatedAt
    url
  }
`

export const REPO_ISSUE_COMMENT_FIELDS = gql`
  fragment RepoIssueCommentFields on RepoIssueComment {
    id
    authorLogin
    authorAvatarUrl
    body
    createdAt
    updatedAt
    url
  }
`

export const REPO_ISSUE_DETAIL_FIELDS = gql`
  fragment RepoIssueDetailFields on RepoIssueDetail {
    repoFullName
    source
    fetchedAt
    issue {
      ...RepoIssueSummaryFields
    }
    body
    comments {
      ...RepoIssueCommentFields
    }
    commentsTruncated
  }
`

export const REPO_ISSUE_CONNECTION_FIELDS = gql`
  fragment RepoIssueConnectionFields on RepoIssueConnection {
    items {
      ...RepoIssueSummaryFields
    }
    page
    perPage
    hasMore
    source
    fetchedAt
  }
`

export const REPO_PULL_REQUEST_SUMMARY_FIELDS = gql`
  fragment RepoPullRequestSummaryFields on RepoPullRequestSummary {
    id
    repoFullName
    number
    title
    state
    draft
    authorLogin
    authorAvatarUrl
    headBranch
    baseBranch
    createdAt
    updatedAt
    url
  }
`

export const REPO_CHECK_RUN_FIELDS = gql`
  fragment RepoCheckRunFields on RepoCheckRun {
    id
    name
    status
    conclusion
    summary
    failureExcerpt
    url
    startedAt
    completedAt
  }
`

export const REPO_REVIEW_COMMENT_FIELDS = gql`
  fragment RepoReviewCommentFields on RepoReviewComment {
    id
    authorLogin
    authorAvatarUrl
    body
    createdAt
    url
  }
`

export const REPO_REVIEW_THREAD_FIELDS = gql`
  fragment RepoReviewThreadFields on RepoReviewThread {
    id
    path
    line
    side
    diffHunk
    body
    authorLogin
    isResolved
    isOutdated
    comments {
      ...RepoReviewCommentFields
    }
    url
  }
`

export const REPO_PULL_REQUEST_DETAIL_FIELDS = gql`
  fragment RepoPullRequestDetailFields on RepoPullRequestDetail {
    repoFullName
    source
    fetchedAt
    pullRequest {
      ...RepoPullRequestSummaryFields
    }
    body
    additions
    deletions
    changedFiles
    commits
    comments {
      ...RepoIssueCommentFields
    }
    reviewThreads {
      ...RepoReviewThreadFields
    }
    checkRuns {
      ...RepoCheckRunFields
    }
    reviewThreadsTruncated
    checkRunsTruncated
  }
`

export const REPO_PULL_REQUEST_CONNECTION_FIELDS = gql`
  fragment RepoPullRequestConnectionFields on RepoPullRequestConnection {
    items {
      ...RepoPullRequestSummaryFields
    }
    page
    perPage
    hasMore
    source
    fetchedAt
  }
`

export const QUEUED_PROMPT_FIELDS = gql`
  fragment GitHubQueuedPromptFields on QueuedPrompt {
    id
    sessionId
    content
    mode
    status
    error
    createdAt
    updatedAt
    parts {
      type
      text
      data
      mimeType
      name
      uri
      description
      size
      title
    }
  }
`

export const CREATE_SESSION_PAYLOAD_FIELDS = gql`
  fragment GitHubCreateSessionPayloadFields on CreateSessionPayload {
    session {
      id
      userId
      controllerId
      controllerName
      acpServerType
      status
      title
      externalSessionId
      cwd
      worktreePath
      worktreeBranch
      workingDirectoryId
      createdAt
      updatedAt
      endedAt
    }
    queuedPrompt {
      ...GitHubQueuedPromptFields
    }
    contextAccepted
    code
    error
  }
`

export const WORKING_DIRECTORY_GITHUB_REPO = gql`
  query WorkingDirectoryGitHubRepo($controllerId: ID!, $workingDirectoryId: ID!) {
    workingDirectoryGitHubRepo(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId) {
      repoFullName
      source
      canBrowse
      code
    }
  }
`

export const REPO_ISSUES = gql`
  query RepoIssues(
    $repoFullName: String!
    $state: RepoListState = OPEN
    $labels: [String!]
    $page: Int = 1
    $perPage: Int = 20
    $refresh: Boolean = false
    $controllerId: ID
    $workingDirectoryId: ID
  ) {
    repoIssues(
      repoFullName: $repoFullName
      state: $state
      labels: $labels
      page: $page
      perPage: $perPage
      refresh: $refresh
      controllerId: $controllerId
      workingDirectoryId: $workingDirectoryId
    ) {
      ...RepoIssueConnectionFields
    }
  }
  ${REPO_ISSUE_CONNECTION_FIELDS}
  ${REPO_ISSUE_SUMMARY_FIELDS}
  ${REPO_ISSUE_LABEL_FIELDS}
`

export const REPO_LABELS = gql`
  query RepoLabels(
    $repoFullName: String!
    $refresh: Boolean = false
    $controllerId: ID
    $workingDirectoryId: ID
  ) {
    repoLabels(
      repoFullName: $repoFullName
      refresh: $refresh
      controllerId: $controllerId
      workingDirectoryId: $workingDirectoryId
    ) {
      items {
        ...RepoIssueLabelFields
      }
      source
      fetchedAt
      truncated
    }
  }
  ${REPO_ISSUE_LABEL_FIELDS}
`

export const REPO_ISSUE_DETAIL = gql`
  query RepoIssueDetail(
    $repoFullName: String!
    $number: Int!
    $refresh: Boolean = false
    $controllerId: ID
    $workingDirectoryId: ID
  ) {
    repoIssueDetail(
      repoFullName: $repoFullName
      number: $number
      refresh: $refresh
      controllerId: $controllerId
      workingDirectoryId: $workingDirectoryId
    ) {
      ...RepoIssueDetailFields
    }
  }
  ${REPO_ISSUE_DETAIL_FIELDS}
  ${REPO_ISSUE_SUMMARY_FIELDS}
  ${REPO_ISSUE_LABEL_FIELDS}
  ${REPO_ISSUE_COMMENT_FIELDS}
`

export const REPO_PULL_REQUESTS = gql`
  query RepoPullRequests(
    $repoFullName: String!
    $state: RepoListState = OPEN
    $page: Int = 1
    $perPage: Int = 20
    $refresh: Boolean = false
    $controllerId: ID
    $workingDirectoryId: ID
  ) {
    repoPullRequests(
      repoFullName: $repoFullName
      state: $state
      page: $page
      perPage: $perPage
      refresh: $refresh
      controllerId: $controllerId
      workingDirectoryId: $workingDirectoryId
    ) {
      ...RepoPullRequestConnectionFields
    }
  }
  ${REPO_PULL_REQUEST_CONNECTION_FIELDS}
  ${REPO_PULL_REQUEST_SUMMARY_FIELDS}
`

export const REPO_PULL_REQUEST_DETAIL = gql`
  query RepoPullRequestDetail(
    $repoFullName: String!
    $number: Int!
    $refresh: Boolean = false
    $controllerId: ID
    $workingDirectoryId: ID
  ) {
    repoPullRequestDetail(
      repoFullName: $repoFullName
      number: $number
      refresh: $refresh
      controllerId: $controllerId
      workingDirectoryId: $workingDirectoryId
    ) {
      ...RepoPullRequestDetailFields
    }
  }
  ${REPO_PULL_REQUEST_DETAIL_FIELDS}
  ${REPO_PULL_REQUEST_SUMMARY_FIELDS}
  ${REPO_CHECK_RUN_FIELDS}
  ${REPO_REVIEW_THREAD_FIELDS}
  ${REPO_REVIEW_COMMENT_FIELDS}
  ${REPO_ISSUE_COMMENT_FIELDS}
`

export const SESSION_PULL_REQUEST_DETAILS = gql`
  query SessionPullRequestDetails($sessionId: ID!) {
    sessionPullRequestDetails(sessionId: $sessionId) {
      ...RepoPullRequestDetailFields
    }
  }
  ${REPO_PULL_REQUEST_DETAIL_FIELDS}
  ${REPO_PULL_REQUEST_SUMMARY_FIELDS}
  ${REPO_CHECK_RUN_FIELDS}
  ${REPO_REVIEW_THREAD_FIELDS}
  ${REPO_REVIEW_COMMENT_FIELDS}
  ${REPO_ISSUE_COMMENT_FIELDS}
`

export const PR_FEEDBACK_TARGET_SESSIONS = gql`
  query PrFeedbackTargetSessions {
    sessions {
      id
      title
      status
      controllerId
      controllerName
      workingDirectoryId
      worktreeBranch
      archived
      readOnlyReason
    }
  }
`

export const CREATE_SESSION_FROM_ISSUE = gql`
  mutation CreateSessionFromIssue($input: CreateSessionFromIssueInput!) {
    createSessionFromIssue(input: $input) {
      ...GitHubCreateSessionPayloadFields
    }
  }
  ${CREATE_SESSION_PAYLOAD_FIELDS}
  ${QUEUED_PROMPT_FIELDS}
`

export const DISPATCH_PR_FEEDBACK_TO_SESSION = gql`
  mutation DispatchPrFeedbackToSession($sessionId: ID!, $input: DispatchPrFeedbackInput!) {
    dispatchPrFeedbackToSession(sessionId: $sessionId, input: $input) {
      ...GitHubQueuedPromptFields
    }
  }
  ${QUEUED_PROMPT_FIELDS}
`
