import type * as acp from '@agentclientprotocol/sdk';
import type * as acpV2 from '@agentclientprotocol/sdk/experimental/v2';

export type AcpProtocolVersion = 1 | 2;

export type AcpSessionRunState = 'idle' | 'running' | 'requires_action';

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

export interface AcpAdapterCallbacks {
  onUpdate: (update: acp.SessionUpdate) => void | Promise<void>;
  onStateUpdate: (update: { state: AcpSessionRunState; stopReason?: string | null }) => void;
  onReplayComplete?: (params: { sessionId: string }) => void;
  onConfigOptionsUpdate?: (configOptions: SessionConfigOptionData[]) => void | Promise<void>;
  onRequestPermission: (params: AcpNormalizedPermissionRequest) => Promise<acp.RequestPermissionResponse>;
  onCreateElicitation: (params: AcpCreateElicitationInput) => Promise<acp.CreateElicitationResponse>;
  onCompleteElicitation: (params: { elicitationId: string }) => void | Promise<void>;
}

export interface AcpNewSessionParams {
  cwd: string;
  mcpServers: acp.McpServer[];
  additionalDirectories?: string[];
}

export interface AcpResumeSessionParams {
  sessionId: string;
  cwd: string;
  mcpServers: acp.McpServer[];
  additionalDirectories?: string[];
  replayFrom?: acpV2.ReplayFrom | null;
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
  resumeSession(params: AcpResumeSessionParams): Promise<AcpSessionInitResult>;
  loadSession(sessionId: string, cwd: string): Promise<AcpLoadSessionResult>;
  prompt(params: AcpPromptParams): Promise<AcpPromptResult>;
  cancelSession(sessionId: string): Promise<void>;
  closeSession(sessionId: string): Promise<void>;
  setConfigOption(params: AcpSetConfigOptionParams): Promise<{
    configOptions: SessionConfigOptionData[];
    raw: acp.SetSessionConfigOptionResponse;
  }>;
  setMode(sessionId: string, modeId: string): Promise<void>;
  listSessions(cwd: string, cursor?: string | null): Promise<acp.ListSessionsResponse>;
  deleteSession(sessionId: string): Promise<void>;
  authenticate(methodId: string, input?: Record<string, unknown>): Promise<void>;
  logout(): Promise<void>;
}
