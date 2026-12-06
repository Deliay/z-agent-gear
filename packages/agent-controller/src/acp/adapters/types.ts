import type * as acp from '@agentclientprotocol/sdk';
import type * as acpV2 from '@agentclientprotocol/sdk/experimental/v2';

export type AcpProtocolVersion = 1 | 2;

export type AcpSessionRunState = 'idle' | 'running' | 'requires_action';

/** 会话模型接入方式（与平台 `modelAccessMode` / `providerAccessMode` 同口径）。 */
export type ProviderAccessMode = 'protocol' | 'file-sync' | 'fallback';

/** ACP `providers/*` 协议族标识（canonical 载荷）。 */
export type GatewayProviderApi = 'openai-completions' | 'anthropic-messages' | 'gemini';

export interface GatewayProviderModel {
  id: string;
  /** 仅正整数携带；未设置时该键不出现。 */
  contextLength?: number;
}

/** 单个 Provider entry（平台 canonical `GatewayProviderSpec.entries`）。 */
export interface GatewayProviderEntry {
  id: string;
  name: string;
  api: GatewayProviderApi;
  url: string;
  auth: { type: 'api_key'; value: string };
  models: GatewayProviderModel[];
  enabled?: boolean;
}

/** 平台 canonical 注入载荷（`acp:providers:sync` / `providersSync.spec`）。 */
export interface GatewayProviderSpec {
  version: number;
  issuedAt?: string;
  expiresAt?: string;
  gateway: { baseUrl: string; dialect: GatewayProviderApi };
  token: { type: 'api_key'; value: string };
  entries: GatewayProviderEntry[];
}

/** Agent 未声明/未实现 `providers/*` 时的稳定错误（映射 `PROVIDERS_UNSUPPORTED`）。 */
export class ProvidersUnsupportedError extends Error {
  readonly code = 'PROVIDERS_UNSUPPORTED';
  constructor() {
    super('Agent does not support providers/*');
    this.name = 'ProvidersUnsupportedError';
  }
}

export interface SessionConfigOptionData {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  type: 'select' | 'boolean';
  currentValue: string | null;
  options: Array<{ value: string; name?: string }>;
}

export interface AcpAuthMethodData {
  id: string;
  kind: 'env_var' | 'terminal' | 'agent' | null;
  description?: string | null;
  url?: string | null;
}

export interface AcpSessionStateEvent {
  sessionId: string;
  state: AcpSessionRunState;
  stopReason?: string | null;
  protocolVersion: AcpProtocolVersion;
}

export interface AcpInitializeResult {
  /** Raw protocolVersion returned by the agent (or null if omitted). */
  protocolVersion: number | null;
  /** Adapter version selected by negotiator (1 or 2). */
  negotiatedVersion: AcpProtocolVersion;
  /** Non-null only when agent returned an unsupported protocolVersion. */
  mismatch: { expectedVersion: number; agentVersion: number } | null;
  agentInfo: { name: string; version: string | null } | null;
  agentCapabilitiesRaw: unknown;
  clientCapabilitiesRaw: unknown;
  authMethodsRaw: unknown;
  authMethods: AcpAuthMethodData[];
  promptCapabilities: { image: boolean; audio: boolean; embeddedContext: boolean } | null;
  mcpCapabilities: unknown;
  supportsAdditionalDirectories: boolean;
  supportsDelete: boolean;
  rawResult: Record<string, unknown>;
}

export interface AcpSessionInitResult {
  acpSessionId: string;
  configOptions: SessionConfigOptionData[];
  modes: Array<{ id: string; name: string; description?: string }>;
  currentModeId: string | null;
  availableCommands?: unknown[];
  raw: unknown;
}

export interface AcpNormalizedPermissionRequest {
  toolCall?: unknown;
  title?: string;
  description?: string | null;
  subject?: unknown;
  options: Array<unknown>;
}

export type AcpCreateElicitationInput =
  | acp.CreateElicitationRequest
  | acpV2.CreateElicitationRequest;

/** 终端尺寸（canonical）。 */
export interface SessionTerminalSize {
  cols: number;
  rows: number;
}

/** 终端退出信息（canonical；对象存在即 exited）。 */
export interface SessionTerminalExitStatus {
  exitCode?: number | null;
  signal?: string | null;
}

/** ACP terminal_update 的平台 canonical patch（省略 = 不变 / null = 清除 / 值 = 替换）。 */
export interface SessionTerminalPatch {
  terminalId: string;
  command?: string | null;
  cwd?: string | null;
  size?: SessionTerminalSize | null;
  exitStatus?: SessionTerminalExitStatus | null;
  capabilities?: { cancel?: Record<string, unknown> | null } | null;
  output?: { data: string } | null;
  toolCallId?: string | null;
}

/** 终端取消请求的规范回执（-32602 / 其他异常统一映射为失败错误码）。 */
export interface AcpTerminalCancelResult {
  accepted: boolean;
  errorCode?: string;
}

/** ACP 通知级作用域：`scopeSessionId` = 通知 `sessionId`（子会话 id；缺省 = 主会话流）。 */
export interface AcpUpdateScope {
  scopeSessionId?: string;
}

export interface AcpAdapterCallbacks {
  onUpdate: (update: acp.SessionUpdate, scope?: AcpUpdateScope) => void | Promise<void>;
  onStateUpdate: (update: { state: AcpSessionRunState; stopReason?: string | null }) => void;
  onReplayComplete?: (params: { sessionId: string }) => void;
  onConfigOptionsUpdate?: (configOptions: SessionConfigOptionData[]) => void | Promise<void>;
  onRequestPermission: (
    params: AcpNormalizedPermissionRequest,
    scope?: AcpUpdateScope,
  ) => Promise<acp.RequestPermissionResponse>;
  onCreateElicitation: (
    params: AcpCreateElicitationInput,
    scope?: AcpUpdateScope,
  ) => Promise<acp.CreateElicitationResponse>;
  onCompleteElicitation: (params: { elicitationId: string }) => void | Promise<void>;
  /** ACP v2 `terminal_update` 归一化 patch（v1 / 不支持终端流的 Agent 缺省不触发）。 */
  onTerminalUpdate?: (patch: SessionTerminalPatch) => void | Promise<void>;
  /** ACP v2 `terminal_output_chunk` 独立 base64 字节块（逐块按序上报，禁止拼接后整体解码）。 */
  onTerminalOutputChunk?: (chunk: { terminalId: string; data: string }) => void | Promise<void>;
}

/** Agent 标题回执归一化上限（契约：title trim 后 1..200；Agent 返回值不信任） */
export const SESSION_TITLE_MAX_LENGTH = 200;

/** 归一化 Agent 返回的标题（trim + 截断 200）；空/非字符串返回 null。 */
export function normalizeAgentTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const title = value.trim().slice(0, SESSION_TITLE_MAX_LENGTH);
  return title.length > 0 ? title : null;
}

export interface AcpNewSessionParams {
  cwd: string;
  mcpServers: acp.McpServer[];
  additionalDirectories?: string[];
  /** 系统提示词（canonical，本期仅 append + 纯文本单块；能力门控在 bridge 层） */
  systemPrompt?: AcpSystemPrompt;
}

/** 系统提示词 canonical 形态（与契约 `SystemPrompt` 一致，本期仅 append） */
export interface AcpSystemPrompt {
  mode: 'append';
  content: Array<{ type: 'text'; text: string }>;
}

export interface AcpResumeSessionParams {
  sessionId: string;
  cwd: string;
  mcpServers: acp.McpServer[];
  additionalDirectories?: string[];
  replayFrom?: acpV2.ReplayFrom | null;
  /** 系统提示词（canonical；能力门控在 bridge 层） */
  systemPrompt?: AcpSystemPrompt;
}

/** `session/fork` 入参：在**新会话专属** bridge 上执行（替代 `session/new`）。 */
export interface AcpForkSessionParams {
  /** 源 ACP 会话 ID */
  sessionId: string;
  cwd: string;
  mcpServers: acp.McpServer[];
  additionalDirectories?: string[];
}

export interface AcpLoadSessionResult {
  config: acp.LoadSessionResponse;
}

export interface AcpPromptParams {
  sessionId: string;
  prompt: acp.ContentBlock[];
  idempotencyKey?: string | null;
}

export interface AcpPromptResult {
  stopReason?: string;
  messageId?: string;
}

export interface AcpSetConfigOptionParams {
  sessionId: string;
  configId: string;
  value: string | boolean;
  definitionType?: 'select' | 'boolean';
}

export interface AcpProtocolAdapter {
  readonly protocolVersion: AcpProtocolVersion;
  readonly initializeResult: AcpInitializeResult;
  connect(stream: acp.Stream, callbacks: AcpAdapterCallbacks): void;
  close(): void;
  newSession(params: AcpNewSessionParams): Promise<AcpSessionInitResult>;
  /** `session/fork`（整会话；仅 Agent 声明 session.fork 时调用） */
  forkSession(params: AcpForkSessionParams): Promise<AcpSessionInitResult>;
  resumeSession(params: AcpResumeSessionParams): Promise<AcpSessionInitResult>;
  /** `session/set_title`；返回 Agent 归一化后的存储标题（不信任 Agent 返回值，调用方/适配器截断） */
  setSessionTitle(sessionId: string, title: string): Promise<string | null>;
  loadSession(sessionId: string, cwd: string): Promise<AcpLoadSessionResult>;
  prompt(params: AcpPromptParams): Promise<AcpPromptResult>;
  cancelSession(sessionId: string): Promise<void>;
  closeSession(sessionId: string): Promise<void>;
  setConfigOption(params: AcpSetConfigOptionParams): Promise<{
    configOptions: SessionConfigOptionData[];
    raw: acp.SetSessionConfigOptionResponse;
  }>;
  setMode(sessionId: string, modeId: string): Promise<void>;
  /** ACP v2 `providers/list`（v1 适配器不支持，调用抛 `ProvidersUnsupportedError`）。 */
  listProviders(): Promise<Array<{ id: string; required?: boolean }>>;
  /** ACP v2 `providers/set`（全量 upsert 单个 entry）。 */
  setProviders(entries: GatewayProviderEntry[]): Promise<void>;
  /** ACP v2 `providers/disable`（全量替换中缺失的 Provider）。 */
  disableProviders(ids: string[]): Promise<void>;
  listSessions(cwd: string, cursor?: string | null): Promise<acp.ListSessionsResponse>;
  deleteSession(sessionId: string): Promise<void>;
  authenticate(methodId: string, input?: Record<string, unknown>): Promise<void>;
  logout(): Promise<void>;
  /** ACP v2 `terminal/cancel`；v1 适配器恒返回不支持语义。 */
  cancelTerminal(sessionId: string, terminalId: string): Promise<AcpTerminalCancelResult>;
}
