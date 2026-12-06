import * as acp from '@agentclientprotocol/sdk';
import { AcpSpawner } from './spawner.js';
import { negotiateProtocol } from './adapters/negotiator.js';
import type { AcpProtocolAdapter } from './adapters/types.js';
import type { SessionTerminalPatch } from './adapters/types.js';
import { logger } from '../observability/logger.js';

const log = logger.child({ component: 'acp-sync-bridge' });

const CONNECT_TIMEOUT_MS = 30_000;
const LOAD_SESSION_TIMEOUT_MS = 120_000;

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timerPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    return await Promise.race([promise, timerPromise]);
  } finally {
    clearTimeout(timer!);
  }
}

export interface AcpSyncBridgeOptions {
  cwd: string;
}

export class AcpSyncBridge {
  private spawner: AcpSpawner;
  private adapter: AcpProtocolAdapter | null = null;
  private updates: acp.SessionNotification[] = [];
  private terminalUpdates: SessionTerminalPatch[] = [];
  private terminalOutputChunks: Array<{ terminalId: string; data: string }> = [];
  private resolveReplayComplete: (() => void) | null = null;
  private activeReplaySessionId: string | null = null;

  constructor(options: AcpSyncBridgeOptions, spawner?: AcpSpawner) {
    this.spawner = spawner ?? new AcpSpawner({
      sessionId: `sync_${Date.now()}`,
      cwd: options.cwd,
    });
  }

  async connect(timeoutMs: number = CONNECT_TIMEOUT_MS): Promise<void> {
    this.spawner.start();
    const stream = acp.ndJsonStream(this.spawner.stdin, this.spawner.stdout);

    const exitPromise = this.spawner.closed.then(() => {
      throw new Error('ACP process exited unexpectedly');
    });
    exitPromise.catch(() => {});

    const { adapter, stream: adaptedStream } = await negotiateProtocol({
      stream,
      timeoutMs,
      exitPromise,
    });

    adapter.connect(adaptedStream, {
      onUpdate: (update) => this.sessionUpdate({ sessionId: '', update }),
      onStateUpdate: () => {},
      onReplayComplete: ({ sessionId }) => {
        if (this.activeReplaySessionId && sessionId !== this.activeReplaySessionId) {
          return;
        }
        this.resolveReplayComplete?.();
        this.resolveReplayComplete = null;
        this.activeReplaySessionId = null;
      },
      onRequestPermission: () => this.requestPermission(),
      onCreateElicitation: () => this.createElicitation(),
      onCompleteElicitation: () => this.completeElicitation(),
      onTerminalUpdate: (patch) => {
        this.terminalUpdates.push(patch);
      },
      onTerminalOutputChunk: (chunk) => {
        this.terminalOutputChunks.push(chunk);
      },
    });

    this.adapter = adapter;
  }

  supportsDelete(): boolean {
    return this.adapter?.initializeResult.supportsDelete ?? false;
  }

  async listSessions(cwd: string, cursor?: string | null): Promise<acp.ListSessionsResponse> {
    if (!this.adapter) {
      throw new Error('ACP connection not established');
    }
    return this.adapter.listSessions(cwd, cursor);
  }

  async deleteSession(sessionId: string): Promise<void> {
    if (!this.adapter) {
      throw new Error('ACP connection not established');
    }
    await this.adapter.deleteSession(sessionId);
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    timeoutMs: number = LOAD_SESSION_TIMEOUT_MS,
  ): Promise<{
    config: acp.LoadSessionResponse;
    updates: acp.SessionNotification[];
    terminalUpdates: SessionTerminalPatch[];
    terminalOutputChunks: Array<{ terminalId: string; data: string }>;
  }> {
    if (!this.adapter) {
      throw new Error('ACP connection not established');
    }
    this.updates = [];
    this.terminalUpdates = [];
    this.terminalOutputChunks = [];

    const exitPromise = this.spawner.closed.then(() => {
      throw new Error('ACP process exited unexpectedly');
    });
    exitPromise.catch(() => {});

    if (this.adapter.protocolVersion === 2) {
      this.activeReplaySessionId = sessionId;
      const replayCompletePromise = new Promise<void>((resolve) => {
        this.resolveReplayComplete = resolve;
      });
      const resumePromise = this.adapter.resumeSession({
        sessionId,
        cwd,
        mcpServers: [],
        replayFrom: { type: 'start' },
      });
      try {
        const [res] = await withTimeout(
          Promise.race([
            Promise.all([resumePromise, replayCompletePromise]),
            exitPromise,
          ]),
          timeoutMs,
          `ACP load-session timed out after ${timeoutMs}ms`,
        );
        return { config: (res.raw ?? {}) as acp.LoadSessionResponse, updates: [...this.updates], terminalUpdates: [...this.terminalUpdates], terminalOutputChunks: [...this.terminalOutputChunks] };
      } finally {
        this.resolveReplayComplete = null;
        this.activeReplaySessionId = null;
      }
    }

    const { config } = await withTimeout(
      Promise.race([
        this.adapter.loadSession(sessionId, cwd),
        exitPromise,
      ]),
      timeoutMs,
      `ACP load-session timed out after ${timeoutMs}ms`,
    );
    return { config: (config ?? {}) as acp.LoadSessionResponse, updates: [...this.updates], terminalUpdates: [...this.terminalUpdates], terminalOutputChunks: [...this.terminalOutputChunks] };
  }

  async disconnect(sessionId?: string): Promise<void> {
    if (sessionId && this.adapter) {
      await this.adapter.closeSession(sessionId).catch(() => {});
    }
    this.adapter?.close();
    this.adapter = null;
    this.spawner.stop();
  }

  async sessionUpdate(params: acp.SessionNotification): Promise<void> {
    this.updates.push(params);
  }

  async requestPermission(): Promise<acp.RequestPermissionResponse> {
    return { outcome: { outcome: 'cancelled' } };
  }

  async unstable_createElicitation(): Promise<acp.CreateElicitationResponse> {
    // 同步链路无用户交互通道：声明了 elicitation 能力后 Agent 可能发起问询，
    // 这里显式取消并留日志（声明 + 立即取消是合法降级，不引入交互链路）。
    log.warn({ event: 'elicitation_auto_cancelled' }, 'elicitation request auto-cancelled: no user channel');
    return { action: 'cancel' };
  }

  async unstable_completeElicitation(): Promise<void> {
    // no-op
  }

  // SDK ≥1.4.0 注册的新方法名（1.9.0 起仅注册新名），委托到与 unstable_* 相同的实现。
  async createElicitation(): Promise<acp.CreateElicitationResponse> {
    return this.unstable_createElicitation();
  }

  async completeElicitation(): Promise<void> {
    return this.unstable_completeElicitation();
  }
}
