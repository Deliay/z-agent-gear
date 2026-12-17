export const workingDirectoryTypeDefs = `#graphql
  type WorkingDirectory {
    id: ID!
    userId: ID!
    controllerId: ID!
    name: String!
    path: String!
    isEnabled: Boolean!
    defaultBranch: String
    isGitRepo: Boolean
    createdAt: String!
    updatedAt: String!
  }

  # @deprecated 兼容别名：请使用 WorkingDirectory
  type ControllerWorkspace {
    id: ID!
    userId: ID!
    controllerId: ID!
    name: String!
    path: String!
    isEnabled: Boolean!
    defaultBranch: String
    isGitRepo: Boolean
    createdAt: String!
    updatedAt: String!
  }

  type FolderEntry {
    name: String!
    path: String!
    isDirectory: Boolean!
  }

  type GitRepoInfo {
    isGitRepo: Boolean!
    currentBranch: String
    branches: [String!]
    defaultBranch: String
  }

  type WorkingDirectoryWorktree {
    path: String!
    branch: String
    sessions: [Session!]!
    sessionCount: Int!
  }

  # @deprecated 兼容别名：请使用 WorkingDirectoryWorktree
  type WorkspaceWorktree {
    path: String!
    branch: String
    sessions: [Session!]!
    sessionCount: Int!
  }

  type WorktreeDeleteFailure {
    sessionId: ID!
    error: String!
  }

  type DeleteWorktreeResult {
    success: Boolean!
    closedSessionIds: [ID!]!
    failures: [WorktreeDeleteFailure!]!
    error: String
  }

  input CreateWorkingDirectoryInput {
    controllerId: ID!
    path: String!
  }

  # @deprecated 兼容别名：请使用 CreateWorkingDirectoryInput
  input CreateWorkspaceInput {
    controllerId: ID!
    path: String!
  }

  extend type Query {
    workingDirectories(controllerId: ID!): [WorkingDirectory!]!
    visibleWorkingDirectories: [WorkingDirectory!]!
    browseFolder(controllerId: ID!, path: String): [FolderEntry!]!
    getHomeDirectory(controllerId: ID!): String
    detectGitRepo(controllerId: ID!, workingDirectoryId: ID, workspaceId: ID): GitRepoInfo!
    workingDirectoryWorktrees(controllerId: ID!, workingDirectoryId: ID, workspaceId: ID): [WorkingDirectoryWorktree!]!
    controllerWorkspaces(controllerId: ID!): [ControllerWorkspace!]! @deprecated(reason: "use workingDirectories")
    workspaces: [ControllerWorkspace!]! @deprecated(reason: "use visibleWorkingDirectories")
    workspaceWorktrees(controllerId: ID!, workingDirectoryId: ID, workspaceId: ID): [WorkspaceWorktree!]! @deprecated(reason: "use workingDirectoryWorktrees")
  }

  extend type Mutation {
    createWorkingDirectory(input: CreateWorkingDirectoryInput!): WorkingDirectory!
    deleteWorkingDirectory(id: ID!): Boolean!
    clearWorkingDirectories(controllerId: ID!): Boolean!
    toggleWorkingDirectory(id: ID!): WorkingDirectory!
    setWorkingDirectoryDefaultBranch(id: ID!, defaultBranch: String!): WorkingDirectory!
    initGitRepo(controllerId: ID!, workingDirectoryId: ID, workspaceId: ID): Boolean!
    createFolder(controllerId: ID!, parentPath: String!, folderName: String!): FolderEntry!
    deleteWorktree(controllerId: ID!, workingDirectoryId: ID, workspaceId: ID, worktreePath: String!): DeleteWorktreeResult!
    createWorkspace(input: CreateWorkspaceInput!): ControllerWorkspace! @deprecated(reason: "use createWorkingDirectory")
    deleteWorkspace(id: ID!): Boolean! @deprecated(reason: "use deleteWorkingDirectory")
    clearWorkspaces(controllerId: ID!): Boolean! @deprecated(reason: "use clearWorkingDirectories")
    toggleWorkspace(id: ID!): ControllerWorkspace! @deprecated(reason: "use toggleWorkingDirectory")
    setWorkspaceDefaultBranch(id: ID!, defaultBranch: String!): ControllerWorkspace! @deprecated(reason: "use setWorkingDirectoryDefaultBranch")
  }
`;
