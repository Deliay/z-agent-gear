import { GraphQLError } from 'graphql';
import {
  WorkgroupError,
  workgroupService,
  type WorkgroupMessageView,
  type WorkgroupView,
} from '../../services/workgroup/service.js';
import type { AuthContext } from './auth.js';

/**
 * 工作组 GraphQL resolvers（契约 `contracts/workgroup.graphql`）。
 *
 * - 写入口 = 角色级写收敛在 MCP + 用户侧 createWorkgroup / sendWorkgroupMessage 两入口；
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
    createWorkgroup: async (
      _parent: unknown,
      args: {
        input: {
          name: string;
          goal: string;
          controllerId: string;
          acpServerType: string;
          controllerWorkspaceId: string;
          modeId?: string | null;
          modelId?: string | null;
        };
      },
      context: AuthContext,
    ): Promise<WorkgroupView> => {
      const userId = requireUser(context);
      return wrap(() =>
        workgroupService.createByUser(userId, {
          ...args.input,
          modeId: args.input.modeId ?? undefined,
          modelId: args.input.modelId ?? undefined,
        }),
      );
    },
    sendWorkgroupMessage: async (
      _parent: unknown,
      args: {
        id: string;
        input: {
          slug?: string | null;
          subject?: string | null;
          description?: string | null;
          body: string;
          receivers?: string[] | null;
        };
      },
      context: AuthContext,
    ): Promise<WorkgroupMessageView> => {
      const userId = requireUser(context);
      return wrap(() =>
        workgroupService.sendMessageByHuman(userId, args.id, {
          slug: args.input.slug ?? undefined,
          subject: args.input.subject ?? undefined,
          description: args.input.description ?? undefined,
          body: args.input.body,
          receivers: args.input.receivers ?? undefined,
        }),
      );
    },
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
