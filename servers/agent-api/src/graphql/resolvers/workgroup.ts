import { GraphQLError } from 'graphql';
import {
  WorkgroupError,
  workgroupService,
  normalizeMemberAgentConfig,
  type WorkgroupMessageView,
  type WorkgroupView,
} from '../../services/workgroup/service.js';
import {
  destroyGroupWorktrees,
  destroyMemberWorktree,
  destroySharedWorktree,
  getSharedWorktree,
  listWorkgroupWorktrees,
  type WorkgroupSharedWorktreeDestroyResult,
  type WorkgroupSharedWorktreeView,
  type WorkgroupWorktreeDestroyResult,
  type WorkgroupWorktreeView,
} from '../../services/workgroup/worktree-cleanup.js';
import type { AuthContext } from './auth.js';

/**
 * 工作组 GraphQL resolvers（契约 `contracts/workgroup.graphql`）。
 *
 * - 写入口 = 角色级写收敛在 MCP + 用户侧 createWorkgroup / sendWorkgroupMessage 两入口；
 * - 生命周期：archiveWorkgroup / deleteWorkgroup / destroyWorkgroupWorktree(s)；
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
      args: { archived?: boolean | null },
      context: AuthContext,
    ): Promise<WorkgroupView[]> => {
      const userId = requireUser(context);
      return wrap(() =>
        workgroupService.listViews(userId, args.archived ?? undefined),
      );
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
    workgroupWorktrees: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ): Promise<WorkgroupWorktreeView[]> => {
      const userId = requireUser(context);
      return wrap(() => listWorkgroupWorktrees(userId, args.id));
    },
    workgroupSharedWorktree: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ): Promise<WorkgroupSharedWorktreeView | null> => {
      const userId = requireUser(context);
      return wrap(() => getSharedWorktree(userId, args.id));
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
          worktreeMode?: string | null;
          initNewWorktree?: boolean | null;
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
          worktreeMode: args.input.worktreeMode ?? undefined,
          initNewWorktree: args.input.initNewWorktree ?? undefined,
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
      args: { id: string; destroyWorktrees?: boolean | null },
      context: AuthContext,
    ): Promise<WorkgroupView> => {
      const userId = requireUser(context);
      return wrap(() =>
        workgroupService.archive(userId, args.id, {
          destroyWorktrees: args.destroyWorktrees === true,
        }),
      );
    },
    deleteWorkgroup: async (
      _parent: unknown,
      args: { id: string; destroyWorktrees?: boolean | null },
      context: AuthContext,
    ): Promise<boolean> => {
      const userId = requireUser(context);
      return wrap(() =>
        workgroupService.delete(userId, args.id, {
          destroyWorktrees: args.destroyWorktrees !== false,
        }),
      );
    },
    destroyWorkgroupWorktree: async (
      _parent: unknown,
      args: { id: string; memberId: string },
      context: AuthContext,
    ): Promise<WorkgroupWorktreeDestroyResult> => {
      const userId = requireUser(context);
      return wrap(() => destroyMemberWorktree(userId, args.id, args.memberId));
    },
    destroyWorkgroupWorktrees: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ): Promise<WorkgroupWorktreeDestroyResult> => {
      const userId = requireUser(context);
      return wrap(() => destroyGroupWorktrees(userId, args.id));
    },
    destroyWorkgroupSharedWorktree: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ): Promise<WorkgroupSharedWorktreeDestroyResult> => {
      const userId = requireUser(context);
      return wrap(() => destroySharedWorktree(userId, args.id));
    },
  },
  /** Mongoose 嵌套子文档空对象物化归一（backend-rules）：缺 acpServerType → null（继承） */
  WorkgroupMember: {
    agentConfig: (parent: { agentConfig?: unknown }) =>
      normalizeMemberAgentConfig(parent?.agentConfig),
  },
};
