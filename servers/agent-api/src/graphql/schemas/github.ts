export const githubTypeDefs = `#graphql
  type GitHubRepoPermissions {
    read: Boolean!
    write: Boolean!
  }

  type GitHubRepo {
    id: ID!
    repoId: Int!
    repoName: String!
    fullName: String!
    private: Boolean!
    permissions: GitHubRepoPermissions!
  }

  type GitHubInstallation {
    id: ID!
    installationId: Int!
    managementUrl: String!
    repos: [GitHubRepo!]
    createdAt: String!
  }

  type GitHubAccount {
    id: ID!
    githubUserId: Int!
    githubLogin: String!
    githubAvatarUrl: String
    installations: [GitHubInstallation!]
    workspaceId: ID!
    createdAt: String!
  }

  type GitHubAppUrl {
    url: String!
    state: String!
  }

  # Commit 设置（成员级提交人设置；对云容器与本地 Worktree 生效（本地非 Worktree 提交仍由本机 git 配置决定））
  # 成员独立、无共享/继承：每个成员一份设置，任何工作区下均为同一份。
  # 从未保存返回 committerType=UNSET 的默认值；服务端权威校验白名单仅一条：
  #   invalid custom committer
  # 归一规则：UNSET 清空 customName / customEmail，且 commitWithBot 归一 false。
  enum CommitterType {
    CUSTOM
    UNSET
  }

  """成员级提交人设置"""
  type CommitSettings {
    committerType: CommitterType!
    customName: String
    customEmail: String
    # 与 bot 共同提交：仅 CUSTOM 时可为 true；UNSET 恒 false
    commitWithBot: Boolean!
  }

  input CommitSettingsInput {
    committerType: CommitterType!
    customName: String
    customEmail: String
    # 缺省 false；committerType=UNSET 时服务端归一 false
    commitWithBot: Boolean
  }

  extend type Query {
    githubAccounts: [GitHubAccount!]!
    githubAppUrl: GitHubAppUrl!
    """当前成员的提交人设置（对云容器与本地 Worktree 生效（本地非 Worktree 提交仍由本机 git 配置决定））；从未保存返回 UNSET 默认值"""
    commitSettings: CommitSettings!
    """当前账户对应的个人租户绑定的全部 GitHub 帐号（「导入Github帐号信息」弹窗数据源）"""
    personalGithubAccounts: [GitHubAccount!]!
  }

  extend type Mutation {
    unbindGitHubAccount(accountId: ID!): Boolean!
    refreshGitHubInstallations(accountId: ID!): GitHubAccount!
    """保存当前成员的提交人设置；非法输入返回白名单错误文案"""
    updateCommitSettings(input: CommitSettingsInput!): CommitSettings!
  }

  enum RepoListState {
    OPEN
    CLOSED
    ALL
  }

  enum GitHubTrackerSource {
    GITHUB_APP
    GH_CLI
  }

  enum RepoIssueState {
    OPEN
    CLOSED
  }

  enum RepoPullRequestState {
    OPEN
    CLOSED
    MERGED
  }

  enum RepoCheckStatus {
    QUEUED
    IN_PROGRESS
    COMPLETED
  }

  enum RepoCheckConclusion {
    SUCCESS
    FAILURE
    NEUTRAL
    CANCELLED
    SKIPPED
    TIMED_OUT
    ACTION_REQUIRED
    STALE
    STARTUP_FAILURE
  }

  enum GitHubTrackerErrorCode {
    GITHUB_VALIDATION_ERROR
    GITHUB_REPO_NOT_AUTHORIZED
    GITHUB_NOT_BOUND
    GITHUB_SCOPE_INSUFFICIENT
    GITHUB_RATE_LIMITED
    GITHUB_ISSUE_NOT_FOUND
    GITHUB_PR_NOT_FOUND
    GITHUB_GH_UNAVAILABLE
    GITHUB_UPSTREAM_ERROR
    GITHUB_ISSUE_CONTEXT_QUEUE_FAILED
    GITHUB_FEEDBACK_EMPTY
    GITHUB_FEEDBACK_STALE
    PR_SESSION_MISMATCH
    CONTROLLER_UNAVAILABLE
    SESSION_NOT_WRITABLE
  }

  type RepoIssueLabel {
    name: String!
    color: String
    description: String
  }

  """仓库标签列表只读派生结果（不落库；与 Tracker 读模型同权限/缓存/来源口径）"""
  type RepoLabelList {
    """当前仓库标签，按名称升序（大小写不敏感）去重排序；最多返回 500 项"""
    items: [RepoIssueLabel!]!
    """数据来源（平台 GitHub App 只读 token 或本地 gh 只读回退）"""
    source: GitHubTrackerSource!
    """数据获取时间（ISO 8601）；命中缓存时保留写入时时间"""
    fetchedAt: String!
    """仓库标签总数超过单次上限（500）时为 true；前端提示可手动输入其他标签"""
    truncated: Boolean!
  }

  type RepoIssueSummary {
    id: ID!
    repoFullName: String!
    number: Int!
    title: String!
    state: RepoIssueState!
    authorLogin: String
    authorAvatarUrl: String
    labels: [RepoIssueLabel!]!
    commentCount: Int!
    createdAt: String!
    updatedAt: String!
    url: String!
  }

  type RepoIssueComment {
    id: ID!
    authorLogin: String
    authorAvatarUrl: String
    body: String!
    createdAt: String!
    updatedAt: String!
    url: String
  }

  type RepoIssueDetail {
    repoFullName: String!
    source: GitHubTrackerSource!
    fetchedAt: String!
    issue: RepoIssueSummary!
    body: String!
    comments: [RepoIssueComment!]!
    commentsTruncated: Boolean!
  }

  type RepoIssueConnection {
    items: [RepoIssueSummary!]!
    page: Int!
    perPage: Int!
    hasMore: Boolean!
    source: GitHubTrackerSource!
    fetchedAt: String!
  }

  type RepoPullRequestSummary {
    id: ID!
    repoFullName: String!
    number: Int!
    title: String!
    state: RepoPullRequestState!
    draft: Boolean!
    authorLogin: String
    authorAvatarUrl: String
    headBranch: String!
    baseBranch: String!
    createdAt: String!
    updatedAt: String!
    url: String!
  }

  type RepoCheckRun {
    id: ID!
    name: String!
    status: RepoCheckStatus!
    conclusion: RepoCheckConclusion
    summary: String
    failureExcerpt: String
    url: String
    startedAt: String
    completedAt: String
  }

  type RepoReviewComment {
    id: ID!
    authorLogin: String
    authorAvatarUrl: String
    body: String!
    createdAt: String!
    url: String
  }

  type RepoReviewThread {
    id: ID!
    path: String!
    line: Int
    side: String
    diffHunk: String!
    body: String!
    authorLogin: String
    isResolved: Boolean!
    isOutdated: Boolean!
    comments: [RepoReviewComment!]!
    url: String
  }

  type RepoPullRequestDetail {
    repoFullName: String!
    source: GitHubTrackerSource!
    fetchedAt: String!
    pullRequest: RepoPullRequestSummary!
    body: String!
    additions: Int!
    deletions: Int!
    changedFiles: Int!
    commits: Int!
    comments: [RepoIssueComment!]!
    reviewThreads: [RepoReviewThread!]!
    checkRuns: [RepoCheckRun!]!
    reviewThreadsTruncated: Boolean!
    checkRunsTruncated: Boolean!
  }

  type RepoPullRequestConnection {
    items: [RepoPullRequestSummary!]!
    page: Int!
    perPage: Int!
    hasMore: Boolean!
    source: GitHubTrackerSource!
    fetchedAt: String!
  }

  type WorkingDirectoryGitHubRepo {
    repoFullName: String
    source: GitHubTrackerSource
    canBrowse: Boolean!
    code: GitHubTrackerErrorCode
  }

  extend type Query {
    workingDirectoryGitHubRepo(controllerId: ID!, workingDirectoryId: ID!): WorkingDirectoryGitHubRepo!
    repoIssues(
      repoFullName: String!
      state: RepoListState = OPEN
      labels: [String!]
      page: Int = 1
      perPage: Int = 20
      refresh: Boolean = false
      controllerId: ID
      workingDirectoryId: ID
    ): RepoIssueConnection!
    repoIssueDetail(
      repoFullName: String!
      number: Int!
      refresh: Boolean = false
      controllerId: ID
      workingDirectoryId: ID
    ): RepoIssueDetail!
    repoPullRequests(
      repoFullName: String!
      state: RepoListState = OPEN
      page: Int = 1
      perPage: Int = 20
      refresh: Boolean = false
      controllerId: ID
      workingDirectoryId: ID
    ): RepoPullRequestConnection!
    repoPullRequestDetail(
      repoFullName: String!
      number: Int!
      refresh: Boolean = false
      controllerId: ID
      workingDirectoryId: ID
    ): RepoPullRequestDetail!

    """
    仓库已有标签列表只读查询（Issue #949 方案）。
    鉴权、来源解析、缓存隔离与错误码口径与 repoIssues 完全一致：
    - App 授权命中优先（只读权限档案 token 调用 REST GET /repos/{owner}/{repo}/labels）；
    - 未命中且提供 controllerId + workingDirectoryId 成对上下文时经只读 gh \`label_list\` 回退；
    - 未授权/不存在/跨工作区统一 GITHUB_REPO_NOT_AUTHORIZED（不泄露仓库存在性）；
    - controllerId 与 workingDirectoryId 必须成对提供，否则 GITHUB_VALIDATION_ERROR。
    """
    repoLabels(
      repoFullName: String!
      refresh: Boolean = false
      controllerId: ID
      workingDirectoryId: ID
    ): RepoLabelList!
  }
`;
