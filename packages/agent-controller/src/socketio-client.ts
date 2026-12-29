import { io as createSocketIOClient, type Socket } from 'socket.io-client';
import * as acp from '@agentclientprotocol/sdk';
import { hostname, platform } from 'os';
import { readdir, access } from 'fs/promises';
import { join } from 'path';
import { homedir } from 'os';
import { Heartbeat } from './heartbeat.js';
import { clearConfigKey, saveKeyToConfig, saveEndpointToConfig, getResumeTokenFromConfig, saveResumeTokenToConfig, clearResumeTokenFromConfig } from './config.js';
import { acpDetector } from './acp/detector.js';
import {
  dynamicHarnessRegistry,
  parseHarnessSpecsEnv,
  normalizeHarnessSpecs,
} from './acp/specs.js';
import { probeAcpServerOptions } from './acp/prober.js';
import { AcpSpawner } from './acp/spawner.js';
import { AcpSessionBridge } from './acp/bridge.js';
import { AcpAuthGate, AuthRequiredError } from './acp/auth-gate.js';
import { AcpSyncBridge } from './acp/sync-bridge.js';
import { gitHandler } from './git-handler.js';
import { githubTrackerHandler, type GitHubTrackerPayload } from './github-tracker-handler.js';
import { worktreeHandler } from './worktree-handler.js';
import { checkpointHandler, type CheckpointCreatedPayload } from './checkpoint-handler.js';
import { fsHandler } from './fs-handler.js';
import { botMemoryHandler } from './bot-memory-handler.js';
import { scanWorkflowTemplates } from './workflow-templates.js';
import { scanKnowledgeBases } from './knowledge-bases.js';
import { resolvePrepareTypes } from './harness/env.js';
import { resolveConfiguredCredentials } from './harness/model-credentials.js';
import { applyModelProvision, parseModelProvision } from './harness/model-providers.js';
import { gatewayManager } from './gateway.js';
import { processRegistry, isProcessAlive } from './acp/process-registry.js';
import { McpRelay } from './mcp/relay.js';
import { LocalMcpServer } from './mcp/local-server.js';
import { WorkloadExecutor, type WorkloadRunPayload, collectSecretValues, redactSecrets } from './workload-executor.js';
import { ptyManager, type PtySink } from './pty-manager.js';
import { CliHookServer } from './cli-hook-server.js';
import { EXIT_SERVER_SHUTDOWN, resolveShutdownExitCode } from './exit-codes.js';
import { logger as rootLogger, type ObservationLogger } from './observability/logger.js';
import { injectTraceparent, withSpan } from './observability/trace.js';
import { CONTROLLER_VERSION } from './version.js';
import type { DaemonConnectionStatus } from './service/status-file.js';
import { scopeErrorCode } from './scope/errors.js';
import { isValidScopeId } from './scope/metadata.js';
import { wrapScopedCommand } from './scope/spawn-wrapper.js';
import type { ResourceScopeCapabilities, ScopeManager, ScopeReconcileDesired } from './scope/scope-manager.js';

// 版本号唯一事实源为 package.json（register 上报的完整版本；服务端按 MIN_WORKER_VERSION=2.2.0 门禁）。
// 2.23.0 起仓库知识库扫描新增第三来源 `docs-root`（docs 一层文件夹，跳过 knowledges 容器）；
// 2.8.0 起 `kimi_code` 使用前登录闸门（`kimi login` stdio 判定 + `harness:login:*` 事件族）；
// 2.6.0 起支持 `workload:run.githubAuth` 与云容器 Github 凭据管理器（该能力自 2.10.0 起，当前 harness 基线 MIN_HARNESS_WORKER_VERSION=2.12.0）；
// 2.5.0 起支持云容器双连接（`/worker` + controller-api）与 `harness prepare`。
// 进程内全局单实例：工作负载批次严格串行（新批次打断旧批次，见 workload-executor）。
const workloadExecutor = new WorkloadExecutor();
// shutdown 到达时若仍有 post 批次在跑，最多等待该时长后退出（契约 §2.8）。
const SHUTDOWN_WORKLOAD_WAIT_MS = 5000;
// 升级回执 emit 后延迟约 100ms 再优雅停机（D5）：保证 ack flush 出 socket 缓冲，
// 避免服务端误判回执超时（`UPGRADE_NOT_ACCEPTED`）而用户侧已重启。
const AGENT_GEAR_UPGRADE_SHUTDOWN_DELAY_MS = 100;
// 云容器模式 `KEY_ALREADY_ONLINE` 退避重连：断开后手动重连（1s→2s→…→30s）。
// 非云容器模式保持既有行为（仅断开，不做额外兜底）。
const CLOUD_HOST_RECONNECT_BASE_MS = 1000;
const CLOUD_HOST_RECONNECT_MAX_MS = 30_000;
const acpBridges = new Map<string, AcpSessionBridge>();
const permissionRequestBridge = new Map<string, AcpSessionBridge>();
const elicitationRequestBridge = new Map<string, AcpSessionBridge>();

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** 安全序列化（循环引用/不可序列化时不抛错，日志路径不得因脱敏而失败）。 */
function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return '<unserializable>';
  }
}

function createSpawner(
  serverType: string,
  sessionId: string,
  cwd: string,
  scopeManager?: ScopeManager,
  resourceScopeId?: string,
): AcpSpawner {
  const config = acpDetector.getSpawnerConfig(serverType);
  return new AcpSpawner({
    sessionId,
    cwd,
    command: config.command,
    args: config.args,
    ...(resourceScopeId ? { resourceScopeId } : {}),
    ...(scopeManager ? { scopeManager } : {}),
  });
}

/** 不可信下行载荷里的 resourceScopeId 白名单校验：仅接受 ObjectId hex 字符串，其余忽略。 */
function parsePayloadScopeId(value: unknown): string | undefined {
  return typeof value === 'string' && isValidScopeId(value) ? value : undefined;
}

/**
 * `acp:initialized` → `acp:start:result` / `acp:resume:result` 的唯一出口。
 * start/resume 共用，避免两处逐字段拼装漂移（漏字段会导致前端永远拿不到能力快照）。
 * 旧 payload 不带 `capabilities` 时不输出该键（零退化）。
 */
/** 主机级 providers/* 灰度与门（ZAG_ACP_PROVIDERS_SYNC，缺省 off）。 */
export function providersSyncHostGateEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.ZAG_ACP_PROVIDERS_SYNC ?? '').trim().toLowerCase();
  return raw === 'on' || raw === 'true' || raw === '1';
}

export function buildAcpInitResult(payload: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  result.modes = payload.modes ?? [];
  if (payload.currentModeId) result.currentModeId = payload.currentModeId;
  if (payload.currentModel) result.currentModel = payload.currentModel;
  result.availableModels = payload.availableModels ?? [];
  if (payload.currentModelId) result.currentModelId = payload.currentModelId;
  result.configOptions = payload.configOptions ?? [];
  if (payload.promptCapabilities) result.promptCapabilities = payload.promptCapabilities;
  if (payload.agentInfo) result.agentInfo = payload.agentInfo;
  if (payload.authMethods) result.authMethods = payload.authMethods;
  if (payload.supportsAdditionalDirectories != null) {
    result.supportsAdditionalDirectories = payload.supportsAdditionalDirectories;
  }
  if (payload.capabilities) result.capabilities = payload.capabilities;
  if (payload.providersInjected !== undefined) result.providersInjected = payload.providersInjected;
  if (payload.providerAccessMode) result.providerAccessMode = payload.providerAccessMode;
  if (payload.contextDelivery) result.contextDelivery = payload.contextDelivery;
  return result;
}

/**
 * 登录闸门失败时追加 `reason:'auth'`（A11，可选字段，向后兼容）；
 * 文案沿用 `AuthRequiredError` 的「Kimi Code 未登录」。
 */
export function authFailureFields(error: unknown): { reason?: 'auth' } {
  return error instanceof AuthRequiredError ? { reason: 'auth' } : {};
}

interface RegisteredPayload {
  controllerId: string;
  resumeToken?: string;
  /** 云容器场景：是否存在待执行的初始化脚本（缺省/false 立即建立标准连接）。 */
  initializing?: boolean;
}

/** `workload:run` 批次结束摘要（成功/失败/被打断都会回调）。 */
export interface WorkloadBatchSummary {
  phase: 'init' | 'post';
  itemCount: number;
  /** 批次正常结束且无失败项为 completed；有失败/超时为 failed；被打断为 cancelled。 */
  status: 'completed' | 'failed' | 'cancelled';
  /** 失败/超时条目数。 */
  failedCount?: number;
  /** 批次是否被新批次/销毁流程打断（打断不得视为初始化完成）。 */
  cancelled?: boolean;
  error?: string;
}

export interface ConnectToServerOptions {
  serverName?: string;
  /**
   * Socket.IO 握手 `auth.token`：
   * - `string`：显式使用（controller-api 标准连接传 `ZAG_HOST_KEY`，worker 连接传一次性 token）；
   * - `false`：不发送 `auth.token`（既有本地控制器 legacy 行为由缺省值处理，通常无需使用）；
   * - 缺省：endpoint query `?token=`（兼容旧注入）否则用 `key`（cloud-controller 场景 key=token）。
   */
  handshakeToken?: string | false;
  /** `registered` 回调（云容器 supervisor 据此判断 `initializing`）。 */
  onRegistered?: (payload: RegisteredPayload) => void;
  /**
   * 连接生命周期回调（仅在 `--service-managed` 守护托管模式下注入）。
   * 在内部 `connect` / `registered` / `error` / `disconnect` 处理中调用，
   * 且**先于**既有 `process.exit`，用于落盘 `daemon-status.json`。
   */
  onConnectionStatus?: (status: DaemonConnectionStatus) => void;
  /** `workload:run` 批次结束回调（成功/失败都回调；用于 init 完成后建立标准连接）。 */
  onWorkloadBatchComplete?: (summary: WorkloadBatchSummary) => void;
  /**
   * `workload:run` 批次开始前的预处理（仅 `githubAuth === true` 批次触发）。
   * 云容器 worker 连接用于申请 Github 凭据；抛错时本批所有 item 回报 failed 且不执行脚本。
   */
  onBeforeWorkloadBatch?: (payload: WorkloadRunPayload) => Promise<void>;
  /**
   * 不启动本地 MCP 回环服务（双连接时仅由 controller-api 标准连接启动一次，
   * 避免 worker 连接重复监听同一端口）。
   */
  skipLocalMcpStart?: boolean;
  /**
   * 是否处理 `workload:run` / 重连重放（默认 true）。云容器的 controller-api 标准连接
   * 不处理工作负载事件，避免结果被重放到非 cloud-controller 侧。
   */
  handleWorkload?: boolean;
  /**
   * 是否持久化本地配置（resumeToken/清除 Key）。云容器模式必须为 false：
   * 容器内不读写 `~/.zag/config.toml`，避免凭据落盘。
   */
  persistConfig?: boolean;
  /**
   * 自定义 `shutdown` 处理（云容器双连接需同时关闭两端）。缺省保持既有行为：
   * 清理本地 Key、关闭 socket、退出进程。
   */
  onShutdown?: (payload: ShutdownPayload) => void;
  /**
   * 资源进程域管理器：仅标准 controller-api 连接注入（云容器 `/worker` 连接不注入）。
   * 未注入时保持旧行为：register 不上报能力、不注册 scope:* 处理器、不发送 scope:adopted。
   */
  scopeManager?: ScopeManager;
  /** 注入 logger（测试用）；缺省进程级单例，统一 `component: 'socketio-client'`。 */
  logger?: ObservationLogger;
  /**
   * 运行期模型下发（`harness:models`）的写盘目录覆盖（测试/定制场景）。
   * 缺省 `~/.config/opencode`、`~/.dsh` 与 `~/.zag/model-providers-state.json`。
   */
  harnessModelPaths?: {
    configDir?: string;
    dshHome?: string;
    statePath?: string;
  };
}

interface ErrorPayload {
  code: string;
  message: string;
}

interface ShutdownPayload {
  reason: string;
  /** 显式退出码（云容器升级事件传 0；缺省按 reason 分类，见 exit-codes.ts）。 */
  exitCode?: number;
}

interface AcpCheckPayload {
  requestId: string;
}

interface AcpProbeOptionsPayload {
  requestId: string;
  serverType: string;
}

interface AcpStartPayload {
  requestId: string;
  sessionId: string;
  serverType: string;
  cwd: string;
  mcpServers?: Array<{ name: string; command: string; args?: string[]; env?: Array<{ name: string; value: string }> }>;
  mcpEndpoint?: { token: string; serverNames: string[] };
  additionalDirectories?: string[];
  modeId?: string;
  modelId?: string;
  providersSync?: {
    enabled: boolean;
    spec?: import('./acp/adapters/types.js').GatewayProviderSpec;
  };
  /** 系统提示词（canonical；能力门控在 bridge：未声明 session.systemPrompt 则忽略） */
  systemPrompt?: import('./acp/adapters/types.js').AcpSystemPrompt;
  /** 资源进程域 ID（双重门控由平台保证；可选） */
  resourceScopeId?: string;
  /** 跨 Harness 会话接力交接包（Issue #726）与常驻 Bot 上下文（Issue #889） */
  context?: {
    handoffPack?: string;
    botContext?: string;
    /** acp:rebuild 回滚点前上下文（与 handoffPack 共用载荷形状） */
    systemPrompt?: import('./acp/adapters/types.js').AcpSystemPrompt;
    prependBlocks?: Array<{ type: 'text'; text: string }>;
  };
}

/** `acp:fork`（Server → Controller）：与 acp:start 同构 + 源会话 ACP id */
interface AcpForkPayload extends AcpStartPayload {
  /** 源会话平台 id（日志/追踪用） */
  sourceSessionId?: string;
  /** 源 ACP 会话 id（session/fork 的 sessionId） */
  forkFromExternalSessionId: string;
}

interface AcpSetTitlePayload {
  sessionId: string;
  title: string;
}

interface AcpMessagePayload {
  sessionId: string;
  message: {
    type: string;
    content: string;
    attachments?: Array<Record<string, unknown>>;
    parts?: import('./acp/bridge.js').AcpPromptPart[];
    checkpointTurnId?: string;
  };
}

// Summarize the MCP configuration of an acp:start/acp:resume payload for logs,
// without leaking the endpoint token.
function describeMcpConfig(data: { mcpServers?: unknown[]; mcpEndpoint?: { serverNames?: string[] } }): string {
  const parts: string[] = [];
  if (data.mcpServers && data.mcpServers.length > 0) {
    parts.push(`mcpServers=${data.mcpServers.length}`);
  }
  if (data.mcpEndpoint) {
    parts.push(`mcpEndpoint(serverNames=${JSON.stringify(data.mcpEndpoint.serverNames ?? null)})`);
  }
  return parts.length > 0 ? `mcp=[${parts.join(' ')}]` : 'mcp=[none]';
}

interface AcpCancelPayload {
  sessionId: string;
}

interface AcpStopPayload {
  sessionId: string;
  ackRequired?: boolean;
}

interface AcpSetConfigOptionPayload {
  sessionId: string;
  configId: string;
  value: string | boolean;
}

interface AcpDeleteHistorySessionPayload {
  requestId: string;
  sessionId: string;
  externalSessionId: string;
  cwd: string;
  serverType?: string;
}

interface AcpAuthenticatePayload {
  requestId: string;
  sessionId: string;
  methodId: string;
  /** 认证所需用户输入（如环境变量值）：仅内存透传，**不落库、不进日志**（契约 §2.26 红线） */
  input?: Record<string, unknown>;
}

interface AcpLogoutPayload {
  requestId: string;
  sessionId: string;
}

interface AcpSetModePayload {
  sessionId: string;
  modeId: string;
}

interface AcpSetModelPayload {
  sessionId: string;
  modelId: string;
}

interface AcpResumePayload {
  requestId: string;
  sessionId: string;
  externalSessionId: string;
  serverType: string;
  cwd: string;
  mcpEndpoint?: { token: string; serverNames: string[] };
  additionalDirectories?: string[];
  modeId?: string;
  modelId?: string;
  providersSync?: {
    enabled: boolean;
    spec?: import('./acp/adapters/types.js').GatewayProviderSpec;
  };
  /** 可选 Bot 上下文（Issue #889） */
  context?: { botContext?: string };
  /** 资源进程域 ID（双重门控由平台保证；可选） */
  resourceScopeId?: string;
}

interface AcpListSessionsPayload {
  requestId: string;
  serverType: string;
  cwd: string;
  cursor?: string | null;
}

interface AcpLoadSessionPayload {
  requestId: string;
  sessionId: string;
  serverType: string;
  cwd: string;
  /** 平台侧会话 ID（agent-api 预生成）：仅用于回放终端事件落库，不参与 ACP 调用。 */
  platformSessionId?: string;
}

interface FsBrowsePayload {
  requestId: string;
  path: string | null;
}

interface FsHomePayload {
  requestId: string;
}

interface GitCheckPayload {
  requestId: string;
  path: string;
}

interface GitInitPayload {
  requestId: string;
  path: string;
}

interface FsMkdirPayload {
  requestId: string;
  parentPath: string;
  folderName: string;
}

interface GitWorktreeAddPayload {
  requestId: string;
  repoPath: string;
  worktreePath: string;
  branch: string;
  /**
   * 可选：Worktree 级提交人；缺省 = 不写身份（沿用容器级 bot），旧 worker 忽略该字段。
   * `coAuthorName/coAuthorEmail` 成对出现时追加共同作者 trailer。
   */
  committer?: {
    name: string;
    email: string;
    coAuthorName?: string;
    coAuthorEmail?: string;
  };
}

interface GitWorktreeCoAuthorPayload {
  requestId: string;
  worktreePath: string;
  /** 缺省 = 关闭共同作者（仅清理本平台写入的受管配置）。 */
  coAuthor?: {
    name: string;
    email: string;
  };
}

interface GitWorktreeRemovePayload {
  requestId: string;
  repoPath: string;
  worktreePath: string;
}

interface GitStatusPayload {
  requestId: string;
  path: string;
  /** 基准分支（可选；缺省由服务层解析工作区默认分支）。 */
  baseBranch?: string;
}

interface GitCommitPayload {
  requestId: string;
  path: string;
  message: string;
  /** 缺省 true = 存量「全量暂存后提交」；false 仅提交已暂存内容。 */
  stageAll?: boolean;
  committer?: {
    name: string;
    email: string;
    coAuthorName?: string;
    coAuthorEmail?: string;
  };
}

interface GitDiffPayload {
  requestId: string;
  path: string;
  scope: 'WORKING_TREE' | 'VS_BASE' | 'CHECKPOINT_RANGE';
  filePath?: string;
  staged?: boolean;
  baseBranch?: string;
  fromRef?: string;
  toRef?: string | null;
}

interface GitStagePayload {
  requestId: string;
  path: string;
  paths: string[];
  staged: boolean;
}

interface GitPushPayload {
  requestId: string;
  path: string;
  remote?: string;
  branch?: string;
  setUpstream?: boolean;
}

interface GitPrPayload {
  requestId: string;
  path: string;
  action: 'create' | 'view';
  title?: string;
  body?: string;
  baseBranch?: string;
  draft?: boolean;
}

interface GitCheckpointPreviewPayload {
  requestId: string;
  sessionId: string;
  path: string;
  treeSha: string;
  commitSha: string;
  baseHeadSha?: string | null;
}

interface GitCheckpointRevertPayload {
  requestId: string;
  sessionId: string;
  path: string;
  treeSha: string;
  commitSha: string;
  baseHeadSha?: string | null;
  skippedPaths?: string[];
  skipPreRevert?: boolean;
}

interface GitCheckpointPrunePayload {
  requestId: string;
  sessionId: string;
  path: string;
  keep: number;
  preserveTurnSeqs?: number[];
}

interface AcpRebuildPayload extends AcpStartPayload {
  /** 回滚点前上下文（双路径注入；原 systemPrompt 与本字段拼接而非覆盖）——形状继承 AcpStartPayload.context */
}

export interface ParsedEndpoint {
  /** 服务源（协议 + host + port），不含 path/query，例如 `wss://cloud.example.com`。 */
  origin: string;
  /** Socket.IO namespace：旧 endpoint 为 `/`，带 pathname 的 endpoint 取其路径（如 `/worker`）。 */
  namespace: string;
  /** 握手 query 参数（如 `?token=xxx`）；旧 endpoint 为空对象。 */
  query: Record<string, string>;
}

/**
 * 解析 controller endpoint，区分「旧 controller-api endpoint」与「带 path/query 的 cloud-controller endpoint」。
 *
 * - `http://host:4001`          → namespace `/`、无 query（对 controller-api 旧行为零变化）
 * - `wss://host/worker?token=x` → namespace `/worker`、query `{ token: 'x' }`
 *
 * socket.io-client v4 原生即按此规则解析 URL（pathname→namespace、search→handshake query），
 * 因此 `connectToServer` 仍直接把 endpoint 透传给 `io()`。本函数用于单测锚定该解析口径，
 * 并为日志输出提供不含凭据的连接目标。
 */
export function parseEndpoint(endpoint: string): ParsedEndpoint {
  const result: ParsedEndpoint = { origin: endpoint, namespace: '/', query: {} };
  try {
    const url = new URL(endpoint);
    result.origin = url.origin;
    const pathname = url.pathname.replace(/\/+$/, '');
    result.namespace = pathname === '' ? '/' : pathname;
    for (const [name, value] of url.searchParams) {
      result.query[name] = value;
    }
  } catch {
    // 非法 URL：保持透传（origin=原始字符串、默认 namespace、无 query），与既有行为一致
  }
  return result;
}

export function extractHandshakeToken(endpoint: string): string | undefined {
  try {
    return new URL(endpoint).searchParams.get('token') ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * 从 endpoint 移除一次性 token query（问题 11：token 不进 URL/access log，改由 Socket.IO
 * 握手 `auth.token` 承载）。无 token 时原样返回。
 */
export function stripTokenFromEndpoint(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    if (!url.searchParams.has('token')) return endpoint;
    url.searchParams.delete('token');
    return url.toString();
  } catch {
    return endpoint;
  }
}

/**
 * 展开 Socket.IO 连接错误的底层细节。engine.io 的 TransportError 会携带
 * `type`/`description`/`context`（例如服务端返回非 101 状态、TLS 失败、协议错误），
 * 而 `message` 常常只有 "websocket error"，不足以定位问题。
 */
export function describeConnectError(err: Error): string {
  const detail = err as Error & { type?: string; description?: string; context?: unknown };
  const parts: string[] = [];
  if (detail.type) parts.push(`type=${detail.type}`);
  if (detail.description) parts.push(`description=${detail.description}`);
  if (detail.context !== undefined) {
    try {
      parts.push(`context=${JSON.stringify(detail.context)}`);
    } catch {
      parts.push('context=<unserializable>');
    }
  }
  return parts.length > 0 ? ` (${parts.join(' ')})` : '';
}

/**
 * 云容器模式重连退避：`1s → 2s → 4s → …`，封顶 30s（C-3）。
 * `attempt` 从 0 开始（首次断开后等待 1s）。
 */
export function cloudHostReconnectDelay(attempt: number): number {
  const safeAttempt = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  return Math.min(CLOUD_HOST_RECONNECT_MAX_MS, CLOUD_HOST_RECONNECT_BASE_MS * 2 ** safeAttempt);
}

export function connectToServer(
  endpoint: string,
  key: string,
  options?: ConnectToServerOptions,
): Socket {
  // 一次性 token 优先取 endpoint query（兼容旧注入），否则用 key（cloud-controller 场景 key=token）。
  // token 不再放进 URL，改经 Socket.IO 握手 auth 传递，避免进入 ingress/中间层访问日志。
  const endpointToken = extractHandshakeToken(endpoint);
  let handshakeToken: string | undefined;
  if (options?.handshakeToken === false) {
    handshakeToken = undefined;
  } else if (typeof options?.handshakeToken === 'string' && options.handshakeToken.length > 0) {
    handshakeToken = options.handshakeToken;
  } else {
    handshakeToken = endpointToken ?? (key || undefined);
  }
  const connectEndpoint = stripTokenFromEndpoint(endpoint);
  // 日志：缺省进程级单例；测试可注入（断言 records）。
  const log = options?.logger ?? rootLogger.child({ component: 'socketio-client' });
  // 仅注入 ScopeManager 的标准控制器连接启用资源进程域能力/处理器。
  const scopeManager = options?.scopeManager;
  if (scopeManager) {
    ptyManager.setScopeHooks?.({
      resolveScopeEnv: (scopeId, baseEnv) => scopeManager.buildScopeEnv(scopeId, baseEnv),
      wrapCommand: (scopeId, file, args) => {
        const cgroupPath = scopeManager.getCgroupPath(scopeId);
        const wrapped = wrapScopedCommand(file, args, { platform: platform(), cgroupPath });
        return { file: wrapped.command, args: wrapped.args };
      },
    });
  }

  // T-OBS13：握手 auth 注入当前活跃 span 的 traceparent（无活跃 span 不注入无效值）。
  // auth 用函数形态：每次连接尝试（含自动/手动重连）重新求值 → 重连时重新注入。
  const socket = createSocketIOClient(connectEndpoint, {
    transports: ['websocket'],
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 60000,
    auth: (cb: (data: object) => void) =>
      cb(injectTraceparent(handshakeToken ? { token: handshakeToken } : {})),
  });

  const heartbeat = new Heartbeat();
  const controllerName = options?.serverName || hostname();
  const persistConfig = options?.persistConfig !== false;
  const mcpRelay = new McpRelay((payload) => socket.emit('mcp:request', payload));
  // harness 使用前登录闸门：仅 `kimi_code` 生效（探测/拉起/恢复三处前置 ensure）。
  const authGate = new AcpAuthGate({
    emit: (event, payload) => {
      socket.emit(event, payload);
    },
  });
  // 2.26.0 起登录作为设置项主动操作：使用动作前只做登录态温和探测（不发起登录、不阻断）。
  const nudgeHarnessLogin = async (serverType: string, trigger: 'probe-options' | 'acp:start' | 'acp:resume'): Promise<void> => {
    if (serverType !== 'kimi_code') return;
    const loggedIn = await authGate.isLoggedIn(serverType);
    if (!loggedIn) {
      log.warn(
        { event: 'harness_login_nudge', serverType, trigger },
        'harness not logged in; please sign in from settings (usage is not blocked)',
      );
    }
  };
  const handleWorkload = options?.handleWorkload !== false;
  // 创建期引导快照：解析失败静默回退空表（不阻断容器启动），权威来源是 harness:specs 事件。
  if (handleWorkload) {
    dynamicHarnessRegistry.replace(parseHarnessSpecsEnv(process.env.ZAG_HARNESS_SPECS));
  }
  // 双连接（云容器）只启动一个本地 MCP 回环服务：worker 连接传 skipLocalMcpStart=true，
  // controller-api 标准连接负责启动（ACP 会话的 `mcpEndpoint` 走标准连接）。
  const localServer = options?.skipLocalMcpStart ? null : new LocalMcpServer(mcpRelay);
  // 回环 HTTP 服务在守护进程内只启动一次、进程退出前不停止（提案 Phase 2 要求全守护进程共享一个端口）。
  // 断线快速失败由 mcpRelay.handleDisconnect()（503）承担，无需随 socket 连接启停 HTTP 服务。
  // ready promise 保证 acp:start/acp:resume 读取 localServer.port 前服务已 listening（启动只 await 一次）。
  const mcpServerReady = localServer ? localServer.start() : Promise.resolve();
  mcpServerReady.catch((err: Error) => {
    log.error({ event: 'mcp_local_start_failed', err }, 'failed to start local MCP endpoint');
  });

  // Seed the fs:remove-dir whitelist with cwds of ACP processes that survived
  // a controller restart (their worktrees remain controller-managed).
  for (const entry of processRegistry.listEntries()) {
    fsHandler.registerAllowedPath(entry.cwd);
  }

  // 云容器模式（supervisor 注入 onShutdown）下，`KEY_ALREADY_ONLINE` 的主动 disconnect
  // 会停掉 Socket.IO 自动重连，且 supervisor 无兜底 → 主机永久离线（C-3）。
  // 这里用指数退避手动重连；正常 shutdown 时清除定时器，避免退出前再连。
  const cloudHostMode = typeof options?.onShutdown === 'function';
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let shutdownStarted = false;
  // 升级事件幂等守卫：已接受过升级后再次收到事件只回执拒绝，不重复停机。
  let upgradeAccepted = false;

  const clearReconnectTimer = (): void => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const scheduleReconnect = (): void => {
    if (!cloudHostMode || shutdownStarted) return;
    clearReconnectTimer();
    const attempt = reconnectAttempt;
    const delay = cloudHostReconnectDelay(attempt);
    reconnectAttempt += 1;
    log.info({ event: 'reconnect_scheduled', attempt, delayMs: delay }, 'connection lost; reconnecting');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (shutdownStarted) return;
      // 云容器保活/重启循环：每轮一个 span（attrs attempt），不逐 socket/进程事件开 span。
      withSpan(
        'cloud-host.reconnect',
        { attempt, delayMs: delay },
        () => {
          socket.connect();
        },
      );
    }, delay);
  };

  /** 统一 shutdown 入口：先停重连定时器，再交给 supervisor（避免与正常 shutdown 冲突）。 */
  const notifyShutdown = (payload: ShutdownPayload): void => {
    shutdownStarted = true;
    clearReconnectTimer();
    options?.onShutdown?.(payload);
  };

  // 守护托管模式的连接状态落盘（未注入回调时零行为变化）。回调异常不得影响连接链路。
  const reportConnectionStatus = (status: DaemonConnectionStatus): void => {
    try {
      options?.onConnectionStatus?.(status);
    } catch (err) {
      log.warn({ event: 'connection_status_callback_failed', err }, 'connection status callback failed');
    }
  };

  const cliHookServer = new CliHookServer({
    logger: log,
    onStatus: (event) => {
      if (!socket.connected) return false;
      socket.emit('cli:hook:status', {
        sessionId: event.sessionId,
        ptyId: event.ptyId,
        status: event.status,
        ...(event.message !== undefined ? { message: event.message } : {}),
        seq: event.seq,
        observedAt: event.observedAt,
      });
      return true;
    },
  });
  if (!handleWorkload) {
    ptyManager.setHookServer?.(cliHookServer);
  }

  socket.on('connect', async () => {
    reportConnectionStatus({ state: 'connecting' });
    // 注意：不在此重置 reconnectAttempt —— KEY_ALREADY_ONLINE 在 connect 之后经 error 送达，
    // 若此处归零会使退避永远停留在 1s（R2-6）。仅在 registered（真正注册成功）后重置。
    // 不直接打印 endpoint：cloud-controller 场景下 endpoint 含一次性 token，避免凭据进入日志
    const { origin, namespace } = parseEndpoint(connectEndpoint);
    log.info({ event: 'connected', origin, namespace }, 'connected to server');
    // node-pty 能力探测一次并缓存；缺失/异常降级 ptyAvailable=false，不阻塞注册。
    await ptyManager.probeAvailability();
    const resumeToken = persistConfig ? getResumeTokenFromConfig() : undefined;
    const registerPayload: Record<string, unknown> = {
      key,
      hostname: controllerName,
      version: CONTROLLER_VERSION,
      resumeToken,
      homeDir: homedir(),
      platform: platform(),
      ptyAvailable: ptyManager.isAvailable(),
      ...(ptyManager.isAvailable()
        ? { ptyFeatures: { tuiAttach: true, ptyCliHook: true } }
        : {}),
    };
    // 仅标准 controller-api 连接上报端口网关连接级能力（云容器 /worker 连接按既有惯例保持兼容）
    if (options?.handleWorkload !== true) {
      registerPayload.gatewayCapabilities = { concurrentHttp: true, wsProxy: true };
    }
    if (scopeManager) {
      try {
        registerPayload.resourceScopeCapabilities = await scopeManager.getCapabilities();
      } catch (error) {
        log.warn(
          {
            event: 'scope_capabilities_failed',
            err: error instanceof Error ? error : new Error(String(error)),
          },
          'failed to detect resource scope capabilities',
        );
        const capabilities: ResourceScopeCapabilities = {
          supported: false,
          cgroupV2: false,
          dockerProxy: false,
          platform: platform(),
        };
        registerPayload.resourceScopeCapabilities = capabilities;
      }
    }
    socket.emit('register', registerPayload);
    // 重连重放：将未确认的工作负载执行结果重新上报；服务端按终态幂等忽略（契约 §2.9）。
    // controller-api 标准连接不处理工作负载事件（handleWorkload=false），避免结果被重放到非 worker 侧。
    if (handleWorkload) {
      workloadExecutor.replayPendingResults((result) => socket.emit('workload:result', result));
    }
  });

  socket.on('registered', (data: RegisteredPayload) => {
    reportConnectionStatus({ state: 'connected' });
    log.info({ event: 'registered', controllerId: data.controllerId }, 'controller registered');
    // R2-6：注册成功才重置退避计数（connect 事件早于 register 结果，不能作为成功信号）。
    reconnectAttempt = 0;
    clearReconnectTimer();
    if (data.resumeToken && persistConfig) {
      saveResumeTokenToConfig(data.resumeToken);
      log.info({ event: 'resume_token_saved' }, 'resume token saved to config');
    }
    heartbeat.start(() => socket.emit('heartbeat'));
    void cliHookServer.flushPendingStatuses().catch(() => undefined);
    options?.onRegistered?.(data);
    if (scopeManager) {
      // 重连/启动后总是上报 scope:adopted（无本地域也必须发 { scopes: [] } 驱动平台对账）。
      void (async () => {
        let scopes: Array<{
          scopeId: string;
          generation: number;
          active: boolean;
          dockerProxyEnabled: boolean;
        }> = [];
        try {
          const adopted = await scopeManager.adopt();
          scopes = adopted.map((item) => ({
            scopeId: item.scopeId,
            generation: item.generation,
            active: item.active,
            dockerProxyEnabled: item.dockerProxyEnabled,
          }));
        } catch (error) {
          log.error(
            {
              event: 'scope_adopt_failed',
              err: error instanceof Error ? error : new Error(String(error)),
            },
            'scope adopt failed; reporting empty adopted list',
          );
        }
        socket.emit('scope:adopted', { scopes });
      })();
    }
  });

  if (scopeManager) {
    // scope 命令白名单校验 + 串行化由 ScopeManager 保证。
    socket.on('scope:init', async (raw: unknown) => {
      const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const requestId = typeof data.requestId === 'string' ? data.requestId : '';
      const scopeId = typeof data.scopeId === 'string' ? data.scopeId : '';
      const generation =
        typeof data.generation === 'number' && Number.isInteger(data.generation) && data.generation >= 0
          ? data.generation
          : null;
      if (!requestId || !isValidScopeId(scopeId) || generation === null) {
        log.warn({ event: 'scope_init_invalid_payload', requestId, scopeId }, 'scope:init ignored: invalid payload');
        socket.emit('scope:init:result', { requestId, scopeId, success: false, error: 'INVALID_PAYLOAD' });
        return;
      }
      log.info({ event: 'scope_init_command', requestId, scopeId, generation }, 'scope:init received');
      try {
        const runtime = await scopeManager.init(scopeId, generation);
        socket.emit('scope:init:result', { requestId, scopeId, success: true, runtime });
      } catch (error) {
        const code = scopeErrorCode(error, 'CGROUP_UNAVAILABLE');
        log.warn(
          { event: 'scope_init_failed', requestId, scopeId, generation, errorCode: code },
          'scope:init failed',
        );
        socket.emit('scope:init:result', { requestId, scopeId, success: false, error: code });
      }
    });

    socket.on('scope:release', async (raw: unknown) => {
      const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const requestId = typeof data.requestId === 'string' ? data.requestId : '';
      const scopeId = typeof data.scopeId === 'string' ? data.scopeId : '';
      let generation: number | undefined;
      let generationValid = true;
      if (data.generation !== undefined) {
        if (
          typeof data.generation === 'number' &&
          Number.isInteger(data.generation) &&
          data.generation >= 0
        ) {
          generation = data.generation;
        } else {
          generationValid = false;
        }
      }
      if (!requestId || !isValidScopeId(scopeId) || !generationValid) {
        log.warn({ event: 'scope_release_invalid_payload', requestId, scopeId }, 'scope:release ignored: invalid payload');
        socket.emit('scope:release:result', { requestId, scopeId, success: false, error: 'INVALID_PAYLOAD' });
        return;
      }
      log.info(
        { event: 'scope_release_command', requestId, scopeId, ...(generation !== undefined ? { generation } : {}) },
        'scope:release received',
      );
      try {
        const result = await scopeManager.release(scopeId, generation);
        socket.emit('scope:release:result', {
          requestId,
          scopeId,
          success: result.success,
          ...(result.error ? { error: result.error } : {}),
          ...(result.details ? { details: result.details } : {}),
        });
      } catch (error) {
        const code = scopeErrorCode(error, 'SCOPE_RELEASE_FAILED');
        log.warn(
          { event: 'scope_release_failed', requestId, scopeId, errorCode: code },
          'scope:release failed',
        );
        socket.emit('scope:release:result', { requestId, scopeId, success: false, error: code });
      }
    });

    socket.on('scope:reconcile', async (raw: unknown) => {
      const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const requestId = typeof data.requestId === 'string' ? data.requestId : '';
      const rawDesired = data.desired;
      const desired: ScopeReconcileDesired[] = [];
      let valid = Boolean(requestId) && Array.isArray(rawDesired);
      if (Array.isArray(rawDesired)) {
        for (const item of rawDesired) {
          if (!item || typeof item !== 'object') {
            valid = false;
            break;
          }
          const record = item as Record<string, unknown>;
          if (
            typeof record.scopeId !== 'string' ||
            !isValidScopeId(record.scopeId) ||
            typeof record.generation !== 'number' ||
            !Number.isInteger(record.generation) ||
            record.generation < 0 ||
            (record.action !== 'KEEP' && record.action !== 'RELEASE')
          ) {
            valid = false;
            break;
          }
          desired.push({
            scopeId: record.scopeId,
            generation: record.generation,
            action: record.action,
          });
        }
      }
      if (!valid) {
        log.warn({ event: 'scope_reconcile_invalid_payload', requestId }, 'scope:reconcile ignored: invalid payload');
        socket.emit('scope:reconcile:result', {
          requestId,
          success: false,
          error: 'INVALID_PAYLOAD',
          scopes: [],
        });
        return;
      }
      log.info(
        { event: 'scope_reconcile_command', requestId, count: desired.length },
        'scope:reconcile received',
      );
      try {
        const scopes = await scopeManager.reconcile(desired);
        socket.emit('scope:reconcile:result', { requestId, scopes });
      } catch (error) {
        const code = scopeErrorCode(error, 'SCOPE_RELEASE_FAILED');
        log.warn(
          { event: 'scope_reconcile_failed', requestId, errorCode: code },
          'scope:reconcile failed',
        );
        socket.emit('scope:reconcile:result', {
          requestId,
          success: false,
          error: code,
          scopes: [],
        });
      }
    });
  }

  socket.on('error', (data: ErrorPayload) => {
    // 先落盘终态再走既有分支（`process.exit` 之前）；`error` 为终态，后续 disconnect 不覆盖。
    reportConnectionStatus({ state: 'error', errorCode: data.code });
    if (data.code === 'SESSION_REPLACED') {
      // 同一 Key 的新登录已接管本连接：不重连（避免互踢），不清本地 Key，
      // 按服务端终止语义退出（入口不保活重启）。
      log.info({ event: 'session_replaced' }, 'connection replaced by a newer login');
      socket.disconnect();
      if (options?.onShutdown) {
        notifyShutdown({ reason: 'session_replaced' });
        return;
      }
      process.exit(EXIT_SERVER_SHUTDOWN);
      return;
    }
    log.error({ event: 'server_error', code: data.code, serverMessage: data.message }, 'server error');
    if (data.code === 'INVALID_TOKEN') {
      // token 已失效 = 已被服务端注销：服务端终止语义（退出码 42，入口不保活重启）。
      log.error({ event: 'invalid_token' }, 'Handshake token is no longer valid; the container has been deregistered.');
      socket.disconnect();
      if (options?.onShutdown) {
        notifyShutdown({ reason: `error: ${data.code}` });
        return;
      }
      process.exit(EXIT_SERVER_SHUTDOWN);
      return;
    }
    if (data.code === 'VERSION_MISMATCH') {
      log.error({ event: 'version_mismatch' }, 'The agent-controller version is not supported by the server.');
      log.error({ event: 'version_mismatch' }, 'Please upgrade agent-controller to 2.x (npm i -g agent-gear@2 or the matching release).');
      socket.disconnect();
      if (options?.onShutdown) {
        notifyShutdown({ reason: `version_mismatch: ${data.message}` });
        return;
      }
      process.exit(1);
      return;
    }
    if (data.code === 'KEY_ALREADY_ONLINE') {
      log.info({ event: 'key_already_online' }, 'clearing resume token and retrying connection');
      if (persistConfig) clearResumeTokenFromConfig();
      if (cloudHostMode) {
        // 云容器模式：disconnect() 会关闭 Socket.IO 自动重连，按指数退避手动重试（C-3）。
        log.info({ event: 'cloud_host_retry' }, 'cloud-host mode: retrying connection with backoff');
        socket.disconnect();
        scheduleReconnect();
        return;
      }
      // Don't exit, let the reconnection logic handle it
      socket.disconnect();
      return;
    }
    socket.disconnect();
    if (options?.onShutdown) {
      notifyShutdown({ reason: `error: ${data.code}` });
      return;
    }
    process.exit(1);
  });

  socket.on('unregistered', () => {
    log.info({ event: 'unregistered' }, 'unregistered from server');
    heartbeat.stop();
    if (persistConfig) clearConfigKey();
    if (options?.onShutdown) {
      notifyShutdown({ reason: 'unregistered' });
      return;
    }
    socket.close();
    process.exit(EXIT_SERVER_SHUTDOWN);
  });

  socket.on('shutdown', (data: ShutdownPayload) => {
    log.info({ event: 'shutdown_requested', reason: data.reason }, 'shutdown requested');
    shutdownStarted = true;
    clearReconnectTimer();
    const finishShutdown = (): void => {
      // 交互式 PTY：服务端终止即全量回收进程组（交互通道无恢复语义）
      void ptyManager.closeAll('shutdown');
      heartbeat.stop();
      if (options?.onShutdown) {
        // 云容器双连接：由 supervisor 统一关闭两端并退出（不发送 unregister）。
        notifyShutdown(data);
        return;
      }
      if (persistConfig) clearConfigKey();
      socket.close();
      // idle / 单连接：服务端终止 42、失败类 1（与云容器 supervisor 同一分类）。
      process.exit(resolveShutdownExitCode(data.reason));
    };
    // post 批次仍在执行时，等待其结束（≤5s）后再退出，避免清理脚本被中途打断。
    // 无批次在跑时保持同步退出，行为与现状完全一致。
    if (workloadExecutor.isRunning()) {
      workloadExecutor.waitForIdle(SHUTDOWN_WORKLOAD_WAIT_MS).then(finishShutdown);
    } else {
      finishShutdown();
    }
  });

  // 云容器升级事件（契约 `cloud-controller-websocket.md` §2.11/§2.12，agent-gear 2.20.0 起）。
  // worker **不执行安装**：回执后延迟 ~100ms（D5，保证 ack flush）再优雅退出 0，
  // 由入口保活链路完成「钉版安装 → 以新版本重启」。本地模式同样注册但事件永不到达
  // （controller-api 从不下发），仅保留 `process.exit(0)` 死路径。
  socket.on('agent-gear:upgrade', (data?: { targetVersion?: string }) => {
    const targetVersion = typeof data?.targetVersion === 'string' ? data.targetVersion : undefined;
    if (upgradeAccepted || shutdownStarted) {
      log.info(
        { event: 'agent_gear_upgrade', targetVersion, currentVersion: CONTROLLER_VERSION, accepted: false },
        'agent-gear upgrade rejected: shutting down',
      );
      socket.emit('agent-gear:upgrade:result', { accepted: false, reason: 'shutting_down' });
      return;
    }
    upgradeAccepted = true;
    log.info(
      { event: 'agent_gear_upgrade', targetVersion, currentVersion: CONTROLLER_VERSION, accepted: true },
      'agent-gear upgrade accepted',
    );
    socket.emit('agent-gear:upgrade:result', { accepted: true, currentVersion: CONTROLLER_VERSION });
    setTimeout(() => {
      if (shutdownStarted) return;
      if (options?.onShutdown) {
        // 云容器模式：由 supervisor 关闭双连接，以退出码 0 结束（入口保活重启并钉版安装）。
        notifyShutdown({ reason: 'agent-gear upgrade', exitCode: 0 });
        return;
      }
      // 本地模式死路径：复用既有「信号退出 0」语义，不新增退出码常量。
      process.exit(0);
    }, AGENT_GEAR_UPGRADE_SHUTDOWN_DELAY_MS);
  });

  // Workload events
  socket.on('workload:run', (data: WorkloadRunPayload) => {
    if (!handleWorkload) return;
    if (!data || !Array.isArray(data.items)) {
      // payload 可能携带容器 env（含 secret），日志必须脱敏后再输出。
      const secrets = collectSecretValues(process.env, data?.env);
      log.warn(
        { event: 'workload_invalid_payload', payload: redactSecrets(safeStringify(data), secrets) },
        'workload:run ignored: invalid payload',
      );
      return;
    }
    log.info(
      {
        event: 'workload_run',
        phase: data.phase,
        itemCount: data.items.length,
        ...(typeof data.budgetMs === 'number' ? { budgetMs: data.budgetMs } : {}),
      },
      'workload:run received',
    );
    const summary: WorkloadBatchSummary = {
      phase: data.phase,
      itemCount: data.items.length,
      status: 'completed',
    };
    workloadExecutor
      .runBatch(
        data,
        (result) => socket.emit('workload:result', result),
        { beforeGithubAuth: options?.onBeforeWorkloadBatch },
      )
      .then((outcome) => {
        const status: WorkloadBatchSummary['status'] = outcome.cancelled
          ? 'cancelled'
          : outcome.failedCount > 0
            ? 'failed'
            : 'completed';
        options?.onWorkloadBatchComplete?.({
          ...summary,
          status,
          cancelled: outcome.cancelled,
          failedCount: outcome.failedCount,
        });
      })
      .catch((error: Error) => {
        const secrets = collectSecretValues(process.env, data.env);
        const message = redactSecrets(error.message, secrets);
        // 错误消息可能含 secret（脚本 stderr 泄漏）：只落脱敏后的 message，不落原始 err。
        log.error({ event: 'workload_batch_failed', err: { message } }, 'workload batch execution failed');
        options?.onWorkloadBatchComplete?.({ ...summary, status: 'failed', error: message });
      });
  });

  // ACP events
  socket.on('acp:check', async (data: AcpCheckPayload) => {
    log.info({ event: 'acp_check', requestId: data.requestId }, 'acp check requested');
    const servers = await acpDetector.detect();
    socket.emit('acp:check:result', {
      requestId: data.requestId,
      servers,
    });
  });

  // 空实例探测：拉起指定工具的临时会话，收集 Mode/模型选项后关闭
  socket.on('acp:probe-options', async (data: AcpProbeOptionsPayload) => {
    log.info({ event: 'acp_probe_options', requestId: data.requestId, serverType: data.serverType }, 'acp:probe-options received');
    try {
      await nudgeHarnessLogin(data.serverType, 'probe-options');
      const options = await probeAcpServerOptions(data.serverType);
      log.info(
        {
          event: 'acp_probe_options_success',
          serverType: data.serverType,
          modeCount: options.modes.length,
          modelCount: options.availableModels.length,
        },
        'probe-options success',
      );
      socket.emit('acp:probe-options:result', {
        requestId: data.requestId,
        serverType: data.serverType,
        success: true,
        ...options,
      });
    } catch (error) {
      log.warn({ event: 'acp_probe_options_failed', serverType: data.serverType, err: error }, 'probe-options failed');
      socket.emit('acp:probe-options:result', {
        requestId: data.requestId,
        serverType: data.serverType,
        success: false,
        error: (error as Error).message,
        ...authFailureFields(error),
      });
    }
  });

  const runAcpBridgeStart = async (
    data: AcpStartPayload,
    options: {
      resultEvent: 'acp:start:result' | 'acp:fork:result' | 'acp:rebuild:result';
      logOp: 'acp:start' | 'acp:fork' | 'acp:rebuild';
      forkFromExternalSessionId?: string;
      includeSystemPrompt: boolean;
      context?: AcpRebuildPayload['context'];
    },
  ): Promise<void> => {
    const isRebuild = options.resultEvent === 'acp:rebuild:result';
    log.info(
      {
        event: options.logOp === 'acp:fork'
          ? 'acp_fork'
          : options.logOp === 'acp:rebuild'
            ? 'acp_rebuild'
            : 'acp_start',
        requestId: data.requestId,
        sessionId: data.sessionId,
        serverType: data.serverType,
        cwd: data.cwd,
        mcp: describeMcpConfig(data),
      },
      options.logOp === 'acp:fork'
        ? 'acp:fork received'
        : options.logOp === 'acp:rebuild'
          ? 'acp:rebuild received'
          : 'acp:start received',
    );

    try {
      await nudgeHarnessLogin(data.serverType, 'acp:start');
      // 同 sessionId 重复 start/fork（如超时后的兜底重试与迟到初始化交叠）：
      // 先停掉旧 bridge，避免同会话双进程、旧 bridge 泄漏
      const existingBridge = acpBridges.get(data.sessionId);
      if (existingBridge) {
        log.warn(
          { event: 'acp_start_replaced', sessionId: data.sessionId },
          'acp start/fork for session already has a bridge, stopping the previous one',
        );
        acpBridges.delete(data.sessionId);
        // silent：同 sessionId 重建时旧 bridge 不得向服务端发 stopped（会删除新会话映射）
        await existingBridge.stop({ silent: true }).catch(() => {});
      }
      const resourceScopeId = parsePayloadScopeId(data.resourceScopeId);
      const spawner = createSpawner(
        data.serverType,
        data.sessionId,
        data.cwd,
        scopeManager,
        resourceScopeId,
      );
      if (data.mcpEndpoint) {
        // 确保回环服务已 listening 后再读取 port 并注入（启动失败时 fail loudly，不静默注入端口 0）
        await mcpServerReady;
        if (!localServer) {
          throw new Error('MCP endpoint unavailable: local MCP server is not started on this connection');
        }
        if (localServer.port <= 0) {
          throw new Error(`MCP endpoint unavailable: local loopback server not listening (port=${localServer.port})`);
        }
        mcpRelay.registerSession(data.sessionId, {
          token: data.mcpEndpoint.token,
          serverNames: data.mcpEndpoint.serverNames,
        });
      }
      const bridge = new AcpSessionBridge(socket, {
        sessionId: data.sessionId,
        cwd: data.cwd,
        mcpServers: data.mcpServers,
        mcpEndpoint: data.mcpEndpoint,
        mcpPort: localServer?.port ?? 0,
        additionalDirectories: data.additionalDirectories,
        initialModeId: data.modeId,
        initialModelId: data.modelId,
        providersSync: data.providersSync,
        // fork 默认不透传 systemPrompt（D8）；start/rebuild 由 bridge 按能力快照门控。
        // rebuild 的原始 systemPrompt 与回滚上下文拼接（原在前，不覆盖）。
        ...(options.includeSystemPrompt && data.systemPrompt ? { systemPrompt: data.systemPrompt } : {}),
        ...(options.logOp === 'acp:start' && data.context?.handoffPack
          ? { handoffPack: data.context.handoffPack }
          : {}),
        ...(options.logOp === 'acp:start' && data.context?.botContext
          ? { botContext: data.context.botContext }
          : {}),
        ...(options.context?.systemPrompt ? { rollbackContextPrompt: options.context.systemPrompt } : {}),
        checkpointHandler,
        checkpointPath: data.cwd,
        onCheckpointCreated: (payload: CheckpointCreatedPayload) => {
          socket.emit('git:checkpoint:created', payload);
        },
        ...(options.context?.prependBlocks?.length
          ? { prependContextBlocks: options.context.prependBlocks }
          : {}),
        ...(resourceScopeId ? { resourceScopeId } : {}),
        ...(scopeManager ? { scopeManager } : {}),
      }, spawner);

      acpBridges.set(data.sessionId, bridge);

      // The session cwd is a controller-managed worktree: allow fs:remove-dir on it
      fsHandler.registerAllowedPath(data.cwd);
      // Registry lifecycle is bound to the bridge: any stop exit (user close,
      // agent exit, error) deregisters the PID so stale entries cannot pile up
      bridge.on('acp:stopped', (payload: { sessionId: string }) => {
        if (payload.sessionId !== data.sessionId) return;
        // 持有权守卫（与 onStopped 同口径）：旧 bridge 的迟到 stopped 不得注销新会话的
        // process registry / MCP relay 注册（否则对账盲区 + MCP 断链）。
        if (acpBridges.get(data.sessionId) !== bridge) return;
        processRegistry.deregister(data.sessionId);
        mcpRelay.unregisterSession(data.sessionId);
      });

      // Register PID in process registry after spawner starts
      const registerPid = () => {
        const pid = spawner.pid;
        if (pid) {
          processRegistry.register(data.sessionId, {
            pid,
            cwd: data.cwd,
            acpServerType: data.serverType,
          });
        }
      };
      // Register immediately if pid already available, otherwise wait for spawn
      registerPid();
      if (!spawner.pid) {
        spawner.closed.then(() => {}).catch(() => {});
        // Poll briefly for pid to appear after spawn
        const pollId = setInterval(() => {
          if (spawner.pid) {
            clearInterval(pollId);
            registerPid();
          }
        }, 50);
        setTimeout(() => clearInterval(pollId), 5000);
      }

      bridge.on('permission:sent', (requestId: string) => {
        permissionRequestBridge.set(requestId, bridge);
      });

      bridge.on('elicitation:sent', (requestId: string) => {
        elicitationRequestBridge.set(requestId, bridge);
      });

      // 超时 / 用户响应 / stop / complete 收敛后清理请求级映射，避免 Map 单调增长并释放 bridge
      bridge.on('permission:settled', (requestId: string) => {
        permissionRequestBridge.delete(requestId);
      });
      bridge.on('elicitation:settled', (requestId: string) => {
        elicitationRequestBridge.delete(requestId);
      });

      const onInitialized = (payload: Record<string, unknown>) => {
        if (payload.sessionId !== data.sessionId) return;
        bridge.off('acp:initialized', onInitialized);
        bridge.off('acp:stopped', onStopped);
        log.info(
          {
            event: options.logOp === 'acp:fork' ? 'acp_fork_result' : 'acp_start_result',
            requestId: data.requestId,
            sessionId: data.sessionId,
            success: true,
            externalSessionId: payload.acpSessionId,
          },
          `emitting ${options.resultEvent}`,
        );
        const result = buildAcpInitResult(payload);
        result.requestId = data.requestId;
        result.sessionId = data.sessionId;
        result.success = true;
        result.externalSessionId = payload.acpSessionId;
        if (isRebuild) {
          socket.emit(options.resultEvent, {
            requestId: data.requestId,
            sessionId: data.sessionId,
            success: true,
            acpSessionId: payload.acpSessionId,
          });
          return;
        }
        socket.emit(options.resultEvent, result);
      };

      const onStopped = (payload: { sessionId: string; reason: string; error?: string }) => {
        if (payload.sessionId !== data.sessionId) return;
        // 持有权守卫：同 sessionId 可能已被新 bridge 接管（stop 后立即 resume），
        // 旧 bridge 的迟到 stopped 不得删除新会话的注册/路由。
        // current === undefined 也视为「已不是当前持有者」（替换路径 delete→set 窗口），
        // 否则旧 bridge 会注销新会话刚注册的 MCP relay / process registry。
        const current = acpBridges.get(data.sessionId);
        if (current !== bridge) return;
        bridge.off('acp:initialized', onInitialized);
        bridge.off('acp:stopped', onStopped);
        acpBridges.delete(data.sessionId);
        processRegistry.deregister(data.sessionId);
        mcpRelay.unregisterSession(data.sessionId);
        log.info(
          {
            event: options.logOp === 'acp:fork' ? 'acp_fork_result' : 'acp_start_result',
            requestId: data.requestId,
            sessionId: data.sessionId,
            success: false,
            reason: payload.reason,
            error: payload.error ?? null,
          },
          `emitting ${options.resultEvent}`,
        );
        socket.emit(options.resultEvent, {
          requestId: data.requestId,
          sessionId: data.sessionId,
          success: false,
          error: payload.error ?? `ACP process stopped during initialization: ${payload.reason}`,
        });
      };

      bridge.on('acp:initialized', onInitialized);
      bridge.on('acp:stopped', onStopped);

      if (options.forkFromExternalSessionId) {
        log.info(
          { event: 'acp_bridge_fork', sessionId: data.sessionId, sourceSessionId: (data as AcpForkPayload).sourceSessionId },
          'calling bridge.forkSession()',
        );
        await bridge.forkSession(options.forkFromExternalSessionId);
      } else {
        log.info({ event: 'acp_bridge_start', sessionId: data.sessionId }, 'calling bridge.start()');
        await bridge.start();
      }
    } catch (error) {
      log.error(
        { event: options.logOp === 'acp:fork' ? 'acp_bridge_fork_failed' : 'acp_bridge_start_failed', sessionId: data.sessionId, err: error },
        'bridge initialization failed',
      );
      mcpRelay.unregisterSession(data.sessionId);
      socket.emit(options.resultEvent, {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: false,
        error: (error as Error).message,
        ...authFailureFields(error),
      });
    }
  };

  socket.on('acp:start', (data: AcpStartPayload) =>
    runAcpBridgeStart(data, {
      resultEvent: 'acp:start:result',
      logOp: 'acp:start',
      includeSystemPrompt: true,
    }));

  // 会话分叉（Server → Controller，契约 §2.43）：新会话专属 bridge 上执行 session/fork
  socket.on('acp:fork', (data: AcpForkPayload) =>
    runAcpBridgeStart(data, {
      resultEvent: 'acp:fork:result',
      logOp: 'acp:fork',
      forkFromExternalSessionId: data.forkFromExternalSessionId,
      includeSystemPrompt: false,
    }));

  // 同会话热重建（Server → Controller，契约 §2.47）：静默停旧 bridge → 全量配置拉新运行时
  socket.on('acp:rebuild', (data: AcpRebuildPayload) =>
    runAcpBridgeStart(data, {
      resultEvent: 'acp:rebuild:result',
      logOp: 'acp:rebuild',
      includeSystemPrompt: true,
      context: data.context,
    }));


  socket.on('acp:resume', async (data: AcpResumePayload) => {
    log.info(
      {
        event: 'acp_resume',
        requestId: data.requestId,
        sessionId: data.sessionId,
        serverType: data.serverType,
        externalSessionId: data.externalSessionId,
        cwd: data.cwd,
        mcp: describeMcpConfig(data),
      },
      'acp:resume received',
    );

    try {
      await nudgeHarnessLogin(data.serverType, 'acp:resume');
      // 同 sessionId 重复 resume/start：先停掉旧 bridge（同 acp:start 的防双进程处理）
      const existingBridge = acpBridges.get(data.sessionId);
      if (existingBridge) {
        log.warn(
          { event: 'acp_resume_replaced', sessionId: data.sessionId },
          'acp:resume for session already has a bridge, stopping the previous one',
        );
        acpBridges.delete(data.sessionId);
        // silent：同 sessionId 重建时旧 bridge 不得向服务端发 stopped（会删除新会话映射）
        await existingBridge.stop({ silent: true }).catch(() => {});
      }
      const resourceScopeId = parsePayloadScopeId(data.resourceScopeId);
      const spawner = createSpawner(
        data.serverType,
        data.sessionId,
        data.cwd,
        scopeManager,
        resourceScopeId,
      );
      if (data.mcpEndpoint) {
        // 确保回环服务已 listening 后再读取 port 并注入（启动失败时 fail loudly，不静默注入端口 0）
        await mcpServerReady;
        if (!localServer) {
          throw new Error('MCP endpoint unavailable: local MCP server is not started on this connection');
        }
        if (localServer.port <= 0) {
          throw new Error(`MCP endpoint unavailable: local loopback server not listening (port=${localServer.port})`);
        }
        mcpRelay.registerSession(data.sessionId, {
          token: data.mcpEndpoint.token,
          serverNames: data.mcpEndpoint.serverNames,
        });
      }
      const bridge = new AcpSessionBridge(socket, {
        sessionId: data.sessionId,
        cwd: data.cwd,
        mcpEndpoint: data.mcpEndpoint,
        mcpPort: localServer?.port ?? 0,
        additionalDirectories: data.additionalDirectories,
        // 初始 mode/model：resume 完成后、acp:initialized 之前应用（时序同 acp:start）
        initialModeId: data.modeId,
        initialModelId: data.modelId,
        providersSync: data.providersSync,
        ...(data.context?.botContext ? { botContext: data.context.botContext } : {}),
        ...(resourceScopeId ? { resourceScopeId } : {}),
        ...(scopeManager ? { scopeManager } : {}),
        checkpointHandler,
        checkpointPath: data.cwd,
        onCheckpointCreated: (payload: CheckpointCreatedPayload) => {
          socket.emit('git:checkpoint:created', payload);
        },
      }, spawner);

      acpBridges.set(data.sessionId, bridge);

      fsHandler.registerAllowedPath(data.cwd);
      bridge.on('acp:stopped', (payload: { sessionId: string }) => {
        if (payload.sessionId !== data.sessionId) return;
        // 持有权守卫（与 onStopped 同口径）：旧 bridge 的迟到 stopped 不得注销新会话的
        // process registry / MCP relay 注册（否则对账盲区 + MCP 断链）。
        if (acpBridges.get(data.sessionId) !== bridge) return;
        processRegistry.deregister(data.sessionId);
        mcpRelay.unregisterSession(data.sessionId);
      });

      bridge.on('permission:sent', (requestId: string) => {
        permissionRequestBridge.set(requestId, bridge);
      });

      bridge.on('elicitation:sent', (requestId: string) => {
        elicitationRequestBridge.set(requestId, bridge);
      });

      // 超时 / 用户响应 / stop / complete 收敛后清理请求级映射，避免 Map 单调增长并释放 bridge
      bridge.on('permission:settled', (requestId: string) => {
        permissionRequestBridge.delete(requestId);
      });
      bridge.on('elicitation:settled', (requestId: string) => {
        elicitationRequestBridge.delete(requestId);
      });

      const onInitialized = (payload: Record<string, unknown>) => {
        if (payload.sessionId !== data.sessionId) return;
        bridge.off('acp:initialized', onInitialized);
        bridge.off('acp:stopped', onStopped);
        const result = buildAcpInitResult(payload);
        result.requestId = data.requestId;
        result.sessionId = data.sessionId;
        result.success = true;
        socket.emit('acp:resume:result', result);
      };

      const onStopped = (payload: { sessionId: string; reason: string; error?: string }) => {
        if (payload.sessionId !== data.sessionId) return;
        // 持有权守卫：同 sessionId 可能已被新 bridge 接管（stop 后立即 resume），
        // 旧 bridge 的迟到 stopped 不得删除新会话的注册/路由。
        // current === undefined 也视为「已不是当前持有者」（替换路径 delete→set 窗口），
        // 否则旧 bridge 会注销新会话刚注册的 MCP relay / process registry。
        const current = acpBridges.get(data.sessionId);
        if (current !== bridge) return;
        bridge.off('acp:initialized', onInitialized);
        bridge.off('acp:stopped', onStopped);
        acpBridges.delete(data.sessionId);
        processRegistry.deregister(data.sessionId);
        mcpRelay.unregisterSession(data.sessionId);
        log.info(
          {
            event: 'acp_resume_result',
            requestId: data.requestId,
            sessionId: data.sessionId,
            success: false,
            reason: payload.reason,
            error: payload.error ?? null,
          },
          'emitting acp:resume:result',
        );
        socket.emit('acp:resume:result', {
          requestId: data.requestId,
          sessionId: data.sessionId,
          success: false,
          error: payload.error ?? `ACP resume failed: ${payload.reason}`,
        });
      };

      bridge.on('acp:initialized', onInitialized);
      bridge.on('acp:stopped', onStopped);

      await bridge.resume(data.externalSessionId);
    } catch (error) {
      log.error({ event: 'acp_bridge_resume_failed', sessionId: data.sessionId, err: error }, 'bridge.resume() failed');
      mcpRelay.unregisterSession(data.sessionId);
      socket.emit('acp:resume:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: false,
        error: (error as Error).message,
        ...authFailureFields(error),
      });
    }
  });

  // harness 登录取消（Server → Controller，契约 §2.38）：requestId 不匹配时忽略
  socket.on('harness:login:cancel', (data: { requestId?: string }) => {
    if (!data || typeof data.requestId !== 'string') {
      log.warn({ event: 'harness_login_cancel_invalid' }, 'harness:login:cancel ignored: invalid payload');
      return;
    }
    authGate.cancel(data.requestId);
  });

  // 主动发起登录（Server → Controller，契约 §2.38.1）：设置页「立即登录」；
  // 终态经既有 `harness:login:required` / `harness:login:succeeded` / `harness:login:failed` 上行。
  socket.on('harness:login:start', (data: { requestId?: string; serverType?: string }) => {
    if (!data || typeof data.requestId !== 'string' || data.requestId.length === 0
      || typeof data.serverType !== 'string' || data.serverType.length === 0) {
      log.warn({ event: 'harness_login_start_invalid' }, 'harness:login:start ignored: invalid payload');
      return;
    }
    const { requestId, serverType } = data;
    log.info({ event: 'harness_login_start', requestId, serverType }, 'harness:login:start received');
    void authGate.startLogin(serverType, requestId).catch((error: Error) => {
      log.error({ event: 'harness_login_start_failed', requestId, err: error }, 'harness:login:start failed');
      socket.emit('harness:login:failed', { requestId, reason: 'error', error: 'login flow failed' });
    });
  });

  // 主动登出（Server → Controller，契约 §2.38.2）
  socket.on('harness:logout', (data: { requestId?: string; serverType?: string }) => {
    if (!data || typeof data.requestId !== 'string' || data.requestId.length === 0
      || typeof data.serverType !== 'string' || data.serverType.length === 0) {
      log.warn({ event: 'harness_logout_invalid' }, 'harness:logout ignored: invalid payload');
      return;
    }
    const { requestId, serverType } = data;
    log.info({ event: 'harness_logout', requestId, serverType }, 'harness:logout received');
    void authGate.logout(serverType)
      .then((result) => {
        socket.emit('harness:logout:result', {
          requestId,
          success: result.success,
          ...(result.error ? { error: result.error } : {}),
        });
      })
      .catch((error: Error) => {
        log.error({ event: 'harness_logout_failed', requestId, err: error }, 'harness:logout failed');
        socket.emit('harness:logout:result', { requestId, success: false, error: 'logout failed' });
      });
  });

  // 登录态探测（Server → Controller，契约 §2.38.3）：只 stat 凭据目录，不读取不解析
  socket.on('harness:login:status', (data: { requestId?: string; serverType?: string }) => {
    if (!data || typeof data.requestId !== 'string' || data.requestId.length === 0
      || typeof data.serverType !== 'string' || data.serverType.length === 0) {
      log.warn({ event: 'harness_login_status_invalid' }, 'harness:login:status ignored: invalid payload');
      return;
    }
    const { requestId, serverType } = data;
    void authGate.isLoggedIn(serverType)
      .then((loggedIn) => {
        socket.emit('harness:login:status:result', {
          requestId,
          status: loggedIn ? 'logged_in' : 'logged_out',
        });
      })
      .catch(() => {
        socket.emit('harness:login:status:result', { requestId, status: 'unknown' });
      });
  });

  socket.on('acp:list-sessions', async (data: AcpListSessionsPayload) => {
    const serverType = data.serverType ?? 'opencode';
    log.info(
      { event: 'acp_list_sessions', requestId: data.requestId, serverType, cwd: data.cwd },
      'acp:list-sessions received',
    );
    const spawner = createSpawner(serverType, `sync_${Date.now()}`, data.cwd);
    const bridge = new AcpSyncBridge({ cwd: data.cwd }, spawner);
    try {
      await bridge.connect();
      const result = await bridge.listSessions(data.cwd, data.cursor);
      await bridge.disconnect();
      socket.emit('acp:list-sessions:result', {
        requestId: data.requestId,
        success: true,
        sessions: (result.sessions ?? []).map((s) => ({
          sessionId: s.sessionId,
          title: s.title ?? null,
          cwd: s.cwd,
          updatedAt: s.updatedAt ?? null,
        })),
        ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
      });
    } catch (error) {
      await bridge.disconnect().catch(() => {});
      log.error({ event: 'acp_list_sessions_failed', requestId: data.requestId, err: error }, 'list-sessions failed');
      socket.emit('acp:list-sessions:result', {
        requestId: data.requestId,
        success: false,
        error: (error as Error).message,
      });
    }
  });

  socket.on('acp:load-session', async (data: AcpLoadSessionPayload) => {
    const serverType = data.serverType ?? 'opencode';
    log.info(
      { event: 'acp_load_session', requestId: data.requestId, sessionId: data.sessionId, serverType, cwd: data.cwd },
      'acp:load-session received',
    );
    const spawner = createSpawner(serverType, `sync_${Date.now()}`, data.cwd);
    const bridge = new AcpSyncBridge({ cwd: data.cwd }, spawner);
    try {
      await bridge.connect();
      const { config, updates, terminalUpdates, terminalOutputChunks } = await bridge.loadSession(data.sessionId, data.cwd);
      await bridge.disconnect(data.sessionId);

      let title: string | null = null;
      const messages: Array<{ direction: 'input' | 'output'; type: string; content: string }> = [];

      for (const notification of updates) {
        const update = notification.update;
        let direction: 'input' | 'output';
        let type: string;

        switch (update.sessionUpdate) {
          case 'user_message_chunk':
            direction = 'input';
            type = 'text';
            break;
          case 'agent_message_chunk':
            direction = 'output';
            type = 'text';
            break;
          case 'tool_call':
          case 'tool_call_update':
            direction = 'output';
            type = 'tool_call';
            break;
          case 'plan':
            direction = 'output';
            type = 'plan';
            break;
          case 'session_info_update':
            direction = 'output';
            type = 'text';
            title = update.title ?? title;
            break;
          case 'usage_update':
          case 'config_option_update':
          case 'current_mode_update':
          case 'available_commands_update':
          default:
            direction = 'output';
            type = 'text';
            break;
        }

        messages.push({
          direction,
          type,
          content: JSON.stringify(update),
        });
      }

      // 历史回放终端事件（Issue #682 / D11）：不落 acpmessages，交由 controller-api
      // 按平台 sessionId 落入 SessionTerminal；chunk 在服务端合并进 output 快照。
      // 没有 platformSessionId 时上游无法定位导入会话，不上报（服务端也会拒绝暂存）。
      if (data.platformSessionId) {
        for (const terminal of terminalUpdates) {
          socket.emit('acp:load-session:terminal-update', {
            requestId: data.requestId,
            platformSessionId: data.platformSessionId,
            terminal,
          });
        }
        for (const chunk of terminalOutputChunks) {
          socket.emit('acp:load-session:terminal-output', {
            requestId: data.requestId,
            platformSessionId: data.platformSessionId,
            terminalId: chunk.terminalId,
            data: chunk.data,
          });
        }
      }

      socket.emit('acp:load-session:result', {
        requestId: data.requestId,
        success: true,
        sessionId: data.sessionId,
        title,
      });

      for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        socket.emit('acp:load-session:message', {
          requestId: data.requestId,
          direction: msg.direction,
          type: msg.type,
          content: msg.content,
        });
        if (i % 200 === 0) {
          await new Promise(r => setTimeout(r, 0));
        }
      }
      await new Promise(r => setTimeout(r, 5));
      socket.emit('acp:load-session:complete', { requestId: data.requestId });
    } catch (error) {
      await bridge.disconnect(data.sessionId).catch(() => {});
      log.error({ event: 'acp_load_session_failed', requestId: data.requestId, sessionId: data.sessionId, err: error }, 'load-session failed');
      log.info({ event: 'acp_load_session_error_result', requestId: data.requestId, socketConnected: socket.connected }, 'emitting error result');
      socket.emit('acp:load-session:result', {
        requestId: data.requestId,
        success: false,
        sessionId: data.sessionId,
        error: (error as Error).message,
      });
    }
  });

  socket.on('acp:message', (data: AcpMessagePayload) => {
    const bridge = acpBridges.get(data.sessionId);
    if (bridge) {
      bridge.sendInput(data.message);
    }
  });

  socket.on('acp:cancel', (data: AcpCancelPayload) => {
    const bridge = acpBridges.get(data.sessionId);
    if (bridge) {
      bridge.cancel();
    }
  });

  // 终端取消下行（Server → Controller，Issue #682）：按 sessionId 路由到 bridge；
  // bridge 缺失（会话已停止/未注册）时直接回失败回执，避免 Mutation 等待到 10s 超时。
  socket.on('acp:terminal:cancel', (data: { sessionId?: string; terminalId?: string; requestId?: string }) => {
    if (!data || typeof data.sessionId !== 'string' || typeof data.terminalId !== 'string'
      || typeof data.requestId !== 'string') {
      log.warn({ event: 'acp_terminal_cancel_invalid', payload: safeStringify(data) }, 'acp:terminal:cancel ignored: invalid payload');
      return;
    }
    const bridge = acpBridges.get(data.sessionId);
    if (bridge) {
      void bridge.cancelTerminal({
        sessionId: data.sessionId,
        terminalId: data.terminalId,
        requestId: data.requestId,
      });
      return;
    }
    socket.emit('acp:terminal:cancel:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      terminalId: data.terminalId,
      success: false,
      error: { code: 'TERMINAL_NOT_FOUND', message: 'terminal not found' },
    });
  });

  socket.on('acp:suspend', async (data: { requestId?: unknown; sessionId?: unknown }) => {
    const requestId = typeof data?.requestId === 'string' ? data.requestId : '';
    const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : '';
    if (!requestId || !sessionId) return;
    const bridge = acpBridges.get(sessionId);
    if (!bridge) {
      socket.emit('acp:suspend:result', { requestId, sessionId, success: true });
      return;
    }
    try {
      await bridge.suspend();
      if (acpBridges.get(sessionId) === bridge) acpBridges.delete(sessionId);
      processRegistry.deregister(sessionId);
      socket.emit('acp:suspend:result', { requestId, sessionId, success: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'suspend failed';
      socket.emit('acp:suspend:result', {
        requestId,
        sessionId,
        success: false,
        error: message.slice(0, 200),
      });
    }
  });

  socket.on('cli:start', async (data: Record<string, unknown>) => {
    const requestId = typeof data?.requestId === 'string' ? data.requestId : '';
    const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : '';
    if (!requestId || !sessionId) return;
    const cwd = typeof data?.cwd === 'string' ? data.cwd : '';
    const command = Array.isArray(data?.command) && data.command.every((item) => typeof item === 'string')
      ? (data.command as string[])
      : [];
    const hookEnvName = typeof data?.hookEnvName === 'string' ? data.hookEnvName : null;
    const resourceScopeId = scopeManager ? parsePayloadScopeId(data?.resourceScopeId) : undefined;
    const cliStartSink: PtySink = {
      started: () => undefined,
      data: (payload) => socket.emit('pty:data', payload),
      exit: (payload) => socket.emit('pty:exit', payload),
      error: (payload) => socket.emit('pty:error', payload),
    };
    const result = await ptyManager.startCliSession(
      {
        sessionId,
        cwd,
        command,
        hookEnvName,
        ...(resourceScopeId ? { resourceScopeId } : {}),
        cols: typeof data?.cols === 'number' ? data.cols : undefined,
        rows: typeof data?.rows === 'number' ? data.rows : undefined,
      },
      cliStartSink,
    );
    if (result.success && result.ptyId) {
      socket.emit('cli:start:result', {
        requestId,
        sessionId,
        success: true,
        ptyId: result.ptyId,
        cwd,
      });
    } else {
      socket.emit('cli:start:result', {
        requestId,
        sessionId,
        success: false,
        error: result.error ?? 'PTY_CLI_START_FAILED',
      });
    }
  });

  socket.on('cli:stop', async (data: { sessionId?: unknown; reason?: unknown; ackRequired?: unknown; requestId?: unknown; ptyId?: unknown }) => {
    const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : '';
    if (!sessionId) return;
    const requestId = typeof data?.requestId === 'string' ? data.requestId : '';
    const ptyId = ptyManager.hasSessionCli?.(sessionId) ?? (typeof data?.ptyId === 'string' && data.ptyId ? data.ptyId : null);
    const result = await ptyManager.stopCliSession(sessionId);
    socket.emit('cli:stopped', {
      sessionId,
      ...(requestId ? { requestId } : {}),
      ...(ptyId ? { ptyId } : {}),
      killed: result.killed,
      exitCode: result.exitCode ?? null,
      signal: result.signal ?? null,
      ...(result.reason ? { reason: result.reason } : {}),
    });
  });

  socket.on('acp:stop', async (data: AcpStopPayload) => {
    if (!data || typeof data.sessionId !== 'string') {
      log.warn({ event: 'acp_stop_invalid_payload', payload: safeStringify(data) }, 'acp:stop ignored: invalid payload');
      return;
    }
    log.info(
      { event: 'acp_stop', sessionId: data.sessionId, ackRequired: data.ackRequired ?? false },
      'acp stop requested',
    );
    const bridge = acpBridges.get(data.sessionId);
    let killedByRegistry = false;
    if (bridge) {
      await bridge.stop();
    } else {
      // Bridge not found: fallback to registry PID kill
      const entry = processRegistry.get(data.sessionId);
      if (entry) {
        log.info(
          { event: 'acp_stop_fallback_kill', sessionId: data.sessionId, pid: entry.pid },
          'bridge not found for session, killing by PID',
        );
        killedByRegistry = true;
        try {
          if (platform() === 'win32') {
            const { execFile } = await import('child_process');
            await new Promise<void>((resolve) => {
              execFile('taskkill', ['/PID', String(entry.pid), '/T', '/F'], () => resolve());
            });
          } else {
            process.kill(-entry.pid, 'SIGTERM');
            setTimeout(() => {
              // Probe before SIGKILL: the PID may have been reused after exit
              if (!isProcessAlive(entry.pid)) return;
              try { process.kill(-entry.pid, 'SIGKILL'); } catch { /* already dead */ }
            }, 5000);
          }
        } catch { /* process may already be dead */ }
        processRegistry.deregister(data.sessionId);
      }
    }
    // await 期间同 sessionId 可能已被新 bridge 接管（stop 后立即 resume）：
    // 仅当自己仍是当前持有者时才清理映射/回 ack，避免误杀新会话（R6c）。
    const stillCurrent = bridge
      ? acpBridges.get(data.sessionId) === bridge
      : !acpBridges.get(data.sessionId);
    if (stillCurrent) {
      if (bridge) acpBridges.delete(data.sessionId);
      mcpRelay.unregisterSession(data.sessionId);
      if (data.ackRequired) {
        socket.emit('acp:stopped', {
          sessionId: data.sessionId,
          reason: 'user_close',
          killed: killedByRegistry,
        });
      }
    }
  });

  socket.on('acp:set-mode', (data: AcpSetModePayload) => {
    log.info({ event: 'acp_set_mode', sessionId: data.sessionId, modeId: data.modeId }, 'acp:set-mode received');
    const bridge = acpBridges.get(data.sessionId);
    if (bridge) {
      bridge.setMode(data.modeId).catch((err) => {
        log.error({ event: 'acp_set_mode_failed', sessionId: data.sessionId, err }, 'setMode failed');
      });
    }
  });

  socket.on('acp:set-model', (data: AcpSetModelPayload) => {
    log.info({ event: 'acp_set_model', sessionId: data.sessionId, modelId: data.modelId }, 'acp:set-model received');
    const bridge = acpBridges.get(data.sessionId);
    if (bridge) {
      bridge.setModel(data.modelId).catch((err) => {
        log.error({ event: 'acp_set_model_failed', sessionId: data.sessionId, err }, 'setModel failed');
      });
    }
  });

  socket.on('acp:set-config-option', (data: AcpSetConfigOptionPayload) => {
    log.info(
      { event: 'acp_set_config_option', sessionId: data.sessionId, configId: data.configId },
      'acp:set-config-option received',
    );
    const bridge = acpBridges.get(data.sessionId);
    if (!bridge) {
      socket.emit('acp:set-config-option:result', {
        sessionId: data.sessionId,
        success: false,
        configId: data.configId,
        error: 'ACP bridge not found for session',
      });
      return;
    }
    // 成功时 bridge 内部已用响应快照更新 configOptions 并 emit acp:config-options
    bridge.setConfigOption(data.configId, data.value).then(
      () => {
        socket.emit('acp:set-config-option:result', {
          sessionId: data.sessionId,
          success: true,
          configId: data.configId,
        });
      },
      (err) => {
        log.error(
          { event: 'acp_set_config_option_failed', sessionId: data.sessionId, configId: data.configId, err },
          'setConfigOption failed',
        );
        socket.emit('acp:set-config-option:result', {
          sessionId: data.sessionId,
          success: false,
          configId: data.configId,
          error: (err as Error).message,
        });
      },
    );
  });

  // 标题回写（Server → Controller，契约 §2.44）：best-effort，回执 title 为 Agent 存储值
  socket.on('acp:set-title', (data: AcpSetTitlePayload) => {
    log.info(
      { event: 'acp_set_title', sessionId: data.sessionId, titleLength: data.title?.length ?? 0 },
      'acp:set-title received',
    );
    const bridge = acpBridges.get(data.sessionId);
    if (!bridge) {
      socket.emit('acp:set-title:result', {
        sessionId: data.sessionId,
        success: false,
        error: 'ACP bridge not found for session',
      });
      return;
    }
    bridge.setSessionTitle(data.title).then(
      (title) => {
        socket.emit('acp:set-title:result', {
          sessionId: data.sessionId,
          success: true,
          ...(title ? { title } : {}),
        });
      },
      (err) => {
        log.warn(
          { event: 'acp_set_title_failed', sessionId: data.sessionId, err },
          'setSessionTitle failed',
        );
        socket.emit('acp:set-title:result', {
          sessionId: data.sessionId,
          success: false,
          error: (err as Error).message,
        });
      },
    );
  });

  socket.on('acp:delete-history-session', async (data: AcpDeleteHistorySessionPayload) => {
    const serverType = data.serverType ?? 'opencode';
    log.info(
      {
        event: 'acp_delete_history_session',
        requestId: data.requestId,
        sessionId: data.sessionId,
        externalSessionId: data.externalSessionId,
        cwd: data.cwd,
      },
      'acp:delete-history-session received',
    );
    const spawner = createSpawner(serverType, `sync_${Date.now()}`, data.cwd);
    const bridge = new AcpSyncBridge({ cwd: data.cwd }, spawner);
    try {
      await bridge.connect();
      if (!bridge.supportsDelete()) {
        await bridge.disconnect().catch(() => {});
        socket.emit('acp:delete-history-session:result', {
          requestId: data.requestId,
          sessionId: data.sessionId,
          success: false,
          supported: false,
          error: 'Session delete not supported by agent',
        });
        return;
      }
      await bridge.deleteSession(data.externalSessionId);
      await bridge.disconnect();
      socket.emit('acp:delete-history-session:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: true,
        supported: true,
      });
    } catch (error) {
      await bridge.disconnect().catch(() => {});
      log.error(
        { event: 'acp_delete_history_session_failed', requestId: data.requestId, sessionId: data.sessionId, err: error },
        'delete-history-session failed',
      );
      socket.emit('acp:delete-history-session:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: false,
        supported: true,
        error: (error as Error).message,
      });
    }
  });

  socket.on('acp:authenticate', async (data: AcpAuthenticatePayload) => {
    // `input` 承载认证凭据：日志只记 sessionId/methodId/requestId，禁止打印 input（契约 §2.26 红线）
    log.info(
      { event: 'acp_authenticate', requestId: data.requestId, sessionId: data.sessionId, methodId: data.methodId },
      'acp:authenticate received',
    );
    const bridge = acpBridges.get(data.sessionId);
    try {
      if (!bridge) throw new Error('ACP bridge not found for session');
      await bridge.authenticate(data.methodId, data.input);
      socket.emit('acp:authenticate:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: true,
      });
    } catch (error) {
      log.error(
        { event: 'acp_authenticate_failed', requestId: data.requestId, sessionId: data.sessionId, err: error },
        'authenticate failed',
      );
      socket.emit('acp:authenticate:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: false,
        error: (error as Error).message,
      });
    }
  });

  socket.on('acp:logout', async (data: AcpLogoutPayload) => {
    log.info({ event: 'acp_logout', requestId: data.requestId, sessionId: data.sessionId }, 'acp:logout received');
    const bridge = acpBridges.get(data.sessionId);
    try {
      if (!bridge) throw new Error('ACP bridge not found for session');
      await bridge.logout();
      socket.emit('acp:logout:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: true,
      });
    } catch (error) {
      log.error(
        { event: 'acp_logout_failed', requestId: data.requestId, sessionId: data.sessionId, err: error },
        'logout failed',
      );
      socket.emit('acp:logout:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: false,
        error: (error as Error).message,
      });
    }
  });

  // File system events
  socket.on('fs:browse', async (data: FsBrowsePayload) => {
    log.info({ event: 'fs_browse', requestId: data.requestId, path: data.path }, 'fs browse requested');
    try {
      const targetPath = data.path || homedir();

      // On Windows, listing '/' should return available drive letters
      if ((data.path === '/' || data.path === '') && platform() === 'win32') {
        const drives: Array<{ name: string; path: string; isDirectory: boolean }> = [];
        for (let i = 65; i <= 90; i++) {
          const letter = String.fromCharCode(i);
          const drivePath = `${letter}:\\`;
          try {
            await access(drivePath);
            drives.push({ name: `${letter}:`, path: drivePath, isDirectory: true });
          } catch { /* drive not available */ }
        }
        socket.emit('fs:browse:result', { requestId: data.requestId, entries: drives });
        return;
      }

      const entries = await readdir(targetPath, { withFileTypes: true });
      const result = entries
        .filter((entry) => !entry.name.startsWith('.'))
        .map((entry) => ({
          name: entry.name,
          path: join(targetPath, entry.name),
          isDirectory: entry.isDirectory(),
        }))
        .sort((a, b) => {
          if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
      socket.emit('fs:browse:result', { requestId: data.requestId, entries: result });
    } catch (error) {
      log.error({ event: 'fs_browse_failed', requestId: data.requestId, err: error }, 'fs browse error');
      socket.emit('fs:browse:result', { requestId: data.requestId, entries: [] });
    }
  });

  socket.on('fs:home', async (data: FsHomePayload) => {
    log.info({ event: 'fs_home', requestId: data.requestId }, 'fs home requested');
    const homePath = homedir();
    socket.emit('fs:home:result', { requestId: data.requestId, path: homePath });
  });

  socket.on('git:check', async (data: GitCheckPayload) => {
    const result = await gitHandler.check(data.path);
    socket.emit('git:check:result', { requestId: data.requestId, ...result });
  });

  socket.on('git:init', async (data: GitInitPayload) => {
    const result = await gitHandler.init(data.path);
    socket.emit('git:init:result', { requestId: data.requestId, ...result });
  });

  // 轮次快照与回滚（契约 §3.27）
  socket.on('git:checkpoint:preview', async (data: GitCheckpointPreviewPayload) => {
    try {
      const result = await checkpointHandler.preview(
        data.path,
        data.treeSha,
        data.commitSha,
        data.baseHeadSha ?? null,
      );
      socket.emit('git:checkpoint:preview:result', { requestId: data.requestId, success: true, ...result });
    } catch (error) {
      socket.emit('git:checkpoint:preview:result', {
        requestId: data.requestId,
        success: false,
        error: (error as Error).message,
      });
    }
  });

  socket.on('git:checkpoint:revert', async (data: GitCheckpointRevertPayload) => {
    const result = await checkpointHandler.revert(data.path, data.sessionId, data.treeSha, data.commitSha, {
      ...(data.skippedPaths ? { skippedPaths: data.skippedPaths } : {}),
      ...(data.skipPreRevert ? { skipPreRevert: true } : {}),
    });
    socket.emit('git:checkpoint:revert:result', { requestId: data.requestId, ...result });
  });

  socket.on('git:checkpoint:prune', async (data: GitCheckpointPrunePayload) => {
    const result = await checkpointHandler.prune(
      data.path,
      data.sessionId,
      data.keep,
      data.preserveTurnSeqs ?? [],
    );
    socket.emit('git:checkpoint:prune:result', { requestId: data.requestId, ...result });
  });

  // Worktree / Git extension events
  socket.on('fs:mkdir', async (data: FsMkdirPayload) => {
    const result = await fsHandler.mkdir(data.parentPath, data.folderName);
    if (result.success && result.path) {
      fsHandler.registerAllowedPath(result.path);
    }
    socket.emit('fs:mkdir:result', { requestId: data.requestId, ...result });
  });

  socket.on('git:worktree:add', async (data: GitWorktreeAddPayload) => {
    const result = await worktreeHandler.add(data.repoPath, data.worktreePath, data.branch, data.committer);
    if (result.success) {
      fsHandler.registerAllowedPath(data.worktreePath);
    }
    socket.emit('git:worktree:add:result', { requestId: data.requestId, ...result });
  });

  socket.on('git:worktree:coauthor', async (data: GitWorktreeCoAuthorPayload) => {
    const result = await worktreeHandler.configureCoAuthor(data.worktreePath, data.coAuthor);
    socket.emit('git:worktree:coauthor:result', { requestId: data.requestId, ...result });
  });

  socket.on('git:worktree:remove', async (data: GitWorktreeRemovePayload & { force?: boolean }) => {
    const result = await worktreeHandler.remove(data.repoPath, data.worktreePath, data.force);
    socket.emit('git:worktree:remove:result', { requestId: data.requestId, ...result });
  });

  socket.on('git:status', async (data: GitStatusPayload) => {
    const result = await gitHandler.status(data.path, data.baseBranch);
    socket.emit('git:status:result', { requestId: data.requestId, ...result });
  });

  socket.on('git:commit', async (data: GitCommitPayload) => {
    const result = await gitHandler.commit(data.path, {
      message: data.message,
      ...(data.stageAll !== undefined ? { stageAll: data.stageAll } : {}),
      ...(data.committer ? { committer: data.committer } : {}),
    });
    socket.emit('git:commit:result', { requestId: data.requestId, ...result });
  });

  socket.on('git:diff', async (data: GitDiffPayload) => {
    const result = await gitHandler.diff(data.path, {
      scope: data.scope,
      ...(data.filePath !== undefined ? { filePath: data.filePath } : {}),
      ...(data.staged !== undefined ? { staged: data.staged } : {}),
      ...(data.baseBranch !== undefined ? { baseBranch: data.baseBranch } : {}),
      ...(data.fromRef !== undefined ? { fromRef: data.fromRef } : {}),
      ...(data.toRef !== undefined ? { toRef: data.toRef } : {}),
    });
    socket.emit('git:diff:result', { requestId: data.requestId, ...result });
  });

  socket.on('git:stage', async (data: GitStagePayload) => {
    const result = await gitHandler.stage(data.path, data.paths, data.staged);
    socket.emit('git:stage:result', { requestId: data.requestId, ...result });
  });

  socket.on('git:push', async (data: GitPushPayload) => {
    const result = await gitHandler.push(data.path, {
      ...(data.remote !== undefined ? { remote: data.remote } : {}),
      ...(data.branch !== undefined ? { branch: data.branch } : {}),
      ...(data.setUpstream !== undefined ? { setUpstream: data.setUpstream } : {}),
    });
    socket.emit('git:push:result', { requestId: data.requestId, ...result });
  });

  socket.on('git:pr', async (data: GitPrPayload) => {
    const result = await gitHandler.prFallback(data.path, {
      action: data.action,
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.body !== undefined ? { body: data.body } : {}),
      ...(data.baseBranch !== undefined ? { baseBranch: data.baseBranch } : {}),
      ...(data.draft !== undefined ? { draft: data.draft } : {}),
    });
    socket.emit('git:pr:result', { requestId: data.requestId, ...result });
  });

  // 只读 GitHub Tracker 命令族（Issue #892 / #515）：payload 白名单校验/只读 gh 查询在 Handler 内完成
  socket.on('github:tracker', async (data: GitHubTrackerPayload) => {
    const result = await githubTrackerHandler.handle(data);
    socket.emit('github:tracker:result', { requestId: data?.requestId, ...result });
  });

  // Worktree list event
  socket.on('git:worktree:list', async (data: { requestId: string; workspacePath: string }) => {
    log.info(
      { event: 'git_worktree_list', requestId: data.requestId, workspacePath: data.workspacePath },
      'git:worktree:list received',
    );
    const result = await worktreeHandler.list(data.workspacePath);
    socket.emit('git:worktree:list:result', { requestId: data.requestId, ...result });
  });

  // FS remove-dir event
  socket.on('fs:remove-dir', async (data: { requestId: string; path: string }) => {
    log.info({ event: 'fs_remove_dir', requestId: data.requestId, path: data.path }, 'fs:remove-dir received');
    const result = await fsHandler.removeDir(data.path);
    if (result.success) {
      fsHandler.unregisterAllowedPath(data.path);
    }
    socket.emit('fs:remove-dir:result', { requestId: data.requestId, ...result });
  });

  // FS read-file event（契约 §3.25/§3.26：白名单限量文本读取）
  socket.on('fs:read-file', async (data: { requestId: string; path: string; maxBytes?: number }) => {
    log.info({ event: 'fs_read_file', requestId: data.requestId, path: data.path }, 'fs:read-file received');
    const result = await fsHandler.readFile(data.path, data.maxBytes);
    socket.emit('fs:read-file:result', { requestId: data.requestId, ...result });
  });

  // 常驻项目 Bot 路径锁定文件读写（契约 §8）
  socket.on(
    'bot:memory:read',
    async (data: { requestId: string; workingDirectoryPath: string; slug: string; file: string }) => {
      const result = await botMemoryHandler.read({
        workingDirectoryPath: data.workingDirectoryPath,
        slug: data.slug,
        file: data.file,
      });
      socket.emit('bot:memory:read:result', { requestId: data.requestId, ...result });
    },
  );
  socket.on(
    'bot:memory:write',
    async (data: {
      requestId: string;
      workingDirectoryPath: string;
      slug: string;
      file: string;
      content: string;
      expectedSha256?: string | null;
    }) => {
      const result = await botMemoryHandler.write({
        workingDirectoryPath: data.workingDirectoryPath,
        slug: data.slug,
        file: data.file,
        content: data.content,
        expectedSha256: data.expectedSha256,
      });
      socket.emit('bot:memory:write:result', { requestId: data.requestId, ...result });
    },
  );

  // 项目工作流模板扫描（契约 §3.27/§3.28：固定子目录 + .json + 体积上限）
  socket.on('workflow-templates:scan', async (data: { requestId: string; path: string }) => {
    log.info(
      { event: 'workflow_templates_scan', requestId: data.requestId, path: data.path },
      'workflow-templates:scan received',
    );
    const result = await scanWorkflowTemplates(data.path);
    socket.emit('workflow-templates:scan:result', { requestId: data.requestId, ...result });
  });

  // 仓库内建知识库扫描（契约 §3.29/§3.30：三个来源 + knowledge-base.json + 分级上限）
  socket.on('knowledge-bases:scan', async (data: { requestId: string; path: string }) => {
    log.info(
      { event: 'knowledge_bases_scan', requestId: data.requestId, path: data.path },
      'knowledge-bases:scan received',
    );
    const result = await scanKnowledgeBases(data.path);
    socket.emit('knowledge-bases:scan:result', { requestId: data.requestId, ...result });
  });

  // 运行期 Provider 全量同步（契约 §2.42）：定向下发，无需重开会话。
  socket.on('acp:providers:sync', async (data: {
    requestId?: unknown;
    sessionId?: unknown;
    mode?: unknown;
    spec?: unknown;
  }) => {
    const requestId = typeof data?.requestId === 'string' ? data.requestId : '';
    const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : '';
    const spec = data?.spec as import('./acp/adapters/types.js').GatewayProviderSpec | undefined;
    const bridge = sessionId ? acpBridges.get(sessionId) : undefined;
    const fail = (
      code: string,
      message: string,
      providerAccessMode: 'file-sync' | 'fallback' = 'fallback',
    ): void => {
      // spec 内的会话级代理 Token 不在进程 env 中：一并纳入脱敏集合，防止 Agent 拒绝报文回显泄露
      const specSecrets = [
        spec?.token?.value,
        ...(spec?.entries ?? []).map((entry) => entry?.auth?.value),
      ].filter((value): value is string => typeof value === 'string' && value.length > 0);
      const secrets = [...collectSecretValues(process.env), ...specSecrets];
      socket.emit('acp:providers:sync:result', {
        requestId,
        sessionId,
        success: false,
        injected: false,
        providerAccessMode,
        error: { code, message: redactSecrets(message, secrets) },
      });
    };
    if (!bridge) {
      fail('AGENT_UNAVAILABLE', 'ACP session is not available');
      return;
    }
    if (!spec || !Array.isArray(spec.entries)) {
      fail('INJECT_REJECTED', 'invalid providers spec');
      return;
    }
    if (!providersSyncHostGateEnabled()) {
      socket.emit('acp:providers:sync:result', {
        requestId,
        sessionId,
        success: true,
        injected: false,
        providerAccessMode: 'file-sync',
        appliedProviderIds: [],
      });
      return;
    }
    try {
      const appliedProviderIds = await bridge.syncProviders(spec);
      socket.emit('acp:providers:sync:result', {
        requestId,
        sessionId,
        success: true,
        injected: true,
        providerAccessMode: 'protocol',
        appliedProviderIds,
      });
      log.info(
        { event: 'providers_sync_applied', requestId, sessionId, count: appliedProviderIds.length },
        'providers sync applied',
      );
    } catch (error) {
      const err = error as Error & { code?: string };
      const code = err.code ?? 'INJECT_REJECTED';
      // 动态失败按 D11 回退：反投影 spec 全量重写本地文件，保持会话可用
      void bridge.fallbackToFiles(spec).catch((fallbackErr) => {
        log.warn({ event: 'providers_sync_fallback_failed', sessionId, err: fallbackErr }, 'providers sync fallback rewrite failed');
      });
      fail(code, err.message);
    }
  });

  // 运行期模型下发（契约 §2.13/§2.14）：全量替换 opencode/dsh 的模型配置。
  // 仅 `/worker` 连接处理（handleWorkload=true）；标准连接零响应。
  socket.on(
    'harness:models',
    async (data: { requestId?: unknown; provision?: unknown; minimal?: unknown }) => {
    if (!handleWorkload) return;
    const requestId = typeof data?.requestId === 'string' ? data.requestId : '';
    // 精简模式由服务端判定并随载荷下发（平台开关 + 会话接入方式）；旧服务端不带该字段 → 全量。
    const minimal = data?.minimal === true;
    log.info({ event: 'harness_models', requestId, minimal }, 'harness:models received');

    const secrets = collectSecretValues(process.env);
    const fail = (message: string, appliedTypes: string[] = []): void => {
      // 错误文本可能含调用栈/上游片段：统一脱敏后再回包（契约 §2.14）。
      const error = redactSecrets(message, secrets);
      log.warn({ event: 'harness_models_failed', requestId, error }, 'harness:models failed');
      socket.emit('harness:models:result', {
        requestId,
        success: false,
        appliedTypes,
        error,
      });
    };

    let provision: ReturnType<typeof parseModelProvision>;
    try {
      // 载荷非法也回报 success:false，避免服务端空等（契约 §2.13）。
      provision = parseModelProvision(data?.provision);
    } catch (error) {
      fail((error as Error).message);
      return;
    }

    const env = await resolveConfiguredCredentials({
      configDir: options?.harnessModelPaths?.configDir,
      dshHome: options?.harnessModelPaths?.dshHome,
    });
    if (env.modelApiKey) {
      // 配置回读的凭据不在进程 env 中：并入脱敏集合，避免错误文本带出原值。
      secrets.push(env.modelApiKey);
    }
    if (!env.modelBaseUrl || !env.modelApiKey) {
      fail('missing required environment variable(s): ZAG_MODEL_BASE_URL, ZAG_MODEL_API_KEY');
      return;
    }

    const result = await applyModelProvision({
      provision,
      env,
      types: resolvePrepareTypes(process.env),
      // 精简模式以服务端下发为准（平台开关 + 会话接入方式，D10）；旧服务端缺省全量。
      minimal,
      configDir: options?.harnessModelPaths?.configDir,
      dshHome: options?.harnessModelPaths?.dshHome,
      statePath: options?.harnessModelPaths?.statePath,
    });

    if (result.errors.length > 0) {
      fail(
        result.errors.map((item) => `${item.type}: ${item.message}`).join('; '),
        result.appliedTypes,
      );
      return;
    }

    // 只记录类型与数量，不记录模型名/凭据（契约 §2.13）。
    log.info(
      { event: 'harness_models_applied', requestId, appliedTypes: result.appliedTypes },
      'harness:models applied',
    );
    socket.emit('harness:models:result', {
      requestId,
      success: true,
      appliedTypes: result.appliedTypes,
    });
  });

  // 运行期 Harness 规格全量收敛（契约 §2.15/§2.16）：原子替换动态注册表并回执。
  socket.on(
    'harness:specs',
    (data: { requestId?: unknown; harnessTypes?: unknown; specs?: unknown }) => {
      if (!handleWorkload) return;
      const requestId = typeof data?.requestId === 'string' ? data.requestId : '';
      const normalized = normalizeHarnessSpecs(data?.specs);
      if (!requestId || normalized === null) {
        log.warn(
          { event: 'harness_specs_invalid', requestId },
          'harness:specs payload invalid',
        );
        socket.emit('harness:specs:result', {
          requestId,
          applied: false,
          count: 0,
          error: 'invalid harness:specs payload',
        });
        return;
      }
      const { specs, skipped } = normalized;
      dynamicHarnessRegistry.replace(specs);
      dynamicHarnessRegistry.invalidateProbes();
      for (const item of skipped) {
        log.warn({ event: 'harness_spec_skipped', key: item.key, reason: item.reason }, 'harness spec skipped');
      }
      log.info(
        { event: 'harness_specs_applied', requestId, count: specs.length, skippedCount: skipped.length },
        'harness:specs applied',
      );
      socket.emit('harness:specs:result', {
        requestId,
        applied: true,
        count: specs.length,
        ...(skipped.length > 0 ? { skipped } : {}),
      });
    },
  );

  // Reconnection reconciliation
  socket.on('acp:reconcile', async (data: { activeSessionIds: string[]; pendingKillSessionIds: string[] }) => {
    if (!data || !isStringArray(data.activeSessionIds) || !isStringArray(data.pendingKillSessionIds)) {
      log.warn({ event: 'acp_reconcile_invalid_payload', payload: safeStringify(data) }, 'acp:reconcile ignored: invalid payload');
      return;
    }
    log.info(
      {
        event: 'acp_reconcile',
        activeCount: data.activeSessionIds.length,
        pendingKillCount: data.pendingKillSessionIds.length,
      },
      'acp:reconcile received',
    );
    // 交互式 PTY 反口径：重连对账不恢复临时通道，一律全量回收。
    void ptyManager.closeAll('socket_disconnected');
    const registered = processRegistry.listEntries();
    for (const entry of registered) {
      const shouldKill = data.pendingKillSessionIds.includes(entry.sessionId) || !data.activeSessionIds.includes(entry.sessionId);
      if (shouldKill) {
        log.info(
          {
            event: 'acp_reconcile_kill',
            sessionId: entry.sessionId,
            pid: entry.pid,
            pendingKill: data.pendingKillSessionIds.includes(entry.sessionId),
          },
          'reconcile: killing session',
        );
        try {
          if (platform() === 'win32') {
            const { execFile } = await import('child_process');
            await new Promise<void>((resolve) => {
              execFile('taskkill', ['/PID', String(entry.pid), '/T', '/F'], () => resolve());
            });
          } else {
            process.kill(-entry.pid, 'SIGTERM');
            setTimeout(() => {
              // Probe before SIGKILL: the PID may have been reused after exit
              if (!isProcessAlive(entry.pid)) return;
              try { process.kill(-entry.pid, 'SIGKILL'); } catch { /* already dead */ }
            }, 5000);
          }
        } catch { /* process may already be dead */ }
        processRegistry.deregister(entry.sessionId);
        mcpRelay.unregisterSession(entry.sessionId);
        // Also clean up bridge if present
        const bridge = acpBridges.get(entry.sessionId);
        if (bridge) {
          // 先同步收敛 pending（在 stop 的 5s race 之前），再停止进程；
          // silent：对账杀掉的是旧会话，不得发 stopped 删除同 sessionId 的新映射。
          bridge.settlePendingOnDisconnect();
          acpBridges.delete(entry.sessionId);
          void bridge.stop({ silent: true }).catch(() => { /* ignore */ });
        }
      }
    }
  });

  // 交互式 PTY（契约 contracts/pty-websocket.md §3）：透传平台锁定 cwd，执行侧权威执行配额/回收。
  const ptySink: PtySink = {
    started: (payload) => socket.emit('pty:started', payload),
    data: (payload) => socket.emit('pty:data', payload),
    exit: (payload) => socket.emit('pty:exit', payload),
    error: (payload) => socket.emit('pty:error', payload),
  };

  socket.on('pty:open', async (data: Record<string, unknown>) => {
    const ptyId = typeof data?.ptyId === 'string' ? data.ptyId : '';
    const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : '';
    const cwd = typeof data?.cwd === 'string' ? data.cwd : '';
    const launchModeRaw = data?.launchMode;
    const launchMode =
      launchModeRaw === 'TUI_ATTACH' || launchModeRaw === 'PTY_CLI' || launchModeRaw === 'SHELL'
        ? launchModeRaw
        : 'SHELL';
    if (!ptyId || !sessionId || !cwd) {
      socket.emit('pty:error', { ptyId, code: 'SPAWN_FAILED', message: 'SPAWN_FAILED' });
      return;
    }
    if (launchMode === 'TUI_ATTACH' && (!Array.isArray(data?.command) || data.command.length === 0)) {
      socket.emit('pty:error', { ptyId, code: 'COMMAND_INVALID', message: 'COMMAND_INVALID' });
      return;
    }
    const resourceScopeId = scopeManager ? parsePayloadScopeId(data?.resourceScopeId) : undefined;
    log.info(
      {
        event: 'pty_open',
        ptyId,
        sessionId,
        ...(launchMode !== 'SHELL' ? { launchMode } : {}),
        ...(resourceScopeId ? { resourceScopeId } : {}),
      },
      'pty open requested',
    );
    await ptyManager.open(
      {
        ptyId,
        sessionId,
        cwd,
        ...(launchMode !== 'SHELL' ? { launchMode } : {}),
        cols: typeof data?.cols === 'number' ? data.cols : undefined,
        rows: typeof data?.rows === 'number' ? data.rows : undefined,
        ...(launchMode === 'TUI_ATTACH' ? { command: data.command as string[] } : {}),
        ...(launchMode === 'PTY_CLI' ? { attach: true } : {}),
        ...(resourceScopeId ? { resourceScopeId } : {}),
      },
      ptySink,
    );
  });

  // F11 豁免：PTY 字节流高频通道不逐条开 span（与 port-forward:data 同口径）
  socket.on('pty:data', (data: { ptyId?: unknown; data?: unknown }) => {
    if (typeof data?.ptyId !== 'string' || typeof data?.data !== 'string') return;
    ptyManager.write(data.ptyId, data.data);
  });

  socket.on('pty:resize', (data: { ptyId?: unknown; cols?: unknown; rows?: unknown }) => {
    if (typeof data?.ptyId !== 'string') return;
    ptyManager.resize(data.ptyId, data.cols, data.rows);
  });

  socket.on('pty:close', (data: { ptyId?: unknown; launchMode?: unknown; reason?: unknown; ackIfMissing?: unknown }) => {
    if (typeof data?.ptyId !== 'string') return;
    const ptyId = data.ptyId;
    const launchMode = data.launchMode;
    const reason = typeof data.reason === 'string' ? data.reason : undefined;
    log.info({ event: 'pty_close', ptyId, ...(launchMode ? { launchMode } : {}) }, 'pty close requested');
    if (launchMode === 'PTY_CLI') {
      // PTY_CLI 的 pty:close 仅 detach viewer，不杀会话级进程
      return;
    }
    if (launchMode === 'TUI_ATTACH' && !(ptyManager.hasEntry?.(ptyId) ?? true)) {
      if (data.ackIfMissing === true) {
        socket.emit('pty:exit', {
          ptyId,
          launchMode: 'TUI_ATTACH',
          exitCode: null,
          signal: null,
          reason: 'takeover_cancelled',
        });
      }
      return;
    }
    if (reason !== undefined) void ptyManager.close(ptyId, reason);
    else void ptyManager.close(ptyId);
  });

  // Port Forward events (event names kept unchanged for backward compatibility)
  socket.on('port-forward:create', async (data: { tunnelId: string; port: number }) => {
    log.info({ event: 'gateway_tunnel_create', tunnelId: data.tunnelId, port: data.port }, 'gateway tunnel create requested');
    await gatewayManager.createTunnel(data.tunnelId, data.port, socket);
  });

  socket.on('port-forward:data', (data: { tunnelId: string; data: string }) => {
    gatewayManager.handleTunnelData(data.tunnelId, data.data);
  });

  socket.on('port-forward:close', (data: { tunnelId: string }) => {
    log.info({ event: 'gateway_tunnel_close', tunnelId: data.tunnelId }, 'gateway tunnel close');
    gatewayManager.closeTunnel(data.tunnelId);
  });

  // 新版并发 HTTP 与 WS/HMR 透传（Issue #891）
  socket.on('port-forward:http:request', (data: {
    requestId: string;
    port: number;
    method: string;
    path: string;
    headers?: unknown;
    body?: string;
  }) => {
    gatewayManager.handleHttpRequest(data, socket);
  });

  socket.on('port-forward:ws:open', (data: {
    streamId: string;
    port: number;
    path: string;
    headers?: unknown;
    protocols?: unknown;
  }) => {
    gatewayManager.handleWsOpen(data, socket);
  });

  // 高频帧流通道不逐条打日志/开 span（与 port-forward:data 同口径）
  socket.on('port-forward:ws:data', (data: { streamId: string; data: string; isBinary?: boolean }) => {
    gatewayManager.handleWsData(data);
  });

  socket.on('port-forward:ws:close', (data: { streamId: string; code?: number; reason?: string }) => {
    gatewayManager.handleWsClose(data);
  });

  socket.on('acp:permission:response', (data: {
    requestId: string;
    outcome: { outcome: string; optionId?: string };
  }) => {
    const bridge = permissionRequestBridge.get(data.requestId);
    if (bridge) {
      permissionRequestBridge.delete(data.requestId);
      bridge.handlePermissionResponse(data.requestId, data.outcome as acp.RequestPermissionOutcome);
    }
  });

  socket.on('acp:elicitation:response', (data: {
    requestId: string;
    action: 'accept' | 'decline' | 'cancel';
    content?: Record<string, unknown>;
  }) => {
    const bridge = elicitationRequestBridge.get(data.requestId);
    if (bridge) {
      elicitationRequestBridge.delete(data.requestId);
      bridge.handleElicitationResponse(data.requestId, data.action, data.content);
    }
  });

  socket.on('mcp:response', (data: { requestId: string; status: number; body: unknown }) => {
    mcpRelay.handleMcpResponse(data.requestId, data.status, data.body);
  });

  socket.on('disconnect', (reason) => {
    reportConnectionStatus({ state: 'disconnected' });
    log.info({ event: 'disconnected', reason }, 'disconnected');
    // 交互式 PTY：断连即全量回收（与 ACP 进程 reconcile 恢复语义相反）
    void ptyManager.closeAll('socket_disconnected');
    heartbeat.stop();
    gatewayManager.closeAll();
    // 断线后 pending 计时器必须就地收敛：socket.io 会缓存断线期间 emit，
    // 不收敛会在重连后补发 1805s（提问）/905s（权限审批）timeout（待办被误标 expired）。
    for (const bridge of acpBridges.values()) {
      bridge.settlePendingOnDisconnect();
    }
    permissionRequestBridge.clear();
    elicitationRequestBridge.clear();
    mcpRelay.handleDisconnect();
  });

  socket.on('connect_error', (err) => {
    // 传输层失败时 err.message 往往只有笼统的 "websocket error"，真实原因在 description/context
    // （如 HTTP 404/502、TLS 失败、协议错误）里——一并记录，避免"看不出为何连不上"。
    log.error({ event: 'connect_error', err, detail: describeConnectError(err) }, 'connection error');
    // 握手鉴权失败（cloud-controller 一次性 token 已失效）：服务端终止语义，退出码 42。
    const code = (err as Error & { data?: { code?: string } }).data?.code;
    if (code === 'INVALID_TOKEN' || err.message.includes('INVALID_TOKEN')) {
      log.error({ event: 'invalid_token' }, 'Handshake token is no longer valid; the container has been deregistered.');
      socket.disconnect();
      if (options?.onShutdown) {
        notifyShutdown({ reason: 'error: INVALID_TOKEN' });
        return;
      }
      process.exit(EXIT_SERVER_SHUTDOWN);
    }
  });

  return socket;
}

export function unregister(socket: Socket): void {
  socket.emit('unregister', { reason: 'user_detach' });
}
