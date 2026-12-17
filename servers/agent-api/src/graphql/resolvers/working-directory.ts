import { GraphQLError } from 'graphql';
import { workingDirectoryService } from '../../services/working-directory.js';
import { folderBrowserService } from '../../services/folder-browser.js';
import { worktreeService } from '../../services/worktree.js';
import { sessionService } from '../../services/session.js';
import {
  logLegacyAliasUse,
  resolveRequiredGraphQL,
} from '../../services/working-directory-alias.js';
import type { AuthContext } from './auth.js';

type Legacy = boolean;

function workingDirectoryError(err: unknown, legacy: Legacy): GraphQLError {
  const message = err instanceof Error ? err.message : String(err);
  let code: string | undefined;
  let canonical = message;
  if (message === 'Working directory not found' || message === 'Workspace not found') {
    canonical = 'Working directory not found';
    code = 'WORKING_DIRECTORY_NOT_FOUND';
  } else if (message === 'Working directory already exists' || message === 'Workspace already exists') {
    canonical = 'Working directory already exists';
    code = 'WORKING_DIRECTORY_ALREADY_EXISTS';
  } else if (message === 'Maximum working directories reached' || message === 'Maximum workspaces reached') {
    canonical = 'Maximum working directories reached';
    code = 'WORKING_DIRECTORY_LIMIT_REACHED';
  } else if (message === 'worktree path is not managed by this working directory' || message === 'worktreePath is not managed by this workspace') {
    canonical = 'worktree path is not managed by this working directory';
    code = 'BAD_USER_INPUT';
  }
  let outMessage = canonical;
  if (legacy) {
    if (canonical === 'Working directory not found') outMessage = 'Workspace not found';
    else if (canonical === 'Working directory already exists') outMessage = 'Workspace already exists';
    else if (canonical === 'Maximum working directories reached') outMessage = 'Maximum workspaces reached';
    else if (canonical === 'worktree path is not managed by this working directory') {
      outMessage = 'worktree path is not managed by this workspace';
    }
  }
  return new GraphQLError(outMessage, code ? { extensions: { code } } : undefined);
}

function requireUser(context: AuthContext): string {
  if (!context.currentUser) throw new GraphQLError('Not authenticated');
  return context.currentUser.id;
}

function legacyAlias(legacyName: string, canonicalName: string, surface: 'graphql' | 'mcp' = 'graphql') {
  logLegacyAliasUse(surface, legacyName, canonicalName);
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
      legacyAlias('controllerWorkspaces', 'workingDirectories');
      return workingDirectoryService.findAllByController(args.controllerId, userId);
    },
    workspaces: async (_p: unknown, _args: unknown, context: AuthContext) => {
      const userId = requireUser(context);
      legacyAlias('workspaces', 'visibleWorkingDirectories');
      return workingDirectoryService.findAllByUser(userId);
    },
    browseFolder: async (_p: unknown, args: { controllerId: string; path?: string }, context: AuthContext) => {
      const userId = requireUser(context);
      try {
        return await folderBrowserService.browse(args.controllerId, userId, args.path);
      } catch (err) {
        throw new GraphQLError((err as Error).message);
      }
    },
    getHomeDirectory: async (_p: unknown, args: { controllerId: string }, context: AuthContext) => {
      const userId = requireUser(context);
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
      const id = resolveRequiredGraphQL(
        { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
        'workspaceId',
      );
      if (args.workspaceId && !args.workingDirectoryId) legacyAlias('detectGitRepo.workspaceId', 'workingDirectoryId');
      try {
        return await workingDirectoryService.detectGitRepo(args.controllerId, id, userId);
      } catch (err) {
        throw workingDirectoryError(err, Boolean(args.workspaceId && !args.workingDirectoryId));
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
        throw workingDirectoryError(err, false);
      }
    },
    workspaceWorktrees: async (
      _p: unknown,
      args: { controllerId: string; workingDirectoryId?: string | null; workspaceId?: string | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      legacyAlias('workspaceWorktrees', 'workingDirectoryWorktrees');
      const id = resolveRequiredGraphQL(
        { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
        'workspaceId',
      );
      try {
        return await worktreeService.list(args.controllerId, id, userId);
      } catch (err) {
        throw workingDirectoryError(err, true);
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
      try {
        return await workingDirectoryService.create(args.input.controllerId, userId, args.input.path);
      } catch (err) {
        throw workingDirectoryError(err, false);
      }
    },
    createWorkspace: async (
      _p: unknown,
      args: { input: { controllerId: string; path: string } },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      legacyAlias('createWorkspace', 'createWorkingDirectory');
      try {
        return await workingDirectoryService.create(args.input.controllerId, userId, args.input.path);
      } catch (err) {
        throw workingDirectoryError(err, true);
      }
    },
    deleteWorkingDirectory: async (_p: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      return workingDirectoryService.delete(args.id, userId);
    },
    deleteWorkspace: async (_p: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      legacyAlias('deleteWorkspace', 'deleteWorkingDirectory');
      return workingDirectoryService.delete(args.id, userId);
    },
    clearWorkingDirectories: async (_p: unknown, args: { controllerId: string }, context: AuthContext) => {
      const userId = requireUser(context);
      return workingDirectoryService.clear(args.controllerId, userId);
    },
    clearWorkspaces: async (_p: unknown, args: { controllerId: string }, context: AuthContext) => {
      const userId = requireUser(context);
      legacyAlias('clearWorkspaces', 'clearWorkingDirectories');
      return workingDirectoryService.clear(args.controllerId, userId);
    },
    toggleWorkingDirectory: async (_p: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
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
      legacyAlias('toggleWorkspace', 'toggleWorkingDirectory');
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
      try {
        return await workingDirectoryService.setDefaultBranch(args.id, userId, args.defaultBranch);
      } catch (err) {
        throw workingDirectoryError(err, false);
      }
    },
    setWorkspaceDefaultBranch: async (
      _p: unknown,
      args: { id: string; defaultBranch: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      legacyAlias('setWorkspaceDefaultBranch', 'setWorkingDirectoryDefaultBranch');
      try {
        return await workingDirectoryService.setDefaultBranch(args.id, userId, args.defaultBranch);
      } catch (err) {
        throw workingDirectoryError(err, true);
      }
    },
    initGitRepo: async (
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
        return await workingDirectoryService.initGitRepo(args.controllerId, id, userId);
      } catch (err) {
        throw workingDirectoryError(err, Boolean(args.workspaceId && !args.workingDirectoryId));
      }
    },
    createFolder: async (
      _p: unknown,
      args: { controllerId: string; parentPath: string; folderName: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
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
      const id = resolveRequiredGraphQL(
        { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
        'workspaceId',
      );
      try {
        return await worktreeService.deleteWorktree(args.controllerId, id, args.worktreePath, userId);
      } catch (err) {
        if (err instanceof GraphQLError) {
          if (err.message === 'worktreePath is not managed by this workspace') {
            throw workingDirectoryError(err, Boolean(args.workspaceId && !args.workingDirectoryId));
          }
          throw err;
        }
        throw workingDirectoryError(err, Boolean(args.workspaceId && !args.workingDirectoryId));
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
      legacyAlias('workspaceArchiveImpact', 'workingDirectoryArchiveImpact');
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
