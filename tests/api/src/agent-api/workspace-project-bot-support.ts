import { expect } from 'vitest';
import {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  gql,
  gqlRaw,
  gqlError,
  getDb,
  oid,
  waitFor,
  createTeamWorkspaceFixture,
  addTeamMember,
  assertRequiredEnv,
} from './workflow-resource-scope-support.js';
import { createFrontUser } from '../support/front-users.js';

export {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  gql,
  gqlRaw,
  gqlError,
  getDb,
  oid,
  waitFor,
  createFrontUser,
  createTeamWorkspaceFixture,
  addTeamMember,
  assertRequiredEnv,
};

export const BOT_FIELDS = `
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
`;

export const GET_BOTS = `
  query GetBots($scope: BotScope, $workingDirectoryId: ID) {
    bots(scope: $scope, workingDirectoryId: $workingDirectoryId) {
      ${BOT_FIELDS}
    }
  }
`;

export const GET_BOT = `
  query GetBot($id: ID!) {
    bot(id: $id) {
      ${BOT_FIELDS}
    }
  }
`;

export const GET_BOT_TOOL_GROUPS = `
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

export const CREATE_BOT = `
  mutation CreateBot($input: CreateBotInput!) {
    createBot(input: $input) {
      ${BOT_FIELDS}
    }
  }
`;

export const UPDATE_BOT = `
  mutation UpdateBot($id: ID!, $input: UpdateBotInput!) {
    updateBot(id: $id, input: $input) {
      ${BOT_FIELDS}
    }
  }
`;

export const DELETE_BOT = `
  mutation DeleteBot($id: ID!) {
    deleteBot(id: $id)
  }
`;

export const OPEN_BOT_SESSION = `
  mutation OpenBotSession($botId: ID!, $forceNew: Boolean) {
    openBotSession(botId: $botId, forceNew: $forceNew) {
      reused
      errorCode
      errorMessage
      session {
        id
        userId
        runtimeKind
        botId
        controllerId
        controllerName
        acpServerType
        status
        systemPrompt
        readOnlyReason
        ptyAvailable
        archived
        title
      }
    }
  }
`;

export const GET_WORKSPACE_BOT_MEMORY = `
  query GetWorkspaceBotMemory($botId: ID!) {
    workspaceBotMemory(botId: $botId) {
      botId
      contentMarkdown
      version
      updatedAt
    }
  }
`;

export const GET_WORKSPACE_BOT_MEMORY_EVENTS = `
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

export const UPDATE_WORKSPACE_BOT_MEMORY = `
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

export const REVERT_WORKSPACE_BOT_MEMORY = `
  mutation RevertWorkspaceBotMemory($botId: ID!, $targetVersion: Int!) {
    revertWorkspaceBotMemory(botId: $botId, targetVersion: $targetVersion) {
      botId
      contentMarkdown
      version
      updatedAt
    }
  }
`;

export const GET_PROJECT_BOT_MEMORY = `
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

export const UPDATE_PROJECT_BOT_MEMORY = `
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

export function assertExactError(
  errors: Array<{ message: string; extensions?: { code?: string } }> | undefined,
  expected: string,
): void {
  expect(errors && errors.length > 0).toBe(true);
  expect(errors![0].message).toBe(expected);
}

export async function readIndexes(collectionName: string) {
  const db = await getDb();
  return db.collection(collectionName).indexes();
}

export async function cleanupBotById(botId: string): Promise<void> {
  if (!HAS_MONGO) return;
  try {
    const db = await getDb();
    const id = oid(botId);
    await Promise.allSettled([
      db.collection('workspacebotmemoryevents').deleteMany({ botId: id }),
      db.collection('workspacebotmemories').deleteMany({ botId: id }),
      db.collection('sessions').deleteMany({ botId: id }),
      db.collection('bots').deleteOne({ _id: id }),
    ]);
  } catch {
    // ignore cleanup error
  }
}
