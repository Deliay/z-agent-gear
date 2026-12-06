import * as acp from '@agentclientprotocol/sdk';
import { extractConfigOptions } from './config-helpers.js';
import type {
  AcpAdapterCallbacks,
  AcpForkSessionParams,
  AcpInitializeResult,
  AcpLoadSessionResult,
  AcpNewSessionParams,
  AcpPromptParams,
  AcpPromptResult,
  AcpProtocolAdapter,
  AcpResumeSessionParams,
  AcpSessionInitResult,
  AcpSetConfigOptionParams,
  AcpTerminalCancelResult,
  GatewayProviderEntry,
  SessionConfigOptionData,
} from './types.js';
import { normalizeAgentTitle, ProvidersUnsupportedError } from './types.js';

interface RawSessionInitResult {
  sessionId: string;
  configOptions?: unknown;
  modes?: {
    availableModes?: Array<{ id: string; name: string; description?: string }>;
    currentModeId?: string;
  };
}

export class AcpV1Adapter implements AcpProtocolAdapter {
  readonly protocolVersion = 1 as const;
  readonly initializeResult: AcpInitializeResult;
  private connection: acp.ClientConnection | null = null;
  private callbacks: AcpAdapterCallbacks | null = null;
  private activePromptCount = 0;
  private pendingActionCount = 0;
  /** 主 ACP 会话 id：通知级/请求级 sessionId 与之相等时表示主会话流而非子会话 scope。 */
  private acpSessionId: string | null = null;

  constructor(initializeResult: AcpInitializeResult) {
    this.initializeResult = initializeResult;
  }

  connect(stream: acp.Stream, callbacks: AcpAdapterCallbacks): void {
    this.callbacks = callbacks;
    const app = acp
      .client()
      .onNotification(acp.methods.client.session.update, async ({ params }) => {
        const update = params.update;
        if (update.sessionUpdate === 'config_option_update') {
          const configOptions = extractConfigOptions(
            update.configOptions as Parameters<typeof extractConfigOptions>[0],
          );
          await callbacks.onConfigOptionsUpdate?.(configOptions);
        }
        // v1：params.sessionId 即通知级作用域；等于主 ACP 会话 id 时表示主会话流。
        await callbacks.onUpdate(update, this.scopeFor(params.sessionId));
      })
      .onRequest(acp.methods.client.session.requestPermission, async ({ params }) => {
        this.pendingActionCount += 1;
        if (this.activePromptCount > 0) {
          callbacks.onStateUpdate({ state: 'requires_action' });
        }
        try {
          return await callbacks.onRequestPermission({
            toolCall: params.toolCall,
            options: params.options,
          }, this.scopeFor(params.sessionId));
        } finally {
          this.pendingActionCount = Math.max(0, this.pendingActionCount - 1);
          if (this.activePromptCount > 0 && this.pendingActionCount === 0) {
            callbacks.onStateUpdate({ state: 'running' });
          }
        }
      })
      .onRequest(acp.methods.client.elicitation.create, async ({ params }) => {
        this.pendingActionCount += 1;
        if (this.activePromptCount > 0) {
          callbacks.onStateUpdate({ state: 'requires_action' });
        }
        try {
          const scopeSessionId =
            'sessionId' in params && typeof params.sessionId === 'string'
              ? params.sessionId
              : undefined;
          return await callbacks.onCreateElicitation(
            params,
            this.scopeFor(scopeSessionId),
          );
        } finally {
          this.pendingActionCount = Math.max(0, this.pendingActionCount - 1);
          if (this.activePromptCount > 0 && this.pendingActionCount === 0) {
            callbacks.onStateUpdate({ state: 'running' });
          }
        }
      })
      .onNotification(acp.methods.client.elicitation.complete, async ({ params }) => {
        await callbacks.onCompleteElicitation({ elicitationId: params.elicitationId });
      });

    this.connection = app.connect(stream);
  }

  close(): void {
    try {
      this.connection?.close();
    } catch {
      // ignore close errors during teardown
    }
    this.connection = null;
  }

  private requireConnection(): acp.ClientConnection {
    if (!this.connection) {
      throw new Error('ACP v1 connection is not established');
    }
    return this.connection;
  }

  /** 通知级/请求级 sessionId 归一化：主 ACP 会话 id 不携带 scope（= 主会话流）。 */
  private scopeFor(sessionId?: string): { scopeSessionId: string } | undefined {
    return sessionId && sessionId !== this.acpSessionId
      ? { scopeSessionId: sessionId }
      : undefined;
  }

  async newSession(params: AcpNewSessionParams): Promise<AcpSessionInitResult> {
    const conn = this.requireConnection();
    const result = (await conn.agent.request(acp.methods.agent.session.new, {
      cwd: params.cwd,
      mcpServers: params.mcpServers,
      additionalDirectories:
        params.additionalDirectories && params.additionalDirectories.length > 0
          ? params.additionalDirectories
          : undefined,
      ...(params.systemPrompt ? { systemPrompt: params.systemPrompt } : {}),
    })) as RawSessionInitResult;
    return {
      acpSessionId: result.sessionId,
      configOptions: extractConfigOptions(
        result.configOptions as Parameters<typeof extractConfigOptions>[0],
      ),
      modes: result.modes?.availableModes?.map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description ?? undefined,
      })) ?? [],
      currentModeId: result.modes?.currentModeId ?? null,
      raw: result,
    };
  }

  async forkSession(params: AcpForkSessionParams): Promise<AcpSessionInitResult> {
    const conn = this.requireConnection();
    // `session/fork` 属 UNSTABLE 面：稳定 methods 常量不含该键，直接用 wire 方法名调用
    // （ClientContext.request 对未登记方法原样返回响应，不做响应体校验）。
    const agent = conn.agent as unknown as {
      request(method: string, params: unknown): Promise<{
        sessionId: string;
        configOptions?: unknown;
        modes?: { availableModes?: Array<{ id: string; name: string; description?: string }>; currentModeId?: string };
      }>;
    };
    const result = await agent.request('session/fork', {
      sessionId: params.sessionId,
      cwd: params.cwd,
      mcpServers: params.mcpServers,
      additionalDirectories:
        params.additionalDirectories && params.additionalDirectories.length > 0
          ? params.additionalDirectories
          : undefined,
    });
    this.acpSessionId = result.sessionId;
    return {
      acpSessionId: result.sessionId,
      configOptions: extractConfigOptions(
        result.configOptions as Parameters<typeof extractConfigOptions>[0],
      ),
      modes: result.modes?.availableModes?.map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description ?? undefined,
      })) ?? [],
      currentModeId: result.modes?.currentModeId ?? null,
      raw: result,
    };
  }

  async setSessionTitle(sessionId: string, title: string): Promise<string | null> {
    const conn = this.requireConnection();
    const agent = conn.agent as unknown as {
      request(method: string, params: unknown): Promise<{ title?: unknown }>;
    };
    const result = await agent.request('session/set_title', { sessionId, title });
    return normalizeAgentTitle(result.title);
  }

  async resumeSession(params: AcpResumeSessionParams): Promise<AcpSessionInitResult> {
    const conn = this.requireConnection();
    // 先登记主会话 id：replay 通知可能先于响应到达。
    this.acpSessionId = params.sessionId;
    const result = (await conn.agent.request(acp.methods.agent.session.resume, {
      sessionId: params.sessionId,
      cwd: params.cwd,
      mcpServers: params.mcpServers,
      additionalDirectories:
        params.additionalDirectories && params.additionalDirectories.length > 0
          ? params.additionalDirectories
          : undefined,
      ...(params.systemPrompt ? { systemPrompt: params.systemPrompt } : {}),
    })) as RawSessionInitResult;
    return {
      acpSessionId: params.sessionId,
      configOptions: extractConfigOptions(
        result.configOptions as Parameters<typeof extractConfigOptions>[0],
      ),
      modes: result.modes?.availableModes?.map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description ?? undefined,
      })) ?? [],
      currentModeId: result.modes?.currentModeId ?? null,
      raw: result,
    };
  }

  async loadSession(sessionId: string, cwd: string): Promise<AcpLoadSessionResult> {
    const conn = this.requireConnection();
    // 先登记主会话 id：load 的 replay 通知可能先于响应到达。
    this.acpSessionId = sessionId;
    const config = await conn.agent.request(acp.methods.agent.session.load, {
      cwd,
      sessionId,
      mcpServers: [],
    });
    return { config: (config ?? {}) as acp.LoadSessionResponse };
  }

  async prompt(params: AcpPromptParams): Promise<AcpPromptResult> {
    const conn = this.requireConnection();
    this.activePromptCount += 1;
    this.callbacks?.onStateUpdate({ state: 'running' });
    try {
      const result = await conn.agent.request(acp.methods.agent.session.prompt, {
        sessionId: params.sessionId,
        prompt: params.prompt,
      });
      const stopReason = result?.stopReason ?? 'end_turn';
      this.activePromptCount = Math.max(0, this.activePromptCount - 1);
      this.callbacks?.onStateUpdate({ state: 'idle', stopReason });
      return { stopReason };
    } catch (error) {
      this.activePromptCount = Math.max(0, this.activePromptCount - 1);
      this.callbacks?.onStateUpdate({ state: 'idle', stopReason: 'error' });
      throw error;
    }
  }

  async cancelSession(sessionId: string): Promise<void> {
    const conn = this.requireConnection();
    await conn.agent.notify(acp.methods.agent.session.cancel, { sessionId });
  }

  async cancelTerminal(_sessionId: string, _terminalId: string): Promise<AcpTerminalCancelResult> {
    // ACP v1 无终端流能力；恒返回不支持语义（不触发终端回调）。
    return { accepted: false, errorCode: 'TERMINAL_NOT_CANCELLABLE' };
  }

  async closeSession(sessionId: string): Promise<void> {
    const conn = this.requireConnection();
    await conn.agent.request(acp.methods.agent.session.close, { sessionId });
  }

  async setConfigOption(params: AcpSetConfigOptionParams): Promise<{
    configOptions: SessionConfigOptionData[];
    raw: acp.SetSessionConfigOptionResponse;
  }> {
    const conn = this.requireConnection();
    let wireValue: string | boolean = params.value;
    if (typeof params.value === 'string' && params.definitionType === 'boolean') {
      const normalized = params.value.trim().toLowerCase();
      if (normalized === 'true' || normalized === 'false') {
        wireValue = normalized === 'true';
      }
    }
    const response = await conn.agent.request(acp.methods.agent.session.setConfigOption, {
      sessionId: params.sessionId,
      configId: params.configId,
      ...(typeof wireValue === 'boolean'
        ? { value: wireValue, type: 'boolean' as const }
        : { value: wireValue }),
    });
    return {
      configOptions: extractConfigOptions(
        response.configOptions as Parameters<typeof extractConfigOptions>[0],
      ),
      raw: response,
    };
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    const conn = this.requireConnection();
    await conn.agent.request(acp.methods.agent.session.setMode, {
      sessionId,
      modeId,
    });
  }

  async listProviders(): Promise<Array<{ id: string; required?: boolean }>> {
    throw new ProvidersUnsupportedError();
  }

  async setProviders(_entries: GatewayProviderEntry[]): Promise<void> {
    throw new ProvidersUnsupportedError();
  }

  async disableProviders(_ids: string[]): Promise<void> {
    throw new ProvidersUnsupportedError();
  }

  async listSessions(cwd: string, cursor?: string | null): Promise<acp.ListSessionsResponse> {
    const conn = this.requireConnection();
    return conn.agent.request(acp.methods.agent.session.list, {
      cwd,
      ...(cursor ? { cursor } : {}),
    });
  }

  async deleteSession(sessionId: string): Promise<void> {
    const conn = this.requireConnection();
    await conn.agent.request(acp.methods.agent.session.delete, { sessionId });
  }

  async authenticate(methodId: string, input?: Record<string, unknown>): Promise<void> {
    const conn = this.requireConnection();
    await conn.agent.request(
      acp.methods.agent.authenticate,
      { methodId, input } as unknown as acp.AuthenticateRequest,
    );
  }

  async logout(): Promise<void> {
    const conn = this.requireConnection();
    await conn.agent.request(acp.methods.agent.logout, {});
  }
}
