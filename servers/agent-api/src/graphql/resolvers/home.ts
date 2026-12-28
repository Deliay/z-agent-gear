import { GraphQLError } from 'graphql';
import { logger as rootLogger } from '../../observability/logger.js';
import { controllerService } from '../../services/controller.js';
import { workingDirectoryService } from '../../services/working-directory.js';
import { sessionService } from '../../services/session.js';
import { workflowInstanceService } from '../../services/workflow/instance.js';
import { configuredWorkflowService } from '../../services/workflow/configured.js';
import { workflowTemplateService } from '../../services/workflow/template.js';
import { todoService } from '../../services/todo-service.js';
import { sessionReviewService } from '../../services/session-review-service.js';
import { enrichSessionTitles } from '../../services/session-title.js';
import { gatewayService } from '../../services/gateway.js';
import { worktreeService } from '../../services/worktree.js';
import { quickJumpSearchService } from '../../services/quick-jump/quick-jump-search-service.js';
import { needsYouInboxService } from '../../services/needs-you/needs-you-inbox-service.js';
import { mapConfigured, mapInstance, mapTemplate } from './workflow.js';
import { buildWorkspaceContext } from './workspace.js';
import type { AuthContext } from './auth.js';

type Doc = Record<string, unknown>;

/** 单个分支失败降级为兜底值（聚合查询不因某一路失败拖垮整次查询） */
async function degrade<T>(branch: () => Promise<T>, fallback: T, label: string): Promise<T> {
  try {
    return await branch();
  } catch (err) {
    rootLogger.error({ component: 'home', branch: label, err }, 'homeOverview branch degraded');
    return fallback;
  }
}

const WORKTREE_FANOUT_TIMEOUT_MS = 5000;

/** 为可能长时间等待 Redis relay 的扇出加超时兜底，避免拖垮首页首屏 */
function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

const QUICK_JUMP_QUERY_MAX_LENGTH = 100;
const QUICK_JUMP_DEFAULT_LIMIT = 20;
const QUICK_JUMP_MIN_LIMIT = 1;
const QUICK_JUMP_MAX_LIMIT = 50;
const NEEDS_YOU_DEFAULT_LIMIT = 50;
const NEEDS_YOU_MIN_LIMIT = 1;
const NEEDS_YOU_MAX_LIMIT = 100;

function badUserInput(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
}

function requireUserId(context: AuthContext): string {
  if (!context.currentUser) {
    throw new GraphQLError('Not authenticated');
  }
  return context.currentUser.id;
}

function validateLimit(value: unknown, fallback: number, min: number, max: number, name: string): number {
  const limit = value === undefined || value === null ? fallback : value;
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < min ||
    limit > max
  ) {
    throw badUserInput(`${name} must be an integer between ${min} and ${max}`);
  }
  return limit;
}

export const homeResolvers = {
  Query: {
    quickJumpSearch: async (
      _parent: unknown,
      args: { query?: unknown; limit?: unknown },
      context: AuthContext,
    ) => {
      const userId = requireUserId(context);
      const rawQuery = args.query;
      if (typeof rawQuery !== 'string') {
        throw badUserInput('query must be a string');
      }
      const trimmed = rawQuery.trim();
      if (!trimmed) {
        return { items: [], truncated: false, partial: false };
      }
      if (trimmed.length > QUICK_JUMP_QUERY_MAX_LENGTH) {
        throw badUserInput(`query must be at most ${QUICK_JUMP_QUERY_MAX_LENGTH} characters`);
      }
      const limit = validateLimit(
        args.limit,
        QUICK_JUMP_DEFAULT_LIMIT,
        QUICK_JUMP_MIN_LIMIT,
        QUICK_JUMP_MAX_LIMIT,
        'limit',
      );
      try {
        return await quickJumpSearchService.search(userId, rawQuery, limit);
      } catch (err) {
        rootLogger.warn({ component: 'home', branch: 'quickJumpSearch', err }, 'quickJumpSearch branch degraded');
        return { items: [], truncated: false, partial: true };
      }
    },
    needsYouInbox: async (
      _parent: unknown,
      args: { limit?: unknown },
      context: AuthContext,
    ) => {
      const userId = requireUserId(context);
      const limit = validateLimit(
        args.limit,
        NEEDS_YOU_DEFAULT_LIMIT,
        NEEDS_YOU_MIN_LIMIT,
        NEEDS_YOU_MAX_LIMIT,
        'limit',
      );
      try {
        return await needsYouInboxService.list(userId, limit);
      } catch (err) {
        rootLogger.warn({ component: 'home', branch: 'needsYouInbox', err }, 'needsYouInbox branch degraded');
        return { items: [], totalCount: 0, truncated: false, partial: true };
      }
    },
    // 薄聚合 resolver：并行组合既有 service，不新增 service 层
    homeOverview: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      const userId = context.currentUser.id;
      const [
        controllers,
        sessions,
        workspaces,
        activeDocs,
        todos,
        unreadTodoCount,
        sessionReviews,
        configuredDocs,
        templateDocs,
        workspaceContext,
        needsYouCount,
      ] = await Promise.all([
        degrade<Doc[]>(
          async () => (await controllerService.findAllByUser(userId)) as Doc[],
          [],
          'controllers',
        ),
        degrade<Doc[]>(
          async () =>
            (await sessionService.findAllByUser(userId, {
              includeWorkflowSessions: false,
              archived: false,
            })) as Doc[],
          [],
          'sessions',
        ),
        degrade<Doc[]>(
          async () => (await workingDirectoryService.findAllByUser(userId)) as Doc[],
          [],
          'workspaces',
        ),
        degrade<Doc[]>(
          async () =>
            (await workflowInstanceService.list(userId, { archived: false })) as unknown as Doc[],
          [],
          'workflowInstances',
        ),
        degrade<Doc[]>(
          async () => (await todoService.getTodoList(userId)) as unknown as Doc[],
          [],
          'todos',
        ),
        degrade<number>(
          () => todoService.getUnreadTodoCount(userId),
          0,
          'unreadTodoCount',
        ),
        // Review 列表（PENDING 在前、终态 resolvedAt 倒序、上限 20）；单分支失败降级 []；
        // B3：批量补齐 sessionTitle（侧边栏辨识来源会话）
        degrade<Doc[]>(
          async () => {
            const reviews = (await sessionReviewService.listByUser(userId)) as unknown as Doc[];
            // 与 sessionReview/sessionReviews 共用同一批量补数 helper（缺失会话为 null）
            return enrichSessionTitles(reviews);
          },
          [],
          'sessionReviews',
        ),
        // 随 15s 轮询定时刷新：已配置工作流（复用既有映射）
        degrade<Doc[]>(
          async () =>
            (await configuredWorkflowService.listForUser(userId)).map((doc) =>
              mapConfigured(doc as unknown as Doc),
            ) as unknown as Doc[],
          [],
          'configuredWorkflows',
        ),
        // 随 15s 轮询定时刷新：工作流模板（复用既有映射）
        degrade<Doc[]>(
          async () =>
            (await workflowTemplateService.listForUser(userId)).map((doc) =>
              mapTemplate(doc as unknown as Doc),
            ) as unknown as Doc[],
          [],
          'workflowTemplates',
        ),
        // 工作区上下文：单次 accessibleWorkspaces 产出 myWorkspaces + myTenants
        degrade<{ myWorkspaces: Doc[]; myTenants: Doc[] }>(
          async () => {
            const built = await buildWorkspaceContext(userId, context);
            return built as unknown as { myWorkspaces: Doc[]; myTenants: Doc[] };
          },
          { myWorkspaces: [], myTenants: [] },
          'workspaceContext',
        ),
        degrade<number>(
          () => needsYouInboxService.count(userId),
          0,
          'needsYouCount',
        ),
      ]);

      return {
        controllers,
        sessions,
        sessionTotalCount: sessions.length,
        workingDirectories: workspaces,
        workspaces,
        workflowInstances: activeDocs.map((doc) => mapInstance(doc)),
        todos,
        unreadTodoCount,
        sessionReviews,
        configuredWorkflows: configuredDocs,
        workflowTemplates: templateDocs,
        workspaceContext,
        needsYouCount,
      };
    },
  },
  Controller: {
    // 嵌套惰性解析：仅查询语句选择 gateways 时执行（纯 DB 查询，不随控制器在线状态降级）；失败降级为空列表
    gateways: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const userId = context.currentUser?.id;
      if (!userId) {
        return { gateways: [], total: 0, limit: 0 };
      }
      return degrade(
        () => gatewayService.findAllByController(String(parent.id), userId),
        { gateways: [], total: 0, limit: 0 },
        `Controller(${String(parent.id)}).gateways`,
      );
    },
  },
  WorkingDirectory: {
    // 嵌套惰性解析：仅查询语句选择 worktrees 时执行；离线或失败降级为空列表
    worktrees: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const userId = context.currentUser?.id;
      if (!userId) {
        return [];
      }
      return degrade(
        () =>
          withTimeout(
            worktreeService.list(String(parent.controllerId), String(parent.id), userId),
            WORKTREE_FANOUT_TIMEOUT_MS,
            [],
          ),
        [],
        `WorkingDirectory(${String(parent.id)}).worktrees`,
      );
    },
  },
  ControllerWorkspace: {
    worktrees: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const userId = context.currentUser?.id;
      if (!userId) return [];
      return degrade(
        () =>
          withTimeout(
            worktreeService.list(String(parent.controllerId), String(parent.id), userId),
            WORKTREE_FANOUT_TIMEOUT_MS,
            [],
          ),
        [],
        `ControllerWorkspace(${String(parent.id)}).worktrees`,
      );
    },
  },
  WorkingDirectoryWorktree: {
    sessions: (parent: Doc) => parent.sessions ?? [],
  },
  WorkspaceWorktree: {
    sessions: (parent: Doc) => parent.sessions ?? [],
  },
};
