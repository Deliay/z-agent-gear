import { GraphQLError } from 'graphql';
import { workingDirectoryService } from '../../services/working-directory.js';
import { folderBrowserService } from '../../services/folder-browser.js';
import { worktreeService } from '../../services/worktree.js';
import { sessionService } from '../../services/session.js';
import {
  logLegacyAliasUse,
  mapWorkingDirectoryError,
  resolveRequiredGraphQL,
} from '../../services/working-directory-alias.js';
import type { AuthContext } from './auth.js';

function requireWritable(context: AuthContext): void {
  if (context.workspaceAccess?.readOnly) {
    throw new GraphQLError('global workspace is read-only');
  }
}

function requireUser(context: AuthContext): string {
  if (!context.currentUser) throw new GraphQLError('Not authenticated');
  return context.currentUser.id;
}

export const workingDirectoryResolvers = {
  Query: {
    workingDirectories: async (_p: unknown, args: { controllerId: string }, context: AuthContext) => {
      const userId = requireUser(context);
      return workingDirectoryService.findAllByController(args.controllerId, userId);
    },
    visibleWorkingDirectories: async (_p: unknown, _args: unknown, context: AuthContext) => {
      const userId = requireUser(context);
      return workingDirectoryService.findAllByUser(userId);
    },
    controllerWorkspaces: async (_p: unknown, args: { controllerId: string }, context: AuthContext) => {
      const userId = requireUser(context);
      logLegacyAliasUse('graphql', 'controllerWorkspaces', 'workingDirectories');
      return workingDirectoryService.findAllByController(args.controllerId, userId);
    },
    workspaces: async (_p: unknown, _args: unknown, context: AuthContext) => {
      const userId = requireUser(context);
      logLegacyAliasUse('graphql', 'workspaces', 'visibleWorkingDirectories');
      return workingDirectoryService.findAllByUser(userId);
    },
    browseFolder: async (_p: unknown, args: { controllerId: string; path?: string }, context: AuthContext) => {
      const userId = requireUser(context);
      requireWritable(context);
      try {
        return await folderBrowserService.browse(args.controllerId, userId, args.path);
      } catch (err) {
        throw new GraphQLError((err as Error).message);
      }
    },
    getHomeDirectory: async (_p: unknown, args: { controllerId: string }, context: AuthContext) => {
      const userId = requireUser(context);
      requireWritable(context);
      try {
        return await folderBrowserService.getHomeDirectory(args.controllerId, userId);
      } catch (err) {
        throw new GraphQLError((err as Error).message);
      }
    },
    detectGitRepo: async (
      _p: unknown,
      args: { controllerId: string; workingDirectoryId?: string | null; workspaceId?: string | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      requireWritable(context);
      const id = resolveRequiredGraphQL(
        { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
        'workspaceId',
      );
      try {
        return await workingDirectoryService.detectGitRepo(args.controllerId, id, userId);
      } catch (err) {
        throw mapWorkingDirectoryError(err, Boolean(args.workspaceId && !args.workingDirectoryId));
      }
    },
    workingDirectoryWorktrees: async (
      _p: unknown,
      args: { controllerId: string; workingDirectoryId?: string | null; workspaceId?: string | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      const id = resolveRequiredGraphQL(
        { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
        'workspaceId',
      );
      try {
        return await worktreeService.list(args.controllerId, id, userId);
      } catch (err) {
        throw mapWorkingDirectoryError(err, false);
      }
    },
    workspaceWorktrees: async (
      _p: unknown,
      args: { controllerId: string; workingDirectoryId?: string | null; workspaceId?: string | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      logLegacyAliasUse('graphql', 'workspaceWorktrees', 'workingDirectoryWorktrees');
      const id = resolveRequiredGraphQL(
        { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
        'workspaceId',
      );
      try {
        return await worktreeService.list(args.controllerId, id, userId);
      } catch (err) {
        throw mapWorkingDirectoryError(err, true);
      }
    },
  },
  Mutation: {
    createWorkingDirectory: async (
      _p: unknown,
      args: { input: { controllerId: string; path: string } },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      requireWritable(context);
      try {
        return await workingDirectoryService.create(args.input.controllerId, userId, args.input.path);
      } catch (err) {
        throw mapWorkingDirectoryError(err, false);
      }
    },
    createWorkspace: async (
      _p: unknown,
      args: { input: { controllerId: string; path: string } },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      requireWritable(context);
      logLegacyAliasUse('graphql', 'createWorkspace', 'createWorkingDirectory');
      try {
        return await workingDirectoryService.create(args.input.controllerId, userId, args.input.path);
      } catch (err) {
        throw mapWorkingDirectoryError(err, true);
      }
    },
    deleteWorkingDirectory: async (_p: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      requireWritable(context);
      return workingDirectoryService.delete(args.id, userId);
    },
    deleteWorkspace: async (_p: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      requireWritable(context);
      logLegacyAliasUse('graphql', 'deleteWorkspace', 'deleteWorkingDirectory');
      return workingDirectoryService.delete(args.id, userId);
    },
    clearWorkingDirectories: async (_p: unknown, args: { controllerId: string }, context: AuthContext) => {
      const userId = requireUser(context);
      requireWritable(context);
      return workingDirectoryService.clear(args.controllerId, userId);
    },
    clearWorkspaces: async (_p: unknown, args: { controllerId: string }, context: AuthContext) => {
      const userId = requireUser(context);
      requireWritable(context);
      logLegacyAliasUse('graphql', 'clearWorkspaces', 'clearWorkingDirectories');
      return workingDirectoryService.clear(args.controllerId, userId);
    },
    toggleWorkingDirectory: async (_p: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      requireWritable(context);
      const result = await workingDirectoryService.toggle(args.id, userId);
      if (!result) {
        throw new GraphQLError('Working directory not found', {
          extensions: { code: 'WORKING_DIRECTORY_NOT_FOUND' },
        });
      }
      return result;
    },
    toggleWorkspace: async (_p: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      requireWritable(context);
      logLegacyAliasUse('graphql', 'toggleWorkspace', 'toggleWorkingDirectory');
      const result = await workingDirectoryService.toggle(args.id, userId);
      if (!result) {
        throw new GraphQLError('Workspace not found', {
          extensions: { code: 'WORKING_DIRECTORY_NOT_FOUND' },
        });
      }
      return result;
    },
    setWorkingDirectoryDefaultBranch: async (
      _p: unknown,
      args: { id: string; defaultBranch: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      requireWritable(context);
      try {
        return await workingDirectoryService.setDefaultBranch(args.id, userId, args.defaultBranch);
      } catch (err) {
        throw mapWorkingDirectoryError(err, false);
      }
    },
    setWorkspaceDefaultBranch: async (
      _p: unknown,
      args: { id: string; defaultBranch: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      requireWritable(context);
      logLegacyAliasUse('graphql', 'setWorkspaceDefaultBranch', 'setWorkingDirectoryDefaultBranch');
      try {
        return await workingDirectoryService.setDefaultBranch(args.id, userId, args.defaultBranch);
      } catch (err) {
        throw mapWorkingDirectoryError(err, true);
      }
    },
    initGitRepo: async (
      _p: unknown,
      args: { controllerId: string; workingDirectoryId?: string | null; workspaceId?: string | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      requireWritable(context);
      const id = resolveRequiredGraphQL(
        { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
        'workspaceId',
      );
      try {
        return await workingDirectoryService.initGitRepo(args.controllerId, id, userId);
      } catch (err) {
        throw mapWorkingDirectoryError(err, Boolean(args.workspaceId && !args.workingDirectoryId));
      }
    },
    createFolder: async (
      _p: unknown,
      args: { controllerId: string; parentPath: string; folderName: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      requireWritable(context);
      try {
        return await workingDirectoryService.createFolder(
          args.controllerId,
          userId,
          args.parentPath,
          args.folderName,
        );
      } catch (err) {
        throw new GraphQLError((err as Error).message);
      }
    },
    deleteWorktree: async (
      _p: unknown,
      args: {
        controllerId: string;
        workingDirectoryId?: string | null;
        workspaceId?: string | null;
        worktreePath: string;
      },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      requireWritable(context);
      const id = resolveRequiredGraphQL(
        { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
        'workspaceId',
      );
      try {
        return await worktreeService.deleteWorktree(args.controllerId, id, args.worktreePath, userId);
      } catch (err) {
        throw mapWorkingDirectoryError(err, Boolean(args.workspaceId && !args.workingDirectoryId));
      }
    },
    // 删除工作目录影响预查询（canonical + 旧别名统一收敛在此）
    workingDirectoryArchiveImpact: async (_p: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      const directory = await workingDirectoryService.findById(args.id, userId);
      if (!directory) {
        throw new GraphQLError('Working directory not found', {
          extensions: { code: 'WORKING_DIRECTORY_NOT_FOUND' },
        });
      }
      const matched = await sessionService.matchWorkspaceSessions(
        {
          _id: directory.id,
          controllerId: directory.controllerId,
          path: directory.path,
          name: directory.name,
        },
        userId,
      );
      return { sessionCount: matched.filter((doc) => !doc.archivedAt).length };
    },
    workspaceArchiveImpact: async (_p: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      logLegacyAliasUse('graphql', 'workspaceArchiveImpact', 'workingDirectoryArchiveImpact');
      const directory = await workingDirectoryService.findById(args.id, userId);
      if (!directory) {
        throw new GraphQLError('Workspace not found', {
          extensions: { code: 'WORKING_DIRECTORY_NOT_FOUND' },
        });
      }
      const matched = await sessionService.matchWorkspaceSessions(
        {
          _id: directory.id,
          controllerId: directory.controllerId,
          path: directory.path,
          name: directory.name,
        },
        userId,
      );
      return { sessionCount: matched.filter((doc) => !doc.archivedAt).length };
    },
  },
};

/** @deprecated 兼容导出名 */
export const controllerWorkspaceResolvers = workingDirectoryResolvers;
