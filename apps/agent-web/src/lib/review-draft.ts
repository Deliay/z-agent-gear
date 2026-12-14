import type { ReviewComment } from './preview/types';
import { logger } from './logger';

/**
 * 评审草稿本地持久化适配（#757 提案 §4.2 / 实现计划 FE-01）。
 *
 * 与知识库文档草稿（`knowledge-base-draft.ts`）同口径：前缀键、JSON 信封、
 * 300ms 去抖、读取容错、清理时取消在途计时器。仅负责「存储层」；草稿的
 * 内存态与订阅在 `stores/review-draft.ts`。
 *
 * - 键：`zag:review-draft:v1:<reviewId>`（按评审隔离，便于前缀批量清理与过期扫描）
 * - 信封：`{ v: 1, reviewId, fileReviews, summary, activeFile, updatedAt }`
 * - 过期：`updatedAt` 超过 7 天清除
 * - 体积：序列化后 > 256 KiB 不写存储（仅内存态；由调用方一次性提示）
 * - 存储不可用：读取/写入异常降级为「仅内存」，不抛错、不阻塞评审
 */

export const REVIEW_DRAFT_KEY_PREFIX = 'zag:review-draft:v1:';
export const REVIEW_DRAFT_DEBOUNCE_MS = 300;
export const REVIEW_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const REVIEW_DRAFT_MAX_BYTES = 256 * 1024;
export const REVIEW_DRAFT_ENVELOPE_VERSION = 1;

export type ReviewFileReviews = Record<string, ReviewComment[]>;

/** 草稿内容态（不含信封元信息） */
export interface ReviewDraftState {
  fileReviews: ReviewFileReviews;
  summary: string;
  activeFile: string | null;
}

/** 本地存储信封 */
export interface ReviewDraftEnvelope extends ReviewDraftState {
  v: number;
  reviewId: string;
  updatedAt: number;
}

export type ReviewDraftWriteResult = 'ok' | 'unavailable' | 'oversize';

function getStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function reviewDraftKey(reviewId: string): string {
  return `${REVIEW_DRAFT_KEY_PREFIX}${reviewId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validAnchor(anchor: unknown): boolean {
  if (!isRecord(anchor)) return false;
  if (anchor.kind === 'code') {
    return (
      (anchor.filePath === undefined || typeof anchor.filePath === 'string') &&
      typeof anchor.startLine === 'number' &&
      Number.isFinite(anchor.startLine) &&
      typeof anchor.endLine === 'number' &&
      Number.isFinite(anchor.endLine) &&
      anchor.endLine >= anchor.startLine
    );
  }
  if (anchor.kind === 'html') {
    return typeof anchor.selector === 'string' && anchor.selector.trim() !== '';
  }
  if (anchor.kind === 'markdown') {
    return (
      typeof anchor.text === 'string' &&
      typeof anchor.startOffset === 'number' &&
      Number.isFinite(anchor.startOffset) &&
      typeof anchor.endOffset === 'number' &&
      Number.isFinite(anchor.endOffset) &&
      anchor.endOffset >= anchor.startOffset
    );
  }
  return false;
}

function sanitizeComment(value: unknown): ReviewComment | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || value.id === '') return null;
  if (typeof value.body !== 'string' || value.body.trim() === '') return null;
  if (typeof value.createdAt !== 'string') return null;
  if (!validAnchor(value.anchor)) return null;
  return {
    id: value.id,
    anchor: value.anchor as ReviewComment['anchor'],
    body: value.body,
    createdAt: value.createdAt,
  };
}

/**
 * 读取即清洗：非法锚点 / 空正文批注 / 未声明文件键一律丢弃；`activeFile`
 * 不在文件清单内回退首个文件。`files` 为空时返回空草稿。
 */
export function sanitizeReviewDraft(
  value: unknown,
  reviewId: string,
  files: string[],
): ReviewDraftState | null {
  if (!isRecord(value)) return null;
  if (value.v !== REVIEW_DRAFT_ENVELOPE_VERSION) return null;
  if (value.reviewId !== reviewId) return null;
  if (typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)) return null;
  if (typeof value.summary !== 'string') return null;
  if (!isRecord(value.fileReviews)) return null;

  const allowedFiles = new Set(files);
  const fileReviews: ReviewFileReviews = {};
  for (const [file, comments] of Object.entries(value.fileReviews)) {
    if (!allowedFiles.has(file) || !Array.isArray(comments)) continue;
    const sanitized = comments
      .map(sanitizeComment)
      .filter((comment): comment is ReviewComment => comment !== null);
    if (sanitized.length > 0) fileReviews[file] = sanitized;
  }

  const requestedActive = typeof value.activeFile === 'string' ? value.activeFile : null;
  const activeFile =
    requestedActive && allowedFiles.has(requestedActive)
      ? requestedActive
      : files[0] ?? null;

  return { fileReviews, summary: value.summary, activeFile };
}

function readEnvelope(reviewId: string): ReviewDraftEnvelope | null {
  const storage = getStorage();
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(reviewDraftKey(reviewId));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (parsed.v !== REVIEW_DRAFT_ENVELOPE_VERSION) return null;
    if (parsed.reviewId !== reviewId) return null;
    if (typeof parsed.updatedAt !== 'number' || !Number.isFinite(parsed.updatedAt)) return null;
    return parsed as unknown as ReviewDraftEnvelope;
  } catch {
    return null;
  }
}

/**
 * 读取草稿：不存在 / 损坏 / 版本不符 / reviewId 不匹配 / 过期 → `null`。
 * 过期键在读取时顺手移除（避免脏键长期驻留）。
 */
export function readReviewDraft(
  reviewId: string,
  files: string[],
  now: number = Date.now(),
): ReviewDraftState | null {
  const envelope = readEnvelope(reviewId);
  if (!envelope) return null;
  if (now - envelope.updatedAt > REVIEW_DRAFT_TTL_MS) {
    removeReviewDraft(reviewId);
    return null;
  }
  return sanitizeReviewDraft(envelope, reviewId, files);
}

function byteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length;
  return value.length * 2;
}

/** 立即写入草稿（序列化后超 256 KiB 不写存储，返回 `oversize`） */
export function writeReviewDraft(
  reviewId: string,
  state: ReviewDraftState,
  now: number = Date.now(),
): ReviewDraftWriteResult {
  const storage = getStorage();
  if (!storage) return 'unavailable';
  const envelope: ReviewDraftEnvelope = {
    v: REVIEW_DRAFT_ENVELOPE_VERSION,
    reviewId,
    fileReviews: state.fileReviews,
    summary: state.summary,
    activeFile: state.activeFile,
    updatedAt: now,
  };
  let serialized: string;
  try {
    serialized = JSON.stringify(envelope);
  } catch {
    return 'unavailable';
  }
  if (byteLength(serialized) > REVIEW_DRAFT_MAX_BYTES) return 'oversize';
  try {
    storage.setItem(reviewDraftKey(reviewId), serialized);
  } catch {
    return 'unavailable';
  }
  return 'ok';
}

const pendingStates = new Map<string, ReviewDraftState>();
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
let lastWriteResult: ReviewDraftWriteResult = 'ok';
const persistErrorListeners = new Set<ReviewDraftPersistErrorListener>();
/** 同一评审降级提示只发一次（避免每次输入都弹） */
const notifiedPersistErrors = new Set<string>();

export type ReviewDraftPersistErrorListener = (
  result: Exclude<ReviewDraftWriteResult, 'ok'>,
  reviewId: string,
) => void;

/** 订阅「持久化降级」信号（存储不可用 / 体积超限），面板据此一次性提示用户 */
export function subscribeReviewDraftPersistError(listener: ReviewDraftPersistErrorListener): () => void {
  persistErrorListeners.add(listener);
  return () => {
    persistErrorListeners.delete(listener);
  };
}

function emitPersistError(result: Exclude<ReviewDraftWriteResult, 'ok'>, reviewId: string): void {
  if (notifiedPersistErrors.has(reviewId)) return;
  notifiedPersistErrors.add(reviewId);
  // 结构化日志：仅标识/原因，禁止批注正文（PRD §4.3）
  logger.warn({ reviewId, reason: result }, '[review-draft] persist degraded');
  for (const listener of [...persistErrorListeners]) listener(result, reviewId);
}

function cancelTimer(reviewId: string): void {
  const timer = pendingTimers.get(reviewId);
  if (timer !== undefined) {
    clearTimeout(timer);
    pendingTimers.delete(reviewId);
  }
}

/** 最近一次落盘结果（供 store 做「存储不可用/体积超限」一次性提示） */
export function getLastReviewDraftWriteResult(): ReviewDraftWriteResult {
  return lastWriteResult;
}

/** 重置最近一次落盘结果（测试隔离 / 新一轮会话提示） */
export function resetReviewDraftWriteResult(): void {
  lastWriteResult = 'ok';
}

/** 去抖写入（300ms）；同一评审的连续编辑只落最后一次 */
export function scheduleReviewDraft(reviewId: string, state: ReviewDraftState): void {
  pendingStates.set(reviewId, state);
  cancelTimer(reviewId);
  const timer = setTimeout(() => {
    pendingTimers.delete(reviewId);
    const pending = pendingStates.get(reviewId);
    pendingStates.delete(reviewId);
    if (pending) {
      lastWriteResult = writeReviewDraft(reviewId, pending);
      if (lastWriteResult !== 'ok') emitPersistError(lastWriteResult, reviewId);
    }
  }, REVIEW_DRAFT_DEBOUNCE_MS);
  // 测试环境（jsdom）下不阻塞进程退出
  (timer as { unref?: () => void }).unref?.();
  pendingTimers.set(reviewId, timer);
}

/** 立即落盘在途草稿（提交前 / 页面隐藏 / 卸载前） */
export function flushReviewDraft(reviewId: string): void {
  cancelTimer(reviewId);
  const pending = pendingStates.get(reviewId);
  pendingStates.delete(reviewId);
  if (pending) {
    lastWriteResult = writeReviewDraft(reviewId, pending);
    if (lastWriteResult !== 'ok') emitPersistError(lastWriteResult, reviewId);
  }
}

/** 取消在途写入（不删除已落盘内容） */
export function cancelScheduledReviewDraft(reviewId: string): void {
  cancelTimer(reviewId);
  pendingStates.delete(reviewId);
}

/** 删除单条草稿（同时取消在途计时器，避免「清理后被迟到写入复活」） */
export function removeReviewDraft(reviewId: string): void {
  cancelScheduledReviewDraft(reviewId);
  notifiedPersistErrors.delete(reviewId);
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(reviewDraftKey(reviewId));
  } catch {
    // 忽略不可写存储
  }
}

/** 按前缀枚举过期草稿并删除；返回移除数量（损坏键同样清理） */
export function pruneExpiredReviewDrafts(now: number = Date.now()): number {
  const storage = getStorage();
  if (!storage) return 0;
  let removed = 0;
  let keys: string[];
  try {
    keys = Object.keys(storage).filter((key) => key.startsWith(REVIEW_DRAFT_KEY_PREFIX));
  } catch {
    return 0;
  }
  for (const key of keys) {
    let expired = true;
    try {
      const raw = storage.getItem(key);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (
          isRecord(parsed) &&
          parsed.v === REVIEW_DRAFT_ENVELOPE_VERSION &&
          typeof parsed.updatedAt === 'number' &&
          Number.isFinite(parsed.updatedAt) &&
          now - parsed.updatedAt <= REVIEW_DRAFT_TTL_MS
        ) {
          expired = false;
        }
      }
    } catch {
      expired = true;
    }
    if (expired) {
      try {
        storage.removeItem(key);
        removed += 1;
      } catch {
        // 忽略不可写存储
      }
    }
  }
  return removed;
}

/**
 * 批量清理本地草稿（存储层）：删除全部 `zag:review-draft:v1:*` 键 + 取消全部在途计时器。
 * 不触碰 `auth_token` / `kb-doc-draft:*` 等其他键。store 级入口见 `clearAllReviewDrafts()`。
 */
export function clearAllReviewDraftStorage(): void {
  notifiedPersistErrors.clear();
  for (const timer of pendingTimers.values()) clearTimeout(timer);
  pendingTimers.clear();
  pendingStates.clear();
  const storage = getStorage();
  if (!storage) return;
  let keys: string[];
  try {
    keys = Object.keys(storage).filter((key) => key.startsWith(REVIEW_DRAFT_KEY_PREFIX));
  } catch {
    return;
  }
  for (const key of keys) {
    try {
      storage.removeItem(key);
    } catch {
      // 忽略不可写存储
    }
  }
}

/** 测试隔离：清空全部计时器与在途草稿（不清理 localStorage）；重置落盘结果 */
export function resetReviewDraftScheduler(): void {
  for (const timer of pendingTimers.values()) clearTimeout(timer);
  pendingTimers.clear();
  pendingStates.clear();
  notifiedPersistErrors.clear();
  persistErrorListeners.clear();
  resetReviewDraftWriteResult();
}
