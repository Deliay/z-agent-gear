import * as acp from '@agentclientprotocol/sdk';
import { EventEmitter } from 'events';
import type { Socket } from 'socket.io-client';
import { AcpSpawner } from './spawner.js';
import {
  CLIENT_CAPABILITIES,
  normalizeCapabilities,
  type AgentCapabilitySnapshot,
} from './capabilities.js';
import { negotiateProtocol } from './adapters/negotiator.js';
import { extractConfigOptions } from './adapters/config-helpers.js';
import type {
  AcpAuthMethodData,
  AcpNormalizedPermissionRequest,
  AcpProtocolAdapter,
  AcpProtocolVersion,
  AcpSessionInitResult,
  AcpSessionRunState,
  AcpUpdateScope,
  AcpSystemPrompt,
  GatewayProviderSpec,
  ProviderAccessMode,
  SessionConfigOptionData,
  SessionTerminalPatch,
} from './adapters/types.js';
import { ProvidersUnsupportedError } from './adapters/types.js';
import { resolvePrepareTypes } from '../harness/env.js';
import { resolveConfiguredCredentials } from '../harness/model-credentials.js';
import { applyModelProvision, projectSpecToProvision } from '../harness/model-providers.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import { withSpan } from '../observability/trace.js';
import { CONTROLLER_VERSION } from '../version.js';
import type { CheckpointCreatedPayload, CheckpointHandler } from '../checkpoint-handler.js';
import type { ScopeManager } from '../scope/scope-manager.js';

export type { SessionConfigOptionData, AcpAuthMethodData, AcpSessionRunState };
export { extractConfigOptions };

/** 问询/授权兜底超时 = controller-api 权威超时 + 5s race 余量（提问 30 分钟 / 权限审批 15 分钟） */
const ELICITATION_FALLBACK_TIMEOUT_MS = 1_805_000;
const PERMISSION_FALLBACK_TIMEOUT_MS = 905_000;

/** 初始 mode/model 应用后回读确认失败时的重试间隔 */
const INITIAL_CONFIG_RETRY_DELAY_MS = 300;
/**
 * 配置应用门上限（Issue #762 / 提案 D6/D14）：同会话 setMode/setModel 在途时，
 * 空闲态首条 prompt 最多等这么久，超时告警后照常投递（永不阻塞用户输入）。
 */
const CONFIG_APPLY_GATE_TIMEOUT_MS = 5_000;
/** 终端输出合并：50ms 时间窗 / 16KiB 字节窗先到先发；单批 ≤64KiB；缓冲硬上限 512KiB。 */
const TERMINAL_MERGE_WINDOW_MS = 50;
const TERMINAL_MERGE_BYTES = 16 * 1024;
const TERMINAL_MAX_BATCH_BYTES = 64 * 1024;
const TERMINAL_MAX_BUFFER_BYTES = 512 * 1024;
/** 启动/恢复注入预算（D5：不阻断会话可用性；超时按 fallback 收敛并异步补写）。 */
const PROVIDERS_START_INJECT_BUDGET_MS = 500;

function initialConfigPendingTimeoutMs(): number {
  const raw = Number(process.env.INITIAL_CONFIG_PENDING_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 10_000;
}

/**
 * ACP v2 `session/prompt` RPC 成功返回后无状态跃迁的宽限窗口（Issue #946）：
 * 缺省/空白/非法回落 1500ms（与 INITIAL_CONFIG_PENDING_TIMEOUT_MS 同风格，不新增 CLI 配置）。
 */
const DEFAULT_ACP_V2_NO_STATE_GRACE_MS = 1_500;
function acpV2NoStateGraceMs(): number {
  const rawValue = process.env.ACP_V2_NO_STATE_GRACE_MS;
  if (rawValue === undefined || rawValue.trim() === '') return DEFAULT_ACP_V2_NO_STATE_GRACE_MS;
  const raw = Number(rawValue);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_ACP_V2_NO_STATE_GRACE_MS;
}

export interface AcpBridgeOptions {
  sessionId: string;
  cwd: string;
  additionalDirectories?: string[];
  mcpServers?: Array<{ name: string; command: string; args?: string[]; env?: Array<{ name: string; value: string }> }>;
  mcpEndpoint?: { token: string; serverNames: string[] };
  /** 本机回环 MCP 端点共享端口（由 local-server 注册时提供） */
  mcpPort?: number;
  /** 会话初始化时应用的工作模式/模型（工作流节点配置；不提供则使用 harness 默认） */
  initialModeId?: string;
  initialModelId?: string;
  /** 可选协议版本上限覆盖（默认读 ACP_MAX_PROTOCOL_VERSION，缺省 2） */
  maxProtocolVersion?: AcpProtocolVersion;
  /** 系统提示词（canonical；仅 Agent 声明 session.systemPrompt 时随 session/new/resume 携带） */
  systemPrompt?: AcpSystemPrompt;
  /** 跨 Harness 会话接力交接包（Issue #726）：initialize 后按实际能力裁决注入形态 */
  handoffPack?: string;
  /** 常驻 Bot 上下文（Issue #889）：单通道注入，与 handoffPack 共享 contextDelivery 语义 */
  botContext?: string;
  /** 平台模型网关 Provider 注入载荷（`acp:start`/`acp:resume` 随会话下发）。 */
  providersSync?: { enabled: boolean; spec?: GatewayProviderSpec };
  /** 回退文件重写落点（测试注入临时目录；缺省走 harness 默认路径）。 */
  harnessModelPaths?: {
    configDir?: string;
    dshHome?: string;
    statePath?: string;
  };
  /** 注入 logger（测试用）；缺省进程级单例，`component: 'acp-bridge'` + `sessionId` 字段化。 */
  logger?: ObservationLogger;
  /** 轮次快照执行器（`acp:rebuild` 后仍需继续按轮捕获）。 */
  checkpointHandler?: CheckpointHandler;
  /** 快照捕获路径（缺省 = cwd）。 */
  checkpointPath?: string;
  /** 快照捕获成功上报回调（交 socketio-client 发 `git:checkpoint:created`）。 */
  onCheckpointCreated?: (payload: CheckpointCreatedPayload) => void;
  /** 回滚上下文（systemPrompt 能力位命中时与原始 systemPrompt 拼接；未命中走首轮前置注入）。 */
  rollbackContextPrompt?: AcpSystemPrompt;
  /** 回滚上下文首轮前置注入块（wire 级，一次性清空，不产生消息）。 */
  prependContextBlocks?: Array<{ type: 'text'; text: string }>;
  /** 资源进程域 ID（acp:start/resume/fork/rebuild 可选透传）。 */
  resourceScopeId?: string;
  /** 资源进程域管理器（默认 spawner 路径透传；测试可注入 fake）。 */
  scopeManager?: Pick<ScopeManager, 'buildScopeEnv' | 'getCgroupPath' | 'getRuntime'>;
}

interface QueuedInput {
  type: string;
  content: string;
  attachments?: Array<Record<string, unknown>>;
  /** 有序提示词块（2.17.0 多片段输入）；非空时按序组装 ContentBlock，忽略 content 文本块 */
  parts?: AcpPromptPart[];
  /** 该轮 input 消息平台 id（来自 `acp:message.checkpointTurnId`） */
  checkpointTurnId?: string;
}

/**
 * 单派发所有权令牌（Issue #946）：所有异步完成/失败/定时器路径都必须按
 * `dispatchId`/对象身份校验令牌，旧周期的迟到回调不得释放新周期所有权或误 drain。
 */
interface PromptDispatchToken {
  dispatchId: number;
  message: QueuedInput;
  rpcSettled: boolean;
  stateProgressObserved: boolean;
  noStateGraceTimer: ReturnType<typeof setTimeout> | null;
}

/** acp:message parts 元素（契约 agent-session-websocket.md §2.6 AcpPromptPart） */
export interface AcpPromptPart {
  type: 'text' | 'image' | 'audio' | 'resource' | 'resource_link';
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
  name?: string;
  title?: string;
  description?: string;
  size?: number;
}

export interface AcpInitializedPayload {
  sessionId: string;
  acpSessionId: string | null;
  modes: Array<{ id: string; name: string; description?: string }>;
  currentModeId: string | null;
  currentModel: { id: string; name: string; provider?: string } | null;
  availableModels: Array<{ id: string; name: string; provider?: string }>;
  currentModelId: string | null;
  configOptions: SessionConfigOptionData[];
  promptCapabilities: { image: boolean; audio: boolean; embeddedContext: boolean } | null;
  agentInfo: { name: string; version?: string | null } | null;
  authMethods: AcpAuthMethodData[];
  supportsAdditionalDirectories: boolean;
  protocolVersion?: number | null;
  /** 能力快照（Agent 声明 × 平台支持归一化结果） */
  capabilities: AgentCapabilitySnapshot;
  /** 是否经 `providers/*` 注入成功 */
  providersInjected?: boolean;
  /** 会话模型接入方式终值 */
  providerAccessMode?: ProviderAccessMode;
  /** 交接上下文注入形态（仅交接启动携带；非交接启动不输出） */
  contextDelivery?: 'system_prompt' | 'first_message' | 'failed';
}

interface TerminalOutputState {
  buffer: Buffer;
  droppedBytes: number;
  seq: number;
  timer: ReturnType<typeof setTimeout> | null;
  cancelable: boolean;
  status: 'running' | 'exited';
}

function toMcpServers(servers: AcpBridgeOptions['mcpServers']): acp.McpServer[] {
  return (servers ?? []).map((s) => ({
    name: s.name,
    command: s.command,
    args: s.args ?? [],
    env: s.env ?? [],
  }));
}

// Sanitized, token-free summary of the MCP servers about to be sent to the
// agent, so launch failures are diagnosable from local logs alone.
function describeMcpServersForLog(servers: acp.McpServer[]): string {
  if (servers.length === 0) return 'none';
  return servers.map((s) => {
    if ('url' in s) {
      const headerNames = (s.headers ?? []).map((h) => h.name).join('+');
      return `${s.name}(type=${(s as { type?: string }).type ?? 'http'}, url=${s.url}${headerNames ? `, headers=${headerNames}` : ''})`;
    }
    return `${s.name}(type=stdio, cmd=${(s as { command?: string }).command})`;
  }).join(' ');
}

function toMcpEndpointServers(
  mcpEndpoint: NonNullable<AcpBridgeOptions['mcpEndpoint']>,
  sessionId: string,
  port: number,
): acp.McpServer[] {
  // Fail loudly with a diagnosable message instead of a raw TypeError when the
  // upstream payload drifts from the contract (serverNames is required).
  if (!Array.isArray(mcpEndpoint.serverNames) || mcpEndpoint.serverNames.length === 0) {
    throw new Error(
      `Invalid mcpEndpoint payload: "serverNames" must be a non-empty array ` +
      `(received: ${JSON.stringify(mcpEndpoint.serverNames)})`,
    );
  }
  // Never emit a loopback URL with a zero/negative port (invalid): fail loudly so
  // the launch fails diagnosably instead of silently wiring a broken MCP address.
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(
      `Invalid MCP loopback port: ${JSON.stringify(port)}. The local MCP endpoint must be listening before session launch.`,
    );
  }
  const headers: acp.HttpHeader[] = [{ name: 'Authorization', value: `Bearer ${mcpEndpoint.token}` }];
  // Each assembled server gets its own loopback URL so the entry point can
  // route standard MCP clients (which never send a serverName param) correctly.
  return mcpEndpoint.serverNames.map((name) => ({
    type: 'http' as const,
    name,
    url: `http://127.0.0.1:${port}/mcp/${sessionId}/${encodeURIComponent(name)}`,
    headers,
  }));
}

/**
 * 把 AcpPromptPart 映射为 ACP ContentBlock（契约 §2.6）。
 * 非文本类型与 text/image 同口径保序；未知类型降级为文本块（防御旧上游）。
 */
export function mapPromptPart(part: AcpPromptPart): acp.ContentBlock {
  switch (part.type) {
    case 'image':
      return { type: 'image', data: part.data ?? '', mimeType: part.mimeType ?? 'image/png' };
    case 'audio':
      return { type: 'audio', data: part.data ?? '', mimeType: part.mimeType ?? 'audio/mpeg' };
    case 'resource_link':
      return {
        type: 'resource_link',
        uri: part.uri ?? '',
        name: part.name ?? part.title ?? part.uri ?? '',
        ...(part.title ? { title: part.title } : {}),
        ...(part.description ? { description: part.description } : {}),
        ...(part.mimeType ? { mimeType: part.mimeType } : {}),
        ...(typeof part.size === 'number' ? { size: part.size } : {}),
      };
    case 'resource': {
      const resource = typeof part.text === 'string'
        ? { uri: part.uri ?? '', text: part.text, ...(part.mimeType ? { mimeType: part.mimeType } : {}) }
        : { uri: part.uri ?? '', blob: part.data ?? '', ...(part.mimeType ? { mimeType: part.mimeType } : {}) };
      return { type: 'resource', resource };
    }
    case 'text':
    default:
      return { type: 'text', text: part.text ?? '' };
  }
}

function findConfigByCategory(
  configOptions: SessionConfigOptionData[],
  category: string,
): SessionConfigOptionData | null {
  return configOptions.find((o) => o.category === category) ?? null;
}

function extractConfigModes(
  configOptions: SessionConfigOptionData[],
): { modes: Array<{ id: string; name: string }>; currentModeId: string | null } | null {
  const opt = findConfigByCategory(configOptions, 'mode');
  if (!opt || opt.type !== 'select') return null;
  return {
    modes: opt.options.map((o) => ({ id: o.value, name: o.name ?? o.value })),
    currentModeId: opt.currentValue,
  };
}

function extractConfigModels(
  configOptions: SessionConfigOptionData[],
): {
  availableModels: Array<{ id: string; name: string; provider?: string }>;
  currentModelId: string | null;
  currentModel: { id: string; name: string; provider?: string } | null;
} | null {
  const opt = findConfigByCategory(configOptions, 'model');
  if (!opt || opt.type !== 'select') return null;
  const availableModels = opt.options.map((o) => ({ id: o.value, name: o.name ?? o.value }));
  const currentModelId = opt.currentValue;
  const current = availableModels.find((m) => m.id === currentModelId) ?? null;
  return { availableModels, currentModelId, currentModel: current };
}

export class AcpSessionBridge extends EventEmitter {
  private spawner: AcpSpawner;
  private socket: Socket;
  private sessionId: string;
  private cwd: string;
  private log: ObservationLogger;
  private additionalDirectories: string[];
  private mcpServers: AcpBridgeOptions['mcpServers'];
  private mcpEndpoint: AcpBridgeOptions['mcpEndpoint'];
  private mcpPort: number | undefined;
  private initialModeId: string | undefined;
  private providersSync: { enabled: boolean; spec?: GatewayProviderSpec } | undefined;
  private systemPrompt: AcpSystemPrompt | undefined;
  private harnessModelPaths: AcpBridgeOptions['harnessModelPaths'];
  private providerAccessMode: ProviderAccessMode | undefined;
  private providersInjected = false;
  private initialModelId: string | undefined;
  private handoffPack: string | undefined;
  private botContext: string | undefined;
  private contextDelivery: 'system_prompt' | 'first_message' | 'failed' | undefined;
  private maxProtocolVersion: AcpProtocolVersion | undefined;
  private adapter: AcpProtocolAdapter | null = null;
  private acpSessionId: string | null = null;
  private lastRunState: AcpSessionRunState = 'idle';
  /** 单派发所有权令牌（Issue #946）：同一 bridge 任意时刻至多一个在途派发 */
  private activeDispatch: PromptDispatchToken | null = null;
  private dispatchSeq = 0;
  private inputQueue: QueuedInput[] = [];
  /** 运行期配置应用串行链（#762）：setMode/setModel 依序执行，且作为空闲态首条 prompt 的前置门 */
  private configApplyChain: Promise<void> = Promise.resolve();
  private configApplyInFlight = 0;
  private configGateTimer: ReturnType<typeof setTimeout> | null = null;
  /** 当前配置应用周期 5s 超时后的放行标记（仅豁免 configApplyInFlight === 0 检查） */
  private configGateExpired = false;
  private textChunkBuffer = '';
  private textChunkMessageId: string | null | undefined;
  /** 文本缓冲所属通知级 scope（子会话流）；避免跨主/子会话合并成同一条消息。 */
  private textChunkScopeSessionId: string | undefined;
  private textChunkTimer: ReturnType<typeof setTimeout> | null = null;
  private initializing = false;
  private stopped = false;
  private processExitSubscribed = false;
  /** silent stop（同 sessionId 替换/对账）：后续迟到的 handleError 不得再向服务端发 stopped */
  private silentStop = false;
  private pendingPermissions = new Map<string, {
    resolve: (response: acp.RequestPermissionResponse) => void;
    timeout: NodeJS.Timeout;
  }>();
  private pendingElicitations = new Map<string, {
    resolve: (response: acp.CreateElicitationResponse) => void;
    timeout: NodeJS.Timeout;
    /** url 模式的 elicitationId：用于 Agent 自发 complete 时精确定位 pending 请求 */
    elicitationId?: string;
  }>();
  /** 只读终端流运行期状态（per-terminal 输出合并缓冲 + 取消能力）。 */
  private terminals = new Map<string, TerminalOutputState>();
  /** 初始 mode/model 应用确认结果（契约 §2.39；仅请求过 modeId/modelId 时非空） */
  private initialConfigResult: {
    modeId?: string;
    modelId?: string;
    modeStatus?: 'applied' | 'failed';
    modelStatus?: 'applied' | 'failed';
    error?: string;
  } | null = null;
  /** apply 时缺少可用通道（configOptions 未随 session/new 到达）而挂起等待 config_option_update 的类目 */
  private pendingInitialConfigKinds: Array<'mode' | 'model'> = [];
  private initialConfigPendingTimer: ReturnType<typeof setTimeout> | null = null;
  private initialConfigRetrying = false;
  private initialConfigEmitted = false;
  private checkpointHandler: CheckpointHandler | undefined;
  private checkpointPath: string | undefined;
  private onCheckpointCreated: AcpBridgeOptions['onCheckpointCreated'];
  private rollbackContextPrompt: AcpSystemPrompt | undefined;
  private prependContextBlocks: Array<{ type: 'text'; text: string }>;

  // Capability snapshot from initialize / session/new / resume
  private configOptions: SessionConfigOptionData[] = [];
  private promptCapabilities: AcpInitializedPayload['promptCapabilities'] = null;
  private agentInfo: AcpInitializedPayload['agentInfo'] = null;
  private authMethods: AcpAuthMethodData[] = [];
  /** initialize 返回的 authMethods 原文（契约要求快照 raw 保留对端声明原文，不能存转换后产物） */
  private authMethodsRaw: unknown = null;
  private supportsAdditionalDirectories = false;
  private agentProtocolVersion: number | null = null;
  private agentMcpCapabilities: { http?: boolean | null; sse?: boolean | null } | null = null;
  private agentCapabilitiesRaw: unknown = null;
  private clientCapabilitiesRaw: unknown = CLIENT_CAPABILITIES;

  constructor(socket: Socket, options: AcpBridgeOptions, spawner?: AcpSpawner) {
    super();
    this.socket = socket;
    this.sessionId = options.sessionId;
    this.cwd = options.cwd;
    this.log = options.logger ?? rootLogger.child({ component: 'acp-bridge', sessionId: options.sessionId });
    this.additionalDirectories = options.additionalDirectories ?? [];
    this.mcpServers = options.mcpServers;
    this.mcpEndpoint = options.mcpEndpoint;
    this.mcpPort = options.mcpPort;
    this.initialModeId = options.initialModeId;
    this.initialModelId = options.initialModelId;
    this.maxProtocolVersion = options.maxProtocolVersion;
    this.providersSync = options.providersSync;
    this.systemPrompt = options.systemPrompt;
    this.handoffPack = options.handoffPack;
    this.botContext = options.botContext;
    this.harnessModelPaths = options.harnessModelPaths;
    this.checkpointHandler = options.checkpointHandler;
    this.checkpointPath = options.checkpointPath;
    this.onCheckpointCreated = options.onCheckpointCreated;
    this.rollbackContextPrompt = options.rollbackContextPrompt;
    this.prependContextBlocks = [...(options.prependContextBlocks ?? [])];
    this.resourceScopeId = options.resourceScopeId;
    this.scopeManager = options.scopeManager;
    this.spawner =
      spawner ??
      new AcpSpawner({
        sessionId: options.sessionId,
        cwd: options.cwd,
        ...(options.resourceScopeId ? { resourceScopeId: options.resourceScopeId } : {}),
        ...(options.scopeManager ? { scopeManager: options.scopeManager } : {}),
      });
  }

  private resourceScopeId: string | undefined;
  private scopeManager: AcpBridgeOptions['scopeManager'];

  /**
   * 同步启动子进程；scope 声明但本地无 runtime 等启动失败归一为 SPAWN_FAILED
   * （经 handleError → acp:stopped/error 回执，不静默以普通共享模式脱离）。
   */
  private startSpawnerProcess(): boolean {
    try {
      // acp child spawn：一次 spawn 一个 span（进程事件不逐条开 span）
      withSpan('acp.child.spawn', { sessionId: this.sessionId, cwd: this.cwd }, () => {
        this.spawner.start();
      });
      return true;
    } catch (error) {
      this.initializing = false;
      this.log.error(
        {
          event: 'acp_spawn_failed',
          ...(this.resourceScopeId ? { resourceScopeId: this.resourceScopeId } : {}),
          err: error instanceof Error ? error : new Error(String(error)),
        },
        'acp spawner start failed',
      );
      this.handleError(new Error('SPAWN_FAILED'));
      return false;
    }
  }

  private resolveMcpServers(): acp.McpServer[] {
    if (this.mcpEndpoint) {
      return toMcpEndpointServers(this.mcpEndpoint, this.sessionId, this.mcpPort ?? 0);
    }
    return toMcpServers(this.mcpServers);
  }

  // Log the MCP configuration that is about to be handed to the agent via
  // session/new (or session/resume), and warn when the agent did not
  // advertise the required MCP transport capability in initialize.
  private logMcpServersForSession(method: 'session/new' | 'session/resume', servers: acp.McpServer[]): void {
    this.log.info(
      { event: 'mcp_servers_passed', method, servers: describeMcpServersForLog(servers) },
      'passing MCP servers to agent',
    );
    const httpServers = servers.filter((s) => 'url' in s && (s as { type?: string }).type === 'http');
    if (httpServers.length > 0 && this.agentMcpCapabilities && this.agentMcpCapabilities.http === false) {
      this.log.warn(
        {
          event: 'mcp_http_capability_missing',
          method,
          httpServerCount: httpServers.length,
          httpServerNames: httpServers.map((s) => s.name).join(', '),
        },
        'agent did not advertise mcpCapabilities.http but http MCP servers are being passed',
      );
    }
  }

  async start(): Promise<void> {
    if (this.initializing) return;
    this.initializing = true;

    if (!this.startSpawnerProcess()) return;
    this.subscribeToProcessExit();
    try {
      await this.initConnection();
      const mcpServers = this.resolveMcpServers();
      this.logMcpServersForSession('session/new', mcpServers);
      const result = await this.adapter!.newSession({
        cwd: this.cwd,
        mcpServers,
        additionalDirectories: this.additionalDirectories.length > 0 ? this.additionalDirectories : undefined,
        systemPrompt: this.resolveStartSystemPrompt(),
      });
      this.acpSessionId = result.acpSessionId;
      this.initializing = false;

      this.absorbSessionConfigOptions(result);
      // providers/* 注入：session/new 成功后、首条 prompt 前（失败按会话级回退，不阻断会话）
      await this.applyProvidersSync();
      // 工作流节点配置的初始 mode/model：在首条 prompt 前应用，而非使用 harness 默认设置；
      // initialized payload 须在应用之后构造，携带确认后的生效值而非默认值
      await this.applyInitialModeModel();
      // D8 路径 B：能力未命中时，在 emit('acp:initialized') 前把交接包写入 inputQueue，
      // 由随后的 flushInputQueue() 作为目标会话首条 prompt 下发（重试 1 次，异常 → failed）
      this.enqueueHandoffFallback();
      this.emit('acp:initialized', this.buildInitializedPayload(result));
      this.flushInputQueue();
    } catch (error) {
      this.initializing = false;
      this.handleError(error);
    }
  }

  async resume(externalSessionId: string): Promise<void> {
    if (this.initializing) return;
    this.initializing = true;

    if (!this.startSpawnerProcess()) return;
    this.subscribeToProcessExit();
    try {
      await this.initConnection();
      const mcpServers = this.resolveMcpServers();
      this.logMcpServersForSession('session/resume', mcpServers);
      // replay/state 通知可能先于响应到达：先登记主会话 id 供 scope 归一化。
      this.acpSessionId = externalSessionId;
      const result = await this.adapter!.resumeSession({
        sessionId: externalSessionId,
        cwd: this.cwd,
        mcpServers,
        additionalDirectories: this.additionalDirectories.length > 0 ? this.additionalDirectories : undefined,
        // v2: omit replayFrom (null) so persisted history is not replayed & duplicated,
        // while still honoring current state_update snapshot.
        replayFrom: null,
        systemPrompt: this.resolveStartSystemPrompt(),
      });
      this.initializing = false;

      this.absorbSessionConfigOptions(result);
      await this.applyProvidersSync();
      // 初始 mode/model 在 acp:initialized 之前应用（时序同 start：initialized → resume:result → prompt 补发）
      await this.applyInitialModeModel();
      this.enqueueHandoffFallback();
      this.emit('acp:initialized', this.buildInitializedPayload(result));
      this.flushInputQueue();
    } catch (error) {
      // resumeSession may fail if agent doesn't support session.resume
      // fallback to newSession
      try {
        const result = await this.adapter!.newSession({
          cwd: this.cwd,
          mcpServers: this.resolveMcpServers(),
          additionalDirectories: this.additionalDirectories.length > 0 ? this.additionalDirectories : undefined,
          systemPrompt: this.resolveStartSystemPrompt(),
        });
        this.acpSessionId = result.acpSessionId;
        this.initializing = false;

        this.absorbSessionConfigOptions(result);
        await this.applyProvidersSync();
        await this.applyInitialModeModel();
        this.enqueueHandoffFallback();
        this.emit('acp:initialized', this.buildInitializedPayload(result));
        this.flushInputQueue();
      } catch (fallbackError) {
        this.initializing = false;
        this.handleError(fallbackError);
      }
    }
  }

  /**
   * `session/fork`（整会话分叉，D4）：在**新会话专属** bridge 上执行，
   * 以源 ACP 会话 ID 替代 `session/new`；成功后新会话常驻可续聊。
   * 本期默认不透传 systemPrompt（D8：分叉继承 Agent 侧上下文）。
   */
  async forkSession(sourceExternalSessionId: string): Promise<void> {
    if (this.initializing) return;
    this.initializing = true;

    if (!this.startSpawnerProcess()) return;
    this.subscribeToProcessExit();
    try {
      await this.initConnection();
      const mcpServers = this.resolveMcpServers();
      this.logMcpServersForSession('session/new', mcpServers);
      const result = await this.adapter!.forkSession({
        sessionId: sourceExternalSessionId,
        cwd: this.cwd,
        mcpServers,
        additionalDirectories: this.additionalDirectories.length > 0 ? this.additionalDirectories : undefined,
      });
      this.acpSessionId = result.acpSessionId;
      this.initializing = false;

      this.absorbSessionConfigOptions(result);
      await this.applyProvidersSync();
      await this.applyInitialModeModel();
      this.emit('acp:initialized', this.buildInitializedPayload(result));
      this.flushInputQueue();
    } catch (error) {
      this.initializing = false;
      this.handleError(error);
    }
  }

  /** `session/set_title`：回执为 Agent 存储值（归一化由适配器完成），失败向上抛由调用方 warn。 */
  async setSessionTitle(title: string): Promise<string | null> {
    if (!this.adapter || !this.acpSessionId) {
      throw new Error('ACP session is not initialized');
    }
    return this.adapter.setSessionTitle(this.acpSessionId, title);
  }

  async stop(options: { silent?: boolean } = {}): Promise<void> {
    if (options.silent) this.silentStop = true;
    this.clearActiveDispatch('stop');
    this.inputQueue = [];
    this.clearConfigApplyGate();
    // 会话关闭：所有在途问询/授权必须先同步收敛（在 cancel/closeSession 的 5s race 之前），
    // 否则 race 窗口内 1805s/905s timer 仍可能迟到发 timeout。
    this.settlePendingRequests('session stopped by user');
    this.clearPendingInitialConfig();
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (this.acpSessionId && this.adapter) {
        // 5s timeout for cancel/closeSession to prevent hanging（结束后清理 timer，避免拖住事件循环）
        await Promise.race([
          (async () => {
            await this.adapter!.cancelSession(this.acpSessionId!);
            await this.adapter!.closeSession(this.acpSessionId!);
          })(),
          new Promise<void>((resolve) => { stopTimer = setTimeout(resolve, 5000); }),
        ]);
      }
    } catch { /* ignore */ } finally {
      if (stopTimer) clearTimeout(stopTimer);
    }
    this.flushAllTerminalOutputs();
    this.terminals.clear();
    this.adapter?.close();
    this.adapter = null;
    this.spawner.stop();
    this.emitStopped('user_close', undefined, options.silent);
  }

  /**
   * 轨道 A 专用挂起：停止 ACP 进程组但不关闭会话、不 emit acp:stopped、不吊销 MCP 端点。
   * 进程已不存在视为幂等成功。
   */
  async suspend(): Promise<void> {
    const pid = this.spawner.pid;
    if (!pid && !this.spawner.isRunning()) {
      return;
    }
    if (this.activeDispatch && this.acpSessionId && this.adapter) {
      try {
        await this.adapter.cancelSession(this.acpSessionId);
      } catch {
        // 挂起仍继续清理进程组
      }
    }
    this.clearActiveDispatch('suspend');
    this.inputQueue = [];
    this.clearConfigApplyGate();
    this.settlePendingRequests('session suspended');
    this.clearPendingInitialConfig();
    const closed = this.spawner.closed;
    this.spawner.stop();
    const timedOut = await Promise.race([
      closed.then(() => false),
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(true), 6000);
        timer.unref?.();
      }),
    ]);
    if (timedOut && this.spawner.isRunning()) {
      throw new Error('spawn cleanup timeout');
    }
    this.adapter?.close();
    this.adapter = null;
    this.stopped = true;
  }

  /**
   * 清空 pending 请求：clearTimeout + resolve(cancel) + delete。
   * 问询额外回发 resolved(cancelled)，让服务端待办收敛为 cancelled 而不是等 1805s 超时误标 expired。
   * 同时发出 settled 事件，供 socketio-client 清理 requestId → bridge 映射（避免 Map 单调增长/阻止 GC）。
   */
  private settlePendingRequests(detail: string): void {
    for (const [requestId, pending] of this.pendingElicitations) {
      clearTimeout(pending.timeout);
      this.pendingElicitations.delete(requestId);
      pending.resolve({ action: 'cancel' });
      this.emit('elicitation:settled', requestId);
      this.socket.emit('acp:elicitation:resolved', {
        requestId,
        sessionId: this.sessionId,
        reason: 'cancelled',
        detail: detail.slice(0, 100),
      });
    }

    for (const [requestId, pending] of this.pendingPermissions) {
      clearTimeout(pending.timeout);
      this.pendingPermissions.delete(requestId);
      pending.resolve({ outcome: { outcome: 'cancelled' } });
      this.emit('permission:settled', requestId);
    }
  }

  /** 进程退出（不可恢复）：收敛所有 pending；socket 仍连接时服务端据 cancelled 收敛待办 */
  private subscribeToProcessExit(): void {
    if (this.processExitSubscribed) return;
    this.processExitSubscribed = true;
    this.spawner.closed.then(() => {
      if (this.stopped) return;
      // acp child exit：进程退出收敛一个 span（不逐进程事件开 span）
      withSpan('acp.child.exit', { sessionId: this.sessionId }, () => {
        this.log.warn({ event: 'acp_process_exited' }, 'acp process exited, settling pending requests');
        this.settlePendingRequests('process exited');
      });
    }).catch(() => { /* ignore */ });
  }

  /** 连接断开（可能自动重连）：只收敛 pending，不停止会话进程；重连后可继续使用 */
  settlePendingOnDisconnect(): void {
    if (this.stopped) return;
    this.settlePendingRequests('connection lost');
    // 断连时把已合并的终端批次发出（socket.io 会缓存重连后补发）并释放定时器；
    // 运行期 terminal 状态保留，重连后可继续接收 chunk/取消请求。
    this.flushAllTerminalOutputs();
  }

  cancel(): void {
    if (this.acpSessionId && this.adapter) {
      void this.adapter.cancelSession(this.acpSessionId);
    }
  }

  async setMode(modeId: string): Promise<void> {
    return this.trackConfigApply(async () => {
      if (!this.adapter || !this.acpSessionId) return;
      const modeConfig = findConfigByCategory(this.configOptions, 'mode');
      if (modeConfig) {
        // 配置项通道：Agent 提供 configOptions 时以配置项为准；复用 setConfigOption
        // 以获得响应快照刷新 + acp:config-options 回发（与 acp:set-config-option 行为一致）
        await this.setConfigOption(modeConfig.id, modeId);
        return;
      }
      await this.adapter.setMode(this.acpSessionId, modeId);
    });
  }

  async setModel(modelId: string): Promise<void> {
    return this.trackConfigApply(async () => {
      if (!this.adapter || !this.acpSessionId) return;
      const modelConfig = findConfigByCategory(this.configOptions, 'model');
      if (modelConfig) {
        await this.setConfigOption(modelConfig.id, modelId);
        return;
      }
      // SDK 1.x 已移除 unstable_setSessionModel：无 configOptions 的旧 Agent 无法走配置项通道。
      // 模型切换暂不支持，由上层提示（不保留 unstable 调用）。
      throw new Error('Model switching is not supported: agent does not expose a model config option');
    });
  }

  /**
   * 把运行期配置应用串到同一链上（#762）：
   * - 返回真实 promise 给调用方（保留既有 `acp_set_model_failed` 日志语义）；
   * - 链本身吞掉异常（`then(fn, fn)`），保证「后一个配置应用不会被前一个失败打断」。
   */
  private trackConfigApply<T>(fn: () => Promise<T>): Promise<T> {
    this.configApplyInFlight += 1;
    const run = this.configApplyChain.then(fn, fn);
    this.configApplyChain = run
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        this.configApplyInFlight -= 1;
        if (this.configApplyInFlight <= 0) {
          this.configApplyInFlight = 0;
          // 配置链收敛（成功或失败）归零后清除 5s 放行标记，恢复正常门控并尝试派发
          this.clearConfigApplyGate();
          this.tryStartDispatch();
        }
      });
    return run;
  }

  /**
   * 配置应用门（#762）：同会话 setMode/setModel 在途时，空闲态首条 prompt 先排队，
   * 待配置链收敛（或 5s 上限）后再投递；超时只告警，**永远不阻塞用户输入**。
   * Issue #946：超时仅置 `configGateExpired` 豁免 `configApplyInFlight === 0`，
   * 仍经唯一 `tryStartDispatch` 取得派发所有权（不绕过单所有权约束）。
   */
  private drainAfterConfigApply(): void {
    if (this.stopped || this.configGateTimer || this.configGateExpired) return;
    const timer = setTimeout(() => {
      this.configGateTimer = null;
      this.configGateExpired = true;
      this.log.warn(
        { event: 'acp_config_apply_gate_timeout', sessionId: this.sessionId },
        'acp config apply gate timeout',
      );
      this.tryStartDispatch();
    }, CONFIG_APPLY_GATE_TIMEOUT_MS);
    timer.unref?.();
    this.configGateTimer = timer;
  }

  private clearConfigApplyGate(): void {
    if (this.configGateTimer) {
      clearTimeout(this.configGateTimer);
      this.configGateTimer = null;
    }
    this.configGateExpired = false;
  }

  /**
   * 会话初始化（session/new 之后、首条 prompt 之前）应用工作流节点配置的初始 mode/model。
   * 契约 §2.4「初始模式/模型应用确认」：应用 → 回读确认 → 重试一次 → 结果上报；
   * apply 时缺少可用通道（configOptions 未随响应到达）则挂起，待 config_option_update 补应用。
   */
  private async applyInitialModeModel(): Promise<void> {
    if (!this.initialModeId && !this.initialModelId) return;
    this.initialConfigResult = {
      ...(this.initialModeId ? { modeId: this.initialModeId } : {}),
      ...(this.initialModelId ? { modelId: this.initialModelId } : {}),
    };

    if (this.initialModeId) {
      const error = await this.confirmInitialConfig('mode', this.initialModeId);
      this.recordInitialConfigStatus('mode', error ? 'failed' : 'applied', error);
    }
    if (this.initialModelId) {
      if (findConfigByCategory(this.configOptions, 'model')) {
        const error = await this.confirmInitialConfig('model', this.initialModelId);
        this.recordInitialConfigStatus('model', error ? 'failed' : 'applied', error);
      } else {
        // model 无旧通道可走：不判失败，挂起等待 config_option_update 补应用
        this.pendingInitialConfigKinds.push('model');
      }
    }

    if (this.pendingInitialConfigKinds.length > 0) {
      // 挂起不阻塞会话：initialized 照常发出，结果事件在补确认/超时收敛后补发
      this.armInitialConfigPendingTimeout();
      return;
    }
    this.emitInitialConfigResult();
  }

  /**
   * 应用并回读确认单个初始配置项，失败重试一次；返回 null 表示 confirmed，否则为失败原因。
   * config-option 通道以 set_config_option 响应快照回读（currentValue === 请求值）；
   * 旧 session/setMode 通道（无 config-option）无协议级回读，不抛错即视为 applied。
   */
  private async confirmInitialConfig(kind: 'mode' | 'model', requested: string): Promise<string | null> {
    let lastError = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, INITIAL_CONFIG_RETRY_DELAY_MS));
      }
      try {
        if (kind === 'mode') await this.setMode(requested);
        else await this.setModel(requested);
        const config = findConfigByCategory(this.configOptions, kind);
        if (!config || config.currentValue === requested) {
          this.log.info({ event: 'initial_config_applied', kind, requested }, 'applied initial config');
          return null;
        }
        lastError = `agent confirmed "${config.currentValue ?? 'null'}" instead of "${requested}"`;
      } catch (err) {
        lastError = (err as Error).message;
      }
    }
    this.log.warn(
      { event: 'initial_config_failed', kind, requested, error: lastError },
      'failed to apply initial config',
    );
    return `requested "${requested}": ${lastError}`;
  }

  private recordInitialConfigStatus(
    kind: 'mode' | 'model',
    status: 'applied' | 'failed',
    error?: string | null,
  ): void {
    if (!this.initialConfigResult) return;
    if (kind === 'mode') this.initialConfigResult.modeStatus = status;
    else this.initialConfigResult.modelStatus = status;
    if (status === 'failed' && error) {
      this.initialConfigResult.error = this.initialConfigResult.error
        ? `${this.initialConfigResult.error}; ${kind}: ${error}`
        : `${kind}: ${error}`;
    }
  }

  /** 挂起等待上限：超时后未确认的类目按 failed 收敛（契约 §2.4） */
  private armInitialConfigPendingTimeout(): void {
    if (this.initialConfigPendingTimer) return;
    const timeoutMs = initialConfigPendingTimeoutMs();
    this.initialConfigPendingTimer = setTimeout(() => {
      this.initialConfigPendingTimer = null;
      for (const kind of this.pendingInitialConfigKinds.splice(0)) {
        const requested = kind === 'mode' ? this.initialModeId : this.initialModelId;
        const error = `agent did not expose a ${kind} config option within ${timeoutMs}ms`;
        this.log.warn(
          { event: 'initial_config_timeout', kind, requested, error },
          'failed to apply initial config: config option not exposed',
        );
        this.recordInitialConfigStatus(kind, 'failed', `requested "${requested}": ${error}`);
      }
      this.emitInitialConfigResult();
    }, timeoutMs);
  }

  /** config_option_update 到达后对挂起的类目补应用 + 回读确认；全部收敛时上报结果 */
  private async retryPendingInitialConfig(): Promise<void> {
    if (
      this.initialConfigEmitted ||
      this.initialConfigRetrying ||
      this.pendingInitialConfigKinds.length === 0
    ) return;
    this.initialConfigRetrying = true;
    try {
      for (const kind of this.pendingInitialConfigKinds.splice(0)) {
        const requested = kind === 'mode' ? this.initialModeId : this.initialModelId;
        if (!requested) continue;
        if (!findConfigByCategory(this.configOptions, kind)) {
          // 本次通知仍未暴露对应 category：继续挂起，等待后续通知或超时收敛
          this.pendingInitialConfigKinds.push(kind);
          continue;
        }
        const error = await this.confirmInitialConfig(kind, requested);
        this.recordInitialConfigStatus(kind, error ? 'failed' : 'applied', error);
      }
      if (this.pendingInitialConfigKinds.length === 0) {
        this.emitInitialConfigResult();
      }
    } finally {
      this.initialConfigRetrying = false;
    }
  }

  /** 确认收敛时恰好发送一次 acp:initial-config:result（契约 §2.39） */
  private emitInitialConfigResult(): void {
    if (this.initialConfigEmitted || !this.initialConfigResult) return;
    this.initialConfigEmitted = true;
    if (this.initialConfigPendingTimer) {
      clearTimeout(this.initialConfigPendingTimer);
      this.initialConfigPendingTimer = null;
    }
    const result = this.initialConfigResult;
    this.socket.emit('acp:initial-config:result', {
      sessionId: this.sessionId,
      ...(result.modeId ? { modeId: result.modeId, modeStatus: result.modeStatus } : {}),
      ...(result.modelId ? { modelId: result.modelId, modelStatus: result.modelStatus } : {}),
      ...(result.error ? { error: result.error.slice(0, 200) } : {}),
    });
  }

  /** 会话关闭/初始化失败后不再补发确认结果（语义同 settlePendingRequests） */
  private clearPendingInitialConfig(): void {
    if (this.initialConfigPendingTimer) {
      clearTimeout(this.initialConfigPendingTimer);
      this.initialConfigPendingTimer = null;
    }
    this.pendingInitialConfigKinds = [];
  }

  async setConfigOption(configId: string, value: string | boolean): Promise<acp.SetSessionConfigOptionResponse> {
    if (!this.adapter || !this.acpSessionId) {
      throw new Error('ACP bridge is not initialized');
    }
    // 布尔配置项按本地快照二次归一：兼容旧上游（agent-api 未转换时）传 'true'/'false' 字符串；
    // 无定义信息时维持字符串原样（零回归）。
    const definition = this.configOptions.find((opt) => opt.id === configId);
    const { configOptions, raw } = await this.adapter.setConfigOption({
      sessionId: this.acpSessionId,
      configId,
      value,
      definitionType: definition?.type,
    });
    if (raw.configOptions || configOptions.length > 0) {
      // SDK 1.3.0 / v2：set_config_option 响应携带全量快照，与 config_option_update 通知同源
      this.configOptions = configOptions;
      this.socket.emit('acp:config-options', {
        sessionId: this.sessionId,
        configOptions: this.configOptions,
      });
    }
    return raw;
  }

  async authenticate(methodId: string, input?: Record<string, unknown>): Promise<void> {
    if (!this.adapter) {
      throw new Error('ACP bridge is not initialized');
    }
    await this.adapter.authenticate(methodId, input);
  }

  async logout(): Promise<void> {
    if (!this.adapter) {
      throw new Error('ACP bridge is not initialized');
    }
    await this.adapter.logout();
  }

  async deleteSession(): Promise<void> {
    if (!this.adapter || !this.acpSessionId) {
      throw new Error('ACP bridge is not initialized');
    }
    await this.adapter.deleteSession(this.acpSessionId);
  }

  getConfigOptions(): SessionConfigOptionData[] {
    return this.configOptions;
  }

  getSupportsAdditionalDirectories(): boolean {
    return this.supportsAdditionalDirectories;
  }

  sendInput(message: { type: string; content: string; attachments?: Array<Record<string, unknown>>; parts?: AcpPromptPart[]; checkpointTurnId?: string }): void {
    // Issue #946：所有输入统一入 FIFO 队列，由唯一消费者按序派发（不得绕过单所有权）
    this.inputQueue.push(message);
    this.tryStartDispatch();
  }

  /**
   * 同步检查并取得单派发所有权（Issue #946）：条件判断与 `activeDispatch` 置位之间
   * 没有任何 `await`，所有权取得先于 checkpoint 捕获 / adapter.prompt。
   */
  private tryStartDispatch(options: { ignoreConfigGate?: boolean } = {}): void {
    if (this.stopped) return;
    if (!this.adapter || !this.acpSessionId) return;
    if (this.lastRunState !== 'idle') return;
    if (this.activeDispatch !== null) return;
    if (this.inputQueue.length === 0) return;
    if (!options.ignoreConfigGate && this.configApplyInFlight > 0 && !this.configGateExpired) {
      this.drainAfterConfigApply();
      return;
    }
    const message = this.inputQueue.shift()!;
    const dispatchId = ++this.dispatchSeq;
    const token: PromptDispatchToken = {
      dispatchId,
      message,
      rpcSettled: false,
      stateProgressObserved: false,
      noStateGraceTimer: null,
    };
    this.activeDispatch = token;
    this.log.debug(
      {
        event: 'acp_dispatch_started',
        sessionId: this.sessionId,
        dispatchId,
        queueLength: this.inputQueue.length,
      },
      'acp dispatch started',
    );
    void this.processPrompt(token);
  }

  private isActiveToken(token: PromptDispatchToken): boolean {
    return !this.stopped && this.activeDispatch === token;
  }

  private clearNoStateGraceTimer(token: PromptDispatchToken): void {
    if (token.noStateGraceTimer) {
      clearTimeout(token.noStateGraceTimer);
      token.noStateGraceTimer = null;
    }
  }

  /**
   * 按令牌身份释放派发所有权；令牌不匹配的迟到回调只记 stale 日志，
   * 不触碰当前令牌/队列（Issue #946 防串扰）。
   */
  private completeDispatch(token: PromptDispatchToken, reason: string): boolean {
    this.clearNoStateGraceTimer(token);
    if (this.activeDispatch !== token) {
      this.log.debug(
        {
          event: 'acp_dispatch_stale_completion_ignored',
          sessionId: this.sessionId,
          dispatchId: token.dispatchId,
          reason,
        },
        'stale acp dispatch completion ignored',
      );
      return false;
    }
    this.activeDispatch = null;
    this.log.debug(
      {
        event: 'acp_dispatch_released',
        sessionId: this.sessionId,
        dispatchId: token.dispatchId,
        reason,
      },
      'acp dispatch released',
    );
    return true;
  }

  /** stop/suspend/emitStopped/handleError 清理：取消定时器并使当前令牌失效 */
  private clearActiveDispatch(reason: string): void {
    const token = this.activeDispatch;
    if (!token) return;
    this.clearNoStateGraceTimer(token);
    this.activeDispatch = null;
    this.log.debug(
      {
        event: 'acp_dispatch_released',
        sessionId: this.sessionId,
        dispatchId: token.dispatchId,
        reason,
      },
      'acp dispatch released',
    );
  }

  private handleStateUpdate(update: { state: AcpSessionRunState; stopReason?: string | null }): void {
    if (this.stopped) return;
    const next = update.state;
    if (next === this.lastRunState) {
      // Idempotently ignore duplicate state snapshots (e.g. idle -> idle, running -> running)
      return;
    }

    const prev = this.lastRunState;
    this.lastRunState = next;
    const activeToken = this.activeDispatch;

    // 离开 idle 的边沿：标记已观察到状态跃迁并取消 v2 无状态宽限；不释放所有权
    if (prev === 'idle' && (next === 'running' || next === 'requires_action')) {
      if (activeToken) {
        activeToken.stateProgressObserved = true;
        this.clearNoStateGraceTimer(activeToken);
      }
    }

    if ((prev === 'running' || prev === 'requires_action') && next === 'idle') {
      // 先完成当前令牌终态判定（释放所有权），再刷文本并发出状态/完成事件
      if (activeToken) {
        this.completeDispatch(activeToken, 'state_idle');
      }
      this.flushTextBuffer();
    }

    this.socket.emit('acp:session:state', {
      sessionId: this.sessionId,
      state: next,
      ...(next === 'idle' ? { stopReason: update.stopReason ?? 'end_turn' } : {}),
      protocolVersion: this.adapter?.protocolVersion ?? 1,
    });

    if (prev === 'idle' && next === 'running') {
      this.socket.emit('acp:prompt:start', { sessionId: this.sessionId });
    } else if ((prev === 'running' || prev === 'requires_action') && next === 'idle') {
      this.socket.emit('acp:prompt:complete', {
        sessionId: this.sessionId,
        stopReason: update.stopReason ?? 'end_turn',
      });
      // 事件顺序保证：状态/完成事件先于下一条 prompt 启动
      this.tryStartDispatch();
    }
  }

  /**
   * ACP v2 无状态跃迁兜底（Issue #946）：RPC 成功返回且宽限窗口内无任何状态跃迁时，
   * 仅本地释放派发所有权并 drain，不合成任何外部 `acp:session:state`/`acp:prompt:*` 事件。
   */
  private scheduleNoStateGrace(token: PromptDispatchToken): void {
    if (!this.isActiveToken(token)) return;
    this.clearNoStateGraceTimer(token);
    const graceMs = acpV2NoStateGraceMs();
    const timer = setTimeout(() => {
      token.noStateGraceTimer = null;
      if (!this.isActiveToken(token)) {
        this.completeDispatch(token, 'v2_no_state_transition_stale');
        return;
      }
      if (token.stateProgressObserved || this.lastRunState !== 'idle') return;
      if (!this.completeDispatch(token, 'v2_no_state_transition')) return;
      this.log.info(
        {
          event: 'acp_v2_prompt_completed_without_state_transition',
          sessionId: this.sessionId,
          dispatchId: token.dispatchId,
          graceMs,
        },
        'acp v2 prompt completed without state transition',
      );
      this.tryStartDispatch();
    }, graceMs);
    timer.unref?.();
    token.noStateGraceTimer = timer;
  }

  private async processPrompt(token: PromptDispatchToken): Promise<void> {
    const message = token.message;
    if (!this.adapter || !this.acpSessionId || this.stopped) return;

    if (this.checkpointHandler) {
      await this.captureCheckpoint(message);
      if (!this.isActiveToken(token)) return;
    }

    const prompt: acp.ContentBlock[] = [];
    // 能力位命中时上下文已随 systemPrompt 注入，前置注入仅作为未命中能力的路径 B
    const usePrepend = this.prependContextBlocks.length > 0 && !this.supportsSystemPrompt();
    const prepended = usePrepend ? [...this.prependContextBlocks] : [];
    this.prependContextBlocks = [];
    for (const block of prepended) {
      prompt.push({ type: 'text' as const, text: block.text });
    }
    if (message.parts && message.parts.length > 0) {
      // parts 非空：按序映射（保序），不追加 content 文本块（content 仅为合并文本兼容字段）
      for (const part of message.parts) {
        prompt.push(mapPromptPart(part));
      }
    } else {
      for (const attachment of message.attachments ?? []) {
        prompt.push(attachment as acp.ContentBlock);
      }
      prompt.push({ type: 'text' as const, text: message.content });
    }

    const adapter = this.adapter;
    const acpSessionId = this.acpSessionId;
    if (!adapter || !acpSessionId || !this.isActiveToken(token)) return;

    // session.prompt：一条 prompt 一个 span（流式 chunk 不逐条开 span）
    await withSpan('session.prompt', { sessionId: this.sessionId }, async (span) => {
      let stopReason = 'end_turn';
      try {
        const result = await adapter.prompt({
          sessionId: acpSessionId,
          prompt,
        });
        if (!this.isActiveToken(token)) {
          this.completeDispatch(token, 'rpc_resolved_after_release');
          return;
        }
        if (result.stopReason) {
          stopReason = result.stopReason;
        }
        token.rpcSettled = true;
        if (adapter.protocolVersion === 2) {
          // v2 session/prompt resolves asynchronously with { messageId }; completion
          // normally arrives via state_update(idle); 无状态跃迁时由宽限窗口本地释放
          span.setAttribute('acp.message_id', result.messageId ?? '');
          if (!token.stateProgressObserved && this.lastRunState === 'idle') {
            this.scheduleNoStateGrace(token);
          }
        } else {
          span.setAttribute('acp.stop_reason', stopReason);
          // v1：RPC 返回即轮次结束（adapter 通常已上报 running→idle 边沿并释放过令牌）
          if (this.completeDispatch(token, 'v1_rpc_resolved')) {
            this.tryStartDispatch();
          }
        }
      } catch {
        stopReason = 'error';
        span.setAttribute('acp.stop_reason', stopReason);
        token.rpcSettled = true;
        if (!this.isActiveToken(token)) {
          this.completeDispatch(token, 'rpc_rejected_after_release');
          return;
        }
        if (adapter.protocolVersion === 2) {
          this.completeDispatch(token, 'v2_rpc_rejected');
          if (this.lastRunState !== 'idle') {
            this.handleStateUpdate({ state: 'idle', stopReason: 'error' });
          } else if (!this.stopped) {
            this.socket.emit('acp:prompt:start', { sessionId: this.sessionId });
            this.socket.emit('acp:prompt:complete', { sessionId: this.sessionId, stopReason: 'error' });
            this.tryStartDispatch();
          }
        } else if (this.completeDispatch(token, 'v1_rpc_rejected')) {
          this.tryStartDispatch();
        }
      }
    });
  }

  /**
   * 轮次快照捕获（`processPrompt` 出队执行前；best-effort，失败/超时静默不阻塞 prompt）。
   */
  private async captureCheckpoint(message: QueuedInput): Promise<void> {
    if (!this.checkpointHandler) return;
    const path = this.checkpointPath ?? this.cwd;
    try {
      const captured = await this.checkpointHandler.capture(path, this.sessionId, message.checkpointTurnId);
      if (!captured) return;
      this.onCheckpointCreated?.({
        sessionId: this.sessionId,
        path,
        ...(message.checkpointTurnId ? { turnMessageId: message.checkpointTurnId } : {}),
        ...captured,
      });
    } catch (err) {
      this.log.debug({ err }, 'checkpoint capture skipped');
    }
  }

  private async initConnection(): Promise<void> {
    const input = this.spawner.stdin;
    const output = this.spawner.stdout;
    const stream = acp.ndJsonStream(input, output);
    const exitPromise = this.spawner.closed.then(() => {
      throw new Error('ACP process exited unexpectedly');
    });
    exitPromise.catch(() => {});

    const { adapter, stream: adaptedStream } = await negotiateProtocol({
      stream,
      maxProtocolVersion: this.maxProtocolVersion,
      exitPromise,
      clientInfo: {
        name: 'agent-gear',
        version: CONTROLLER_VERSION,
      },
    });

    adapter.connect(adaptedStream, {
      onUpdate: (update, scope) => this.sessionUpdate(
        { sessionId: this.acpSessionId ?? this.sessionId, update },
        scope,
      ),
      onStateUpdate: (stateUpdate) => this.handleStateUpdate(stateUpdate),
      onRequestPermission: (params, scope) => this.requestPermission(params, scope),
      onCreateElicitation: (params, scope) => this.createElicitation(
        params as acp.CreateElicitationRequest,
        scope,
      ),
      onCompleteElicitation: (params) => this.completeElicitation(params),
      onTerminalUpdate: (patch) => this.handleTerminalUpdate(patch),
      onTerminalOutputChunk: (chunk) => this.handleTerminalOutputChunk(chunk),
    });

    this.adapter = adapter;
    const init = adapter.initializeResult;

    this.agentProtocolVersion = init.protocolVersion;
    this.agentCapabilitiesRaw = init.agentCapabilitiesRaw;
    this.clientCapabilitiesRaw = init.clientCapabilitiesRaw;
    if (init.mismatch) {
      // 版本不兼容：不断连，由上层提示用户
      this.socket.emit('acp:protocol-version-mismatch', {
        sessionId: this.sessionId,
        expectedVersion: init.mismatch.expectedVersion,
        agentVersion: init.mismatch.agentVersion,
      });
    }

    this.promptCapabilities = init.promptCapabilities;
    this.agentInfo = init.agentInfo;
    // 原文留存与归一化分离：authMethods 用于下发/展示，authMethodsRaw 只进能力快照 raw
    this.authMethodsRaw = init.authMethodsRaw;
    this.authMethods = init.authMethods;
    this.agentMcpCapabilities = (init.mcpCapabilities as { http?: boolean | null; sse?: boolean | null } | null) ?? null;
    this.log.info(
      {
        event: 'agent_capabilities',
        protocolVersion: init.protocolVersion,
        mcp: this.agentMcpCapabilities,
        agentName: this.agentInfo?.name ?? null,
        agentVersion: this.agentInfo?.version ?? null,
      },
      'agent capabilities',
    );
    this.supportsAdditionalDirectories = init.supportsAdditionalDirectories;

    if (this.authMethods.length > 0) {
      this.socket.emit('acp:auth:required', {
        sessionId: this.sessionId,
        authMethods: this.authMethods,
      });
    }
  }

  /** Agent 是否声明 ACP v2 `providers/*`（`agentCapabilities.providers` 非空）。 */
  private supportsProviders(): boolean {
    const caps = this.agentCapabilitiesRaw as { providers?: unknown } | null | undefined;
    return typeof caps?.providers === 'object' && caps.providers !== null;
  }

  /**
   * Agent 是否声明系统提示词能力（双栈归一：v1 `sessionCapabilities.systemPrompt`，
   * v2 `session.systemPrompt`；`{}` 即支持 append）。
   */
  private supportsSystemPrompt(): boolean {
    const caps = this.agentCapabilitiesRaw as {
      sessionCapabilities?: { systemPrompt?: unknown };
      session?: { systemPrompt?: unknown };
    } | null | undefined;
    const declared =
      this.adapter?.protocolVersion === 2
        ? caps?.session?.systemPrompt
        : caps?.sessionCapabilities?.systemPrompt;
    return typeof declared === 'object' && declared !== null;
  }

  /** 门控后的 systemPrompt：未声明时不下发并 debug 记录（契约 D7 双保险）。 */
  private resolveSystemPrompt(): AcpSystemPrompt | undefined {
    if (!this.systemPrompt && !this.rollbackContextPrompt) return undefined;
    if (!this.supportsSystemPrompt()) {
      this.log.debug(
        { event: 'system_prompt_capability_missing', length: this.systemPrompt?.content[0]?.text?.length ?? 0 },
        'agent did not advertise session.systemPrompt, omitting systemPrompt',
      );
      return undefined;
    }
    const content = [
      ...(this.systemPrompt?.content ?? []),
      ...(this.rollbackContextPrompt?.content ?? []),
    ];
    if (content.length === 0) return undefined;
    return { mode: 'append', content };
  }

  /**
   * 交接包 / Bot 上下文随本次 `session/new` 或 `session/resume` 注入（D8 路径 A）：
   * 能力命中时作为 append text 块，与既有 systemPrompt / rollback 上下文拼接（不重复）。
   */
  private resolveStartSystemPrompt(): AcpSystemPrompt | undefined {
    const base = this.resolveSystemPrompt();
    const extraBlocks: Array<{ type: 'text'; text: string }> = [];
    if (this.handoffPack) extraBlocks.push({ type: 'text', text: this.handoffPack });
    if (this.botContext) extraBlocks.push({ type: 'text', text: this.botContext });
    if (extraBlocks.length === 0) return base;
    if (!this.supportsSystemPrompt()) return base;
    const content = [...(base?.content ?? []), ...extraBlocks];
    this.contextDelivery = 'system_prompt';
    return { mode: 'append', content };
  }

  /**
   * 交接包 / Bot 上下文降级为首条 prompt（D8 路径 B）：在 initialized 之前入队（重试 1 次）。
   * 入队成功 → first_message；两次都异常 → failed（由 agent-api 回退待发队列）。
   */
  private enqueueHandoffFallback(): void {
    const combined = [this.handoffPack, this.botContext].filter(Boolean).join('\n\n');
    if (!combined || this.contextDelivery === 'system_prompt') return;
    const message: QueuedInput = { type: 'text', content: combined };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        this.inputQueue.push(message);
        this.contextDelivery = 'first_message';
        return;
      } catch (err) {
        this.log.warn(
          { event: 'handoff_context_enqueue_failed', sessionId: this.sessionId, attempt, err },
          'failed to enqueue handoff context as first message',
        );
      }
    }
    this.contextDelivery = 'failed';
  }

  /** 主机级灰度与门（`ZAG_ACP_PROVIDERS_SYNC`，缺省 off）。 */
  private providersSyncGateEnabled(): boolean {
    const raw = (process.env.ZAG_ACP_PROVIDERS_SYNC ?? '').trim().toLowerCase();
    return raw === 'on' || raw === 'true' || raw === '1';
  }

  /**
   * 注入决策树（D5/D6）：能力命中 × 灰度与门 × 载荷 enabled。
   * 失败仅置 `fallback` 并按需全量重写文件，不抛出（会话可用性优先）。
   */
  private async applyProvidersSync(): Promise<void> {
    const payload = this.providersSync;
    if (!payload || payload.enabled !== true || !payload.spec) {
      this.providerAccessMode = 'file-sync';
      return;
    }
    if (!this.supportsProviders() || !this.providersSyncGateEnabled()) {
      this.providerAccessMode = 'file-sync';
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const primary = this.syncProviders(payload.spec);
    // 超时后底层注入可能仍在进行：只跟踪同一 Promise 的最终结果用于日志，
    // 不重复发起注入（避免同会话双写 Provider/Token，P2-2）。
    primary
      .then(() => this.log.info({ event: 'providers_sync_late_ack', sessionId: this.sessionId }, 'late providers injection completed'))
      .catch((lateErr) => this.log.warn({ event: 'providers_sync_late_failed', sessionId: this.sessionId, err: lateErr }, 'late providers injection failed'));
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error('providers start injection budget exceeded');
          (err as Error & { code?: string }).code = 'INJECT_TIMEOUT';
          reject(err);
        }, PROVIDERS_START_INJECT_BUDGET_MS);
      });
      try {
        await Promise.race([primary, timeout]);
      } finally {
        if (timer) clearTimeout(timer);
      }
      this.providersInjected = true;
      this.providerAccessMode = 'protocol';
      this.log.info({ event: 'providers_sync_injected', sessionId: this.sessionId }, 'providers injected');
    } catch (error) {
      this.providersInjected = false;
      this.providerAccessMode = 'fallback';
      this.log.warn({ event: 'providers_sync_fallback', sessionId: this.sessionId, err: error }, 'providers injection failed, falling back to file sync');
      await this.rewriteFilesFromSpec(payload.spec);
    }
  }

  /**
   * ACP `providers/*` 全量注入：先 `providers/set` upsert 本次 entry，
   * 再 `providers/disable` 本次缺失且非 required 的 Provider（全量替换语义）。
   * 15s 超时映射 `INJECT_TIMEOUT`。
   */
  async syncProviders(spec: GatewayProviderSpec): Promise<string[]> {
    if (!this.adapter || !this.supportsProviders()) throw new ProvidersUnsupportedError();
    if (!this.providersSyncGateEnabled()) {
      const err = new Error('providers sync disabled by host gate');
      (err as Error & { code?: string }).code = 'PROVIDERS_UNSUPPORTED';
      throw err;
    }
    const entries = (spec.entries ?? []).filter((entry) => entry.enabled !== false && entry.id);
    const run = async (): Promise<string[]> => {
      const existing = await this.adapter!.listProviders();
      await this.adapter!.setProviders(entries);
      const keep = new Set(entries.map((entry) => entry.id));
      const disable = existing
        .filter((provider) => !provider.required && !keep.has(provider.id))
        .map((provider) => provider.id);
      if (disable.length > 0) await this.adapter!.disableProviders(disable);
      return entries.map((entry) => entry.id);
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        run(),
        new Promise<string[]>((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error('providers sync timed out');
            (err as Error & { code?: string }).code = 'INJECT_TIMEOUT';
            reject(err);
          }, 15_000);
        }),
      ]);
    } catch (error) {
      throw this.mapProvidersError(error);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private mapProvidersError(error: unknown): Error {
    if (error instanceof ProvidersUnsupportedError) return error;
    const err = error as Error & { code?: string };
    if (err?.code === 'INJECT_TIMEOUT' || err?.code === 'PROVIDERS_UNSUPPORTED') return err;
    const mapped = new Error(err?.message ?? 'providers set failed');
    (mapped as Error & { code?: string }).code = 'INJECT_REJECTED';
    return mapped;
  }

  /** 动态同步失败回退：反投影 `ModelProvision` 后全量重写文件（D11，外部可调用）。 */
  async fallbackToFiles(spec: GatewayProviderSpec): Promise<void> {
    this.providerAccessMode = 'fallback';
    await this.rewriteFilesFromSpec(spec);
  }

  /** 回退分支：`GatewayProviderSpec` 反投影 `ModelProvision` 后全量重写文件（D11）。 */
  private async rewriteFilesFromSpec(spec: GatewayProviderSpec): Promise<void> {
    try {
      // 测试安全阀：未显式注入临时目录时禁止写真实 `~/.config/opencode` / `~/.zag`
      if (process.env.VITEST && !this.harnessModelPaths?.configDir) {
        this.log.warn({ event: 'providers_fallback_skipped_in_test', sessionId: this.sessionId }, 'skip fallback rewrite without temp harness paths in test');
        return;
      }
      const env = await resolveConfiguredCredentials();
      if (!env.modelBaseUrl || !env.modelApiKey) {
        this.log.warn({ event: 'providers_fallback_missing_credentials', sessionId: this.sessionId }, 'model credentials unavailable for fallback rewrite');
        return;
      }
      const result = await applyModelProvision({
        provision: projectSpecToProvision(spec),
        env,
        types: resolvePrepareTypes(process.env),
        configDir: this.harnessModelPaths?.configDir,
        dshHome: this.harnessModelPaths?.dshHome,
        statePath: this.harnessModelPaths?.statePath,
      });
      if (result.errors.length > 0) {
        this.log.warn({ event: 'providers_fallback_write_failed', sessionId: this.sessionId, errors: result.errors.map((item) => item.type) }, 'fallback file rewrite failed');
      }
    } catch (error) {
      this.log.warn({ event: 'providers_fallback_rewrite_error', sessionId: this.sessionId, err: error }, 'fallback file rewrite error');
    }
  }

  /** session/new 与 session/resume 响应携带的 configOptions 是全量快照：非空时以其刷新本地状态 */
  private absorbSessionConfigOptions(result: AcpSessionInitResult): void {
    if (result.configOptions.length > 0) this.configOptions = result.configOptions;
  }

  private buildInitializedPayload(result: AcpSessionInitResult): AcpInitializedPayload {
    // this.configOptions 已由 absorbSessionConfigOptions（start/resume 在 apply 前）装载，
    // apply 阶段的 set_config_option 响应快照也已刷新，此处不得再用 session/new 旧快照覆盖

    // 协议要求：响应含 configOptions 时以其为准（忽略 modes）
    const configModes = extractConfigModes(this.configOptions);
    const configModels = extractConfigModels(this.configOptions);

    let modes: Array<{ id: string; name: string; description?: string }> = [];
    let currentModeId: string | null = null;
    if (configModes) {
      modes = configModes.modes;
      currentModeId = configModes.currentModeId;
    } else if (result.modes.length > 0) {
      modes = result.modes;
      currentModeId = result.currentModeId;
    }

    let currentModel: AcpInitializedPayload['currentModel'] = null;
    let availableModels: Array<{ id: string; name: string; provider?: string }> = [];
    let currentModelId: string | null = null;
    if (configModels) {
      availableModels = configModels.availableModels;
      currentModelId = configModels.currentModelId;
      currentModel = configModels.currentModel;
    }

    return {
      sessionId: this.sessionId,
      acpSessionId: this.acpSessionId,
      modes,
      currentModeId,
      currentModel,
      availableModels,
      currentModelId,
      configOptions: this.configOptions,
      promptCapabilities: this.promptCapabilities,
      agentInfo: this.agentInfo,
      authMethods: this.authMethods,
      supportsAdditionalDirectories: this.supportsAdditionalDirectories,
      protocolVersion: this.agentProtocolVersion,
      ...(this.providerAccessMode
        ? { providersInjected: this.providersInjected, providerAccessMode: this.providerAccessMode }
        : {}),
      ...(this.contextDelivery ? { contextDelivery: this.contextDelivery } : {}),
      capabilities: normalizeCapabilities({
        protocolVersion: this.agentProtocolVersion,
        agentInfo: this.agentInfo
          ? { name: this.agentInfo.name, version: this.agentInfo.version ?? null }
          : null,
        agentCapabilities: this.agentCapabilitiesRaw,
        authMethods: this.authMethodsRaw,
        clientCapabilities: this.clientCapabilitiesRaw,
        configOptions: this.configOptions,
        modes,
      }),
    };
  }

  private flushInputQueue(): void {
    this.tryStartDispatch();
  }

  // ── acp.Client implementation ──

  async sessionUpdate(params: acp.SessionNotification, scope?: AcpUpdateScope): Promise<void> {
    const update = params.update;
    const effectiveScope = this.effectiveScope(scope);
    const scopeSessionId = effectiveScope?.scopeSessionId;
    if ((update.sessionUpdate as string) === 'user_message') {
      return;
    }
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
        if (update.content.type === 'text') {
          if (
            this.textChunkBuffer &&
            (this.textChunkMessageId !== update.messageId ||
              this.textChunkScopeSessionId !== scopeSessionId)
          ) {
            // messageId / 子会话 scope 边界：不同消息或不同流立即 flush
            this.flushTextBuffer();
          }
          this.textChunkBuffer += update.content.text;
          this.textChunkMessageId = update.messageId;
          this.textChunkScopeSessionId = scopeSessionId;
          if (update.messageId) {
            // 有 messageId 时跳过 50ms debounce 猜测，按 ID 边界 flush
            this.flushTextBuffer();
          } else {
            this.scheduleTextFlush();
          }
        } else {
          // 非 text chunk（image/audio/resource）原样透传
          this.flushTextBuffer();
          this.sendUpdate(update, effectiveScope);
        }
        break;
      case 'tool_call':
      case 'tool_call_update':
      case 'plan':
      case 'agent_thought_chunk':
        this.flushTextBuffer();
        this.sendUpdate(update, effectiveScope);
        break;
      case 'config_option_update':
        this.flushTextBuffer();
        this.configOptions = extractConfigOptions(update.configOptions);
        this.socket.emit('acp:config-options', {
          sessionId: this.sessionId,
          configOptions: this.configOptions,
        });
        // session/new 未携带 configOptions 时挂起的初始 mode/model 在此补应用（契约 §2.4）
        await this.retryPendingInitialConfig();
        break;
      case 'user_message_chunk':
        break;
      default:
        this.flushTextBuffer();
        this.sendUpdate(update, effectiveScope);
        break;
    }
  }

  async requestPermission(
    params: acp.RequestPermissionRequest | AcpNormalizedPermissionRequest,
    scope?: AcpUpdateScope,
  ): Promise<acp.RequestPermissionResponse> {
    const requestId = `perm_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const scopeSessionId = this.effectiveScope(scope)?.scopeSessionId;

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingPermissions.delete(requestId);
        this.emit('permission:settled', requestId);
        resolve({ outcome: { outcome: 'cancelled' } });
      }, PERMISSION_FALLBACK_TIMEOUT_MS);

      this.pendingPermissions.set(requestId, { resolve, timeout });

      this.socket.emit('acp:permission', {
        requestId,
        sessionId: this.sessionId,
        toolCall: params.toolCall,
        options: params.options,
        ...('title' in params && params.title !== undefined ? { title: params.title } : {}),
        ...('description' in params && params.description !== undefined ? { description: params.description } : {}),
        ...('subject' in params && params.subject !== undefined ? { subject: params.subject } : {}),
        ...(scopeSessionId ? { scopeSessionId } : {}),
      });

      this.emit('permission:sent', requestId);
    });
  }

  handlePermissionResponse(requestId: string, outcome: acp.RequestPermissionOutcome): void {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) {
      this.log.warn({ event: 'permission_response_unknown', requestId }, 'permission request not found');
      return;
    }

    clearTimeout(pending.timeout);
    this.pendingPermissions.delete(requestId);
    this.emit('permission:settled', requestId);
    pending.resolve({ outcome });
  }

  async unstable_createElicitation(
    params: acp.CreateElicitationRequest,
    scope?: AcpUpdateScope,
  ): Promise<acp.CreateElicitationResponse> {
    // 先分配 requestId：unsupported_mode 事件同样需要可定位的请求 id，
    // 否则接收端只能按 sessionId 兜底或静默丢弃。
    const requestId = `elic_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const scopeSessionId = this.effectiveScope(scope)?.scopeSessionId;

    // custom/未知模式不支持：立即取消，避免挂起 Agent。必须留下日志与 resolved 事件，
    // 否则「Agent 发起问询但用户从未看到弹窗」无法从日志/待办侧定位。
    if (!acp.CreateElicitationRequest.isForm(params) && !acp.CreateElicitationRequest.isUrl(params)) {
      const mode = (params as { mode?: unknown }).mode ?? 'unknown';
      this.log.warn(
        { event: 'elicitation_unsupported_mode', mode: String(mode).slice(0, 100) },
        'unsupported elicitation mode',
      );
      this.socket.emit('acp:elicitation:resolved', {
        requestId,
        sessionId: this.sessionId,
        reason: 'unsupported_mode',
        // Agent 可控字符串：截断后再入事件/日志，避免无限放大
        detail: String(mode).slice(0, 100),
      });
      return { action: 'cancel' };
    }

    const toolCallId = 'toolCallId' in params ? params.toolCallId : undefined;

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        const pending = this.pendingElicitations.get(requestId);
        this.pendingElicitations.delete(requestId);
        this.emit('elicitation:settled', requestId);
        this.log.warn(
          {
            event: 'elicitation_timeout',
            requestId,
            ...(pending?.elicitationId ? { elicitationId: pending.elicitationId } : {}),
          },
          'elicitation timed out after 1805s, auto-cancelling',
        );
        this.socket.emit('acp:elicitation:resolved', {
          requestId,
          sessionId: this.sessionId,
          reason: 'timeout',
          detail: 'bridge timeout (1805s)',
        });
        resolve({ action: 'cancel' });
      }, ELICITATION_FALLBACK_TIMEOUT_MS);

      this.pendingElicitations.set(requestId, {
        resolve,
        timeout,
        ...('elicitationId' in params && params.elicitationId
          ? { elicitationId: String(params.elicitationId) }
          : {}),
      });

      if (acp.CreateElicitationRequest.isForm(params)) {
        this.socket.emit('acp:elicitation', {
          requestId,
          sessionId: this.sessionId,
          mode: 'form',
          message: params.message,
          ...(toolCallId != null ? { toolCallId } : {}),
          requestedSchema: params.requestedSchema,
          ...(scopeSessionId ? { scopeSessionId } : {}),
        });
      } else {
        this.socket.emit('acp:elicitation', {
          requestId,
          sessionId: this.sessionId,
          mode: 'url',
          message: params.message,
          ...(toolCallId != null ? { toolCallId } : {}),
          elicitationId: params.elicitationId,
          url: params.url,
          ...(scopeSessionId ? { scopeSessionId } : {}),
        });
      }

      this.emit('elicitation:sent', requestId);
    });
  }

  // SDK ≥1.4.0 把客户端 elicitation 处理器改名为 createElicitation/completeElicitation
  // （1.9.0 起不再注册 unstable_*），而 lockfile 1.3.0 只认旧名；两个名字同时暴露，
  // 保证仓库与发布包（实际安装 1.9.0）都能命中处理器，避免 elicitation/create 无处理器被秒取消。
  async createElicitation(
    params: acp.CreateElicitationRequest,
    scope?: AcpUpdateScope,
  ): Promise<acp.CreateElicitationResponse> {
    return this.unstable_createElicitation(params, scope);
  }

  handleElicitationResponse(
    requestId: string,
    action: 'accept' | 'decline' | 'cancel',
    content?: Record<string, unknown>,
  ): void {
    const pending = this.pendingElicitations.get(requestId);
    if (!pending) {
      this.log.warn({ event: 'elicitation_response_unknown', elicitationId: requestId }, 'elicitation request not found');
      return;
    }

    clearTimeout(pending.timeout);
    this.pendingElicitations.delete(requestId);
    this.emit('elicitation:settled', requestId);
    pending.resolve({
      action,
      ...(action === 'accept' && content
        ? { content: content as Record<string, acp.ElicitationContentValue> }
        : {}),
    });
  }

  async unstable_completeElicitation(params: acp.CompleteElicitationNotification): Promise<void> {
    this.socket.emit('acp:elicitation:complete', {
      sessionId: this.sessionId,
      elicitationId: params.elicitationId,
    });

    // Agent 自行完成/取消：对匹配的 pending 就地收敛，避免悬挂到 1805s 被误标 expired。
    // 契约 reason:'cancelled' 的产生路径之一（另一处为会话关闭 settle）。
    const entry = [...this.pendingElicitations.entries()]
      .find(([, pending]) => pending.elicitationId === params.elicitationId);
    if (!entry) return;

    const [requestId, pending] = entry;
    clearTimeout(pending.timeout);
    this.pendingElicitations.delete(requestId);
    this.emit('elicitation:settled', requestId);
    pending.resolve({ action: 'cancel' });
    this.socket.emit('acp:elicitation:resolved', {
      requestId,
      sessionId: this.sessionId,
      reason: 'cancelled',
      detail: 'agent completed elicitation',
    });
  }

  async completeElicitation(params: acp.CompleteElicitationNotification): Promise<void> {
    return this.unstable_completeElicitation(params);
  }

  // ── text buffering ──

  private scheduleTextFlush(): void {
    if (this.textChunkTimer) clearTimeout(this.textChunkTimer);
    this.textChunkTimer = setTimeout(() => this.flushTextBuffer(), 50);
  }

  private flushTextBuffer(): void {
    if (this.textChunkTimer) {
      clearTimeout(this.textChunkTimer);
      this.textChunkTimer = null;
    }
    if (this.textChunkBuffer) {
      this.sendUpdate(
        {
          sessionUpdate: 'agent_message_chunk' as const,
          content: { type: 'text' as const, text: this.textChunkBuffer },
          ...(this.textChunkMessageId ? { messageId: this.textChunkMessageId } : {}),
        } as acp.SessionUpdate,
        this.textChunkScopeSessionId
          ? { scopeSessionId: this.textChunkScopeSessionId }
          : undefined,
      );
      this.textChunkBuffer = '';
      this.textChunkMessageId = undefined;
      this.textChunkScopeSessionId = undefined;
    }
  }

  // ── terminal stream ──

  private terminalState(terminalId: string): TerminalOutputState {
    let state = this.terminals.get(terminalId);
    if (!state) {
      state = {
        buffer: Buffer.alloc(0),
        droppedBytes: 0,
        seq: 0,
        timer: null,
        cancelable: false,
        status: 'running',
      };
      this.terminals.set(terminalId, state);
    }
    return state;
  }

  async handleTerminalUpdate(patch: SessionTerminalPatch): Promise<void> {
    if (this.stopped || !patch || typeof patch.terminalId !== 'string' || patch.terminalId.length === 0) return;
    const state = this.terminalState(patch.terminalId);
    // 快照/退出为顺序边界：先 flush 已合并的增量，再发 update，保证消费方按到达序应用。
    if (patch.output !== undefined || patch.exitStatus !== undefined) {
      this.flushTerminalOutput(patch.terminalId);
    }
    if (patch.capabilities !== undefined) {
      state.cancelable = Boolean(patch.capabilities?.cancel);
    }
    if (patch.exitStatus !== undefined) {
      state.status = patch.exitStatus ? 'exited' : 'running';
      if (patch.exitStatus) state.cancelable = false;
    }
    this.socket.emit('acp:terminal:update', {
      sessionId: this.sessionId,
      terminal: patch,
    });
  }

  handleTerminalOutputChunk(chunk: { terminalId: string; data: string }): void {
    if (this.stopped || !chunk || typeof chunk.terminalId !== 'string' || chunk.terminalId.length === 0) return;
    if (typeof chunk.data !== 'string' || chunk.data.length === 0) return;
    const state = this.terminalState(chunk.terminalId);
    const bytes = Buffer.from(chunk.data, 'base64');
    if (bytes.length === 0) return;
    state.buffer = state.buffer.length === 0 ? bytes : Buffer.concat([state.buffer, bytes]);
    if (state.buffer.length > TERMINAL_MAX_BUFFER_BYTES) {
      const drop = state.buffer.length - TERMINAL_MAX_BUFFER_BYTES;
      state.buffer = state.buffer.subarray(drop);
      state.droppedBytes += drop;
    }
    if (state.buffer.length >= TERMINAL_MERGE_BYTES) {
      this.flushTerminalOutput(chunk.terminalId);
      return;
    }
    if (!state.timer) {
      state.timer = setTimeout(() => this.flushTerminalOutput(chunk.terminalId), TERMINAL_MERGE_WINDOW_MS);
    }
  }

  private flushTerminalOutput(terminalId: string): void {
    const state = this.terminals.get(terminalId);
    if (!state) return;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    const dropped = state.droppedBytes;
    state.droppedBytes = 0;
    let buffer = state.buffer;
    state.buffer = Buffer.alloc(0);

    if (buffer.length === 0) {
      if (dropped > 0) {
        state.seq += 1;
        this.socket.emit('acp:terminal:output', {
          sessionId: this.sessionId,
          terminalId,
          seq: state.seq,
          chunks: [],
          droppedBytes: dropped,
        });
      }
      return;
    }

    let first = true;
    while (buffer.length > 0) {
      const slice = buffer.subarray(0, TERMINAL_MAX_BATCH_BYTES);
      buffer = buffer.subarray(slice.length);
      state.seq += 1;
      this.socket.emit('acp:terminal:output', {
        sessionId: this.sessionId,
        terminalId,
        seq: state.seq,
        chunks: [slice.toString('base64')],
        ...(first && dropped > 0 ? { droppedBytes: dropped } : {}),
      });
      first = false;
    }
  }

  flushAllTerminalOutputs(): void {
    for (const terminalId of this.terminals.keys()) {
      this.flushTerminalOutput(terminalId);
    }
  }

  /** 处理 `acp:terminal:cancel`（Server → Controller），回执 `acp:terminal:cancel:result`。 */
  async cancelTerminal(payload: { sessionId: string; terminalId: string; requestId: string }): Promise<void> {
    const { terminalId, requestId } = payload;
    const state = this.terminals.get(terminalId);
    let errorCode: string | undefined;
    if (!state) errorCode = 'TERMINAL_NOT_FOUND';
    else if (state.status === 'exited') errorCode = 'TERMINAL_ALREADY_EXITED';
    else if (!state.cancelable) errorCode = 'TERMINAL_NOT_CANCELLABLE';

    if (!errorCode) {
      if (!this.adapter || !this.acpSessionId) {
        errorCode = 'TERMINAL_NOT_FOUND';
      } else {
        this.flushTerminalOutput(terminalId);
        try {
          const result = await this.adapter.cancelTerminal(this.acpSessionId, terminalId);
          if (!result.accepted) errorCode = result.errorCode ?? 'TERMINAL_CANCEL_REJECTED';
        } catch {
          errorCode = 'TERMINAL_CANCEL_REJECTED';
        }
      }
    }

    this.socket.emit('acp:terminal:cancel:result', {
      requestId,
      sessionId: this.sessionId,
      terminalId,
      success: !errorCode,
      ...(errorCode
        ? { error: { code: errorCode, message: 'terminal cancel rejected' } }
        : {}),
    });
  }

  // ── socket forwarding ──

  private sendUpdate(update: acp.SessionUpdate, scope?: AcpUpdateScope): void {
    const scopeSessionId = this.effectiveScope(scope)?.scopeSessionId;
    this.socket.emit('acp:message', {
      sessionId: this.sessionId,
      message: update,
      ...(scopeSessionId ? { scopeSessionId } : {}),
    });
  }

  /**
   * scope 归一化：通知级/请求级 sessionId 等于主 ACP 会话 id 时表示主会话流，
   * 不得作为子会话 scope 上游透传（契约 §2.7 / D10）。
   */
  private effectiveScope(scope?: AcpUpdateScope): AcpUpdateScope | undefined {
    const scopeSessionId = scope?.scopeSessionId;
    if (!scopeSessionId) return undefined;
    if (this.acpSessionId && scopeSessionId === this.acpSessionId) return undefined;
    return scope;
  }

  private emitStopped(reason: string, exitCode?: number, silent = false): void {
    this.log.info(
      { event: 'acp_stopped', reason, exitCode: exitCode ?? null, silent },
      'acp session stopped',
    );
    this.stopped = true;
    this.clearActiveDispatch('stopped');
    this.clearConfigApplyGate();
    this.inputQueue = [];
    if (this.textChunkTimer) {
      clearTimeout(this.textChunkTimer);
      this.textChunkTimer = null;
    }
    // silent：同 sessionId 被替换/对账杀掉时，旧 bridge 的迟到 stopped 不得删除新会话映射。
    // silentStop 为 once-silent-always-silent：非 silent stop 在 5s race 在途时被替换路径
    // 的 stop({silent:true}) 接管，迟到的 emitStopped 同样必须抑制（R6a）。
    if (silent || this.silentStop) return;
    this.socket.emit('acp:stopped', { sessionId: this.sessionId, reason, exitCode });
    this.emit('acp:stopped', { sessionId: this.sessionId, reason, exitCode });
  }

  private handleError(error: unknown): void {
    const msg = error instanceof Error ? error.message : String(error);
    this.log.error(
      { err: error instanceof Error ? error : new Error(msg) },
      'acp session failed',
    );
    const wasStopped = this.stopped || this.silentStop;
    this.stopped = true;
    this.clearActiveDispatch('error');
    this.clearConfigApplyGate();
    this.inputQueue = [];
    this.flushAllTerminalOutputs();
    this.terminals.clear();
    // 进程崩溃同样必须收敛 pending：否则 1805s timer 泄漏且迟发 timeout 事件
    this.settlePendingRequests('session failed');
    this.clearPendingInitialConfig();
    // 已停止（含 silent 替换/对账）后迟到的初始化失败：不得再发 stopped，
    // 否则内联监听器/服务端会按 sessionId 删除新会话的注册与映射。
    if (wasStopped) return;
    this.socket.emit('acp:stopped', {
      sessionId: this.sessionId,
      reason: 'error',
      error: msg,
    });
    this.emit('acp:stopped', {
      sessionId: this.sessionId,
      reason: 'error',
      error: msg,
    });
    this.adapter?.close();
    this.adapter = null;
    this.spawner.stop();
  }
}
