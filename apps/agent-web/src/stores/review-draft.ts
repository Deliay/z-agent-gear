import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ReviewComment } from '../lib/preview/types';
import {
  clearAllReviewDraftStorage,
  flushReviewDraft,
  readReviewDraft,
  removeReviewDraft,
  resetReviewDraftScheduler,
  resetReviewDraftWriteResult,
  sanitizeReviewDraft,
  scheduleReviewDraft,
  type ReviewDraftState,
  type ReviewFileReviews,
} from '../lib/review-draft';
import { logger } from '../lib/logger';

/**
 * 评审草稿模块级 store（#757 提案 D5 / 实现计划 FE-03）。
 *
 * - 按 `reviewId` 隔离，**不随组件卸载销毁**（切文件 / 切标签 / 离开会话后仍可恢复）；
 * - 首次访问按当前 `review.files` 读取并清洗本地草稿；
 * - `useSyncExternalStore` 订阅；快照引用稳定（无写入时 `getSnapshot` 返回同一对象）；
 * - 仅在 `clear(reviewId)` / `clearAllReviewDrafts()` 时移除，避免无界增长；
 * - 持久化去抖在 `lib/review-draft.ts`；页面隐藏 / `pagehide` 由 hook 统一 flush。
 */

export interface ReviewDraftSnapshot extends ReviewDraftState {
  /** 终态非空草稿进入保护态：只读展示 + 复制 / 丢弃，不可提交 */
  protection: boolean;
}

interface DraftEntry {
  filesKey: string;
  state: ReviewDraftState;
  protection: boolean;
  snapshot: ReviewDraftSnapshot;
}

const entries = new Map<string, DraftEntry>();
const listeners = new Map<string, Set<() => void>>();
const EMPTY_FILES: string[] = [];
const EMPTY_SNAPSHOT: ReviewDraftSnapshot = {
  fileReviews: {},
  summary: '',
  activeFile: null,
  protection: false,
};

function filesKeyOf(files: string[]): string {
  return files.join('\u0000');
}

function buildSnapshot(state: ReviewDraftState, protection: boolean): ReviewDraftSnapshot {
  return {
    fileReviews: state.fileReviews,
    summary: state.summary,
    activeFile: state.activeFile,
    protection,
  };
}

function emptyState(files: string[]): ReviewDraftState {
  return { fileReviews: {}, summary: '', activeFile: files[0] ?? null };
}

/**
 * 文件清单变化时按新清单清洗既有草稿（移除已不存在的文件键 / activeFile 回退）。
 * 不触发持久化：下一次编辑自然落盘；避免在渲染中写存储。
 */
function reconcile(entry: DraftEntry, reviewId: string, files: string[]): void {
  const filesKey = filesKeyOf(files);
  if (entry.filesKey === filesKey) return;
  const sanitized = sanitizeReviewDraft(
    {
      v: 1,
      reviewId,
      updatedAt: Date.now(),
      ...entry.state,
    },
    reviewId,
    files,
  );
  entry.filesKey = filesKey;
  entry.state = sanitized ?? emptyState(files);
  entry.snapshot = buildSnapshot(entry.state, entry.protection);
}

function ensureEntry(reviewId: string, files: string[]): DraftEntry {
  const existing = entries.get(reviewId);
  if (existing) {
    reconcile(existing, reviewId, files);
    return existing;
  }
  const restored = readReviewDraft(reviewId, files);
  const state = restored ?? emptyState(files);
  if (restored) {
    logger.info(
      {
        reviewId,
        fileCount: files.length,
        commentCount: Object.values(restored.fileReviews).reduce((total, list) => total + list.length, 0),
      },
      '[review-draft] restored',
    );
  }
  const entry: DraftEntry = {
    filesKey: filesKeyOf(files),
    state,
    protection: false,
    snapshot: buildSnapshot(state, false),
  };
  entries.set(reviewId, entry);
  return entry;
}

function notify(reviewId: string): void {
  const set = listeners.get(reviewId);
  if (!set) return;
  for (const listener of [...set]) listener();
}

function commit(entry: DraftEntry, reviewId: string, state: ReviewDraftState): void {
  entry.state = state;
  entry.snapshot = buildSnapshot(state, entry.protection);
  scheduleReviewDraft(reviewId, state);
  notify(reviewId);
}

function mutate(
  reviewId: string,
  files: string[],
  updater: (state: ReviewDraftState) => ReviewDraftState,
): void {
  const entry = ensureEntry(reviewId, files);
  const next = updater(entry.state);
  if (next === entry.state) return;
  commit(entry, reviewId, next);
}

/** 订阅某评审草稿变更 */
export function subscribeReviewDraft(reviewId: string, listener: () => void): () => void {
  let set = listeners.get(reviewId);
  if (!set) {
    set = new Set();
    listeners.set(reviewId, set);
  }
  set.add(listener);
  return () => {
    const current = listeners.get(reviewId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) listeners.delete(reviewId);
  };
}

/** 读取快照（引用稳定；首次访问按 `files` 读取并清洗本地草稿） */
export function getReviewDraftSnapshot(reviewId: string, files: string[]): ReviewDraftSnapshot {
  return ensureEntry(reviewId, files).snapshot;
}

export function addReviewComment(
  reviewId: string,
  files: string[],
  file: string,
  comment: ReviewComment,
): void {
  mutate(reviewId, files, (state) => {
    if (!files.includes(file)) return state;
    const existing = state.fileReviews[file] ?? [];
    return {
      ...state,
      fileReviews: { ...state.fileReviews, [file]: [...existing, comment] },
    };
  });
}

export function updateReviewComment(
  reviewId: string,
  files: string[],
  file: string,
  commentId: string,
  body: string,
): void {
  mutate(reviewId, files, (state) => {
    const existing = state.fileReviews[file];
    if (!existing) return state;
    let changed = false;
    const next = existing.map((comment) => {
      if (comment.id !== commentId) return comment;
      if (comment.body === body) return comment;
      changed = true;
      return { ...comment, body };
    });
    if (!changed) return state;
    return { ...state, fileReviews: { ...state.fileReviews, [file]: next } };
  });
}

export function removeReviewComment(
  reviewId: string,
  files: string[],
  file: string,
  commentId: string,
): void {
  mutate(reviewId, files, (state) => {
    const existing = state.fileReviews[file];
    if (!existing) return state;
    const next = existing.filter((comment) => comment.id !== commentId);
    if (next.length === existing.length) return state;
    const fileReviews: ReviewFileReviews = { ...state.fileReviews };
    if (next.length > 0) fileReviews[file] = next;
    else delete fileReviews[file];
    return { ...state, fileReviews };
  });
}

export function setReviewDraftSummary(reviewId: string, files: string[], summary: string): void {
  mutate(reviewId, files, (state) => (state.summary === summary ? state : { ...state, summary }));
}

export function setReviewDraftActiveFile(reviewId: string, files: string[], activeFile: string | null): void {
  mutate(reviewId, files, (state) =>
    state.activeFile === activeFile ? state : { ...state, activeFile },
  );
}

/** 终态非空草稿进入保护态（只读、不可提交，可复制 / 丢弃） */
export function enterReviewDraftProtection(reviewId: string, files: string[]): void {
  const entry = ensureEntry(reviewId, files);
  if (entry.protection) return;
  entry.protection = true;
  entry.snapshot = buildSnapshot(entry.state, true);
  notify(reviewId);
}

export function leaveReviewDraftProtection(reviewId: string, files: string[]): void {
  const entry = ensureEntry(reviewId, files);
  if (!entry.protection) return;
  entry.protection = false;
  entry.snapshot = buildSnapshot(entry.state, false);
  notify(reviewId);
}

/** 单条清理（提交成功 / 用户丢弃）：清内存 + 删本地键 + 取消在途 + 通知 */
export function clearReviewDraft(reviewId: string): void {
  entries.delete(reviewId);
  removeReviewDraft(reviewId);
  notify(reviewId);
}

/**
 * 全局清理（登出 / 切号 / 鉴权失效）：内存 Map + localStorage 前缀键 + 在途计时器一并清。
 * SPA 内登出再登录不刷新页面，必须同时清内存，否则重登后草稿从模块级 Map 复活。
 */
export function clearAllReviewDrafts(): void {
  const reviewIds = [...entries.keys()];
  entries.clear();
  clearAllReviewDraftStorage();
  for (const reviewId of reviewIds) notify(reviewId);
}

/** 立刻落盘（提交前 / 页面隐藏） */
export function flushReviewDraftState(reviewId: string): void {
  flushReviewDraft(reviewId);
}

/** 测试隔离：清空 store 内存与订阅、计时器；不触碰 localStorage */
export function resetReviewDraftStore(): void {
  entries.clear();
  listeners.clear();
  resetReviewDraftScheduler();
  resetReviewDraftWriteResult();
}

/**
 * 面板订阅 hook：返回稳定快照；挂载期间在页面隐藏 / `pagehide` 时立即落盘。
 *
 * `files === null` 表示评审详情尚未加载：不读取 / 不写入本地草稿（避免以空文件
 * 清单清洗掉已存草稿），返回稳定空快照；详情到达后再按 `review.files` 恢复。
 */
export function useReviewDraft(reviewId: string, files: string[] | null): ReviewDraftSnapshot {
  const enabled = files !== null;
  const filesKey = filesKeyOf(files ?? EMPTY_FILES);
  // 以 filesKey 记忆文件数组，保证内容不变时 getSnapshot 引用稳定
  const stableFiles = useMemo(
    () => (files ?? EMPTY_FILES).slice(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filesKey 是内容摘要
    [filesKey, enabled],
  );

  const subscribe = useCallback(
    (listener: () => void) => subscribeReviewDraft(reviewId, listener),
    [reviewId],
  );
  const getSnapshot = useCallback(
    () => (enabled ? getReviewDraftSnapshot(reviewId, stableFiles) : EMPTY_SNAPSHOT),
    [reviewId, enabled, stableFiles],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    const flush = (): void => {
      flushReviewDraft(reviewId);
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flush);
    };
  }, [reviewId]);

  return snapshot;
}
