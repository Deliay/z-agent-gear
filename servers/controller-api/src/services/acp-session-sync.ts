import type { Socket } from 'socket.io';
import { getRedisClient } from '../middleware/redis.js';
import { withTraceMeta } from '../middleware/trace-meta.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import { acpPersistenceService } from './acp-persistence.js';
import {
  TERMINAL_MAX_BATCH_BYTES,
  isValidTerminalId,
  sanitizeTerminalChunk,
  sanitizeTerminalPatch,
  splitTerminalChunk,
  type ControllerTerminalPatch,
} from './terminal-payload.js';

interface SessionInfo {
  sessionId: string;
  title: string | null;
  cwd: string;
  updatedAt: string | null;
}

interface HistoryMessage {
  direction: 'input' | 'output';
  type: string;
  content: string;
}

interface ListResult {
  success: boolean;
  sessions?: SessionInfo[];
  nextCursor?: string | null;
  error?: string;
}

interface DeleteResult {
  success: boolean;
  supported?: boolean;
  error?: string;
}

interface LoadResult {
  success: boolean;
  sessionId?: string;
  title?: string | null;
  messages?: HistoryMessage[];
  error?: string;
}

interface LoadAccumulator {
  result: LoadResult;
  messages: HistoryMessage[];
  platformSessionId?: string;
  /** 发起 load-session 的 controller：回放终端事件必须来自同一 controller。 */
  controllerId?: string;
  terminalEvents: TerminalReplayEvent[];
  timeout: NodeJS.Timeout;
  controllerSocket: Socket;
}

type TerminalReplayEvent =
  | { kind: 'update'; patch: ControllerTerminalPatch }
  | { kind: 'chunk'; terminalId: string; chunks: string[] };

export class AcpSessionSyncService {
  private readonly logger: ObservationLogger;

  constructor(logger: ObservationLogger = rootLogger.child({ component: 'acp-session-sync' })) {
    this.logger = logger;
  }

  private pendingLists = new Map<string, {
    resolve: (result: ListResult) => void;
    timeout: NodeJS.Timeout;
    controllerSocket: Socket;
  }>();

  private pendingLoads = new Map<string, {
    resolve: (result: LoadResult) => void;
    timeout: NodeJS.Timeout;
    controllerSocket: Socket;
  }>();

  private pendingDeletes = new Map<string, {
    resolve: (result: DeleteResult) => void;
    timeout: NodeJS.Timeout;
    controllerSocket: Socket;
  }>();

  private loadAccumulators = new Map<string, LoadAccumulator>();
  /** 回放终端载荷被拒计数（归属不符/非法 patch/超限 chunk），用于告警与测试断言。 */
  private rejectedTerminalReplayEvents = 0;
  private rejectedTerminalReplayUpdates = 0;
  private rejectedTerminalReplayChunks = 0;

  async listSessions(controllerSocket: Socket, serverType: string, cwd: string, cursor?: string): Promise<ListResult> {
    const requestId = `sync_list_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingLists.delete(requestId);
        resolve({ success: false, error: 'ACP list-sessions timeout' });
      }, 120000);

      this.pendingLists.set(requestId, {
        resolve: (result) => {
          clearTimeout(timeout);
          this.pendingLists.delete(requestId);
          resolve(result);
        },
        timeout,
        controllerSocket,
      });

      controllerSocket.emit('acp:list-sessions', withTraceMeta({
        requestId,
        serverType,
        cwd,
        ...(cursor ? { cursor } : {}),
      }));
    });
  }

  async loadSession(controllerSocket: Socket, serverType: string, acpSessionId: string, cwd: string, platformSessionId?: string, controllerId?: string): Promise<LoadResult> {
    const requestId = `sync_load_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    this.initLoadAccumulator(requestId, controllerSocket, platformSessionId, controllerId);

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingLoads.delete(requestId);
        this.loadAccumulators.delete(requestId);
        resolve({ success: false, error: 'ACP load-session timeout' });
      }, 300000);

      this.pendingLoads.set(requestId, {
        resolve: (result) => {
          clearTimeout(timeout);
          this.pendingLoads.delete(requestId);
          resolve(result);
        },
        timeout,
        controllerSocket,
      });

      controllerSocket.emit('acp:load-session', withTraceMeta({
        requestId,
        serverType,
        sessionId: acpSessionId,
        cwd,
        ...(platformSessionId ? { platformSessionId } : {}),
      }));
    });
  }

  async deleteHistorySession(controllerSocket: Socket, serverType: string, sessionId: string, externalSessionId: string, cwd: string): Promise<DeleteResult> {
    const requestId = `sync_delete_${Date.now()}_${Math.random().toString(36).slice(2)}`;

    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this.pendingDeletes.delete(requestId);
        resolve({ success: false, error: 'ACP delete-session timeout' });
      }, 120000);

      this.pendingDeletes.set(requestId, {
        resolve: (result) => {
          clearTimeout(timeout);
          this.pendingDeletes.delete(requestId);
          resolve(result);
        },
        timeout,
        controllerSocket,
      });

      controllerSocket.emit('acp:delete-history-session', withTraceMeta({ requestId, serverType, sessionId, externalSessionId, cwd }));
    });
  }

  handleListResult(requestId: string, result: ListResult): void {
    const pending = this.pendingLists.get(requestId);
    if (pending) {
      pending.resolve(result);
    }
  }

  handleDeleteResult(requestId: string, result: DeleteResult): void {
    const pending = this.pendingDeletes.get(requestId);
    if (pending) {
      pending.resolve(result);
    }
  }

  handleLoadResult(requestId: string, result: LoadResult): void {
    const acc = this.loadAccumulators.get(requestId);
    if (acc) {
      acc.result.title = result.title;
      acc.result.sessionId = result.sessionId;
      if (result.success === false) {
        acc.result.success = false;
        acc.result.error = result.error;
      }
      if (result.messages && result.messages.length > 0) {
        acc.result.messages = result.messages;
      }
      if ((result.messages && result.messages.length > 0) || result.success === false) {
        this.loadAccumulators.delete(requestId);
        const pending = this.pendingLoads.get(requestId);
        if (pending) {
          clearTimeout(pending.timeout);
          this.pendingLoads.delete(requestId);
          pending.resolve(acc.result);
        }
        this.cacheLoadResult(requestId, acc.result).catch((err) => {
          this.logger.error({ err, requestId }, 'cacheLoadResult error');
        });
      }
      return;
    }
    const pending = this.pendingLoads.get(requestId);
    if (pending) {
      pending.resolve(result);
    }
  }

  handleLoadResultMessage(requestId: string, message: HistoryMessage): number {
    const acc = this.loadAccumulators.get(requestId);
    if (acc) {
      acc.messages.push(message);
      return acc.messages.length;
    }
    return 0;
  }

  /** 回放中的 terminal_update（D11）：先按 ingress 口径钳制，加载成功后统一落 SessionTerminal。 */
  handleLoadResultTerminalUpdate(
    requestId: string,
    terminal: Record<string, unknown>,
    controllerId?: string,
    platformSessionId?: string,
  ): boolean {
    const acc = this.loadAccumulators.get(requestId);
    if (!acc || !this.isTrustedReplaySource(acc, controllerId, platformSessionId)) return false;
    const sanitized = sanitizeTerminalPatch(terminal);
    if (!sanitized) {
      this.rejectedTerminalReplayUpdates += 1;
      this.logger.warn(
        { requestId, rejectedTotal: this.rejectedTerminalReplayUpdates },
        'rejected terminal replay update (invalid payload)',
      );
      return false;
    }
    acc.terminalEvents.push({ kind: 'update', patch: sanitized });
    return true;
  }

  /** 回放中的 terminal_output_chunk（D11）：逐块解码后 ≤256KiB、批 ≤64KiB，完成后合并进 output 快照。 */
  handleLoadResultTerminalOutput(
    requestId: string,
    terminalId: string,
    data: string,
    controllerId?: string,
    platformSessionId?: string,
  ): boolean {
    const acc = this.loadAccumulators.get(requestId);
    if (!acc || !this.isTrustedReplaySource(acc, controllerId, platformSessionId)) return false;
    if (!isValidTerminalId(terminalId)) {
      this.rejectedTerminalReplayChunks += 1;
      return false;
    }
    const bytes = sanitizeTerminalChunk(data);
    if (!bytes) {
      this.rejectedTerminalReplayChunks += 1;
      this.logger.warn(
        {
          requestId,
          terminalId,
          rejectedTotal: this.rejectedTerminalReplayChunks,
        },
        'dropped oversize terminal replay chunk',
      );
      return false;
    }
    acc.terminalEvents.push({
      kind: 'chunk',
      terminalId,
      chunks: splitTerminalChunk(bytes),
    });
    return true;
  }

  /** 回放终端事件必须来自发起 load-session 的 controller，且会话有平台 ID 才能落库。 */
  private isTrustedReplaySource(
    acc: LoadAccumulator,
    controllerId?: string,
    platformSessionId?: string,
  ): boolean {
    if (!acc.platformSessionId) return false;
    // fail-closed：回放事件必须来自 load 请求登记的 controller。
    if (controllerId !== acc.controllerId) {
      this.rejectedTerminalReplayEvents += 1;
      this.logger.warn(
        { controllerId, expectedControllerId: acc.controllerId },
        'rejected terminal replay event from non-owner controller',
      );
      return false;
    }
    if (platformSessionId && platformSessionId !== acc.platformSessionId) {
      this.rejectedTerminalReplayEvents += 1;
      this.logger.warn(
        { platformSessionId, expectedPlatformSessionId: acc.platformSessionId },
        'rejected terminal replay event with mismatched platform session',
      );
      return false;
    }
    return true;
  }

  async finalizeAndCacheLoadResult(requestId: string): Promise<void> {
    const acc = this.loadAccumulators.get(requestId);
    if (!acc) return;

    acc.result.messages = acc.messages;
    this.loadAccumulators.delete(requestId);

    await this.persistReplayTerminals(acc);

    const pending = this.pendingLoads.get(requestId);
    if (pending) {
      clearTimeout(pending.timeout);
      this.pendingLoads.delete(requestId);
      pending.resolve(acc.result);
    }

    this.cacheLoadResult(requestId, acc.result).catch((err) => {
      this.logger.error({ err, requestId }, 'cacheLoadResult error');
    });
  }

  /**
   * 回放终端落库（D11）：按事件到达序重放；terminal_update.output 为全量快照，
   * 出现时丢弃其之前暂存的 chunk（快照语义优先），其余 chunk 在结束时一次合并。
   */
  private async persistReplayTerminals(acc: LoadAccumulator): Promise<void> {
    const sessionId = acc.platformSessionId;
    if (!sessionId || acc.terminalEvents.length === 0) return;
    const buffers = new Map<string, { chunks: Buffer[]; bytes: number }>();
    const flushBuffers = async (terminalId: string, force = false): Promise<void> => {
      const pending = buffers.get(terminalId);
      if (!pending || pending.chunks.length === 0) return;
      // 未达刷写粒度且非强制时保留在内存，避免逐块落库；达到后立即刷出以限制内存峰值。
      if (!force && pending.bytes < TERMINAL_MAX_BATCH_BYTES) return;
      buffers.delete(terminalId);
      const joined = Buffer.concat(pending.chunks);
      await acpPersistenceService.appendTerminalOutput(sessionId, {
        terminalId,
        seq: 0,
        chunks: splitTerminalChunk(joined),
      });
      await acpPersistenceService.flushTerminalOutput(sessionId, terminalId);
    };

    try {
      for (const event of acc.terminalEvents) {
        if (event.kind === 'chunk') {
          const pending = buffers.get(event.terminalId) ?? { chunks: [], bytes: 0 };
          for (const chunk of event.chunks) {
            const bytes = Buffer.from(chunk, 'base64');
            pending.chunks.push(bytes);
            pending.bytes += bytes.length;
          }
          buffers.set(event.terminalId, pending);
          await flushBuffers(event.terminalId);
          continue;
        }
        const patch = event.patch;
        if (patch.output !== undefined) {
          buffers.delete(patch.terminalId);
        } else {
          await flushBuffers(patch.terminalId, true);
        }
        await acpPersistenceService.upsertTerminalPatch(sessionId, patch);
      }
      for (const terminalId of [...buffers.keys()]) {
        await flushBuffers(terminalId, true);
      }
    } catch (err) {
      this.logger.error({ err, sessionId }, 'persist replay terminals failed');
    }
  }

  initLoadAccumulator(
    requestId: string,
    controllerSocket: Socket,
    platformSessionId?: string,
    controllerId?: string,
  ): void {
    const timeout = setTimeout(() => {
      this.loadAccumulators.delete(requestId);
      const pending = this.pendingLoads.get(requestId);
      if (pending) {
        this.pendingLoads.delete(requestId);
        pending.resolve({ success: false, error: 'ACP load-session message streaming timeout' });
      }
    }, 310000);

    this.loadAccumulators.set(requestId, {
      result: { success: true },
      messages: [],
      platformSessionId,
      controllerId,
      terminalEvents: [],
      timeout,
      controllerSocket,
    });
  }

  cleanupSocket(socket: Socket): void {
    for (const [requestId, pending] of this.pendingLists) {
      if (pending.controllerSocket.id === socket.id) {
        clearTimeout(pending.timeout);
        this.pendingLists.delete(requestId);
        pending.resolve({ success: false, error: 'Controller disconnected' });
      }
    }
    for (const [requestId, pending] of this.pendingLoads) {
      if (pending.controllerSocket.id === socket.id) {
        clearTimeout(pending.timeout);
        this.pendingLoads.delete(requestId);
        pending.resolve({ success: false, error: 'Controller disconnected' });
      }
    }
    for (const [requestId, pending] of this.pendingDeletes) {
      if (pending.controllerSocket.id === socket.id) {
        clearTimeout(pending.timeout);
        this.pendingDeletes.delete(requestId);
        pending.resolve({ success: false, error: 'Controller disconnected' });
      }
    }
    for (const [requestId, acc] of this.loadAccumulators) {
      if (acc.controllerSocket.id === socket.id) {
        clearTimeout(acc.timeout);
        this.loadAccumulators.delete(requestId);
      }
    }
  }

  async cacheListResult(requestId: string, result: ListResult): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`acp:list-sessions:${requestId}`, JSON.stringify(result), 'EX', 120);
  }

  async cacheDeleteResult(requestId: string, result: DeleteResult): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`acp:delete-session:${requestId}`, JSON.stringify(result), 'EX', 120);
  }

  async cacheLoadResult(requestId: string, result: LoadResult): Promise<void> {
    const redis = getRedisClient();
    await redis.set(`acp:load-session:${requestId}`, JSON.stringify(result), 'EX', 300);
  }

  async getCachedListResult(requestId: string): Promise<ListResult | null> {
    const redis = getRedisClient();
    const cached = await redis.get(`acp:list-sessions:${requestId}`);
    return cached ? JSON.parse(cached) : null;
  }

  async getCachedLoadResult(requestId: string): Promise<LoadResult | null> {
    const redis = getRedisClient();
    const cached = await redis.get(`acp:load-session:${requestId}`);
    return cached ? JSON.parse(cached) : null;
  }
}

export const acpSessionSyncService = new AcpSessionSyncService();
