import * as acp from '@agentclientprotocol/sdk';
import * as acpV2 from '@agentclientprotocol/sdk/experimental/v2';
// providers/* 属 v2 不稳定面：稳定入口不含该命名空间，必须从 unstable 子入口引入。
import * as acpV2Unstable from '@agentclientprotocol/sdk/experimental/v2/unstable';
import { logger as rootLogger } from '../../observability/logger.js';
import { CLIENT_CAPABILITIES } from '../capabilities.js';
import { CONTROLLER_VERSION } from '../../version.js';
import { extractConfigOptions } from './config-helpers.js';
import type {
  AcpAdapterCallbacks,
  AcpForkSessionParams,
  AcpInitializeResult,
  AcpLoadSessionResult,
  AcpNewSessionParams,
  AcpNormalizedPermissionRequest,
  AcpPromptParams,
  AcpPromptResult,
  AcpProtocolAdapter,
  AcpResumeSessionParams,
  AcpSessionInitResult,
  AcpSetConfigOptionParams,
  AcpTerminalCancelResult,
  GatewayProviderEntry,
  GatewayProviderApi,
  SessionConfigOptionData,
  SessionTerminalPatch,
} from './types.js';
import { normalizeAgentTitle } from './types.js';

const log = rootLogger.child({ component: 'acp-v2-adapter' });

/** canonical entry → SDK `providers/set` wire（模型清单/显示名经 `_meta` 透传）。 */
export function toSetProviderRequest(entry: GatewayProviderEntry): acpV2Unstable.SetProviderRequest {
  return {
    providerId: entry.id,
    apiType: toWireApi(entry.api),
    baseUrl: entry.url,
    headers: { Authorization: `Bearer ${entry.auth.value}` },
    _meta: { name: entry.name, models: entry.models },
  };
}

/** canonical 协议族 → SDK `LlmProtocol` wire 值（SDK 演进只改这里）。 */
export function toWireApi(api: GatewayProviderApi): acpV2Unstable.LlmProtocol {
  switch (api) {
    case 'anthropic-messages':
      return 'anthropic';
    case 'gemini':
      return 'google';
    default:
      return 'openai';
  }
}

const IGNORED_PHASE2_UPDATES = new Set<string>([
  'prompt_suggestions_update',
  'cursor_update',
]);

/**
 * 会话体验增强变体（计划/压缩/通知）：wire 形状**保真透传**（归一在 controller-api 持久化层）。
 * v1 与 v2 同形，平台侧不重写载荷。
 */
const SESSION_EXPERIENCE_UPDATES = new Set<string>([
  'plan',
  'plan_update',
  'plan_removed',
  'compaction_update',
  'compaction_summary_chunk',
  'notice',
]);

function normalizeTerminalPatch(update: acpV2.TerminalUpdate): SessionTerminalPatch {
  const patch: SessionTerminalPatch = { terminalId: update.terminalId };
  if (update.command !== undefined) patch.command = update.command;
  if (update.cwd !== undefined) patch.cwd = update.cwd;
  if (update.size !== undefined) {
    patch.size = update.size == null
      ? null
      : { cols: update.size.cols, rows: update.size.rows };
  }
  if (update.exitStatus !== undefined) {
    patch.exitStatus = update.exitStatus == null
      ? null
      : {
          ...(update.exitStatus.exitCode !== undefined ? { exitCode: update.exitStatus.exitCode } : {}),
          ...(update.exitStatus.signal !== undefined ? { signal: update.exitStatus.signal } : {}),
        };
  }
  if (update.capabilities !== undefined) {
    patch.capabilities = update.capabilities == null
      ? null
      : { ...(update.capabilities.cancel !== undefined ? { cancel: update.capabilities.cancel } : {}) };
  }
  if (update.output !== undefined) {
    patch.output = update.output == null
      ? null
      : { data: update.output.data };
  }
  return patch;
}

function normalizePermissionSubject(
  params: acpV2.RequestPermissionRequest,
): AcpNormalizedPermissionRequest {
  const subject = params.subject;
  let toolCall: Record<string, unknown> = {
    toolCallId: 'permission',
    title: params.title,
  };

  if (subject && typeof subject === 'object') {
    const subj = subject as Record<string, unknown>;
    if (subj.type === 'tool_call') {
      const tc = (subj.toolCall && typeof subj.toolCall === 'object' ? subj.toolCall : subj) as Record<string, unknown>;
      toolCall = {
        toolCallId: typeof tc.toolCallId === 'string' ? tc.toolCallId : 'permission',
        title: typeof tc.title === 'string' ? tc.title : params.title,
        ...(tc.kind !== undefined ? { kind: tc.kind } : {}),
        ...(tc.status !== undefined ? { status: tc.status } : {}),
        ...(tc.locations !== undefined ? { locations: tc.locations } : {}),
        ...(tc.rawInput !== undefined ? { rawInput: tc.rawInput } : {}),
      };
    } else if (subj.type === 'command') {
      toolCall = {
        toolCallId:
          typeof subj.toolCallId === 'string'
            ? subj.toolCallId
            : typeof subj.terminalId === 'string'
              ? subj.terminalId
              : 'command',
        title: params.title,
        kind: 'execute',
        ...(subj.command !== undefined ? { rawInput: { command: subj.command } } : {}),
      };
    }
  }

  return {
    toolCall,
    title: params.title,
    description: params.description ?? null,
    subject: params.subject ?? null,
    options: params.options,
  };
}

export class AcpV2Adapter implements AcpProtocolAdapter {
  readonly protocolVersion = 2 as const;
  readonly initializeResult: AcpInitializeResult;
  private connection: acpV2.ClientConnection | null = null;
  private callbacks: AcpAdapterCallbacks | null = null;
  private initReady: Promise<void> = Promise.resolve();
  /** 主 ACP 会话 id：通知级 sessionId 与之相等时表示「主会话流」而非子会话 scope。 */
  private acpSessionId: string | null = null;

  constructor(initializeResult: AcpInitializeResult) {
    this.initializeResult = initializeResult;
  }

  connect(stream: acp.Stream, callbacks: AcpAdapterCallbacks): void {
    this.callbacks = callbacks;

    // SDK v2's ClientConnection enforces an internal InitializationState gate.
    // Because negotiateProtocol() already completed the wire `initialize` RPC,
    // we satisfy v2's internal gate with a synthetic local loopback response
    // (zero extra wire traffic to the child process).
    let syntheticConsumed = false;
    let syntheticResponse: acp.AnyMessage | null = null;
    let notifySynthetic: (() => void) | null = null;
    let upstreamReader: ReadableStreamDefaultReader<acp.AnyMessage> | null = null;
    const upstreamWriter = stream.writable.getWriter();

    const wrappedStream: acpV2.Stream = {
      readable: new ReadableStream<acpV2.AnyMessage>({
        async pull(controller) {
          if (syntheticResponse) {
            const msg = syntheticResponse;
            syntheticResponse = null;
            controller.enqueue(msg as unknown as acpV2.AnyMessage);
            return;
          }
          if (!syntheticConsumed) {
            await new Promise<void>((resolve) => {
              notifySynthetic = resolve;
            });
            if (syntheticResponse) {
              const msg = syntheticResponse;
              syntheticResponse = null;
              controller.enqueue(msg as unknown as acpV2.AnyMessage);
              return;
            }
          }
          if (!upstreamReader) {
            upstreamReader = stream.readable.getReader();
          }
          const next = await upstreamReader.read();
          if (next.done) {
            controller.close();
          } else {
            controller.enqueue(next.value as unknown as acpV2.AnyMessage);
          }
        },
        async cancel(reason) {
          if (upstreamReader) await upstreamReader.cancel(reason);
          else await stream.readable.cancel(reason);
        },
      }),
      writable: new WritableStream<acpV2.AnyMessage>({
        write: async (chunk) => {
          const msg = chunk as unknown as Record<string, unknown>;
          if (!syntheticConsumed && msg.method === 'initialize' && 'id' in msg) {
            syntheticConsumed = true;
            syntheticResponse = {
              jsonrpc: '2.0',
              id: msg.id as acp.RequestId,
              result: this.initializeResult.rawResult,
            };
            notifySynthetic?.();
            notifySynthetic = null;
            return;
          }
          await upstreamWriter.write(chunk as unknown as acp.AnyMessage);
        },
        close: () => upstreamWriter.close(),
        abort: (reason) => upstreamWriter.abort(reason),
      }),
    };

    const app = acpV2
      .client()
      .onNotification(acpV2.methods.client.session.update, async ({ params }) => {
        await this.handleSessionUpdate(params.update, params.sessionId);
      })
      .onRequest(acpV2.methods.client.session.requestPermission, async ({ params }) => {
        const normalized = normalizePermissionSubject(params);
        const scope = this.scopeFor(params.sessionId);
        const res = await callbacks.onRequestPermission(normalized, scope);
        return res as unknown as acpV2.RequestPermissionResponse;
      })
      .onRequest(acpV2.methods.client.elicitation.create, async ({ params }) => {
        const scopeSessionId =
          'sessionId' in params && typeof params.sessionId === 'string'
            ? params.sessionId
            : undefined;
        const res = await callbacks.onCreateElicitation(params, this.scopeFor(scopeSessionId));
        return res as unknown as acpV2.CreateElicitationResponse;
      })
      .onNotification(acpV2.methods.client.elicitation.complete, async ({ params }) => {
        await callbacks.onCompleteElicitation({ elicitationId: params.elicitationId });
      });

    this.connection = app.connect(wrappedStream);
    this.initReady = this.connection.agent
      .request(acpV2.methods.agent.initialize, {
        protocolVersion: 2,
        info: { name: 'agent-gear', version: CONTROLLER_VERSION },
        capabilities: CLIENT_CAPABILITIES as unknown as acpV2.ClientCapabilities,
      })
      .then(() => {});
    this.initReady.catch(() => {});
  }

  close(): void {
    try {
      this.connection?.close();
    } catch {
      // ignore close errors during teardown
    }
    this.connection = null;
  }

  private async requireConnection(): Promise<acpV2.ClientConnection> {
    await this.initReady;
    if (!this.connection) {
      throw new Error('ACP v2 connection is not established');
    }
    return this.connection;
  }

  /** 通知级/请求级 sessionId 归一化：主 ACP 会话 id 不携带 scope（= 主会话流）。 */
  private scopeFor(sessionId?: string): { scopeSessionId: string } | undefined {
    return sessionId && sessionId !== this.acpSessionId
      ? { scopeSessionId: sessionId }
      : undefined;
  }

  private async handleSessionUpdate(update: acpV2.SessionUpdate, sessionId?: string): Promise<void> {
    if (!this.callbacks || !update || typeof update !== 'object') return;
    const kind = update.sessionUpdate;
    // 通知级 sessionId = 该更新归属的 ACP 会话；等于主 ACP 会话 id 时表示主会话流，
    // 不是子会话 scope（契约 §2.7：scopeSessionId 缺省 = 主会话流）。
    const scope = this.scopeFor(sessionId);

    if (kind === 'state_update') {
      const state = (update as { state?: unknown }).state;
      if (state === 'idle' || state === 'running' || state === 'requires_action') {
        const stopReason = 'stopReason' in update ? (update.stopReason as string | null | undefined) : undefined;
        this.callbacks.onStateUpdate({ state, stopReason });
      } else {
        log.debug({ event: 'acp_v2_ignored_state', state }, 'ignoring non-standard v2 state_update');
      }
      return;
    }

    if (kind === 'replay_complete') {
      this.callbacks.onReplayComplete?.({ sessionId: sessionId ?? '' });
      return;
    }

    if (kind === 'terminal_update') {
      const patch = normalizeTerminalPatch(update as acpV2.TerminalUpdate);
      await this.callbacks.onTerminalUpdate?.(patch);
      return;
    }

    if (kind === 'terminal_output_chunk') {
      const chunk = update as acpV2.TerminalOutputChunk;
      if (typeof chunk.terminalId === 'string' && typeof chunk.data === 'string') {
        await this.callbacks.onTerminalOutputChunk?.({ terminalId: chunk.terminalId, data: chunk.data });
      }
      return;
    }

    if (kind === 'config_option_update') {
      const rawOptions = (update as { configOptions?: unknown }).configOptions;
      const configOptions = extractConfigOptions(
        rawOptions as Parameters<typeof extractConfigOptions>[0],
      );
      await this.callbacks.onConfigOptionsUpdate?.(configOptions);
      await this.callbacks.onUpdate({
        sessionUpdate: 'config_option_update',
        configOptions: rawOptions,
      } as unknown as acp.SessionUpdate, scope);
      return;
    }

    if (
      kind === 'agent_message_chunk' ||
      kind === 'agent_thought_chunk' ||
      kind === 'user_message_chunk'
    ) {
      const chunk = update as { messageId?: string; content: unknown; _meta?: unknown };
      await this.callbacks.onUpdate({
        sessionUpdate: kind,
        content: chunk.content,
        ...(chunk.messageId ? { messageId: chunk.messageId } : {}),
        ...(chunk._meta !== undefined ? { _meta: chunk._meta } : {}),
      } as unknown as acp.SessionUpdate, scope);
      return;
    }

    if (kind === 'agent_message' || kind === 'agent_thought' || kind === 'user_message') {
      const msg = update as { messageId?: string; content?: unknown; _meta?: unknown };
      await this.callbacks.onUpdate({
        sessionUpdate: kind,
        ...(msg.messageId ? { messageId: msg.messageId } : {}),
        ...(msg.content !== undefined ? { content: msg.content } : {}),
        ...(msg._meta !== undefined ? { _meta: msg._meta } : {}),
      } as unknown as acp.SessionUpdate, scope);
      return;
    }

    if (kind === 'tool_call_update') {
      const tc = update as acpV2.ToolCallUpdate & { sessionUpdate: string };
      await this.callbacks.onUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: tc.toolCallId,
        ...(tc.title !== undefined ? { title: tc.title } : {}),
        ...(tc.kind !== undefined ? { kind: tc.kind } : {}),
        ...(tc.status !== undefined ? { status: tc.status } : {}),
        ...(tc.content !== undefined ? { content: tc.content } : {}),
        ...(tc.locations !== undefined ? { locations: tc.locations } : {}),
        ...(tc.rawInput !== undefined ? { rawInput: tc.rawInput } : {}),
        ...(tc.rawOutput !== undefined ? { rawOutput: tc.rawOutput } : {}),
      } as unknown as acp.SessionUpdate, scope);
      return;
    }

    if (kind === 'tool_call_content_chunk') {
      const chunk = update as acpV2.ToolCallContentChunk & { sessionUpdate: string };
      await this.callbacks.onUpdate({
        sessionUpdate: 'tool_call_content_chunk',
        toolCallId: chunk.toolCallId,
        content: chunk.content,
      } as unknown as acp.SessionUpdate, scope);
      return;
    }

    // Phase 2 原生子会话：subagent_update / session_message / session_message_chunk
    // 归一化透传给 bridge（元事件语义由 controller-api 承担），并保留通知级 scope。
    if (
      kind === 'subagent_update' ||
      kind === 'session_message' ||
      kind === 'session_message_chunk'
    ) {
      await this.callbacks.onUpdate(update as unknown as acp.SessionUpdate, scope);
      return;
    }

    if (
      kind === 'available_commands_update' ||
      kind === 'session_info_update' ||
      kind === 'usage_update'
    ) {
      await this.callbacks.onUpdate(update as unknown as acp.SessionUpdate, scope);
      return;
    }

    if (
      typeof kind === 'string' &&
      (SESSION_EXPERIENCE_UPDATES.has(kind))
    ) {
      // 计划/压缩/通知：保真透传原始变体（含未知 plan type / 新 severity），
      // 归一（SessionPlan 独立存储、compaction 稳定键、notice 追加）在 controller-api。
      await this.callbacks.onUpdate(update as unknown as acp.SessionUpdate);
      return;
    }

    if (
      typeof kind === 'string' &&
      (IGNORED_PHASE2_UPDATES.has(kind) || kind.startsWith('_') || kind === 'unknown')
    ) {
      log.debug({ event: 'acp_v2_ignored_update', sessionUpdate: kind }, 'silently ignoring v2 update');
      return;
    }

    // Forward-compat: any unrecognized future variant is debug-logged and silently ignored
    log.debug({ event: 'acp_v2_unknown_update', sessionUpdate: String(kind) }, 'ignoring unknown v2 sessionUpdate');
  }

  async newSession(params: AcpNewSessionParams): Promise<AcpSessionInitResult> {
    const conn = await this.requireConnection();
    const result = await conn.agent.request(acpV2.methods.agent.session.new, {
      cwd: params.cwd,
      mcpServers: params.mcpServers as unknown as acpV2.McpServer[],
      ...(params.additionalDirectories && params.additionalDirectories.length > 0
        ? { additionalDirectories: params.additionalDirectories }
        : {}),
      ...(params.systemPrompt
        ? { systemPrompt: params.systemPrompt as unknown as acpV2.SystemPrompt }
        : {}),
    });
    this.acpSessionId = result.sessionId;
    return {
      acpSessionId: result.sessionId,
      configOptions: extractConfigOptions(
        result.configOptions as Parameters<typeof extractConfigOptions>[0],
      ),
      modes: [],
      currentModeId: null,
      availableCommands: result.availableCommands ?? undefined,
      raw: result,
    };
  }

  async forkSession(params: AcpForkSessionParams): Promise<AcpSessionInitResult> {
    const conn = await this.requireConnection();
    const agent = conn.agent as unknown as {
      request(method: string, params: unknown): Promise<{
        sessionId: string;
        configOptions?: unknown;
        availableCommands?: unknown[];
      }>;
    };
    const result = await agent.request('session/fork', {
      sessionId: params.sessionId,
      cwd: params.cwd,
      mcpServers: params.mcpServers as unknown as acpV2.McpServer[],
      ...(params.additionalDirectories && params.additionalDirectories.length > 0
        ? { additionalDirectories: params.additionalDirectories }
        : {}),
    });
    return {
      acpSessionId: result.sessionId,
      configOptions: extractConfigOptions(
        result.configOptions as Parameters<typeof extractConfigOptions>[0],
      ),
      modes: [],
      currentModeId: null,
      availableCommands: result.availableCommands ?? undefined,
      raw: result,
    };
  }

  async setSessionTitle(sessionId: string, title: string): Promise<string | null> {
    const conn = await this.requireConnection();
    const agent = conn.agent as unknown as {
      request(method: string, params: unknown): Promise<{ title?: unknown }>;
    };
    const result = await agent.request('session/set_title', { sessionId, title });
    return normalizeAgentTitle(result.title);
  }

  async resumeSession(params: AcpResumeSessionParams): Promise<AcpSessionInitResult> {
    const conn = await this.requireConnection();
    // 先登记主会话 id：resume/load 的 replay 通知可能在响应返回前到达，
    // 必须在这之前完成主 scope 归一化。
    this.acpSessionId = params.sessionId;
    const result = await conn.agent.request(acpV2.methods.agent.session.resume, {
      sessionId: params.sessionId,
      cwd: params.cwd,
      mcpServers: params.mcpServers as unknown as acpV2.McpServer[],
      ...(params.additionalDirectories && params.additionalDirectories.length > 0
        ? { additionalDirectories: params.additionalDirectories }
        : {}),
      ...(params.replayFrom !== undefined ? { replayFrom: params.replayFrom } : {}),
      ...(params.systemPrompt
        ? { systemPrompt: params.systemPrompt as unknown as acpV2.SystemPrompt }
        : {}),
    });
    return {
      acpSessionId: params.sessionId,
      configOptions: extractConfigOptions(
        result.configOptions as Parameters<typeof extractConfigOptions>[0],
      ),
      modes: [],
      currentModeId: null,
      availableCommands: result.availableCommands ?? undefined,
      raw: result,
    };
  }

  async loadSession(sessionId: string, cwd: string): Promise<AcpLoadSessionResult> {
    const res = await this.resumeSession({
      sessionId,
      cwd,
      mcpServers: [],
      replayFrom: { type: 'start' },
    });
    return { config: (res.raw ?? {}) as acp.LoadSessionResponse };
  }

  async prompt(params: AcpPromptParams): Promise<AcpPromptResult> {
    const conn = await this.requireConnection();
    const result = await conn.agent.request(acpV2.methods.agent.session.prompt, {
      sessionId: params.sessionId,
      prompt: params.prompt as unknown as acpV2.ContentBlock[],
      ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
    });
    return { messageId: result.messageId };
  }

  async cancelSession(sessionId: string): Promise<void> {
    const conn = await this.requireConnection();
    await conn.agent.notify(acpV2.methods.agent.session.cancel, { sessionId });
  }

  async cancelTerminal(sessionId: string, terminalId: string): Promise<AcpTerminalCancelResult> {
    const conn = await this.requireConnection();
    try {
      await conn.agent.request(acpV2.methods.agent.terminal.cancel, { sessionId, terminalId });
      return { accepted: true };
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === -32602 || code === '-32602' || (error instanceof Error && error.message.includes('-32602'))) {
        return { accepted: false, errorCode: 'TERMINAL_CANCEL_REJECTED' };
      }
      // 其他异常（连接丢失/超时）同样按失败回执收敛，Mutation 侧可重试。
      return { accepted: false, errorCode: 'TERMINAL_CANCEL_REJECTED' };
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    const conn = await this.requireConnection();
    await conn.agent.request(acpV2.methods.agent.session.close, { sessionId });
  }

  async setConfigOption(params: AcpSetConfigOptionParams): Promise<{
    configOptions: SessionConfigOptionData[];
    raw: acp.SetSessionConfigOptionResponse;
  }> {
    const conn = await this.requireConnection();
    let wireValue: string | boolean = params.value;
    if (typeof params.value === 'string' && params.definitionType === 'boolean') {
      const normalized = params.value.trim().toLowerCase();
      if (normalized === 'true' || normalized === 'false') {
        wireValue = normalized === 'true';
      }
    }
    const payload: acpV2.SetSessionConfigOptionRequest =
      typeof wireValue === 'boolean'
        ? { sessionId: params.sessionId, configId: params.configId, type: 'boolean', value: wireValue }
        : { sessionId: params.sessionId, configId: params.configId, type: 'id', value: wireValue };
    const response = await conn.agent.request(acpV2.methods.agent.session.setConfigOption, payload);
    return {
      configOptions: extractConfigOptions(
        response.configOptions as unknown as Parameters<typeof extractConfigOptions>[0],
      ),
      raw: response as unknown as acp.SetSessionConfigOptionResponse,
    };
  }

  async setMode(_sessionId: string, _modeId: string): Promise<void> {
    throw new Error('Mode switching is not supported in ACP v2 without a mode config option');
  }

  async listProviders(): Promise<Array<{ id: string; required?: boolean }>> {
    const conn = await this.requireConnection();
    const res = await conn.agent.request(acpV2Unstable.methods.agent.providers.list, {});
    return ((res as acpV2Unstable.ListProvidersResponse).providers ?? []).map((provider: acpV2Unstable.ProviderInfo) => ({
      id: provider.providerId,
      required: provider.required === true,
    }));
  }

  async setProviders(entries: GatewayProviderEntry[]): Promise<void> {
    const conn = await this.requireConnection();
    for (const entry of entries) {
      if (entry.enabled === false) continue;
      await conn.agent.request(
        acpV2Unstable.methods.agent.providers.set,
        toSetProviderRequest(entry),
      );
    }
  }

  async disableProviders(ids: string[]): Promise<void> {
    const conn = await this.requireConnection();
    for (const id of ids) {
      await conn.agent.request(acpV2Unstable.methods.agent.providers.disable, { providerId: id });
    }
  }

  async listSessions(cwd: string, cursor?: string | null): Promise<acp.ListSessionsResponse> {
    const conn = await this.requireConnection();
    const res = await conn.agent.request(acpV2.methods.agent.session.list, {
      cwd,
      ...(cursor ? { cursor } : {}),
    });
    return res as unknown as acp.ListSessionsResponse;
  }

  async deleteSession(sessionId: string): Promise<void> {
    const conn = await this.requireConnection();
    await conn.agent.request(acpV2.methods.agent.session.delete, { sessionId });
  }

  async authenticate(methodId: string, input?: Record<string, unknown>): Promise<void> {
    const conn = await this.requireConnection();
    await conn.agent.request(
      acpV2.methods.agent.auth.login,
      { methodId, input } as unknown as never,
    );
  }

  async logout(): Promise<void> {
    const conn = await this.requireConnection();
    await conn.agent.request(acpV2.methods.agent.auth.logout, {});
  }
}
