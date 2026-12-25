import { GraphQLError } from 'graphql';
import { gatewayService } from '../../services/gateway.js';
import { config } from '../../config/index.js';
import { WORKSPACE_READ_ONLY_MESSAGE } from '../../services/workspace-context.js';
import type { AuthContext } from './auth.js';

const SERVICE_CODES = new Set(['NOT_FOUND', 'BAD_USER_INPUT', 'FORBIDDEN']);

export function toGatewayGraphQLError(err: unknown): GraphQLError {
  if (err instanceof GraphQLError) return err;
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && SERVICE_CODES.has(code)) {
    return new GraphQLError((err as Error).message, { extensions: { code } });
  }
  const message = err instanceof Error ? err.message : String(err);
  if (message === WORKSPACE_READ_ONLY_MESSAGE) {
    return new GraphQLError(message, { extensions: { code: 'FORBIDDEN' } });
  }
  if (
    message === 'Controller not found' ||
    message === 'Gateway not found or not active' ||
    message === 'Session not found'
  ) {
    return new GraphQLError(message, { extensions: { code: 'NOT_FOUND' } });
  }
  if (
    message === 'Session controller mismatch' ||
    message === 'Controller is not online'
  ) {
    return new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
  }
  return new GraphQLError(message);
}

export const gatewayResolvers = {
  Query: {
    gateways: async (_parent: unknown, args: { controllerId: string }, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gatewayService.findAllByController(args.controllerId, context.currentUser.id);
      } catch (err) {
        throw toGatewayGraphQLError(err);
      }
    },
  },
  Mutation: {
    createGateway: async (
      _parent: unknown,
      args: { controllerId: string; name: string; port: number },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gatewayService.create(
          args.controllerId,
          context.currentUser.id,
          args.name,
          args.port,
          config.gatewayMaxPerController,
        );
      } catch (err) {
        throw toGatewayGraphQLError(err);
      }
    },
    deleteGateway: async (
      _parent: unknown,
      args: { controllerId: string; name: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gatewayService.delete(args.controllerId, context.currentUser.id, args.name);
      } catch (err) {
        throw toGatewayGraphQLError(err);
      }
    },
    createGatewayPreviewToken: async (
      _parent: unknown,
      args: { sessionId?: string | null; controllerId: string; gatewayName: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gatewayService.createPreviewToken({
          userId: context.currentUser.id,
          sessionId: args.sessionId ?? null,
          controllerId: args.controllerId,
          gatewayName: args.gatewayName,
        });
      } catch (err) {
        throw toGatewayGraphQLError(err);
      }
    },
  },
};
