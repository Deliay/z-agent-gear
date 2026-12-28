import { GraphQLError } from 'graphql';
import { todoService } from '../../services/todo-service.js';
import { sessionInteractionService } from '../../services/session-interaction-service.js';
import { sessionSSEService } from '../../services/session-sse.js';
import { publish } from '../../middleware/publish.js';
import { harnessLoginService } from '../../services/harness-login-service.js';
import type { AuthContext } from './auth.js';

type RespondedInteraction = {
  sessionId?: string;
  interactionId?: string;
  status?: string;
} | null;

/** 用户作答终态的用户级 SSE：跨标签页/工作流实例页与同页 refetch 双通道一致（提案 §5.1） */
function pushRespondedInteraction(userId: string, kind: 'ELICITATION' | 'PERMISSION', interaction: RespondedInteraction): void {
  if (!interaction) return;
  sessionSSEService.pushToUser(userId, {
    type: 'session_interaction',
    data: {
      sessionId: interaction.sessionId,
      interactionId: interaction.interactionId,
      kind,
      status: interaction.status,
    },
  });
}

export const todoResolvers = {
  // Mongoose 会把 schema 中声明的嵌套子文档物化为空对象（所有字段为 undefined），
  // 即使创建时未赋值。这里在非空校验前把它们归一为 null，
  // 避免非空标量字段（如 ElicitationRequestData.requestId）解析报错。
  TodoItem: {
    data: (todo: { data?: { requestId?: string } | null }) =>
      todo.data?.requestId ? todo.data : null,
    elicitationData: (todo: { elicitationData?: { requestId?: string } | null }) =>
      todo.elicitationData?.requestId ? todo.elicitationData : null,
    harnessLoginData: (todo: { harnessLoginData?: { requestId?: string } | null }) =>
      todo.harnessLoginData?.requestId ? todo.harnessLoginData : null,
    cliAttentionData: (todo: {
      cliAttentionData?: { sessionId?: unknown; attentionSeq?: unknown; message?: unknown } | null;
    }) =>
      todo.cliAttentionData?.sessionId &&
      typeof todo.cliAttentionData.attentionSeq === 'number' &&
      Number.isFinite(todo.cliAttentionData.attentionSeq)
        ? {
            sessionId: String(todo.cliAttentionData.sessionId),
            attentionSeq: todo.cliAttentionData.attentionSeq,
            message: typeof todo.cliAttentionData.message === 'string' ? todo.cliAttentionData.message : '',
          }
        : null,
    resolution: (todo: { resolution?: string | null }) => todo.resolution ?? null,
    resolvedAt: (todo: { resolvedAt?: Date | string | null }) =>
      todo.resolvedAt ? new Date(todo.resolvedAt).toISOString() : null,
    expiresAt: (todo: { expiresAt?: Date | string | null }) =>
      todo.expiresAt ? new Date(todo.expiresAt).toISOString() : null,
  },
  PermissionRequestData: {
    toolCall: (data: { toolCall?: { toolCallId?: string } | null }) =>
      data?.toolCall?.toolCallId ? data.toolCall : null,
  },
  Query: {
    getTodoList: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return todoService.getTodoList(context.currentUser.id);
    },
    getUnreadTodoCount: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return todoService.getUnreadTodoCount(context.currentUser.id);
    },
  },
  Mutation: {
    respondPermission: async (
      _parent: unknown,
      args: { requestId: string; outcome: string; optionId?: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }

      // CAS 先行：以 SessionInteraction（PENDING + 未过期 + 本人）为唯一权威判定与互斥点。
      // 未命中（已终结/已过期/非本人）不向 Agent publish，文案保持不变。
      const responded = (await sessionInteractionService.respondPermission({
        userId: context.currentUser.id,
        interactionId: args.requestId,
        outcome: args.outcome,
        optionId: args.optionId,
      })) as RespondedInteraction;
      if (!responded) {
        throw new GraphQLError('Todo item not found or already handled');
      }

      await publish('permission:response', {
        requestId: args.requestId,
        outcome: { outcome: args.outcome, optionId: args.optionId },
      });

      await todoService.markTodoAsResponded(args.requestId, context.currentUser.id);
      pushRespondedInteraction(context.currentUser.id, 'PERMISSION', responded);

      return true;
    },
    respondElicitation: async (
      _parent: unknown,
      args: { requestId: string; action: 'accept' | 'decline' | 'cancel'; values?: Record<string, unknown> },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }

      // CAS 先行：以 SessionInteraction 为唯一权威判定与互斥点（并发双击只有一次回传 Agent）
      const responded = (await sessionInteractionService.respondElicitation({
        userId: context.currentUser.id,
        interactionId: args.requestId,
        action: args.action,
        values: args.values,
      })) as RespondedInteraction;
      if (!responded) {
        throw new GraphQLError('Todo item not found or already handled');
      }

      await publish('elicitation:response', {
        requestId: args.requestId,
        action: args.action,
        ...(args.action === 'accept' && args.values ? { content: args.values } : {}),
      });

      await todoService.markTodoAsResponded(args.requestId, context.currentUser.id);

      const resolution = args.action === 'accept'
        ? 'accepted'
        : args.action === 'decline'
          ? 'declined'
          : 'cancelled';
      // 归属 + 终态单调由 Service 数据层强制：仅本人、仅 null→终态
      await todoService.markElicitationResolved(args.requestId, resolution, {
        userId: context.currentUser.id,
      });
      pushRespondedInteraction(context.currentUser.id, 'ELICITATION', responded);

      return true;
    },
    respondHarnessLogin: async (
      _parent: unknown,
      args: { requestId: string; action: 'cancel' },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }

      // 归属 + 终态前置校验：仅本人且仍待处理的登录引导才允许下发取消
      const owned = await todoService.isRespondableTodo(
        context.currentUser.id,
        args.requestId,
        'harness_login_request',
      );
      if (!owned) {
        // 设置项主动发起（D10）不建待办：按 requestId 归属键校验后直接下发 cancel
        const cancelled = await harnessLoginService.cancelOwnedByUser(
          context.currentUser.id,
          args.requestId,
        );
        if (!cancelled) {
          throw new GraphQLError('Todo item not found or already handled');
        }
        return true;
      }

      await publish('harness:login:cancel', { requestId: args.requestId });

      await todoService.markTodoAsResponded(args.requestId, context.currentUser.id);
      // 近似终态（controller 稍后回 resolved 再覆盖为同一终态；单调守卫保证不倒退）
      await todoService.markHarnessLoginResolved(args.requestId, 'cancelled', {
        userId: context.currentUser.id,
      });

      return true;
    },
    markTodoRead: async (
      _parent: unknown,
      args: { todoId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return todoService.markTodoRead(context.currentUser.id, args.todoId);
    },
    markAllTodoRead: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return todoService.markAllTodoRead(context.currentUser.id);
    },
    updatePermissionTimeout: async (
      _parent: unknown,
      args: { sessionId?: string | null; timeoutAction: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return todoService.updatePermissionTimeout(context.currentUser.id, args.sessionId ?? null, args.timeoutAction);
    },
    updateGlobalPermissionTimeout: async (
      _parent: unknown,
      args: { timeoutAction: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return todoService.updateGlobalPermissionTimeout(context.currentUser.id, args.timeoutAction);
    },
  },
};
