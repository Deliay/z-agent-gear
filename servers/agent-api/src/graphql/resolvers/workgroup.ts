import { GraphQLError, type GraphQLResolveInfo, type SelectionSetNode } from 'graphql';
import {
  WorkgroupError,
  workgroupService,
  normalizeMemberAgentConfig,
  type WorkgroupMemberView,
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
import type { WorkgroupSummaryView } from '../../services/workgroup/summary.js';

/**
 * 工作组 GraphQL resolvers（契约 `contracts/workgroup.graphql`）。
 *
 * - 写入口 = 角色级写收敛在 MCP + 用户侧 createWorkgroup / sendWorkgroupMessage 两入口；
 * - 生命周期：archiveWorkgroup / deleteWorkgroup / destroyWorkgroupWorktree(s)；
 * - 未认证统一 `Not authenticated`；其余错误经 `wrap()` 收敛（WorkgroupError 文案透传，
 *   非业务错误一律 `internal error`，不泄露实现细节）。
 */

/**
 * 错误信封（#762）：WorkgroupError 透传 `extensions.code` 与白名单化 `details`（可用清单），
 * `message` 逐字不变；非业务错误仍收敛 `internal error`（不带 code），不泄露实现细节。
 */
async function wrap<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof GraphQLError) throw err;
    if (err instanceof WorkgroupError) {
      throw new GraphQLError(err.message, {
        extensions: {
          code: err.code,
          ...(err.details ? { details: err.details } : {}),
        },
      });
    }
    throw new GraphQLError('internal error');
  }
}

function requireUser(context: AuthContext): string {
  if (!context.currentUser) throw new GraphQLError('Not authenticated');
  return context.currentUser.id;
}

/** WorkgroupMember 运行态字段集合（惰性装配选择集判定，D1） */
const MEMBER_RUNTIME_FIELDS = new Set([
  'statusUpdatedAt',
  'sessionStatus',
  'lastSessionActivityAt',
  'idleActionCount',
  'idleActionAt',
  'idleStalled',
  // #762：模型/模式读模型字段与运行态同一批装配（会话侧事实）
  'effectiveModelId',
  'effectiveModeId',
  'availableModels',
  'availableModes',
]);

function selectionWantsRuntime(
  selectionSet: SelectionSetNode | undefined,
  fragments: GraphQLResolveInfo['fragments'],
  insideMembers: boolean,
  depth = 0,
): boolean {
  if (!selectionSet || depth > 20) return false;
  for (const selection of selectionSet.selections) {
    if (selection.kind === 'Field') {
      if (insideMembers && MEMBER_RUNTIME_FIELDS.has(selection.name.value)) return true;
      const nextInside = insideMembers || selection.name.value === 'members';
      if (
        selection.selectionSet &&
        selectionWantsRuntime(selection.selectionSet, fragments, nextInside, depth + 1)
      ) {
        return true;
      }
    } else if (selection.kind === 'InlineFragment') {
      if (
        selectionWantsRuntime(selection.selectionSet, fragments, insideMembers, depth + 1)
      ) {
        return true;
      }
    } else if (selection.kind === 'FragmentSpread') {
      const fragment = fragments[selection.name.value];
      if (
        fragment &&
        selectionWantsRuntime(fragment.selectionSet, fragments, insideMembers, depth + 1)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 本请求是否请求了成员运行态字段（含 inline fragment 与 fragment spread）。
 * false → 服务端零额外聚合查询；true → 批量装配固定 2 次查询。
 */
export function wantsMemberRuntime(info: GraphQLResolveInfo): boolean {
  return info.fieldNodes.some((fieldNode) =>
    selectionWantsRuntime(fieldNode.selectionSet, info.fragments, false),
  );
}

export const workgroupResolvers = {
  Query: {
    workgroups: async (
      _parent: unknown,
      args: { archived?: boolean | null },
      context: AuthContext,
      info: GraphQLResolveInfo,
    ): Promise<WorkgroupView[]> => {
      const userId = requireUser(context);
      return wrap(() =>
        workgroupService.listViews(userId, args.archived ?? undefined, {
          withRuntime: wantsMemberRuntime(info),
        }),
      );
    },
    workgroupSummaries: async (
      _parent: unknown,
      args: { archived?: boolean | null },
      context: AuthContext,
    ): Promise<WorkgroupSummaryView[]> => {
      const userId = requireUser(context);
      return wrap(() => workgroupService.listSummaries(userId, args.archived ?? undefined));
    },
    workgroup: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
      info: GraphQLResolveInfo,
    ): Promise<WorkgroupView | null> => {
      const userId = requireUser(context);
      return wrap(() =>
        workgroupService.get(userId, args.id, {
          withRuntime: wantsMemberRuntime(info),
        }),
      );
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
          delivery?: 'QUEUE' | 'INTERRUPT' | null;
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
          delivery: args.input.delivery ?? undefined,
        }),
      );
    },
    nudgeWorkgroupMember: async (
      _parent: unknown,
      args: { id: string; memberId: string; note?: string | null },
      context: AuthContext,
    ): Promise<WorkgroupMessageView> => {
      const userId = requireUser(context);
      return wrap(() =>
        workgroupService.nudgeMember(userId, args.id, args.memberId, args.note ?? undefined),
      );
    },
    switchWorkgroupMemberModel: async (
      _parent: unknown,
      args: {
        workgroupId: string;
        memberId: string;
        modelId: string;
        modeId?: string | null;
        continuePrompt?: string | null;
      },
      context: AuthContext,
    ): Promise<WorkgroupMemberView> => {
      const userId = requireUser(context);
      const result = await wrap(() =>
        workgroupService.switchMemberModel(userId, {
          workgroupId: args.workgroupId,
          memberId: args.memberId,
          modelId: args.modelId,
          modeId: args.modeId ?? undefined,
          continuePrompt: args.continuePrompt ?? undefined,
        }),
      );
      // previousModelId 等编排元数据仅供 MCP 使用，不外泄到 GraphQL
      return result.member;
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
