import mongoose from 'mongoose';
import { AcpMessage } from '../models/acp-message.js';
import { Session } from '../models/session.js';
import { SessionTerminal } from '../models/session-terminal.js';
import { publish } from '../middleware/publish.js';
import type { TerminalOutputSnapshot } from './terminal-payload.js';

/** 输出快照尾部窗口：保留 ≤256KiB 原始字节（base64 存储）。 */
const TERMINAL_OUTPUT_MAX_BYTES = 256 * 1024;
/** 持久化刷写粒度：累计 ≥64KiB 或距上次刷写 ≥2s；状态事件即刷。 */
const TERMINAL_FLUSH_BYTES = 64 * 1024;
const TERMINAL_FLUSH_INTERVAL_MS = 2000;

interface TerminalPatch {
  terminalId: string;
  command?: string | null;
  cwd?: string | null;
  size?: { cols: number; rows: number } | null;
  exitStatus?: { exitCode?: number | null; signal?: string | null } | null;
  capabilities?: { cancel?: Record<string, unknown> | null } | null;
  output?: TerminalOutputSnapshot | null;
  toolCallId?: string | null;
}

interface TerminalPendingOutput {
  chunks: Buffer[];
  bytes: number;
  lastFlushAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

function terminalKey(sessionId: string, terminalId: string): string {
  return `${sessionId}:${terminalId}`;
}

function truncateTerminalOutput(
  bytes: Buffer,
  totalBytes: number = bytes.length,
): { snapshot: string; truncated: boolean } {
  const truncated = totalBytes > TERMINAL_OUTPUT_MAX_BYTES || bytes.length > TERMINAL_OUTPUT_MAX_BYTES;
  if (!truncated) {
    return { snapshot: bytes.toString('base64'), truncated: false };
  }
  const tail = bytes.length > TERMINAL_OUTPUT_MAX_BYTES
    ? bytes.subarray(bytes.length - TERMINAL_OUTPUT_MAX_BYTES)
    : bytes;
  return { snapshot: tail.toString('base64'), truncated: true };
}

function decodeChunks(chunks: unknown[]): Buffer[] {
  const out: Buffer[] = [];
  for (const chunk of chunks) {
    if (typeof chunk !== 'string' || chunk.length === 0) continue;
    const buf = Buffer.from(chunk, 'base64');
    if (buf.length > 0) out.push(buf);
  }
  return out;
}

/** 终端快照的 SSE/事件投影（GraphQL 枚举口径大写）。 */
export function toTerminalEventSnapshot(doc: Record<string, unknown>): Record<string, unknown> {
  const size = doc.size as { cols?: number | null; rows?: number | null } | null | undefined;
  const hasSize = Boolean(size && (size.cols != null || size.rows != null));
  return {
    id: String(doc._id ?? doc.id ?? ''),
    sessionId: String(doc.sessionId ?? ''),
    terminalId: String(doc.terminalId ?? ''),
    toolCallId: (doc.toolCallId as string | null | undefined) ?? null,
    command: (doc.command as string | null | undefined) ?? null,
    cwd: (doc.cwd as string | null | undefined) ?? null,
    cols: hasSize ? (size?.cols ?? null) : null,
    rows: hasSize ? (size?.rows ?? null) : null,
    status: doc.status === 'exited' ? 'EXITED' : 'RUNNING',
    exitCode: (doc.exitCode as number | null | undefined) ?? null,
    signal: (doc.signal as string | null | undefined) ?? null,
    cancelState: String(doc.cancelState ?? 'none').toUpperCase(),
    cancelable: Boolean(doc.cancelable),
    output: (doc.outputSnapshot as string | undefined) ?? '',
    outputTruncated: Boolean(doc.outputTruncated),
    outputBytes: Number(doc.outputBytes ?? 0),
    seq: Number(doc.seq ?? 0),
    createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : String(doc.createdAt ?? ''),
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : String(doc.updatedAt ?? ''),
  };
}

export class AcpPersistenceService {
  private terminalPending = new Map<string, TerminalPendingOutput>();
  /** per-(session, terminal) 写链：patch、增量刷写与定时刷写共用，保证读改写原子序。 */
  private terminalWriteChains = new Map<string, Promise<void>>();

  async saveMessage(sessionId: string, message: {
    direction: string;
    type: string;
    content: string;
    metadata?: Record<string, unknown>;
  }): Promise<{ id: string; createdAt: string }> {
    const acpMessage = await AcpMessage.create({
      sessionId,
      direction: message.direction as 'input' | 'output',
      type: message.type as 'text' | 'image' | 'tool_call' | 'tool_result' | 'plan' | 'error',
      content: message.content,
      metadata: message.metadata,
    });

    const doc = acpMessage.toObject();
    return {
      id: (doc._id as mongoose.Types.ObjectId).toString(),
      createdAt: (doc.createdAt as Date).toISOString(),
    };
  }

  async updateSessionStatus(sessionId: string, status: string, externalSessionId?: string): Promise<void> {
    const updateData: Record<string, unknown> = { status };
    if (externalSessionId) {
      updateData.externalSessionId = externalSessionId;
    }
    if (status === 'ended') {
      updateData.endedAt = new Date();
    }

    await Session.findByIdAndUpdate(sessionId, updateData);
  }

  async getSession(sessionId: string): Promise<Record<string, unknown> | null> {
    const session = await Session.findById(sessionId).lean();
    if (!session) return null;

    return {
      id: session._id.toString(),
      userId: session.userId.toString(),
      controllerId: session.controllerId ? session.controllerId.toString() : null,
      controllerName: session.controllerName,
      acpServerType: session.acpServerType,
      status: session.status,
      externalSessionId: session.externalSessionId || null,
      cwd: session.cwd || null,
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
      endedAt: session.endedAt ? session.endedAt.toISOString() : null,
    };
  }

  async publishMessage(sessionId: string, message: Record<string, unknown>): Promise<void> {
    await publish('session:message', {
      sessionId,
      message,
    });
  }

  async publishStatus(sessionId: string, status: string): Promise<void> {
    await publish('session:status', {
      sessionId,
      status,
    });
  }

  // ── 只读终端流（SessionTerminal，Issue #682） ──

  private pendingFor(sessionId: string, terminalId: string): TerminalPendingOutput {
    const key = terminalKey(sessionId, terminalId);
    let pending = this.terminalPending.get(key);
    if (!pending) {
      pending = { chunks: [], bytes: 0, lastFlushAt: Date.now(), timer: null };
      this.terminalPending.set(key, pending);
    }
    return pending;
  }

  private async ensureTerminal(sessionId: string, terminalId: string): Promise<void> {
    await SessionTerminal.updateOne(
      { sessionId, terminalId },
      { $setOnInsert: { status: 'running', cancelState: 'none', cancelable: false, outputSnapshot: '', outputTruncated: false, outputBytes: 0, seq: 0 } },
      { upsert: true },
    );
  }

  private async publishTerminal(sessionId: string, payload: Record<string, unknown>): Promise<void> {
    await publish('session:terminal', { sessionId, ...payload });
  }

  private async publishTerminalUpdate(sessionId: string, terminalId: string): Promise<void> {
    const doc = await SessionTerminal.findOne({ sessionId, terminalId }).lean();
    if (!doc) return;
    await this.publishTerminal(sessionId, {
      type: 'update',
      terminal: toTerminalEventSnapshot(doc as unknown as Record<string, unknown>),
    });
  }

  /**
   * per-(session, terminal) 写串行链：定时刷写与 patch/追加共用同一条链，
   * 避免 findOne→计算→updateOne 在 await 点被并发 upsert 覆盖（提案 §5.1）。
   */
  private withTerminalLock<T>(sessionId: string, terminalId: string, task: () => Promise<T>): Promise<T> {
    const key = terminalKey(sessionId, terminalId);
    const prev = this.terminalWriteChains.get(key) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(task);
    const tail = run.then(() => undefined, () => undefined);
    this.terminalWriteChains.set(key, tail);
    void tail.finally(() => {
      if (this.terminalWriteChains.get(key) === tail) {
        this.terminalWriteChains.delete(key);
      }
    });
    return run;
  }

  /** `terminal_update` patch 三态 upsert（省略不变 / null 清除 / 值替换）。 */
  async upsertTerminalPatch(sessionId: string, patch: TerminalPatch): Promise<Record<string, unknown> | null> {
    return this.withTerminalLock(sessionId, patch.terminalId, async () => {
      if (patch.output !== undefined || patch.exitStatus !== undefined) {
        await this.flushTerminalOutputLocked(sessionId, patch.terminalId);
      }
      await this.ensureTerminal(sessionId, patch.terminalId);

      const set: Record<string, unknown> = {};
      if (patch.command !== undefined) set.command = patch.command;
      if (patch.cwd !== undefined) set.cwd = patch.cwd;
      if (patch.size !== undefined) set.size = patch.size;
      if (patch.toolCallId !== undefined) set.toolCallId = patch.toolCallId;
      if (patch.capabilities !== undefined) {
        set.cancelable = Boolean(patch.capabilities?.cancel);
      }
      if (patch.exitStatus !== undefined) {
        if (patch.exitStatus) {
          set.status = 'exited';
          set.exitCode = patch.exitStatus.exitCode ?? null;
          set.signal = patch.exitStatus.signal ?? null;
          set.cancelable = false;
        } else {
          set.status = 'running';
          set.exitCode = null;
          set.signal = null;
        }
      }
      if (patch.output !== undefined) {
        if (patch.output) {
          const bytes = Buffer.from(patch.output.data, 'base64');
          // ingress 可能已截成尾部窗口：outputBytes/truncated 必须按原始累计字节写，
          // 不能按截断后的 data 长度判断（否则 300KiB 快照会落成 outputTruncated=false）。
          const reportedBytes = Number(patch.output.bytes);
          const totalBytes = Number.isFinite(reportedBytes) && reportedBytes >= bytes.length
            ? reportedBytes
            : bytes.length;
          const { snapshot, truncated } = truncateTerminalOutput(bytes, totalBytes);
          set.outputSnapshot = snapshot;
          set.outputTruncated = truncated || patch.output.truncated === true;
          set.outputBytes = totalBytes;
        } else {
          set.outputSnapshot = '';
          set.outputTruncated = false;
          set.outputBytes = 0;
        }
      }

      const doc = Object.keys(set).length
        ? await SessionTerminal.findOneAndUpdate(
            { sessionId, terminalId: patch.terminalId },
            { $set: set },
            { new: true },
          ).lean()
        : await SessionTerminal.findOne({ sessionId, terminalId: patch.terminalId }).lean();
      if (doc) {
        await this.publishTerminalUpdate(sessionId, patch.terminalId);
      }
      return (doc as unknown as Record<string, unknown>) ?? null;
    });
  }

  /** 增量输出批次：追加持久化缓冲（≥64KiB / 2s 刷写），并立即发布 SSE 事件。 */
  async appendTerminalOutput(
    sessionId: string,
    payload: { terminalId: string; seq: number; chunks: string[]; droppedBytes?: number },
  ): Promise<void> {
    return this.withTerminalLock(sessionId, payload.terminalId, async () => {
      await this.ensureTerminal(sessionId, payload.terminalId);
      const chunks = decodeChunks(payload.chunks);
      const bytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      const pending = this.pendingFor(sessionId, payload.terminalId);
      pending.chunks.push(...chunks);
      pending.bytes += bytes;

      if (bytes > 0 || payload.droppedBytes) {
        const update: Record<string, unknown> = {
          ...(payload.seq > 0 ? { $max: { seq: payload.seq } } : {}),
          ...(bytes > 0 ? { $inc: { outputBytes: bytes } } : {}),
        };
        if (Object.keys(update).length > 0) {
          await SessionTerminal.updateOne(
            { sessionId, terminalId: payload.terminalId },
            update,
          );
        }
      }

      await this.publishTerminal(sessionId, {
        type: 'output',
        terminalId: payload.terminalId,
        seq: payload.seq,
        chunks: payload.chunks,
        ...(payload.droppedBytes && payload.droppedBytes > 0 ? { droppedBytes: payload.droppedBytes } : {}),
      });

      const elapsed = Date.now() - pending.lastFlushAt;
      if (pending.bytes >= TERMINAL_FLUSH_BYTES || elapsed >= TERMINAL_FLUSH_INTERVAL_MS) {
        await this.flushTerminalOutputLocked(sessionId, payload.terminalId);
        return;
      }
      if (!pending.timer) {
        pending.timer = setTimeout(() => {
          pending.timer = null;
          // 定时器重新进入同一 per-key 串行链，不能直接读改写。
          void this.flushTerminalOutput(sessionId, payload.terminalId).catch(() => undefined);
        }, TERMINAL_FLUSH_INTERVAL_MS - elapsed);
        pending.timer.unref?.();
      }
    });
  }

  /** 把缓冲增量并入快照（尾部窗口截断）。状态事件/退出时立即调用。 */
  async flushTerminalOutput(sessionId: string, terminalId: string): Promise<void> {
    return this.withTerminalLock(sessionId, terminalId, () =>
      this.flushTerminalOutputLocked(sessionId, terminalId),
    );
  }

  private async flushTerminalOutputLocked(sessionId: string, terminalId: string): Promise<void> {
    const key = terminalKey(sessionId, terminalId);
    const pending = this.terminalPending.get(key);
    if (!pending) return;
    if (pending.timer) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
    if (pending.chunks.length === 0) {
      pending.bytes = 0;
      pending.lastFlushAt = Date.now();
      return;
    }
    const appended = Buffer.concat(pending.chunks);
    pending.chunks = [];
    pending.bytes = 0;
    pending.lastFlushAt = Date.now();

    const doc = await SessionTerminal.findOne({ sessionId, terminalId }).lean();
    if (!doc) return;
    const existing = doc.outputSnapshot ? Buffer.from(doc.outputSnapshot, 'base64') : Buffer.alloc(0);
    const { snapshot, truncated } = truncateTerminalOutput(Buffer.concat([existing, appended]));
    await SessionTerminal.updateOne(
      { sessionId, terminalId },
      { $set: { outputSnapshot: snapshot, outputTruncated: truncated } },
    );
    await this.publishTerminalUpdate(sessionId, terminalId);
  }

  async markTerminalCancelPending(sessionId: string, terminalId: string): Promise<boolean> {
    return this.withTerminalLock(sessionId, terminalId, async () => {
      await this.ensureTerminal(sessionId, terminalId);
      const doc = await SessionTerminal.findOneAndUpdate(
        { sessionId, terminalId, cancelState: { $ne: 'accepted' } },
        { $set: { cancelState: 'pending' } },
        { new: true },
      ).lean();
      if (!doc) return false;
      await this.publishTerminalUpdate(sessionId, terminalId);
      return true;
    });
  }

  async finishTerminalCancel(
    sessionId: string,
    terminalId: string,
    success: boolean,
    errorCode?: string,
    message?: string,
  ): Promise<Record<string, unknown> | null> {
    return this.withTerminalLock(sessionId, terminalId, async () => {
      // CAS：仅 pending → accepted/failed，防止迟到回执回退终态。
      const doc = await SessionTerminal.findOneAndUpdate(
        { sessionId, terminalId, cancelState: 'pending' },
        { $set: { cancelState: success ? 'accepted' : 'failed' } },
        { new: true },
      ).lean();
      const current = doc ?? await SessionTerminal.findOne({ sessionId, terminalId }).lean();
      if (!current) return null;
      await this.publishTerminalUpdate(sessionId, terminalId);
      await this.publishTerminal(sessionId, {
        type: 'cancel-result',
        terminalId,
        success,
        ...(errorCode ? { errorCode } : {}),
        ...(message ? { message: message.slice(0, 200) } : {}),
      });
      return current as unknown as Record<string, unknown>;
    });
  }

  async linkTerminalToolCall(sessionId: string, terminalId: string, toolCallId: string): Promise<void> {
    return this.withTerminalLock(sessionId, terminalId, async () => {
      await SessionTerminal.updateOne(
        { sessionId, terminalId, $or: [{ toolCallId: null }, { toolCallId: { $exists: false } }] },
        { $set: { toolCallId } },
      );
    });
  }

  async findToolCallIdForTerminal(sessionId: string, terminalId: string): Promise<string | null> {
    const messages = await AcpMessage.find({ sessionId, type: 'tool_call' })
      .sort({ createdAt: 1 })
      .lean();
    const match = messages.find((message) => containsTerminalReference(message.content, terminalId));
    if (!match) return null;
    const content = match.content as Record<string, unknown> | null;
    const toolCallId = content?.toolCallId;
    return typeof toolCallId === 'string' && toolCallId.length > 0 ? toolCallId : null;
  }
}

function containsTerminalReference(value: unknown, terminalId: string): boolean {
  if (Array.isArray(value)) return value.some((item) => containsTerminalReference(item, terminalId));
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (record.type === 'terminal' && record.terminalId === terminalId) return true;
  return Object.values(record).some((item) => containsTerminalReference(item, terminalId));
}

export const acpPersistenceService = new AcpPersistenceService();