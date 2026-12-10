import { GraphQLError } from 'graphql';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  PAT_ERRORS,
  personalAccessTokenService,
  type CreatePatInput,
} from '../../services/personal-access-token-service.js';
import type { AuthContext } from './auth.js';

const logger = rootLogger.child({ component: 'pat' });

/** 错误文案白名单（contracts/pat.graphql 逐字）：命中透传，其余遮蔽为 internal error。 */
const PAT_ERROR_WHITELIST = new Set<string>([
  PAT_ERRORS.workspaceRequired,
  PAT_ERRORS.scopeRequired,
  PAT_ERRORS.expiryFuture,
  PAT_ERRORS.notFound,
  PAT_ERRORS.limitReached,
  PAT_ERRORS.workspaceNotFound,
  PAT_ERRORS.invalidName,
  PAT_ERRORS.invalidScope,
]);

function toGraphQLError(err: unknown): GraphQLError {
  if (err instanceof GraphQLError) return err;
  if (err instanceof Error && PAT_ERROR_WHITELIST.has(err.message)) {
    return new GraphQLError(err.message);
  }
  logger.error({ err }, 'personal access token operation failed');
  return new GraphQLError('internal error');
}

function requireUser(context: AuthContext): { userId: string; tenantId: string } {
  if (!context.currentUser) throw new GraphQLError('Not authenticated');
  const userId = context.currentUser.id;
  const tenantId =
    context.workspaceAccess?.tenantId ?? context.tenantId ?? context.currentUser.tenantId ?? userId;
  return { userId, tenantId };
}

export const patResolvers = {
  Query: {
    personalAccessTokens: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      const { userId } = requireUser(context);
      try {
        return await personalAccessTokenService.listByUser(userId);
      } catch (err) {
        throw toGraphQLError(err);
      }
    },
  },
  Mutation: {
    createPersonalAccessToken: async (
      _parent: unknown,
      args: { input: CreatePatInput },
      context: AuthContext,
    ) => {
      const { userId, tenantId } = requireUser(context);
      try {
        return await personalAccessTokenService.create(userId, tenantId, args.input);
      } catch (err) {
        throw toGraphQLError(err);
      }
    },
    revokePersonalAccessToken: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      const { userId } = requireUser(context);
      try {
        return await personalAccessTokenService.revoke(userId, args.id);
      } catch (err) {
        throw toGraphQLError(err);
      }
    },
  },
};
