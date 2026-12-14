/**
 * MCP Review 请求关联表（进程内，单实例前提）。
 *
 * `tools/call review` 在创建评审前登记 entry（tombstone），`notifications/cancelled`
 * 按 `sessionId + requestId` 命中同一 entry 并置 `cancelled`；创建完成后调用方检查
 * `cancelled` 决定是否立即收敛。`requestId` 缺失/非字符串数字时不登记（调用方跳过关联）。
 *
 * 键为 `sessionId:String(requestId)`：JSON-RPC 的数字 `1` 与字符串 `"1"` 命中同一 entry。
 * 删除时比对 entry 句柄，避免同一 requestId 复用时误删新请求。
 */

export interface ReviewRequestEntry {
  reviewId?: string;
  cancelled: boolean;
}

const registry = new Map<string, ReviewRequestEntry>();

function normalizeRequestId(requestId: unknown): string | null {
  if (typeof requestId === 'string') return requestId.length > 0 ? requestId : null;
  if (typeof requestId === 'number' && Number.isFinite(requestId)) return String(requestId);
  return null;
}

function registryKey(sessionId: string, requestId: string): string {
  return `${sessionId}:${requestId}`;
}

export function beginReviewRequest(
  sessionId: string,
  requestId: unknown,
): ReviewRequestEntry | null {
  const normalized = normalizeRequestId(requestId);
  if (normalized === null) return null;
  const entry: ReviewRequestEntry = { cancelled: false };
  registry.set(registryKey(sessionId, normalized), entry);
  return entry;
}

export function attachReviewId(entry: ReviewRequestEntry, reviewId: string): void {
  entry.reviewId = reviewId;
}

export function markReviewCancelled(
  sessionId: string,
  requestId: unknown,
): ReviewRequestEntry | null {
  const normalized = normalizeRequestId(requestId);
  if (normalized === null) return null;
  const entry = registry.get(registryKey(sessionId, normalized));
  if (!entry) return null;
  entry.cancelled = true;
  return entry;
}

export function endReviewRequest(entry: ReviewRequestEntry): void {
  for (const [key, value] of registry) {
    if (value === entry) {
      registry.delete(key);
      return;
    }
  }
}

/** 测试辅助：清空关联表。 */
export function resetReviewRequestRegistryForTest(): void {
  registry.clear();
}
