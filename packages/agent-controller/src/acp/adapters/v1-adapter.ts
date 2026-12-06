import * as acp from '@agentclientprotocol/sdk';
import { extractConfigOptions } from './config-helpers.js';
import type {
  AcpAdapterCallbacks,
  AcpInitializeResult,
  AcpLoadSessionResult,
  AcpNewSessionParams,
  AcpPromptParams,
  AcpPromptResult,
  AcpProtocolAdapter,
  AcpResumeSessionParams,
  AcpSessionInitResult,
  AcpSetConfigOptionParams,
  GatewayProviderEntry,
  SessionConfigOptionData,
} from './types.js';
import { ProvidersUnsupportedError } from './types.js';

export class AcpV1Adapter implements AcpProtocolAdapter {
  readonly protocolVersion = 1 as const;
  readonly initializeResult: AcpInitializeResult;
  private connection: acp.ClientConnection | null = null;
  private callbacks: AcpAdapterCallbacks | null = null;
  private activePromptCount = 0;
  private pendingActionCount = 0;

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
        // v1：params.sessionId 即通知级作用域（子会话更新 = 子会话 id；主会话 = 主会话 id）
        await callbacks.onUpdate(
          update,
          params.sessionId ? { scopeSessionId: params.sessionId } : undefined,
        );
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
          }, params.sessionId ? { scopeSessionId: params.sessionId } : undefined);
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
            scopeSessionId ? { scopeSessionId } : undefined,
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

  async newSession(params: AcpNewSessionParams): Promise<AcpSessionInitResult> {
    const conn = this.requireConnection();
    const result = await conn.agent.request(acp.methods.agent.session.new, {
      cwd: params.cwd,
      mcpServers: params.mcpServers,
      additionalDirectories:
        params.additionalDirectories && params.additionalDirectories.length > 0
          ? params.additionalDirectories
          : undefined,
    });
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

  async resumeSession(params: AcpResumeSessionParams): Promise<AcpSessionInitResult> {
    const conn = this.requireConnection();
    const result = await conn.agent.request(acp.methods.agent.session.resume, {
      sessionId: params.sessionId,
      cwd: params.cwd,
      mcpServers: params.mcpServers,
      additionalDirectories:
        params.additionalDirectories && params.additionalDirectories.length > 0
          ? params.additionalDirectories
          : undefined,
    });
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
