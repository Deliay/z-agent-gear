// 严格对齐 contracts/bot.graphql（见 schemas/bot.test.ts 逐字段比对）
export const botTypeDefs = `#graphql
  enum BotScope {
    WORKSPACE
    PROJECT
  }

  enum BotRuntimeMode {
    HOSTED
    CONTROLLER
  }

  enum WorkspaceBotMemoryEventAction {
    CREATE
    UPDATE
    APPEND
    REVERT
    DISTILL
  }

  type Bot {
    id: ID!
    workspaceId: ID!
    scope: BotScope!
    slug: String!
    name: String!
    description: String
    avatar: String
    soulMarkdown: String!
    runtimeMode: BotRuntimeMode!
    controllerId: ID
    workingDirectoryId: ID
    controllerName: String
    workingDirectoryName: String
    controllerOnline: Boolean
    soulSyncedAt: String
    memorySyncedAt: String
    defaultHarnessKey: String
    defaultModelId: ID
    defaultModeId: String
    enabledToolGroups: [String!]!
    autoDistillMemory: Boolean!
    autoWakeCloudHost: Boolean!
    createdAt: String!
    updatedAt: String!
  }

  type BotToolGroupMeta {
    key: String!
    label: String!
    description: String!
    defaultEnabled: Boolean!
    reserved: Boolean!
  }

  type WorkspaceBotMemory {
    botId: ID!
    contentMarkdown: String!
    version: Int!
    updatedAt: String!
  }

  type ProjectBotMemory {
    botId: ID!
    contentMarkdown: String!
    sha256: String
    syncedAt: String
    isOfflineSnapshot: Boolean!
    notice: String
  }

  type WorkspaceBotMemoryEvent {
    id: ID!
    botId: ID!
    version: Int!
    action: WorkspaceBotMemoryEventAction!
    contentMarkdown: String!
    actorName: String!
    summary: String
    sourceSessionId: ID
    createdAt: String!
  }

  input CreateBotInput {
    scope: BotScope!
    slug: String!
    name: String!
    description: String
    avatar: String
    soulMarkdown: String
    runtimeMode: BotRuntimeMode
    controllerId: ID
    workingDirectoryId: ID
    defaultHarnessKey: String
    defaultModelId: ID
    defaultModeId: String
    enabledToolGroups: [String!]
    autoDistillMemory: Boolean = false
    autoWakeCloudHost: Boolean = false
    repoWriteAcknowledged: Boolean = false
  }

  input UpdateBotInput {
    name: String
    description: String
    avatar: String
    soulMarkdown: String
    runtimeMode: BotRuntimeMode
    controllerId: ID
    workingDirectoryId: ID
    defaultHarnessKey: String
    defaultModelId: ID
    defaultModeId: String
    enabledToolGroups: [String!]
    autoDistillMemory: Boolean
    autoWakeCloudHost: Boolean
    repoWriteAcknowledged: Boolean = false
  }

  enum BotOpenSessionErrorCode {
    CONTROLLER_OFFLINE
    CLOUD_HOST_WAKE_IN_PROGRESS
    CLOUD_HOST_WAKE_FAILED
    CONTROLLER_NOT_FOUND
    WORKING_DIRECTORY_NOT_FOUND
    HARNESS_NOT_AVAILABLE
    WORKSPACE_READ_ONLY
  }

  type OpenBotSessionPayload {
    session: Session
    reused: Boolean!
    errorCode: BotOpenSessionErrorCode
    errorMessage: String
  }

  type DistillBotMemoryPayload {
    proposalId: ID
    previewOnly: Boolean!
    applied: Boolean!
    target: BotScope!
    baseVersion: Int
    proposedContentMarkdown: String
    diff: String
    notice: String
  }

  extend type Query {
    botModelCandidates: [Model!]!
    bots(scope: BotScope, workingDirectoryId: ID): [Bot!]!
    bot(id: ID!): Bot
    botToolGroups: [BotToolGroupMeta!]!
    workspaceBotMemory(botId: ID!): WorkspaceBotMemory
    workspaceBotMemoryEvents(botId: ID!, limit: Int = 50, before: ID): [WorkspaceBotMemoryEvent!]!
    projectBotMemory(botId: ID!): ProjectBotMemory!
  }

  extend type Mutation {
    createBot(input: CreateBotInput!): Bot!
    updateBot(id: ID!, input: UpdateBotInput!): Bot!
    deleteBot(id: ID!): Boolean!
    openBotSession(botId: ID!, forceNew: Boolean = false): OpenBotSessionPayload!
    updateWorkspaceBotMemory(
      botId: ID!
      contentMarkdown: String!
      summary: String
      expectedVersion: Int
    ): WorkspaceBotMemory!
    revertWorkspaceBotMemory(botId: ID!, targetVersion: Int!): WorkspaceBotMemory!
    updateProjectBotMemory(
      botId: ID!
      contentMarkdown: String!
      expectedSha256: String
    ): ProjectBotMemory!
    distillBotMemory(
      sessionId: ID!
      botId: ID!
      previewOnly: Boolean = true
      proposalId: ID
      summary: String
    ): DistillBotMemoryPayload!
  }
`;
