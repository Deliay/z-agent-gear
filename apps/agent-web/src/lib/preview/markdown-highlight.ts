import { logPreviewEvent, PREVIEW_EVENTS } from './preview-events';

/**
 * Markdown 无侵入高亮注册表（提案 §3.3 / 实现计划 FE-3）。
 *
 * - 仅使用 3 个固定静态高亮名（::highlight() 不支持通配/动态命名）；
 * - 模块级按 instanceId → commentId → Range 分桶，多实例互不覆盖；
 * - 每次变更只把本实例 Range 增量投影到共享的 3 个 Highlight 实例。
 */
export const HIGHLIGHT_NAMES = {
  pending: 'zag-md-pending',
  comment: 'zag-md-comment',
  locate: 'zag-md-locate',
} as const;

export const HIGHLIGHT_NAME_LIST = [
  HIGHLIGHT_NAMES.pending,
  HIGHLIGHT_NAMES.comment,
  HIGHLIGHT_NAMES.locate,
] as const;

export type HighlightName = (typeof HIGHLIGHT_NAME_LIST)[number];

export interface CommentHighlightEntry {
  id: string;
  range: Range;
}

interface InstanceBucket {
  pending: Range | null;
  locate: Range | null;
  locateTimer: ReturnType<typeof setTimeout> | null;
  comments: Map<string, Range>;
  loggedUnsupported: boolean;
}

const instances = new Map<string, InstanceBucket>();
let highlightObjects: Record<HighlightName, Highlight> | null = null;
const projectedRanges: Record<HighlightName, Set<Range>> = {
  [HIGHLIGHT_NAMES.pending]: new Set(),
  [HIGHLIGHT_NAMES.comment]: new Set(),
  [HIGHLIGHT_NAMES.locate]: new Set(),
};

function getHighlightRegistry(): HighlightRegistry | null {
  if (typeof CSS === 'undefined') return null;
  return (CSS as unknown as { highlights?: HighlightRegistry }).highlights ?? null;
}

export function isHighlightSupported(): boolean {
  if (typeof Highlight === 'undefined') return false;
  return getHighlightRegistry() !== null;
}

function ensureHighlightObjects(): Record<HighlightName, Highlight> | null {
  const registry = getHighlightRegistry();
  if (!registry || typeof Highlight === 'undefined') return null;
  if (!highlightObjects) {
    highlightObjects = {
      [HIGHLIGHT_NAMES.pending]: new Highlight(),
      [HIGHLIGHT_NAMES.comment]: new Highlight(),
      [HIGHLIGHT_NAMES.locate]: new Highlight(),
    };
  }
  for (const name of HIGHLIGHT_NAME_LIST) {
    const existing = registry.get(name);
    if (existing !== highlightObjects[name]) {
      registry.set(name, highlightObjects[name]);
    }
  }
  return highlightObjects;
}

function applyRangeDiff(highlight: Highlight, name: HighlightName): void {
  const desired = new Set<Range>();
  for (const bucket of instances.values()) {
    if (name === HIGHLIGHT_NAMES.pending && bucket.pending) desired.add(bucket.pending);
    if (name === HIGHLIGHT_NAMES.locate && bucket.locate) desired.add(bucket.locate);
    if (name === HIGHLIGHT_NAMES.comment) {
      for (const range of bucket.comments.values()) desired.add(range);
    }
  }
  const projected = projectedRanges[name];
  for (const range of Array.from(projected)) {
    if (!desired.has(range)) {
      try {
        highlight.delete(range);
      } catch {
        // ignore capability implementation differences
      }
      projected.delete(range);
    }
  }
  for (const range of desired) {
    if (!projected.has(range)) {
      try {
        highlight.add(range);
      } catch {
        // ignore capability implementation differences
      }
      projected.add(range);
    }
  }
}

function project(): void {
  const objects = ensureHighlightObjects();
  if (!objects) return;
  for (const name of HIGHLIGHT_NAME_LIST) {
    applyRangeDiff(objects[name], name);
  }
}

function isUsableRange(range: Range | null | undefined): range is Range {
  if (!range) return false;
  try {
    if (range.collapsed) return false;
    if (!range.startContainer || !range.endContainer) return false;
    return true;
  } catch {
    return false;
  }
}

function sameRange(a: Range, b: Range): boolean {
  return (
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset
  );
}

function clearTimer(bucket: InstanceBucket): void {
  if (bucket.locateTimer !== null) {
    clearTimeout(bucket.locateTimer);
    bucket.locateTimer = null;
  }
}

function ensureBucket(instanceId: string): InstanceBucket {
  let bucket = instances.get(instanceId);
  if (!bucket) {
    bucket = {
      pending: null,
      locate: null,
      locateTimer: null,
      comments: new Map(),
      loggedUnsupported: false,
    };
    instances.set(instanceId, bucket);
  }
  if (!isHighlightSupported() && !bucket.loggedUnsupported) {
    bucket.loggedUnsupported = true;
    logPreviewEvent(PREVIEW_EVENTS.highlightUnsupported, { reason: 'unsupported' });
  }
  return bucket;
}

export function registerInstance(instanceId: string): void {
  ensureBucket(instanceId);
  ensureHighlightObjects();
}

export function setPending(instanceId: string, range: Range | null): void {
  const bucket = ensureBucket(instanceId);
  bucket.pending = isUsableRange(range) ? range : null;
  project();
}

export function syncComments(instanceId: string, entries: readonly CommentHighlightEntry[]): void {
  const bucket = ensureBucket(instanceId);
  const next = new Map<string, Range>();
  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || entry.id === '') continue;
    if (!isUsableRange(entry.range)) continue;
    const existing = bucket.comments.get(entry.id);
    if (existing && sameRange(existing, entry.range)) {
      next.set(entry.id, existing);
    } else {
      next.set(entry.id, entry.range);
    }
  }
  bucket.comments = next;
  project();
}

export function setLocate(instanceId: string, range: Range | null): void {
  const bucket = ensureBucket(instanceId);
  clearTimer(bucket);
  bucket.locate = isUsableRange(range) ? range : null;
  project();
  if (bucket.locate) {
    bucket.locateTimer = setTimeout(() => {
      const current = instances.get(instanceId);
      if (!current) return;
      current.locate = null;
      current.locateTimer = null;
      project();
    }, 2000);
  }
}

export function clearInstance(instanceId: string): void {
  const bucket = instances.get(instanceId);
  if (!bucket) return;
  clearTimer(bucket);
  bucket.pending = null;
  bucket.locate = null;
  bucket.comments = new Map();
  project();
}

export function destroyInstance(instanceId: string): void {
  const bucket = instances.get(instanceId);
  if (!bucket) return;
  clearTimer(bucket);
  bucket.pending = null;
  bucket.locate = null;
  bucket.comments = new Map();
  instances.delete(instanceId);
  project();
}
