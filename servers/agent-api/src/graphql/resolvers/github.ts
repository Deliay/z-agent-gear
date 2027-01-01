import { GraphQLError } from 'graphql';
import { githubService } from '../../services/github.js';
import type { GitHubAccountInfo } from '../../services/github.js';
import { githubTrackerService } from '../../services/github-tracker-service.js';
import {
  GitHubTrackerError,
  isGitHubTrackerError,
  toGitHubTrackerGraphQLError,
} from '../../services/github-tracker-errors.js';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  commitSettingsService,
  COMMIT_SETTINGS_ERRORS,
  type CommitSettingsInput,
} from '../../services/commit-settings-service.js';
import { getRedisClient } from '../../middleware/redis.js';
import { rethrowAsGraphQLError } from './errors.js';
import type { AuthContext } from './auth.js';

const logger = rootLogger.child({ component: 'github-resolver' });

const TRACKER_SAFE_ERRORS = new Set([
  'Working directory not found',
  'Session not found',
  'session is ended',
  'global workspace is read-only',
  'Controller not found',
  'Controller is offline',
]);

function mapTrackerQueryError(err: unknown, operation: string, trackerService: unknown): never {
  if (isGitHubTrackerError(err)) throw toGitHubTrackerGraphQLError(err);
  if (err instanceof GraphQLError) {
    logger.error({ err, operation }, 'github tracker graphql error');
    throw new GraphQLError('internal error');
  }
  if (err instanceof Error && TRACKER_SAFE_ERRORS.has(err.message)) {
    throw new GraphQLError(err.message);
  }
  logger.error({ err, operation }, 'github tracker operation failed');
  throw new GraphQLError('internal error');
}

function requireUser(context: AuthContext) {
  if (!context.currentUser) throw new GraphQLError('Not authenticated');
  return context.currentUser;
}

export const githubResolvers = {
  Query: {
    githubAccounts: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) throw new GraphQLError('Not authenticated');
      return githubService.getAccounts(context.currentUser.id);
    },
    commitSettings: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) throw new GraphQLError('Not authenticated');
      return commitSettingsService.getCommitSettings(context.currentUser.id);
    },
    personalGithubAccounts: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) throw new GraphQLError('Not authenticated');
      return githubService.getPersonalAccounts(context.currentUser.id);
    },
    githubAppUrl: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) throw new GraphQLError('Not authenticated');
      // 只读上下文（全局工作区 + developer）不得发起绑定（PRD：开发不能在全局工作区新增资源）
      if (context.workspaceAccess?.readOnly) {
        throw new GraphQLError('global workspace is read-only');
      }
      const { url, state } = await githubService.getAppUrl(context.currentUser.id);
      const redis = getRedisClient();
      // 多租户二期：state 携带发起绑定的工作区（OAuth 回调无请求上下文，需显式传递）
      await redis.set(
        `github:oauth:state:${state}`,
        JSON.stringify({
          userId: context.currentUser.id,
          workspaceId: context.workspaceAccess?.id ?? null,
        }),
        'EX',
        600,
      );
      return { url, state };
    },
    workingDirectoryGitHubRepo: async (
      _parent: unknown,
      args: { controllerId: string; workingDirectoryId: string },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      try {
        return await githubTrackerService.workingDirectoryGitHubRepo(
          user.id,
          args.controllerId,
          args.workingDirectoryId,
        );
      } catch (err) {
        mapTrackerQueryError(err, 'workingDirectoryGitHubRepo', githubTrackerService);
      }
    },
    repoIssues: async (
      _parent: unknown,
      args: {
        repoFullName: string;
        state?: string | null;
        labels?: string[] | null;
        page?: number | null;
        perPage?: number | null;
        refresh?: boolean | null;
        controllerId?: string | null;
        workingDirectoryId?: string | null;
      },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      try {
        return await githubTrackerService.repoIssues(user.id, args);
      } catch (err) {
        mapTrackerQueryError(err, 'repoIssues', githubTrackerService);
      }
    },
    repoIssueDetail: async (
      _parent: unknown,
      args: {
        repoFullName: string;
        number: number;
        refresh?: boolean | null;
        controllerId?: string | null;
        workingDirectoryId?: string | null;
      },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      try {
        return await githubTrackerService.repoIssueDetail(user.id, args);
      } catch (err) {
        mapTrackerQueryError(err, 'repoIssueDetail', githubTrackerService);
      }
    },
    repoPullRequests: async (
      _parent: unknown,
      args: {
        repoFullName: string;
        state?: string | null;
        page?: number | null;
        perPage?: number | null;
        refresh?: boolean | null;
        controllerId?: string | null;
        workingDirectoryId?: string | null;
      },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      try {
        return await githubTrackerService.repoPullRequests(user.id, args);
      } catch (err) {
        mapTrackerQueryError(err, 'repoPullRequests', githubTrackerService);
      }
    },
    repoPullRequestDetail: async (
      _parent: unknown,
      args: {
        repoFullName: string;
        number: number;
        refresh?: boolean | null;
        controllerId?: string | null;
        workingDirectoryId?: string | null;
      },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      try {
        return await githubTrackerService.repoPullRequestDetail(user.id, args);
      } catch (err) {
        mapTrackerQueryError(err, 'repoPullRequestDetail', githubTrackerService);
      }
    },
    repoLabels: async (
      _parent: unknown,
      args: {
        repoFullName: string;
        refresh?: boolean | null;
        controllerId?: string | null;
        workingDirectoryId?: string | null;
      },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      try {
        return await githubTrackerService.repoLabels(user.id, args);
      } catch (err) {
        mapTrackerQueryError(err, 'repoLabels', githubTrackerService);
      }
    },
  },
  Mutation: {
    unbindGitHubAccount: async (_parent: unknown, args: { accountId: string }, context: AuthContext) => {
      if (!context.currentUser) throw new GraphQLError('Not authenticated');
      try {
        return await githubService.unbindAccount(context.currentUser.id, args.accountId);
      } catch (err) {
        rethrowAsGraphQLError(err);
      }
    },
    refreshGitHubInstallations: async (_parent: unknown, args: { accountId: string }, context: AuthContext) => {
      if (!context.currentUser) throw new GraphQLError('Not authenticated');
      try {
        return await githubService.refreshInstallations(context.currentUser.id, args.accountId);
      } catch (err) {
        rethrowAsGraphQLError(err);
      }
    },
    updateCommitSettings: async (
      _parent: unknown,
      args: { input: CommitSettingsInput },
      context: AuthContext,
    ) => {
      if (!context.currentUser) throw new GraphQLError('Not authenticated');
      try {
        return await commitSettingsService.updateCommitSettings(context.currentUser.id, args.input);
      } catch (error) {
        // 白名单文案原样透传（前端逐字映射）；未知错误收敛
        const whitelist = Object.values(COMMIT_SETTINGS_ERRORS) as string[];
        const message = error instanceof Error ? error.message : '';
        throw new GraphQLError(
          whitelist.includes(message) ? message : 'invalid custom committer',
        );
      }
    },
  },
};
