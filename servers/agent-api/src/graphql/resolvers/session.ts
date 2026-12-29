import { GraphQLError } from 'graphql';
import path from 'path';
import { normalizeSessionRuntimeKind } from '../../models/session.js';
import { sessionService } from '../../services/session.js';
import { sessionHandoffService } from '../../services/session-handoff.js';
import { sessionImportService } from '../../services/session-import.js';
import { workingDirectoryService } from '../../services/working-directory.js';
import { mapWorkingDirectoryError, resolveRequiredGraphQL } from '../../services/working-directory-alias.js';
import { modelService } from '../../services/model.js';
import { featuresFromSnapshot } from '../../services/agent-capabilities.js';
import { inferModelSource } from '../../services/model-source.js';
import { cloudHostService } from '../../services/cloud-host-service.js';
import { sessionReviewService } from '../../services/session-review-service.js';
import { ReviewValidationError } from '../../services/session-review-validation.js';
import { enrichSessionTitles } from '../../services/session-title.js';
import { sessionInteractionService } from '../../services/session-interaction-service.js';
import { sessionAuthService } from '../../services/session-auth-service.js';
import { harnessLoginService } from '../../services/harness-login-service.js';
import { sessionQueueService } from '../../services/session-queue.js';
import { sessionQueueDispatcher } from '../../services/session-queue-dispatcher.js';
import { sessionQueueSteeringService } from '../../services/session-queue-steering.js';
import { checkpointService, CheckpointError } from '../../services/checkpoint-service.js';
import {
  SESSION_MESSAGE_ERRORS,
  sessionMessageService,
} from '../../services/session-message-service.js';
import { gitChangesService, GitChangesError } from '../../services/git-changes-service.js';
import { githubTrackerService } from '../../services/github-tracker-service.js';
import {
  isGitHubTrackerError,
  toGitHubTrackerGraphQLError,
} from '../../services/github-tracker-errors.js';
import {
  githubIssueSessionService,
  type CreateSessionFromIssueInput,
} from '../../services/github-issue-session.js';
import {
  prFeedbackDispatchService,
  type DispatchPrFeedbackInput,
} from '../../services/pr-feedback-dispatch.js';
import { Controller } from '../../models/controller.js';
import { CloudHost } from '../../models/cloud-host.js';
import { Session } from '../../models/session.js';
import { SessionPlan } from '../../models/session-plan.js';
import { actorFilter } from '../../services/workspace-context.js';
import { isBotSessionOwnedBy } from '../../services/bot/session-ownership.js';
import { allocatePtyId, issuePtyToken } from '../../services/pty-token.js';
import { terminalTakeoverService } from '../../services/terminal-takeover.js';
import { assertSessionChatWritable } from '../../services/session-write-guard.js';
import { resolveSessionScopeForPty } from '../../services/resource-scope/session-gate.js';
import { config } from '../../config/index.js';
import { getRedisClient } from '../../middleware/redis.js';
import { publish } from '../../middleware/publish.js';
import { logger as rootLogger } from '../../observability/logger.js';
import type { AuthContext } from './auth.js';

type Doc = Record<string, unknown>;

const logger = rootLogger.child({ component: 'session-resolver' });

/** `cancelGeneration` / PTY 签发可透传的写路径业务错误（其余一律 internal error） */
const SESSION_WRITE_ERROR_WHITELIST = new Set([
  'session is ended',
  'pty is not available',
  'pty endpoint is not configured',
  'session takeover is active',
  'terminal cli session does not support chat input',
  'cli session is not running',
  'pty cli hook is not supported by controller',
  'pty is not available on controller',
  'session takeover is not available',
  'tui attach command is not allowed for pty cli mode',
]);

/** 轮次快照/回滚业务错误 → GraphQL error（非业务异常遮蔽为 internal error） */
function mapCheckpointError(err: unknown): GraphQLError {
  if (err instanceof CheckpointError) {
    if (err.code === 'NOT_FOUND') return new GraphQLError(err.message);
    return new GraphQLError(err.message, { extensions: { code: err.code } });
  }
  // 只读六场景（assertSessionWritable）等既有写路径业务错误逐字透传，与 sendSessionMessage 同口径
  if (err instanceof Error && SESSION_WRITE_ERROR_WHITELIST.has(err.message)) {
    return new GraphQLError(err.message);
  }
  logger.error({ err }, 'checkpoint operation failed');
  return new GraphQLError('internal error');
}

/** Git 变更/交付业务错误 → GraphQL error（守卫类逐字透传，其余遮蔽为 internal error） */
function mapGitChangesError(err: unknown): GraphQLError {
  if (err instanceof GitChangesError) {
    if (err.code === 'NOT_FOUND') return new GraphQLError(err.message);
    return new GraphQLError(err.message, { extensions: { code: err.code } });
  }
  if (err instanceof Error && SESSION_WRITE_ERROR_WHITELIST.has(err.message)) {
    return new GraphQLError(err.message);
  }
  logger.error({ err }, 'git changes operation failed');
  return new GraphQLError('internal error');
}

/** GitHub Tracker 相关 query/mutation 统一错误映射（保留 extensions + 只读/归属安全文案）。 */
function mapTrackerError(err: unknown, operation: string): GraphQLError {
  if (isGitHubTrackerError(err)) return toGitHubTrackerGraphQLError(err);
  if (err instanceof GraphQLError) return err;
  if (err instanceof GitChangesError) return mapGitChangesError(err);
  if (err instanceof Error) {
    const message = err.message;
    if (
      SESSION_WRITE_ERROR_WHITELIST.has(message) ||
      message === 'Session not found' ||
      message === 'Working directory not found' ||
      message === 'Controller not found' ||
      message === 'Controller is offline' ||
      message === 'global workspace is read-only' ||
      message.startsWith('unsupported harness type:') ||
      message.startsWith('invalid harness key:')
    ) {
      return new GraphQLError(message);
    }
  }
  logger.error({ err, operation }, 'github tracker operation failed');
  return new GraphQLError('internal error');
}

/** sessionFileContent 轮询口径（裁决 4）：500ms × 30 ≈ 15s */
const FILE_CONTENT_POLL_INTERVAL_MS = 500;
const FILE_CONTENT_POLL_ATTEMPTS = 30;
const FILE_CONTENT_TIMEOUT_MESSAGE = 'Controller offline or file read timeout';
/** 错误文案白名单（裁决 12） */
const FILE_CONTENT_ERROR_WHITELIST = new Set([
  'file too large',
  'binary file',
  'not found',
  'permission denied',
]);

/**
 * 会话文件读取（fs:read-file relay）：路径守卫（裁决 12，与 controller 白名单双保险）+
 * 发布 session:command + 轮询 Redis `fs:read-file:{requestId}`。只读会话允许读取。
 */
async function fetchSessionFileContent(
  session: Doc,
  rawPath: string,
): Promise<{ path: string; content: string; truncated: boolean; sizeBytes: number }> {
  const root = path.resolve(String(session.worktreePath ?? session.cwd ?? ''));
  const absPath = path.resolve(root, rawPath);
  const rel = path.relative(root, absPath);
  const outside = rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  if (outside) {
    throw new GraphQLError('path out of session workspace', { extensions: { code: 'BAD_USER_INPUT' } });
  }
  const display = rel.split(path.sep).join('/');
  const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const redis = getRedisClient();
  await publish('session:command', {
    type: 'fs:read-file',
    requestId,
    controllerId: String(session.controllerId),
    path: absPath,
  });
  for (let i = 0; i < FILE_CONTENT_POLL_ATTEMPTS; i++) {
    await new Promise((resolve) => setTimeout(resolve, FILE_CONTENT_POLL_INTERVAL_MS));
    const raw = await redis.get(`fs:read-file:${requestId}`);
    if (!raw) continue;
    let parsed: {
      success?: boolean;
      content?: string;
      truncated?: boolean;
      sizeBytes?: number;
      error?: string;
    };
    try {
      parsed = JSON.parse(raw);
    } catch {
      break;
    }
    if (parsed.success) {
      return {
        path: display,
        content: parsed.content ?? '',
        truncated: Boolean(parsed.truncated),
        sizeBytes: Number(parsed.sizeBytes ?? 0),
      };
    }
    const message = typeof parsed.error === 'string' && FILE_CONTENT_ERROR_WHITELIST.has(parsed.error)
      ? parsed.error
      : 'not found';
    throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
  }
  throw new GraphQLError(FILE_CONTENT_TIMEOUT_MESSAGE, { extensions: { code: 'BAD_USER_INPUT' } });
}

/** `Session.plans` 单请求内按会话去重缓存（避免列表 N+1 放大） */
const sessionPlansCache = new WeakMap<object, Map<string, Promise<Record<string, unknown>[]>>>();

/**
 * 队列 Mutation 错误口径：业务 GraphQLError（BAD_USER_INPUT / QUEUE_FULL /
 * QUEUED_PROMPT_NOT_FOUND / Session not found）逐字透传；只读白名单逐字；
 * 基础设施异常遮蔽为 internal error（不泄露连接串/集合名）。
 */
async function runQueueMutation<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (err) {
    if (err instanceof GraphQLError) throw err;
    if (err instanceof CheckpointError) throw mapCheckpointError(err);
    if (err instanceof Error && SESSION_WRITE_ERROR_WHITELIST.has(err.message)) {
      throw new GraphQLError(err.message);
    }
    if (err instanceof Error && err.message === 'Session not found') {
      throw new GraphQLError('Session not found');
    }
    logger.error({ event: 'session-queue-mutation-failed', sessionId, err }, 'session queue mutation failed');
    throw new GraphQLError('internal error');
  }
}

/** 会话计划只读投影（sessionplans → GraphQL SessionPlan） */
async function loadSessionPlans(
  context: object,
  sessionId: string,
): Promise<Record<string, unknown>[]> {
  let cache = sessionPlansCache.get(context);
  if (!cache) {
    cache = new Map();
    sessionPlansCache.set(context, cache);
  }
  let pending = cache.get(sessionId);
  if (!pending) {
    pending = SessionPlan.find({ sessionId })
      .sort({ updatedAt: -1, planId: 1 })
      .lean() as unknown as Promise<Record<string, unknown>[]>;
    cache.set(sessionId, pending);
  }
  return (await pending).map((doc) => ({
    planId: String(doc.planId ?? ''),
    planType: String(doc.planType ?? 'items').toUpperCase(),
    entries: (Array.isArray(doc.entries) ? doc.entries : []).map((entry) => {
      const record = (entry ?? {}) as Record<string, unknown>;
      return {
        content: typeof record.content === 'string' ? record.content : '',
        priority: typeof record.priority === 'string' ? record.priority : '',
        status: typeof record.status === 'string' ? record.status : 'pending',
      };
    }),
    content: typeof doc.content === 'string' ? doc.content : null,
    path: typeof doc.path === 'string' ? doc.path : null,
    updatedAt: (doc.updatedAt instanceof Date ? doc.updatedAt : new Date()).toISOString(),
  }));
}

export const sessionResolvers = {
  Session: {
    runtimeKind: (parent: Doc) => normalizeSessionRuntimeKind(parent.runtimeKind),
    botId: (parent: Doc) => (parent.botId != null ? String(parent.botId) : null),
    workingDirectoryId: (parent: Doc) =>
      (parent.workingDirectoryId ?? parent.controllerWorkspaceId) != null
        ? String(parent.workingDirectoryId ?? parent.controllerWorkspaceId)
        : null,
    /** D-1：只读判定不依赖 controllers 列表命中（软删除后列表会过滤该 Controller）。 */
    controllerType: async (parent: Doc, _args: unknown, context: AuthContext) => {
      if (normalizeSessionRuntimeKind(parent.runtimeKind) === 'HOSTED_TOOL_LOOP' || !parent.controllerId) {
        return null;
      }
      const userId = context.currentUser?.id;
      if (!userId) return null;
      // 工作区上下文内按工作区可见集查询（团队租户可查看他人创建的控制器）；
      // 无上下文（引擎/内部/迁移）仍回退 userId 归属校验。
      const controller = await Controller.findOne({
        _id: parent.controllerId,
        ...actorFilter(userId),
      }).lean();
      return controller?.type ?? null;
    },
    cloudHost: async (parent: Doc, _args: unknown, context: AuthContext) => {
      if (normalizeSessionRuntimeKind(parent.runtimeKind) === 'HOSTED_TOOL_LOOP' || !parent.controllerId) {
        return null;
      }
      const userId = context.currentUser?.id;
      if (!userId) return null;
      const controller = await Controller.findOne({
        _id: parent.controllerId,
        ...actorFilter(userId),
      }).lean();
      if (controller?.type !== 'cloud') return null;
      // 不过滤 deletedAt：软删除后仍需返回留档对象供前端只读判定。
      const host = await CloudHost.findOne({
        controllerId: String(parent.controllerId),
        ...actorFilter(userId),
      }).lean();
      if (!host) return null;
      return cloudHostService.mapCloudHost(host as Doc, 0);
    },
    agentCapabilities: (session: Record<string, unknown>) => session.agentCapabilities ?? null,
    modelAccessMode: (session: Record<string, unknown>) => {
      const mode = session.modelAccessMode;
      if (mode === 'protocol') return 'PROTOCOL';
      if (mode === 'file-sync') return 'FILE_SYNC';
      if (mode === 'fallback') return 'FALLBACK';
      return null;
    },
    /**
     * 统一只读原因（D5：与写路径同一判定函数的只读版，实时计算不落库）。
     * 三场景：控制器缺失 / 工作目录缺失 / 云容器终态；null=可写。
     * **必须落在 `sessionResolvers.Session` 内**（`resolvers/index.ts` spread 登记，backend-rules 陷阱）。
     */
    readOnlyReason: async (
      parent: Doc,
      _args: unknown,
      context: AuthContext,
    ) => {
      const userId = context.currentUser?.id;
      if (!userId) return null;
      return sessionService.resolveSessionReadOnlyReason(parent, userId);
    },
    /**
     * 交互式 PTY 能力（Issue #725，派生读模型不落库）：
     * 所属控制器 `ptyAvailable === true` 且部署已配置浏览器可达 endpoint。
     * **必须落在 `sessionResolvers.Session` 内**（`resolvers/index.ts` spread 登记）。
     */
    ptyAvailable: async (parent: Doc, _args: unknown, context: AuthContext) => {
      if (normalizeSessionRuntimeKind(parent.runtimeKind) === 'HOSTED_TOOL_LOOP' || !parent.controllerId) {
        return false;
      }
      const userId = context.currentUser?.id;
      if (!userId) return false;
      if (!config.controllerApiPublicEndpoint) return false;
      const controller = await Controller.findOne({
        _id: parent.controllerId,
        ...actorFilter(userId),
      })
        .select('ptyAvailable')
        .lean();
      return controller?.ptyAvailable === true;
    },
    protocolMode: (parent: Doc) =>
      parent.protocolMode === 'PTY_CLI' ? 'PTY_CLI' : 'ACP',
    terminalTakeoverActive: (parent: Doc) => parent.terminalTakeoverActive === true,
    cliAttentionActive: (parent: Doc) => parent.cliAttentionActive === true,
    cliAttentionMessage: (parent: Doc) =>
      typeof parent.cliAttentionMessage === 'string' ? parent.cliAttentionMessage : null,
    tuiAttachAvailable: async (parent: Doc, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) return false;
      if (normalizeSessionRuntimeKind(parent.runtimeKind) === 'HOSTED_TOOL_LOOP') return false;
      try {
        const readOnlyReason = await sessionService.resolveSessionReadOnlyReason(
          parent,
          context.currentUser.id,
        );
        const availability = await terminalTakeoverService.evaluateTakeoverAvailability(parent, {
          userId: context.currentUser.id,
          readOnly: Boolean(readOnlyReason),
        });
        return availability.available;
      } catch {
        return false;
      }
    },
    features: (session: Record<string, unknown>) => featuresFromSnapshot(session.agentCapabilities),
    /**
     * 当前计划集合（多计划独立存储）：从 sessionplans 直读，刷新不依赖历史消息。
     * **必须落在 `sessionResolvers.Session` 内**（`resolvers/index.ts` spread 登记）。
     */
    plans: (
      session: Record<string, unknown>,
      _args: unknown,
      context: AuthContext,
    ) => {
      const sessionId = String(session.id ?? session._id ?? '');
      if (!sessionId) return [];
      return loadSessionPlans(context, sessionId);
    },
    /**
     * 待发队列（PENDING + DISPATCHING；STEER 优先 + createdAt 升序；摘要投影）。
     * 读路径前置 `DISPATCHING` 滞留复查（D14：仅自愈不派发），保证恢复后前端立即可见回退项。
     * **必须落在 `sessionResolvers.Session` 内**（`resolvers/index.ts` spread 登记）。
     */
    queuedPrompts: async (session: Record<string, unknown>) => {
      const sessionId = String(session.id ?? session._id ?? '');
      if (!sessionId) return [];
      await sessionQueueDispatcher.recoverStaleDispatching(sessionId);
      return sessionQueueService.listForSession(sessionId);
    },
    forkedFromSessionId: (session: Record<string, unknown>) =>
      session.forkedFromSessionId ? String(session.forkedFromSessionId) : null,
    handedOffFromSessionId: (session: Record<string, unknown>) =>
      session.handedOffFromSessionId ? String(session.handedOffFromSessionId) : null,
    systemPrompt: (session: Record<string, unknown>) =>
      typeof session.systemPrompt === 'string' ? session.systemPrompt : null,
    availableModels: async (
      session: Record<string, unknown>,
      _args: unknown,
      context: AuthContext,
    ) => {
      const models = (session.availableModels ?? []) as Array<{
        id: string;
        name: string;
        provider?: string | null;
      }>;
      if (models.length === 0) return [];
      // 同一 GraphQL 请求内只查一次平台库（sessions 列表 N 条会话共享）
      context.modelLibraryPromise ??= modelService.listSourceLibrary();
      const library = await context.modelLibraryPromise;
      return models.map((model) => ({
        ...model,
        provider: model.provider ?? null,
        ...inferModelSource(model, library),
      }));
    },
  },
  Query: {
    sessions: async (
      _parent: unknown,
      args: { controllerId?: string; includeWorkflowSessions?: boolean; archived?: boolean },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return sessionService.findAllByUser(context.currentUser.id, {
        controllerId: args.controllerId,
        includeWorkflowSessions: args.includeWorkflowSessions,
        archived: args.archived,
      });
    },
    session: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return sessionService.findById(args.id, context.currentUser.id);
    },
    sessionMessages: async (
      _parent: unknown,
      args: { sessionId: string; before?: string; limit?: number; subagentId?: string | null },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return sessionService.getMessages(
        args.sessionId,
        context.currentUser.id,
        { before: args.before, limit: args.limit, subagentId: args.subagentId },
      );
    },
    sessionSubagents: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return sessionService.getSubagents(args.sessionId, context.currentUser.id);
    },
    sessionInteractions: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      // 归属校验与 sessionMessages 同口径（sessionService 内 actorFilter）；只读会话允许查看
      const session = await sessionService.findById(args.sessionId, context.currentUser.id);
      if (!session) {
        throw new GraphQLError('Session not found');
      }
      return sessionInteractionService.listBySession(args.sessionId);
    },
    sessionTerminals: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionService.getSessionTerminals(args.sessionId, context.currentUser.id);
      } catch (err) {
        if (err instanceof Error && err.message === 'Session not found') {
          throw new GraphQLError('Session not found');
        }
        throw err;
      }
    },
    sessionCheckpoints: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await checkpointService.listCheckpoints(args.sessionId, context.currentUser.id);
      } catch (err) {
        throw mapCheckpointError(err);
      }
    },
    previewCheckpointRevert: async (
      _parent: unknown,
      args: { sessionId: string; checkpointId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await checkpointService.preview(args.sessionId, args.checkpointId, context.currentUser.id);
      } catch (err) {
        throw mapCheckpointError(err);
      }
    },
    acpCapabilities: async (
      _parent: unknown,
      args: { controllerId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return sessionService.getAcpCapabilities(args.controllerId, context.currentUser.id);
    },
    // Harness 登录态探测：无在线 kimi_code 控制器/版本过旧/探测失败统一 UNKNOWN（不抛错）
    harnessLoginStatus: async (
      _parent: unknown,
      args: { controllerId: string; serverType?: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await harnessLoginService.status({
          userId: context.currentUser.id,
          controllerId: args.controllerId,
          serverType: args.serverType ?? 'kimi_code',
        });
      } catch {
        // 契约：harnessLoginStatus 不抛错——离线/版本过旧/超时/异常一律保守返回 UNKNOWN
        return 'UNKNOWN';
      }
    },
    acpServerOptions: async (
      _parent: unknown,
      args: { controllerId: string; acpServerType: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return sessionService.getAcpServerOptions(
        args.controllerId,
        args.acpServerType,
        context.currentUser.id,
      );
    },
    queuedPrompt: async (
      _parent: unknown,
      args: { sessionId: string; queuedPromptId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return runQueueMutation(args.sessionId, () =>
        sessionQueueService.getQueuedPrompt(args.sessionId, context.currentUser!.id, args.queuedPromptId),
      );
    },
    sessionGitStatus: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gitChangesService.status(args.sessionId, context.currentUser.id);
      } catch (err) {
        throw mapGitChangesError(err);
      }
    },
    sessionGitDiff: async (
      _parent: unknown,
      args: {
        sessionId: string;
        scope: 'WORKING_TREE' | 'VS_BASE' | 'CHECKPOINT_RANGE';
        filePath?: string | null;
        staged?: boolean | null;
        baseBranch?: string | null;
        fromCheckpointId?: string | null;
        toCheckpointId?: string | null;
      },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gitChangesService.diff(args.sessionId, context.currentUser.id, {
          scope: args.scope,
          filePath: args.filePath,
          staged: args.staged,
          baseBranch: args.baseBranch,
          fromCheckpointId: args.fromCheckpointId,
          toCheckpointId: args.toCheckpointId,
        });
      } catch (err) {
        throw mapGitChangesError(err);
      }
    },
    sessionPullRequest: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gitChangesService.getPullRequest(args.sessionId, context.currentUser.id);
      } catch (err) {
        throw mapGitChangesError(err);
      }
    },
    sessionPullRequestDetails: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        const resolved = await gitChangesService.resolveSessionPullRequestContext(
          args.sessionId,
          context.currentUser.id,
        );
        if (!resolved) return null;
        return await githubTrackerService.repoPullRequestDetailForSession(
          context.currentUser.id,
          {
            sessionId: args.sessionId,
            repoFullName: resolved.repoFullName,
            number: resolved.number,
          },
        );
      } catch (err) {
        throw mapTrackerError(err, 'sessionPullRequestDetails');
      }
    },
    listHistorySessions: async (
      _parent: unknown,
      args: { controllerId: string; workingDirectoryId?: string | null; workspaceId?: string | null; acpServerType?: string; cursor?: string | null },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      const workingDirectoryId = resolveRequiredGraphQL(
        { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
        'workspaceId',
      );
      try {
        return await sessionImportService.listHistorySessions(
          context.currentUser.id,
          args.controllerId,
          workingDirectoryId,
          args.acpServerType ?? 'opencode',
          args.cursor ?? undefined,
        );
      } catch (err) {
        const mapped = mapWorkingDirectoryError(err, Boolean(args.workspaceId && !args.workingDirectoryId));
        const legacyOnly = Boolean(args.workspaceId && !args.workingDirectoryId);
        if (legacyOnly && mapped.message === 'Working directory not found') {
          throw new GraphQLError('Workspace not found', { extensions: mapped.extensions });
        }
        throw mapped;
      }
    },
    sessionReview: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      const review = await sessionReviewService.findById(context.currentUser.id, args.id);
      if (!review) return null;
      // 契约 §3.2 增量 2：详情查询同样补齐 sessionTitle（会话缺失为 null）
      const [enriched] = await enrichSessionTitles([review]);
      return enriched ?? review;
    },
    sessionReviews: async (
      _parent: unknown,
      args: { status?: string; statuses?: string[]; sessionId?: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      // 契约 §3.2：status 与 statuses 互斥（传输层语义错误，不入 service）
      if (args.status != null && args.statuses != null) {
        throw new GraphQLError('Provide either status or statuses, not both', {
          extensions: { code: 'BAD_USER_INPUT' },
        });
      }
      const reviews = await sessionReviewService.listByUser(context.currentUser.id, {
        status: args.status,
        statuses: args.statuses,
        sessionId: args.sessionId,
      });
      return enrichSessionTitles(reviews);
    },
    sessionFileContent: async (
      _parent: unknown,
      args: { sessionId: string; path: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      const userId = context.currentUser.id;
      // 归属校验（非归属 Session not found）；只读会话允许读取（预览场景）
      const session = await Session.findOne({ _id: args.sessionId, ...actorFilter(userId) }).lean();
      if (!session || !isBotSessionOwnedBy(session as Record<string, unknown>, userId)) {
        throw new GraphQLError('Session not found');
      }
      return fetchSessionFileContent(session as unknown as Doc, args.path);
    },
  },
  Mutation: {
    createSession: async (
      _parent: unknown,
      args: { input: { controllerId: string; acpServerType: string; workingDirectoryId?: string | null; workspaceId?: string | null; enableWorktree?: boolean; worktreeBranchSuffix?: string; existingWorktreePath?: string; mcpServerIds?: string[] | null; customMcpServerIds?: string[] | null; additionalDirectories?: string[] | null; modeId?: string | null; modelId?: string | null; systemPrompt?: string | null } },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      const workingDirectoryId = resolveRequiredGraphQL(
        { workingDirectoryId: args.input.workingDirectoryId, legacyId: args.input.workspaceId },
        'workspaceId',
      );
      try {
        // D7：显式传 mcpServerIds（含 []）由调用方决定；未传/传 null 时按控制器 defaultMcp 解析。
        const explicitMcpServerIds =
          Object.prototype.hasOwnProperty.call(args.input, 'mcpServerIds') &&
          args.input.mcpServerIds !== null &&
          args.input.mcpServerIds !== undefined
            ? args.input.mcpServerIds
            : undefined;
        const session = await sessionService.create(context.currentUser.id, {
          controllerId: args.input.controllerId,
          acpServerType: args.input.acpServerType,
          workingDirectoryId,
          enableWorktree: args.input.enableWorktree,
          worktreeBranchSuffix: args.input.worktreeBranchSuffix ?? undefined,
          existingWorktreePath: args.input.existingWorktreePath ?? undefined,
          mcpServerIds: explicitMcpServerIds,
          // 自定义 MCP：与 mcpServerIds 正交（缺省 = 按控制器 defaultMcp 解析；[] = 不注入；null 归一 undefined）
          customMcpServerIds: args.input.customMcpServerIds ?? undefined,
          additionalDirectories: args.input.additionalDirectories ?? undefined,
          modeId: args.input.modeId ?? undefined,
          modelId: args.input.modelId ?? undefined,
          systemPrompt: args.input.systemPrompt ?? undefined,
        });
        return { session };
      } catch (err) {
        if (err instanceof GraphQLError) {
          throw err;
        }
        if ((err as Error).message === 'Controller not found') {
          throw new GraphQLError('Controller not found');
        }
        if ((err as Error).message === 'Workspace not found' || (err as Error).message === 'Working directory not found') {
          const legacyOnly = Boolean(args.input.workspaceId && !args.input.workingDirectoryId);
          throw new GraphQLError(legacyOnly ? 'Workspace not found' : 'Working directory not found', {
            extensions: { code: 'WORKING_DIRECTORY_NOT_FOUND' },
          });
        }
        throw new GraphQLError((err as Error).message);
      }
    },
    forkSession: async (
      _parent: unknown,
      args: { input: { sessionId: string } },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        const session = await sessionService.fork(args.input.sessionId, context.currentUser.id);
        return { session };
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        const message = (err as Error).message;
        if (SESSION_WRITE_ERROR_WHITELIST.has(message) || message === 'Session not found') {
          throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw err;
      }
    },
    handoffSession: async (
      _parent: unknown,
      args: {
        input: {
          sourceSessionId: string;
          targetAcpServerType: string;
          targetModelId?: string | null;
          targetModeId?: string | null;
          strategy?: 'SUMMARY' | 'RECENT_TURNS' | 'HYBRID' | null;
          recentTurnsCount?: number | null;
          includeGitDiff?: boolean | null;
          customNote?: string | null;
        };
      },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionHandoffService.handoffSession(
          {
            sourceSessionId: args.input.sourceSessionId,
            targetAcpServerType: args.input.targetAcpServerType,
            targetModeId: args.input.targetModeId ?? undefined,
            targetModelId: args.input.targetModelId ?? undefined,
            strategy: args.input.strategy ?? undefined,
            recentTurnsCount: args.input.recentTurnsCount ?? undefined,
            includeGitDiff: args.input.includeGitDiff ?? undefined,
            customNote: args.input.customNote ?? undefined,
          },
          context.currentUser.id,
        );
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        throw new GraphQLError('internal error');
      }
    },
    updateSessionTitle: async (
      _parent: unknown,
      args: { input: { sessionId: string; title: string } },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return sessionService.updateSessionTitle(
        args.input.sessionId,
        context.currentUser.id,
        args.input.title,
      );
    },
    closeSession: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return sessionService.close(args.id, context.currentUser.id);
    },
    deleteSession: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return sessionService.delete(args.id, context.currentUser.id);
    },
    deleteHistorySession: async (
      _parent: unknown,
      args: { sessionId: string; syncAgent?: boolean },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionImportService.deleteHistorySession(
          context.currentUser.id,
          args.sessionId,
          args.syncAgent ?? true,
        );
      } catch (err) {
        throw new GraphQLError((err as Error).message);
      }
    },
    // 归档/取消归档（D1：仅分组展示差异；工作流节点会话拒绝 ARCHIVE_WORKFLOW_SESSION_UNSUPPORTED）
    archiveSession: async (
      _parent: unknown,
      args: { id: string; archived: boolean },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionService.setArchived(context.currentUser.id, args.id, args.archived);
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        throw new GraphQLError((err as Error).message);
      }
    },
    // ACP 认证（契约 §619-620）：失败走 {success:false, error}（服务层统一文案），非本人抛 Session not found
    authenticateAcpSession: async (
      _parent: unknown,
      args: { sessionId: string; methodId: string; input?: Record<string, unknown> | null },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionAuthService.authenticate({
          userId: context.currentUser.id,
          sessionId: args.sessionId,
          methodId: args.methodId,
          ...(args.input != null ? { input: args.input } : {}),
        });
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        throw new GraphQLError((err as Error).message);
      }
    },
    // ACP 登出：成功 true；失败/超时抛 GraphQLError（error 逐字透传）
    logoutAcpSession: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionAuthService.logout({
          userId: context.currentUser.id,
          sessionId: args.sessionId,
        });
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        throw new GraphQLError((err as Error).message);
      }
    },
    // 设置页主动发起 Harness 登录：仅下发命令并返回发起回执（终态经 SSE 收敛）
    startHarnessLogin: async (
      _parent: unknown,
      args: { input: { controllerId: string; serverType?: string } },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await harnessLoginService.start({
          userId: context.currentUser.id,
          controllerId: args.input.controllerId,
          serverType: args.input.serverType ?? 'kimi_code',
        });
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        throw new GraphQLError((err as Error).message);
      }
    },
    // 设置页主动登出 Harness：成功 true；失败/超时抛 GraphQLError（error 逐字透传）
    logoutHarness: async (
      _parent: unknown,
      args: { input: { controllerId: string; serverType?: string } },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await harnessLoginService.logout({
          userId: context.currentUser.id,
          controllerId: args.input.controllerId,
          serverType: args.input.serverType ?? 'kimi_code',
        });
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        throw new GraphQLError((err as Error).message);
      }
    },
    sendSessionMessage: async (
      _parent: unknown,
      args: {
        sessionId: string;
        content: string;
        type: string;
        attachments?: Array<{
          type: string;
          data?: string | null;
          mimeType?: string | null;
          uri?: string | null;
          text?: string | null;
          name?: string | null;
          description?: string | null;
          size?: number | null;
          title?: string | null;
        }>;
        parts?: Array<{ type: string; text?: string; data?: string; mimeType?: string; name?: string }>;
      },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      // D19：归属 → 只读 → 回滚在途 → addMessage 统一由共享服务执行（MCP 同链路）
      try {
        return await sessionMessageService.sendUserMessage(context.currentUser.id, args.sessionId, {
          type: args.type,
          content: args.content,
          ...(args.parts && args.parts.length > 0 ? { parts: args.parts } : {}),
          ...(args.attachments && args.attachments.length > 0
            ? { attachments: args.attachments }
            : {}),
        });
      } catch (err) {
        const message = (err as Error).message;
        if (message === SESSION_MESSAGE_ERRORS.notFound || message === SESSION_MESSAGE_ERRORS.ended) {
          throw new GraphQLError(message);
        }
        if (
          message === SESSION_MESSAGE_ERRORS.controllerOffline ||
          message === SESSION_MESSAGE_ERRORS.cloudHostWakeInProgress ||
          message === SESSION_MESSAGE_ERRORS.cloudHostWakeFailed
        ) {
          throw new GraphQLError(message, { extensions: { code: message } });
        }
        if (message === SESSION_MESSAGE_ERRORS.revertInProgress) {
          throw new GraphQLError(message, { extensions: { code: 'REVERT_IN_PROGRESS' } });
        }
        if (SESSION_WRITE_ERROR_WHITELIST.has(message)) {
          throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw err;
      }
    },
    /**
     * 签发交互式 PTY 一次性令牌（Issue #725）：准入与 sendSessionMessage 同口径——
     * 归属 → assertSessionWritable（只读六场景逐字 session is ended）→ 全局工作区只读角色 →
     * 控制器 ptyAvailable 门控 → endpoint 配置门控 → cwd 服务端锁定 `worktreePath ?? cwd`。
     */
    createSessionPtyToken: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      const userId = context.currentUser.id;
      const session = await sessionService.findById(args.sessionId, userId);
      if (!session) {
        throw new GraphQLError('Session not found');
      }
      const raw = await Session.findOne({ _id: args.sessionId, ...actorFilter(userId) }).lean();
      if (!raw) {
        throw new GraphQLError('Session not found');
      }
      const protocolMode = (raw as { protocolMode?: unknown }).protocolMode === 'PTY_CLI' ? 'PTY_CLI' : 'ACP';
      if (protocolMode === 'ACP') {
        try {
          await sessionService.assertSessionWritable(args.sessionId, userId);
        } catch (err) {
          const message = (err as Error).message;
          if (SESSION_WRITE_ERROR_WHITELIST.has(message)) {
            throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
          }
          throw new GraphQLError(message);
        }
      } else {
        // PTY_CLI：只读/归属仍按写路径判定（不因 protocolMode 误报 chat 限制）
        try {
          const { assertSessionChatWritable } = await import('../../services/session-write-guard.js');
          void assertSessionChatWritable;
          const sessionSvc = sessionService as unknown as {
            assertSessionWritable: (id: string, uid: string) => Promise<void>;
          };
          // assertSessionWritable 仅检查只读六场景与接管锁，PTY_CLI 可正常通过
          await sessionSvc.assertSessionWritable(args.sessionId, userId);
        } catch (err) {
          const message = (err as Error).message;
          if (SESSION_WRITE_ERROR_WHITELIST.has(message)) {
            throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
          }
          throw new GraphQLError(message);
        }
      }
      // 全局工作区只读角色（纯 Redis 签发不触发 workspace-scope 插件，需显式拦截）
      if (context.workspaceAccess?.readOnly) {
        throw new GraphQLError('session is ended');
      }
      const controller = (await Controller.findOne({
        _id: raw.controllerId,
        ...actorFilter(userId),
      })
        .select('ptyAvailable ptyFeatures')
        .lean()) as {
        ptyAvailable?: unknown;
        ptyFeatures?: { ptyCliHook?: unknown; tuiAttach?: unknown };
      } | null;
      if (!controller || controller.ptyAvailable !== true) {
        throw new GraphQLError(protocolMode === 'PTY_CLI' ? 'pty is not available on controller' : 'pty is not available');
      }
      const endpoint = config.controllerApiPublicEndpoint;
      if (!endpoint) {
        throw new GraphQLError('pty endpoint is not configured');
      }
      const cwd = String((raw as { worktreePath?: unknown }).worktreePath || raw.cwd || '');
      if (!cwd) {
        throw new GraphQLError('pty is not available');
      }
      if (protocolMode === 'PTY_CLI') {
        if (controller.ptyFeatures?.ptyCliHook !== true) {
          throw new GraphQLError('pty cli hook is not supported by controller');
        }
        const status = (raw as { status?: unknown }).status;
        const activePtyId =
          typeof (raw as { activePtyId?: unknown }).activePtyId === 'string' &&
          (raw as { activePtyId?: string }).activePtyId
            ? String((raw as { activePtyId?: string }).activePtyId)
            : null;
        if (status === 'ended') {
          throw new GraphQLError('cli session is not running');
        }
        if (!activePtyId) {
          throw new GraphQLError('cli session is not running');
        }
        try {
          const scopeGate = await resolveSessionScopeForPty({
            _id: raw._id,
            controllerId: raw.controllerId,
            resourceScopeId: (raw as unknown as { resourceScopeId?: unknown }).resourceScopeId,
          });
          const issued = await issuePtyToken({
            userId,
            tenantId: String(
              raw.tenantId ?? context.tenantId ?? context.currentUser.tenantId ?? context.currentUser.id,
            ),
            workspaceId: String(raw.workspaceId ?? context.workspaceAccess?.id ?? ''),
            sessionId: String(raw._id),
            controllerId: String(raw.controllerId),
            cwd,
            ptyId: activePtyId,
            launchMode: 'PTY_CLI',
            ...(scopeGate.resourceScopeId ? { resourceScopeId: scopeGate.resourceScopeId } : {}),
          });
          return {
            token: issued.token,
            endpoint,
            ptyId: issued.ptyId,
            sessionId: String(raw._id),
            controllerId: String(raw.controllerId),
            cwd,
            expiresAt: issued.expiresAt,
            launchMode: 'PTY_CLI',
            attach: true,
          };
        } catch (err) {
          logger.error({ event: 'pty_token_issue_failed', sessionId: args.sessionId, err }, 'pty token issue failed');
          throw new GraphQLError('internal error');
        }
      }
      try {
        const scopeGate = await resolveSessionScopeForPty({
          _id: raw._id,
          controllerId: raw.controllerId,
          resourceScopeId: (raw as unknown as { resourceScopeId?: unknown }).resourceScopeId,
        });
        const issued = await issuePtyToken({
          userId,
          tenantId: String(
            raw.tenantId ?? context.tenantId ?? context.currentUser.tenantId ?? context.currentUser.id,
          ),
          workspaceId: String(raw.workspaceId ?? context.workspaceAccess?.id ?? ''),
          sessionId: String(raw._id),
          controllerId: String(raw.controllerId),
          cwd,
          ptyId: allocatePtyId(String(raw._id)),
          launchMode: 'SHELL',
          ...(scopeGate.resourceScopeId ? { resourceScopeId: scopeGate.resourceScopeId } : {}),
        });
        return {
          token: issued.token,
          endpoint,
          ptyId: issued.ptyId,
          sessionId: String(raw._id),
          controllerId: String(raw.controllerId),
          cwd,
          expiresAt: issued.expiresAt,
          launchMode: 'SHELL',
          attach: false,
        };
      } catch (err) {
        logger.error({ event: 'pty_token_issue_failed', sessionId: args.sessionId, err }, 'pty token issue failed');
        throw new GraphQLError('internal error');
      }
    },
    beginSessionTerminalTakeover: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) throw new GraphQLError('Not authenticated');
      try {
        return await terminalTakeoverService.begin(args.sessionId, context.currentUser.id);
      } catch (err) {
        const message = (err as Error).message;
        if (message === 'Session not found' || SESSION_WRITE_ERROR_WHITELIST.has(message) || message === 'global workspace is read-only') {
          throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        logger.error({ event: 'takeover_begin_failed', sessionId: args.sessionId, err }, 'takeover begin failed');
        throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
      }
    },
    endSessionTerminalTakeover: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) throw new GraphQLError('Not authenticated');
      try {
        return await terminalTakeoverService.end(args.sessionId, context.currentUser.id);
      } catch (err) {
        const message = (err as Error).message;
        if (message === 'Session not found' || SESSION_WRITE_ERROR_WHITELIST.has(message)) {
          throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
      }
    },
    submitSessionReview: async (
      _parent: unknown,
      args: {
        id: string;
        input: { fileReviews: unknown; comment?: string; status: 'approve' | 'reject' | 'comment' };
      },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionReviewService.submit(context.currentUser.id, args.id, {
          fileReviews: args.input.fileReviews,
          comment: args.input.comment,
          status: args.input.status,
        });
      } catch (err) {
        if (err instanceof ReviewValidationError) {
          throw new GraphQLError(err.message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        // wrap() 同口径：错误文案原样透传（Review not found or already resolved，无扩展码）
        throw new GraphQLError((err as Error).message);
      }
    },
    cancelSessionReview: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionReviewService.cancel(context.currentUser.id, args.id);
      } catch (err) {
        // 与 submitSessionReview 同口径：CAS 失败文案原样透传
        throw new GraphQLError((err as Error).message);
      }
    },
    cancelGeneration: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      // 仅白名单透传只读拒绝文案（逐字，避免 Yoga 掩码为 Unexpected error）；
      // Redis/Mongo 等基础设施异常收敛为 internal error，不向客户端泄露连接串/集合名。
      try {
        return await sessionService.cancelGeneration(args.sessionId, context.currentUser.id);
      } catch (err) {
        if (err instanceof Error && SESSION_WRITE_ERROR_WHITELIST.has(err.message)) {
          throw new GraphQLError(err.message);
        }
        logger.error(
          { event: 'cancel-generation-failed', sessionId: args.sessionId, err },
          'cancel generation failed',
        );
        throw new GraphQLError('internal error');
      }
    },
    cancelSessionTerminal: async (
      _parent: unknown,
      args: { sessionId: string; terminalId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionService.cancelSessionTerminal(
          args.sessionId,
          args.terminalId,
          context.currentUser.id,
        );
      } catch (err) {
        if (err instanceof Error && SESSION_WRITE_ERROR_WHITELIST.has(err.message)) {
          throw new GraphQLError(err.message);
        }
        if (err instanceof Error && err.message === 'Session not found') {
          throw new GraphQLError('Session not found');
        }
        logger.error(
          { event: 'cancel-session-terminal-failed', sessionId: args.sessionId, terminalId: args.terminalId, err },
          'cancel session terminal failed',
        );
        throw new GraphQLError('internal error');
      }
    },
    undoCheckpointRevert: async (
      _parent: unknown,
      args: { sessionId: string; preRevertCheckpointId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await checkpointService.undo(
          args.sessionId,
          args.preRevertCheckpointId,
          context.currentUser.id,
        );
      } catch (err) {
        throw mapCheckpointError(err);
      }
    },
    revertSessionToCheckpoint: async (
      _parent: unknown,
      args: { sessionId: string; checkpointId: string; mode: 'CODE_ONLY' | 'CODE_AND_CONVERSATION' },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await checkpointService.revert(
          args.sessionId,
          args.checkpointId,
          args.mode,
          context.currentUser.id,
        );
      } catch (err) {
        throw mapCheckpointError(err);
      }
    },
    resumeSession: async (
      _parent: unknown,
      args: { id: string; additionalDirectories?: string[] | null },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return sessionService.resume(
        args.id,
        context.currentUser.id,
        undefined,
        args.additionalDirectories ?? undefined,
      );
    },
    setSessionMode: async (
      _parent: unknown,
      args: { sessionId: string; modeId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionService.setMode(args.sessionId, context.currentUser.id, args.modeId);
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        const message = (err as Error).message;
        if (SESSION_WRITE_ERROR_WHITELIST.has(message)) {
          throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw err;
      }
    },
    setSessionModel: async (
      _parent: unknown,
      args: { sessionId: string; modelId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionService.setModel(args.sessionId, context.currentUser.id, args.modelId);
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        const message = (err as Error).message;
        if (SESSION_WRITE_ERROR_WHITELIST.has(message)) {
          throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw err;
      }
    },
    setSessionConfigOption: async (
      _parent: unknown,
      args: { sessionId: string; configId: string; value: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionService.setConfigOption(args.sessionId, context.currentUser.id, args.configId, args.value);
      } catch (err) {
        if (err instanceof GraphQLError) throw err;
        const message = (err as Error).message;
        if (SESSION_WRITE_ERROR_WHITELIST.has(message)) {
          throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw err;
      }
    },
    importHistorySessions: async (
      _parent: unknown,
      args: { controllerId: string; workingDirectoryId?: string | null; workspaceId?: string | null; acpServerType?: string; sessionIds: string[] },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      const workingDirectoryId = resolveRequiredGraphQL(
        { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
        'workspaceId',
      );
      try {
        const controller = await Controller.findOne({ _id: args.controllerId, ...actorFilter(context.currentUser.id) }).lean();
        const controllerName = controller?.name || 'Unknown';

        return await sessionImportService.importSessions(
          context.currentUser.id,
          args.controllerId,
          controllerName,
          workingDirectoryId,
          args.sessionIds,
          args.acpServerType ?? 'opencode',
        );
      } catch (err) {
        const mapped = mapWorkingDirectoryError(err, Boolean(args.workspaceId && !args.workingDirectoryId));
        if (args.workspaceId && !args.workingDirectoryId && mapped.message === 'Working directory not found') {
          throw new GraphQLError('Workspace not found', { extensions: mapped.extensions });
        }
        throw mapped;
      }
    },
    refreshAcpCapabilities: async (
      _parent: unknown,
      args: { controllerId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionService.refreshAcpCapabilities(args.controllerId, context.currentUser.id);
      } catch (err) {
        throw new GraphQLError((err as Error).message);
      }
    },
    refreshAcpServerOptions: async (
      _parent: unknown,
      args: { controllerId: string; acpServerType: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await sessionService.refreshAcpServerOptions(
          args.controllerId,
          args.acpServerType,
          context.currentUser.id,
        );
      } catch (err) {
        throw new GraphQLError((err as Error).message);
      }
    },
    enqueueSessionPrompt: async (
      _parent: unknown,
      args: {
        sessionId: string;
        content: string;
        parts?: Array<Record<string, unknown>>;
        attachments?: Array<Record<string, unknown>>;
        mode?: string | null;
      },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return runQueueMutation(args.sessionId, async () => {
        const item = await sessionQueueService.enqueue(args.sessionId, context.currentUser!.id, {
          content: args.content,
          parts: args.parts as never,
          attachments: args.attachments as never,
          mode: args.mode,
        });
        // D16：空闲态后置派发在 Mutation 内 await 完成；返回本次项派发后快照
        return sessionQueueDispatcher.settleAfterMutation(
          args.sessionId,
          String(item.id ?? ''),
          item,
          'enqueue',
        );
      });
    },
    updateQueuedPrompt: async (
      _parent: unknown,
      args: { sessionId: string; queuedPromptId: string; content: string; parts?: Array<Record<string, unknown>> },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return runQueueMutation(args.sessionId, () =>
        sessionQueueService.update(args.sessionId, context.currentUser!.id, args.queuedPromptId, {
          content: args.content,
          parts: args.parts as never,
        }),
      );
    },
    removeQueuedPrompt: async (
      _parent: unknown,
      args: { sessionId: string; queuedPromptId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return runQueueMutation(args.sessionId, () =>
        sessionQueueService.remove(args.sessionId, context.currentUser!.id, args.queuedPromptId),
      );
    },
    steerSession: async (
      _parent: unknown,
      args: {
        sessionId: string;
        content?: string | null;
        parts?: Array<Record<string, unknown>>;
        attachments?: Array<Record<string, unknown>>;
        queuedPromptId?: string | null;
      },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return runQueueMutation(args.sessionId, () =>
        sessionQueueSteeringService.steer(args.sessionId, context.currentUser!.id, {
          content: args.content,
          parts: args.parts as never,
          attachments: args.attachments as never,
          queuedPromptId: args.queuedPromptId,
        }),
      );
    },
    dispatchQueuedPrompt: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      return runQueueMutation(args.sessionId, async () => {
        // 显式入口同样先校验归属与可写（与队列写照拒口径一致）
        await sessionQueueService.assertOwnedSession(args.sessionId, context.currentUser!.id);
        await assertSessionChatWritable(args.sessionId, context.currentUser!.id);
        return sessionQueueDispatcher.tryDispatch(args.sessionId, 'explicit');
      });
    },
    generateSessionCommitMessage: async (
      _parent: unknown,
      args: { sessionId: string; scope?: 'WORKING_TREE' | 'VS_BASE' | 'CHECKPOINT_RANGE' },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gitChangesService.generateCommitMessage(
          args.sessionId,
          context.currentUser.id,
          args.scope ?? 'WORKING_TREE',
        );
      } catch (err) {
        throw mapGitChangesError(err);
      }
    },
    stageSessionGitFiles: async (
      _parent: unknown,
      args: { sessionId: string; paths: string[]; staged: boolean },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gitChangesService.stage(
          args.sessionId,
          context.currentUser.id,
          args.paths,
          args.staged,
        );
      } catch (err) {
        throw mapGitChangesError(err);
      }
    },
    commitSessionChanges: async (
      _parent: unknown,
      args: { sessionId: string; message: string; stageAll?: boolean | null },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gitChangesService.commit(
          args.sessionId,
          context.currentUser.id,
          args.message,
          args.stageAll,
        );
      } catch (err) {
        throw mapGitChangesError(err);
      }
    },
    pushSessionBranch: async (
      _parent: unknown,
      args: { sessionId: string },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gitChangesService.push(args.sessionId, context.currentUser.id);
      } catch (err) {
        throw mapGitChangesError(err);
      }
    },
    createSessionPullRequest: async (
      _parent: unknown,
      args: {
        sessionId: string;
        title: string;
        body?: string | null;
        baseBranch?: string | null;
        draft?: boolean | null;
      },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await gitChangesService.createPullRequest(args.sessionId, context.currentUser.id, {
          title: args.title,
          body: args.body,
          baseBranch: args.baseBranch,
          draft: args.draft,
        });
      } catch (err) {
        throw mapGitChangesError(err);
      }
    },
    createSessionFromIssue: async (
      _parent: unknown,
      args: { input: CreateSessionFromIssueInput },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await githubIssueSessionService.createSessionFromIssue(
          context.currentUser.id,
          args.input,
        );
      } catch (err) {
        throw mapTrackerError(err, 'createSessionFromIssue');
      }
    },
    dispatchPrFeedbackToSession: async (
      _parent: unknown,
      args: { sessionId: string; input: DispatchPrFeedbackInput },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      try {
        return await prFeedbackDispatchService.dispatchPrFeedbackToSession(
          context.currentUser.id,
          args.sessionId,
          args.input,
        );
      } catch (err) {
        throw mapTrackerError(err, 'dispatchPrFeedbackToSession');
      }
    },
  },
};
