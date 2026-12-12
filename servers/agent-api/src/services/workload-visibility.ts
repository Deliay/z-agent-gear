/**
 * 工作负载可见性领域服务（agent-api 是唯一前台裁决面）。
 *
 * 统一判定式（提案 §3.7）：`visible(tenantId, w) =
 *   w.visibility !== 'hidden' || tenantId ∈ w.visibleTenantIds`
 * 存量缺省字段（无 visibility）视为 public。
 *
 * 所有入口（能力列表 / 创建云电脑 / 工作负载目录与安装 / MCP 工具）必须复用本模块，
 * 禁止在 resolver/route 手写 `$or` 条件。
 */

import { logger as rootLogger } from '../observability/logger.js';

const visibilityLogger = rootLogger.child({ component: 'workload-visibility' });

/** 可见性拒绝的结构化告警（plan §7.3：entryPoint/reason/tenantId，不打印脚本或名单）。 */
export function logVisibilityDenied(
  entryPoint: string,
  tenantId: string | null | undefined,
  reason: 'not_visible' | 'not_found' | 'invalid_key' | 'reserved_key' | 'no_tenant',
  extra: Record<string, unknown> = {},
): void {
  visibilityLogger.warn(
    {
      component: 'workload-visibility',
      entryPoint,
      tenantId: tenantId === undefined || tenantId === null ? null : String(tenantId),
      reason,
      ...extra,
    },
    'workload visibility denied',
  );
}

/** Harness key 格式（与 admin-api 契约同源）。 */
export const HARNESS_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

/** 无租户上下文时返回空集合（不降级为全量）。 */
const EMPTY_FILTER = { _id: { $in: [] as unknown[] } };

/**
 * 构造 Mongo 可见性过滤条件。
 * - `tenantId` 为空 → 返回空集合条件（参照 CloudHostSpec `listVisible`）；
 * - 有租户 → `{ $or: [{ visibility: { $ne: 'hidden' } }, { visibleTenantIds: tenantId }] }`。
 */
export function visibleFilter(tenantId?: string | null): Record<string, unknown> {
  if (tenantId === undefined || tenantId === null || String(tenantId).trim() === '') {
    return { ...EMPTY_FILTER, _id: { $in: [] as unknown[] } };
  }
  return {
    $or: [
      { visibility: { $ne: 'hidden' } },
      { visibleTenantIds: String(tenantId) },
    ],
  };
}

/** 内存判定（已读取文档时使用，口径与 `visibleFilter` 完全一致）。 */
export function isVisible(
  doc: { visibility?: unknown; visibleTenantIds?: unknown } | null | undefined,
  tenantId?: string | null,
): boolean {
  if (!doc) return false;
  if (String(doc.visibility ?? 'public') !== 'hidden') return true;
  if (tenantId === undefined || tenantId === null || String(tenantId).trim() === '') {
    return false;
  }
  const list = Array.isArray(doc.visibleTenantIds) ? doc.visibleTenantIds.map(String) : [];
  return list.includes(String(tenantId));
}

/** 校验 Harness key 格式；非法抛 `invalid harness key: <key>`（会话/接力入参口径）。 */
export function assertHarnessKey(raw: unknown): string {
  if (typeof raw !== 'string' || !HARNESS_KEY_PATTERN.test(raw)) {
    throw new Error(`invalid harness key: ${String(raw ?? '')}`);
  }
  return raw;
}

/** 是否为合法 Harness key（不抛错版本）。 */
export function isValidHarnessKey(raw: unknown): raw is string {
  return typeof raw === 'string' && HARNESS_KEY_PATTERN.test(raw);
}
