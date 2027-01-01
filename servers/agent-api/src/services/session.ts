import mongoose from 'mongoose';
import { GraphQLError } from 'graphql';
import { Session } from '../models/session.js';
import { SessionPlan } from '../models/session-plan.js';
import { AcpMessage } from '../models/acp-message.js';
import { SessionTerminal } from '../models/session-terminal.js';
import { SessionQueuedPrompt } from '../models/session-queued-prompt.js';
import { SessionCheckpoint } from '../models/session-checkpoint.js';
import { SubagentNode } from '../models/subagent-node.js';
import { SessionInteraction } from '../models/session-interaction.js';
import { Controller } from '../models/controller.js';
import { CloudHost } from '../models/cloud-host.js';
import { resolveHarnessKeysFromHost } from '../models/harness-keys.js';
import { CloudContainer } from '../models/cloud-container.js';
import { WorkingDirectory } from '../models/working-directory.js';
import { legacyFindOneWorkingDirectory, pickWorkingDirectoryId, workingDirectoryBothMissingFilter, workingDirectoryFieldFilter, workingDirectoryFieldWriteSet } from './working-directory-compat.js';
import { Workgroup } from '../models/workgroup.js';
import { WorkgroupMember } from '../models/workgroup-member.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';
import { McpServer } from '../models/mcp-server.js';
import { McpSessionEndpoint } from '../models/mcp-session-endpoint.js';
import { CustomMcpServer } from '../models/custom-mcp-server.js';
import { mcpEndpointService, type CustomMcpSnapshotEntry } from './mcp-endpoint.js';
import { config } from '../config/index.js';
import { billingClient } from './billing-client.js';
import { gatewayProviderAssemblyService } from './gateway-provider-assembly.js';
import { ensureCloudHostToolsServer } from './cloud-host-tools.js';
import { ensureSessionPreviewToolsServer } from './session-preview-tools.js';
import { ensureValutToolsServer } from './valut-tools.js';
import { ensureCustomToolsServer } from './custom-tools-mcp.js';
import { ensureKnowledgeBaseToolsServer } from './knowledge-base-tools.js';
import { ensureGatewayToolsServer } from './gateway-tools.js';
import { ensureWorkgroupToolsServer } from './workgroup/platform-servers.js';
import { PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES } from './platform-mcp-servers.js';
import { normalizeSessionRuntimeKind } from '../models/session.js';
import { resolveBotControllerMcpServerIds } from './bot/bot-platform-mcp.js';
import { isBotSessionOwnedBy, runWithSessionStoreContext } from './bot/session-store-context.js';
import { hostedRunner } from './bot/hosted-runner.js';
import { sessionReviewService } from './session-review-service.js';
import { assertHarnessKey } from './workload-visibility.js';
import { KeyedMutex } from './keyed-mutex.js';
import {
  combinePromptParts,
  mergedPromptContent,
  type MessageAttachmentInput,
  type PromptPartInput,
} from './prompt-content.js';
import { actorFilter, assertWorkspaceWritable, getWorkspaceContext } from './workspace-context.js';
import { prepareSessionScopeDispatch } from './resource-scope/session-gate.js';
import { resolveEffectiveWorktreeDir, worktreeScopePrefix, normalizeForCompare, expandTildeWith } from './workflow/worktree-utils.js';
import { renderPtyCliArgv } from './command-template.js';
import { getHarnessRuntimeDefinition, listHarnessRuntimeDefinitions } from './harness-runtime.js';
import { harnessSpecsSyncService } from './harness-specs-sync.js';
import { assertSessionCommandAdmitted, type SessionCommandFence, type SessionCommandFenceDecision } from './workflow/session-command-fence.js';
import { cancelSessionIdleWaiters } from './session-idle-waiter.js';
import {
  commitSettingsService,
  type ResolvedWorktreeCommitter,
} from './commit-settings-service.js';
import { featuresFromSnapshot } from './agent-capabilities.js';
import { provisionWorktree } from './worktree-provisioner.js';

const logger = rootLogger.child({ component: 'session' });

/** 会话列表稳定分页游标：`base64(createdAtISO|_id)`（缺省/非法返回 null → 从头开始）。 */
export function encodeSessionCursor(doc: { createdAt?: unknown; _id?: unknown }): string | null {
  const createdAt = doc.createdAt instanceof Date ? doc.createdAt : null;
  if (!createdAt || doc._id === undefined || doc._id === null) return null;
  return Buffer.from(`${createdAt.toISOString()}|${String(doc._id)}`, 'utf8').toString('base64');
}

export function decodeSessionCursor(
  cursor: string,
): { createdAt: Date; id: mongoose.Types.ObjectId } | null {
  try {
    const raw = Buffer.from(cursor, 'base64').toString('utf8');
    const separator = raw.lastIndexOf('|');
    if (separator <= 0) return null;
    const createdAt = new Date(raw.slice(0, separator));
    const id = raw.slice(separator + 1);
    if (Number.isNaN(createdAt.getTime()) || !mongoose.isValidObjectId(id)) return null;
    return { createdAt, id: new mongoose.Types.ObjectId(id) };
  } catch {
    return null;
  }
}


const ACP_STOP_ACK_TIMEOUT_MS = 10_000;
/** 受控关闭抑制窗口：覆盖 stopSessionWithAck 与 acp:stopped 两次 ended 发布窗口 */
const CONTROLLED_STOP_TTL_MS = 60_000;
/** 终端取消回执等待：200ms × 50 = 10s（D5/D3）。 */
const TERMINAL_CANCEL_POLL_INTERVAL_MS = 200;
const TERMINAL_CANCEL_POLL_ATTEMPTS = 50;
const TERMINAL_CANCEL_ERROR_CODES = new Set([
  'TERMINAL_NOT_FOUND',
  'TERMINAL_ALREADY_EXITED',
  'TERMINAL_NOT_CANCELLABLE',
  'TERMINAL_CANCEL_REJECTED',
  'CONTROLLER_UNAVAILABLE',
]);

/** 系统提示词上限（trim 后字符数；空串视为未填） */
export const SYSTEM_PROMPT_MAX_LENGTH = 32_000;
/** 会话标题上限（trim 后 1..200） */
export const SESSION_TITLE_MAX_LENGTH = 200;
export const INVALID_TITLE_MESSAGE = 'title must be 1-200 characters';

/**
 * 归一化系统提示词入参：trim 后空串视为未填（返回 null），超长抛 BAD_USER_INPUT。
 * 内容仅落会话快照与 `acp:start` 载荷（门控在 agent-controller），禁止进日志明文。
 */
export function normalizeSystemPrompt(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new GraphQLError('systemPrompt must be a string', {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > SYSTEM_PROMPT_MAX_LENGTH) {
    throw new GraphQLError(`systemPrompt must be at most ${SYSTEM_PROMPT_MAX_LENGTH} characters`, {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }
  return trimmed;
}

/**
 * resume 在途门槛 TTL：controller-api 等待 `acp:resume:result` 的上限为 30s，
 * 门槛保留 45s 兜底（控制器/控制器服务异常时也允许用户稍后重试）。
 */
const RESUME_GATE_TTL_MS = 45_000;

/**
 * 等待会话空闲的上限（#762）：停止后最多等 15s 收敛为 idling；
 * 超时由调用方映射 `SESSION_STOP_TIMEOUT`（原模型不变，可重试）。
 */
const AWAIT_SESSION_IDLE_TIMEOUT_MS = 15_000;
/** 等待空闲的 DB 轮询兜底间隔：订阅时序/进程重启时仍能收敛 */
const AWAIT_SESSION_IDLE_POLL_MS = 500;

export interface ControllerDefaultMcpSnapshot {
  useAllEnabled?: boolean | null;
  /** Mongo lean 后可能是 ObjectId（schema 为 ObjectId[]），必须允许 toString */
  serverIds?: Array<string | { toString(): string } | null | undefined> | null;
  /** 自定义 MCP（CustomMcpServer）显式默认集合；与 useAllEnabled 独立 */
  customMcpServerIds?: Array<string | { toString(): string } | null | undefined> | null;
}

/** 会话状态通用事件（`session:status` 通道原样透传；`onSessionStatus` 消费） */
export interface SessionStatusEvent {
  sessionId: string;
  status: string;
  promptCompleted?: boolean;
  requiresAction?: boolean;
  /** 会话内单调状态迁移序号（controller-api 源头下发）；旧信封缺失 */
  statusSeq?: number;
  /** 会话意外结束的错误码（CONTROLLER_OFFLINE / ACP_RESUME_FAILED 等） */
  error?: string;
  /** 受控关闭原因透传（如 resource_scope_release）；旧信封缺失 */
  reason?: string;
  /** 运行形态透传（PTY_CLI 状态边沿）；旧信封缺失 */
  protocolMode?: string;
}

export type { PromptPartInput, MessageAttachmentInput } from './prompt-content.js';
export {
  SUPPORTED_ATTACHMENT_TYPES,
  PROMPT_PARTS_MAX_BYTES,
  isEffectivePromptPart,
  attachmentToPromptPart,
  combinePromptParts,
  mergedPromptContent,
} from './prompt-content.js';

/**
 * 解析新建会话的初始 MCP 集合（纯函数，便于单测）：
 * - explicitIds !== undefined（含 []）：以调用方为准，原样返回；
 * - 未传 + useAllEnabled !== false（缺省视为 true）：注入全部已启用 MCP（动态语义，不物化 id 列表）；
 * - 未传 + useAllEnabled === false：仅注入 serverIds 中仍存在且 enabled 的子集。
 * 云会话的 agent-cloud-host-tools 由调用方在解析后并入并去重。
 */
export function resolveInitialMcpServerIds(
  defaultMcp: ControllerDefaultMcpSnapshot | null | undefined,
  explicitIds: string[] | undefined,
  enabledServerIds: string[],
): string[] {
  if (explicitIds !== undefined) {
    return [...explicitIds];
  }
  const enabled = enabledServerIds.map(String);
  if (defaultMcp?.useAllEnabled !== false) {
    return enabled;
  }
  const enabledSet = new Set(enabled);
  // N-18 联动发现：Mongoose `defaultMcp.serverIds` 是 ObjectId[]，旧实现只接受 string，
  // 导致真实 DB 路径把子集全部过滤为空（单测用 string 假数据所以未暴露）。
  const subset = (defaultMcp.serverIds ?? [])
    .filter((id): id is string | { toString(): string } => id !== null && id !== undefined)
    .map((id) => String(id))
    .filter((id) => id.length > 0 && enabledSet.has(id));
  return Array.from(new Set(subset));
}

/**
 * 解析新建会话的初始自定义 MCP 集合（纯函数，便于单测）：
 * - explicitIds !== undefined（含 []）：以调用方为准，原样返回；
 * - 未传：取控制器 defaultMcp.customMcpServerIds 中仍可见（未被删除/跨工作区）的子集。
 * 自定义 MCP 无启用开关，因此不受 useAllEnabled 影响（后者仅作用于个人级注册表 MCP）。
 */
export function resolveInitialCustomMcpServerIds(
  defaultMcp: ControllerDefaultMcpSnapshot | null | undefined,
  explicitIds: string[] | undefined,
  visibleServerIds: string[],
): string[] {
  if (explicitIds !== undefined) {
    return [...explicitIds];
  }
  const visibleSet = new Set(visibleServerIds.map(String));
  const subset = (defaultMcp?.customMcpServerIds ?? [])
    .filter((id): id is string | { toString(): string } => id !== null && id !== undefined)
    .map((id) => String(id))
    .filter((id) => id.length > 0 && visibleSet.has(id));
  return Array.from(new Set(subset));
}

/** 会话只读原因（契约 `SessionReadOnlyReason`；写路径与字段 resolver 共用同一判定） */
export type SessionReadOnlyReason =
  | 'WORKSPACE_MISSING'
  | 'CONTROLLER_MISSING'
  | 'CLOUD_HOST_DESTROYED'
  | 'WORKGROUP_MEMBER_DESTROYED'
  | 'WORKGROUP_MEMBER_FAILED'
  | 'WORKGROUP_ARCHIVED';

/** 统一只读判定所需的会话上下文（原始 lean 文档与 `mapSession` 输出均满足） */
interface WritableSessionContext {
  /** 当前会话 id（用于校验成员行 `sessionId` 是否指向「当前会话」，而非同成员的旧会话） */
  sessionId?: unknown;
  controllerId?: unknown;
  workingDirectoryId?: unknown;
  controllerWorkspaceId?: unknown;
  cwd?: unknown;
  worktreePath?: unknown;
  /** 工作组角色会话打标（存在时叠加角色/工作组只读判定） */
  workgroupInstanceId?: unknown;
  workgroupMemberId?: unknown;
}

/** `archiveByWorkspace` / `matchWorkspaceSessions` 的工作区入参（原始文档与 `mapWorkspace` 输出均满足） */
export interface WorkspaceMatchTarget {
  _id?: unknown;
  id?: unknown;
  controllerId: unknown;
  path?: unknown;
  name?: unknown;
}

export interface SessionCommandFenceResult {
  success: boolean;
  status: string;
  error?: string;
  fenced?: boolean;
}

/** 显式会话命令围栏拒绝错误（内部错误类，不暴露 GraphQL 新错误码） */
export class SessionCommandFencedError extends Error {
  readonly reason: string;
  readonly fenceMode: string;

  constructor(reason: string, fenceMode: string, message = 'session is ended') {
    super(message);
    this.name = 'SessionCommandFencedError';
    this.reason = reason;
    this.fenceMode = fenceMode;
  }
}

const CONTROLLED_STOP_CLOSE_REASONS = new Set([
  'workflow_node_restart',
  'workflow_node_done',
  'workflow_node_rework',
  'workflow_node_resume',
  'workflow_transition_rolled_back',
]);

export class SessionService {
  /** 会话进入 ended 时的回调（由工作流 Orchestrator 注册用于兜底检查，避免循环依赖） */
  private sessionEndedCallback?: (sessionId: string) => void | Promise<void>;
  /** 会话被移除（start/resume 失败清理）时的回调（由工作流 Orchestrator 注册用于节点失败升级） */
  private sessionRemovedCallback?: (sessionId: string) => void | Promise<void>;
  /** 会话 turn 结束进入空闲（promptCompleted）时的回调（由工作流 Orchestrator 注册用于停滞检测） */
  private sessionIdledCallback?: (sessionId: string) => void | Promise<void>;
  /**
   * 会话状态通用通道（`session:status` 全量透传，不经过 `handled` 过滤）。
   * 多监听者集合：中断自动重试的空闲等待器按会话订阅，注册即返回注销函数。
   */
  private sessionStatusListeners = new Set<(event: SessionStatusEvent) => void | Promise<void>>();
  /** 会话命令按 sessionId 串行（close/resume/addMessage/closeByResourceScope 共用；单实例部署约束） */
  private readonly sessionCommandMutex = new KeyedMutex();
  /**
   * resume 在途门槛（sessionId → 失效时间戳）。
   *
   * `acp:resume` 下发后、controller 回写 `session:status` 前，DB 仍是 `ended`：
   * 并发/重复调用会重复下发 `acp:resume`。门槛在锁内同步占位，任何
   * `session:status` 事件（connecting/idling/ended/removed）到达即释放；
   * 事件始终不到达时按 TTL 兜底，避免永久拒绝重试。
   */
  private readonly resumingSessions = new Map<string, number>();
  /**
   * 受控关闭抑制会话：sessionId → 抑制截止时间戳。
   * closeByResourceScope 关闭会话后会经 controller-api 最多产生两次 `session:status ended`
   * （stopSessionWithAck / handleAcpStopped 回执），此处保留 TTL（60s）抑制窗口，避免
   * WorkflowOrchestrator 将其误判为意外中断并自动重试/复活会话；显式 resume 时清除。
   */
  private readonly controlledStopSessions = new Map<string, number>();

  markControlledStop(sessionId: string, ttlMs = CONTROLLED_STOP_TTL_MS): void {
    this.controlledStopSessions.set(sessionId, Date.now() + ttlMs);
  }

  clearControlledStop(sessionId: string): void {
    this.controlledStopSessions.delete(sessionId);
  }

  /** 是否处于受控关闭抑制窗口（只读不消费，覆盖两次 ended 事件）。 */
  isControlledStop(sessionId: string): boolean {
    const expiresAt = this.controlledStopSessions.get(sessionId);
    if (expiresAt === undefined) return false;
    if (expiresAt <= Date.now()) {
      this.controlledStopSessions.delete(sessionId);
      return false;
    }
    return true;
  }

  /**
   * 只读判断会话 resume 是否仍在途（Issue #946 压缩流程兜底裁决）：
   * - 无记录返回 false；
   * - 已过期（`expiresAt <= Date.now()`）惰性删除并返回 false；
   * - 未过期返回 true。
   * 不修改 resume/notifySessionStatus 写入语义。
   */
  isResumeInFlight(sessionId: string): boolean {
    const expiresAt = this.resumingSessions.get(sessionId);
    if (expiresAt === undefined) return false;
    if (expiresAt <= Date.now()) {
      this.resumingSessions.delete(sessionId);
      return false;
    }
    return true;
  }

  onSessionEnded(callback: (sessionId: string) => void | Promise<void>): void {
    this.sessionEndedCallback = callback;
  }

  onSessionRemoved(callback: (sessionId: string) => void | Promise<void>): void {
    this.sessionRemovedCallback = callback;
  }

  onSessionIdled(callback: (sessionId: string) => void | Promise<void>): void {
    this.sessionIdledCallback = callback;
  }

  /** 订阅会话状态通用通道；返回注销函数（无监听者时静默） */
  onSessionStatus(callback: (event: SessionStatusEvent) => void | Promise<void>): () => void {
    this.sessionStatusListeners.add(callback);
    return () => {
      this.sessionStatusListeners.delete(callback);
    };
  }

  /** 透传 `session:status`（错误只告警，不影响调用方） */
  async notifySessionStatus(event: SessionStatusEvent): Promise<void> {
    // 收到该会话的任意状态事件即解除 resume 在途门槛（DB 状态已由 controller-api 回写）
    this.resumingSessions.delete(event.sessionId);
    for (const listener of [...this.sessionStatusListeners]) {
      try {
        await listener(event);
      } catch (err) {
        logger.warn({ event: 'session-status-listener-failed', sessionId: event.sessionId, status: event.status, err }, 'session status listener failed');
      }
    }
  }

  /** 直读会话状态（内部只读，不经 user 作用域）：会话文档缺失返回 null */
  async getSessionStatusRaw(sessionId: string): Promise<string | null> {
    const session = await Session.findById(sessionId).select('status').lean();
    return (session as { status?: string } | null)?.status ?? null;
  }

  /**
   * 停止后等待会话真正空闲（Issue #762 / 提案 §5.2、D3）。
   *
   * - **先订阅后读取**：避免「事件在初读与订阅之间到达」的丢失窗口；
   * - `session:status` 多监听通道（不占用 `onSessionIdled` 单槽位，避免与工作流编排冲突）
   *   + 500ms DB 轮询兜底；收到事件后二次核读 DB，以 DB 为准；
   * - 终态 `ended` / `disconnected`（含会话行缺失）立即返回，不空等；
   * - 超时返回 `'timeout'` 而不抛错：错误码映射由调用方统一裁决（D3）。
   */
  async awaitSessionIdle(
    sessionId: string,
    timeoutMs = AWAIT_SESSION_IDLE_TIMEOUT_MS,
  ): Promise<'idling' | 'ended' | 'disconnected' | 'timeout'> {
    let releaseGate: (() => void) | null = null;
    let gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const signal = (): void => {
      const release = releaseGate;
      releaseGate = null;
      release?.();
    };

    const unsubscribe = this.onSessionStatus((event) => {
      if (event.sessionId === sessionId) signal();
    });
    const pollTimer = setInterval(signal, AWAIT_SESSION_IDLE_POLL_MS);
    pollTimer.unref?.();
    const deadline = Date.now() + timeoutMs;

    try {
      for (;;) {
        const status = await this.getSessionStatusRaw(sessionId);
        if (status === 'idling') return 'idling';
        if (status === 'ended') return 'ended';
        if (status === 'disconnected') return 'disconnected';
        // 会话行缺失 = 会话不可用（按终态提前返回，避免等满上限）
        if (status === null) return 'ended';
        const remaining = deadline - Date.now();
        if (remaining <= 0) return 'timeout';

        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, remaining);
          timer.unref?.();
          gate.then(() => {
            clearTimeout(timer);
            resolve();
          });
        });
        gate = new Promise<void>((resolve) => {
          releaseGate = resolve;
        });
      }
    } finally {
      clearInterval(pollTimer);
      unsubscribe();
    }
  }

  /** controller-api 清理失败会话（publish removed）后由 SSE 订阅层触发 */
  async notifySessionRemoved(sessionId: string): Promise<void> {
    await this.sessionRemovedCallback?.(sessionId);
  }

  /** prompt 完成（running→idling 且带 promptCompleted 标记）后由 SSE 订阅层触发 */
  async notifySessionIdled(sessionId: string): Promise<void> {
    await this.sessionIdledCallback?.(sessionId);
  }

  async findAllByUser(
    userId: string,
    options: {
      includeWorkflowSessions?: boolean;
      controllerId?: string;
      archived?: boolean;
      status?: string;
      limit?: number;
      cursor?: string;
    } = {},
  ): Promise<Record<string, unknown>[]> {
    // 默认排除工作流节点会话（workflowInstanceId != null）与工作组角色会话
    // （workgroupInstanceId != null，由 /workgroups/:id 页面承载）
    const filter: Record<string, unknown> = options.includeWorkflowSessions
      ? { ...actorFilter(userId) }
      : { ...actorFilter(userId), workflowInstanceId: null, workgroupInstanceId: null };
    // 归档口径与节点会话排除正交：缺省/false=活跃（未归档），true=已归档
    filter.archivedAt = options.archived ? { $ne: null } : null;
    if (options.controllerId) {
      filter.controllerId = options.controllerId;
    }
    if (options.status) {
      filter.status = options.status;
    }
    // 常驻 Bot 会话个人归属隔离（覆盖 HOSTED_TOOL_LOOP、PROJECT、WORKSPACE+CONTROLLER）：
    // 并入 filter.$and，避免与游标分页或 workspace-scope 插件的顶层 $or 冲突。
    filter.$and = [
      ...((filter.$and as unknown[]) ?? []),
      {
        $or: [
          { botId: null },
          { botId: { $exists: false } },
          { userId },
        ],
      },
    ];
    // 稳定分页：createdAt 倒序 + _id 倒序；cursor = base64(createdAtISO|id)
    const cursor = options.cursor ? decodeSessionCursor(options.cursor) : null;
    if (cursor) {
      filter.$and = [
        ...((filter.$and as unknown[]) ?? []),
        { $or: [{ createdAt: { $lt: cursor.createdAt } }, { createdAt: cursor.createdAt, _id: { $lt: cursor.id } }] },
      ];
    }
    const query = Session.find(filter).sort({ createdAt: -1, _id: -1 });
    if (options.limit !== undefined) query.limit(options.limit);
    const sessions = await query.lean();
    return sessions.map(this.mapSession.bind(this));
  }

  async findById(id: string, userId: string): Promise<Record<string, unknown> | null> {
    const session = await Session.findOne({ _id: id, ...actorFilter(userId) }).lean();
    if (!session) return null;
    if (!isBotSessionOwnedBy(session, userId)) return null;
    return this.mapSession(session);
  }

  /**
   * 归档/取消归档会话（D1：对齐工作流实例的 `archivedAt` 语义，仅分组展示差异——
   * 不终止进程、不触发任何 acp 命令、不影响 `session:status` 通道）。
   * 归属口径 `actorFilter`（他人会话 → `Session not found`）；工作流节点会话拒绝
   * `ARCHIVE_WORKFLOW_SESSION_UNSUPPORTED`（D2，且不写库）；重复操作幂等。
   */
  async setArchived(userId: string, id: string, archived: boolean): Promise<boolean> {
    const session = await Session.findOne({ _id: id, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) {
      throw new Error('Session not found');
    }
    if (session.workflowInstanceId != null) {
      throw new Error('ARCHIVE_WORKFLOW_SESSION_UNSUPPORTED');
    }
    if (session.workgroupInstanceId != null) {
      throw new Error('ARCHIVE_WORKGROUP_SESSION_UNSUPPORTED');
    }
    const updateFn = async () => {
      await Session.updateOne(
        { _id: id, ...actorFilter(userId) },
        { $set: { archivedAt: archived ? new Date() : null } },
      );
    };
    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP' && session.workspaceId) {
      await runWithSessionStoreContext(String(session.workspaceId), updateFn);
    } else {
      await updateFn();
    }
    if (archived && normalizeSessionRuntimeKind(session.runtimeKind) !== 'HOSTED_TOOL_LOOP') {
      this.pruneSessionCheckpoints(session, 50);
    }
    return true;
  }

  /**
   * A-2/B15：会话写路径统一只读判定。
   * 三场景统一（会话管理优化）：
   * - 控制器缺失（unbind 删除）→ `session is ended`；
   * - 云容器（Controller.type=cloud）缺失/软删除/非 RUNNING（STOPPING/STOPPED/FAILED）→ `session is ended`；
   * - 本地/GitHub 控制器的工作目录缺失 → `session is ended`（精确 + cwd 回退，见 `isWorkspaceMissing`）。
   */
  async assertSessionWritable(sessionId: string, userId: string): Promise<void> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) throw new Error('Session not found');
    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') {
      if (session.status === 'ended') throw new Error('session is ended');
      return;
    }
    await this.assertControllerWritable(session, userId);
    if ((session as { terminalTakeoverActive?: unknown }).terminalTakeoverActive === true) {
      throw new Error('session takeover is active');
    }
  }

  /** Chat/队列/回滚/模式模型等写路径专用守卫（PTY_CLI 与接管中会话拒绝）。 */
  async assertSessionChatWritable(sessionId: string, userId: string): Promise<void> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) throw new Error('Session not found');
    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') {
      if (session.status === 'ended') throw new Error('session is ended');
      return;
    }
    if (session.status === 'ended') throw new Error('session is ended');
    if (String((session as { protocolMode?: unknown }).protocolMode ?? 'ACP') === 'PTY_CLI') {
      throw new Error('terminal cli session does not support chat input');
    }
    await this.assertControllerWritable(session, userId);
    if ((session as { terminalTakeoverActive?: unknown }).terminalTakeoverActive === true) {
      throw new Error('session takeover is active');
    }
  }

  /** 写路径统一判定入口（保留函数名兼容调用点）：任一场景缺失即统一拒绝文案 `session is ended` */
  private async assertControllerWritable(session: WritableSessionContext, userId: string): Promise<void> {
    const reason = await this.resolveReadOnlyReason(
      { ...session, sessionId: (session as { _id?: unknown })._id },
      userId,
    );
    if (reason) throw new Error('session is ended');
  }

  /**
   * `Session.readOnlyReason` 字段 resolver 入口（D5：与写路径同一判定函数的只读版，实时计算不落库）。
   * 返回六态：null（可写）/ WORKSPACE_MISSING / CONTROLLER_MISSING / CLOUD_HOST_DESTROYED /
   * WORKGROUP_MEMBER_DESTROYED / WORKGROUP_MEMBER_FAILED / WORKGROUP_ARCHIVED。
   */
  async resolveSessionReadOnlyReason(
    session: Record<string, unknown>,
    userId: string,
  ): Promise<SessionReadOnlyReason | null> {
    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') {
      return null;
    }
    return this.resolveReadOnlyReason(
      {
        sessionId: session._id ?? session.id,
        controllerId: session.controllerId,
        workingDirectoryId: session.workingDirectoryId ?? session.controllerWorkspaceId,
        controllerWorkspaceId: session.controllerWorkspaceId,
        cwd: session.cwd,
        worktreePath: session.worktreePath,
        workgroupInstanceId: session.workgroupInstanceId,
        workgroupMemberId: session.workgroupMemberId,
      },
      userId,
    );
  }

  /** 统一只读判定核心：返回只读原因，null 表示可写 */
  private async resolveReadOnlyReason(
    session: WritableSessionContext,
    userId: string,
  ): Promise<SessionReadOnlyReason | null> {
    // 工作组角色会话：成员销毁 / 工作组归档或删除后一律只读（PRD 3.5、C0 不变量 2）。
    // 先判工作组，避免归档后仍做控制器/工作区查询。
    if (session.workgroupInstanceId) {
      const group = await Workgroup.findOne({
        _id: session.workgroupInstanceId as mongoose.Types.ObjectId,
        ...actorFilter(userId),
      })
        .select('status archivedAt deletedAt')
        .lean();
      if (!group || (group as { deletedAt?: unknown }).deletedAt || group.status === 'ARCHIVED') {
        return 'WORKGROUP_ARCHIVED';
      }
      if (session.workgroupMemberId) {
        const member = await WorkgroupMember.findOne({
          _id: session.workgroupMemberId as mongoose.Types.ObjectId,
          ...actorFilter(userId),
        })
          .select('state sessionId')
          .lean();
        // 失效（FAILED）但保留 sessionId 且**指向当前会话**：成员现场可恢复，仅 resume 例外放行（D4）。
        // 已销毁 / 成员行缺失 / FAILED 但无 sessionId（拉起即失败）/ sessionId 指向同成员旧会话
        // （role_create 同 slug 重试后）→ 只读回看，不得借旧会话恢复成员。
        const memberSessionId = (member as { sessionId?: unknown } | null)?.sessionId;
        if (
          member?.state === 'FAILED' &&
          memberSessionId &&
          String(memberSessionId) === String(session.sessionId)
        ) {
          return 'WORKGROUP_MEMBER_FAILED';
        }
        if (!member || member.state !== 'ACTIVE') return 'WORKGROUP_MEMBER_DESTROYED';
      }
    }

    const controllerRef = session.controllerId as mongoose.Types.ObjectId;
    const controller = await Controller.findOne({
      _id: controllerRef,
      ...actorFilter(userId),
    }).lean();
    // 控制器缺失（已解绑）：运行环境不存在
    if (!controller) return 'CONTROLLER_MISSING';
    if (controller.type === 'cloud') {
      const host = await CloudHost.findOne({
        controllerId: controllerRef,
        ...actorFilter(userId),
        deletedAt: null,
      }).lean();
      if (
        !host ||
        host.status === 'STOPPING' ||
        host.status === 'STOPPED' ||
        host.status === 'FAILED'
      ) {
        return 'CLOUD_HOST_DESTROYED';
      }
      return null;
    }
    // 本地 / GitHub 控制器：工作目录缺失判定
    if (await this.isWorkspaceMissing(session, controller, userId)) return 'WORKSPACE_MISSING';
    return null;
  }

  /**
   * 工作目录缺失判定（只对非 cloud 控制器生效）：
   * - `controllerWorkspaceId` 非空：`ControllerWorkspace.exists({_id})` 不存在即缺失；
   * - 为空（存量旧数据）回退：根目录会话按 `cwd == ws.path` 或前缀 `ws.path + '/'` 匹配
   *   该控制器任一工作区，匹配不到即缺失；
   * - worktree 会话（`worktreePath != null`）与无 cwd 会话无法可靠判定 → 放行（D8：误伤代价高于漏判）。
   */
  private async isWorkspaceMissing(
    session: WritableSessionContext,
    controller: Record<string, unknown>,
    userId: string,
  ): Promise<boolean> {
    const workspaceId = session.workingDirectoryId ?? session.controllerWorkspaceId;
    if (workspaceId) {
      const exists = await WorkingDirectory.exists({ _id: workspaceId, ...actorFilter(userId) });
      if (exists) return false;
      const legacy = await legacyFindOneWorkingDirectory({ _id: workspaceId });
      return !legacy;
    }
    if (session.worktreePath != null) return false;
    const cwd = session.cwd as string | null | undefined;
    if (!cwd) return false;
    const workspaces = (await WorkingDirectory.find({
      controllerId: session.controllerId as mongoose.Types.ObjectId,
      ...actorFilter(userId),
    }).lean()) as Array<{ path: string }>;
    const platform = (controller.platform as string | null | undefined) ?? null;
    const normalizedCwd = normalizeForCompare(cwd, platform);
    return !workspaces.some((workspace) => {
      const wsPath = normalizeForCompare(String(workspace.path), platform);
      return normalizedCwd === wsPath || normalizedCwd.startsWith(`${wsPath}/`);
    });
  }

  async create(userId: string, input: {
    controllerId: string;
    acpServerType: string;
    workingDirectoryId?: string;
    /** @deprecated 兼容别名：请使用 workingDirectoryId */
    workspaceId?: string;
    enableWorktree?: boolean;
    worktreeBranchSuffix?: string;
    existingWorktreePath?: string;
    mcpServerIds?: string[];
    /**
     * 自定义 MCP（工作区级，Phase 3 / D2）：与 `mcpServerIds` 正交可叠加；
     * 缺省 = 按控制器 defaultMcp 解析；显式 `[]` = 不注入。签发期校验条目存在且当前工作区可见。
     */
    customMcpServerIds?: string[];
    /** 附加工作目录（透传 acp:start；Agent supportsAdditionalDirectories=true 时生效） */
    additionalDirectories?: string[];
    /** 工作流内部打标（引擎编排节点会话时使用，不暴露到 GraphQL CreateSessionInput） */
    workflowInstanceId?: string;
    workflowNodeId?: string;
    /** 工作组打标（workgroup-service 拉起角色会话时使用，不暴露到 GraphQL CreateSessionInput） */
    workgroupInstanceId?: string;
    workgroupMemberId?: string;
    /** 工作组 token 作用域 slug（仅签发用，不落库；D3） */
    workgroupMemberSlug?: string;
    /** 租户工作区归属（引擎内部链路显式传值；GraphQL 链路由 workspace-scope 插件写入） */
    resourceWorkspaceId?: string;
    /** 资源进程域绑定（工作流节点/工作组成员会话继承；GraphQL CreateSessionInput 不暴露） */
    resourceScopeId?: string;
    /** 初始工作模式/模型（工作流节点配置，harness 会话启动时应用） */
    modeId?: string;
    modelId?: string;
    /** 可选系统提示词（纯文本，trim 后 ≤32,000，空串视为未填；能力门控在 controller） */
    systemPrompt?: string;
    /** 可选预设标题（自动化 SESSION 目标等内部链路；trim 后 1..200 截断落库） */
    title?: string;
    /**
     * Worktree 提交人：`undefined` = 按会话创建者实时解析；显式 `null` = 不下发（bot）；
     * 工作流节点场景由调用方显式传入实例快照（复用同一身份）。
     */
    worktreeCommitter?: ResolvedWorktreeCommitter | null;
    /** 内部编排：允许在云容器 STARTING 窗口创建默认会话（ready 回调原子写 RUNNING+defaultSessionId） */
    allowStartingCloudHost?: boolean;
    /**
     * 内部编排：跨 Harness 会话接力（Issue #726，GraphQL 不暴露）。
     * 复用 create 全量建档链路（MCP 解析/签发、providersSync、acp:start），仅覆写标题/血缘/
     * 非 Worktree cwd 与 acp:start 回执字段；不继承 workflow/workgroup 打标与源 systemPrompt。
     */
    handoff?: {
      handedOffFromSessionId: string;
      title: string;
      acpStartRequestId: string;
      handoffPack: string;
      /** 非 Worktree 源的工作目录覆盖（仅 existingWorktreePath/enableWorktree 均空时生效） */
      cwd?: string;
    };
    /** 常驻控制器 Bot 内部参数（GraphQL 不暴露） */
    bot?: {
      botId: string;
      botContext: string;
      acpStartRequestId: string;
      enabledToolGroups: string[];
      title?: string;
    };
  }): Promise<Record<string, unknown>> {
    assertWorkspaceWritable(getWorkspaceContext());
    const systemPrompt = normalizeSystemPrompt(input.systemPrompt);
    // 放宽后的 acpServerType 必须前置格式校验，禁止任意字符串落库/透传。
    assertHarnessKey(input.acpServerType);
    const controller = await Controller.findOne({ _id: input.controllerId, ...actorFilter(userId) }).lean();
    if (!controller) {
      throw new Error('Controller not found');
    }
    // 租户工作区归属（对齐计划「sessions.workspaceId = 其控制器/云容器」）：
    // 优先调用方显式传值（工作流节点继承实例）→ 请求上下文 → 控制器归属。
    // 后台链路（云容器 ready / Git 项目设置）没有 ALS 上下文，但控制器仍带工作区，
    // 必须在此补齐，否则会话及其后续 MCP 工具调用会落到个人租户、团队工作区不可见。
    const workspaceContext = getWorkspaceContext();
    const targetWorkspaceId =
      input.resourceWorkspaceId ??
      workspaceContext?.id ??
      (controller.workspaceId ? String(controller.workspaceId) : undefined);
    const targetTenantId =
      workspaceContext?.tenantId ??
      (controller.tenantId ? String(controller.tenantId) : undefined);
    const cloudHostRunning = (host: { status?: string } | null): boolean =>
      host?.status === 'RUNNING' ||
      (input.allowStartingCloudHost === true && host?.status === 'STARTING');
    if (controller.type === 'cloud') {
      const host = await CloudHost.findOne({
        controllerId: input.controllerId,
        ...actorFilter(userId),
        deletedAt: null,
      }).lean();
      if (!host || !cloudHostRunning(host as { status?: string })) {
        throw new Error('cloud host is not running');
      }
      // A-11：会话 ACP 工具必须落在云容器已启用的 harness key 集合内。
      // 「已启用」= 创建时选定（cloudhosts.harnessKeys）∪ 运行期成功安装（cloudcontainers.harnessTypes，
      // 写方 cloud-controller 在 appendInstalledWorkload 时 $addToSet）。只看创建期快照会在
      // 补装 harness 后误拒该类型会话（#498）。历史行回退 deprecated harnessTypes。
      const container = await CloudContainer.findOne({ hostId: String(host._id) })
        .sort({ createdAt: -1 })
        .select('harnessTypes')
        .lean();
      const hostKeys = resolveHarnessKeysFromHost(host);
      const allowed = new Set<string>([
        ...hostKeys,
        ...((container?.harnessTypes ?? []) as string[]),
      ]);
      if (allowed.size > 0 && !allowed.has(input.acpServerType)) {
        throw new Error(`unsupported harness type: ${input.acpServerType}`);
      }
    }

    // 未显式指定（含 undefined）时按控制器 defaultMcp 解析；显式空数组表示不注入。
    let mcpServerIds = input.mcpServerIds;
    if (mcpServerIds === undefined) {
      // 平台内置服务（见 PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES 单一来源）仅由会话创建时自动并入
      // （与前端可选列表口径一致），不作为「默认 MCP」候选（裁决 5：排除口径 $ne → $nin）。
      const enabledServers = await McpServer.find({
        userId,
        enabled: true,
        name: { $nin: PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES },
      })
        .select('_id')
        .lean();
      mcpServerIds = resolveInitialMcpServerIds(
        (controller as unknown as { defaultMcp?: ControllerDefaultMcpSnapshot }).defaultMcp,
        undefined,
        enabledServers.map((server) => String(server._id)),
      );
    }

    // 自定义 MCP（#669）：未显式指定时按控制器 defaultMcp.customMcpServerIds 解析（与 useAllEnabled 独立）；
    // 显式空数组表示不注入。默认项仍需按当前工作区可见集过滤（已删除/跨工作区静默剔除）。
    const defaultMcpSnapshot = (controller as unknown as { defaultMcp?: ControllerDefaultMcpSnapshot })
      .defaultMcp;
    let customMcpServerIds = input.customMcpServerIds;
    if (customMcpServerIds === undefined) {
      const configuredCustomIds = (defaultMcpSnapshot?.customMcpServerIds ?? [])
        .filter((id): id is string | { toString(): string } => id !== null && id !== undefined)
        .map((id) => String(id))
        .filter((id) => id.length > 0);
      const visibleCustom =
        configuredCustomIds.length === 0
          ? []
          : await CustomMcpServer.find({ _id: { $in: configuredCustomIds } })
              .select('_id')
              .lean();
      customMcpServerIds = resolveInitialCustomMcpServerIds(
        defaultMcpSnapshot,
        undefined,
        visibleCustom.map((server) => String(server._id)),
      );
    }

    // 平台内置服务（workgroup 三组 + 上述六个）在下方自动并入，
    // 不参与「用户所选 MCP 有效性」前置校验（平台 id 由装配点保证存在且启用）。
    const userSelectedMcpIds = mcpServerIds ?? [];

    // 平台内置服务装配：控制器 Bot 按 enabledToolGroups 精确映射；非 Bot 会话保持既有全量自动注入零回归
    if (input.bot) {
      const botPlatformIds = await resolveBotControllerMcpServerIds(
        userId,
        input.bot.enabledToolGroups,
      );
      mcpServerIds = Array.from(new Set([...(mcpServerIds ?? []), ...botPlatformIds]));
    } else {
      // 云会话自动装配云容器平台 MCP 工具（workload_list/workload_install）；非云会话不装配。
      if (controller.type === 'cloud') {
        const cloudToolsId = await ensureCloudHostToolsServer(userId);
        mcpServerIds = Array.from(new Set([...(mcpServerIds ?? []), cloudToolsId]));
      }

      // 会话预览平台 MCP 工具（agent-session-preview-tools.review）：全部类型会话
      // （普通/云/工作流节点会话）公共路径装配并去重（裁决 5 / D7）。
      {
        const previewToolsId = await ensureSessionPreviewToolsServer(userId);
        mcpServerIds = Array.from(new Set([...(mcpServerIds ?? []), previewToolsId]));
      }

      // Valut 名单工具（agent-valut-tools）：全部类型会话公共路径装配并去重（D5）。
      {
        const valutToolsId = await ensureValutToolsServer(userId);
        mcpServerIds = Array.from(new Set([...(mcpServerIds ?? []), valutToolsId]));
      }

      // 自定义工具动态目录（agent-custom-tools）：全部类型会话公共路径装配并去重（D5）。
      {
        const customToolsId = await ensureCustomToolsServer(userId);
        mcpServerIds = Array.from(new Set([...(mcpServerIds ?? []), customToolsId]));
      }

      // 知识库工具集（agent-knowledge-base-tools）：全部类型会话公共路径装配并去重（#495）。
      {
        const knowledgeBaseToolsId = await ensureKnowledgeBaseToolsServer(userId);
        mcpServerIds = Array.from(new Set([...(mcpServerIds ?? []), knowledgeBaseToolsId]));
      }

      // 网关工具集（agent-gateway-tools）：全部类型会话公共路径装配并去重（#565）。
      {
        const gatewayToolsId = await ensureGatewayToolsServer(userId);
        mcpServerIds = Array.from(new Set([...(mcpServerIds ?? []), gatewayToolsId]));
      }

      // 工作组工具集（agent-workgroup-tools）：全部类型会话公共路径装配并去重（#608）。
      {
        const workgroupToolsId = await ensureWorkgroupToolsServer(userId);
        mcpServerIds = Array.from(new Set([...(mcpServerIds ?? []), workgroupToolsId]));
      }
    }

    const workingDirectoryId = input.workingDirectoryId ?? input.workspaceId;
    if (!workingDirectoryId) {
      throw new GraphQLError('Provide workingDirectoryId or workspaceId', {
        extensions: { code: 'BAD_USER_INPUT' },
      });
    }
    const workspace = (((await WorkingDirectory.findOne(
      getWorkspaceContext()
        ? { _id: workingDirectoryId, controllerId: input.controllerId }
        : { _id: workingDirectoryId, userId, controllerId: input.controllerId },
    ).lean()) ??
      (await legacyFindOneWorkingDirectory(
        getWorkspaceContext()
          ? { _id: workingDirectoryId, controllerId: input.controllerId }
          : { _id: workingDirectoryId, userId, controllerId: input.controllerId },
      ))) as Record<string, unknown> | null);
    if (!workspace) {
      throw new Error('Working directory not found');
    }

    if (input.existingWorktreePath && input.enableWorktree) {
      throw new GraphQLError('existingWorktreePath and enableWorktree are mutually exclusive', {
        extensions: { code: 'BAD_USER_INPUT' },
      });
    }

    let cwd = String(workspace.path);
    let worktreePath: string | undefined;
    let worktreeBranch: string | undefined;

    if (input.existingWorktreePath) {
      // Reuse an existing worktree (no git:worktree:add needed).
      // The path must belong to this workspace's worktree scope, and the
      // session must NOT record worktreeBranch — that field marks ownership
      // and would make delete() run git cleanup on a shared worktree.
      const effectiveDir = resolveEffectiveWorktreeDir(controller as { worktreeDir?: string | null } | null);
      if ((effectiveDir.startsWith('~/') || effectiveDir === '~') && !(controller as any).homeDir) {
        // 旧版控制器不上报 homeDir，且生效目录含 `~`：无法可靠展开，明确报错引导升级/配置绝对路径，不静默放行
        throw new GraphQLError(
          'Worktree 目录包含 `~` 但控制器未上报 homeDir，无法校验路径归属。请升级控制器，或在设置页将「Git Worktree 工作目录」配置为绝对路径。',
          { extensions: { code: 'BAD_USER_INPUT' } },
        );
      }
      // 使用共享工具构造校验前缀，与 createWorkflowWorktree 的路径生成口径一致（展开 `~` + 清洗工作区名 + 归一化）
      const scopePrefix = normalizeForCompare(
        worktreeScopePrefix(effectiveDir, String(workspace.name), (controller as any).homeDir),
        (controller as any).platform,
      );
      if (
        !normalizeForCompare(
          expandTildeWith(input.existingWorktreePath, (controller as any).homeDir),
          (controller as any).platform,
        ).startsWith(scopePrefix)
      ) {
        throw new GraphQLError('existingWorktreePath does not belong to this working directory', {
          extensions: { code: 'BAD_USER_INPUT' },
        });
      }
      cwd = input.existingWorktreePath;
      worktreePath = input.existingWorktreePath;

      // 已有 Worktree 不会重新走 git:worktree:add，共同作者配置只在创建时写入一次；
      // 成员在创建后勾选/取消「与 bot 共同提交」时，需在新建会话时重新同步一次。
      // 交接复用共享 Worktree 时不改写其共同作者配置（不继承源会话提交人）。
      if (!input.handoff) {
        const existingCommitter =
          input.worktreeCommitter !== undefined
            ? input.worktreeCommitter
            : await this.resolveWorktreeCommitter(userId);
        await this.syncWorktreeCoAuthor(input.controllerId, worktreePath, existingCommitter);
      }
    } else if (input.enableWorktree && input.worktreeBranchSuffix && workspace.name) {
      // Create a new worktree via shared provisioner (same command/naming contract as group-shared).
      // Worktree 提交人：调用方显式传入优先（工作流节点复用实例快照）；
      // 未传时按会话创建者实时解析；解析失败降级 null（沿用容器级 bot）。
      const worktreeCommitter =
        input.worktreeCommitter !== undefined
          ? input.worktreeCommitter
          : await this.resolveWorktreeCommitter(userId);
      const provisioned = await provisionWorktree({
        controllerId: input.controllerId,
        controller: controller as { worktreeDir?: string | null; homeDir?: string | null } | null,
        workspace: { name: String(workspace.name), path: String(workspace.path) },
        branchSuffix: input.worktreeBranchSuffix,
        worktreeCommitter,
      });
      cwd = provisioned.worktreePath;
      worktreePath = provisioned.worktreePath;
      worktreeBranch = provisioned.worktreeBranch;
    }

    // 交接：非 Worktree 源按源 cwd 覆盖（仅未走 existingWorktreePath / enableWorktree 时生效；
    // 严禁把 cwd 填进 existingWorktreePath）。
    if (input.handoff?.cwd && !worktreePath && !worktreeBranch) {
      cwd = input.handoff.cwd;
    }

    // 原生 TUI 双轨（Issue #893）：按租户可见性解析 Harness 定义并裁决运行形态。
    const harnessDefinition = await getHarnessRuntimeDefinition(
      input.acpServerType,
      targetTenantId ?? null,
    );
    if (!harnessDefinition) {
      throw new Error(`unsupported harness type: ${input.acpServerType}`);
    }
    const protocolMode: 'ACP' | 'PTY_CLI' = harnessDefinition.protocolMode;
    let cliStartPlan: { command: string[]; hookEnvName: string | null } | null = null;
    if (protocolMode === 'PTY_CLI') {
      if (controller.ptyAvailable !== true) {
        throw new Error('pty is not available on controller');
      }
      const features = ((controller as { ptyFeatures?: { ptyCliHook?: unknown } }).ptyFeatures ?? {});
      if (features.ptyCliHook !== true) {
        throw new Error('pty cli hook is not supported by controller');
      }
      if (!Array.isArray(harnessDefinition.ptyCliCommand) || harnessDefinition.ptyCliCommand.length === 0) {
        throw new Error('pty cli command is required');
      }
      const command = renderPtyCliArgv(harnessDefinition.ptyCliCommand, { cwd });
      cliStartPlan = { command, hookEnvName: harnessDefinition.hookEnvName };
    }

    // Validate selected MCP servers up front so an invalid selection fails the
    // mutation instead of silently creating a session without MCP.
    if (userSelectedMcpIds.length > 0) {
      const selectable = await McpServer.countDocuments({
        _id: { $in: userSelectedMcpIds },
        userId,
        enabled: true,
      });
      if (selectable !== userSelectedMcpIds.length) {
        throw new Error('MCP_SERVER_NOT_FOUND: some selected MCP servers are invalid or disabled');
      }
    }

    // 自定义 MCP 签发校验（Phase 3 / T-CF1）：条目存在且当前工作区可见——可见集由
    // workspace-scope 独占型插件注入（无 ALS 上下文的内部链路不注入，与既有口径一致）。
    // 不可见 / 不存在 / 非法 id 统一 `custom mcp server not found`，且必须在建会话前拒绝。
    const requestedCustomIds = Array.from(new Set((customMcpServerIds ?? []).map(String)));
    let customMcpServers: CustomMcpSnapshotEntry[] = [];
    if (requestedCustomIds.length > 0) {
      if (!requestedCustomIds.every((id) => mongoose.isValidObjectId(id))) {
        throw new Error('custom mcp server not found');
      }
      const rows = (await CustomMcpServer.find({ _id: { $in: requestedCustomIds } })
        .select('name')
        .lean()) as unknown as Array<{ _id: unknown; name?: unknown }>;
      if (rows.length !== requestedCustomIds.length) {
        throw new Error('custom mcp server not found');
      }
      const names = new Map(rows.map((row) => [String(row._id), row.name === undefined ? null : String(row.name)]));
      customMcpServers = requestedCustomIds.map((id) => {
        const name = names.get(id);
        if (name === null || name === undefined) throw new Error('custom mcp server not found');
        // 快照：name 供 loopback 路由、id 供转发器每次请求实时加载配置（提案 D10）
        return { id, name };
      });
    }

    // A-3：创建会话与 stop/terminal 无原子性——长耗时 worktree/MCP 流程结束后、
    // 落库前复查云容器仍在允许状态，缩小「终态后残留 creating 幽灵会话」窗口。
    if (controller.type === 'cloud') {
      const stillRunning = await CloudHost.findOne({
        controllerId: input.controllerId,
        ...actorFilter(userId),
        deletedAt: null,
        ...(input.allowStartingCloudHost === true
          ? { status: { $in: ['STARTING', 'RUNNING'] } }
          : { status: 'RUNNING' }),
      }).lean();
      if (!stillRunning) {
        throw new Error('cloud host is not running');
      }
    }

    const session = await Session.create({
      userId,
      controllerId: input.controllerId,
      controllerName: controller.name,
      acpServerType: input.acpServerType as 'opencode',
      status: protocolMode === 'PTY_CLI' ? 'connecting' : 'creating',
      protocolMode,
      ...(protocolMode === 'PTY_CLI' ? { activePtyId: null } : {}),
      cwd,
      worktreePath,
      worktreeBranch,
      ...(input.handoff
        ? {
            title: input.handoff.title.slice(0, SESSION_TITLE_MAX_LENGTH),
            handedOffFromSessionId: input.handoff.handedOffFromSessionId,
          }
        : input.title && input.title.trim()
          ? { title: input.title.trim().slice(0, SESSION_TITLE_MAX_LENGTH) }
          : {}),
      // 工作目录归属（canonical + 旧字段双写）
      ...workingDirectoryFieldWriteSet(workingDirectoryId, 'controllerWorkspaceId'),
      // 租户工作区/租户归属显式落库（后台链路无 ALS 上下文时由控制器继承，见上）
      ...(targetTenantId ? { tenantId: targetTenantId } : {}),
      ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
      ...(input.workflowInstanceId ? { workflowInstanceId: input.workflowInstanceId } : {}),
      ...(input.workflowNodeId ? { workflowNodeId: input.workflowNodeId } : {}),
      ...(input.workgroupInstanceId ? { workgroupInstanceId: input.workgroupInstanceId } : {}),
      ...(input.workgroupMemberId ? { workgroupMemberId: input.workgroupMemberId } : {}),
      ...(input.resourceScopeId ? { resourceScopeId: input.resourceScopeId } : {}),
      ...(input.bot
        ? {
            botId: input.bot.botId,
            runtimeKind: 'ACP_CONTROLLER',
            ...(input.bot.title ? { title: input.bot.title.slice(0, SESSION_TITLE_MAX_LENGTH) } : {}),
            // 快照保存 botContext（≤32,000），但不经外部 normalizeSystemPrompt 拒收，也不重复下发到 acp:start.systemPrompt
            systemPrompt: input.bot.botContext.slice(0, 32_000),
          }
        : systemPrompt
          ? { systemPrompt }
          : {}),
      ...(input.additionalDirectories && input.additionalDirectories.length > 0
        ? { additionalDirectories: input.additionalDirectories }
        : {}),
    });

    // A-3 残留窗口（毫秒级）：insert 之后立即回查；若 stop/terminal 已在复查与 insert 之间收口，
    // 将刚创建的会话置 ENDED 并拒绝，避免 creating 幽灵会话。
    if (controller.type === 'cloud') {
      const afterInsert = await CloudHost.findOne({
        controllerId: input.controllerId,
        ...actorFilter(userId),
        deletedAt: null,
        ...(input.allowStartingCloudHost === true
          ? { status: { $in: ['STARTING', 'RUNNING'] } }
          : { status: 'RUNNING' }),
      }).lean();
      if (!afterInsert) {
        await Session.updateOne(
          { _id: session._id },
          { $set: { status: 'ended', endedAt: new Date() } },
        );
        throw new Error('cloud host is not running');
      }
    }

    // Create MCP endpoint when either personal MCP servers or custom MCP servers were
    // selected (D2：custom-only 会话同样要拿到代理地址；触发条件两份选择正交可叠加)
    let mcpEndpoint: { token: string; serverNames: string[] } | undefined;
    if (protocolMode !== 'PTY_CLI' && ((mcpServerIds && mcpServerIds.length > 0) || customMcpServers.length > 0)) {
      try {
        mcpEndpoint = await mcpEndpointService.createEndpoint(
          session._id.toString(),
          userId,
          mcpServerIds ?? [],
          // 工作流节点会话：token 扩展节点作用域
          input.workflowInstanceId && input.workflowNodeId
            ? { instanceId: input.workflowInstanceId, nodeId: input.workflowNodeId }
            : undefined,
          customMcpServers,
          input.workgroupInstanceId && input.workgroupMemberSlug
            ? {
                workgroupId: input.workgroupInstanceId,
                memberSlug: input.workgroupMemberSlug,
              }
            : undefined,
        );
      } catch (err) {
        // 当会话显式携带 MCP 选择时 fail-fast：删除已创建的会话并抛错
        await Session.deleteOne({ _id: session._id });
        throw new Error(
          `MCP endpoint 创建失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // providers/* 注入载荷（平台开关 ∧ 装配成功才 enabled；失败回退 file-sync，不阻断建会话）
    let providersSync: { enabled: boolean; spec?: unknown } | undefined;
    if (protocolMode !== 'PTY_CLI' && config.providersSyncEnabled) {
      try {
        const spec = await gatewayProviderAssemblyService.buildSpec({
          sessionId: session._id.toString(),
          userId,
          tenantId: String((session as unknown as { tenantId?: unknown }).tenantId ?? ''),
          workspaceId: (session as unknown as { workspaceId?: unknown }).workspaceId
            ? String((session as unknown as { workspaceId?: unknown }).workspaceId)
            : null,
        });
        providersSync = spec ? { enabled: true, spec } : { enabled: false };
      } catch (err) {
        logger.warn(
          { event: 'providers-sync-assembly-failed', sessionId: session._id.toString(), err },
          'providers spec assembly failed, falling back to file sync',
        );
        providersSync = { enabled: false };
      }
    }

    // 作用域初始化与双重门控：仅 NONE/RELEASED 且控制器一致时按需 ensureProvisioned，
    // 仅 ACTIVE 且控制器一致时下发 resourceScopeId。
    const scopeDispatch = await prepareSessionScopeDispatch({
      _id: session._id,
      controllerId: session.controllerId,
      resourceScopeId: (session as unknown as { resourceScopeId?: unknown }).resourceScopeId,
    });

    // Notify controller-api to start ACP session via Redis Pub/Sub
    // 原子性：publish 失败（Redis 抖动）必须回收刚签发的 MCP endpoint 并删除刚建会话，
    // 否则留下 status=creating 的脏会话（create 与 handoff 同一链路统一处理）。
    try {
      const acpStartRequestId = input.handoff?.acpStartRequestId ?? input.bot?.acpStartRequestId;
      const acpContext: Record<string, string> = {};
      if (input.handoff?.handoffPack) acpContext.handoffPack = input.handoff.handoffPack;
      if (input.bot?.botContext) acpContext.botContext = input.bot.botContext;
      if (protocolMode === 'PTY_CLI' && cliStartPlan) {
        await publish('session:command', {
          type: 'cli:start',
          requestId: `cli_start_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          sessionId: session._id.toString(),
          controllerId: input.controllerId,
          cwd,
          command: cliStartPlan.command,
          hookEnvName: cliStartPlan.hookEnvName,
          cols: 120,
          rows: 30,
          ...(scopeDispatch.resourceScopeId
            ? { resourceScopeId: scopeDispatch.resourceScopeId }
            : {}),
        });
      } else {
        await publish('session:command', {
          type: 'acp:start',
          ...(acpStartRequestId ? { requestId: acpStartRequestId } : {}),
          sessionId: session._id.toString(),
          controllerId: input.controllerId,
          serverType: input.acpServerType,
          cwd,
          mcpEndpoint,
          ...(scopeDispatch.resourceScopeId
            ? { resourceScopeId: scopeDispatch.resourceScopeId }
            : {}),
          ...(providersSync ? { providersSync } : {}),
          ...(input.modeId ? { modeId: input.modeId } : {}),
          ...(input.modelId ? { modelId: input.modelId } : {}),
          ...(input.additionalDirectories && input.additionalDirectories.length > 0
            ? { additionalDirectories: input.additionalDirectories }
            : {}),
          ...(Object.keys(acpContext).length > 0 ? { context: acpContext } : {}),
          // 单通道：Bot 的 botContext 仅经 context.botContext 下发，不重复塞入 systemPrompt
          ...(systemPrompt && !input.bot
            ? {
                systemPrompt: {
                  mode: 'append' as const,
                  content: [{ type: 'text' as const, text: systemPrompt }],
                },
              }
            : {}),
        });
      }
    } catch (err) {
      await mcpEndpointService.revokeEndpoint(session._id.toString()).catch(() => {});
      try {
        await Session.deleteOne({ _id: session._id });
      } catch {
        // 清理失败不覆盖原始 publish 错误
      }
      throw err;
    }

    return this.mapSession(session.toObject());
  }

  /**
   * 创建托管工作区 Bot 会话（无控制器依赖，在 SessionStoreContext 窄系统边界内落库）。
   */
  async createHosted(params: {
    userId: string;
    tenantId: string;
    workspaceId: string;
    botId: string;
    title?: string;
  }): Promise<Record<string, unknown>> {
    const doc = await runWithSessionStoreContext(params.workspaceId, async () => {
      return await Session.create({
        userId: params.userId,
        tenantId: params.tenantId,
        workspaceId: params.workspaceId,
        runtimeKind: 'HOSTED_TOOL_LOOP',
        botId: params.botId,
        controllerId: null,
        controllerName: null,
        acpServerType: null,
        systemPrompt: null,
        status: 'idling',
        title: (params.title || 'New Bot Chat').slice(0, SESSION_TITLE_MAX_LENGTH),
      });
    });
    return this.mapSession(doc.toObject() as unknown as Record<string, unknown>);
  }

  /**
   * 会话分叉（整会话）：归属/可写校验 → 能力门控（`session.fork`）→ 源 `externalSessionId` 可用 →
   * 新会话建档（`forkedFromSessionId`、继承 cwd/worktree/工作区/模式/模型、标题「分叉自 <源标题>」）→
   * 经 `session:command acp:fork` 由 controller-api 编排；失败由 controller-api 删档（无残留）。
   */
  async fork(sourceSessionId: string, userId: string): Promise<Record<string, unknown>> {
    assertWorkspaceWritable(getWorkspaceContext());
    const source = (await Session.findOne({
      _id: sourceSessionId,
      ...actorFilter(userId),
    }).lean()) as Record<string, unknown> | null;
    if (!source || !isBotSessionOwnedBy(source, userId)) {
      throw new GraphQLError('Session not found');
    }
    if (normalizeSessionRuntimeKind(source.runtimeKind as string | null) === 'HOSTED_TOOL_LOOP') {
      throw new GraphQLError('FORK_SOURCE_UNAVAILABLE', {
        extensions: { code: 'FORK_SOURCE_UNAVAILABLE' },
      });
    }

    if (String((source as { protocolMode?: unknown }).protocolMode ?? 'ACP') === 'PTY_CLI') {
      throw new GraphQLError('terminal cli session does not support chat input');
    }
    if ((source as { terminalTakeoverActive?: unknown }).terminalTakeoverActive === true) {
      throw new GraphQLError('session takeover is active');
    }
    const readOnlyReason = await this.resolveSessionReadOnlyReason(source, userId);
    if (readOnlyReason) {
      throw new GraphQLError('session is ended');
    }

    const forkFeature = featuresFromSnapshot(source.agentCapabilities).find(
      (feature) => feature.id === 'session.fork',
    );
    if (forkFeature?.status === 'unsupported') {
      throw new GraphQLError('FORK_UNSUPPORTED', {
        extensions: { code: 'FORK_UNSUPPORTED' },
      });
    }

    const externalSessionId = source.externalSessionId as string | null | undefined;
    if (!externalSessionId) {
      throw new GraphQLError('FORK_SOURCE_UNAVAILABLE', {
        extensions: { code: 'FORK_SOURCE_UNAVAILABLE' },
      });
    }

    const src = source as unknown as {
      _id: mongoose.Types.ObjectId;
      controllerId: mongoose.Types.ObjectId;
      controllerName: string;
      acpServerType: 'opencode';
      title?: string;
      cwd?: string;
      worktreePath?: string;
      worktreeBranch?: string;
      workingDirectoryId?: mongoose.Types.ObjectId | null;
      controllerWorkspaceId?: mongoose.Types.ObjectId | null;
      workspaceId?: mongoose.Types.ObjectId | null;
      tenantId: mongoose.Types.ObjectId;
      currentModeId?: string;
      currentModelId?: string;
      workflowInstanceId?: mongoose.Types.ObjectId;
      workflowNodeId?: string;
    };

    const sourceTitle = src.title || 'New Session';
    const title = `分叉自 ${sourceTitle}`.slice(0, SESSION_TITLE_MAX_LENGTH);

    const created = await Session.create({
      userId,
      controllerId: src.controllerId,
      controllerName: src.controllerName,
      acpServerType: src.acpServerType,
      status: 'creating',
      title,
      cwd: src.cwd,
      worktreePath: src.worktreePath,
      worktreeBranch: src.worktreeBranch,
      ...workingDirectoryFieldWriteSet(
        src.workingDirectoryId ?? src.controllerWorkspaceId ?? null,
        'controllerWorkspaceId',
      ),
      ...(src.workspaceId ? { workspaceId: src.workspaceId } : {}),
      tenantId: src.tenantId,
      ...(src.workflowInstanceId ? { workflowInstanceId: src.workflowInstanceId } : {}),
      ...(src.workflowNodeId ? { workflowNodeId: src.workflowNodeId } : {}),
      forkedFromSessionId: src._id,
      // 分叉默认不透传 systemPrompt（D8：分叉继承 Agent 侧上下文，避免双重注入）
    });

    // 继承源会话的 MCP 装配（API-SXPF1 / 实现方案 §3.2）：
    // 读取源会话 endpoint 的 mcpServerIds / customMcpServers 快照，为**新 sessionId** 重新签发
    // （token 与 sessionId 绑定，不能复用源 token）。失败删档，保持分叉零残留。
    const sourceEndpoint = (await McpSessionEndpoint.findOne({
      sessionId: String(src._id),
    })
      .sort({ updatedAt: -1 })
      .lean()) as {
      mcpServerIds?: string[];
      customMcpServers?: Array<{ id: string; name: string }>;
    } | null;
    let mcpEndpoint: { token: string; serverNames: string[] } | undefined;
    const inheritedMcpServerIds = (sourceEndpoint?.mcpServerIds ?? []).filter(
      (id): id is string => typeof id === 'string' && id.length > 0,
    );
    const inheritedCustomMcp = (sourceEndpoint?.customMcpServers ?? []).map((entry) => ({
      id: String(entry.id),
      name: String(entry.name),
    }));
    if (inheritedMcpServerIds.length > 0 || inheritedCustomMcp.length > 0) {
      try {
        mcpEndpoint = await mcpEndpointService.createEndpoint(
          created._id.toString(),
          userId,
          inheritedMcpServerIds,
          src.workflowInstanceId && src.workflowNodeId
            ? { instanceId: String(src.workflowInstanceId), nodeId: String(src.workflowNodeId) }
            : undefined,
          inheritedCustomMcp,
        );
      } catch (err) {
        await Session.deleteOne({ _id: created._id });
        throw new Error(
          `MCP endpoint 创建失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // providers/* 注入载荷：与 create 同口径（平台开关 ∧ 装配成功才 enabled；失败回退不阻断）
    let providersSync: { enabled: boolean; spec?: unknown } | undefined;
    if (config.providersSyncEnabled) {
      try {
        const spec = await gatewayProviderAssemblyService.buildSpec({
          sessionId: created._id.toString(),
          userId,
          tenantId: String(src.tenantId ?? ''),
          workspaceId: src.workspaceId ? String(src.workspaceId) : null,
        });
        providersSync = spec ? { enabled: true, spec } : { enabled: false };
      } catch (err) {
        logger.warn(
          { event: 'providers-sync-assembly-failed', sessionId: created._id.toString(), err },
          'fork providers spec assembly failed, falling back to file sync',
        );
        providersSync = { enabled: false };
      }
    }

    try {
      await publish('session:command', {
        type: 'acp:fork',
        sessionId: created._id.toString(),
        sourceSessionId: String(src._id),
        controllerId: String(src.controllerId),
        serverType: src.acpServerType,
        cwd: src.cwd,
        ...(mcpEndpoint ? { mcpEndpoint } : {}),
        ...(providersSync ? { providersSync } : {}),
        ...(src.currentModeId ? { modeId: src.currentModeId } : {}),
        ...(src.currentModelId ? { modelId: src.currentModelId } : {}),
      });
    } catch (err) {
      await mcpEndpointService.revokeEndpoint(created._id.toString()).catch(() => {});
      await Session.deleteOne({ _id: created._id });
      throw err;
    }

    logger.info(
      { event: 'fork.created', sessionId: created._id.toString(), sourceSessionId: String(src._id) },
      'session fork requested',
    );

    return this.mapSession(created.toObject());
  }

  /**
   * 跨 Harness 会话接力（Portable Handoff，#726）的新会话建档与启动。
   *
   * 单一来源：复用 `create()` 全量建档链路（MCP 解析/校验/签发、providersSync、工作区形态、
   * existingWorktreePath 归属校验、云容器状态复查、acp:start 发布），交接差异仅经内部
   * `handoff` 选项表达，避免与 create 漂移：
   * - 工作区形态保真：仅源 `worktreePath` 非空时传 `existingWorktreePath`，不写 `worktreeBranch`（D6）；
   * - 非 Worktree 源通过 `handoff.cwd` 覆盖；
   * - 不继承 workflow/workgroup 打标与源 systemPrompt；
   * - 交接包经 `acp:start.context.handoffPack` 透传，`requestId` 由调用方生成。
   */
  async createHandoff(
    userId: string,
    input: {
      controllerId: string;
      acpServerType: string;
      workspaceId: string;
      /** 非 Worktree 源的工作目录覆盖（仅 existingWorktreePath 为空时生效） */
      cwd?: string;
      existingWorktreePath?: string;
      title: string;
      handedOffFromSessionId: string;
      acpStartRequestId: string;
      handoffPack: string;
      mcpServerIds?: string[];
      customMcpServers?: CustomMcpSnapshotEntry[];
      modeId?: string;
      modelId?: string;
      resourceWorkspaceId?: string;
      additionalDirectories?: string[];
    },
  ): Promise<{ session: Record<string, unknown>; requestId: string }> {
    const session = await this.create(userId, {
      controllerId: input.controllerId,
      acpServerType: input.acpServerType,
      workspaceId: input.workspaceId,
      ...(input.existingWorktreePath ? { existingWorktreePath: input.existingWorktreePath } : {}),
      // 显式快照：不从控制器默认 MCP 重新解析（逐字继承源会话装配）
      mcpServerIds: input.mcpServerIds ?? [],
      customMcpServerIds: (input.customMcpServers ?? []).map((entry) => String(entry.id)),
      ...(input.additionalDirectories && input.additionalDirectories.length > 0
        ? { additionalDirectories: input.additionalDirectories }
        : {}),
      ...(input.modeId ? { modeId: input.modeId } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.resourceWorkspaceId ? { resourceWorkspaceId: input.resourceWorkspaceId } : {}),
      handoff: {
        handedOffFromSessionId: input.handedOffFromSessionId,
        title: input.title,
        acpStartRequestId: input.acpStartRequestId,
        handoffPack: input.handoffPack,
        ...(!input.existingWorktreePath && input.cwd ? { cwd: input.cwd } : {}),
      },
    });
    return { session, requestId: input.acpStartRequestId };
  }

  /**
   * 降级首条交接上下文消息落库（D8）：预生成 `_id` 保证消息序在输出之前；
   * **不 publish `session:message`**（controller-api 收到 input 会二次转发，造成重复 prompt）。
   * 前端进入新会话时经 GraphQL 直读。
   */
  async appendHandoffContextMessage(
    sessionId: string,
    pack: string,
    messageId: mongoose.Types.ObjectId,
  ): Promise<void> {
    await AcpMessage.create({
      _id: messageId,
      sessionId,
      direction: 'input',
      type: 'text',
      content: {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: pack },
      },
      metadata: { handoffContext: true },
      createdAt: messageId.getTimestamp(),
    });
  }

  /** 交接留痕 notice（info）：复用既有 notice 渲染与 `session:message` 推送。 */
  async appendHandoffNotice(
    sessionId: string,
    title: string,
    description: string,
  ): Promise<void> {
    const content = {
      sessionUpdate: 'notice',
      severity: 'info',
      title,
      description,
    };
    const message = await AcpMessage.create({
      sessionId,
      direction: 'output',
      type: 'notice',
      content,
      metadata: { severity: 'info' },
    });
    await publish('session:message', {
      sessionId,
      message: {
        ...this.mapMessage(message.toObject()),
        metadata: { severity: 'info' },
      },
    });
  }

  /**
   * 平台改名（即时生效）+ best-effort 回写（能力门控 `session.setTitle`）。
   * `syncedToAgent` 表示是否已下发 `acp:set-title`；下发失败不阻断平台改名。
   */
  async updateSessionTitle(
    sessionId: string,
    userId: string,
    rawTitle: string,
  ): Promise<{ session: Record<string, unknown>; syncedToAgent: boolean }> {
    const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
    if (title.length < 1 || title.length > SESSION_TITLE_MAX_LENGTH) {
      throw new GraphQLError(INVALID_TITLE_MESSAGE, {
        extensions: { code: 'BAD_USER_INPUT' },
      });
    }

    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) });
    if (!session || !isBotSessionOwnedBy(session, userId)) {
      throw new GraphQLError('Session not found');
    }

    session.title = title;
    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP' && session.workspaceId) {
      await runWithSessionStoreContext(String(session.workspaceId), async () => {
        await session.save();
      });
      return { session: this.mapSession(session.toObject()), syncedToAgent: false };
    }
    await session.save();

    let syncedToAgent = false;
    const feature = featuresFromSnapshot(session.agentCapabilities).find(
      (entry) => entry.id === 'session.setTitle',
    );
    if (feature && (feature.status === 'supported' || feature.status === 'partial')) {
      try {
        await publish('session:command', {
          type: 'acp:set-title',
          sessionId,
          controllerId: String(session.controllerId),
          title,
        });
        syncedToAgent = true;
      } catch (err) {
        logger.warn(
          { event: 'set-title.publish-failed', sessionId, titleLength: title.length, err },
          'failed to publish acp:set-title (platform title kept)',
        );
      }
    }

    return { session: this.mapSession(session.toObject()), syncedToAgent };
  }

  /** Worktree 提交人实时解析（独立会话）：失败降级 null（沿用容器级 bot），不阻断建会话。 */
  private async resolveWorktreeCommitter(
    userId: string,
  ): Promise<ResolvedWorktreeCommitter | null> {
    try {
      return await commitSettingsService.resolveWorktreeCommitter(userId);
    } catch (err) {
      logger.warn({ event: 'resolve-committer-failed', err }, 'resolve worktree committer failed');
      return null;
    }
  }

  /**
   * 同步已有 Worktree 的共同作者配置（仅 trailer，不改变作者身份）。
   *
   * 共同作者是附加信息：控制器离线 / 旧 worker 忽略 / 超时均只告警，不阻断建会话。
   * 等待 worker ack 是为了保证后续 `acp:start` 启动 Agent 前配置已落盘。
   */
  private async syncWorktreeCoAuthor(
    controllerId: string,
    worktreePath: string,
    committer: ResolvedWorktreeCommitter | null | undefined,
  ): Promise<void> {
    const coAuthor =
      committer?.coAuthorName && committer.coAuthorEmail
        ? { name: committer.coAuthorName, email: committer.coAuthorEmail }
        : undefined;
    const requestId = `wtc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    try {
      await publish('session:command', {
        type: 'git:worktree:coauthor',
        requestId,
        controllerId,
        worktreePath,
        ...(coAuthor ? { coAuthor } : {}),
      });
      // 关闭共同作者只需尽力下发清理，不必等待 ack（避免未开启成员承担额外延迟）；
      // 启用时等待 ack，确保后续 acp:start 启动 Agent 前 hook 已就绪。
      if (!coAuthor) return;
      const redis = getRedisClient();
      for (let i = 0; i < 20; i++) {
        const result = await redis.get(`git:worktree:coauthor:${requestId}`);
        if (result) {
          await redis.del(`git:worktree:coauthor:${requestId}`);
          const parsed = JSON.parse(result) as { success?: boolean };
          if (parsed.success === false) {
            logger.warn(
              { event: 'worktree-coauthor-sync-failed', worktreePath },
              'worktree co-author sync failed',
            );
          }
          return;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      logger.warn(
        { event: 'worktree-coauthor-sync-timeout', worktreePath },
        'worktree co-author sync timed out',
      );
    } catch (err) {
      logger.warn({ event: 'worktree-coauthor-sync-error', err }, 'worktree co-author sync failed');
    }
  }

  /** 云容器停止/终态：该主机下所有非 ENDED 会话批量结束（只读，消息保留）。 */
  async endByController(controllerId: string, userId: string): Promise<number> {
    const ending = await Session.find({ controllerId, ...actorFilter(userId), status: { $ne: 'ended' } })
      .select({ _id: 1, terminalTakeoverActive: 1, terminalTakeoverPtyId: 1, protocolMode: 1, activePtyId: 1 })
      .lean();
    const { terminalTakeoverService } = await import('./terminal-takeover.js');
    for (const item of ending) {
      const endedId = String((item as { _id?: unknown })._id ?? '');
      if (!endedId) continue;
      if ((item as { terminalTakeoverActive?: unknown }).terminalTakeoverActive === true) {
        await terminalTakeoverService.releaseForControllerOffline(endedId).catch(() => undefined);
      }
      if ((item as { protocolMode?: unknown }).protocolMode === 'PTY_CLI') {
        const activePtyId = (item as { activePtyId?: unknown }).activePtyId;
        if (activePtyId) {
          await publish('session:command', {
            type: 'pty:close',
            sessionId: endedId,
            controllerId,
            ptyId: String(activePtyId),
            launchMode: 'PTY_CLI',
            reason: 'controller_disconnected',
          }).catch(() => undefined);
        }
        await publish('session:command', {
          type: 'cli:stop',
          sessionId: endedId,
          ackRequired: false,
          reason: 'controller_disconnected',
        }).catch(() => undefined);
      }
    }
    const result = await Session.updateMany(
      { controllerId, ...actorFilter(userId), status: { $ne: 'ended' } },
      { $set: { status: 'ended', endedAt: new Date(), activePtyId: null, terminalTakeoverActive: false, terminalTakeoverPtyId: null, terminalTakeoverStartedAt: null, terminalTakeoverLeaseExpiresAt: null, cliAttentionActive: false, cliAttentionMessage: null } },
    );
    for (const item of ending) {
      const endedId = String((item as { _id?: unknown })._id ?? '');
      if (!endedId) continue;
      billingClient.revokeApiKeysBySession(endedId).catch((err: unknown) => {
        logger.warn({ event: 'providers-token-revoke-failed', sessionId: endedId, err }, 'revoke session api keys failed');
      });
    }
    return result.modifiedCount ?? 0;
  }

  async updateStatus(id: string, userId: string, status: string, externalSessionId?: string): Promise<boolean> {
    const updateData: Record<string, unknown> = { status };
    if (externalSessionId) {
      updateData.externalSessionId = externalSessionId;
    }
    if (status === 'ended') {
      updateData.endedAt = new Date();
    }

    const result = await Session.findOneAndUpdate(
      { _id: id, ...actorFilter(userId) },
      updateData,
      { returnDocument: 'after' },
    );

    if (result) {
      // Update Redis cache
      const redis = getRedisClient();
      await redis.set(`session:${id}:status`, status);
      if (status === 'ended') {
        await redis.del(`session:${id}:status`);
        // 工作流兜底检查（节点仍 RUNNING 且未转移时 resume 并发送兜底提示词）
        await this.sessionEndedCallback?.(id);
      }
    }

    return !!result;
  }

  async setMode(sessionId: string, userId: string, modeId: string): Promise<boolean> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) return false;
    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') return false;
    if (String((session as { protocolMode?: unknown }).protocolMode ?? 'ACP') === 'PTY_CLI') {
      throw new Error('terminal cli session does not support chat input');
    }
    if ((session as { terminalTakeoverActive?: unknown }).terminalTakeoverActive === true) {
      throw new Error('session takeover is active');
    }
    if (session.status !== 'idling') return false;

    const redis = getRedisClient();
    await publish('session:command', {
      type: 'acp:set-mode',
      sessionId,
      modeId,
    });
    // 同步更新 Session 文档缓存，保证前端查询为最新值
    await Session.updateOne({ _id: sessionId, ...actorFilter(userId) }, { currentModeId: modeId });
    return true;
  }

  async setModel(sessionId: string, userId: string, modelId: string): Promise<boolean> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) return false;
    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') return false;
    if (String((session as { protocolMode?: unknown }).protocolMode ?? 'ACP') === 'PTY_CLI') {
      throw new Error('terminal cli session does not support chat input');
    }
    if ((session as { terminalTakeoverActive?: unknown }).terminalTakeoverActive === true) {
      throw new Error('session takeover is active');
    }
    if (session.status !== 'idling') return false;

    const redis = getRedisClient();
    await publish('session:command', {
      type: 'acp:set-model',
      sessionId,
      modelId,
    });
    // 同步更新 Session 文档缓存，保证前端查询为最新值
    await Session.updateOne({ _id: sessionId, ...actorFilter(userId) }, { currentModelId: modelId });
    return true;
  }

  async setConfigOption(sessionId: string, userId: string, configId: string, value: string): Promise<boolean> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) return false;
    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') return false;
    if (String((session as { protocolMode?: unknown }).protocolMode ?? 'ACP') === 'PTY_CLI') {
      throw new Error('terminal cli session does not support chat input');
    }
    if ((session as { terminalTakeoverActive?: unknown }).terminalTakeoverActive === true) {
      throw new Error('session takeover is active');
    }
    if (session.status !== 'idling') return false;
    const configOptions = (session as Record<string, unknown>).configOptions as Array<Record<string, unknown>> | undefined;
    if (!configOptions || configOptions.length === 0) return false;

    // 类型权威裁决（D1）：boolean 配置项仅接受 true/false（大小写归一）并转布尔下发；
    // 其他类型字符串原样透传（既有行为零回归）；非法值不下发。
    const definition = configOptions.find((option) => option.id === configId);
    let commandValue: string | boolean = value;
    if (definition?.type === 'boolean') {
      const normalized = value.trim().toLowerCase();
      if (normalized !== 'true' && normalized !== 'false') {
        throw new GraphQLError(`invalid boolean value for config option '${configId}'`, {
          extensions: { code: 'BAD_USER_INPUT' },
        });
      }
      commandValue = normalized === 'true';
    }

    const redis = getRedisClient();
    await publish('session:command', {
      type: 'acp:set-config-option',
      sessionId,
      configId,
      value: commandValue,
    });
    return true;
  }

  async cancelGeneration(sessionId: string, userId: string): Promise<boolean> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) return false;

    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') {
      if (session.status === 'ended') throw new Error('session is ended');
      await hostedRunner.publishCancel(sessionId, 'user_cancel');
      return true;
    }

    if (String((session as { protocolMode?: unknown }).protocolMode ?? 'ACP') === 'PTY_CLI') {
      throw new Error('terminal cli session does not support chat input');
    }
    if ((session as { terminalTakeoverActive?: unknown }).terminalTakeoverActive === true) {
      throw new Error('session takeover is active');
    }
    // A-2：只读留档会话不得继续（cancel 亦属于 session:command 写路径）。
    await this.assertControllerWritable(session, userId);

    const redis = getRedisClient();
    await publish('session:command', {
      type: 'acp:cancel',
      sessionId,
    });
    // 停止生成联动：命令已下发后 best-effort 收敛该会话进行中的 PENDING Review；
    // 失败只告警（展示层可能短暂残留待审单），不影响停止语义。
    try {
      await sessionReviewService.cancelBySession(sessionId, 'generation_cancelled');
    } catch (err) {
      logger.warn({ err, sessionId, source: 'generation' }, 'review.cancel.failed');
    }
    return true;
  }

  private async admitSessionCommand(args: {
    fence?: SessionCommandFence;
    action: 'resume' | 'addMessage' | 'close';
    sessionId: string;
    session?: Record<string, unknown> | null;
    trustedWorkflowHook?: boolean;
  }): Promise<SessionCommandFenceDecision> {
    const { fence, action, sessionId, session, trustedWorkflowHook } = args;
    const hasWorkflowBinding =
      Boolean(session?.workflowInstanceId) && Boolean(session?.workflowNodeId);
    if (!fence && (trustedWorkflowHook || !hasWorkflowBinding || action === 'close')) {
      return { allowed: true };
    }
    const decision = await assertSessionCommandAdmitted(fence, action, {
      sessionId,
      ...(!fence && hasWorkflowBinding
        ? {
            workflowBound: {
              instanceId: session?.workflowInstanceId,
              nodeId: session?.workflowNodeId,
            },
          }
        : {}),
    });
    if (!decision.allowed) {
      logger.info(
        {
          event: 'session-command-fenced',
          action,
          sessionId,
          fenceMode: fence?.mode ?? 'workflow-bound',
          reason: decision.reason,
        },
        'session command rejected by execution fence',
      );
    }
    return decision;
  }

  private reportStaleFenceBreach(
    action: string,
    sessionId: string,
    fence: SessionCommandFence | undefined,
    decision: SessionCommandFenceDecision,
  ): void {
    const workflowInstanceId =
      fence && 'instanceId' in fence ? fence.instanceId : undefined;
    const nodeId = fence && 'nodeId' in fence ? fence.nodeId : undefined;
    const executionEpoch = fence
      ? 'executionEpoch' in fence
        ? fence.executionEpoch
        : 'expectedEpoch' in fence
          ? fence.expectedEpoch
          : decision.currentEpoch
      : decision.currentEpoch;
    const fenceMode = fence?.mode ?? 'workflow-bound';
    const err = Object.assign(
      new Error('session command rejected by execution fence after admission'),
      {
        name: 'SessionCommandFenceBreachError',
        reason: decision.reason,
        fenceMode,
        action,
        sessionId,
        workflowInstanceId,
        nodeId,
        executionEpoch,
      },
    );
    logger.error(
      {
        event: 'stale-session-command-rejected-fence-broken',
        action,
        stage: action,
        workflowInstanceId,
        nodeId,
        sessionId,
        executionEpoch,
        fenceMode,
        reason: decision.reason,
        err,
      },
      'fenced session command admitted then became stale before dispatch',
    );
  }

  async resume(
    id: string,
    userId: string,
    initial?: { modeId?: string; modelId?: string },
    additionalDirectories?: string[],
    options?: { fence?: SessionCommandFence },
  ): Promise<SessionCommandFenceResult> {
    return this.sessionCommandMutex.runExclusive(id, () =>
      this.resumeLocked(id, userId, initial, additionalDirectories, options?.fence),
    );
  }

  /** 内部入口（轨道 A）：接管结束恢复 ACP，允许从 idling 发起 acp:resume；公开 resumeSession 守卫不变。 */
  async resumeForTakeover(sessionId: string): Promise<{ success: boolean; status: string; error?: string }> {
    const row = (await Session.findById(sessionId).select('userId').lean()) as { userId?: unknown } | null;
    if (!row?.userId) return { success: false, status: 'ended', error: 'Session not found' };
    return this.sessionCommandMutex.runExclusive(sessionId, () =>
      this.resumeLocked(sessionId, String(row.userId), undefined, undefined, undefined, true),
    );
  }

  /**
   * resume 主体（在 `sessionCommandMutex` 内执行，按 sessionId 串行）。
   *
   * 幂等门槛：`acp:resume` 下发后、controller 回写 `session:status` 前，DB 状态仍是
   * `ended`；此窗口内的重复/并发 resume 不再二次下发（返回同一受理结果）。
   * 门槛由任意 `session:status` 事件解除（见 `notifySessionStatus`），并有 TTL 兜底。
   */
  private async resumeLocked(
    id: string,
    userId: string,
    initial?: { modeId?: string; modelId?: string },
    additionalDirectories?: string[],
    fence?: SessionCommandFence,
    allowIdling = false,
  ): Promise<SessionCommandFenceResult> {
    const gateExpiry = this.resumingSessions.get(id);
    // 已在途：幂等受理，不重复下发 acp:resume / 不重复 reissue endpoint
    const resumeInFlight = gateExpiry !== undefined && gateExpiry > Date.now();
    if (gateExpiry !== undefined && !resumeInFlight) this.resumingSessions.delete(id);

    const session = await Session.findOne({ _id: id, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) {
      return { success: false, status: 'ended', error: 'Session not found' };
    }
    const sessionRecord = session as unknown as Record<string, unknown>;
    // 准入先于 clearControlledStop/状态门槛/幂等门槛/任何 publish
    const admission = await this.admitSessionCommand({
      fence,
      action: 'resume',
      sessionId: id,
      session: sessionRecord,
    });
    if (!admission.allowed) {
      return {
        success: false,
        status: session.status ?? 'ended',
        error: 'session is ended',
        ...(fence ? { fenced: true } : {}),
      };
    }
    if (fence?.mode === 'active-retry' && this.isControlledStop(id)) {
      logger.info(
        { event: 'session-command-fenced', action: 'resume', sessionId: id, fenceMode: fence.mode, reason: 'controlled_stop' },
        'session command rejected: session under controlled stop',
      );
      return {
        success: false,
        status: session.status ?? 'ended',
        error: 'session is ended',
        fenced: true,
      };
    }
    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP' || !session.controllerId) {
      return { success: false, status: session.status, error: 'session is ended' };
    }
    // ended/disconnected 均可恢复（disconnected 为 Controller 临时断连，重连后可 resume）；
    // 轨道 A 接管结束内部入口额外允许 idling（TUI 挂起期间会话状态保持 idling）。
    const canResume =
      session.status === 'ended' ||
      session.status === 'disconnected' ||
      (allowIdling && session.status === 'idling');
    if (!canResume) {
      if (resumeInFlight) this.resumingSessions.delete(id);
      return { success: false, status: session.status, error: 'Session is not ended' };
    }

    // 统一只读判定（F6：删除 resume 内重复的云容器判定，收敛为与写路径同一判定函数）：
    // 控制器缺失 / 工作区缺失 / 云容器终态三场景一律只读，拒绝文案统一 `session is ended`。
    // 成员失效（WORKGROUP_MEMBER_FAILED）是唯一例外：仅 resume 放行，send/cancel 仍拒（D4）。
    const readOnlyReason = await this.resolveReadOnlyReason(
      { ...session, sessionId: session._id },
      userId,
    );
    if (readOnlyReason && readOnlyReason !== 'WORKGROUP_MEMBER_FAILED') {
      return { success: false, status: 'ended', error: 'session is ended' };
    }

    // 轨道 B：PTY_CLI 恢复走 cli:start，不重签 MCP/acp:resume
    if (String((session as { protocolMode?: unknown }).protocolMode ?? 'ACP') === 'PTY_CLI') {
      if (resumeInFlight) {
        return { success: true, status: 'connecting' };
      }
      const harnessDefinition = await getHarnessRuntimeDefinition(
        String(session.acpServerType ?? ''),
        session.tenantId ? String(session.tenantId) : null,
      );
      if (!harnessDefinition || harnessDefinition.protocolMode !== 'PTY_CLI') {
        return { success: false, status: 'ended', error: 'unsupported harness type' };
      }
      const cwd = String((session as { worktreePath?: unknown }).worktreePath || session.cwd || '');
      let command: string[];
      try {
        command = renderPtyCliArgv(harnessDefinition.ptyCliCommand, { cwd });
      } catch {
        return { success: false, status: 'ended', error: 'pty cli command is invalid' };
      }
      const cleared = await Session.findOneAndUpdate(
        {
          _id: id,
          protocolMode: 'PTY_CLI',
          status: { $in: ['ended', 'disconnected'] },
        },
        {
          $set: {
            status: 'connecting',
            activePtyId: null,
            cliAttentionActive: false,
            cliAttentionMessage: null,
            cliAttentionSeq: 0,
            endedAt: null,
          },
        },
        { new: true },
      );
      if (!cleared) return { success: false, status: session.status, error: 'Session is not ended' };
      this.clearControlledStop(id);
      const scopeDispatch = await prepareSessionScopeDispatch({
        _id: session._id,
        controllerId: session.controllerId,
        resourceScopeId: (session as unknown as { resourceScopeId?: unknown }).resourceScopeId,
      });
      this.resumingSessions.set(id, Date.now() + RESUME_GATE_TTL_MS);
      try {
        await publish('session:command', {
          type: 'cli:start',
          requestId: `cli_resume_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          sessionId: id,
          controllerId: String(session.controllerId),
          cwd,
          command,
          hookEnvName: harnessDefinition.hookEnvName,
          cols: 120,
          rows: 30,
          ...(scopeDispatch.resourceScopeId
            ? { resourceScopeId: scopeDispatch.resourceScopeId }
            : {}),
        });
      } catch (err) {
        this.resumingSessions.delete(id);
        await Session.updateOne(
          { _id: id, status: 'connecting' },
          { $set: { status: 'ended', endedAt: new Date(), activePtyId: null } },
        ).catch(() => undefined);
        throw err;
      }
      logger.info(
        { event: 'session-pty-cli-resume-accepted', sessionId: id },
        'pty cli session resume command accepted',
      );
      return { success: true, status: 'connecting' };
    }

    // 只读校验通过后才进入幂等门槛（并发重复调用不重复下发）
    if (resumeInFlight) {
      return { success: true, status: 'connecting' };
    }
    // 显式 resume 恢复会话：清除受控关闭抑制，保证后续真实异常中断仍能正常识别
    this.clearControlledStop(id);

    // Re-issue a fresh MCP endpoint (do not reuse the revoked token)
    let mcpEndpoint: { token: string; serverNames: string[] } | undefined;
    try {
      const reissued = await mcpEndpointService.reissueEndpoint(id, userId);
      if (reissued) mcpEndpoint = reissued;
    } catch (err) {
      logger.error({ event: 'reissue-endpoint-failed', err }, 'failed to reissue MCP endpoint on resume');
    }

    // providers/* 注入载荷（恢复会话重签 Token 并重新注入）
    let providersSync: { enabled: boolean; spec?: unknown } | undefined;
    if (config.providersSyncEnabled) {
      try {
        const spec = await gatewayProviderAssemblyService.buildSpec({
          sessionId: id,
          userId,
          tenantId: String((session as unknown as { tenantId?: unknown }).tenantId ?? ''),
          workspaceId: (session as unknown as { workspaceId?: unknown }).workspaceId
            ? String((session as unknown as { workspaceId?: unknown }).workspaceId)
            : null,
        });
        providersSync = spec ? { enabled: true, spec } : { enabled: false };
      } catch (err) {
        logger.warn({ event: 'providers-sync-assembly-failed', sessionId: id, err }, 'providers spec assembly failed on resume');
        providersSync = { enabled: false };
      }
    }

    const scopeDispatch = await prepareSessionScopeDispatch({
      _id: session._id,
      controllerId: session.controllerId,
      resourceScopeId: (session as unknown as { resourceScopeId?: unknown }).resourceScopeId,
    });

    // 占位先于 publish：并发调用在锁内看到门槛后直接幂等返回
    this.resumingSessions.set(id, Date.now() + RESUME_GATE_TTL_MS);
    const finalAdmission = await this.admitSessionCommand({
      fence,
      action: 'resume',
      sessionId: id,
      session: sessionRecord,
    });
    if (!finalAdmission.allowed) {
      this.resumingSessions.delete(id);
      this.reportStaleFenceBreach('resume', id, fence, finalAdmission);
      return { success: false, status: 'ended', error: 'session is ended', fenced: true };
    }
    if (fence?.mode === 'active-retry' && this.isControlledStop(id)) {
      this.resumingSessions.delete(id);
      this.reportStaleFenceBreach('resume', id, fence, { allowed: false, reason: 'controlled_stop' });
      return { success: false, status: 'ended', error: 'session is ended', fenced: true };
    }
    try {
      await publish('session:command', {
        type: 'acp:resume',
        sessionId: id,
        controllerId: session.controllerId.toString(),
        externalSessionId: session.externalSessionId || '',
        cwd: session.cwd || '',
        mcpEndpoint,
        ...(scopeDispatch.resourceScopeId
          ? { resourceScopeId: scopeDispatch.resourceScopeId }
          : {}),
        ...(providersSync ? { providersSync } : {}),
        // 初始 mode/model 带内下发（bridge 在首条 prompt 前应用）；
        // setMode/setModel 的 idling 守卫在 resume 阶段恒丢弃，不能作为应用通道
        ...(initial?.modeId ? { modeId: initial.modeId } : {}),
        ...(initial?.modelId ? { modelId: initial.modelId } : {}),
        // 附加工作目录：Agent 明确不支持时不下发（优雅降级）；未知（旧快照）时透传由 bridge 裁决
        ...(additionalDirectories && additionalDirectories.length > 0
          && (session as { supportsAdditionalDirectories?: boolean }).supportsAdditionalDirectories !== false
          ? { additionalDirectories }
          : {}),
      });
    } catch (err) {
      // 下发失败：释放门槛，允许立即重试
      this.resumingSessions.delete(id);
      throw err;
    }
    logger.info(
      { event: 'session-resume-accepted', sessionId: id },
      'session resume command accepted',
    );
    return { success: true, status: 'connecting' };
  }

  private async waitForCliStoppedAck(sessionId: string, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const row = (await Session.findById(sessionId).select('status').lean()) as
        | { status?: string }
        | null;
      if (!row || row.status === 'ended') return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    logger.warn({ event: 'cli-stop-ack-timeout', sessionId, timeoutMs }, 'cli stop ack timeout, proceeding cleanup');
  }

  /**
   * 关闭会话。
   *
   * `suppressFallback`：主动/受控关闭（工作流节点完成、重启、复工替换会话）时置 true，
   * 跳过 `sessionEndedCallback`，避免在引擎转移尚未落库时把「人为关闭」误判为会话意外终止，
   * 也避免在同一实例锁内同步嵌套 `workflowEngine.transition`（N-1）。
   *
   * `waitForStopAck`：置 true 时在活跃会话上等待控制器停止回执（`acp:stop:ack:*`），
   * 供「先停后删」等需要严格顺序的调用方使用；回执超时仅告警、不阻断后续清理。
   */
  async close(
    id: string,
    userId: string,
    opts?: {
      suppressFallback?: boolean;
      reason?: string;
      waitForStopAck?: boolean;
      markControlledStop?: boolean;
      fence?: SessionCommandFence;
    },
  ): Promise<boolean> {
    const outcome = await this.sessionCommandMutex.runExclusive(id, () =>
      this.closeLocked(id, userId, opts),
    );
    // 会话结束回调会进入工作流编排器并等待 nodeSessionGate；必须在释放 sessionCommandMutex 后执行，
    // 否则与自动重试管线（nodeSessionGate → sessionCommandMutex）形成锁序环死锁。
    if (outcome.closed && outcome.shouldInvokeEndedCallback) {
      await this.sessionEndedCallback?.(id);
    }
    return outcome.closed;
  }

  private async closeLocked(
    id: string,
    userId: string,
    opts?: {
      suppressFallback?: boolean;
      reason?: string;
      waitForStopAck?: boolean;
      markControlledStop?: boolean;
      fence?: SessionCommandFence;
    },
  ): Promise<{ closed: boolean; shouldInvokeEndedCallback: boolean }> {
    const session = await Session.findOne({ _id: id, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) {
      return { closed: false, shouldInvokeEndedCallback: false };
    }
    const admission = await this.admitSessionCommand({
      fence: opts?.fence,
      action: 'close',
      sessionId: id,
      session: session as unknown as Record<string, unknown>,
    });
    if (!admission.allowed) {
      throw new SessionCommandFencedError(
        admission.reason ?? 'session_changed',
        opts?.fence?.mode ?? 'workflow-bound',
      );
    }
    const shouldMarkControlledStop =
      opts?.markControlledStop === true ||
      (opts?.reason !== undefined && CONTROLLED_STOP_CLOSE_REASONS.has(opts.reason));

    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') {
      const wsId = session.workspaceId ? String(session.workspaceId) : '';
      const doClose = async () =>
        await Session.findOneAndUpdate(
          { _id: id, ...actorFilter(userId) },
          { status: 'ended', endedAt: new Date() },
        );
      const updated = wsId ? await runWithSessionStoreContext(wsId, doClose) : await doClose();
      if (updated) {
        this.resumingSessions.delete(id);
        if (shouldMarkControlledStop) {
          this.markControlledStop(id);
          cancelSessionIdleWaiters({ sessionId: id });
        }
        await hostedRunner.publishCancel(id, 'session_closed');
        billingClient.revokeApiKeysBySession(id).catch((err: unknown) => {
          logger.warn({ event: 'providers-token-revoke-failed', sessionId: id, err }, 'revoke session api keys failed');
        });
        await publish('session:status', { sessionId: id, status: 'ended' }).catch(() => undefined);
      }
      return { closed: Boolean(updated), shouldInvokeEndedCallback: false };
    }

    const wasActive =
      session?.status === 'creating' ||
      session?.status === 'connecting' ||
      session?.status === 'running' ||
      session?.status === 'idling';
    if ((session as { terminalTakeoverActive?: unknown })?.terminalTakeoverActive === true) {
      const { terminalTakeoverService } = await import('./terminal-takeover.js');
      await terminalTakeoverService.releaseForSessionEnd(id, 'session_ended').catch(() => undefined);
    }
    if ((session as { protocolMode?: unknown })?.protocolMode === 'PTY_CLI') {
      await publish('session:command', {
        type: 'cli:stop',
        sessionId: id,
        ackRequired: true,
        reason: opts?.reason ?? 'session_ended',
      }).catch(() => undefined);
      await this.waitForCliStoppedAck(id);
      const { todoService } = await import('./todo-service.js');
      await todoService.resolveCliAttentionTodos({ sessionId: id }).catch(() => undefined);
    }
    const isPtyCli = (session as { protocolMode?: unknown })?.protocolMode === 'PTY_CLI';
    const result = await Session.findOneAndUpdate(
      { _id: id, ...actorFilter(userId) },
      isPtyCli
        ? {
            status: 'ended',
            endedAt: new Date(),
            activePtyId: null,
            cliAttentionActive: false,
            cliAttentionMessage: null,
          }
        : { status: 'ended', endedAt: new Date() },
    );
    if (result) {
      const redis = getRedisClient();
      await redis.del(`session:${id}:status`);
      this.resumingSessions.delete(id);
      if (shouldMarkControlledStop) {
        this.markControlledStop(id);
        cancelSessionIdleWaiters({ sessionId: id });
      }
      // 工作流节点会话：MCP endpoint 有效性跟随工作流实例（不因会话关闭而失效）；
      // 普通会话：关闭即撤销 endpoint（token 立即失效）
      if (!session?.workflowInstanceId) {
        await mcpEndpointService.revokeEndpoint(id);
      }
      // 会话终态：立即吊销会话级网关代理 Token（fire-and-forget + err 日志）
      billingClient.revokeApiKeysBySession(id).catch((err: unknown) => {
        logger.warn({ event: 'providers-token-revoke-failed', sessionId: id, err }, 'revoke session api keys failed');
      });
      // 会话关闭：best-effort 清理控制器侧私有引用（保留撤销窗口内 pre-revert）
      if (session) this.pruneSessionCheckpoints(session, 50);
      // 需要「先停后删」顺序保证时（如销毁成员 Worktree）：先丢弃陈旧 ack，
      // 再发 acp:stop 并等待控制器回执，确保删除命令不会抢在会话停止之前到达。
      if (opts?.waitForStopAck && wasActive) {
        await redis.del(`acp:stop:ack:${id}`);
      }
      // Notify controller-api to stop ACP session（PTY_CLI 已发 cli:stop）
      if ((session as { protocolMode?: unknown })?.protocolMode !== 'PTY_CLI') {
        await publish('session:command', {
          type: 'acp:stop',
          sessionId: id,
          reason: opts?.reason ?? 'user_close',
        });
      }
      if (opts?.waitForStopAck && wasActive) {
        const acked = await this.waitForStopAck(redis, id);
        if (!acked) {
          logger.warn(
            { event: 'stop-ack-timeout', sessionId: id, reason: opts?.reason },
            'ACP stop ack timeout, proceeding with cleanup',
          );
        }
      }
      // 工作流兜底检查标记：受控关闭（节点完成/重启/复工）不触发；
      // 实际回调在 close() 释放 sessionCommandMutex 后执行（保持 nodeSessionGate → sessionCommandMutex 锁序）
      return { closed: true, shouldInvokeEndedCallback: !opts?.suppressFallback };
    }
    return { closed: false, shouldInvokeEndedCallback: false };
  }

  /**
   * 受控内部清理入口（后台资源进程域释放/子组收敛专用）：
   * 显式按 `{ _id, resourceScopeId, tenantId, workspaceId }` 过滤，不依赖 actorFilter/ALS/
   * 成员在职态；执行与 close 等价的副作用（撤销 endpoint / revokeApiKeys / pruneCheckpoints /
   * acp:stop），不触发节点中断重试兜底（不调用 sessionEndedCallback）。
   */
  async closeByResourceScope(
    sessionDoc: Record<string, unknown>,
    opts: {
      tenantId: string;
      workspaceId: string | null;
      reason: string;
      waitForStopAck?: boolean;
    },
  ): Promise<boolean> {
    const id = String(sessionDoc._id ?? '');
    if (!id) return false;
    return this.sessionCommandMutex.runExclusive(id, () =>
      this.closeByResourceScopeLocked(sessionDoc, opts),
    );
  }

  private async closeByResourceScopeLocked(
    sessionDoc: Record<string, unknown>,
    opts: {
      tenantId: string;
      workspaceId: string | null;
      reason: string;
      waitForStopAck?: boolean;
    },
  ): Promise<boolean> {
    const id = String(sessionDoc._id ?? '');
    const scopeId = sessionDoc.resourceScopeId;
    if (!id || !scopeId) return false;
    const wasActive = ['creating', 'connecting', 'running', 'idling'].includes(
      String(sessionDoc.status ?? ''),
    );
    const filter: Record<string, unknown> = {
      _id: id,
      resourceScopeId: scopeId,
      tenantId: opts.tenantId,
      workspaceId: opts.workspaceId ?? null,
    };
    // 先登记受控关闭抑制：覆盖后续 controller-api 两次 `session:status ended`
    this.markControlledStop(id);
    const redis = getRedisClient();
    const preCleanup = (await Session.findOne(filter).lean()) as Record<string, unknown> | null;
    if (preCleanup?.terminalTakeoverActive === true) {
      const { terminalTakeoverService } = await import('./terminal-takeover.js');
      await terminalTakeoverService.releaseForSessionEnd(id, opts.reason).catch(() => undefined);
    }
    const isPtyCli = preCleanup?.protocolMode === 'PTY_CLI';
    if (isPtyCli) {
      await publish('session:command', { type: 'cli:stop', sessionId: id, ackRequired: true, reason: opts.reason }).catch(() => undefined);
      await this.waitForCliStoppedAck(id);
      const { todoService } = await import('./todo-service.js');
      await todoService.resolveCliAttentionTodos({ sessionId: id }).catch(() => undefined);
    }
    const updated = await Session.findOneAndUpdate(
      filter,
      { $set: { status: 'ended', endedAt: new Date(), activePtyId: null, terminalTakeoverActive: false, terminalTakeoverPtyId: null, cliAttentionActive: false, cliAttentionMessage: null } },
      { returnDocument: 'after' },
    );
    if (!updated) {
      return false;
    }
    this.resumingSessions.delete(id);
    cancelSessionIdleWaiters({ sessionId: id });
    await redis.del(`session:${id}:status`);
    if (!sessionDoc.workflowInstanceId) {
      await mcpEndpointService.revokeEndpoint(id).catch((err: unknown) => {
        logger.warn({ event: 'scope-close-revoke-endpoint-failed', sessionId: id, err }, 'revoke endpoint failed');
      });
    }
    billingClient.revokeApiKeysBySession(id).catch((err: unknown) => {
      logger.warn({ event: 'providers-token-revoke-failed', sessionId: id, err }, 'revoke session api keys failed');
    });
    this.pruneSessionCheckpoints(updated as unknown as Record<string, unknown>, 50);
    if (opts.waitForStopAck && wasActive) {
      // 丢弃陈旧回执，确保等待的是本次 acp:stop 的 ack（平台收尾严格先于 scope:release）
      await redis.del(`acp:stop:ack:${id}`);
    }
    if (!isPtyCli) {
      await publish('session:command', {
        type: 'acp:stop',
        sessionId: id,
        reason: opts.reason,
      });
    }
    if (!isPtyCli && opts.waitForStopAck && wasActive) {
      const acked = await this.waitForStopAck(redis, id);
      if (!acked) {
        logger.warn(
          { event: 'stop-ack-timeout', sessionId: id, reason: opts.reason },
          'ACP stop ack timeout, proceeding with scope cleanup',
        );
      }
    }
    return true;
  }

  /**
   * 匹配工作区下的普通会话——`archiveByWorkspace` 与 resolver 的 `workspaceArchiveImpact`
   * **共用同一匹配函数**，保证删除确认提示数量 = 实际归档数量。口径：
   * 1. 精确：`{ controllerId, controllerWorkspaceId }`（新数据主口径）；
   * 2. 回退（`controllerWorkspaceId == null` 的旧数据）：根目录会话按 `cwd` 等值/前缀匹配，
   *    worktree 会话按 worktree scope 前缀匹配（复用 worktree-utils，含 homeDir 缺失退化规则，F13）；
   * 3. 两类均排除工作流节点会话（`workflowInstanceId != null`，D2）。
   */
  async matchWorkspaceSessions(
    workspace: WorkspaceMatchTarget,
    userId: string,
  ): Promise<Record<string, unknown>[]> {
    const workspaceId = workspace._id ?? workspace.id;
    const baseFilter: Record<string, unknown> = {
      controllerId: workspace.controllerId,
      workflowInstanceId: null,
      workgroupInstanceId: null,
      ...actorFilter(userId),
    };
    const exact: Record<string, unknown>[] = workspaceId
      ? await Session.find({
          ...baseFilter,
          ...workingDirectoryFieldFilter(workspaceId, 'controllerWorkspaceId'),
        }).lean()
      : [];
    const wsPath = workspace.path == null ? null : String(workspace.path);
    const legacy: Record<string, unknown>[] = wsPath
      ? await Session.find({
          ...baseFilter,
          ...workingDirectoryBothMissingFilter('controllerWorkspaceId'),
        }).lean()
      : [];
    if (legacy.length === 0) return exact;

    const controller = (await Controller.findOne({
      _id: workspace.controllerId,
      ...actorFilter(userId),
    }).lean()) as {
      worktreeDir?: string | null;
      homeDir?: string | null;
      platform?: string | null;
    } | null;
    const platform = controller?.platform ?? null;
    const homeDir = controller?.homeDir ?? null;
    const effectiveDir = resolveEffectiveWorktreeDir(controller);
    // 旧控制器未上报 homeDir 且生效目录含 `~`：无法可靠展开 → scope 退化为 null
    // （不按 scope 归组），与 `worktreeService.list` 的退化规则同源（F13/D8）
    const scopePrefix =
      (effectiveDir.startsWith('~/') || effectiveDir === '~') && !homeDir
        ? null
        : normalizeForCompare(
            worktreeScopePrefix(effectiveDir, String(workspace.name ?? ''), homeDir),
            platform,
          );
    const normalizedWsPath = normalizeForCompare(wsPath!, platform);
    const matched = legacy.filter((doc) => {
      const worktreePath = doc.worktreePath as string | null | undefined;
      if (worktreePath != null) {
        if (!scopePrefix) return false;
        return normalizeForCompare(worktreePath, platform).startsWith(scopePrefix);
      }
      const cwd = doc.cwd as string | null | undefined;
      if (!cwd) return false;
      const normalizedCwd = normalizeForCompare(cwd, platform);
      return (
        normalizedCwd === normalizedWsPath || normalizedCwd.startsWith(`${normalizedWsPath}/`)
      );
    });
    return [...exact, ...matched];
  }

  /**
   * 删除/清空工作区连带归档（D7「先结束后归档」）：
   * 1. 匹配其下普通会话（共用 `matchWorkspaceSessions`）；
   * 2. 非 ended 会话逐个 `close(suppressFallback, reason='workspace_deleted')`——
   *    单会话 close 失败仅记日志不阻断（对齐 `deleteInstance` 口径）；
   * 3. `updateMany({_id:{$in}, archivedAt:null})` 幂等归档，返回本次实际归档数量。
   * 第 3 步失败会抛错：调用方必须中止工作区删除，避免「工作区没了、会话未归档」中间态。
   */
  async archiveByWorkingDirectory(userId: string, workspace: WorkspaceMatchTarget): Promise<number> {
    const matched = await this.matchWorkspaceSessions(workspace, userId);
    if (matched.length === 0) return 0;

    for (const doc of matched) {
      if (doc.status === 'ended') continue;
      try {
        await this.close(String(doc._id), userId, {
          suppressFallback: true,
          reason: 'workspace_deleted',
        });
      } catch (err) {
        logger.error(
          { event: 'close-session-before-archive-failed', sessionId: String(doc._id), err },
          'close session before workspace archive failed',
        );
      }
    }

    const result = await Session.updateMany(
      { _id: { $in: matched.map((doc) => doc._id) }, archivedAt: null, ...actorFilter(userId) },
      { $set: { archivedAt: new Date() } },
    );
    return result.modifiedCount ?? 0;
  }

  /** @deprecated 兼容别名：请使用 archiveByWorkingDirectory */
  async archiveByWorkspace(userId: string, workspace: WorkspaceMatchTarget): Promise<number> {
    return this.archiveByWorkingDirectory(userId, workspace);
  }

  async delete(id: string, userId: string, opts?: { skipAckWait?: boolean }): Promise<boolean> {
    const redis = getRedisClient();
    const session = await Session.findOne({ _id: id, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) return false;

    billingClient.revokeApiKeysBySession(id).catch((err: unknown) => {
      logger.warn({ event: 'providers-token-revoke-failed', sessionId: id, err }, 'revoke session api keys failed');
    });

    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') {
      await hostedRunner.publishCancel(id, 'session_deleted');
      const wsId = session.workspaceId ? String(session.workspaceId) : '';
      const doDelete = async () => {
        await Promise.allSettled([
          (async () => { await AcpMessage.deleteMany({ sessionId: id }); })(),
          (async () => { await SessionQueuedPrompt.deleteMany({ sessionId: id }); })(),
          (async () => { await SessionInteraction.deleteMany({ sessionId: id }); })(),
          sessionReviewService.cancelBySession(id, 'session_closed').catch(() => undefined),
        ]);
        await Session.deleteOne({ _id: id, ...actorFilter(userId) });
      };
      if (wsId) {
        await runWithSessionStoreContext(wsId, doDelete);
      } else {
        await doDelete();
      }
      await publish('session:status', { sessionId: id, status: 'removed' }).catch(() => undefined);
      return true;
    }

    if ((session as { terminalTakeoverActive?: unknown }).terminalTakeoverActive === true) {
      const { terminalTakeoverService } = await import('./terminal-takeover.js');
      await terminalTakeoverService.releaseForDelete(id).catch(() => undefined);
    }
    if ((session as { protocolMode?: unknown }).protocolMode === 'PTY_CLI') {
      await publish('session:command', {
        type: 'cli:stop',
        sessionId: id,
        ackRequired: true,
        reason: 'user_delete',
      }).catch(() => undefined);
      await this.waitForCliStoppedAck(id);
      const { todoService } = await import('./todo-service.js');
      await todoService.resolveCliAttentionTodos({ sessionId: id }).catch(() => undefined);
    }
    // Stop ACP session first, then do worktree cleanup.
    // creating/connecting sessions also get acp:stop: the controller may be
    // about to spawn the ACP process, and skipping stop would orphan it.
    const needsStop =
      (session as { protocolMode?: unknown }).protocolMode !== 'PTY_CLI' &&
      ['creating', 'connecting', 'running', 'idling'].includes(session.status);
    if (needsStop) {
      // Drop any stale ack (e.g. written by a user_close acp:stopped) so
      // waitForStopAck only consumes an ack produced after this stop request.
      await redis.del(`acp:stop:ack:${id}`);
      await publish('session:command', {
        type: 'acp:stop',
        sessionId: id,
        reason: 'user_delete',
      });
      if (!opts?.skipAckWait) {
        const stopAckReceived = await this.waitForStopAck(redis, id);
        if (!stopAckReceived) {
          logger.warn({ event: 'stop-ack-timeout', sessionId: id }, 'ACP stop ack timeout, proceeding with cleanup');
        }
      }
    }

    // Worktree cleanup if applicable
    if ((session as any).worktreePath && (session as any).worktreeBranch && session.controllerId) {
      const ctrlId = session.controllerId.toString();
      const sessionWorkspaceId = (session as any).workingDirectoryId ?? (session as any).controllerWorkspaceId;
      const workspace = sessionWorkspaceId
        ? (((await WorkingDirectory.findOne({
            _id: sessionWorkspaceId,
            controllerId: session.controllerId,
          }).lean()) ?? (await legacyFindOneWorkingDirectory({
            _id: sessionWorkspaceId,
            controllerId: session.controllerId,
          }))) as { path?: string } | null)
        : (((await WorkingDirectory.findOne({
            controllerId: session.controllerId,
            ...actorFilter(userId),
          }).lean()) ?? null) as { path?: string } | null);
      const repoPath = workspace?.path || session.cwd || '';

      // 1. git:status — detect if clean
      const statusReqId = `gs_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await publish('session:command', {
        type: 'git:status',
        requestId: statusReqId,
        controllerId: ctrlId,
        path: (session as any).worktreePath,
      });

      let isClean = false;
      for (let i = 0; i < 30; i++) {
        const result = await redis.get(`git:status:${statusReqId}`);
        if (result) {
          const parsed = JSON.parse(result);
          isClean = parsed.isClean === true;
          await redis.del(`git:status:${statusReqId}`);
          break;
        }
        await new Promise(r => setTimeout(r, 1000));
      }

      // 2. non-clean → git:commit
      if (!isClean) {
        const commitReqId = `gc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        await publish('session:command', {
          type: 'git:commit',
          requestId: commitReqId,
          controllerId: ctrlId,
          path: (session as any).worktreePath,
          message: 'chore: workspace cleanup code stash',
        });
        for (let i = 0; i < 30; i++) {
          const result = await redis.get(`git:commit:${commitReqId}`);
          if (result) {
            await redis.del(`git:commit:${commitReqId}`);
            break;
          }
          await new Promise(r => setTimeout(r, 1000));
        }
      }

      // 3. git:worktree:remove
      const rmReqId = `wr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await publish('session:command', {
        type: 'git:worktree:remove',
        requestId: rmReqId,
        controllerId: ctrlId,
        repoPath,
        worktreePath: (session as any).worktreePath,
      });

      for (let i = 0; i < 30; i++) {
        const result = await redis.get(`git:worktree:remove:${rmReqId}`);
        if (result) {
          const parsed = JSON.parse(result);
          await redis.del(`git:worktree:remove:${rmReqId}`);
          if (!parsed.success && !(parsed.error?.includes('is not a working tree'))) {
            throw new Error(`WORKTREE_REMOVE_FAILED: ${parsed.error}`);
          }
          break;
        }
        await new Promise(r => setTimeout(r, 1000));
      }
    }

    // Revoke MCP endpoint
    await mcpEndpointService.revokeEndpoint(id);

    // Delete from DB
    const result = await Session.findOneAndDelete({ _id: id, ...actorFilter(userId) });
    if (result) {
      await AcpMessage.deleteMany({ sessionId: id });
      await SubagentNode.deleteMany({ sessionId: id });
      await SessionPlan.deleteMany({ sessionId: id });
      await SessionInteraction.deleteMany({ sessionId: id });
      await SessionTerminal.deleteMany({ sessionId: id });
      await SessionQueuedPrompt.deleteMany({ sessionId: id });
      await SessionCheckpoint.deleteMany({ sessionId: id });
      // 控制器侧私有引用异步清理（keep=0），不阻塞删除响应
      const checkpointPath = String((session as Record<string, unknown>).worktreePath ?? session.cwd ?? '');
      if (checkpointPath && session.controllerId) {
        void publish('session:command', {
          type: 'git:checkpoint:prune',
          requestId: `ckprune_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          controllerId: session.controllerId.toString(),
          sessionId: id,
          path: checkpointPath,
          keep: 0,
        });
      }
      await redis.del(`session:${id}:status`);
      return true;
    }
    return false;
  }

  /** 会话关闭/归档 best-effort 清理控制器侧快照 ref（保留最近 keep 个与撤销窗口内 pre-revert）。 */
  private pruneSessionCheckpoints(session: Record<string, unknown>, keep: number): void {
    const path = String(session.worktreePath ?? session.cwd ?? '');
    const controllerId = session.controllerId ? String(session.controllerId) : '';
    if (!path || !controllerId) return;
    void (async () => {
      const preserve = (await SessionCheckpoint.find({
        sessionId: session._id,
        isPreRevert: true,
        undoneAt: null,
      } as never)
        .sort({ turnSeq: -1 })
        .limit(1)
        .lean()
        .catch(() => [])) as Array<Record<string, unknown>>;
      const preserveTurnSeqs = preserve.map((row) => Number(row.turnSeq)).filter(Number.isFinite);
      await publish('session:command', {
        type: 'git:checkpoint:prune',
        requestId: `ckprune_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        controllerId,
        sessionId: String(session._id),
        path,
        keep,
        ...(preserveTurnSeqs.length > 0 ? { preserveTurnSeqs } : {}),
      });
    })().catch((err: unknown) => {
      logger.warn({ err, sessionId: String(session._id) }, 'checkpoint prune publish failed');
    });
  }

  private async waitForStopAck(redis: ReturnType<typeof getRedisClient>, sessionId: string): Promise<boolean> {
    const key = `acp:stop:ack:${sessionId}`;
    const deadline = Date.now() + ACP_STOP_ACK_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (await redis.get(key)) {
        await redis.del(key);
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  }

  async getSessionTerminals(sessionId: string, userId: string): Promise<Record<string, unknown>[]> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) {
      throw new Error('Session not found');
    }
    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') {
      return [];
    }
    const terminals = await SessionTerminal.find({ sessionId })
      .sort({ createdAt: 1 })
      .lean();
    return terminals.map((terminal) => this.mapTerminal(terminal as unknown as Record<string, unknown>));
  }

  /**
   * 中止指定终端进程（terminal/cancel）：归属 + 写权限 + 预检 → session:command
   * → 轮询 Redis 结果键（10s）→ CancelSessionTerminalPayload。业务失败不抛错。
   */
  async cancelSessionTerminal(
    sessionId: string,
    terminalId: string,
    userId: string,
  ): Promise<{
    success: boolean;
    errorCode: string | null;
    message: string | null;
    terminal: Record<string, unknown> | null;
  }> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) {
      throw new Error('Session not found');
    }
    if (normalizeSessionRuntimeKind(session.runtimeKind) === 'HOSTED_TOOL_LOOP') {
      return this.cancelTerminalFailure('TERMINAL_NOT_FOUND', 'terminal not available for hosted session', null);
    }
    await this.assertControllerWritable(session, userId);

    const terminal = await SessionTerminal.findOne({ sessionId, terminalId }).lean();
    if (!terminal) return this.cancelTerminalFailure('TERMINAL_NOT_FOUND', 'terminal not found', null);
    if (terminal.status === 'exited') {
      return this.cancelTerminalFailure('TERMINAL_ALREADY_EXITED', 'terminal already exited', terminal as unknown as Record<string, unknown>);
    }
    if (!terminal.cancelable) {
      return this.cancelTerminalFailure('TERMINAL_NOT_CANCELLABLE', 'terminal is not cancellable', terminal as unknown as Record<string, unknown>);
    }

    const requestId = `terminalcancel_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await publish('session:command', {
      type: 'acp:terminal:cancel',
      sessionId,
      terminalId,
      requestId,
    });

    const redis = getRedisClient();
    const resultKey = `session:terminal:cancel:result:${requestId}`;
    for (let i = 0; i < TERMINAL_CANCEL_POLL_ATTEMPTS; i++) {
      await new Promise((resolve) => setTimeout(resolve, TERMINAL_CANCEL_POLL_INTERVAL_MS));
      const raw = await redis.get(resultKey);
      if (!raw) continue;
      let parsed: { success?: boolean; errorCode?: string; message?: string };
      try {
        parsed = JSON.parse(raw) as { success?: boolean; errorCode?: string; message?: string };
      } catch {
        break;
      }
      const current = await SessionTerminal.findOne({ sessionId, terminalId }).lean();
      const mapped = current ? this.mapTerminal(current as unknown as Record<string, unknown>) : null;
      if (parsed.success === true) {
        return { success: true, errorCode: null, message: null, terminal: mapped };
      }
      const errorCode = typeof parsed.errorCode === 'string' && TERMINAL_CANCEL_ERROR_CODES.has(parsed.errorCode)
        ? parsed.errorCode
        : 'TERMINAL_CANCEL_REJECTED';
      return {
        success: false,
        errorCode,
        message: typeof parsed.message === 'string' ? parsed.message.slice(0, 200) : null,
        terminal: mapped,
      };
    }

    const current = await SessionTerminal.findOne({ sessionId, terminalId }).lean();
    return {
      success: false,
      errorCode: 'CANCEL_TIMEOUT',
      message: 'terminal cancel timed out',
      terminal: current ? this.mapTerminal(current as unknown as Record<string, unknown>) : null,
    };
  }

  private cancelTerminalFailure(
    errorCode: string,
    message: string,
    terminal: Record<string, unknown> | null,
  ): {
    success: boolean;
    errorCode: string;
    message: string;
    terminal: Record<string, unknown> | null;
  } {
    return {
      success: false,
      errorCode,
      message,
      terminal: terminal ? this.mapTerminal(terminal) : null,
    };
  }

  private mapTerminal(doc: Record<string, unknown>): Record<string, unknown> {
    const size = doc.size as { cols?: number | null; rows?: number | null } | null | undefined;
    const hasSize = Boolean(size && (size.cols != null || size.rows != null));
    const createdAt = doc.createdAt;
    const updatedAt = doc.updatedAt;
    return {
      id: String(doc._id ?? doc.id ?? ''),
      sessionId: String(doc.sessionId ?? ''),
      terminalId: String(doc.terminalId ?? ''),
      toolCallId: (doc.toolCallId as string | null | undefined) ?? null,
      command: (doc.command as string | null | undefined) ?? null,
      cwd: (doc.cwd as string | null | undefined) ?? null,
      cols: hasSize ? (size?.cols ?? null) : null,
      rows: hasSize ? (size?.rows ?? null) : null,
      status: doc.status === 'exited' ? 'EXITED' : 'RUNNING',
      exitCode: (doc.exitCode as number | null | undefined) ?? null,
      signal: (doc.signal as string | null | undefined) ?? null,
      cancelState: String(doc.cancelState ?? 'none').toUpperCase(),
      cancelable: Boolean(doc.cancelable),
      output: (doc.outputSnapshot as string | undefined) ?? '',
      outputTruncated: Boolean(doc.outputTruncated),
      outputBytes: Number(doc.outputBytes ?? 0),
      seq: Number(doc.seq ?? 0),
      createdAt: createdAt instanceof Date ? createdAt.toISOString() : String(createdAt ?? ''),
      updatedAt: updatedAt instanceof Date ? updatedAt.toISOString() : String(updatedAt ?? ''),
    };
  }

  async getMessages(
    sessionId: string,
    userId: string,
    options: { before?: string; limit?: number; subagentId?: string | null } = {},
  ): Promise<Record<string, unknown>[]> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) {
      // 逐字契约文案（不泄露存在性）；GraphQLError 避免被 Yoga 归一为 "Unexpected error."
      throw new GraphQLError('Session not found');
    }

    const { before, limit: rawLimit = 25, subagentId } = options;
    const limit = Math.min(Math.max(rawLimit, 1), 100);

    const filter: Record<string, unknown> = { sessionId };
    if (subagentId !== undefined && subagentId !== null) {
      if (typeof subagentId !== 'string' || subagentId.trim().length === 0 || subagentId.length > 200) {
        throw new GraphQLError('invalid subagentId', {
          extensions: { code: 'BAD_USER_INPUT' },
        });
      }
      filter.subagentId = subagentId;
    } else {
      // 缺省 / null = 主会话流（历史数据无该字段也按 null 命中）
      filter.subagentId = null;
    }
    if (before && mongoose.Types.ObjectId.isValid(before)) {
      filter._id = { $lt: new mongoose.Types.ObjectId(before) };
    }

    const messages = await AcpMessage.find(filter)
      .sort({ _id: -1 })
      .limit(limit)
      .lean();

    return messages.reverse().map(this.mapMessage.bind(this));
  }

  /**
   * 子会话树快照：会话归属校验同 getMessages（只读会话允许），按 path/createdAt 升序。
   */
  async getSubagents(sessionId: string, userId: string): Promise<Record<string, unknown>[]> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) {
      // 逐字契约文案（不泄露存在性）；GraphQLError 避免被 Yoga 归一为 "Unexpected error."
      throw new GraphQLError('Session not found');
    }

    const rows = await SubagentNode.find({ sessionId }).lean();
    const docs = (rows as Record<string, unknown>[]).slice().sort((a, b) => {
      const pathA = Array.isArray(a.path) ? (a.path as string[]) : [];
      const pathB = Array.isArray(b.path) ? (b.path as string[]) : [];
      const length = Math.min(pathA.length, pathB.length);
      for (let i = 0; i < length; i += 1) {
        if (pathA[i] !== pathB[i]) return pathA[i] < pathB[i] ? -1 : 1;
      }
      if (pathA.length !== pathB.length) return pathA.length - pathB.length;
      const createdA = a.createdAt instanceof Date ? a.createdAt.getTime() : 0;
      const createdB = b.createdAt instanceof Date ? b.createdAt.getTime() : 0;
      return createdA - createdB;
    });
    return docs.map((doc) => this.mapSubagentNode(doc));
  }

  async addMessage(
    sessionId: string,
    message: { direction: string; type: string; content: unknown; metadata?: string; parts?: PromptPartInput[]; attachments?: MessageAttachmentInput[]; queuedPromptId?: string },
    sessionStoreContext?: { workspaceId?: string | null; runtimeKind?: string | null },
    options?: { fence?: SessionCommandFence; trustedWorkflowHook?: boolean },
  ): Promise<Record<string, unknown>> {
    return this.sessionCommandMutex.runExclusive(sessionId, () =>
      this.addMessageLocked(sessionId, message, sessionStoreContext, options),
    );
  }

  private async addMessageLocked(
    sessionId: string,
    message: { direction: string; type: string; content: unknown; metadata?: string; parts?: PromptPartInput[]; attachments?: MessageAttachmentInput[]; queuedPromptId?: string },
    sessionStoreContext?: { workspaceId?: string | null; runtimeKind?: string | null },
    options?: { fence?: SessionCommandFence; trustedWorkflowHook?: boolean },
  ): Promise<Record<string, unknown>> {
    let contentValue = message.content;
    let metadata = message.metadata;
    let keptParts: PromptPartInput[] | undefined;
    if (message.parts !== undefined || (message.attachments?.length ?? 0) > 0) {
      // 多片段输入（裁决 6/8）：服务端再过滤无效片段（文本 trim 空 / 图片音频无 data /
      // 资源缺 uri 与内容）；过滤后全空抛 BAD_USER_INPUT('empty prompt')；
      // 合并文本写 content（标题取自合并文本）；metadata = {parts}（全量，含非文本）；
      // parts 在前、attachments 追加（保序）；体积 >12MB 拒绝（Mongo 16MB 文档上限安全余量）。
      const kept = combinePromptParts(message.parts, message.attachments);
      keptParts = kept;
      contentValue = mergedPromptContent(kept);
      metadata = JSON.stringify({
        parts: kept,
        ...(message.queuedPromptId ? { queuedPromptId: message.queuedPromptId } : {}),
      });
    } else if (message.queuedPromptId) {
      // 纯文本队列派发：仅携带幂等键（防「addMessage 成功但 deleteOne 前崩溃」重复派发）
      metadata = JSON.stringify({ queuedPromptId: message.queuedPromptId });
    }
    const rawSessionQuery = (Session as unknown as { findById?: (id: string) => any }).findById?.(sessionId);
    const sessionForFence: Record<string, unknown> | null =
      rawSessionQuery && typeof rawSessionQuery.select === 'function'
        ? await rawSessionQuery.select('workflowInstanceId workflowNodeId status').lean()
        : rawSessionQuery && typeof rawSessionQuery.lean === 'function'
          ? await rawSessionQuery.lean()
          : null;
    const admission = await this.admitSessionCommand({
      fence: options?.fence,
      action: 'addMessage',
      sessionId,
      session: sessionForFence,
      trustedWorkflowHook: options?.trustedWorkflowHook,
    });
    if (!admission.allowed) {
      if (options?.fence) {
        throw new SessionCommandFencedError(
          admission.reason ?? 'session_changed',
          options.fence.mode,
        );
      }
      throw new Error('session is ended');
    }
    if (options?.fence?.mode === 'active-retry' && this.isControlledStop(sessionId)) {
      logger.info(
        { event: 'session-command-fenced', action: 'addMessage', sessionId, fenceMode: options.fence.mode, reason: 'controlled_stop' },
        'session command rejected: session under controlled stop',
      );
      throw new SessionCommandFencedError('controlled_stop', options.fence.mode);
    }
    const acpMessage = await AcpMessage.create({
      sessionId,
      direction: message.direction as 'input' | 'output',
      type: message.type as 'text' | 'image' | 'tool_call' | 'tool_result' | 'plan' | 'error',
      content: typeof contentValue === 'string'
        ? (() => { try { return JSON.parse(contentValue); } catch { return { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: contentValue } }; } })()
        : contentValue,
      metadata,
    });

    // Set session title from first user message
    if (message.direction === 'input') {
      const messageCount = await AcpMessage.countDocuments({ sessionId, direction: 'input' });
      if (messageCount === 1) {
        // First user message - extract text content as title
        let title = contentValue as string;
        let parsedContent: Record<string, unknown> | null = null;
        if (typeof contentValue === 'string') {
          try {
            parsedContent = JSON.parse(contentValue);
          } catch { /* use raw content */ }
        } else {
          parsedContent = contentValue as Record<string, unknown>;
        }
        if (parsedContent?.sessionUpdate === 'user_message_chunk' && (parsedContent.content as Record<string, unknown>)?.text) {
          title = (parsedContent.content as Record<string, unknown>).text as string;
        }
        // Truncate to 50 chars
        if (title.length > 50) {
          title = title.slice(0, 50) + '...';
        }
        const updateTitle = async () => {
          // 原子条件更新：仅当会话标题仍为空或默认值时才用首条消息命名，
          // 保护自动化预设标题（Session.title）不被首条入队消息覆写。
          await Session.findOneAndUpdate(
            {
              _id: sessionId,
              $or: [
                { title: { $exists: false } },
                { title: null },
                { title: '' },
                { title: 'New Session' },
              ],
            },
            { $set: { title } },
          );
        };
        // 托管 Bot 会话的标题元数据写入属于 SessionStoreContext 窄写边界；
        // 全局只读 developer 也允许自己的托管会话正常对话，不能用只读上下文直接写 Session。
        if (
          normalizeSessionRuntimeKind(sessionStoreContext?.runtimeKind) === 'HOSTED_TOOL_LOOP' &&
          sessionStoreContext?.workspaceId
        ) {
          await runWithSessionStoreContext(String(sessionStoreContext.workspaceId), updateTitle);
        } else {
          await updateTitle();
        }
      }
    }

    const mappedMessage = this.mapMessage(acpMessage.toObject());

    // 发送前最终准入复核：若在写消息期间代次/绑定发生变化则拒绝并告警围栏击穿
    const finalAdmission = await this.admitSessionCommand({
      fence: options?.fence,
      action: 'addMessage',
      sessionId,
      session: sessionForFence,
      trustedWorkflowHook: options?.trustedWorkflowHook,
    });
    if (!finalAdmission.allowed) {
      this.reportStaleFenceBreach('addMessage', sessionId, options?.fence, finalAdmission);
      if (options?.fence) {
        throw new SessionCommandFencedError(
          finalAdmission.reason ?? 'session_changed',
          options.fence.mode,
        );
      }
      throw new Error('session is ended');
    }
    if (options?.fence?.mode === 'active-retry' && this.isControlledStop(sessionId)) {
      this.reportStaleFenceBreach('addMessage', sessionId, options.fence, {
        allowed: false,
        reason: 'controlled_stop',
      });
      throw new SessionCommandFencedError('controlled_stop', options.fence.mode);
    }

    // Publish to Redis for SSE（多片段输入时载荷携带 parts，controller-api 透传 acp:message）
    const redis = getRedisClient();
    publish('session:message', {
      sessionId,
      message: {
        ...mappedMessage,
        ...(keptParts && keptParts.length > 0 ? { parts: keptParts } : {}),
        // 轮次快照关联 id（仅 input；#720 队列派发经同一 addMessage 自动同链路）
        ...(message.direction === 'input' ? { checkpointTurnId: String(acpMessage._id) } : {}),
      },
    });

    return mappedMessage;
  }

  async getAcpCapabilities(controllerId: string, userId: string): Promise<Record<string, unknown>[]> {
    // Verify controller belongs to user
    const controller = (await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean()) as Record<string, unknown> | null;
    if (!controller) {
      throw new Error('Controller not found');
    }

    const redis = getRedisClient();

    // Check Redis cache first
    const cached = await redis.get(`acp:capability:${controllerId}`);
    if (cached) {
      return this.parseCapabilitiesWithCheckedAt(cached, controller, userId);
    }

    // Trigger ACP capability detection via Redis Pub/Sub
    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    await publish('session:command', {
      type: 'acp:check',
      requestId,
      controllerId,
    });

    // Poll Redis cache for result (controller-api will cache it after detection)
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const result = await redis.get(`acp:capability:${controllerId}`);
      if (result) {
        return this.parseCapabilitiesWithCheckedAt(result, controller, userId);
      }
      // 结果未到达时补发重试（例如首次探测与 harness:specs:result 失效并发，缓存被短暂清除）
      if (i === 5 || i === 11) {
        await publish('session:command', {
          type: 'acp:check',
          requestId: `req_${Date.now()}_${Math.random().toString(36).slice(2)}`,
          controllerId,
        });
      }
    }

    // Timeout — return empty
    return [];
  }

  private async parseCapabilitiesWithCheckedAt(
    cached: string,
    controller: Record<string, unknown>,
    userId: string,
  ): Promise<Record<string, unknown>[]> {
    const parsed = JSON.parse(cached) as {
      servers?: Array<Record<string, unknown>>;
      checkedAt?: string | null;
    };
    const checkedAt = parsed.checkedAt || null;
    const servers = Array.isArray(parsed.servers) ? parsed.servers : [];
    // 旧单测/历史文档可能不含 pty 能力字段：保持既有最小投影；真实控制器文档始终带 ptyAvailable/ptyFeatures
    if (controller.ptyAvailable === undefined && controller.ptyFeatures === undefined) {
      return servers.map((s) => ({ ...s, checkedAt }));
    }
    const serverByType = new Map<string, Record<string, unknown>>();
    for (const server of servers) {
      if (typeof server?.type === 'string') serverByType.set(server.type, server);
    }

    let definitions: Awaited<ReturnType<typeof listHarnessRuntimeDefinitions>> = [];
    try {
      const ctxTenant = getWorkspaceContext()?.tenantId;
      const ownerTenant = (controller as { tenantId?: unknown }).tenantId;
      definitions = await listHarnessRuntimeDefinitions(
        ownerTenant ? String(ownerTenant) : (ctxTenant ?? userId),
      );
    } catch {
      definitions = [];
    }
    const defByKey = new Map(definitions.map((d) => [d.key, d]));
    const reservedKeys = [
      'opencode',
      'kimi_code',
      'deepseek_harness',
      'claude_code',
      'codex',
      'github_copilot',
      'gemini_cli',
      'mimo_code',
    ];
    const visibleKeys = Array.from(
      new Set([...reservedKeys, ...definitions.map((d) => d.key)]),
    );
    const ptyAvailable = controller.ptyAvailable === true;
    const ptyFeatures = (controller.ptyFeatures ?? {}) as { tuiAttach?: unknown };
    const tuiAttachCap = ptyAvailable && ptyFeatures.tuiAttach === true;

    const results: Record<string, unknown>[] = [];
    for (const key of visibleKeys) {
      const server = serverByType.get(key);
      let def = defByKey.get(key);
      if (!def) {
        try {
          def = (await getHarnessRuntimeDefinition(key)) ?? undefined;
        } catch {
          def = undefined;
        }
      }
      const protocolMode = def?.protocolMode ?? 'ACP';
      const displayName =
        def?.displayName ??
        (key === 'opencode'
          ? 'OpenCode'
          : key === 'kimi_code'
            ? 'Kimi Code'
            : key === 'deepseek_harness'
              ? 'DeepSeek Harness'
              : key
                .split('_')
                .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
                .join(' '));
      const tuiAttachCommand = def?.tuiAttachCommand ?? [];
      const tuiAttachAvailable =
        tuiAttachCap && protocolMode === 'ACP' && tuiAttachCommand.length > 0;
      results.push({
        type: key,
        available: server?.available === true,
        ...(typeof server?.version === 'string' ? { version: server.version } : { version: null }),
        checkedAt,
        protocolMode,
        displayName,
        tuiAttachAvailable,
      });
    }
    return results;
  }

  /**
   * 探测指定 ACP 工具的 Mode/模型选项（controller 拉起空实例获得）。
   * 缓存优先（acp:options:<controllerId>:<serverType>，由 controller-api 写入）；
   * 未命中时发布 acp:probe-options 命令并轮询等待结果（最长 35s，覆盖 30s 探测超时）。
   * 探测失败返回空选项（probedAt=null），由前端回退手动输入。
   */
  async getAcpServerOptions(
    controllerId: string,
    acpServerType: string,
    userId: string,
    opts?: { minProbedAt?: number },
  ): Promise<Record<string, unknown>> {
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
    if (!controller) {
      throw new Error('Controller not found');
    }

    const redis = getRedisClient();
    const cacheKey = `acp:options:${controllerId}:${acpServerType}`;
    // C-9：刷新时只接受「本次删除之后」的探测结果，避免并发探测把旧结果写回后立即被读走。
    // 允许 5s 时钟偏差（controller-api 与 agent-api 可能不同宿主）。
    const isFresh = (payload: Record<string, unknown>): boolean => {
      if (!opts?.minProbedAt) return true;
      const probedAt = Date.parse(String(payload.probedAt ?? ''));
      return Number.isFinite(probedAt) && probedAt >= opts.minProbedAt - 5_000;
    };

    const cached = await redis.get(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached) as Record<string, unknown>;
      if (isFresh(parsed)) return parsed;
    }

    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    await publish('session:command', {
      type: 'acp:probe-options',
      requestId,
      controllerId,
      serverType: acpServerType,
    });

    for (let i = 0; i < 70; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const result = await redis.get(cacheKey);
      if (result) {
        const parsed = JSON.parse(result) as Record<string, unknown>;
        if (isFresh(parsed)) return parsed;
      }
    }

    // 超时 — 返回空选项
    return { modes: [], models: [], currentModeId: null, currentModelId: null, probedAt: null };
  }

  /**
   * 删除该控制器+工具类型的选项缓存并立即重新探测（失败/超时返回空选项，不抛错）。
   * 与 getAcpServerOptions 共用同一条探测链路，供前端「刷新」按钮使用。
   */
  async refreshAcpServerOptions(
    controllerId: string,
    acpServerType: string,
    userId: string,
  ): Promise<Record<string, unknown>> {
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
    if (!controller) {
      throw new Error('Controller not found');
    }
    const startedAt = Date.now();
    try {
      await getRedisClient().del(`acp:options:${controllerId}:${acpServerType}`);
    } catch (err) {
      // C-9：删除失败不能静默回退到旧缓存（用户点「刷新」却看到陈旧结果）
      logger.warn(
        { event: 'delete-acp-options-failed', controllerId, err },
        'delete acp options cache failed',
      );
      throw new Error('刷新失败，请重试');
    }
    return this.getAcpServerOptions(controllerId, acpServerType, userId, {
      minProbedAt: startedAt,
    });
  }

  async refreshAcpCapabilities(controllerId: string, userId: string): Promise<Record<string, unknown>[]> {
    const controller = (await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean()) as Record<string, unknown> | null;
    if (!controller) {
      throw new Error('Controller not found');
    }

    // 非云在线控制器先做有界 harness:specs 同步（失败仅告警不阻断刷新）
    if (controller.type !== 'cloud' && controller.status === 'online') {
      try {
        await harnessSpecsSyncService.syncHarnessSpecsToController(controllerId, {
          timeoutMs: 2000,
          pollIntervalMs: 200,
        });
      } catch (err) {
        logger.warn({ event: 'harness-sync-before-refresh-failed', controllerId, err }, 'harness sync before refresh failed');
      }
    }

    const redis = getRedisClient();

    // Delete Redis cache
    await redis.del(`acp:capability:${controllerId}`);

    // Notify controller-api to invalidate its in-memory cache
    await publish('session:command', {
      type: 'acp:cache:invalidate',
      controllerId,
    });

    // Trigger fresh detection and return result
    return this.getAcpCapabilities(controllerId, userId);
  }

  mapSession(session: Record<string, unknown>): Record<string, unknown> {
    const runtimeKind = normalizeSessionRuntimeKind(session.runtimeKind);
    const isHosted = runtimeKind === 'HOSTED_TOOL_LOOP';
    return {
      id: (session._id as mongoose.Types.ObjectId).toString(),
      userId: (session.userId as mongoose.Types.ObjectId).toString(),
      runtimeKind,
      botId: session.botId ? String(session.botId) : null,
      // 内部字段（非 GraphQL 契约）：受控 SessionStoreContext 窄写边界定位用
      workspaceId: session.workspaceId ? String(session.workspaceId) : null,
      controllerId: !isHosted && session.controllerId ? String(session.controllerId) : null,
      controllerName: !isHosted ? (session.controllerName ?? null) : null,
      acpServerType: !isHosted ? (session.acpServerType ?? null) : null,
      status: session.status,
      protocolMode: session.protocolMode === 'PTY_CLI' ? 'PTY_CLI' : 'ACP',
      terminalTakeoverActive: session.terminalTakeoverActive === true,
      terminalTakeoverStartedAt: session.terminalTakeoverStartedAt ?? null,
      terminalTakeoverLeaseExpiresAt: session.terminalTakeoverLeaseExpiresAt ?? null,
      terminalTakeoverPtyId: session.terminalTakeoverPtyId ?? null,
      activePtyId: session.activePtyId ?? null,
      cliAttentionActive: session.cliAttentionActive === true,
      cliAttentionSeq: typeof session.cliAttentionSeq === 'number' ? session.cliAttentionSeq : 0,
      cliAttentionMessage: typeof session.cliAttentionMessage === 'string' ? session.cliAttentionMessage : null,
      title: session.title || 'New Session',
      externalSessionId: session.externalSessionId || null,
      cwd: session.cwd || null,
      worktreePath: (session as any).worktreePath || null,
      worktreeBranch: (session as any).worktreeBranch || null,
      modes: session.modes || [],
      currentModeId: session.currentModeId || null,
      currentModel: session.currentModel || null,
      currentModelId: session.currentModelId || null,
      availableModels: session.availableModels || [],
      configOptions: (session as any).configOptions || [],
      promptCapabilities: (session as any).promptCapabilities || null,
      agentInfo: (session as any).agentInfo || null,
      authRequired: (session as any).authRequired || false,
      authMethods: this.mapAuthMethods((session as any).authMethods),
      supportsAdditionalDirectories: (session as any).supportsAdditionalDirectories || false,
      agentCapabilities: (session as any).agentCapabilities ?? null,
      modelAccessMode: (session as any).modelAccessMode ?? null,
      permissionTimeoutAction: (session as any).permissionTimeoutAction || null,
      workflowInstanceId: (session as any).workflowInstanceId
        ? (session as any).workflowInstanceId.toString()
        : null,
      workflowNodeId: (session as any).workflowNodeId || null,
      workgroupInstanceId: (session as any).workgroupInstanceId
        ? (session as any).workgroupInstanceId.toString()
        : null,
      workgroupMemberId: (session as any).workgroupMemberId
        ? (session as any).workgroupMemberId.toString()
        : null,
      resourceScopeId: (session as any).resourceScopeId
        ? (session as any).resourceScopeId.toString()
        : null,
      // 归档状态（契约 `Session.archived`；不透出 archivedAt 原文）
      archived: Boolean(session.archivedAt),
      // 分叉来源（可空）与系统提示词快照（可空）；plans 由字段 resolver 读取 sessionplans
      forkedFromSessionId: session.forkedFromSessionId
        ? String(session.forkedFromSessionId)
        : null,
      handedOffFromSessionId: (session as { handedOffFromSessionId?: unknown }).handedOffFromSessionId
        ? String((session as { handedOffFromSessionId?: unknown }).handedOffFromSessionId)
        : null,
      systemPrompt: (session as { systemPrompt?: unknown }).systemPrompt ?? null,
      // 工作目录归属（canonical + 旧字段兼容）
      workingDirectoryId: (() => {
        const value = pickWorkingDirectoryId(session as Record<string, unknown>, 'controllerWorkspaceId');
        return value ? String(value) : null;
      })(),
      // 工作目录归属（契约外内部字段：`readOnlyReason` 字段 resolver 实时判定用，GraphQL 不会返回）
      controllerWorkspaceId: session.controllerWorkspaceId
        ? String(session.controllerWorkspaceId)
        : (session as { workingDirectoryId?: unknown }).workingDirectoryId
          ? String((session as { workingDirectoryId?: unknown }).workingDirectoryId)
          : null,
      createdAt: (session.createdAt as Date).toISOString(),
      updatedAt: (session.updatedAt as Date).toISOString(),
      endedAt: session.endedAt ? (session.endedAt as Date).toISOString() : null,
    };
  }

  private mapAuthMethods(authMethods: unknown): Record<string, unknown>[] {
    if (!Array.isArray(authMethods)) return [];
    const validKinds = new Set(['env_var', 'terminal', 'agent']);
    return authMethods.map((method) => {
      const m = method as Record<string, unknown>;
      return {
        ...m,
        kind: typeof m.kind === 'string' && validKinds.has(m.kind) ? m.kind : null,
      };
    });
  }

  private mapSubagentNode(node: Record<string, unknown>): Record<string, unknown> {
    const toIso = (value: unknown): string | null => {
      if (value instanceof Date) return value.toISOString();
      if (typeof value === 'string') {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
      }
      return null;
    };
    return {
      id: String(node._id ?? ''),
      sessionId: String(node.sessionId ?? ''),
      subagentId: String(node.subagentId ?? ''),
      parentSubagentId: (node.parentSubagentId as string | null | undefined) ?? null,
      path: Array.isArray(node.path) ? (node.path as string[]) : [],
      title: (node.title as string | null | undefined) ?? null,
      description: (node.description as string | null | undefined) ?? null,
      state: (node.state as string | null | undefined) ?? null,
      stopReason: (node.stopReason as string | null | undefined) ?? null,
      cancelSupported: node.cancelSupported === true,
      toolCallId: (node.toolCallId as string | null | undefined) ?? null,
      startedAt: toIso(node.startedAt) ?? new Date(0).toISOString(),
      endedAt: toIso(node.endedAt),
      updatedAt: toIso(node.updatedAt) ?? new Date(0).toISOString(),
    };
  }

  private mapMessage(message: Record<string, unknown>): Record<string, unknown> {
    return {
      id: (message._id as mongoose.Types.ObjectId).toString(),
      sessionId: (message.sessionId as mongoose.Types.ObjectId).toString(),
      direction: message.direction,
      type: message.type,
      content: message.content,
      metadata:
        message.metadata == null
          ? null
          : typeof message.metadata === 'string'
            ? message.metadata
            : JSON.stringify(message.metadata),
      messageId: (message as any).messageId || null,
      subagentId: (message as Record<string, unknown>).subagentId ?? null,
      subagentPath: Array.isArray((message as Record<string, unknown>).subagentPath)
        ? ((message as Record<string, unknown>).subagentPath as string[])
        : [],
      checkpointId: (message as Record<string, unknown>).checkpointId
        ? String((message as Record<string, unknown>).checkpointId)
        : null,
      reverted: (message as Record<string, unknown>).reverted === true,
      createdAt: (message.createdAt as Date).toISOString(),
    };
  }
}

export const sessionService = new SessionService();
