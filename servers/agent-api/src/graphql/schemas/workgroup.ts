// 严格对齐 contracts/workgroup.graphql（见 schemas/workgroup.test.ts 逐字段比对）
// 手写 schema 双写：漏改此处即运行时 `Cannot query field`。
export const workgroupTypeDefs = `#graphql
  enum WorkgroupStatus {
    ACTIVE
    ARCHIVED
  }

  enum WorktreeMode {
    NONE
    GROUP_SHARED
    PER_MEMBER
  }

  enum WorkgroupMemberWorktreeMode {
    INHERIT
    ISOLATED
    WORKING_DIRECTORY
    WORKSPACE @deprecated(reason: "use WORKING_DIRECTORY")
  }

  enum WorkgroupWorktreeScope {
    GROUP_SHARED
    MEMBER_ISOLATED
  }

  enum WorkgroupMemberKind {
    ORCHESTRATOR
    MEMBER
    HUMAN
  }

  enum WorkgroupMemberState {
    CREATING
    ACTIVE
    DESTROYED
    FAILED
  }

  type Workgroup {
    id: ID!
    name: String!
    # 资源进程域（仅 OWNED 根与 INHERITED 子组有值；共享模式为 null）
    resourceScope: ResourceScope
    resourceScopeRelation: ResourceScopeRelation
    isolationMode: ResourceScopeIsolationMode
    # 派生布尔（不落库）：是否仍持有未释放资源（仅 OWNED 根派生）
    resourceUnreleased: Boolean!
    status: WorkgroupStatus!
    controllerId: ID!
    workspaceId: ID!
    goal: String!
    agentConfig: WorkgroupAgentConfig
    workingDirectory: WorkgroupWorkingDirectory
    projectWorkspace: WorkgroupProjectWorkspace @deprecated(reason: "use workingDirectory")
    worktreeMode: WorktreeMode!
    initNewWorktree: Boolean!
    worktreePath: String
    worktreeBranch: String
    worktreeCleanupState: WorkgroupWorktreeCleanupState!
    worktreeCleanupError: String
    worktreeCleanupAttemptedAt: String
    worktreeRemovedAt: String
    createdAt: String!
    unreadForHuman: Int!
    members: [WorkgroupMember!]!
    messages: [WorkgroupMessage!]!
  }

  type WorkgroupMember {
    id: ID!
    slug: String!
    kind: WorkgroupMemberKind!
    subject: String!
    statusSubject: String
    statusDescription: String
    statusUpdatedAt: String
    sessionStatus: String
    lastSessionActivityAt: String
    idleActionCount: Int!
    idleActionAt: String
    idleStalled: Boolean!
    state: WorkgroupMemberState!
    sessionId: ID
    failReason: String
    agentConfig: WorkgroupMemberAgentConfig
    effectiveModelId: String
    effectiveModeId: String
    availableModels: [WorkgroupMemberModelOption!]
    availableModes: [WorkgroupMemberModeOption!]
    worktreeMode: WorkgroupMemberWorktreeMode!
    worktreeScope: WorkgroupWorktreeScope
    worktreePath: String
    worktreeBranch: String
    createdAt: String!
    destroyedAt: String
  }

  type WorkgroupMemberAgentConfig {
    acpServerType: String!
    modeId: String
    modelId: String
  }

  type WorkgroupAgentConfig {
    acpServerType: String!
    modeId: String
    modelId: String
  }

  type WorkgroupWorkingDirectory {
    id: ID!
    name: String!
    path: String!
    controllerName: String
  }

  type WorkgroupProjectWorkspace {
    id: ID!
    name: String!
    path: String!
    controllerName: String
  }

  type WorkgroupMessagesReadResult {
    markedCount: Int!
    unreadForHuman: Int!
  }

  type WorkgroupMemberModelOption {
    id: String!
    name: String!
    provider: String
  }

  type WorkgroupMemberModeOption {
    id: String!
    name: String!
    description: String
  }

  enum WorkgroupWorktreeCleanupState {
    NONE
    PENDING
    FAILED
    REMOVED
  }

  type WorkgroupWorktree {
    id: ID!
    memberSlug: String!
    subject: String!
    kind: WorkgroupMemberKind!
    memberState: WorkgroupMemberState!
    sessionId: ID
    sessionStatus: String
    acpServerType: String!
    worktreeBranch: String
    worktreePath: String
    activeSessionCount: Int!
    cleanupState: WorkgroupWorktreeCleanupState!
    cleanupError: String
    cleanupAttemptedAt: String
    removedAt: String
    cleanupRetryable: Boolean!
  }

  type WorkgroupSharedWorktree {
    worktreePath: String
    worktreeBranch: String
    activeSessionCount: Int!
    cleanupState: WorkgroupWorktreeCleanupState!
    cleanupError: String
    cleanupAttemptedAt: String
    removedAt: String
    cleanupRetryable: Boolean!
  }

  type WorkgroupSharedWorktreeDestroyResult {
    success: Boolean!
    skipped: Boolean!
    rejected: Boolean!
    error: String
  }

  type WorkgroupWorktreeItemResult {
    id: ID!
    memberSlug: String!
    success: Boolean!
    skipped: Boolean!
    rejected: Boolean!
    error: String
  }

  type WorkgroupWorktreeDestroyResult {
    destroyed: Int!
    failed: Int!
    skipped: Int!
    rejected: Int!
    results: [WorkgroupWorktreeItemResult!]!
    shared: WorkgroupSharedWorktreeDestroyResult
  }

  enum WorkgroupMessageDelivery {
    QUEUE
    INTERRUPT
  }

  type WorkgroupMessage {
    id: ID!
    slug: String!
    subject: String!
    description: String!
    sender: String!
    receivers: [String!]!
    unreadForHuman: Boolean!
    delivery: WorkgroupMessageDelivery!
    createdAt: String!
  }

  type WorkgroupSummary {
    id: ID!
    name: String!
    status: WorkgroupStatus!
    createdAt: String!
    unreadForHuman: Int!
    memberCount: Int!
    # 派生布尔（不落库）：是否仍持有未释放资源（仅 OWNED 根派生）
    resourceUnreleased: Boolean!
  }

  type WorkgroupMessageBody {
    id: ID!
    body: String!
  }

  input CreateWorkgroupInput {
    name: String!
    goal: String!
    controllerId: ID!
    acpServerType: String!
    workingDirectoryId: ID
    controllerWorkspaceId: ID @deprecated(reason: "use workingDirectoryId")
    modeId: String
    modelId: String
    worktreeMode: WorktreeMode
    initNewWorktree: Boolean
    # 执行模式（仅用户手动创建生效；缺省由服务端按控制器环境解析）
    isolationMode: ResourceScopeIsolationMode
  }

  input WorkgroupMessageInput {
    slug: String
    subject: String
    description: String
    body: String!
    receivers: [String!]
    delivery: WorkgroupMessageDelivery
  }

  extend type Query {
    workgroups(archived: Boolean): [Workgroup!]!
    workgroupSummaries(archived: Boolean): [WorkgroupSummary!]!
    workgroup(id: ID!): Workgroup
    workgroupMessageBody(id: ID!): WorkgroupMessageBody
    workgroupWorktrees(id: ID!): [WorkgroupWorktree!]!
    workgroupSharedWorktree(id: ID!): WorkgroupSharedWorktree
  }

  extend type Mutation {
    createWorkgroup(input: CreateWorkgroupInput!): Workgroup!
    sendWorkgroupMessage(id: ID!, input: WorkgroupMessageInput!): WorkgroupMessage!
    archiveWorkgroup(id: ID!, destroyWorktrees: Boolean = false): Workgroup!
    deleteWorkgroup(id: ID!, destroyWorktrees: Boolean = true): Boolean!
    destroyWorkgroupWorktree(id: ID!, memberId: ID!): WorkgroupWorktreeDestroyResult!
    destroyWorkgroupWorktrees(id: ID!): WorkgroupWorktreeDestroyResult!
    destroyWorkgroupSharedWorktree(id: ID!): WorkgroupSharedWorktreeDestroyResult!
    nudgeWorkgroupMember(id: ID!, memberId: ID!, note: String): WorkgroupMessage!
    destroyWorkgroupMember(id: ID!, memberId: ID!): WorkgroupMember!
    retryWorkgroupMember(id: ID!, memberId: ID!): WorkgroupMember!
    markWorkgroupMessagesRead(id: ID!): WorkgroupMessagesReadResult!
    switchWorkgroupMemberModel(
      workgroupId: ID!
      memberId: ID!
      modelId: String!
      modeId: String
      continuePrompt: String
    ): WorkgroupMember!
  }
`;
