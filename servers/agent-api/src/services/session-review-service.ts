import mongoose from 'mongoose';
import { SessionReview } from '../models/session-review.js';
import { sessionSSEService } from './session-sse.js';
import { userOwnedFilter } from './workspace-context.js';
import { logger } from '../observability/logger.js';
import { notificationEventPublisher } from './notification/event-publisher.js';
import { resolveSessionScope } from './notification/session-scope.js';
import {
  ReviewValidationError,
  validateReviewSubmission,
} from './session-review-validation.js';

const log = logger.child({ component: 'session-review-service' });

/** Review MCP 长等待上限（契约 §2.12.1 / 裁决 9；env 可调，与 controller-api / agent-gear 同常量同默认） */
export const MCP_REVIEW_TIMEOUT_DEFAULT_MS = 1_800_000;

export function getMcpReviewTimeoutMs(): number {
  const raw = process.env.MCP_REVIEW_TIMEOUT_MS;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : MCP_REVIEW_TIMEOUT_DEFAULT_MS;
}

export interface SessionReviewFileInput {
  path: string;
  absPath: string;
}

export interface SessionReviewSubmitInput {
  /** 校验前不假定为对象（GraphQL JSON! 仍可能传入数组/字符串/畸形结构） */
  fileReviews: unknown;
  comment?: string | null;
  status: 'approve' | 'reject' | 'comment';
}

export type ReviewCancelReason =
  | 'timeout'
  | 'session_closed'
  | 'user_cancelled'
  | 'generation_cancelled';

/** 取消来源（结构化日志 review.cancel.source，供监控区分链路）。 */
export type ReviewCancelSource =
  | 'timer'
  | 'sweeper'
  | 'session'
  | 'generation'
  | 'mcp'
  | 'user';

export type ReviewWaitResult =
  | { kind: 'resolved'; review: Record<string, unknown> }
  | { kind: 'cancelled'; reason: ReviewCancelReason };

const ACTION_TO_STATUS: Record<SessionReviewSubmitInput['status'], string> = {
  approve: 'APPROVED',
  reject: 'REJECTED',
  comment: 'COMMENTED',
};

interface Waiter {
  resolve: (result: ReviewWaitResult) => void;
  timer: NodeJS.Timeout;
}

/**
 * SessionReview 领域服务：状态机 + 等待器 + 自动取消。
 *
 * **单实例前提**：等待器为进程内 `Map`（与 `KeyedMutex` / 工作流中断重试调度器同前提），
 * 多副本部署会导致超时取消与唤醒只发生在单个进程；当前 agent-api 为单实例部署。
 */
export class SessionReviewService {
  private waiters = new Map<string, Waiter>();

  private mapReview(doc: Record<string, unknown>): Record<string, unknown> {
    const id = String(doc._id);
    return {
      id,
      sessionId: String(doc.sessionId),
      files: ((doc.files ?? []) as Array<{ path: string }>).map((file) => file.path),
      // 背景为纯文本，未提供/纯空白统一为 null（不改写原文、不截断）
      summary:
        typeof doc.summary === 'string' && doc.summary.trim() !== '' ? doc.summary : null,
      status: doc.status,
      fileReviews: doc.fileReviews ?? null,
      comment: doc.comment ?? null,
      cancelReason: doc.cancelReason ?? null,
      createdAt: (doc.createdAt instanceof Date ? doc.createdAt.toISOString() : String(doc.createdAt ?? '')) ,
      resolvedAt: doc.resolvedAt instanceof Date ? doc.resolvedAt.toISOString() : doc.resolvedAt ? String(doc.resolvedAt) : null,
    };
  }

  private notify(userId: string, type: 'session_review_requested' | 'session_review_updated', review: Record<string, unknown>): void {
    try {
      sessionSSEService.pushToUser(userId, { type, data: { review } });
    } catch (err) {
      log.warn({ err, type, reviewId: review.id }, 'push review SSE failed');
    }
  }

  /** MCP review 工具创建 Review（PENDING + session_review_requested SSE） */
  async createForMcp(input: {
    userId: string;
    tenantId?: string | null;
    sessionId: string;
    controllerId: string;
    files: SessionReviewFileInput[];
    summary?: string | null;
  }): Promise<Record<string, unknown>> {
    const doc = await SessionReview.create({
      userId: input.userId,
      ...(input.tenantId ? { tenantId: input.tenantId } : {}),
      sessionId: input.sessionId,
      controllerId: input.controllerId,
      files: input.files,
      summary: input.summary ?? undefined,
      status: 'PENDING',
      createdAt: new Date(),
    });
    const mapped = this.mapReview(doc.toObject() as Record<string, unknown>);
    this.notify(input.userId, 'session_review_requested', mapped);

    try {
      const scope = await resolveSessionScope(input.sessionId);
      await notificationEventPublisher.enqueueReviewRequested(
        {
          _id: (doc as unknown as { _id: unknown })._id,
          sessionId: doc.sessionId,
          userId: input.userId,
          files: doc.files,
        },
        {
          tenantId: input.tenantId ?? scope.tenantId,
          workspaceId: scope.workspaceId,
          sessionTitle: scope.title,
        },
      );
    } catch (err) {
      // 旁路不变量：通知入站异常不影响 Review 返回
      log.error({ err, reviewId: String(mapped.id) }, 'enqueue review notification failed');
    }
    return mapped;
  }

  /**
   * Review 列表：PENDING 在前、终态按 resolvedAt 倒序。
   *
   * 读口径（契约 §3.2）：`status` 单值或 `statuses` 集合（空数组等价无过滤，`$in` 命中
   * `{userId,status,createdAt}` 索引）；按非空 `statuses` 过滤时上限 50，其余维持 20。
   * `status`/`statuses` 互斥校验在 resolver 层（service 保持纯查询口径）。
   *
   * 归属（契约 §3.5 / PRD §4.2）：`userId` 为主键 + 当前租户为辅（`userOwnedFilter`），
   * 不放宽为同租户/同工作区成员互见（跨用户读/写均为越权）。
   *
   * 已知限制（终态 Top N）：候选窗口按 `createdAt` 倒序取 `limit*2` 后再内存按 `resolvedAt`
   * 排序；当用户终态 Review 超过窗口（100 条）时，较早创建但较晚 resolve 的条目可能落在
   * 窗口外，无法严格保证 `resolvedAt` Top50。当前单用户终态量级远小于窗口，暂不引入
   * `{userId,status,resolvedAt}` 索引/分段查询；若未来量级增长需改为 DB 按 `resolvedAt` 分段。
   */
  async listByUser(
    userId: string,
    options: {
      status?: string | null;
      statuses?: string[] | null;
      sessionId?: string | null;
      limit?: number;
    } = {},
  ): Promise<Array<Record<string, unknown>>> {
    const filter: Record<string, unknown> = { ...userOwnedFilter(userId) };
    const statuses = Array.isArray(options.statuses) ? options.statuses : [];
    const hasStatusesFilter = statuses.length > 0;
    if (options.status) {
      filter.status = options.status;
    } else if (hasStatusesFilter) {
      filter.status = { $in: statuses };
    }
    if (options.sessionId && mongoose.isValidObjectId(options.sessionId)) {
      filter.sessionId = new mongoose.Types.ObjectId(options.sessionId);
    }
    const cap = hasStatusesFilter ? 50 : 20;
    const limit = Math.min(Math.max(options.limit ?? cap, 1), cap);
    const docs = await SessionReview.find(filter)
      .sort({ createdAt: -1 })
      .limit(limit * 2)
      .lean();
    const mapped = docs.map((doc) => this.mapReview(doc as unknown as Record<string, unknown>));
    // PENDING 在前（创建序倒序），终态按 resolvedAt 倒序（裁决：PENDING 优先、终态 resolvedAt 倒序），收敛到上限
    const pending = mapped
      .filter((item) => item.status === 'PENDING')
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const resolved = mapped
      .filter((item) => item.status !== 'PENDING')
      .sort((a, b) => String(b.resolvedAt ?? '').localeCompare(String(a.resolvedAt ?? '')));
    return [...pending, ...resolved].slice(0, limit);
  }

  async findById(userId: string, id: string): Promise<Record<string, unknown> | null> {
    if (!mongoose.isValidObjectId(id)) return null;
    const doc = await SessionReview.findOne({
      _id: id,
      ...userOwnedFilter(userId),
    }).lean();
    return doc ? this.mapReview(doc as unknown as Record<string, unknown>) : null;
  }

  /**
   * 提交评审结论：先按归属 + PENDING 读取声明的文件，再做载荷校验，最后 CAS
   * PENDING→终态（防重复提交 / 与取消竞争），唤醒等待器并推 `session_review_updated`。
   *
   * 归属/终态未命中直接抛既有文案（无扩展码，不泄露存在性，也不暴露载荷差异）；
   * 载荷非法抛 `ReviewValidationError`（`BAD_USER_INPUT`），不写库。
   */
  async submit(userId: string, id: string, input: SessionReviewSubmitInput): Promise<Record<string, unknown>> {
    if (!mongoose.isValidObjectId(id)) {
      throw new Error('Review not found or already resolved');
    }
    const pending = await SessionReview.findOne({
      _id: id,
      status: 'PENDING',
      ...userOwnedFilter(userId),
    })
      .select('files')
      .lean();
    if (!pending) {
      throw new Error('Review not found or already resolved');
    }

    const allowedFiles = ((pending as { files?: Array<{ path?: string }> }).files ?? [])
      .map((file) => String(file.path ?? ''))
      .filter((filePath) => filePath.length > 0);
    const validated = validateReviewSubmission({
      fileReviews: input.fileReviews,
      comment: input.comment ?? null,
      allowedFiles,
    });
    if (!validated.ok) {
      log.warn({ reviewId: id, reason: validated.code }, 'review.submit.rejected');
      throw new ReviewValidationError(validated.message);
    }

    const doc = await SessionReview.findOneAndUpdate(
      {
        _id: id,
        status: 'PENDING',
        ...userOwnedFilter(userId),
      },
      {
        $set: {
          status: ACTION_TO_STATUS[input.status] ?? 'COMMENTED',
          fileReviews: validated.value.fileReviews,
          comment: validated.value.comment ?? undefined,
          resolvedAt: new Date(),
        },
      },
      { new: true },
    ).lean();
    if (!doc) {
      throw new Error('Review not found or already resolved');
    }
    const mapped = this.mapReview(doc as unknown as Record<string, unknown>);
    this.wakeWaiter(String(doc._id), { kind: 'resolved', review: mapped });
    this.notify(String(doc.userId), 'session_review_updated', mapped);
    return mapped;
  }

  /**
   * 终态迁移唯一出口：逐条 CAS `PENDING → CANCELLED(cancelReason)`。
   * 只有 CAS 命中才推送 SSE / 唤醒等待方；未命中（已被提交/取消）返回 `null`。
   * 用户主动取消传 `userId` 复用同一归属 CAS（workspace 上下文下自动补 tenantId）。
   */
  async cancelPendingReview(
    reviewId: string,
    reason: ReviewCancelReason,
    options: { sessionId?: string; userId?: string; source?: ReviewCancelSource } = {},
  ): Promise<Record<string, unknown> | null> {
    if (!mongoose.isValidObjectId(reviewId)) return null;
    const filter: Record<string, unknown> = { _id: reviewId, status: 'PENDING' };
    if (options.sessionId) filter.sessionId = options.sessionId;
    if (options.userId) Object.assign(filter, userOwnedFilter(options.userId));
    const doc = await SessionReview.findOneAndUpdate(
      filter,
      { $set: { status: 'CANCELLED', cancelReason: reason, resolvedAt: new Date() } },
      { new: true },
    ).lean();
    if (!doc) return null;

    const mapped = this.mapReview(doc as unknown as Record<string, unknown>);
    log.info({ reviewId, source: options.source ?? 'session', reason }, 'review.cancel');
    this.notify(String(doc.userId), 'session_review_updated', mapped);
    this.wakeWaiter(reviewId, { kind: 'cancelled', reason });
    return mapped;
  }

  /**
   * 用户主动取消：与提交共享同一 `PENDING + 归属` CAS。
   * CAS 未命中（终态/不存在/非法 id/他人/跨租户）统一文案；成功方负责唤醒等待器与推送 SSE。
   */
  async cancel(userId: string, id: string): Promise<Record<string, unknown>> {
    if (!mongoose.isValidObjectId(id)) {
      throw new Error('Review not found or already resolved');
    }
    const mapped = await this.cancelPendingReview(id, 'user_cancelled', {
      userId,
      source: 'user',
    });
    if (!mapped) {
      log.debug({ reviewId: id }, 'session-review-cancel-cas-miss');
      throw new Error('Review not found or already resolved');
    }
    log.info(
      { reviewId: id, sessionId: String(mapped.sessionId), reason: 'user_cancelled' },
      'session-review-cancelled',
    );
    return mapped;
  }

  /** 会话关闭/结束收敛：候选仅取 `_id`，逐条 CAS，返回实际迁移条数。 */
  async cancelBySession(sessionId: string, reason: ReviewCancelReason = 'session_closed'): Promise<number> {
    if (!mongoose.isValidObjectId(sessionId)) return 0;
    const pending = await SessionReview.find({ sessionId, status: 'PENDING' })
      .select('_id')
      .lean();
    const source: ReviewCancelSource = reason === 'generation_cancelled' ? 'generation' : 'session';
    let cancelled = 0;
    for (const doc of pending as Array<{ _id: unknown }>) {
      const mapped = await this.cancelPendingReview(String(doc._id), reason, { source });
      if (mapped) cancelled += 1;
    }
    return cancelled;
  }

  /**
   * 后台兜底扫描：收敛 `status=PENDING && createdAt < cutoff` 的过期评审。
   * 单轮仅取 `_id`（跨用户全量，不返回内容），逐条复用 `cancelPendingReview` 保证幂等推送。
   */
  async sweepExpiredReviews(input: {
    cutoff: Date;
    limit: number;
  }): Promise<{ scanned: number; cancelled: number }> {
    const pending = await SessionReview.find({
      status: 'PENDING',
      createdAt: { $lt: input.cutoff },
    })
      .sort({ createdAt: 1 })
      .limit(input.limit)
      .select('_id')
      .lean();
    let cancelled = 0;
    for (const doc of pending as Array<{ _id: unknown }>) {
      const mapped = await this.cancelPendingReview(String(doc._id), 'timeout', {
        source: 'sweeper',
      });
      if (mapped) cancelled += 1;
    }
    return { scanned: pending.length, cancelled };
  }

  /**
   * 等待 Review 终态（MCP review 工具同步等待；超时上限 30min）。
   * 超时自行 CAS PENDING→CANCELLED(timeout) 并按 cancelled 唤醒。
   */
  waitForResolution(reviewId: string, timeoutMs?: number): Promise<ReviewWaitResult> {
    const existing = this.waiters.get(reviewId);
    if (existing) {
      // 同一 Review 的并发等待合并（以先注册的等待器为准）
      return new Promise<ReviewWaitResult>((resolve) => {
        const prev = existing.resolve;
        existing.resolve = (result) => {
          prev(result);
          resolve(result);
        };
      });
    }
    return new Promise<ReviewWaitResult>((resolve) => {
      const timer = setTimeout(() => {
        void this.timeoutReview(reviewId);
      }, timeoutMs ?? getMcpReviewTimeoutMs());
      timer.unref?.();
      this.waiters.set(reviewId, { resolve, timer });
    });
  }

  /** 供入口/中断链路在已注册等待器后按终态唤醒（不另建等待表）。 */
  settleRegisteredWaiter(reviewId: string, result: ReviewWaitResult): void {
    this.wakeWaiter(reviewId, result);
  }

  private async timeoutReview(reviewId: string): Promise<void> {
    try {
      const mapped = await this.cancelPendingReview(reviewId, 'timeout', { source: 'timer' });
      if (mapped) return;

      // CAS 未命中：可能已被用户取消 / 提交 / 会话关闭抢先写入终态。
      // 必须回读真实终态并按真实原因/结论唤醒，避免把等待器错误解析为 timeout。
      const current = await SessionReview.findById(reviewId).lean();
      if (current) {
        log.warn({ reviewId, status: current.status }, 'session-review-terminal-cas-miss');
        const currentMapped = this.mapReview(current as unknown as Record<string, unknown>);
        if (current.status === 'CANCELLED') {
          const reason = (current.cancelReason as ReviewCancelReason | null | undefined) ?? 'timeout';
          this.wakeWaiter(reviewId, { kind: 'cancelled', reason });
        } else if (current.status !== 'PENDING') {
          this.wakeWaiter(reviewId, { kind: 'resolved', review: currentMapped });
        } else {
          this.wakeWaiter(reviewId, { kind: 'cancelled', reason: 'timeout' });
        }
      }
    } catch (err) {
      log.warn({ err, reviewId }, 'review timeout CAS failed');
    } finally {
      // DB 瞬时异常时也不让本地 waiter 悬挂（CAS 命中时已由 cancelPendingReview 唤醒，此处为幂等兜底）
      this.settleRegisteredWaiter(reviewId, { kind: 'cancelled', reason: 'timeout' });
    }
  }

  private wakeWaiter(reviewId: string, result: ReviewWaitResult): void {
    const waiter = this.waiters.get(reviewId);
    if (!waiter) return;
    this.waiters.delete(reviewId);
    clearTimeout(waiter.timer);
    waiter.resolve(result);
  }

  /** 测试辅助：清空等待器 */
  clearWaiters(): void {
    for (const [, waiter] of this.waiters) {
      clearTimeout(waiter.timer);
    }
    this.waiters.clear();
  }
}

export const sessionReviewService = new SessionReviewService();
