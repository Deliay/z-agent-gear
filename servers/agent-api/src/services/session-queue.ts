import mongoose from 'mongoose';
import { GraphQLError } from 'graphql';
import { SessionQueuedPrompt } from '../models/session-queued-prompt.js';
import { Session } from '../models/session.js';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';
import { actorFilter } from './workspace-context.js';
import { KeyedMutex } from './keyed-mutex.js';
import {
  combinePromptParts,
  isEffectivePromptPart,
  mergedPromptContent,
  type MessageAttachmentInput,
  type PromptPartInput,
} from './prompt-content.js';
import { sessionService } from './session.js';
import { assertSessionChatWritable } from './session-write-guard.js';
import { isBotSessionOwnedBy } from './bot/session-store-context.js';

const logger = rootLogger.child({ component: 'session-queue' });

/** 单会话 PENDING 上限（STEER 与 QUEUE 合计） */
export const QUEUE_MAX_PENDING = 20;
/** 派发终态错误文案入库/推送截断上限 */
export const QUEUE_ERROR_MAX_LENGTH = 500;
/** Redis 队列事件频道（agent-api → agent-api SSE 回环） */
export const SESSION_QUEUE_CHANNEL = 'session:queue';

export const QUEUE_ERROR_MESSAGES = {
  emptyPrompt: 'empty prompt',
  partsTooLarge: 'prompt parts too large',
  steerViaSteerSession: 'use steerSession for steering',
  provideContentOrId: 'provide either content or queuedPromptId',
  queueFull: 'queue is full',
  notFound: 'queued prompt not found or already dispatched',
  sessionNotFound: 'Session not found',
} as const;

export type QueuedPromptErrorCode = 'BAD_USER_INPUT' | 'QUEUE_FULL' | 'QUEUED_PROMPT_NOT_FOUND';

export interface QueuedPromptRecord {
  _id?: unknown;
  id?: unknown;
  sessionId?: unknown;
  content?: unknown;
  parts?: unknown;
  mode?: unknown;
  status?: unknown;
  attempts?: unknown;
  error?: unknown;
  createdAt?: Date | string;
  updatedAt?: Date | string;
}

export interface QueuedPromptContentInput {
  content?: unknown;
  parts?: PromptPartInput[];
  attachments?: MessageAttachmentInput[];
}

function badUserInput(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
}

export function queuedPromptNotFound(): GraphQLError {
  return new GraphQLError(QUEUE_ERROR_MESSAGES.notFound, {
    extensions: { code: 'QUEUED_PROMPT_NOT_FOUND' },
  });
}

function normalizeParts(raw: unknown): PromptPartInput[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((part): part is Record<string, unknown> => Boolean(part) && typeof part === 'object')
    .map((part) => {
      const normalized: Record<string, unknown> = { ...part };
      normalized.type = typeof part.type === 'string' && part.type ? part.type : 'text';
      return normalized as unknown as PromptPartInput;
    });
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return new Date(0).toISOString();
}

/**
 * QueuedPrompt 输出归一化（服务层投影，非类型级 resolver——规避 `resolvers/index.ts` 登记陷阱）。
 *
 * `summary=true` 为摘要投影：非文本块的 `data` 恒为 null，保留元数据（防 Redis/SSE 载荷放大）；
 * `summary=false` 为全量形态（单条查询 / Mutation 返回值 / 派发直读）。
 */
export function mapQueuedPrompt(
  doc: QueuedPromptRecord,
  opts: { summary: boolean },
): Record<string, unknown> {
  const parts = normalizeParts(doc.parts).map((part) => {
    if (!opts.summary || part.type === 'text') return part;
    return { ...part, data: null };
  });
  const content = typeof doc.content === 'string' ? doc.content : '';
  return {
    id: String(doc._id ?? doc.id ?? ''),
    sessionId: String(doc.sessionId ?? ''),
    content,
    parts,
    mode: doc.mode === 'STEER' ? 'STEER' : 'QUEUE',
    status: doc.status === 'DISPATCHING' ? 'DISPATCHING' : doc.status === 'CANCELLED' ? 'CANCELLED' : 'PENDING',
    error: typeof doc.error === 'string' && doc.error ? doc.error : null,
    createdAt: iso(doc.createdAt),
    updatedAt: iso(doc.updatedAt ?? doc.createdAt),
  };
}

/**
 * 解析待发内容（入队/纠偏新建口径）：
 * - parts/attachments **非空**时走共享片段归一化（过滤无效、12MB 上限、合并文本），与
 *   `sendSessionMessage`「parts 非空才优先」逐字同口径；显式空数组 `parts: []` 等价未提供，
 *   走纯文本路径（不触发 `empty prompt`）；
 * - 纯文本：`content.trim()` 非空，否则 `BAD_USER_INPUT('empty prompt')`。
 */
export function resolveQueuedContent(input: QueuedPromptContentInput): {
  content: string;
  parts: PromptPartInput[];
} {
  if ((input.parts?.length ?? 0) > 0 || (input.attachments?.length ?? 0) > 0) {
    const kept = combinePromptParts(input.parts, input.attachments);
    return { content: mergedPromptContent(kept), parts: kept };
  }
  const trimmed = typeof input.content === 'string' ? input.content.trim() : '';
  if (!trimmed) throw badUserInput(QUEUE_ERROR_MESSAGES.emptyPrompt);
  return { content: trimmed, parts: [] };
}

/**
 * 待发队列服务（唯一写方 agent-api）：CRUD / 校验 / 摘要投影 / 事件发布。
 *
 * 同会话写操作在进程内 per-session 串行段（`KeyedMutex`，单实例部署约束同 `keyed-mutex.ts`），
 * 保证「先落库后发布」与上限计数、落库序 = `createdAt` 序 = 消费序。
 * 派发、滞留复查与 Steering 编排分别由 `session-queue-dispatcher` / `session-queue-steering`
 * 承担，并复用同一串行段（`runExclusive`）。
 */
export class SessionQueueService {
  private readonly mutex = new KeyedMutex();

  /** 同会话串行段（队列写、派发、滞留复查、Steering 共用；非可重入） */
  runExclusive<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    return this.mutex.runExclusive(sessionId, task);
  }

  /** 归属校验（`Session not found` 不泄露存在性）；Bot 会话强制个人归属；返回原始会话文档 */
  async assertOwnedSession(sessionId: string, userId: string): Promise<Record<string, unknown>> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session, userId)) {
      throw new GraphQLError(QUEUE_ERROR_MESSAGES.sessionNotFound);
    }
    return session as Record<string, unknown>;
  }

  /** 写入口统一只读判定（只读六场景 → 逐字 `session is ended`，与 sendSessionMessage 同源） */
  private async assertWritable(sessionId: string, userId: string): Promise<void> {
    await this.assertOwnedSession(sessionId, userId);
    await assertSessionChatWritable(sessionId, userId);
  }

  /** 入队（mode 仅 QUEUE；STEER 走 steerSession 语义化入口） */
  async enqueue(
    sessionId: string,
    userId: string,
    input: QueuedPromptContentInput & { mode?: string | null },
  ): Promise<Record<string, unknown>> {
    if (input.mode === 'STEER') {
      throw badUserInput(QUEUE_ERROR_MESSAGES.steerViaSteerSession);
    }
    await this.assertWritable(sessionId, userId);
    const resolved = resolveQueuedContent(input);
    return this.runExclusive(sessionId, () => this.createLocked(sessionId, 'QUEUE', resolved));
  }

  /** 纠偏新建（STEER 项；与 enqueue 共用校验，仅 mode 不同） */
  async createSteer(
    sessionId: string,
    userId: string,
    input: QueuedPromptContentInput,
  ): Promise<Record<string, unknown>> {
    await this.assertWritable(sessionId, userId);
    const resolved = resolveQueuedContent(input);
    return this.runExclusive(sessionId, () => this.createLocked(sessionId, 'STEER', resolved));
  }

  private async createLocked(
    sessionId: string,
    mode: 'QUEUE' | 'STEER',
    resolved: { content: string; parts: PromptPartInput[] },
  ): Promise<Record<string, unknown>> {
    const pending = await SessionQueuedPrompt.countDocuments({ sessionId, status: 'PENDING' });
    if (pending >= QUEUE_MAX_PENDING) {
      throw new GraphQLError(QUEUE_ERROR_MESSAGES.queueFull, {
        extensions: { code: 'QUEUE_FULL' },
      });
    }
    const doc = await SessionQueuedPrompt.create({
      sessionId,
      mode,
      status: 'PENDING',
      content: resolved.content,
      parts: resolved.parts,
      attempts: 0,
      error: null,
    });
    await this.publishChanged(sessionId);
    const plain = typeof doc.toObject === 'function' ? doc.toObject() : doc;
    logger.info(
      { event: 'session-queue-enqueued', sessionId, queuedPromptId: String((plain as QueuedPromptRecord)._id ?? ''), mode },
      'queued prompt enqueued',
    );
    return mapQueuedPrompt(plain as QueuedPromptRecord, { summary: false });
  }

  /**
   * 编辑排队项（仅 PENDING）。`parts` 三态语义：
   * - 缺省（undefined/null）：保留非文本片段原序，仅以 content 重建文本片段（原位替换/置首）；
   * - 显式 `[]`：特例走纯文本口径（content.trim() 非空、落库 parts=[]）；
   * - 显式非空：全量替换 + 归一化 + 重算 content（12MB 同源校验）。
   */
  async update(
    sessionId: string,
    userId: string,
    queuedPromptId: string,
    input: { content?: unknown; parts?: PromptPartInput[] },
  ): Promise<Record<string, unknown>> {
    await this.assertWritable(sessionId, userId);
    if (!mongoose.isValidObjectId(queuedPromptId)) throw queuedPromptNotFound();
    return this.runExclusive(sessionId, async () => {
      const doc = await SessionQueuedPrompt.findOne({
        _id: queuedPromptId,
        sessionId,
        status: 'PENDING',
      });
      if (!doc) throw queuedPromptNotFound();

      const content = typeof input.content === 'string' ? input.content : '';
      const trimmed = content.trim();
      let nextParts: PromptPartInput[];
      let nextContent: string;

      if (input.parts === undefined || input.parts === null) {
        const existing = normalizeParts(doc.get('parts'));
        const rebuilt: PromptPartInput[] = [];
        let inserted = false;
        for (const part of existing) {
          if (part.type !== 'text') {
            rebuilt.push(part);
            continue;
          }
          if (!inserted && trimmed) {
            rebuilt.push({ type: 'text', text: trimmed });
            inserted = true;
          }
        }
        if (!inserted && trimmed) rebuilt.unshift({ type: 'text', text: trimmed });
        if (!trimmed && !rebuilt.some((part) => isEffectivePromptPart(part))) {
          throw badUserInput(QUEUE_ERROR_MESSAGES.emptyPrompt);
        }
        nextParts = rebuilt;
        nextContent = mergedPromptContent(rebuilt);
      } else if (input.parts.length === 0) {
        // D15：parts=[] 特例——不走片段归一化重算（全空会抛 empty prompt），按纯文本口径落库
        if (!trimmed) throw badUserInput(QUEUE_ERROR_MESSAGES.emptyPrompt);
        nextParts = [];
        nextContent = trimmed;
      } else {
        const kept = combinePromptParts(input.parts, undefined);
        nextParts = kept;
        nextContent = mergedPromptContent(kept);
      }

      doc.set({ parts: nextParts, content: nextContent });
      await doc.save();
      await this.publishChanged(sessionId);
      const plain = typeof doc.toObject === 'function' ? doc.toObject() : doc;
      return mapQueuedPrompt(plain as QueuedPromptRecord, { summary: false });
    });
  }

  /** 删除（PENDING → CANCELLED 软取消，留存审计）；重复删除报 NOT_FOUND */
  async remove(sessionId: string, userId: string, queuedPromptId: string): Promise<boolean> {
    await this.assertWritable(sessionId, userId);
    if (!mongoose.isValidObjectId(queuedPromptId)) throw queuedPromptNotFound();
    return this.runExclusive(sessionId, async () => {
      const result = await SessionQueuedPrompt.findOneAndUpdate(
        { _id: queuedPromptId, sessionId, status: 'PENDING' },
        { $set: { status: 'CANCELLED' } },
        { new: true },
      );
      if (!result) throw queuedPromptNotFound();
      await this.publishChanged(sessionId);
      logger.info(
        { event: 'session-queue-cancelled', sessionId, queuedPromptId },
        'queued prompt cancelled by user',
      );
      return true;
    });
  }

  /** 提升为 STEER（仅 PENDING；已 STEER 幂等） */
  async promoteToSteer(
    sessionId: string,
    userId: string,
    queuedPromptId: string,
  ): Promise<Record<string, unknown>> {
    await this.assertWritable(sessionId, userId);
    if (!mongoose.isValidObjectId(queuedPromptId)) throw queuedPromptNotFound();
    return this.runExclusive(sessionId, async () => {
      const doc = await SessionQueuedPrompt.findOne({
        _id: queuedPromptId,
        sessionId,
        status: 'PENDING',
      });
      if (!doc) throw queuedPromptNotFound();
      if (doc.get('mode') !== 'STEER') {
        doc.set({ mode: 'STEER' });
        await doc.save();
        await this.publishChanged(sessionId);
      }
      const plain = typeof doc.toObject === 'function' ? doc.toObject() : doc;
      return mapQueuedPrompt(plain as QueuedPromptRecord, { summary: false });
    });
  }

  /** 队列快照（PENDING + DISPATCHING；STEER 优先 + createdAt 升序；摘要投影） */
  async listSnapshot(sessionId: string): Promise<Record<string, unknown>[]> {
    const docs = await SessionQueuedPrompt.find({
      sessionId,
      status: { $in: ['PENDING', 'DISPATCHING'] },
    })
      .sort({ mode: -1, createdAt: 1, _id: 1 })
      .lean();
    return (docs as QueuedPromptRecord[]).map((doc) => mapQueuedPrompt(doc, { summary: true }));
  }

  /** GraphQL `Session.queuedPrompts` 入口（归属随 Session 校验，无需重复） */
  async listForSession(sessionId: string): Promise<Record<string, unknown>[]> {
    if (!mongoose.isValidObjectId(sessionId)) return [];
    return this.listSnapshot(sessionId);
  }

  /** 单条全量查询（编辑态）：归属校验同 sessionMessages；不存在/非归属返回 null */
  async getQueuedPrompt(
    sessionId: string,
    userId: string,
    queuedPromptId: string,
  ): Promise<Record<string, unknown> | null> {
    await this.assertOwnedSession(sessionId, userId);
    if (!mongoose.isValidObjectId(queuedPromptId)) return null;
    const doc = await SessionQueuedPrompt.findOne({ _id: queuedPromptId, sessionId }).lean();
    if (!doc) return null;
    return mapQueuedPrompt(doc as QueuedPromptRecord, { summary: false });
  }

  /** 发布全量快照（摘要投影）到 `session:queue`；先落库后发布由调用方串行段保证 */
  async publishChanged(sessionId: string): Promise<void> {
    const queuedPrompts = await this.listSnapshot(sessionId);
    await publish(SESSION_QUEUE_CHANNEL, { sessionId, event: 'changed', queuedPrompts });
  }

  /** 发布队列错误事件（与 `queue:changed` 成对推送；`session_error` 保持 configId 专用） */
  async publishError(
    sessionId: string,
    error: { queuedPromptId?: string | null; kind: 'dispatch_failed' | 'steer_timeout'; message: string },
  ): Promise<void> {
    await publish(SESSION_QUEUE_CHANNEL, {
      sessionId,
      event: 'error',
      error: {
        queuedPromptId: error.queuedPromptId ?? null,
        kind: error.kind,
        message: error.message.slice(0, QUEUE_ERROR_MAX_LENGTH),
      },
    });
  }
}

export const sessionQueueService = new SessionQueueService();
