import mongoose from 'mongoose';
import type { Socket } from 'socket.io';
import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { Session } from '../models/session.js';
import { SessionPlan } from '../models/session-plan.js';
import { AcpMessage } from '../models/acp-message.js';
import { SessionTerminal } from '../models/session-terminal.js';
import { SubagentNode } from '../models/subagent-node.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { withTraceMeta } from '../middleware/trace-meta.js';
import { nextStatusSeq } from './session-status-seq.js';
import { acpPersistenceService } from './acp-persistence.js';
import {
  isValidTerminalId,
  sanitizeTerminalChunk,
  sanitizeTerminalPatch,
  splitTerminalChunk,
  type ControllerTerminalPatch,
} from './terminal-payload.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import { harnessLoginRegistry, type HarnessLoginRegistry } from './harness-login-registry.js';
import {
  mergeCompactionUpdate,
  normalizeNotice,
  normalizePlanUpdate,
  toCanonicalPlan,
} from './session-plan-normalizer.js';
import { ptyRelayService } from './pty-relay.js';

// acp:initial-config:result 入参上限（controller payload 不可信）
const INITIAL_CONFIG_ERROR_MAX_LENGTH = 200;
const INITIAL_CONFIG_SESSION_ID_MAX_LENGTH = 200;
const INITIAL_CONFIG_STATUSES = new Set(['applied', 'failed']);

const EXTERNAL_SESSION_CACHE_TTL = 86400; // 24h
// 单次 ack 等待窗口：2 次尝试合计 ~10s，与 agent-api waitForStopAck 的 10s 等待上限对齐
const STOP_ACK_TIMEOUT_MS = 5_000;
const STOP_MAX_RETRIES = 1;
// acp:stop:ack:{sessionId} 的 TTL，与提案统一为 60s
const STOP_ACK_TTL_SECONDS = 60;
// acp:set-config-option 回执等待窗口：超时按失败处理（旧版 agent-gear 不回传 result 时防悬挂）
const CONFIG_OPTION_ACK_TIMEOUT_MS = 15_000;
// acp:providers:sync 回执等待窗口（契约 §2.42：15s）
const PROVIDERS_SYNC_ACK_TIMEOUT_MS = 15_000;
// 回执错误文案上限（controller payload 不可信）
const CONFIG_OPTION_ERROR_MAX_LENGTH = 200;
const CONFIG_OPTION_ID_MAX_LENGTH = 200;
// session_info_update title 上限（Agent 可控字符串，避免放大 Mongo 文档/SSE 载荷）
const SESSION_INFO_TITLE_MAX_LENGTH = 200;
// 能力快照落库体积上限（features 固定 26 项，raw 由 Agent 控制）
const AGENT_CAPABILITIES_MAX_BYTES = 64 * 1024;

// 取消结果键 TTL。
const TERMINAL_CANCEL_RESULT_TTL_SECONDS = 30;

export type { ControllerTerminalPatch } from './terminal-payload.js';

export interface ControllerTerminalOutput {
  terminalId: string;
  seq: number;
  chunks: string[];
  droppedBytes?: number;
}

export interface TerminalCancelResultPayload {
  requestId: string;
  sessionId: string;
  terminalId: string;
  success: boolean;
  error?: { code?: string; message?: string };
}

// ── 原生 Subagent 子会话树（#681 Phase 2） ──
const SUBAGENT_ID_MAX_LENGTH = 200;
const SUBAGENT_TITLE_MAX_LENGTH = 200;
const SUBAGENT_DESCRIPTION_MAX_LENGTH = 2000;
const SUBAGENT_CWD_MAX_LENGTH = 1024;
const SUBAGENT_TOOL_CALL_ID_MAX_LENGTH = 200;
const SUBAGENT_STOP_REASON_MAX_LENGTH = 200;
/** 单会话子会话节点上限（防御 Agent 异常刷节点） */
const SUBAGENT_MAX_NODES = 500;
/** 节点状态变更记录滚动上限 */
const SUBAGENT_HISTORY_LIMIT = 50;
const SUBAGENT_STATES = new Set(['running', 'requires_action', 'idle']);

export interface ProvidersSyncPayload {
  enabled?: boolean;
  spec?: Record<string, unknown>;
}

export interface ProvidersSyncResultPayload {
  requestId: string;
  sessionId: string;
  success: boolean;
  injected?: boolean;
  providerAccessMode?: 'protocol' | 'file-sync' | 'fallback';
  appliedProviderIds?: string[];
  error?: { code: string; message: string };
}

function normalizeSubagentId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > SUBAGENT_ID_MAX_LENGTH) return undefined;
  return trimmed;
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, index) => item === b[index]);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function toDateMillis(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function toIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }
  return null;
}

export interface SubagentNodeDTO {
  id: string;
  sessionId: string;
  subagentId: string;
  parentSubagentId: string | null;
  path: string[];
  title: string | null;
  description: string | null;
  state: string | null;
  stopReason: string | null;
  cancelSupported: boolean;
  toolCallId: string | null;
  startedAt: string;
  endedAt: string | null;
  updatedAt: string;
}

function mapSubagentNode(doc: Record<string, unknown>): SubagentNodeDTO {
  return {
    id: String(doc._id ?? ''),
    sessionId: String(doc.sessionId ?? ''),
    subagentId: String(doc.subagentId ?? ''),
    parentSubagentId: (doc.parentSubagentId as string | null | undefined) ?? null,
    path: Array.isArray(doc.path) ? (doc.path as string[]) : [],
    title: (doc.title as string | null | undefined) ?? null,
    description: (doc.description as string | null | undefined) ?? null,
    state: (doc.state as string | null | undefined) ?? null,
    stopReason: (doc.stopReason as string | null | undefined) ?? null,
    cancelSupported: doc.cancelSupported === true,
    toolCallId: (doc.toolCallId as string | null | undefined) ?? null,
    startedAt: toIso(doc.startedAt) ?? new Date(0).toISOString(),
    endedAt: toIso(doc.endedAt),
    updatedAt: toIso(doc.updatedAt) ?? new Date(0).toISOString(),
  };
}

interface ACPSession {
  controllerSocket: Socket;
  sessionId: string;
  controllerId: string;
  userId: string;
  /** 主 ACP 会话 id（用于把主会话通知/请求的 scope 归一化为「主会话流」）。 */
  externalSessionId?: string;
}

/** Session 认证状态写口径（D4：controller-api 单一写方，start / resume / acp:auth:required / 认证登出结果同源） */
export interface SessionAuthStateUpdate {
  /** 是否需要认证（true=待认证 / false=已认证） */
  authRequired?: boolean;
  /** Agent 声明的认证方式（缺省不覆盖既有值） */
  authMethods?: unknown[];
}

/** 读取会话当前认证状态（认证结果发布口径：登出成功重发 auth:required 需保留 authMethods；登出失败保持原状态） */
export async function readSessionAuthState(
  sessionId: string,
): Promise<{ authRequired: boolean; authMethods: unknown[] }> {
  const session = await Session.findById(sessionId).lean();
  const record = (session ?? {}) as { authRequired?: unknown; authMethods?: unknown };
  return {
    authRequired: record.authRequired === true,
    authMethods: Array.isArray(record.authMethods) ? record.authMethods : [],
  };
}

/**
 * 统一写入 `sessions.authRequired` / `sessions.authMethods` 与能力缓存（`session:{id}:authRequired` /
 * `:authMethods`，EX 86400）。仅写显式传入的字段，未传入字段保持原值（认证成功不清空 authMethods）。
 */
export async function applySessionAuthState(
  sessionId: string,
  state: SessionAuthStateUpdate,
): Promise<void> {
  const update: Record<string, unknown> = {};
  if (state.authRequired !== undefined) update.authRequired = state.authRequired;
  if (state.authMethods !== undefined) update.authMethods = state.authMethods;
  if (Object.keys(update).length === 0) return;

  await Session.findByIdAndUpdate(sessionId, update);

  const redis = getRedisClient();
  if (state.authMethods !== undefined) {
    await redis.set(`session:${sessionId}:authMethods`, JSON.stringify(state.authMethods), 'EX', EXTERNAL_SESSION_CACHE_TTL);
  }
  if (state.authRequired !== undefined) {
    await redis.set(`session:${sessionId}:authRequired`, String(state.authRequired), 'EX', EXTERNAL_SESSION_CACHE_TTL);
  }
}

interface PendingRequest {
  requestId: string;
  resolve: (value: { success: boolean; error?: string; externalSessionId?: string; modes?: Array<{ id: string; name: string; description?: string }>; currentModeId?: string; currentModel?: { id: string; name: string; provider?: string }; availableModels?: Array<{ id: string; name: string; provider?: string }>; currentModelId?: string; configOptions?: Array<Record<string, unknown>>; promptCapabilities?: { image: boolean; audio: boolean; embeddedContext: boolean }; agentInfo?: { name: string; version?: string }; authMethods?: Array<{ id: string; kind: string; description?: string; url?: string }>; supportsAdditionalDirectories?: boolean; capabilities?: Record<string, unknown>; providerAccessMode?: 'protocol' | 'file-sync' | 'fallback'; providersInjected?: boolean }) => void;
  timeout: ReturnType<typeof setTimeout>;
  sessionId: string;
  statusAtStart: string;
  /** 归属 controller（来自 socket.data），供登录超时守卫查询。 */
  controllerId?: string;
  /** 请求类型：热重建失败/超时不得走 start/resume 的清理语义（ended） */
  kind?: 'start' | 'resume' | 'rebuild';
}

export class ACPSessionManager {
  private registry: HarnessLoginRegistry;
  private readonly logger: ObservationLogger;
  private readonly subagentLog: ObservationLogger;
  private readonly configOptionAckTimeoutMs: number;
  private readonly providersSyncAckTimeoutMs: number;

  constructor(
    registry: HarnessLoginRegistry = harnessLoginRegistry,
    logger: ObservationLogger = rootLogger.child({ component: 'acp-session-manager' }),
    configOptionAckTimeoutMs: number = CONFIG_OPTION_ACK_TIMEOUT_MS,
    providersSyncAckTimeoutMs: number = PROVIDERS_SYNC_ACK_TIMEOUT_MS,
  ) {
    this.registry = registry;
    this.logger = logger;
    // 组件日志：真实 pino logger 派生 child；测试注入的极简 fake logger 无 child 时回退自身。
    const withChild = logger as ObservationLogger & {
      child?: (bindings: Record<string, unknown>) => ObservationLogger;
    };
    this.subagentLog = typeof withChild.child === 'function'
      ? withChild.child({ component: 'acp-subagent' })
      : logger;
    this.configOptionAckTimeoutMs = configOptionAckTimeoutMs;
    this.providersSyncAckTimeoutMs = providersSyncAckTimeoutMs;
  }
  // acp:set-config-option 在途等待：sessionId → configId → timer。
  // 成功/失败回执清除；超时按失败推送（D4 防悬挂）。
  private pendingConfigOptions = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();
  // acp:providers:sync 在途等待：requestId -> { sessionId, timer, resolve }
  private pendingProvidersSync = new Map<string, {
    sessionId: string;
    controllerId?: string;
    timer: ReturnType<typeof setTimeout>;
    resolve: (payload: ProvidersSyncResultPayload) => void;
  }>();
  private sessions = new Map<string, ACPSession>();
  private socketToSessions = new Map<string, Set<string>>();
  // MCP 转发归属记录：在 acp:start/acp:resume 发出时即登记（早于 start:result），
  // 保证真实 agent 在 session/new 期间发起的 MCP initialize 握手能通过归属校验。
  // sessions Map 只在 start:result 成功后写入，若仅依赖它，启动窗口内的
  // mcp:request 会因归属校验失败回 404，导致 agent 永久弃用该 MCP server。
  // 失败/停止/断线路径负责清理（见 registerRelayOwner/unregisterRelayOwner）。
  private relayOwners = new Map<string, string>();
  // Per-session promise chain：保证同一 session 的消息「落库 → 推送」严格按到达顺序串行执行。
  // Socket.IO 不等待 async 监听器完成，高频消息并发落库会导致 Redis publish 顺序 ≠ 到达顺序，
  // 进而造成 SSE 推送乱序（DB 按 _id 排序仍正确）。
  private messageQueues = new Map<string, Promise<void>>();
  /** 终端事件串行队列：同一会话「落库 → 推送」按到达顺序执行。 */
  private terminalQueues = new Map<string, Promise<void>>();
  /**
   * 在途终端取消请求：requestId → 来源归属。仅本服务发出的 requestId 且回执 controller
   * 与请求归属一致时才允许写 cancelState / 结果键（防跨租户伪造回执）。
   */
  private pendingTerminalCancels = new Map<string, {
    sessionId: string;
    terminalId: string;
    controllerId: string;
    timer: ReturnType<typeof setTimeout>;
  }>();
  /** 被拒的终端取消回执计数（告警/可观测）。 */
  private rejectedTerminalCancelResults = 0;
  // 子会话 path 热路径缓存：scope 消息（含高频 chunk）逐条 findOne 会翻倍 DB 读；
  // 同 session 消息与 subagent_update 都经 messageQueues 串行，缓存与写路径同序更新。
  private subagentPaths = new Map<string, Map<string, string[]>>();
  // 会话尚未就绪（acp:start/acp:resume 进行中）时到达的输入消息队列。
  // agent-api 的 create/resume 与紧随的 addMessage 经不同 Redis channel 并发处理，
  // 消息可能在 acp:start:result/acp:resume:result 之前到达，必须先排队、会话注册后按序补发，
  // 否则首条 prompt 会被静默丢弃（harness 进程已拉起但永远收不到 session/prompt）。
  private pendingInputs = new Map<string, Array<{ type: string; content: string | Record<string, unknown> }>>();
  // Dispatcher: per-socket Map<requestId, PendingRequest> for start/resume results.
  // Replaces per-call socket.once() to fix concurrent session start race condition.
  private socketDispatchers = new Map<string, Map<string, PendingRequest>>();
  // start/resume 在途跟踪：sessions Map 要等 start:result 成功才写入，
  // 此期间到达的 acp:stop 必须先等待在途 start/resume 结算再处理，
  // 否则会被误判为「controller 离线」写入 pending（在线时永不补做），导致 ACP 进程泄漏。
  private startingSessions = new Map<string, Promise<void>>();

  /**
   * 能力快照落库前的体积防护：Agent 可控的 raw（_meta 任意 KV）不得无限放大 Mongo 文档。
   * 超限时保留 26 项 features（固定体积），仅把 raw 替换为可诊断摘要。
   */
  private capCapabilitiesSnapshot(snapshot: unknown): unknown {
    try {
      const json = JSON.stringify(snapshot);
      if (json === undefined) return snapshot;
      const bytes = Buffer.byteLength(json, 'utf8');
      if (bytes <= AGENT_CAPABILITIES_MAX_BYTES) return snapshot;
      this.logger.warn(
        { bytes, maxBytes: AGENT_CAPABILITIES_MAX_BYTES },
        'agentCapabilities snapshot too large, truncating raw',
      );
      return {
        ...(snapshot as Record<string, unknown>),
        raw: { truncated: true, originalBytes: bytes, preview: json.slice(0, 512) },
      };
    } catch {
      return null;
    }
  }

  /** 登记一次 start/resume 在途过程，返回结算函数（finally 中调用） */
  private trackStarting(sessionId: string): () => void {
    let settle!: () => void;
    const inFlight = new Promise<void>((resolve) => {
      settle = () => {
        this.startingSessions.delete(sessionId);
        resolve();
      };
    });
    this.startingSessions.set(sessionId, inFlight);
    return settle;
  }

  async startSession(
    controllerSocket: Socket,
    sessionId: string,
    controllerId: string,
    userId: string,
    serverType: string,
    cwd: string,
    mcpEndpoint?: { token: string; serverNames: string[] },
    initial?: { modeId?: string; modelId?: string },
    additionalDirectories?: string[],
    providersSync?: ProvidersSyncPayload,
    systemPrompt?: { mode: 'append'; content: Array<{ type: 'text'; text: string }> },
    opts?: {
      /** 调用方预生成 requestId（跨 Harness 会话接力回执中转用；缺省自生成） */
      requestId?: string;
      /** 跨 Harness 会话接力交接包与常驻 Bot 上下文（`acp:start.context`） */
      context?: { handoffPack?: string; botContext?: string };
      /** 资源进程域 ID（仅非空字符串时下发；旧控制器忽略） */
      resourceScopeId?: string;
    },
  ): Promise<{ success: boolean; error?: string; externalSessionId?: string }> {
    let statusAtStart = 'creating';
    // 预生成 requestId（缺省自生成，create 链路零变化）；结果键三路径统一写入
    const requestId = opts?.requestId ?? `req_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const resultKey = `acp:start:${requestId}`;
    const settleStarting = this.trackStarting(sessionId);
    try {
      const session = await Session.findById(sessionId).lean();
      statusAtStart = session?.status ?? 'creating';

      // Update session status to connecting
      await Session.findByIdAndUpdate(sessionId, { status: 'connecting' });
      await this.publishStatus(sessionId, 'connecting');

      // Send acp:start to controller
      this.logger.info({ sessionId, requestId, controllerId, serverType, cwd }, 'starting ACP session');
      
      const startPayload: Record<string, unknown> = {
        requestId,
        sessionId,
        serverType,
        cwd,
      };
      if (mcpEndpoint) {
        startPayload.mcpEndpoint = mcpEndpoint;
      }
      if (initial?.modeId) {
        startPayload.modeId = initial.modeId;
      }
      if (initial?.modelId) {
        startPayload.modelId = initial.modelId;
      }
      if (additionalDirectories && additionalDirectories.length > 0) {
        startPayload.additionalDirectories = additionalDirectories;
      }
      if (providersSync) {
        startPayload.providersSync = providersSync;
      }
      if (systemPrompt) {
        startPayload.systemPrompt = systemPrompt;
      }
      if (opts?.context?.handoffPack || opts?.context?.botContext) {
        const ctx: Record<string, string> = {};
        if (opts.context.handoffPack) ctx.handoffPack = opts.context.handoffPack;
        if (opts.context.botContext) ctx.botContext = opts.context.botContext;
        startPayload.context = ctx;
      }
      const resourceScopeId = nonEmptyString(opts?.resourceScopeId);
      if (resourceScopeId) {
        startPayload.resourceScopeId = resourceScopeId;
      }
      controllerSocket.emit('acp:start', withTraceMeta(startPayload));
      // 发出即登记 MCP 归属：真实 agent 会在 session/new 期间发起 MCP initialize，
      // 早于 start:result，归属校验需在此时即通过（失败/停止路径负责清理）。
      this.registerRelayOwner(sessionId, controllerId);

      // Use dispatcher to wait for result (supports concurrent starts on same socket)
      const payload = await this.registerPendingRequest(controllerSocket, requestId, sessionId, statusAtStart, 30000);
      
      this.logger.info({ sessionId, requestId, success: payload.success, error: payload.error }, 'received acp:start:result');
      
      if (payload.success) {
        await this.completeSessionStart({
          controllerSocket,
          sessionId,
          controllerId,
          userId,
          payload,
        });
        await this.writeStartResult(resultKey, sessionId, true, payload.contextDelivery ?? null);
        this.logger.info({ sessionId }, 'session is now idling');
        return { success: true, externalSessionId: payload.externalSessionId };
      } else {
        // Controller explicitly reported failure — keep session with 'ended' status
        this.unregisterRelayOwner(sessionId);
        await Session.findByIdAndUpdate(sessionId, { status: 'ended', endedAt: new Date() });
        await this.publishStatus(sessionId, 'ended');
        await this.writeStartResult(resultKey, sessionId, false, null, payload.error);
        this.logger.info({ sessionId, error: payload.error }, 'session ended by controller');
        return { success: false, error: payload.error };
      }
    } catch (error) {
      this.logger.error({ sessionId, err: error }, 'error starting session');
      await this.cleanupFailedSession(sessionId, statusAtStart);
      await this.writeStartResult(resultKey, sessionId, false, null, (error as Error).message);
      return { success: false, error: (error as Error).message };
    } finally {
      settleStarting();
    }
  }

  /** 写 `acp:start:{requestId}` 回执中转键（EX 60；交接上下文注入形态唯一中转通道）。 */
  private async writeStartResult(
    resultKey: string,
    sessionId: string,
    success: boolean,
    contextDelivery: 'system_prompt' | 'first_message' | 'failed' | null,
    error?: string,
  ): Promise<void> {
    try {
      const redis = getRedisClient();
      await redis.set(
        resultKey,
        JSON.stringify({ requestId: resultKey.replace(/^acp:start:/, ''), sessionId, success, contextDelivery, ...(error ? { error } : {}) }),
        'EX',
        60,
      );
    } catch (err) {
      this.logger.warn({ sessionId, resultKey, err }, 'failed to write acp:start result key');
    }
  }


  /**
   * start / fork 成功后的统一收敛：会话映射、Session 落库、缓存、idling 推送与排队补发。
   * 两个入口共用，避免字段集漂移（fork 的 acp:fork:result 与 acp:start:result 同形状）。
   */
  private async completeSessionStart(params: {
    controllerSocket: Socket;
    sessionId: string;
    controllerId: string;
    userId: string;
    payload: {
      success: boolean;
      error?: string;
      externalSessionId?: string;
      modes?: Array<{ id: string; name: string; description?: string }>;
      currentModeId?: string;
      currentModel?: { id: string; name: string; provider?: string };
      availableModels?: Array<{ id: string; name: string; provider?: string }>;
      currentModelId?: string;
      configOptions?: Array<Record<string, unknown>>;
      promptCapabilities?: { image: boolean; audio: boolean; embeddedContext: boolean };
      agentInfo?: { name: string; version?: string };
      authMethods?: Array<{ id: string; kind: string; description?: string; url?: string }>;
      supportsAdditionalDirectories?: boolean;
      capabilities?: Record<string, unknown>;
      providerAccessMode?: 'protocol' | 'file-sync' | 'fallback';
    };
  }): Promise<void> {
    const { controllerSocket, sessionId, controllerId, userId, payload } = params;
        // Store session mapping
        this.sessions.set(sessionId, {
          controllerSocket,
          sessionId,
          controllerId,
          userId,
          ...(payload.externalSessionId ? { externalSessionId: payload.externalSessionId } : {}),
        });

        // Track socket to sessions mapping
        const socketSessions = this.socketToSessions.get(controllerSocket.id) || new Set();
        socketSessions.add(sessionId);
        this.socketToSessions.set(controllerSocket.id, socketSessions);

        // Update session status to idling
        const updateData: Record<string, unknown> = {
          status: 'idling',
          externalSessionId: payload.externalSessionId,
        };
        updateData.modes = payload.modes ?? [];
        if (payload.currentModeId) updateData.currentModeId = payload.currentModeId;
        if (payload.currentModel) updateData.currentModel = payload.currentModel;
        updateData.availableModels = payload.availableModels ?? [];
        if (payload.currentModelId) updateData.currentModelId = payload.currentModelId;
        if (payload.configOptions) updateData.configOptions = payload.configOptions;
        if (payload.promptCapabilities) updateData.promptCapabilities = payload.promptCapabilities;
        if (payload.agentInfo) updateData.agentInfo = payload.agentInfo;
        if (payload.supportsAdditionalDirectories != null) {
          updateData.supportsAdditionalDirectories = payload.supportsAdditionalDirectories;
        }
        if (payload.capabilities) {
          // 旧 controller 不上报时不覆盖历史快照（避免 undefined 抹掉）
          updateData.agentCapabilities = this.capCapabilitiesSnapshot(payload.capabilities);
        }
        if (payload.providerAccessMode) updateData.modelAccessMode = payload.providerAccessMode;
        await Session.findByIdAndUpdate(sessionId, updateData);
        // 认证状态写口径与其他入口同源（D4）
        await applySessionAuthState(sessionId, {
          authRequired: Boolean(payload.authMethods?.length),
          ...(payload.authMethods ? { authMethods: payload.authMethods } : {}),
        });
        await this.cacheModes(sessionId, payload.modes, payload.currentModeId, payload.currentModel, payload.availableModels, payload.currentModelId);
        await this.cacheConfigOptions(sessionId, payload.configOptions);
        await this.cacheCapabilities(sessionId, {
          promptCapabilities: payload.promptCapabilities,
          agentInfo: payload.agentInfo,
          supportsAdditionalDirectories: payload.supportsAdditionalDirectories,
        });
        const statusExtra: Record<string, unknown> = {};
        if (payload.modes?.length) statusExtra.modes = payload.modes;
        if (payload.currentModeId) statusExtra.currentModeId = payload.currentModeId;
        if (payload.currentModel) statusExtra.currentModel = payload.currentModel;
        if (payload.availableModels?.length) statusExtra.availableModels = payload.availableModels;
        if (payload.currentModelId) statusExtra.currentModelId = payload.currentModelId;
        if (payload.configOptions?.length) statusExtra.configOptions = payload.configOptions;
        if (payload.providerAccessMode) statusExtra.providerAccessMode = payload.providerAccessMode;
        await this.publishStatus(sessionId, 'idling', undefined, statusExtra);

        // 补发排队输入必须在状态落库 idling 之后：补发 prompt 会立即触发
        // acp:prompt:start → handlePromptStart 以 status='idling' 为条件转 running，
        // 若补发先于落库，条件更新未命中，会话状态将永久停留「空闲」
        this.flushPendingInputs(sessionId);

        // Cache externalSessionId in Redis for resume
        if (payload.externalSessionId) {
          const redis = getRedisClient();
          await redis.set(
            `session:${sessionId}:acpSessionId`,
            payload.externalSessionId,
            'EX',
            EXTERNAL_SESSION_CACHE_TTL,
          );
        }


  }

  private async cleanupFailedSession(sessionId: string, previousStatus: string): Promise<void> {
    this.pendingInputs.delete(sessionId);
    this.subagentPaths.delete(sessionId);
    this.unregisterRelayOwner(sessionId);
    // Only delete sessions that never successfully connected
    if (previousStatus === 'creating' || previousStatus === 'connecting') {
      this.logger.info({ sessionId, previousStatus }, 'removing failed session');
      // `removed` 后文档已删除无法再自增：删除前先取序号随信封下发（该事件不入站，仅保持信封一致）
      const removedSeq = await nextStatusSeq(sessionId);
      await AcpMessage.deleteMany({ sessionId });
      await SubagentNode.deleteMany({ sessionId });
      await SessionPlan.deleteMany({ sessionId });
      await Session.findByIdAndDelete(sessionId);
      await this.publishStatus(
        sessionId,
        'removed',
        undefined,
        removedSeq !== null ? { statusSeq: removedSeq } : undefined,
      );
    } else {
      await Session.findByIdAndUpdate(sessionId, { status: 'ended', endedAt: new Date() });
      await this.publishStatus(sessionId, 'ended');
    }
  }

  async sendMessage(sessionId: string, message: { type: string; content: string }): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }

    const rawContent = {
      sessionUpdate: 'user_message_chunk' as const,
      content: { type: 'text' as const, text: message.content },
    };

    // Save input message to database
    const acpMessage = await AcpMessage.create({
      sessionId,
      direction: 'input' as const,
      type: 'text',
      content: rawContent,
    });

    const doc = acpMessage.toObject();
    // Publish message to Redis
    await this.publishMessage(sessionId, {
      id: (doc._id as mongoose.Types.ObjectId).toString(),
      direction: 'input',
      type: 'text',
      content: typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent),
      metadata: null,
      createdAt: (doc.createdAt as Date).toISOString(),
    });

    // Forward message to controller
    session.controllerSocket.emit('acp:message', withTraceMeta({
      sessionId,
      message,
    }));

    return true;
  }

  async handleControllerMessage(
    sessionId: string,
    message: SessionUpdate,
    scopeSessionId?: string,
  ): Promise<void> {
    // 串行化同一 session 的消息处理，不同 session 之间互不阻塞
    const tail = (this.messageQueues.get(sessionId) ?? Promise.resolve()).then(() =>
      this.processControllerMessage(sessionId, message, scopeSessionId),
    );
    // 队列尾部始终吞掉错误，保证前一条失败不阻塞后续消息；错误仍通过返回值抛给调用方
    const safeTail = tail.catch(() => {});
    this.messageQueues.set(sessionId, safeTail);
    void safeTail.finally(() => {
      if (this.messageQueues.get(sessionId) === safeTail) {
        this.messageQueues.delete(sessionId);
      }
    });
    return tail;
  }

  private async processControllerMessage(
    sessionId: string,
    message: SessionUpdate,
    scopeSessionId?: string,
  ): Promise<void> {
    // 高频 chunk（agent_message_chunk 等）只 debug 记录，禁止逐条开 span（F11）。
    this.logger.debug({ sessionId, sessionUpdate: message.sessionUpdate }, 'processing controller message');

    const normalizedScope = await this.normalizeScopeSessionId(
      sessionId,
      normalizeSubagentId(scopeSessionId),
    );

    // 原生子会话元事件（对齐 session_info_update 口径）：不落 AcpMessage、不进消息流，
    // 仅 upsert SubagentNode 快照并发布 session:subagent。
    if (message.sessionUpdate === 'subagent_update') {
      await this.handleSubagentUpdate(
        sessionId,
        message as unknown as Record<string, unknown>,
        normalizedScope,
      );
      return;
    }
    // Handle config_option_update - full configOptions is the single source of truth
    if (message.sessionUpdate === 'config_option_update') {
      const update = message as Record<string, unknown>;
      const configOptions = update.configOptions as Array<Record<string, unknown>> | undefined;
      if (configOptions) {
        const updateData: Record<string, unknown> = { configOptions };
        const statusExtra: Record<string, unknown> = { configOptions };
        for (const opt of configOptions) {
          const value = (opt.currentValue ?? opt.value) as string | undefined;
          if (opt.category === 'mode' || opt.id === 'mode') {
            if (value) {
              updateData.currentModeId = value;
              statusExtra.currentModeId = value;
            }
          } else if (opt.category === 'model' || opt.id === 'model') {
            if (value) {
              updateData.currentModelId = value;
              statusExtra.currentModelId = value;
            }
          }
        }
        await Session.findByIdAndUpdate(sessionId, updateData);
        await this.cacheConfigOptions(sessionId, configOptions);
        const currentStatus = await this.getCurrentSessionStatus(sessionId);
        await this.publishStatus(sessionId, currentStatus, undefined, Object.keys(statusExtra).length ? statusExtra : undefined);
      }
    }

    // Handle current_mode_update
    if (message.sessionUpdate === 'current_mode_update') {
      const update = message as Record<string, unknown>;
      const modeId = update.modeId as string | undefined;
      if (modeId) {
        await Session.findByIdAndUpdate(sessionId, { currentModeId: modeId });
        await this.publishStatus(sessionId, 'idling', undefined, { currentModeId: modeId });
      }
    }

    // Handle session_info_update（元信息事件，不落 AcpMessage、不进消息流）：
    // title 非空且变更才写库 + 推送；同值高频重复幂等（D5/R6）。
    if (message.sessionUpdate === 'session_info_update') {
      const update = message as Record<string, unknown>;
      const title = typeof update.title === 'string'
        ? update.title.trim().slice(0, SESSION_INFO_TITLE_MAX_LENGTH)
        : '';
      if (!title) return;
      const current = await Session.findById(sessionId).lean();
      const currentTitle = (current as { title?: unknown } | null)?.title;
      if (currentTitle === title) return;
      await Session.findByIdAndUpdate(sessionId, { title });
      const currentStatus = await this.getCurrentSessionStatus(sessionId);
      await this.publishStatus(sessionId, currentStatus, undefined, { title });
      return;
    }

    // 计划状态独立存储（D12）：v1 `plan` / v2 `plan_update`/`plan_removed` 归一为 SessionPlan，
    // **不写 AcpMessage**（计划不走消息流），经 `session:plan` 通道广播。
    const sessionUpdateKind = message.sessionUpdate as string;
    if (
      sessionUpdateKind === 'plan' ||
      sessionUpdateKind === 'plan_update' ||
      sessionUpdateKind === 'plan_removed'
    ) {
      await this.handlePlanChange(sessionId, message);
      return;
    }

    // 上下文压缩（D13）：稳定键 `compaction:{compactionId}` upsert（patch 三态 + chunk 合并）。
    if (
      sessionUpdateKind === 'compaction_update' ||
      sessionUpdateKind === 'compaction_summary_chunk'
    ) {
      await this.handleCompactionUpdate(sessionId, message);
      return;
    }

    // 系统通知（D14）：追加式落库 + 广播（不污染助手消息）。
    if (sessionUpdateKind === 'notice') {
      await this.handleNotice(sessionId, message);
      return;
    }

    const attribution = await this.resolveMessageAttribution(
      sessionId,
      message,
      normalizedScope,
    );
    const rawContent = message;
    const messageId = (message as Record<string, unknown>).messageId as string | undefined;

    const sessionUpdate = message.sessionUpdate as string;
    let type: string;
    switch (sessionUpdate) {
      case 'agent_message':
      case 'user_message':
      case 'agent_thought':
      case 'agent_message_chunk':
      case 'user_message_chunk':
      case 'agent_thought_chunk':
        type = 'text';
        break;
      case 'tool_call':
      case 'tool_call_update':
      case 'tool_call_content_chunk':
        type = 'tool_call';
        break;
      case 'plan':
        type = 'plan';
        break;
      case 'config_option_update':
      case 'current_mode_update':
        type = 'text';
        break;
      default:
        type = 'text';
        break;
    }

    const isSnapshotUpsert =
      typeof messageId === 'string' &&
      messageId.length > 0 &&
      (sessionUpdate === 'agent_message' ||
        sessionUpdate === 'agent_thought' ||
        sessionUpdate === 'user_message' ||
        sessionUpdate === 'session_message');

    // 归属一经写入不迁移：同一 messageId/变体已有记录时沿用既有归属与方向，
    // 避免回放时因 recipient/sender 节点就绪或 scope 变化产生第二条消息。
    let effectiveAttribution = attribution;
    if (isSnapshotUpsert) {
      const existing = await AcpMessage.findOne({
        sessionId,
        messageId,
        'content.sessionUpdate': sessionUpdate,
      })
        .select('subagentId subagentPath direction')
        .lean();
      if (existing) {
        const existingDoc = existing as {
          subagentId?: unknown;
          subagentPath?: unknown;
          direction?: unknown;
        };
        effectiveAttribution = {
          subagentId:
            typeof existingDoc.subagentId === 'string' ? existingDoc.subagentId : null,
          subagentPath: Array.isArray(existingDoc.subagentPath)
            ? (existingDoc.subagentPath as string[])
            : [],
          direction: existingDoc.direction === 'input' ? 'input' : 'output',
        };
      }
    }

    const typeValue = type as 'text' | 'image' | 'tool_call' | 'tool_result' | 'plan' | 'error';
    const acpMessage = isSnapshotUpsert
      ? await AcpMessage.findOneAndUpdate(
          {
            sessionId,
            subagentId: effectiveAttribution.subagentId,
            messageId,
            direction: effectiveAttribution.direction,
            'content.sessionUpdate': sessionUpdate,
          },
          {
            $set: {
              type: typeValue,
              content: rawContent,
              messageId,
              subagentId: effectiveAttribution.subagentId,
              subagentPath: effectiveAttribution.subagentPath,
            },
          },
          { upsert: true, new: true },
        )
      : await AcpMessage.create({
          sessionId,
          direction: effectiveAttribution.direction,
          type: typeValue,
          content: rawContent,
          subagentId: effectiveAttribution.subagentId,
          subagentPath: effectiveAttribution.subagentPath,
          ...(messageId ? { messageId } : {}),
        });

    const doc = acpMessage.toObject() as Record<string, unknown>;
    await this.publishMessage(sessionId, {
      id: (doc._id as mongoose.Types.ObjectId).toString(),
      direction: effectiveAttribution.direction,
      type,
      content: typeof rawContent === 'string' ? rawContent : JSON.stringify(rawContent),
      metadata: null,
      subagentId: effectiveAttribution.subagentId,
      subagentPath: effectiveAttribution.subagentPath,
      ...(messageId ? { messageId } : {}),
      createdAt: (doc.createdAt as Date).toISOString(),
    });

    // 终端与工具调用关联：工具调用内容含 {type:'terminal', terminalId} 时后到先补 SessionTerminal.toolCallId。
    if ((sessionUpdate === 'tool_call' || sessionUpdate === 'tool_call_update')
      && typeof (rawContent as Record<string, unknown>).toolCallId === 'string') {
      const toolCallId = (rawContent as Record<string, unknown>).toolCallId as string;
      for (const terminalId of collectTerminalReferences(rawContent)) {
        await acpPersistenceService.linkTerminalToolCall(sessionId, terminalId, toolCallId);
      }
    }
  }

  /**
   * 消息归属（单归属，一经写入不迁移）：
   * scope 子会话 > `session_message.recipientSessionId` 子会话（input）>
   * `senderSessionId` 子会话（output）> 主会话流。
   */
  private async resolveMessageAttribution(
    sessionId: string,
    message: SessionUpdate,
    scopeSessionId: string | undefined,
  ): Promise<{ subagentId: string | null; subagentPath: string[]; direction: 'input' | 'output' }> {
    if (scopeSessionId) {
      const node = await this.ensureSubagentPlaceholder(sessionId, scopeSessionId);
      return { subagentId: scopeSessionId, subagentPath: node.path, direction: 'output' };
    }

    const update = message as unknown as Record<string, unknown>;
    if (message.sessionUpdate === 'session_message') {
      const recipient = normalizeSubagentId(update.recipientSessionId);
      if (recipient) {
        const node = await this.findSubagentNode(sessionId, recipient);
        if (node) {
          return { subagentId: recipient, subagentPath: node.path, direction: 'input' };
        }
      }
      const sender = normalizeSubagentId(update.senderSessionId);
      if (sender) {
        const node = await this.findSubagentNode(sessionId, sender);
        if (node) {
          return { subagentId: sender, subagentPath: node.path, direction: 'output' };
        }
      }
    }

    return { subagentId: null, subagentPath: [], direction: 'output' };
  }

  private async findSubagentNode(
    sessionId: string,
    subagentId: string,
  ): Promise<{ path: string[] } | null> {
    const node = await SubagentNode.findOne({ sessionId, subagentId }).lean();
    if (!node) return null;
    return { path: Array.isArray(node.path) ? (node.path as string[]) : [] };
  }

  private cachedSubagentPath(sessionId: string, subagentId: string): string[] | undefined {
    return this.subagentPaths.get(sessionId)?.get(subagentId);
  }

  private rememberSubagentPath(sessionId: string, subagentId: string, path: string[]): void {
    let bySession = this.subagentPaths.get(sessionId);
    if (!bySession) {
      bySession = new Map();
      this.subagentPaths.set(sessionId, bySession);
    }
    bySession.set(subagentId, path);
  }

  /** 乱序兜底：scope 消息先于 announce 时创建占位节点（state/title 空，startedAt=首见时刻）。 */
  private async ensureSubagentPlaceholder(
    sessionId: string,
    subagentId: string,
  ): Promise<{ path: string[] }> {
    const cached = this.cachedSubagentPath(sessionId, subagentId);
    if (cached) return { path: cached };

    const existing = await this.findSubagentNode(sessionId, subagentId);
    if (existing) {
      this.rememberSubagentPath(sessionId, subagentId, existing.path);
      return existing;
    }

    const count = await SubagentNode.countDocuments({ sessionId });
    if (count >= SUBAGENT_MAX_NODES) {
      this.subagentLog.warn(
        { event: 'subagent.limit_exceeded', sessionId, subagentId, count },
        'subagent node limit exceeded, placeholder rejected',
      );
      return { path: [] };
    }

    try {
      await SubagentNode.create({
        sessionId,
        subagentId,
        parentSubagentId: null,
        path: [subagentId],
        title: null,
        description: null,
        state: null,
        stopReason: null,
        cancelSupported: false,
        toolCallId: null,
        cwd: null,
        startedAt: new Date(),
        endedAt: null,
        stateChangedAt: null,
        history: [],
      });
    } catch (error) {
      // 并发 announce/消息：唯一键冲突时以既有节点为准
      const raced = await this.findSubagentNode(sessionId, subagentId);
      if (!raced) throw error;
      this.rememberSubagentPath(sessionId, subagentId, raced.path);
      return raced;
    }

    this.subagentLog.warn(
      { event: 'subagent.placeholder', sessionId, subagentId },
      'subagent message arrived before announce, placeholder created',
    );
    this.rememberSubagentPath(sessionId, subagentId, [subagentId]);
    await this.publishSubagent(sessionId, subagentId);
    return { path: [subagentId] };
  }

  /** `subagent_update` 元事件处理：announce / patch / 终态收敛 / 上限 / 截断。 */
  private async handleSubagentUpdate(
    sessionId: string,
    update: Record<string, unknown>,
    scopeSessionId: string | undefined,
  ): Promise<void> {
    const subagentId = normalizeSubagentId(update.sessionId);
    if (!subagentId) {
      this.subagentLog.warn({ sessionId }, 'dropped subagent_update without valid sessionId');
      return;
    }

    const now = new Date();
    const existing = await SubagentNode.findOne({ sessionId, subagentId }).lean();
    const parent = scopeSessionId
      ? await SubagentNode.findOne({ sessionId, subagentId: scopeSessionId }).lean()
      : null;
    const parentSubagentId = parent
      ? (parent.subagentId as string)
      : null;
    const path = parent
      ? [...(Array.isArray(parent.path) ? (parent.path as string[]) : []), subagentId]
      : existing && Array.isArray(existing.path)
        ? (existing.path as string[])
        : [subagentId];

    if (scopeSessionId && !parent) {
      const mainId = await this.getMainAcpSessionId(sessionId);
      if (scopeSessionId !== mainId) {
        this.subagentLog.warn(
          { event: 'subagent.unknown_parent', sessionId, subagentId, scopeSessionId },
          'subagent parent scope not found, attaching to root',
        );
      }
    }

    if (!existing) {
      const count = await SubagentNode.countDocuments({ sessionId });
      if (count >= SUBAGENT_MAX_NODES) {
        this.subagentLog.warn(
          { event: 'subagent.limit_exceeded', sessionId, subagentId, count },
          'subagent node limit exceeded, node rejected',
        );
        return;
      }

      const doc = this.buildSubagentAnnounceDoc(
        sessionId,
        subagentId,
        update,
        parentSubagentId,
        path,
        now,
      );
      try {
        await SubagentNode.create(doc);
      } catch (error) {
        // 并发占位/重复 announce：落回 patch 路径
        const raced = await SubagentNode.findOne({ sessionId, subagentId }).lean();
        if (!raced) throw error;
        await this.applySubagentPatch(sessionId, subagentId, raced as Record<string, unknown>, update, {
          parentSubagentId,
          path,
          now,
        });
        return;
      }

      this.subagentLog.info(
        {
          event: 'subagent.announce',
          sessionId,
          subagentId,
          state: doc.state ?? null,
          durationMs: 0,
        },
        'subagent announced',
      );
      this.rememberSubagentPath(sessionId, subagentId, path);
      await this.publishSubagent(sessionId, subagentId);
      return;
    }

    await this.applySubagentPatch(sessionId, subagentId, existing as Record<string, unknown>, update, {
      parentSubagentId,
      path,
      now,
    });
  }

  private buildSubagentAnnounceDoc(
    sessionId: string,
    subagentId: string,
    update: Record<string, unknown>,
    parentSubagentId: string | null,
    path: string[],
    now: Date,
  ): Record<string, unknown> {
    const doc: Record<string, unknown> = {
      sessionId,
      subagentId,
      parentSubagentId,
      path,
      title: null,
      description: null,
      state: null,
      stopReason: null,
      cancelSupported: false,
      toolCallId: null,
      cwd: null,
      startedAt: now,
      endedAt: null,
      stateChangedAt: null,
      history: [],
    };

    this.applySubagentField(doc, update, 'title', SUBAGENT_TITLE_MAX_LENGTH, subagentId);
    this.applySubagentField(doc, update, 'description', SUBAGENT_DESCRIPTION_MAX_LENGTH, subagentId);
    this.applySubagentField(doc, update, 'cwd', SUBAGENT_CWD_MAX_LENGTH, subagentId);

    const capabilities = update.capabilities;
    if (capabilities && typeof capabilities === 'object') {
      doc.cancelSupported = (capabilities as Record<string, unknown>).cancel === true;
    }

    const meta = update._meta;
    if (meta && typeof meta === 'object') {
      const toolCallId = normalizeSubagentId(
        (meta as Record<string, unknown>).toolCallId ?? null,
      );
      if (toolCallId) doc.toolCallId = toolCallId.slice(0, SUBAGENT_TOOL_CALL_ID_MAX_LENGTH);
    }

    const state = this.parseSubagentState(update.state, subagentId);
    if (state) {
      doc.state = state.state;
      doc.stopReason = state.stopReason;
      doc.stateChangedAt = now;
      if (state.state === 'idle') doc.endedAt = now;
      doc.history = [{ state: state.state, at: now, ...(state.stopReason ? { detail: state.stopReason } : {}) }];
    }

    return doc;
  }

  private applySubagentPatch(
    sessionId: string,
    subagentId: string,
    existing: Record<string, unknown>,
    update: Record<string, unknown>,
    context: { parentSubagentId: string | null; path: string[]; now: Date },
  ): Promise<void> {
    return this.applySubagentPatchInternal(sessionId, subagentId, existing, update, context);
  }

  private async applySubagentPatchInternal(
    sessionId: string,
    subagentId: string,
    existing: Record<string, unknown>,
    update: Record<string, unknown>,
    context: { parentSubagentId: string | null; path: string[]; now: Date },
  ): Promise<void> {
    const { parentSubagentId, path, now } = context;
    this.rememberSubagentPath(sessionId, subagentId, path);
    const set: Record<string, unknown> = {};
    const unset: Record<string, unknown> = {};

    for (const [field, max] of [
      ['title', SUBAGENT_TITLE_MAX_LENGTH],
      ['description', SUBAGENT_DESCRIPTION_MAX_LENGTH],
      ['cwd', SUBAGENT_CWD_MAX_LENGTH],
    ] as const) {
      if (!(field in update)) continue;
      const value = update[field];
      if (value === null) {
        unset[field] = 1;
      } else if (typeof value === 'string') {
        const truncated = value.slice(0, max);
        if (truncated.length < value.length) {
          this.subagentLog.debug(
            { sessionId, subagentId, field, originalLength: value.length, maxLength: max },
            'subagent field truncated',
          );
        }
        set[field] = truncated;
      }
    }

    if ('capabilities' in update) {
      const capabilities = update.capabilities;
      if (capabilities === null) {
        set.cancelSupported = false;
      } else if (typeof capabilities === 'object') {
        set.cancelSupported = (capabilities as Record<string, unknown>).cancel === true;
      }
    }

    if ('_meta' in update) {
      const meta = update._meta;
      if (meta === null) {
        unset.toolCallId = 1;
      } else if (meta && typeof meta === 'object') {
        const rawToolCallId = (meta as Record<string, unknown>).toolCallId;
        if (rawToolCallId === null) {
          unset.toolCallId = 1;
        } else if (typeof rawToolCallId === 'string' && rawToolCallId.trim()) {
          set.toolCallId = rawToolCallId.slice(0, SUBAGENT_TOOL_CALL_ID_MAX_LENGTH);
        }
      }
    }

    const oldParent = (existing.parentSubagentId as string | null | undefined) ?? null;
    const oldPath = Array.isArray(existing.path) ? (existing.path as string[]) : [];
    const pathChanged = !sameStringArray(oldPath, path) || oldParent !== parentSubagentId;
    if (pathChanged) {
      set.parentSubagentId = parentSubagentId;
      set.path = path;
    }

    const state = this.parseSubagentState(update.state, subagentId);
    let historyEntry: Record<string, unknown> | null = null;
    if (update.state !== undefined) {
      if (update.state === null) {
        if (existing.state !== null || existing.stopReason !== null || existing.endedAt !== null) {
          set.state = null;
          set.stopReason = null;
          set.endedAt = null;
          set.stateChangedAt = now;
        }
      } else if (state) {
        const currentState = (existing.state as string | null | undefined) ?? null;
        const currentStop = (existing.stopReason as string | null | undefined) ?? null;
        const stateChanged =
          currentState !== state.state ||
          (state.state === 'idle' && currentStop !== state.stopReason);
        if (stateChanged) {
          set.state = state.state;
          set.stopReason = state.stopReason;
          set.stateChangedAt = now;
          set.endedAt = state.state === 'idle' ? now : null;
          historyEntry = {
            state: state.state,
            at: now,
            ...(state.stopReason ? { detail: state.stopReason } : {}),
          };
        }
      }
    }

    if (Object.keys(set).length === 0 && Object.keys(unset).length === 0 && !historyEntry) {
      this.subagentLog.debug(
        { event: 'subagent.patch', sessionId, subagentId },
        'subagent patch is a no-op',
      );
      return;
    }

    const op: Record<string, unknown> = {};
    if (Object.keys(set).length) op.$set = set;
    if (Object.keys(unset).length) op.$unset = unset;
    if (historyEntry) {
      op.$push = { history: { $each: [historyEntry], $slice: -SUBAGENT_HISTORY_LIMIT } };
    }
    await SubagentNode.updateOne({ sessionId, subagentId }, op);

    if (pathChanged && oldPath.length > 0) {
      await AcpMessage.updateMany(
        { sessionId, subagentId },
        { $set: { subagentPath: path } },
      );
    }

    this.subagentLog.info(
      {
        event: state?.state === 'idle' ? 'subagent.terminal' : 'subagent.patch',
        sessionId,
        subagentId,
        state: state?.state ?? existing.state ?? null,
        durationMs: Math.max(0, now.getTime() - toDateMillis(existing.startedAt)),
      },
      state?.state === 'idle' ? 'subagent reached terminal state' : 'subagent patched',
    );
    await this.publishSubagent(sessionId, subagentId);
  }

  private applySubagentField(
    doc: Record<string, unknown>,
    update: Record<string, unknown>,
    field: 'title' | 'description' | 'cwd',
    max: number,
    subagentId: string,
  ): void {
    if (!(field in update)) return;
    const value = update[field];
    if (value === null) return;
    if (typeof value !== 'string') return;
    if (value.length > max) {
      this.subagentLog.debug(
        { subagentId, field, originalLength: value.length, maxLength: max },
        'subagent field truncated',
      );
    }
    doc[field] = value.slice(0, max);
  }

  private parseSubagentState(
    raw: unknown,
    subagentId: string,
  ): { state: string; stopReason: string | null } | null {
    if (!raw || typeof raw !== 'object') return null;
    const state = (raw as Record<string, unknown>).state;
    if (typeof state !== 'string' || !SUBAGENT_STATES.has(state)) {
      this.subagentLog.debug({ subagentId, state }, 'ignored non-standard subagent state');
      return null;
    }
    const rawStopReason = (raw as Record<string, unknown>).stopReason;
    const stopReason =
      typeof rawStopReason === 'string'
        ? rawStopReason.slice(0, SUBAGENT_STOP_REASON_MAX_LENGTH)
        : null;
    return { state, stopReason };
  }

  /**
   * scope 归一化：通知级/请求级 sessionId 等于主 ACP 会话 id 时表示主会话流，
   * 必须按主会话流归属（绝不创建 SubagentNode 占位，契约 §2.7 / D10）。
   */
  private async normalizeScopeSessionId(
    sessionId: string,
    scopeSessionId: string | undefined,
  ): Promise<string | undefined> {
    if (!scopeSessionId) return undefined;
    const active = this.sessions.get(sessionId);
    const mainAcpSessionId =
      active?.externalSessionId ?? (await this.getMainAcpSessionId(sessionId));
    if (mainAcpSessionId && scopeSessionId === mainAcpSessionId) return undefined;
    return scopeSessionId;
  }

  private async getMainAcpSessionId(sessionId: string): Promise<string | null> {
    const session = await Session.findById(sessionId).select('externalSessionId').lean();
    const value = (session as { externalSessionId?: unknown } | null)?.externalSessionId;
    return typeof value === 'string' && value ? value : null;
  }

  private async publishSubagent(sessionId: string, subagentId: string): Promise<void> {
    const node = await SubagentNode.findOne({ sessionId, subagentId }).lean();
    if (!node) return;
    await publish('session:subagent', {
      sessionId,
      subagent: mapSubagentNode(node as Record<string, unknown>),
    });
  }

  /**
   * 计划状态归一（SessionPlan 写方唯一）：upsert 原位替换 / remove 删除，
   * 变更经 Redis `session:plan`（`plan:upsert` / `plan:remove`）广播。
   */
  private async handlePlanChange(sessionId: string, message: SessionUpdate): Promise<void> {
    const mutation = normalizePlanUpdate(message);
    if (!mutation) return;

    if (mutation.type === 'remove') {
      const deleted = await SessionPlan.findOneAndDelete({ sessionId, planId: mutation.planId });
      if (!deleted) return;
      await publish('session:plan', {
        type: 'plan:remove',
        sessionId,
        planId: mutation.planId,
      });
      this.logger.debug(
        { event: 'plan.removed', sessionId, planId: mutation.planId },
        'session plan removed',
      );
      return;
    }

    const doc = await SessionPlan.findOneAndUpdate(
      { sessionId, planId: mutation.planId },
      {
        $set: {
          planType: mutation.planType,
          entries: mutation.entries,
          content: mutation.content,
          path: mutation.path,
          raw: mutation.raw,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    const record = (doc ?? {}) as unknown as Record<string, unknown>;
    const plan = toCanonicalPlan(record, mutation, record.updatedAt);
    await publish('session:plan', { type: 'plan:upsert', sessionId, plan });
    this.logger.debug(
      { event: 'plan.upserted', sessionId, planId: plan.planId, planType: plan.planType },
      'session plan upserted',
    );
  }

  /**
   * 压缩快照 upsert（稳定键 `compaction:{compactionId}`）：patch 三态 + chunk 有序合并，
   * 每次变更广播 `session:message`（type=compaction）。
   */
  private async handleCompactionUpdate(sessionId: string, message: SessionUpdate): Promise<void> {
    const record = message as Record<string, unknown>;
    const compactionId = typeof record.compactionId === 'string' ? record.compactionId : '';
    if (!compactionId) return;
    const messageId = `compaction:${compactionId}`;

    const existing = (await AcpMessage.findOne({
      sessionId,
      messageId,
      direction: 'output',
    }).lean()) as { content?: unknown } | null;
    const content = mergeCompactionUpdate(existing?.content, message);
    if (!content) return;

    const doc = await AcpMessage.findOneAndUpdate(
      {
        sessionId,
        messageId,
        direction: 'output',
        'content.sessionUpdate': 'compaction_update',
      },
      {
        $set: {
          type: 'compaction',
          content,
          messageId,
          metadata: { compactionId, status: content.status },
        },
      },
      { upsert: true, new: true },
    );
    const saved = doc.toObject() as Record<string, unknown>;
    await this.publishMessage(sessionId, {
      id: (saved._id as mongoose.Types.ObjectId).toString(),
      direction: 'output',
      type: 'compaction',
      content: JSON.stringify(content),
      metadata: { compactionId, status: content.status },
      messageId,
      createdAt: (saved.createdAt as Date).toISOString(),
    });
    this.logger.debug(
      { event: 'compaction.upserted', sessionId, compactionId, status: content.status },
      'compaction snapshot upserted',
    );
  }

  /** 系统通知追加式落库（不设稳定键）+ 广播 `session:message`（type=notice）。 */
  private async handleNotice(sessionId: string, message: SessionUpdate): Promise<void> {
    const content = normalizeNotice(message);
    if (!content) return;

    const doc = await AcpMessage.create({
      sessionId,
      direction: 'output',
      type: 'notice',
      content,
      metadata: { severity: content.severity },
    });
    const saved = doc.toObject() as Record<string, unknown>;
    await this.publishMessage(sessionId, {
      id: (saved._id as mongoose.Types.ObjectId).toString(),
      direction: 'output',
      type: 'notice',
      content: JSON.stringify(content),
      metadata: { severity: content.severity },
      createdAt: (saved.createdAt as Date).toISOString(),
    });
    this.logger.debug(
      { event: 'notice.recorded', sessionId, severity: content.severity },
      'notice recorded',
    );
  }


  async stopSession(sessionId: string, reason: string): Promise<void> {
    return this.stopSessionWithAck(sessionId, reason);
  }

  /**
   * acp:initial-config:result（契约 §2.39）：初始 mode/model 应用确认结果。
   * 白名单校验（sessionId 非空、status 枚举合法）；任一 failed 写 Session.initialConfigError
   * 并随 session:status extra 下发；全部 applied 时 $unset 该字段。
   */
  async handleInitialConfigResult(data: {
    sessionId?: string;
    modeId?: string;
    modelId?: string;
    modeStatus?: 'applied' | 'failed';
    modelStatus?: 'applied' | 'failed';
    error?: string;
  }): Promise<void> {
    if (
      !data
      || typeof data.sessionId !== 'string'
      || data.sessionId.length === 0
      || data.sessionId.length > INITIAL_CONFIG_SESSION_ID_MAX_LENGTH
    ) {
      this.logger.warn({ sessionId: data.sessionId }, 'dropped initial-config result with invalid sessionId');
      return;
    }
    const validStatus = (value: unknown): boolean =>
      value === undefined || INITIAL_CONFIG_STATUSES.has(value as string);
    if (!validStatus(data.modeStatus) || !validStatus(data.modelStatus)) {
      this.logger.warn(
        { modeStatus: data.modeStatus, modelStatus: data.modelStatus },
        'dropped initial-config result with invalid status',
      );
      return;
    }

    const sessionId = data.sessionId;
    const anyFailed = data.modeStatus === 'failed' || data.modelStatus === 'failed';

    if (!anyFailed) {
      await Session.findByIdAndUpdate(sessionId, { $unset: { initialConfigError: '' } });
      return;
    }

    const initialConfigError: Record<string, unknown> = { at: new Date() };
    if (typeof data.modeId === 'string' && data.modeId.length > 0) {
      initialConfigError.modeId = data.modeId;
    }
    if (typeof data.modelId === 'string' && data.modelId.length > 0) {
      initialConfigError.modelId = data.modelId;
    }
    if (typeof data.error === 'string' && data.error.length > 0) {
      initialConfigError.error = data.error.slice(0, INITIAL_CONFIG_ERROR_MAX_LENGTH);
    }
    await Session.findByIdAndUpdate(sessionId, { initialConfigError });
    const currentStatus = await this.getCurrentSessionStatus(sessionId);
    await this.publishStatus(sessionId, currentStatus, undefined, { initialConfigError });
  }

  async handlePromptStart(sessionId: string): Promise<void> {
    const result = await Session.findOneAndUpdate(
      { _id: sessionId, status: 'idling' },
      { status: 'running' },
    );
    if (result) {
      await this.publishStatus(sessionId, 'running');
    }
  }

  async handlePromptComplete(sessionId: string, stopReason: string): Promise<void> {
    const result = await Session.findOneAndUpdate(
      { _id: sessionId, status: 'running' },
      { status: 'idling', requiresAction: false },
    );
    if (result) {
      // promptCompleted 标记：区分「turn 结束落 idling」与「start 落 idling」，
      // agent-api 据此检测工作流节点会话的空闲停滞（节点未推进但 turn 已结束）
      await this.publishStatus(sessionId, 'idling', undefined, {
        promptCompleted: true,
        requiresAction: false,
      });
    }
  }

  async handleSessionState(
    sessionId: string,
    payload: {
      sessionId: string;
      state: 'idle' | 'running' | 'requires_action';
      stopReason?: string | null;
      protocolVersion: 1 | 2;
    },
  ): Promise<void> {
    if (payload.state === 'running') {
      const result = await Session.findOneAndUpdate(
        {
          _id: sessionId,
          $or: [
            { status: 'idling' },
            { status: 'running', requiresAction: true },
          ],
        },
        { status: 'running', requiresAction: false },
      );
      if (result) {
        await this.publishStatus(sessionId, 'running', undefined, { requiresAction: false });
      }
      return;
    }

    if (payload.state === 'requires_action') {
      const result = await Session.findOneAndUpdate(
        {
          _id: sessionId,
          $or: [
            { status: 'idling' },
            { status: 'running', requiresAction: { $ne: true } },
          ],
        },
        { status: 'running', requiresAction: true },
      );
      if (result) {
        await this.publishStatus(sessionId, 'running', undefined, { requiresAction: true });
      }
      return;
    }

    if (payload.state === 'idle') {
      const result = await Session.findOneAndUpdate(
        { _id: sessionId, status: 'running' },
        { status: 'idling', requiresAction: false },
      );
      if (result) {
        await this.publishStatus(sessionId, 'idling', undefined, {
          promptCompleted: true,
          requiresAction: false,
        });
        return;
      }

      // 若 acp:prompt:complete 先于 acp:session:state 将 status 置为 idling，
      // 仅补清 requiresAction 标记，不得重复发送 promptCompleted: true。
      const cleared = await Session.findOneAndUpdate(
        { _id: sessionId, status: 'idling', requiresAction: true },
        { requiresAction: false },
      );
      if (cleared) {
        await this.publishStatus(sessionId, 'idling', undefined, { requiresAction: false });
      }
      return;
    }

    this.logger.debug({ sessionId, state: payload.state }, 'ignoring unknown acp:session:state');
  }

  private async handleControllerDisconnect(sessionId: string): Promise<void> {
    this.unregisterRelayOwner(sessionId);
    const session = this.sessions.get(sessionId);
    if (session) {
      this.sessions.delete(sessionId);
      this.subagentPaths.delete(sessionId);
      this.pendingInputs.delete(sessionId);
      const socketSessions = this.socketToSessions.get(session.controllerSocket.id);
      if (socketSessions) {
        socketSessions.delete(sessionId);
        if (socketSessions.size === 0) {
          this.socketToSessions.delete(session.controllerSocket.id);
        }
      }
    }

    const result = await Session.findOneAndUpdate(
      { _id: sessionId, status: { $in: ['idling', 'running'] } },
      { status: 'disconnected', disconnectedAt: new Date() },
    );
    if (result) {
      await this.publishStatus(sessionId, 'disconnected');
      return;
    }

    await Session.findOneAndUpdate(
      { _id: sessionId, status: { $nin: ['ended', 'disconnected'] } },
      { status: 'ended', endedAt: new Date() },
    );
    await this.publishStatus(sessionId, 'ended');
  }

  async handleControllerStopped(sessionId: string, reason: string, exitCode?: number): Promise<void> {
    // 会话 ended：交互式 PTY 临时通道一并回收（发 pty:exit(reason=session_ended) + pty:close）
    ptyRelayService.handleSessionEnded(sessionId);
    // Clean up session mapping (idempotent: skip if already cleaned by stopSessionWithAck)
    this.unregisterRelayOwner(sessionId);
    const session = this.sessions.get(sessionId);
    if (session) {
      this.sessions.delete(sessionId);
      this.subagentPaths.delete(sessionId);
      this.pendingInputs.delete(sessionId);
      const socketSessions = this.socketToSessions.get(session.controllerSocket.id);
      if (socketSessions) {
        socketSessions.delete(sessionId);
        if (socketSessions.size === 0) {
          this.socketToSessions.delete(session.controllerSocket.id);
        }
      }
    }

    // 会话处于 connecting（start/resume 进行中）时不落 ended：
    // 此时最终状态由 start/resume 结果决定，无条件置 ended 会造成
    // 「stop 后立即 resume」的 ended→idling 状态抖动。
    // 其他状态下幂等落 ended（stopSessionWithAck 之后重复更新无害）。
    const result = await Session.findOneAndUpdate(
      { _id: sessionId, status: { $ne: 'connecting' } },
      { status: 'ended', endedAt: new Date() },
    );
    if (result) {
      await this.publishStatus(sessionId, 'ended', undefined, { reason });
    }
    const redis = getRedisClient();
    await redis.set(`acp:stop:ack:${sessionId}`, JSON.stringify({ reason, exitCode }), 'EX', STOP_ACK_TTL_SECONDS);
  }

  async handleSocketDisconnect(socketId: string): Promise<void> {
    const socketSessions = this.socketToSessions.get(socketId);
    if (socketSessions) {
      for (const sessionId of socketSessions) {
        await this.handleControllerDisconnect(sessionId);
      }
      this.socketToSessions.delete(socketId);
    }
  }

  /** sessionId 是否归属指定 controller（MCP 转发归属校验） */
  sessionBelongsToController(sessionId: string, controllerId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (session?.controllerId === controllerId) return true;
    // 启动窗口（acp:start/resume 已发出、start:result 未回）内的会话由 relayOwners 覆盖
    return this.relayOwners.get(sessionId) === controllerId;
  }

  /** acp:start/acp:resume 发出时登记 MCP 归属（早于 start:result） */
  private registerRelayOwner(sessionId: string, controllerId: string): void {
    this.relayOwners.set(sessionId, controllerId);
  }

  /** 会话终止/失败/断线时清除 MCP 归属记录 */
  private unregisterRelayOwner(sessionId: string): void {
    this.relayOwners.delete(sessionId);
  }

  private enqueueTerminal<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.terminalQueues.get(sessionId) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(task);
    const safeTail = run.then(() => undefined, () => undefined);
    this.terminalQueues.set(sessionId, safeTail);
    void safeTail.finally(() => {
      if (this.terminalQueues.get(sessionId) === safeTail) {
        this.terminalQueues.delete(sessionId);
      }
    });
    return run;
  }

  /** `acp:terminal:update`：归属校验 + ingress 钳制 + patch upsert。 */
  async handleControllerTerminalUpdate(
    sessionId: string,
    controllerId: string,
    patch: ControllerTerminalPatch,
  ): Promise<boolean> {
    if (!this.sessionBelongsToController(sessionId, controllerId)) {
      this.logger.warn({ sessionId, controllerId }, 'rejected terminal update from non-owner controller');
      return false;
    }
    const sanitized = sanitizeTerminalPatch(patch);
    if (!sanitized) return false;
    if (sanitized.output?.truncated) {
      this.logger.debug(
        { sessionId, terminalId: sanitized.terminalId, bytes: sanitized.output.bytes },
        'terminal output snapshot truncated to tail window',
      );
    }
    await this.enqueueTerminal(sessionId, async () => {
      if (sanitized.toolCallId === undefined) {
        const linked = await acpPersistenceService.findToolCallIdForTerminal(sessionId, sanitized.terminalId);
        if (linked) sanitized.toolCallId = linked;
      }
      await acpPersistenceService.upsertTerminalPatch(sessionId, sanitized);
    });
    return true;
  }

  /** `acp:terminal:output`：归属校验 + ingress 钳制 + 批次追加（发布与持久化解耦）。 */
  async handleControllerTerminalOutput(
    sessionId: string,
    controllerId: string,
    payload: ControllerTerminalOutput,
  ): Promise<boolean> {
    if (!this.sessionBelongsToController(sessionId, controllerId)) {
      this.logger.warn({ sessionId, controllerId }, 'rejected terminal output from non-owner controller');
      return false;
    }
    if (!payload || !isValidTerminalId(payload.terminalId)) {
      return false;
    }
    const seq = Number(payload.seq);
    if (!Number.isFinite(seq) || seq < 0) return false;

    const chunks: string[] = [];
    let droppedChunks = 0;
    for (const chunk of Array.isArray(payload.chunks) ? payload.chunks : []) {
      if (typeof chunk !== 'string' || chunk.length === 0) continue;
      const bytes = sanitizeTerminalChunk(chunk);
      if (!bytes) {
        droppedChunks += 1;
        continue;
      }
      chunks.push(...splitTerminalChunk(bytes));
    }
    if (droppedChunks > 0) {
      this.logger.debug({ sessionId, terminalId: payload.terminalId, droppedChunks }, 'dropped oversize terminal chunks');
    }
    const droppedBytes = Number(payload.droppedBytes);
    await this.enqueueTerminal(sessionId, () =>
      acpPersistenceService.appendTerminalOutput(sessionId, {
        terminalId: payload.terminalId,
        seq,
        chunks,
        droppedBytes: Number.isFinite(droppedBytes) && droppedBytes > 0 ? droppedBytes : undefined,
      }),
    );
    return true;
  }

  /** `session:command acp:terminal:cancel`：置 pending 并定向下发 controller。 */
  async cancelSessionTerminal(params: { requestId: string; sessionId: string; terminalId: string }): Promise<void> {
    const { requestId, sessionId, terminalId } = params;
    if (typeof requestId !== 'string' || typeof sessionId !== 'string'
      || sessionId.length === 0 || !isValidTerminalId(terminalId)) {
      return;
    }
    const session = this.sessions.get(sessionId);
    if (!session) {
      await this.writeTerminalCancelResult(requestId, sessionId, terminalId, false, 'CONTROLLER_UNAVAILABLE', 'controller unavailable');
      return;
    }
    const exists = await SessionTerminal.exists({ sessionId, terminalId });
    if (!exists) {
      await this.writeTerminalCancelResult(requestId, sessionId, terminalId, false, 'TERMINAL_NOT_FOUND', 'terminal not found');
      return;
    }
    const marked = await acpPersistenceService.markTerminalCancelPending(sessionId, terminalId);
    if (!marked) {
      // 已 accepted 的重复取消：不回退终态，但仍按幂等重新下发（result 由后续 CAS 收敛）。
      const existing = await SessionTerminal.findOne({ sessionId, terminalId }).lean();
      if (!existing) {
        await this.writeTerminalCancelResult(requestId, sessionId, terminalId, false, 'TERMINAL_NOT_FOUND', 'terminal not found');
        return;
      }
      if (existing.status === 'exited') {
        await this.writeTerminalCancelResult(requestId, sessionId, terminalId, false, 'TERMINAL_ALREADY_EXITED', 'terminal already exited');
        return;
      }
      if (!existing.cancelable) {
        await this.writeTerminalCancelResult(requestId, sessionId, terminalId, false, 'TERMINAL_NOT_CANCELLABLE', 'terminal is not cancellable');
        return;
      }
    }
    this.logger.info({ sessionId, terminalId, requestId }, 'terminal cancel requested');
    this.trackTerminalCancel(requestId, sessionId, terminalId, session.controllerId);
    session.controllerSocket.emit(
      'acp:terminal:cancel',
      withTraceMeta({ sessionId, terminalId, requestId }),
    );
  }

  /** 登记在途取消请求；30s 后清理（与结果键 TTL 对齐），迟到回执不再被接受。 */
  private trackTerminalCancel(
    requestId: string,
    sessionId: string,
    terminalId: string,
    controllerId: string,
  ): void {
    const previous = this.pendingTerminalCancels.get(requestId);
    if (previous) clearTimeout(previous.timer);
    const timer = setTimeout(() => {
      this.pendingTerminalCancels.delete(requestId);
    }, TERMINAL_CANCEL_RESULT_TTL_SECONDS * 1000);
    timer.unref?.();
    this.pendingTerminalCancels.set(requestId, { sessionId, terminalId, controllerId, timer });
  }

  /** `acp:terminal:cancel:result`：cancelState CAS 收敛 + 结果键 + 事件发布。 */
  async handleTerminalCancelResult(
    payload: TerminalCancelResultPayload,
    controllerId: string,
  ): Promise<boolean> {
    if (!payload || typeof payload.requestId !== 'string' || typeof payload.sessionId !== 'string'
      || typeof payload.terminalId !== 'string' || typeof controllerId !== 'string') {
      return false;
    }
    const pending = this.pendingTerminalCancels.get(payload.requestId);
    const isOwner = Boolean(
      pending
      && pending.sessionId === payload.sessionId
      && pending.terminalId === payload.terminalId
      && pending.controllerId === controllerId
      && this.sessionBelongsToController(payload.sessionId, controllerId),
    );
    if (!pending || !isOwner) {
      this.rejectedTerminalCancelResults += 1;
      this.logger.warn(
        {
          requestId: payload.requestId,
          sessionId: payload.sessionId,
          terminalId: payload.terminalId,
          controllerId,
          rejectedTotal: this.rejectedTerminalCancelResults,
        },
        'rejected terminal cancel result (unknown request or non-owner controller)',
      );
      return false;
    }
    clearTimeout(pending.timer);
    this.pendingTerminalCancels.delete(payload.requestId);

    const success = payload.success === true;
    const errorCode = success
      ? undefined
      : (typeof payload.error?.code === 'string' && payload.error.code.length > 0
          ? payload.error.code.slice(0, 64)
          : 'TERMINAL_CANCEL_REJECTED');
    const message = typeof payload.error?.message === 'string'
      ? payload.error.message.slice(0, 200)
      : undefined;
    await this.enqueueTerminal(payload.sessionId, async () => {
      await acpPersistenceService.finishTerminalCancel(
        payload.sessionId,
        payload.terminalId,
        success,
        errorCode,
        message,
      );
      await this.writeTerminalCancelResult(
        payload.requestId,
        payload.sessionId,
        payload.terminalId,
        success,
        errorCode,
        message,
      );
    });
    this.logger.info({ sessionId: payload.sessionId, terminalId: payload.terminalId, success }, 'terminal cancel result');
    return true;
  }

  private async writeTerminalCancelResult(
    requestId: string,
    sessionId: string,
    terminalId: string,
    success: boolean,
    errorCode?: string,
    message?: string,
  ): Promise<void> {
    const redis = getRedisClient();
    await redis.set(
      `session:terminal:cancel:result:${requestId}`,
      JSON.stringify({ success, sessionId, terminalId, ...(errorCode ? { errorCode } : {}), ...(message ? { message } : {}) }),
      'EX',
      TERMINAL_CANCEL_RESULT_TTL_SECONDS,
    );
  }

  async cancelGeneration(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) return false;

    session.controllerSocket.emit('acp:cancel', withTraceMeta({ sessionId }));
    return true;
  }

  /**
   * 同会话热重建（`CODE_AND_CONVERSATION` 回滚）：瞬态 `idling → running` → emit `acp:rebuild`
   * （全量运行时配置）→ 30s 同步结果 → 成功收敛 `idling` 并写回 `Session.externalSessionId`
   * + Redis 缓存；失败置 `disconnected`（绝不写 `ended`、不覆盖旧 `externalSessionId`）。
   */
  async rebuildSession(
    sessionId: string,
    payload: {
      serverType?: string;
      cwd?: string;
      mcpEndpoint?: { token: string; serverNames: string[] };
      mcpServers?: Array<{ name: string; command: string; args?: string[]; env?: Array<{ name: string; value: string }> }>;
      additionalDirectories?: string[];
      modeId?: string;
      modelId?: string;
      providersSync?: ProvidersSyncPayload;
      systemPrompt?: { mode: 'append'; content: Array<{ type: 'text'; text: string }> };
      context?: {
        systemPrompt?: { mode: 'append'; content: Array<{ type: 'text'; text: string }> };
        prependBlocks?: Array<{ type: 'text'; text: string }>;
      };
      resourceScopeId?: string;
    },
    requestIdParam?: string,
  ): Promise<{ success: boolean; error?: string; acpSessionId?: string }> {
    const requestId = requestIdParam ?? `rebuild_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const active = this.sessions.get(sessionId);
    if (!active) {
      await this.writeRebuildResult(requestId, sessionId, false, { error: 'Session is not active' });
      return { success: false, error: 'Session is not active' };
    }
    const redis = getRedisClient();
    const previous = await Session.findOneAndUpdate(
      { _id: sessionId, status: 'idling' },
      { $set: { status: 'running' } },
      { new: true },
    ).lean();
    if (!previous) {
      await this.writeRebuildResult(requestId, sessionId, false, { error: 'SESSION_NOT_IDLING' });
      return { success: false, error: 'SESSION_NOT_IDLING' };
    }
    await this.publishStatus(sessionId, 'running');

    const sess = previous as { acpServerType?: string; cwd?: string };
    const rebuildPayload: Record<string, unknown> = {
      requestId,
      sessionId,
      serverType: payload.serverType ?? sess.acpServerType ?? 'opencode',
      cwd: payload.cwd ?? sess.cwd ?? '',
    };
    for (const key of ['mcpEndpoint', 'mcpServers', 'additionalDirectories', 'modeId', 'modelId', 'providersSync', 'systemPrompt', 'context'] as const) {
      const value = payload[key];
      if (value !== undefined) rebuildPayload[key] = value;
    }
    const resourceScopeId = nonEmptyString(payload.resourceScopeId);
    if (resourceScopeId) {
      rebuildPayload.resourceScopeId = resourceScopeId;
    }

    const controllerSocket = active.controllerSocket;
    // 先登记 dispatcher / pending 再下发，避免快速回执先于监听器注册而丢失
    this.ensureSocketDispatcher(controllerSocket);
    this.registerRelayOwner(sessionId, active.controllerId);
    const pendingResult = this.registerPendingRequest(
      controllerSocket,
      requestId,
      sessionId,
      'running',
      30_000,
      'ACP rebuild timeout',
      'rebuild',
    );
    controllerSocket.emit('acp:rebuild', withTraceMeta(rebuildPayload));

    try {
      const result = await pendingResult;
      const newAcpSessionId = (result as { acpSessionId?: string }).acpSessionId;
      if (result.success) {
        const update: Record<string, unknown> = { status: 'idling' };
        if (newAcpSessionId) update.externalSessionId = newAcpSessionId;
        await Session.findByIdAndUpdate(sessionId, update);
        if (newAcpSessionId) {
          active.externalSessionId = newAcpSessionId;
          await redis.set(`session:${sessionId}:acpSessionId`, newAcpSessionId, 'EX', EXTERNAL_SESSION_CACHE_TTL);
        }
        await this.publishStatus(sessionId, 'idling');
        await this.writeRebuildResult(requestId, sessionId, true, newAcpSessionId ? { acpSessionId: newAcpSessionId } : {});
        return { success: true, ...(newAcpSessionId ? { acpSessionId: newAcpSessionId } : {}) };
      }

      // 失败：disconnected（非 ended，不吊销 MCP），旧 externalSessionId 保持
      await Session.findByIdAndUpdate(sessionId, { status: 'disconnected' });
      await this.publishStatus(sessionId, 'disconnected', result.error || 'ACP_REBUILD_FAILED');
      await this.writeRebuildResult(requestId, sessionId, false, { error: result.error || 'ACP rebuild failed' });
      return { success: false, error: result.error || 'ACP rebuild failed' };
    } catch (error) {
      this.logger.error({ sessionId, err: error }, 'error rebuilding session');
      await Session.findByIdAndUpdate(sessionId, { status: 'disconnected' });
      await this.publishStatus(sessionId, 'disconnected', 'ACP_REBUILD_FAILED');
      await this.writeRebuildResult(requestId, sessionId, false, { error: (error as Error).message });
      return { success: false, error: (error as Error).message };
    }
  }

  private async writeRebuildResult(
    requestId: string,
    sessionId: string,
    success: boolean,
    extra: Record<string, unknown>,
  ): Promise<void> {
    try {
      const redis = getRedisClient();
      await redis.set(
        `acp:rebuild:${requestId}`,
        JSON.stringify({ requestId, sessionId, success, ...extra }),
        'EX',
        60,
      );
    } catch (err) {
      this.logger.warn({ sessionId, requestId, err }, 'failed to write acp:rebuild result key');
    }
  }

  async resumeSession(
    controllerSocket: Socket,
    sessionId: string,
    externalSessionId: string,
    controllerId: string,
    userId: string,
    cwd: string,
    mcpEndpoint?: { token: string; serverNames: string[] },
    initial?: { modeId?: string; modelId?: string },
    additionalDirectories?: string[],
    providersSync?: ProvidersSyncPayload,
    resourceScopeId?: string,
    context?: { botContext?: string },
  ): Promise<{ success: boolean; error?: string }> {
    const settleStarting = this.trackStarting(sessionId);
    try {
      const sess = await Session.findById(sessionId).lean();
      const acpServerType = sess?.acpServerType ?? 'opencode';
      await Session.findByIdAndUpdate(sessionId, { status: 'connecting' });
      await this.publishStatus(sessionId, 'connecting');

      const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2)}`;

      const resumePayload: Record<string, unknown> = {
        requestId,
        sessionId,
        externalSessionId,
        serverType: acpServerType,
        cwd,
      };
      if (mcpEndpoint) {
        resumePayload.mcpEndpoint = mcpEndpoint;
      }
      // 初始 mode/model 带内下发（bridge 在 acp:initialized 前应用，时序同 acp:start）
      if (initial?.modeId) {
        resumePayload.modeId = initial.modeId;
      }
      if (initial?.modelId) {
        resumePayload.modelId = initial.modelId;
      }
      if (additionalDirectories && additionalDirectories.length > 0) {
        resumePayload.additionalDirectories = additionalDirectories;
      }
      if (providersSync) {
        resumePayload.providersSync = providersSync;
      }
      if (context?.botContext) {
        resumePayload.context = { botContext: context.botContext };
      }
      const scopeId = nonEmptyString(resourceScopeId);
      if (scopeId) {
        resumePayload.resourceScopeId = scopeId;
      }
      controllerSocket.emit('acp:resume', withTraceMeta(resumePayload));
      // 同 acp:start：发出即登记 MCP 归属，覆盖 resume 启动窗口内的 MCP 握手
      this.registerRelayOwner(sessionId, controllerId);

      // Use dispatcher to wait for result (supports concurrent resumes on same socket)
      const payload = await this.registerPendingRequest(controllerSocket, requestId, sessionId, 'connecting', 30000, 'ACP resume timeout');

      if (payload.success) {
        this.sessions.set(sessionId, {
          controllerSocket,
          sessionId,
          controllerId,
          userId,
          externalSessionId: payload.externalSessionId ?? externalSessionId,
        });

        const socketSessions = this.socketToSessions.get(controllerSocket.id) || new Set();
        socketSessions.add(sessionId);
        this.socketToSessions.set(controllerSocket.id, socketSessions);

        const updateData: Record<string, unknown> = { status: 'idling' };
        updateData.modes = payload.modes ?? [];
        if (payload.currentModeId) updateData.currentModeId = payload.currentModeId;
        if (payload.currentModel) updateData.currentModel = payload.currentModel;
        updateData.availableModels = payload.availableModels ?? [];
        if (payload.currentModelId) updateData.currentModelId = payload.currentModelId;
        if (payload.configOptions) updateData.configOptions = payload.configOptions;
        if (payload.promptCapabilities) updateData.promptCapabilities = payload.promptCapabilities;
        if (payload.agentInfo) updateData.agentInfo = payload.agentInfo;
        if (payload.supportsAdditionalDirectories != null) {
          updateData.supportsAdditionalDirectories = payload.supportsAdditionalDirectories;
        }
        if (payload.capabilities) {
          // 旧 controller 不上报时不覆盖历史快照（避免 undefined 抹掉）
          updateData.agentCapabilities = this.capCapabilitiesSnapshot(payload.capabilities);
        }
        if (payload.providerAccessMode) updateData.modelAccessMode = payload.providerAccessMode;
        await Session.findByIdAndUpdate(sessionId, updateData);
        // 认证状态写口径与其他入口同源（D4）
        await applySessionAuthState(sessionId, {
          authRequired: Boolean(payload.authMethods?.length),
          ...(payload.authMethods ? { authMethods: payload.authMethods as unknown as Array<Record<string, unknown>> } : {}),
        });
        await this.refreshSessionCache(sessionId);
        await this.cacheConfigOptions(sessionId, payload.configOptions);
        const statusExtra: Record<string, unknown> = {};
        if (payload.modes?.length) statusExtra.modes = payload.modes;
        if (payload.currentModeId) statusExtra.currentModeId = payload.currentModeId;
        if (payload.currentModel) statusExtra.currentModel = payload.currentModel;
        if (payload.availableModels?.length) statusExtra.availableModels = payload.availableModels;
        if (payload.currentModelId) statusExtra.currentModelId = payload.currentModelId;
        if (payload.configOptions?.length) statusExtra.configOptions = payload.configOptions;
        if (payload.providerAccessMode) statusExtra.providerAccessMode = payload.providerAccessMode;
        await this.publishStatus(sessionId, 'idling', undefined, statusExtra);

        // 补发排队输入必须在状态落库 idling 之后（同 startSession 的竞态防护）
        this.flushPendingInputs(sessionId);

        return { success: true };
      } else {
        this.unregisterRelayOwner(sessionId);
        await Session.findByIdAndUpdate(sessionId, { status: 'ended', endedAt: new Date() });
        await this.publishStatus(sessionId, 'ended', payload.error || 'ACP_RESUME_FAILED');
        return { success: false, error: payload.error || 'ACP resume failed' };
      }
    } catch (error) {
      this.logger.error({ sessionId, err: error }, 'error resuming session');
      this.unregisterRelayOwner(sessionId);
      await Session.findByIdAndUpdate(sessionId, { status: 'ended', endedAt: new Date() });
      await this.publishStatus(sessionId, 'ended', 'ACP_RESUME_FAILED');
      return { success: false, error: (error as Error).message };
    } finally {
      settleStarting();
    }
  }

  /**
   * 会话分叉编排（D4/D5）：复用 acp:start 编排，源 `externalSessionId` 经 Redis → Mongo 回落解析，
   * 以 `acp:fork`（acp:start 同构 + sourceSessionId + forkFromExternalSessionId）下发；
   * 失败统一 `cleanupFailedSession`（删 Session/AcpMessage/SessionPlan + removed），零残留。
   */
  async forkSession(
    controllerSocket: Socket,
    sessionId: string,
    sourceSessionId: string,
    controllerId: string,
    userId: string,
    serverType: string,
    cwd: string,
    mcpEndpoint?: { token: string; serverNames: string[] },
    initial?: { modeId?: string; modelId?: string },
    additionalDirectories?: string[],
    providersSync?: ProvidersSyncPayload,
    resourceScopeId?: string,
  ): Promise<{ success: boolean; error?: string; externalSessionId?: string }> {
    let statusAtStart = 'creating';
    const settleStarting = this.trackStarting(sessionId);
    try {
      const session = await Session.findById(sessionId).lean();
      statusAtStart = session?.status ?? 'creating';

      const forkFromExternalSessionId = await this.getExternalSessionId(sourceSessionId);
      if (!forkFromExternalSessionId) {
        this.logger.warn(
          { event: 'fork.source_unavailable', sessionId, sourceSessionId },
          'fork source external session id unavailable',
        );
        await this.cleanupFailedSession(sessionId, statusAtStart);
        return { success: false, error: 'FORK_SOURCE_UNAVAILABLE' };
      }

      await Session.findByIdAndUpdate(sessionId, { status: 'connecting' });
      await this.publishStatus(sessionId, 'connecting');

      const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const forkPayload: Record<string, unknown> = {
        requestId,
        sessionId,
        sourceSessionId,
        forkFromExternalSessionId,
        serverType,
        cwd,
      };
      if (mcpEndpoint) forkPayload.mcpEndpoint = mcpEndpoint;
      if (initial?.modeId) forkPayload.modeId = initial.modeId;
      if (initial?.modelId) forkPayload.modelId = initial.modelId;
      if (additionalDirectories && additionalDirectories.length > 0) {
        forkPayload.additionalDirectories = additionalDirectories;
      }
      if (providersSync) forkPayload.providersSync = providersSync;
      const scopeId = nonEmptyString(resourceScopeId);
      if (scopeId) forkPayload.resourceScopeId = scopeId;

      this.logger.info(
        { event: 'fork.started', sessionId, sourceSessionId, controllerId },
        'starting ACP fork session',
      );
      controllerSocket.emit('acp:fork', withTraceMeta(forkPayload));
      this.registerRelayOwner(sessionId, controllerId);

      const payload = await this.registerPendingRequest(
        controllerSocket,
        requestId,
        sessionId,
        statusAtStart,
        30000,
        'ACP fork timeout',
      );

      if (payload.success) {
        await this.completeSessionStart({ controllerSocket, sessionId, controllerId, userId, payload });
        this.logger.info({ event: 'fork.created', sessionId, sourceSessionId }, 'fork session created');
        return { success: true, externalSessionId: payload.externalSessionId };
      }

      this.logger.error(
        { event: 'fork.failed', sessionId, sourceSessionId, err: payload.error },
        'fork session failed',
      );
      await this.cleanupFailedSession(sessionId, statusAtStart);
      return { success: false, error: payload.error };
    } catch (error) {
      this.logger.error({ event: 'fork.failed', sessionId, sourceSessionId, err: error }, 'error forking session');
      await this.cleanupFailedSession(sessionId, statusAtStart);
      return { success: false, error: (error as Error).message };
    } finally {
      settleStarting();
    }
  }

  /**
   * 标题回写（best-effort）：能力门控由 agent-api 决策后经 `acp:set-title` 下发；
   * 回执归一化值 ≠ 当前值才写库 + 推送（同值幂等防环），失败仅 warn 不回滚。
   */
  async setSessionTitle(sessionId: string, title: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    session.controllerSocket.emit('acp:set-title', withTraceMeta({ sessionId, title }));
    return true;
  }

  /** `acp:set-title:result` 消费：归一化收敛（防环幂等），失败仅告警。 */
  async handleSetTitleResult(data: {
    sessionId?: unknown;
    success?: unknown;
    title?: unknown;
    error?: unknown;
  }): Promise<void> {
    const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : '';
    if (!sessionId || typeof data.success !== 'boolean') {
      this.logger.warn({ sessionId }, 'invalid set-title result ignored');
      return;
    }
    if (!data.success) {
      this.logger.warn(
        { event: 'set-title.failed', sessionId, err: data.error },
        'acp set-title failed (platform title kept)',
      );
      return;
    }
    const normalized =
      typeof data.title === 'string' ? data.title.trim().slice(0, SESSION_INFO_TITLE_MAX_LENGTH) : '';
    if (!normalized) return;

    const current = await Session.findById(sessionId).lean();
    if (!current) return;
    if ((current as { title?: unknown }).title === normalized) return;

    await Session.findByIdAndUpdate(sessionId, { title: normalized });
    const currentStatus = await this.getCurrentSessionStatus(sessionId);
    await this.publishStatus(sessionId, currentStatus, undefined, { title: normalized });
    this.logger.info({ event: 'set-title.synced', sessionId, titleLength: normalized.length }, 'agent title applied');
  }


  async getExternalSessionId(sessionId: string): Promise<string | null> {
    // Check Redis cache first
    const redis = getRedisClient();
    const cached = await redis.get(`session:${sessionId}:acpSessionId`);
    if (cached) return cached;

    // Fallback to MongoDB
    const session = await Session.findById(sessionId).lean();
    if (session?.externalSessionId) {
      // Re-cache for future use
      await redis.set(
        `session:${sessionId}:acpSessionId`,
        session.externalSessionId,
        'EX',
        EXTERNAL_SESSION_CACHE_TTL,
      );
      return session.externalSessionId;
    }

    return null;
  }

  forwardToController(sessionId: string, message: { type: string; content: string | Record<string, unknown>; parts?: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; checkpointTurnId?: string }): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      // 会话尚未进入 active map（start/resume 进行中）：入队等待补发，不再静默丢弃
      const queue = this.pendingInputs.get(sessionId) ?? [];
      if (queue.length >= 100) {
        this.logger.warn({ sessionId, queueSize: queue.length }, 'pending input queue is full, dropping message');
        return false;
      }
      queue.push(message);
      this.pendingInputs.set(sessionId, queue);
      this.logger.debug({ sessionId, queueSize: queue.length }, 'session not active yet, queued input message');
      return true;
    }

    const rawContent = typeof message.content === 'string'
      ? message.content
      : (message.content as Record<string, unknown>)?.content && typeof (message.content as Record<string, unknown>).content === 'object'
        ? ((message.content as Record<string, unknown>).content as Record<string, unknown>).text as string ?? ''
        : '';

    session.controllerSocket.emit('acp:message', withTraceMeta({
      sessionId,
      message: {
        type: message.type,
        content: rawContent,
        // parts 为有序提示词块（契约 §2.6）；非空时透传，为空不携带（旧报文形状不变）
        ...(message.parts && message.parts.length > 0 ? { parts: message.parts } : {}),
        // 轮次快照关联 id（加性字段；旧控制器忽略即降级 turnMessageId=null）
        ...(message.checkpointTurnId ? { checkpointTurnId: message.checkpointTurnId } : {}),
      },
    }));
    return true;
  }

  /** 会话注册成功后按到达顺序补发排队中的输入消息 */
  private flushPendingInputs(sessionId: string): void {
    const queue = this.pendingInputs.get(sessionId);
    if (!queue || queue.length === 0) return;
    this.pendingInputs.delete(sessionId);
    this.logger.info({ sessionId, count: queue.length }, 'flushing queued input messages');
    for (const message of queue) {
      this.forwardToController(sessionId, message);
    }
  }

  async setMode(sessionId: string, modeId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) return false;

    session.controllerSocket.emit('acp:set-mode', withTraceMeta({ sessionId, modeId }));

    // Optimistic update
    await Session.findByIdAndUpdate(sessionId, { currentModeId: modeId });
    await this.publishStatus(sessionId, 'idling', undefined, { currentModeId: modeId });

    return true;
  }

  async setModel(sessionId: string, modelId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) return false;

    session.controllerSocket.emit('acp:set-model', withTraceMeta({ sessionId, modelId }));

    // Optimistic update
    await Session.findByIdAndUpdate(sessionId, { currentModelId: modelId });
    await this.publishStatus(sessionId, 'idling', undefined, { currentModelId: modelId });

    return true;
  }

  /**
   * acp:providers:sync 定向下发（契约 §2.42）：
   * - 15s per-request ack（requestId 回显）；超时 -> INJECT_TIMEOUT + modelAccessMode=fallback；
   * - 结果收敛写 Session.modelAccessMode 并发布 session:status.providerAccessMode。
   */
  async syncProviders(
    controllerSocket: Socket,
    input: {
      sessionId: string;
      requestId: string;
      mode: 'replace';
      spec: Record<string, unknown>;
    },
  ): Promise<ProvidersSyncResultPayload> {
    const { sessionId, requestId } = input;
    controllerSocket.emit(
      'acp:providers:sync',
      withTraceMeta({ requestId, sessionId, mode: input.mode, spec: input.spec }),
    );
    return new Promise<ProvidersSyncResultPayload>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingProvidersSync.delete(requestId);
        const timeoutResult: ProvidersSyncResultPayload = {
          requestId,
          sessionId,
          success: false,
          injected: false,
          providerAccessMode: 'fallback',
          error: { code: 'INJECT_TIMEOUT', message: 'ACP providers sync timeout' },
        };
        void this.convergeProvidersSync(sessionId, timeoutResult);
        resolve(timeoutResult);
      }, this.providersSyncAckTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      this.pendingProvidersSync.set(requestId, {
        sessionId,
        controllerId: (controllerSocket.data as { controllerId?: string } | undefined)?.controllerId,
        timer,
        resolve,
      });
    });
  }

  /** acp:providers:sync:result 消费：白名单校验 + 清 pending + 收敛写。 */
  async handleProvidersSyncResult(data: unknown, controllerId?: string): Promise<void> {
    const payload = (data ?? {}) as Partial<ProvidersSyncResultPayload>;
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    const reportedSessionId = typeof payload.sessionId === 'string' ? payload.sessionId : '';
    if (!requestId || !reportedSessionId || typeof payload.success !== 'boolean') {
      this.logger.warn({ event: 'acp:providers:sync:result' }, 'invalid providers sync result payload ignored');
      return;
    }
    const pending = this.pendingProvidersSync.get(requestId);
    // 归属校验（P2-1）：pending 命中时以服务端记录的 sessionId 为准，且必须属于当前 socket controller；
    // 未命中（迟到/未知 requestId）时按 DB 中 session.controllerId 与来源 controller 校验，避免伪造跨租户写入。
    if (pending && controllerId && pending.controllerId && pending.controllerId !== controllerId) {
      this.logger.warn({ requestId, sessionId: reportedSessionId, controllerId }, 'providers sync result controller mismatch ignored');
      return;
    }
    if (pending && pending.sessionId !== reportedSessionId) {
      this.logger.warn(
        { requestId, expectedSessionId: pending.sessionId, reportedSessionId },
        'providers sync result session mismatch ignored',
      );
      return;
    }
    let sessionId = pending?.sessionId ?? reportedSessionId;
    if (!pending) {
      if (!controllerId) {
        this.logger.warn({ requestId, sessionId }, 'providers sync late result without controller context ignored');
        return;
      }
      const sessionDoc = await Session.findById(sessionId).select({ controllerId: 1 }).lean();
      if (!sessionDoc || String((sessionDoc as { controllerId?: unknown }).controllerId ?? '') !== controllerId) {
        this.logger.warn({ requestId, sessionId, controllerId }, 'providers sync late result ownership mismatch ignored');
        return;
      }
    }
    sessionId = pending?.sessionId ?? sessionId;
    const normalized: ProvidersSyncResultPayload = {
      requestId,
      sessionId,
      success: payload.success,
      injected: payload.injected === true,
      providerAccessMode:
        payload.providerAccessMode === 'protocol' || payload.providerAccessMode === 'file-sync' || payload.providerAccessMode === 'fallback'
          ? payload.providerAccessMode
          : payload.success
            ? 'protocol'
            : 'fallback',
      appliedProviderIds: Array.isArray(payload.appliedProviderIds)
        ? payload.appliedProviderIds.filter((id): id is string => typeof id === 'string')
        : [],
      ...(payload.error && typeof payload.error === 'object'
        ? {
            error: {
              code: typeof payload.error.code === 'string' ? payload.error.code : 'INJECT_REJECTED',
              message: typeof payload.error.message === 'string' ? payload.error.message.slice(0, 500) : '',
            },
          }
        : {}),
    };
    if (!pending) {
      // 迟到应答：幂等收敛（不覆盖已生效的 protocol 状态）
      await this.convergeProvidersSync(sessionId, normalized, { late: true });
      return;
    }
    clearTimeout(pending.timer);
    this.pendingProvidersSync.delete(requestId);
    pending.resolve(normalized);
    await this.convergeProvidersSync(sessionId, normalized);
  }

  private async convergeProvidersSync(
    sessionId: string,
    payload: ProvidersSyncResultPayload,
    options: { late?: boolean } = {},
  ): Promise<void> {
    try {
      const mode = payload.providerAccessMode ?? (payload.success ? 'protocol' : 'fallback');
      if (options.late) {
        const current = await Session.findById(sessionId).select({ modelAccessMode: 1 }).lean();
        if ((current as { modelAccessMode?: string | null } | null)?.modelAccessMode === 'protocol' && mode !== 'protocol') {
          return;
        }
      }
      await Session.findByIdAndUpdate(sessionId, { modelAccessMode: mode });
      const currentStatus = await this.getCurrentSessionStatus(sessionId);
      await this.publishStatus(sessionId, currentStatus, payload.error?.code, {
        providerAccessMode: mode,
      });
      this.logger.info(
        { sessionId, providerAccessMode: mode, code: payload.error?.code ?? null },
        mode === 'protocol' ? 'providers.sync.acked' : 'providers.sync.fallback',
      );
    } catch (err) {
      this.logger.warn({ sessionId, err }, 'failed to converge providers sync result');
    }
  }

  /** 下发前置失败（controller 离线/载荷缺失）时收敛 fallback，避免会话停在旧状态。 */
  async markProvidersFallback(sessionId: string, errorCode: string): Promise<void> {
    try {
      await Session.findByIdAndUpdate(sessionId, { modelAccessMode: 'fallback' });
      const currentStatus = await this.getCurrentSessionStatus(sessionId);
      await this.publishStatus(sessionId, currentStatus, errorCode, { providerAccessMode: 'fallback' });
    } catch (err) {
      this.logger.warn({ sessionId, err }, 'failed to mark providers fallback');
    }
  }

  /** 会话结束/断线：清理在途 providers sync 等待（只清计时器，迟到应答幂等收敛）。 */
  private clearProvidersSyncPendingForSession(sessionId: string): void {
    for (const [requestId, pending] of this.pendingProvidersSync) {
      if (pending.sessionId !== sessionId) continue;
      clearTimeout(pending.timer);
      this.pendingProvidersSync.delete(requestId);
    }
  }

  async setConfigOption(sessionId: string, configId: string, value: string | boolean): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) return false;

    session.controllerSocket.emit('acp:set-config-option', withTraceMeta({ sessionId, configId, value }));
    this.registerConfigOptionPending(sessionId, configId);
    return true;
  }

  /** 下发配置项后登记回执等待（同 session+configId 重复下发以最后一次计时为准）。 */
  private registerConfigOptionPending(sessionId: string, configId: string): void {
    let byConfig = this.pendingConfigOptions.get(sessionId);
    if (!byConfig) {
      byConfig = new Map();
      this.pendingConfigOptions.set(sessionId, byConfig);
    }
    const existing = byConfig.get(configId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      byConfig?.delete(configId);
      if (byConfig?.size === 0) this.pendingConfigOptions.delete(sessionId);
      void this.publishConfigOptionFailure(sessionId, configId, 'ACP set-config-option timeout');
    }, this.configOptionAckTimeoutMs);
    // 计时器不应阻止进程退出
    if (typeof timer.unref === 'function') timer.unref();
    byConfig.set(configId, timer);
  }

  private clearConfigOptionPending(sessionId: string, configId: string): void {
    const byConfig = this.pendingConfigOptions.get(sessionId);
    if (!byConfig) return;
    const timer = byConfig.get(configId);
    if (timer) clearTimeout(timer);
    byConfig.delete(configId);
    if (byConfig.size === 0) this.pendingConfigOptions.delete(sessionId);
  }

  private async publishConfigOptionFailure(sessionId: string, configId: string, error: string): Promise<void> {
    try {
      const currentStatus = await this.getCurrentSessionStatus(sessionId);
      await this.publishStatus(sessionId, currentStatus, undefined, {
        configOptionError: {
          configId,
          error: error.slice(0, CONFIG_OPTION_ERROR_MAX_LENGTH),
        },
      });
    } catch (err) {
      // 超时计时器以 void 调用：Redis/DB 异常不得成为未捕获 rejection
      this.logger.warn({ sessionId, configId, err }, 'failed to publish config option failure');
    }
  }

  /**
   * `acp:set-config-option:result` 消费（契约 §2.21.1）：
   * - 白名单校验：sessionId/configId 非空、success 布尔，非法整包丢弃 + warn；
   * - 成功：清 pending（快照已由 acp:config-options 链路落库推送，零重复写）；
   * - 失败：清 pending 并发布失败回执（session:status.configOptionError → SSE session_error）。
   */
  async handleSetConfigOptionResult(data: {
    sessionId?: unknown;
    configId?: unknown;
    success?: unknown;
    error?: unknown;
  }): Promise<void> {
    const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : '';
    const configId = typeof data?.configId === 'string' ? data.configId : '';
    if (
      !sessionId || !configId
      || sessionId.length > CONFIG_OPTION_ID_MAX_LENGTH
      || configId.length > CONFIG_OPTION_ID_MAX_LENGTH
      || typeof data.success !== 'boolean'
    ) {
      this.logger.warn(
        { event: 'acp:set-config-option:result', hasSessionId: Boolean(sessionId), hasConfigId: Boolean(configId) },
        'invalid set-config-option result payload ignored',
      );
      return;
    }
    this.clearConfigOptionPending(sessionId, configId);
    if (data.success) return;
    const error = typeof data.error === 'string' && data.error
      ? data.error
      : 'ACP set-config-option failed';
    await this.publishConfigOptionFailure(sessionId, configId, error);
  }

  /** 会话结束/断线时清理该会话的全部回执等待，避免迟到超时误报。 */
  private clearConfigOptionPendingForSession(sessionId: string): void {
    const byConfig = this.pendingConfigOptions.get(sessionId);
    if (!byConfig) return;
    for (const timer of byConfig.values()) clearTimeout(timer);
    this.pendingConfigOptions.delete(sessionId);
  }

  async publishConfigOptions(sessionId: string, configOptions: Array<Record<string, unknown>>): Promise<void> {
    const updateData: Record<string, unknown> = { configOptions };
    const statusExtra: Record<string, unknown> = { configOptions };
    for (const opt of configOptions) {
      const value = (opt.currentValue ?? opt.value) as string | undefined;
      if (opt.category === 'mode' || opt.id === 'mode') {
        if (value) {
          updateData.currentModeId = value;
          statusExtra.currentModeId = value;
        }
      } else if (opt.category === 'model' || opt.id === 'model') {
        if (value) {
          updateData.currentModelId = value;
          statusExtra.currentModelId = value;
        }
      }
    }
    await Session.findByIdAndUpdate(sessionId, updateData);
    await this.cacheConfigOptions(sessionId, configOptions);
    const currentStatus = await this.getCurrentSessionStatus(sessionId);
    await this.publishStatus(sessionId, currentStatus, undefined, Object.keys(statusExtra).length ? statusExtra : undefined);
  }

  private async getCurrentSessionStatus(sessionId: string): Promise<string> {
    const session = await Session.findById(sessionId).lean();
    return (session?.status as string | undefined) ?? 'idling';
  }

  private async cacheConfigOptions(
    sessionId: string,
    configOptions?: Array<Record<string, unknown>>,
  ): Promise<void> {
    if (!configOptions) return;
    const redis = getRedisClient();
    await redis.set(`session:${sessionId}:configOptions`, JSON.stringify(configOptions), 'EX', 86400);
  }

  private async cacheCapabilities(
    sessionId: string,
    capabilities: {
      promptCapabilities?: { image: boolean; audio: boolean; embeddedContext: boolean };
      agentInfo?: { name: string; version?: string };
      authMethods?: Array<{ id: string; kind: string; description?: string; url?: string }>;
      supportsAdditionalDirectories?: boolean;
      authRequired?: boolean;
    },
  ): Promise<void> {
    const redis = getRedisClient();
    const session = await Session.findById(sessionId).lean();
    if (!session) return;
    if (capabilities.promptCapabilities) {
      await redis.set(`session:${sessionId}:promptCapabilities`, JSON.stringify(capabilities.promptCapabilities), 'EX', 86400);
    }
    if (capabilities.agentInfo) {
      await redis.set(`session:${sessionId}:agentInfo`, JSON.stringify(capabilities.agentInfo), 'EX', 86400);
    }
    if (capabilities.authMethods) {
      await redis.set(`session:${sessionId}:authMethods`, JSON.stringify(capabilities.authMethods), 'EX', 86400);
    }
    if (capabilities.authRequired != null) {
      await redis.set(`session:${sessionId}:authRequired`, String(capabilities.authRequired), 'EX', 86400);
    }
    if (capabilities.supportsAdditionalDirectories != null) {
      await redis.set(`session:${sessionId}:supportsAdditionalDirectories`, String(capabilities.supportsAdditionalDirectories), 'EX', 86400);
    }
  }

  private async refreshSessionCache(sessionId: string): Promise<void> {
    const redis = getRedisClient();
    const session = await Session.findById(sessionId).lean();
    if (!session) return;
    if (session.modes) {
      await redis.set(`session:${sessionId}:modes`, JSON.stringify(session.modes), 'EX', 86400);
    }
    if (session.currentModeId) {
      await redis.set(`session:${sessionId}:currentModeId`, session.currentModeId, 'EX', 86400);
    }
    if (session.currentModel) {
      await redis.set(`session:${sessionId}:currentModel`, JSON.stringify(session.currentModel), 'EX', 86400);
    }
    if (session.availableModels) {
      await redis.set(`session:${sessionId}:availableModels`, JSON.stringify(session.availableModels), 'EX', 86400);
    }
    if (session.currentModelId) {
      await redis.set(`session:${sessionId}:currentModelId`, session.currentModelId, 'EX', 86400);
    }
    if (session.configOptions) {
      await redis.set(`session:${sessionId}:configOptions`, JSON.stringify(session.configOptions), 'EX', 86400);
    }
  }

  private async cacheModes(
    sessionId: string,
    modes?: Array<{ id: string; name: string; description?: string }>,
    currentModeId?: string,
    currentModel?: { id: string; name: string; provider?: string },
    availableModels?: Array<{ id: string; name: string; provider?: string }>,
    currentModelId?: string,
  ): Promise<void> {
    const redis = getRedisClient();
    if (modes) {
      await redis.set(`session:${sessionId}:modes`, JSON.stringify(modes), 'EX', 86400);
    }
    if (currentModeId) {
      await redis.set(`session:${sessionId}:currentModeId`, currentModeId, 'EX', 86400);
    }
    if (currentModel) {
      await redis.set(`session:${sessionId}:currentModel`, JSON.stringify(currentModel), 'EX', 86400);
    }
    if (availableModels) {
      await redis.set(`session:${sessionId}:availableModels`, JSON.stringify(availableModels), 'EX', 86400);
    }
    if (currentModelId) {
      await redis.set(`session:${sessionId}:currentModelId`, currentModelId, 'EX', 86400);
    }
  }

  private async publishMessage(sessionId: string, message: Record<string, unknown>): Promise<void> {
    await publish('session:message', {
      sessionId,
      message,
    });
  }

  private async publishStatus(sessionId: string, status: string, error?: string, extra?: Record<string, unknown>): Promise<void> {
    const payload: Record<string, unknown> = { sessionId, status };
    if (error) payload.error = error;
    // 幂等键源头：会话内单调序号（删除前由调用方经 extra.statusSeq 显式带入）。
    // 文档已删除 / 不存在时返回 null → 不携带字段，agent-api 跳过入站（宁漏勿重）。
    const statusSeq =
      typeof extra?.statusSeq === 'number' ? extra.statusSeq : await nextStatusSeq(sessionId);
    if (statusSeq !== null) payload.statusSeq = statusSeq;
    if (extra) {
      if (Array.isArray(extra.modes) && extra.modes.length) payload.modes = extra.modes;
      if (extra.currentModeId) payload.currentModeId = extra.currentModeId;
      if (extra.currentModel) payload.currentModel = extra.currentModel;
      if (Array.isArray(extra.availableModels) && extra.availableModels.length) payload.availableModels = extra.availableModels;
      if (extra.currentModelId) payload.currentModelId = extra.currentModelId;
      if (Array.isArray(extra.configOptions) && extra.configOptions.length) payload.configOptions = extra.configOptions;
      if (extra.promptCompleted === true) payload.promptCompleted = true;
      if (typeof extra.requiresAction === 'boolean') payload.requiresAction = extra.requiresAction;
      if (extra.initialConfigError) payload.initialConfigError = extra.initialConfigError;
      if (typeof extra.title === 'string' && extra.title) payload.title = extra.title;
      if (extra.configOptionError) payload.configOptionError = extra.configOptionError;
      if (typeof extra.providerAccessMode === 'string') payload.providerAccessMode = extra.providerAccessMode;
      if (typeof extra.reason === 'string' && extra.reason) payload.reason = extra.reason;
    }
    await publish('session:status', payload);
  }

  /**
   * Ensure a persistent dispatcher is registered for the given socket.
   * The dispatcher listens for acp:start:result and acp:resume:result,
   * routing by requestId to the correct PendingRequest.
   * This replaces per-call socket.once() which caused race conditions
   * when multiple sessions started concurrently on the same socket.
   */
  ensureSocketDispatcher(socket: Socket): void {
    if (this.socketDispatchers.has(socket.id)) return;
    const dispatcher = new Map<string, PendingRequest>();
    this.socketDispatchers.set(socket.id, dispatcher);

    socket.on('acp:start:result', (payload: { requestId: string; sessionId: string; success: boolean; error?: string; externalSessionId?: string; modes?: Array<{ id: string; name: string; description?: string }>; currentModeId?: string; currentModel?: { id: string; name: string; provider?: string }; availableModels?: Array<{ id: string; name: string; provider?: string }>; currentModelId?: string; configOptions?: Array<Record<string, unknown>>; promptCapabilities?: { image: boolean; audio: boolean; embeddedContext: boolean }; agentInfo?: { name: string; version?: string }; authMethods?: Array<{ id: string; kind: string; description?: string; url?: string }>; supportsAdditionalDirectories?: boolean; providerAccessMode?: 'protocol' | 'file-sync' | 'fallback'; providersInjected?: boolean; contextDelivery?: 'system_prompt' | 'first_message' | 'failed' }) => {
      const pending = dispatcher.get(payload.requestId);
      if (pending) {
        clearTimeout(pending.timeout);
        dispatcher.delete(payload.requestId);
        this.logger.info({ requestId: payload.requestId, sessionId: pending.sessionId, success: payload.success }, 'dispatcher resolved start result');
        pending.resolve(payload);
      } else {
        this.logger.warn({ requestId: payload.requestId }, 'dispatcher: unknown requestId (ignoring)');
        this.reapLateResultOrphan(socket, payload);
      }
    });

    socket.on('acp:resume:result', (payload: { requestId: string; sessionId: string; success: boolean; error?: string; modes?: Array<{ id: string; name: string; description?: string }>; currentModeId?: string; currentModel?: { id: string; name: string; provider?: string }; availableModels?: Array<{ id: string; name: string; provider?: string }>; currentModelId?: string; configOptions?: Array<Record<string, unknown>>; promptCapabilities?: { image: boolean; audio: boolean; embeddedContext: boolean }; agentInfo?: { name: string; version?: string }; authMethods?: Array<{ id: string; kind: string; description?: string; url?: string }>; supportsAdditionalDirectories?: boolean; providerAccessMode?: 'protocol' | 'file-sync' | 'fallback'; providersInjected?: boolean }) => {
      const pending = dispatcher.get(payload.requestId);
      if (pending) {
        clearTimeout(pending.timeout);
        dispatcher.delete(payload.requestId);
        this.logger.info({ requestId: payload.requestId, sessionId: pending.sessionId, success: payload.success }, 'dispatcher resolved resume result');
        pending.resolve(payload);
      } else {
        this.logger.warn({ requestId: payload.requestId }, 'dispatcher: unknown requestId (ignoring)');
        this.reapLateResultOrphan(socket, payload);
      }
    });

    socket.on('acp:fork:result', (payload: { requestId: string; sessionId: string; success: boolean }) => {
      const pending = dispatcher.get(payload.requestId);
      if (pending) {
        clearTimeout(pending.timeout);
        dispatcher.delete(payload.requestId);
        this.logger.info({ requestId: payload.requestId, sessionId: pending.sessionId, success: payload.success }, 'dispatcher resolved fork result');
        pending.resolve(payload as never);
      } else {
        this.logger.warn({ requestId: payload.requestId }, 'dispatcher: unknown fork requestId (ignoring)');
        this.reapLateResultOrphan(socket, payload);
      }
    });

    // 同会话热重建结果（acp:rebuild:result）：与 start/resume 同 dispatcher 收敛
    socket.on('acp:rebuild:result', (payload: { requestId: string; sessionId: string; success: boolean; acpSessionId?: string; error?: string }) => {
      const pending = dispatcher.get(payload.requestId);
      if (pending) {
        clearTimeout(pending.timeout);
        dispatcher.delete(payload.requestId);
        this.logger.info({ requestId: payload.requestId, sessionId: pending.sessionId, success: payload.success }, 'dispatcher resolved rebuild result');
        pending.resolve(payload as never);
      } else {
        this.logger.warn({ requestId: payload.requestId }, 'dispatcher: unknown rebuild requestId (ignoring)');
      }
    });

    socket.on('disconnect', () => {
      // Fail all pending requests for this socket
      for (const [requestId, pending] of dispatcher) {
        clearTimeout(pending.timeout);
        this.logger.info({ requestId, sessionId: pending.sessionId }, 'socket disconnected, failing pending request');
        // 热重建失败语义：不写 ended（由 agent-api 兜底 acp:resume），仅收敛失败
        if (pending.kind !== 'rebuild') {
          this.cleanupFailedSession(pending.sessionId, pending.statusAtStart);
        }
        pending.resolve({ success: false, error: 'Controller socket disconnected' });
      }
      dispatcher.clear();
      this.socketDispatchers.delete(socket.id);
    });
  }

  /**
   * 迟到的 start/resume 结果收割：requestId 已因超时被移除（unknown），若 controller 侧
   * 进程实际拉起成功（success=true）且会话无活跃映射、无在途 start/resume，
   * 该进程已成孤儿——通知 controller 停掉，避免泄漏。
   * 有在途 start/resume 时不收割：新 bridge 建立时会先停掉同 sessionId 的旧 bridge。
   */
  private reapLateResultOrphan(socket: Socket, payload: { sessionId: string; success: boolean }): void {
    if (!payload.success) return;
    if (this.sessions.has(payload.sessionId) || this.startingSessions.has(payload.sessionId)) return;
    this.logger.warn({ sessionId: payload.sessionId }, 'late successful start/resume result with no active session, reaping orphan process');
    socket.emit('acp:stop', withTraceMeta({ sessionId: payload.sessionId }));
  }

  /**
   * Register a pending start/resume request in the dispatcher for the given socket.
   */
  private registerPendingRequest(
    socket: Socket,
    requestId: string,
    sessionId: string,
    statusAtStart: string,
    timeoutMs: number,
    timeoutMessage?: string,
    kind: 'start' | 'resume' | 'rebuild' = 'start',
  ): Promise<{ success: boolean; error?: string; externalSessionId?: string; modes?: Array<{ id: string; name: string; description?: string }>; currentModeId?: string; currentModel?: { id: string; name: string; provider?: string }; availableModels?: Array<{ id: string; name: string; provider?: string }>; currentModelId?: string; configOptions?: Array<Record<string, unknown>>; promptCapabilities?: { image: boolean; audio: boolean; embeddedContext: boolean }; agentInfo?: { name: string; version?: string }; authMethods?: Array<{ id: string; kind: string; description?: string; url?: string }>; supportsAdditionalDirectories?: boolean; capabilities?: Record<string, unknown>; providerAccessMode?: 'protocol' | 'file-sync' | 'fallback'; providersInjected?: boolean; contextDelivery?: 'system_prompt' | 'first_message' | 'failed' }> {
    this.ensureSocketDispatcher(socket);
    const dispatcher = this.socketDispatchers.get(socket.id)!;
    return new Promise((resolve) => {
      const pending: PendingRequest = {
        requestId,
        resolve,
        timeout: undefined as unknown as ReturnType<typeof setTimeout>,
        sessionId,
        statusAtStart,
        controllerId: socket.data?.controllerId,
        kind,
      };
      pending.timeout = setTimeout(
        () => this.handlePendingTimeout(dispatcher, pending, timeoutMs, timeoutMessage),
        timeoutMs,
      );
      dispatcher.set(requestId, pending);
    });
  }

  /**
   * start/resume 超时守卫：登录进行中（注册表命中）时不结算，改为重新挂起（受绝对上限约束），
   * 由 agent-gear 在登录结束后上抛的真实结果事件结算，避免「登录成功前就判超时」。
   */
  private handlePendingTimeout(
    dispatcher: Map<string, PendingRequest>,
    pending: PendingRequest,
    timeoutMs: number,
    timeoutMessage?: string,
  ): void {
    const loginPending = pending.controllerId
      ? this.registry.pendingFor(pending.controllerId)
      : undefined;

    if (loginPending) {
      const remaining = loginPending.deadlineMs - Date.now();
      if (remaining > 0) {
        pending.timeout = setTimeout(
          () => this.handlePendingTimeout(dispatcher, pending, timeoutMs, timeoutMessage),
          Math.min(timeoutMs, remaining),
        );
        return;
      }
      this.logger.warn({ sessionId: pending.sessionId, requestId: pending.requestId }, 'login guard deadline exceeded, forcing settle');
    } else {
      this.logger.warn({ sessionId: pending.sessionId, requestId: pending.requestId, timeoutMs }, 'ACP start timeout');
    }

    dispatcher.delete(pending.requestId);
    if (pending.kind === 'rebuild') {
      // 热重建超时：disconnected（不写 ended、不吊销 MCP），由 agent-api 兜底 resume
      void this.publishStatus(pending.sessionId, 'disconnected', timeoutMessage ?? 'ACP rebuild timeout');
    } else {
      this.cleanupFailedSession(pending.sessionId, pending.statusAtStart);
    }
    pending.resolve({ success: false, error: timeoutMessage ?? 'ACP start timeout' });
  }

  /**
   * Stop a session with ack guarantee: emit acp:stop with ackRequired,
   * wait for acp:stopped ack, retry once on timeout.
   */
  async stopSessionWithAck(sessionId: string, reason: string): Promise<void> {
    let session = this.sessions.get(sessionId);
    if (!session) {
      // start/resume 在途：sessions Map 尚未写入。等待其结算后重查，
      // 避免把「启动中」误判为「controller 离线」而只写 pending（在线时永不补做，进程泄漏）
      const inFlight = this.startingSessions.get(sessionId);
      if (inFlight) {
        this.logger.info({ sessionId }, 'stop requested while start/resume in-flight, waiting for it to settle');
        await inFlight;
        session = this.sessions.get(sessionId);
      }
    }
    if (!session) {
      // Controller 离线（无活跃映射）：记录 pending，待 controller 重连后 reconcile 补做
      const doc = await Session.findById(sessionId).lean();
      if (doc?.controllerId) {
        this.logger.info({ sessionId, controllerId: doc.controllerId }, 'session not active (controller offline), recording stop as pending');
        const redis = getRedisClient();
        await redis.lpush(`acp:stop:pending:${doc.controllerId}`, sessionId);
        await redis.expire(`acp:stop:pending:${doc.controllerId}`, 86400);
      }
      return;
    }

    const controllerSocket = session.controllerSocket;

    // Clean up session mapping immediately
    this.unregisterRelayOwner(sessionId);
    this.clearConfigOptionPendingForSession(sessionId);
    this.clearProvidersSyncPendingForSession(sessionId);
    this.sessions.delete(sessionId);
    this.subagentPaths.delete(sessionId);
    this.pendingInputs.delete(sessionId);
    const socketSessions = this.socketToSessions.get(controllerSocket.id);
    if (socketSessions) {
      socketSessions.delete(sessionId);
      if (socketSessions.size === 0) {
        this.socketToSessions.delete(controllerSocket.id);
      }
    }

    // Update session status
    await Session.findByIdAndUpdate(sessionId, {
      status: 'ended',
      endedAt: new Date(),
    });
    await this.publishStatus(sessionId, 'ended', undefined, { reason });

    // Send acp:stop with ackRequired and wait for ack
    let ackReceived = false;
    const onStopped = (payload: { sessionId: string; reason: string; killed?: boolean }) => {
      if (payload.sessionId === sessionId) {
        ackReceived = true;
        this.logger.info({ sessionId, reason: payload.reason, killed: payload.killed ?? false }, 'received acp:stopped ack');
      }
    };
    // 用 on + 手动移除：once 会被同 socket 其他 session 的 acp:stopped 消耗，
    // 导致本 session 的 ack 永远等不到而误走超时
    controllerSocket.on('acp:stopped', onStopped);

    for (let attempt = 0; attempt <= STOP_MAX_RETRIES; attempt++) {
      controllerSocket.emit('acp:stop', withTraceMeta({ sessionId, ackRequired: true }));
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => resolve(), STOP_ACK_TIMEOUT_MS);
        const checkAck = () => {
          if (ackReceived) {
            clearTimeout(timeout);
            resolve();
          }
        };
        // Poll for ack
        const poll = setInterval(() => {
          checkAck();
          if (ackReceived) clearInterval(poll);
        }, 100);
        setTimeout(() => clearInterval(poll), STOP_ACK_TIMEOUT_MS + 100);
      });
      if (ackReceived) break;
      this.logger.info({ sessionId, attempt: attempt + 1, maxAttempts: STOP_MAX_RETRIES + 1 }, 'acp:stop ack timeout');
    }

    controllerSocket.off('acp:stopped', onStopped);

    if (!ackReceived) {
      // Controller may be offline — record for pending reconciliation
      this.logger.warn({ sessionId, controllerId: session.controllerId }, 'acp:stop ack not received, recording as pending');
      const redis = getRedisClient();
      await redis.lpush(`acp:stop:pending:${session.controllerId}`, sessionId);
      await redis.expire(`acp:stop:pending:${session.controllerId}`, 86400);
    }
  }

  /**
   * Controller 注册/重连后下发 acp:reconcile（契约见 contracts/agent-controller-websocket.md §3.6）：
   * activeSessionIds 为权威活跃会话（DB 未 ended 会话 ∪ 内存活跃映射），
   * pendingKillSessionIds 来自离线期间积累的 acp:stop:pending 列表（读取后消费删除）。
   * 失败仅记日志，不影响注册流程。
   */
  async reconcileOnRegister(controllerSocket: Socket, controllerId: string): Promise<void> {
    try {
      const redis = getRedisClient();

      const activeSessionIds = new Set<string>();
      for (const session of this.sessions.values()) {
        if (session.controllerId === controllerId) {
          activeSessionIds.add(session.sessionId);
        }
      }
      const docs = await Session.find({ controllerId, status: { $ne: 'ended' } }).lean();
      for (const doc of docs) {
        activeSessionIds.add(String(doc._id));
      }

      const pendingKey = `acp:stop:pending:${controllerId}`;
      const pending = await redis.lrange(pendingKey, 0, -1);
      const pendingKillSessionIds = [...new Set(pending)];
      if (pending.length > 0) {
        await redis.del(pendingKey);
      }

      this.logger.info({ controllerId, active: activeSessionIds.size, pendingKill: pendingKillSessionIds.length }, 'sending acp:reconcile to controller');
      controllerSocket.emit('acp:reconcile', withTraceMeta({
        activeSessionIds: [...activeSessionIds],
        pendingKillSessionIds,
      }));
    } catch (error) {
      this.logger.error({ controllerId, err: error }, 'failed to reconcile controller');
    }
  }
}

function collectTerminalReferences(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectTerminalReferences(item, out);
    return out;
  }
  if (!value || typeof value !== 'object') return out;
  const record = value as Record<string, unknown>;
  if (record.type === 'terminal' && typeof record.terminalId === 'string' && record.terminalId.length > 0) {
    out.add(record.terminalId);
  }
  for (const item of Object.values(record)) collectTerminalReferences(item, out);
  return out;
}

export const acpSessionManager = new ACPSessionManager();
