import { gql } from '@apollo/client';

/**
 * 常驻 Bot 域 GraphQL 文档（契约 `contracts/bot.graphql`）。
 *
 * 选择集与契约字段逐字一致；复用字段集一律使用标准 fragment，禁止字符串拼接。
 */

export const BOT_FIELDS = gql`
  fragment BotFields on Bot {
    id
    workspaceId
    scope
    slug
    name
    description
    avatar
    soulMarkdown
    runtimeMode
    controllerId
    workingDirectoryId
    controllerName
    workingDirectoryName
    controllerOnline
    soulSyncedAt
    memorySyncedAt
    defaultHarnessKey
    defaultModelId
    defaultModeId
    enabledToolGroups
    autoDistillMemory
    autoWakeCloudHost
    createdAt
    updatedAt
  }
`;

export const GET_BOTS = gql`
  query GetBots($scope: BotScope, $workingDirectoryId: ID) {
    bots(scope: $scope, workingDirectoryId: $workingDirectoryId) {
      ...BotFields
    }
  }
  ${BOT_FIELDS}
`;

export const GET_BOT = gql`
  query GetBot($id: ID!) {
    bot(id: $id) {
      ...BotFields
    }
  }
  ${BOT_FIELDS}
`;

export const GET_BOT_MODEL_CANDIDATES = gql`
  query GetBotModelCandidates {
    botModelCandidates {
      id
      providerId
      provider {
        id
        name
        type
        isEnabled
      }
      name
      isCustom
      isEnabled
      sortOrder
      contextLength
      scope
      workspaceId
      createdAt
      updatedAt
    }
  }
`;

export const GET_BOT_TOOL_GROUPS = gql`
  query GetBotToolGroups {
    botToolGroups {
      key
      label
      description
      defaultEnabled
      reserved
    }
  }
`;

export const GET_WORKSPACE_BOT_MEMORY = gql`
  query GetWorkspaceBotMemory($botId: ID!) {
    workspaceBotMemory(botId: $botId) {
      botId
      contentMarkdown
      version
      updatedAt
    }
  }
`;

export const GET_WORKSPACE_BOT_MEMORY_EVENTS = gql`
  query GetWorkspaceBotMemoryEvents($botId: ID!, $limit: Int, $before: ID) {
    workspaceBotMemoryEvents(botId: $botId, limit: $limit, before: $before) {
      id
      botId
      version
      action
      contentMarkdown
      actorName
      summary
      sourceSessionId
      createdAt
    }
  }
`;

export const GET_PROJECT_BOT_MEMORY = gql`
  query GetProjectBotMemory($botId: ID!) {
    projectBotMemory(botId: $botId) {
      botId
      contentMarkdown
      sha256
      syncedAt
      isOfflineSnapshot
      notice
    }
  }
`;

export const CREATE_BOT = gql`
  mutation CreateBot($input: CreateBotInput!) {
    createBot(input: $input) {
      ...BotFields
    }
  }
  ${BOT_FIELDS}
`;

export const UPDATE_BOT = gql`
  mutation UpdateBot($id: ID!, $input: UpdateBotInput!) {
    updateBot(id: $id, input: $input) {
      ...BotFields
    }
  }
  ${BOT_FIELDS}
`;

export const DELETE_BOT = gql`
  mutation DeleteBot($id: ID!) {
    deleteBot(id: $id)
  }
`;

export const BOT_SESSION_FIELDS = gql`
  fragment BotSessionFields on Session {
    id
    title
    status
    runtimeKind
    botId
    controllerId
    controllerName
    acpServerType
    archived
    createdAt
    updatedAt
    endedAt
  }
`;

export const OPEN_BOT_SESSION = gql`
  mutation OpenBotSession($botId: ID!, $forceNew: Boolean) {
    openBotSession(botId: $botId, forceNew: $forceNew) {
      session {
        ...BotSessionFields
      }
      reused
      errorCode
      errorMessage
    }
  }
  ${BOT_SESSION_FIELDS}
`;

export const UPDATE_WORKSPACE_BOT_MEMORY = gql`
  mutation UpdateWorkspaceBotMemory(
    $botId: ID!
    $contentMarkdown: String!
    $summary: String
    $expectedVersion: Int
  ) {
    updateWorkspaceBotMemory(
      botId: $botId
      contentMarkdown: $contentMarkdown
      summary: $summary
      expectedVersion: $expectedVersion
    ) {
      botId
      contentMarkdown
      version
      updatedAt
    }
  }
`;

export const REVERT_WORKSPACE_BOT_MEMORY = gql`
  mutation RevertWorkspaceBotMemory($botId: ID!, $targetVersion: Int!) {
    revertWorkspaceBotMemory(botId: $botId, targetVersion: $targetVersion) {
      botId
      contentMarkdown
      version
      updatedAt
    }
  }
`;

export const UPDATE_PROJECT_BOT_MEMORY = gql`
  mutation UpdateProjectBotMemory(
    $botId: ID!
    $contentMarkdown: String!
    $expectedSha256: String
  ) {
    updateProjectBotMemory(
      botId: $botId
      contentMarkdown: $contentMarkdown
      expectedSha256: $expectedSha256
    ) {
      botId
      contentMarkdown
      sha256
      syncedAt
      isOfflineSnapshot
      notice
    }
  }
`;

export const DISTILL_BOT_MEMORY = gql`
  mutation DistillBotMemory(
    $sessionId: ID!
    $botId: ID!
    $previewOnly: Boolean
    $proposalId: ID
    $summary: String
  ) {
    distillBotMemory(
      sessionId: $sessionId
      botId: $botId
      previewOnly: $previewOnly
      proposalId: $proposalId
      summary: $summary
    ) {
      proposalId
      previewOnly
      applied
      target
      baseVersion
      proposedContentMarkdown
      diff
      notice
    }
  }
`;
