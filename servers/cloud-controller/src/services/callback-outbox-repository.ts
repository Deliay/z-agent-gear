import mongoose from 'mongoose';
import {
  CallbackOutbox,
  type CallbackEventType,
  type CallbackTarget,
} from '../models/callback-outbox.js';
import { eventPriority } from './callback-delivery.js';

export interface CallbackOutboxRecord {
  _id: string;
  eventId: string;
  target: CallbackTarget;
  eventType: CallbackEventType;
  hostId: string;
  containerId: string;
  payload: Record<string, unknown>;
  delivered: boolean;
  deliveredAt: Date | null;
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  claimedAt: Date | null;
  claimedBy: string | null;
  failed: boolean;
  createdAt: Date;
}

export interface CallbackOutboxEnqueueInput {
  eventId: string;
  target: CallbackTarget;
  eventType: CallbackEventType;
  hostId: string;
  containerId: string;
  payload: Record<string, unknown>;
  /** 缺省为 createdAt；测试/补投可显式指定。 */
  nextAttemptAt?: Date;
  createdAt?: Date;
}

export interface CallbackOutboxRetryUpdate {
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  failed: boolean;
}

export interface CallbackOutboxStats {
  pendingCount: number;
  oldestPendingCreatedAt: Date | null;
  oldestAgeMs: number;
  deadLetterCount: number;
}

export interface CallbackOutboxRepository {
  /** 入队（eventId 唯一冲突幂等忽略返回 false；其它异常抛出）。 */
  enqueue(input: CallbackOutboxEnqueueInput): Promise<boolean>;
  /** 租约认领（按 createdAt,_id 升序；delivered=false/failed=false/到期/无租约或租约过期）。 */
  claim(limit: number, claimant: string, leaseMs: number, now: Date): Promise<CallbackOutboxRecord[]>;
  /**
   * 顺序屏障：仅约束 `target='agent-api'`，查找同 `(target,hostId)` 下排序早于当前记录的
   * 未投递/未隔离记录（排序键 createdAt → eventPriority → _id）。
   */
  findEarlierPending(
    target: CallbackTarget,
    hostId: string,
    record: CallbackOutboxRecord,
  ): Promise<CallbackOutboxRecord | null>;
  /** CAS：仅 delivered=false 时置 delivered=true 并清理认领/lastError。 */
  markDelivered(eventId: string, now: Date): Promise<boolean>;
  /** CAS：写 attempts/nextAttemptAt/lastError/failed 并清理认领。 */
  markRetry(
    eventId: string,
    update: CallbackOutboxRetryUpdate,
    now: Date,
  ): Promise<boolean>;
  /** 屏障命中释放：清认领并设置对齐后的 nextAttemptAt（可限定本认领者）。 */
  releaseWithAlignment(
    eventId: string,
    nextAttemptAt: Date,
    claimedBy?: string,
  ): Promise<boolean>;
  getStats(now: Date): Promise<CallbackOutboxStats>;
}

function isDuplicateKeyError(err: unknown): boolean {
  return (err as { code?: number } | null)?.code === 11000;
}

function compareRecords(a: CallbackOutboxRecord, b: CallbackOutboxRecord): number {
  const createdDiff = a.createdAt.getTime() - b.createdAt.getTime();
  if (createdDiff !== 0) return createdDiff;
  const priorityDiff = eventPriority(a.eventType) - eventPriority(b.eventType);
  if (priorityDiff !== 0) return priorityDiff;
  if (a._id < b._id) return -1;
  if (a._id > b._id) return 1;
  return 0;
}

function normalizeMongoRecord(doc: Record<string, unknown>): CallbackOutboxRecord {
  return {
    _id: String(doc._id),
    eventId: String(doc.eventId),
    target: doc.target as CallbackTarget,
    eventType: doc.eventType as CallbackEventType,
    hostId: String(doc.hostId),
    containerId: String(doc.containerId),
    payload: (doc.payload as Record<string, unknown>) ?? {},
    delivered: doc.delivered === true,
    deliveredAt: (doc.deliveredAt as Date | null) ?? null,
    attempts: Number(doc.attempts ?? 0),
    nextAttemptAt: (doc.nextAttemptAt as Date) ?? new Date(0),
    lastError: (doc.lastError as string | null) ?? null,
    claimedAt: (doc.claimedAt as Date | null) ?? null,
    claimedBy: (doc.claimedBy as string | null) ?? null,
    failed: doc.failed === true,
    createdAt: (doc.createdAt as Date) ?? new Date(0),
  };
}

export class MongoCallbackOutboxRepository implements CallbackOutboxRepository {
  async enqueue(input: CallbackOutboxEnqueueInput): Promise<boolean> {
    const createdAt = input.createdAt ?? new Date();
    try {
      await CallbackOutbox.create({
        eventId: input.eventId,
        target: input.target,
        eventType: input.eventType,
        hostId: input.hostId,
        containerId: input.containerId,
        payload: input.payload,
        delivered: false,
        deliveredAt: null,
        attempts: 0,
        nextAttemptAt: input.nextAttemptAt ?? createdAt,
        lastError: null,
        claimedAt: null,
        claimedBy: null,
        failed: false,
        createdAt,
      });
      return true;
    } catch (err) {
      if (isDuplicateKeyError(err)) return false;
      throw err;
    }
  }

  async claim(
    limit: number,
    claimant: string,
    leaseMs: number,
    now: Date,
  ): Promise<CallbackOutboxRecord[]> {
    const claimed: CallbackOutboxRecord[] = [];
    const staleBefore = new Date(now.getTime() - leaseMs);
    for (let index = 0; index < limit; index += 1) {
      const doc = (await CallbackOutbox.findOneAndUpdate(
        {
          delivered: false,
          failed: false,
          nextAttemptAt: { $lte: now },
          $or: [{ claimedAt: null }, { claimedAt: { $lte: staleBefore } }],
        },
        { $set: { claimedAt: now, claimedBy: claimant } },
        { sort: { createdAt: 1, _id: 1 }, returnDocument: 'after' },
      ).lean()) as Record<string, unknown> | null;
      if (!doc) break;
      claimed.push(normalizeMongoRecord(doc));
    }
    return claimed;
  }

  async findEarlierPending(
    target: CallbackTarget,
    hostId: string,
    record: CallbackOutboxRecord,
  ): Promise<CallbackOutboxRecord | null> {
    if (target !== 'agent-api') return null;
    const currentId = new mongoose.Types.ObjectId(record._id);
    const priority = eventPriority(record.eventType);
    const sameTimeEarlier: Record<string, unknown>[] = [];
    if (priority === 0) {
      sameTimeEarlier.push({
        createdAt: record.createdAt,
        eventType: 'cloud-host.ready',
        _id: { $lt: currentId },
      });
    } else {
      sameTimeEarlier.push({ createdAt: record.createdAt, eventType: 'cloud-host.ready' });
      sameTimeEarlier.push({
        createdAt: record.createdAt,
        eventType: record.eventType,
        _id: { $lt: currentId },
      });
    }
    const docs = (await CallbackOutbox.find({
      target,
      hostId,
      delivered: false,
      failed: false,
      _id: { $ne: currentId },
      $or: [{ createdAt: { $lt: record.createdAt } }, ...sameTimeEarlier],
    })
      .sort({ createdAt: 1, _id: 1 })
      .limit(20)
      .lean()) as Array<Record<string, unknown>>;
    if (docs.length === 0) return null;
    const records = docs.map(normalizeMongoRecord).sort(compareRecords);
    return records[0] ?? null;
  }

  async markDelivered(eventId: string, now: Date): Promise<boolean> {
    const updated = await CallbackOutbox.findOneAndUpdate(
      { eventId, delivered: false },
      {
        $set: {
          delivered: true,
          deliveredAt: now,
          nextAttemptAt: now,
          lastError: null,
          claimedAt: null,
          claimedBy: null,
        },
      },
      { returnDocument: 'after' },
    ).lean();
    return Boolean(updated);
  }

  async markRetry(
    eventId: string,
    update: CallbackOutboxRetryUpdate,
    _now: Date,
  ): Promise<boolean> {
    const updated = await CallbackOutbox.findOneAndUpdate(
      { eventId, delivered: false, failed: false },
      {
        $set: {
          attempts: update.attempts,
          nextAttemptAt: update.nextAttemptAt,
          lastError: update.lastError,
          failed: update.failed,
          claimedAt: null,
          claimedBy: null,
        },
      },
      { returnDocument: 'after' },
    ).lean();
    return Boolean(updated);
  }

  async releaseWithAlignment(
    eventId: string,
    nextAttemptAt: Date,
    claimedBy?: string,
  ): Promise<boolean> {
    const updated = await CallbackOutbox.findOneAndUpdate(
      {
        eventId,
        delivered: false,
        failed: false,
        ...(claimedBy ? { claimedBy } : {}),
      },
      { $set: { claimedAt: null, claimedBy: null, nextAttemptAt } },
      { returnDocument: 'after' },
    ).lean();
    return Boolean(updated);
  }

  async getStats(now: Date): Promise<CallbackOutboxStats> {
    const [pendingCount, oldest, deadLetterCount] = await Promise.all([
      CallbackOutbox.countDocuments({ delivered: false, failed: false }),
      CallbackOutbox.findOne({ delivered: false, failed: false })
        .sort({ createdAt: 1 })
        .select({ createdAt: 1 })
        .lean() as Promise<{ createdAt?: Date } | null>,
      CallbackOutbox.countDocuments({ failed: true }),
    ]);
    const oldestPendingCreatedAt = oldest?.createdAt ?? null;
    return {
      pendingCount,
      oldestPendingCreatedAt,
      oldestAgeMs: oldestPendingCreatedAt
        ? Math.max(0, now.getTime() - oldestPendingCreatedAt.getTime())
        : 0,
      deadLetterCount,
    };
  }
}

/** 进程内等价仓储（单测 / dispatcher 注入使用）。 */
export class InMemoryCallbackOutboxRepository implements CallbackOutboxRepository {
  private readonly records: CallbackOutboxRecord[] = [];
  private sequence = 0;

  constructor(seed: CallbackOutboxEnqueueInput[] = []) {
    for (const input of seed) {
      const createdAt = input.createdAt ?? new Date();
      this.records.push({
        _id: `mem-${String(++this.sequence).padStart(12, '0')}`,
        eventId: input.eventId,
        target: input.target,
        eventType: input.eventType,
        hostId: input.hostId,
        containerId: input.containerId,
        payload: input.payload,
        delivered: false,
        deliveredAt: null,
        attempts: 0,
        nextAttemptAt: input.nextAttemptAt ?? createdAt,
        lastError: null,
        claimedAt: null,
        claimedBy: null,
        failed: false,
        createdAt,
      });
    }
  }

  all(): CallbackOutboxRecord[] {
    return this.records.map((record) => ({ ...record }));
  }

  async enqueue(input: CallbackOutboxEnqueueInput): Promise<boolean> {
    if (this.records.some((record) => record.eventId === input.eventId)) return false;
    const createdAt = input.createdAt ?? new Date();
    this.records.push({
      _id: `mem-${String(++this.sequence).padStart(12, '0')}`,
      eventId: input.eventId,
      target: input.target,
      eventType: input.eventType,
      hostId: input.hostId,
      containerId: input.containerId,
      payload: input.payload,
      delivered: false,
      deliveredAt: null,
      attempts: 0,
      nextAttemptAt: input.nextAttemptAt ?? createdAt,
      lastError: null,
      claimedAt: null,
      claimedBy: null,
      failed: false,
      createdAt,
    });
    return true;
  }

  async claim(
    limit: number,
    claimant: string,
    leaseMs: number,
    now: Date,
  ): Promise<CallbackOutboxRecord[]> {
    const staleBefore = now.getTime() - leaseMs;
    const eligible = this.records
      .filter(
        (record) =>
          !record.delivered &&
          !record.failed &&
          record.nextAttemptAt.getTime() <= now.getTime() &&
          (record.claimedAt === null || record.claimedAt.getTime() <= staleBefore),
      )
      .sort(compareRecords)
      .slice(0, limit);
    for (const record of eligible) {
      record.claimedAt = now;
      record.claimedBy = claimant;
    }
    return eligible.map((record) => ({ ...record }));
  }

  async findEarlierPending(
    target: CallbackTarget,
    hostId: string,
    record: CallbackOutboxRecord,
  ): Promise<CallbackOutboxRecord | null> {
    if (target !== 'agent-api') return null;
    const earlier = this.records
      .filter(
        (candidate) =>
          candidate.target === target &&
          candidate.hostId === hostId &&
          !candidate.delivered &&
          !candidate.failed &&
          candidate._id !== record._id &&
          compareRecords(candidate, record) < 0,
      )
      .sort(compareRecords);
    return earlier[0] ? { ...earlier[0] } : null;
  }

  async markDelivered(eventId: string, now: Date): Promise<boolean> {
    const record = this.records.find((item) => item.eventId === eventId && !item.delivered);
    if (!record) return false;
    record.delivered = true;
    record.deliveredAt = now;
    record.nextAttemptAt = now;
    record.lastError = null;
    record.claimedAt = null;
    record.claimedBy = null;
    return true;
  }

  async markRetry(
    eventId: string,
    update: CallbackOutboxRetryUpdate,
    _now: Date,
  ): Promise<boolean> {
    const record = this.records.find(
      (item) => item.eventId === eventId && !item.delivered && !item.failed,
    );
    if (!record) return false;
    record.attempts = update.attempts;
    record.nextAttemptAt = update.nextAttemptAt;
    record.lastError = update.lastError;
    record.failed = update.failed;
    record.claimedAt = null;
    record.claimedBy = null;
    return true;
  }

  async releaseWithAlignment(
    eventId: string,
    nextAttemptAt: Date,
    claimedBy?: string,
  ): Promise<boolean> {
    const record = this.records.find(
      (item) =>
        item.eventId === eventId &&
        !item.delivered &&
        !item.failed &&
        (!claimedBy || item.claimedBy === claimedBy),
    );
    if (!record) return false;
    record.claimedAt = null;
    record.claimedBy = null;
    record.nextAttemptAt = nextAttemptAt;
    return true;
  }

  async getStats(now: Date): Promise<CallbackOutboxStats> {
    const pending = this.records.filter((record) => !record.delivered && !record.failed);
    const oldestPendingCreatedAt =
      pending.length > 0
        ? pending.reduce(
            (oldest, record) =>
              record.createdAt.getTime() < oldest.getTime() ? record.createdAt : oldest,
            pending[0]!.createdAt,
          )
        : null;
    return {
      pendingCount: pending.length,
      oldestPendingCreatedAt,
      oldestAgeMs: oldestPendingCreatedAt
        ? Math.max(0, now.getTime() - oldestPendingCreatedAt.getTime())
        : 0,
      deadLetterCount: this.records.filter((record) => record.failed).length,
    };
  }
}
