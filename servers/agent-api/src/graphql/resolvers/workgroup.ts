import { GraphQLError } from 'graphql';
import {
  WorkgroupError,
  workgroupService,
  type WorkgroupView,
} from '../../services/workgroup/service.js';
import type { AuthContext } from './auth.js';

/**
 * 工作组 GraphQL resolvers（契约 `contracts/workgroup.graphql`）。
 *
 * - 写入口收敛在 MCP，GraphQL 仅读查询 + 归档/删除两个生命周期变更；
 * - 未认证统一 `Not authenticated`；其余错误经 `wrap()` 收敛（WorkgroupError 文案透传，
 *   非业务错误一律 `internal error`，不泄露实现细节）。
 */

async function wrap<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof GraphQLError) throw err;
    if (err instanceof WorkgroupError) throw new GraphQLError(err.message);
    throw new GraphQLError('internal error');
  }
}

function requireUser(context: AuthContext): string {
  if (!context.currentUser) throw new GraphQLError('Not authenticated');
  return context.currentUser.id;
}

export const workgroupResolvers = {
  Query: {
    workgroups: async (
      _parent: unknown,
      _args: unknown,
      context: AuthContext,
    ): Promise<WorkgroupView[]> => {
      const userId = requireUser(context);
      return wrap(() => workgroupService.listViews(userId));
    },
    workgroup: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ): Promise<WorkgroupView | null> => {
      const userId = requireUser(context);
      return wrap(() => workgroupService.get(userId, args.id));
    },
    workgroupMessageBody: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ): Promise<{ id: string; body: string } | null> => {
      const userId = requireUser(context);
      return wrap(() => workgroupService.getMessageBodyForUser(userId, args.id));
    },
  },
  Mutation: {
    archiveWorkgroup: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ): Promise<WorkgroupView> => {
      const userId = requireUser(context);
      return wrap(() => workgroupService.archive(userId, args.id));
    },
    deleteWorkgroup: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ): Promise<boolean> => {
      const userId = requireUser(context);
      return wrap(() => workgroupService.delete(userId, args.id));
    },
  },
};
