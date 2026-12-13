// 严格对齐 contracts/workgroup.graphql（见 schemas/workgroup.test.ts 逐字段比对）
// 手写 schema 双写：漏改此处即运行时 `Cannot query field`。
export const workgroupTypeDefs = `#graphql
  enum WorkgroupStatus {
    ACTIVE
    ARCHIVED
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
    status: WorkgroupStatus!
    controllerId: ID!
    workspaceId: ID!
    initNewWorktree: Boolean!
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
    createdAt: String!
    destroyedAt: String
  }

  type WorkgroupMemberAgentConfig {
    acpServerType: String!
    modeId: String
    modelId: String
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
    cleanupState: WorkgroupWorktreeCleanupState!
    cleanupError: String
    cleanupAttemptedAt: String
    removedAt: String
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
  }

  type WorkgroupMessage {
    id: ID!
    slug: String!
    subject: String!
    description: String!
    sender: String!
    receivers: [String!]!
    unreadForHuman: Boolean!
    createdAt: String!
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
    controllerWorkspaceId: ID!
    modeId: String
    modelId: String
    initNewWorktree: Boolean = true
  }

  input WorkgroupMessageInput {
    slug: String
    subject: String
    description: String
    body: String!
    receivers: [String!]
  }

  extend type Query {
    workgroups(archived: Boolean): [Workgroup!]!
    workgroup(id: ID!): Workgroup
    workgroupMessageBody(id: ID!): WorkgroupMessageBody
    workgroupWorktrees(id: ID!): [WorkgroupWorktree!]!
  }

  extend type Mutation {
    createWorkgroup(input: CreateWorkgroupInput!): Workgroup!
    sendWorkgroupMessage(id: ID!, input: WorkgroupMessageInput!): WorkgroupMessage!
    archiveWorkgroup(id: ID!, destroyWorktrees: Boolean = false): Workgroup!
    deleteWorkgroup(id: ID!, destroyWorktrees: Boolean = true): Boolean!
    destroyWorkgroupWorktree(id: ID!, memberId: ID!): WorkgroupWorktreeDestroyResult!
    destroyWorkgroupWorktrees(id: ID!): WorkgroupWorktreeDestroyResult!
    nudgeWorkgroupMember(id: ID!, memberId: ID!, note: String): WorkgroupMessage!
  }
`;
