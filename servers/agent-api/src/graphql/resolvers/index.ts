import GraphQLJSON from 'graphql-type-json';
import { authResolvers } from './auth.js';
import { providerResolvers } from './provider.js';
import { modelResolvers } from './model.js';
import { controllerResolvers } from './controller.js';
import { workingDirectoryResolvers } from './working-directory.js';
import { sessionResolvers } from './session.js';
import { gatewayResolvers } from './gateway.js';
import { todoResolvers } from './todo.js';
import { mcpServerResolvers } from './mcp-server.js';
import { githubResolvers } from './github.js';
import { workflowResolvers } from './workflow.js';
import { homeResolvers } from './home.js';
import { settingsResolvers } from './settings.js';
import { billingResolvers } from './billing.js';
import { cloudHostResolvers } from './cloud-host.js';
import { cloudStorageResolvers } from './cloud-storage.js';
import { workspaceResolvers } from './workspace.js';
import { valutResolvers } from './valut.js';
import { customMcpResolvers } from './custom-mcp.js';
import { customToolResolvers } from './custom-tool.js';
import { knowledgeBaseResolvers } from './knowledge-base.js';
import { botResolvers } from './bot.js';
import { workgroupResolvers } from './workgroup.js';
import { notificationResolvers } from './notification.js';
import { imResolvers } from './im.js';
import { patResolvers } from './pat.js';
import { resourceScopeResolvers } from './resource-scope.js';
import { automationResolvers } from './automation.js';

export const resolvers = {
  JSON: GraphQLJSON,
  Query: {
    ...authResolvers.Query,
    ...providerResolvers.Query,
    ...modelResolvers.Query,
    ...controllerResolvers.Query,
    ...workingDirectoryResolvers.Query,
    ...sessionResolvers.Query,
    ...gatewayResolvers.Query,
    ...todoResolvers.Query,
    ...mcpServerResolvers.Query,
    ...githubResolvers.Query,
    ...workflowResolvers.Query,
    ...homeResolvers.Query,
    ...settingsResolvers.Query,
    ...billingResolvers.Query,
    ...cloudHostResolvers.Query,
    ...cloudStorageResolvers.Query,
    ...workspaceResolvers.Query,
    ...valutResolvers.Query,
    ...customMcpResolvers.Query,
    ...customToolResolvers.Query,
    ...knowledgeBaseResolvers.Query,
    ...botResolvers.Query,
    ...workgroupResolvers.Query,
    ...notificationResolvers.Query,
    ...imResolvers.Query,
    ...patResolvers.Query,
    ...automationResolvers.Query,
  },
  Mutation: {
    ...authResolvers.Mutation,
    ...providerResolvers.Mutation,
    ...modelResolvers.Mutation,
    ...controllerResolvers.Mutation,
    ...workingDirectoryResolvers.Mutation,
    ...sessionResolvers.Mutation,
    ...gatewayResolvers.Mutation,
    ...todoResolvers.Mutation,
    ...mcpServerResolvers.Mutation,
    ...githubResolvers.Mutation,
    ...workflowResolvers.Mutation,
    ...billingResolvers.Mutation,
    ...cloudHostResolvers.Mutation,
    ...cloudStorageResolvers.Mutation,
    ...workspaceResolvers.Mutation,
    ...valutResolvers.Mutation,
    ...customMcpResolvers.Mutation,
    ...customToolResolvers.Mutation,
    ...knowledgeBaseResolvers.Mutation,
    ...botResolvers.Mutation,
    ...workgroupResolvers.Mutation,
    ...notificationResolvers.Mutation,
    ...imResolvers.Mutation,
    ...patResolvers.Mutation,
    ...resourceScopeResolvers.Mutation,
    ...automationResolvers.Mutation,
  },
  User: {
    ...authResolvers.User,
  },
  ExternalLoginInfo: {
    ...authResolvers.ExternalLoginInfo,
  },
  Provider: {
    ...providerResolvers.Provider,
  },
  Model: {
    ...modelResolvers.Model,
  },
  Session: {
    ...sessionResolvers.Session,
  },
  TodoItem: {
    ...todoResolvers.TodoItem,
  },
  McpServer: {
    ...mcpServerResolvers.McpServer,
  },
  PermissionRequestData: {
    ...todoResolvers.PermissionRequestData,
  },
  WorkflowInstance: {
    ...workflowResolvers.WorkflowInstance,
  },
  WorkflowNode: {
    ...workflowResolvers.WorkflowNode,
  },
  Controller: {
    ...controllerResolvers.Controller,
    ...homeResolvers.Controller,
    ...cloudHostResolvers.Controller,
  },
  CloudHost: {
    ...cloudHostResolvers.CloudHost,
  },
  CloudStorage: {
    ...cloudStorageResolvers.CloudStorage,
  },
  CloudStorageSummary: {
    ...cloudStorageResolvers.CloudStorageSummary,
  },
  WorkingDirectory: {
    ...homeResolvers.WorkingDirectory,
  },
  ControllerWorkspace: {
    ...homeResolvers.ControllerWorkspace,
  },
  WorkingDirectoryWorktree: {
    ...homeResolvers.WorkingDirectoryWorktree,
  },
  WorkspaceWorktree: {
    ...homeResolvers.WorkspaceWorktree,
  },
  Workspace: {
    ...workspaceResolvers.Workspace,
  },
  Workgroup: {
    ...workgroupResolvers.Workgroup,
  },
  WorkgroupMember: {
    ...workgroupResolvers.WorkgroupMember,
  },
  WorkgroupSummary: {
    ...workgroupResolvers.WorkgroupSummary,
  },
  WorkspaceMember: {
    ...workspaceResolvers.WorkspaceMember,
  },
  Bot: {
    ...botResolvers.Bot,
  },
};
