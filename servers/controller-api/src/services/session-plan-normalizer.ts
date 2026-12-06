/**
 * 会话体验增强归一化（纯函数，controller-api 持久化层唯一写口径）。
 *
 * - 计划：v1 `plan`（planId=default）与 v2 `plan_update`/`plan_removed` 归一为 `SessionPlan`；
 * - 压缩：`compaction_update` patch 三态 + `compaction_summary_chunk` 有序追加，稳定键快照；
 * - 通知：`notice` 追加式归一（severity 原样保留）。
 *
 * 所有 Agent 可控文本一律白名单 + 截断（payload 不可信）。
 */

export const PLAN_MAX_ENTRIES = 100;
export const PLAN_ENTRY_CONTENT_MAX_LENGTH = 500;
export const PLAN_MARKDOWN_MAX_LENGTH = 64 * 1024;
export const PLAN_PATH_MAX_LENGTH = 1024;

export const COMPACTION_MAX_SUMMARY_BLOCKS = 20;
export const COMPACTION_MAX_SUMMARY_BYTES = 16 * 1024;
export const COMPACTION_ERROR_MAX_LENGTH = 2000;

export const NOTICE_TITLE_MAX_LENGTH = 200;
export const NOTICE_DESCRIPTION_MAX_LENGTH = 2000;

export interface NormalizedPlanEntry {
  content: string;
  priority: string | undefined;
  status: string;
}

export type PlanMutation =
  | {
      type: 'upsert';
      planId: string;
      planType: 'items' | 'markdown' | 'unknown';
      entries: NormalizedPlanEntry[];
      content: string | null;
      path: string | null;
      raw: unknown;
    }
  | { type: 'remove'; planId: string };

export interface CanonicalSessionPlan {
  planId: string;
  planType: 'ITEMS' | 'MARKDOWN' | 'UNKNOWN';
  entries: Array<{ content: string; priority: string; status: string }>;
  content: string | null;
  path: string | null;
  updatedAt: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function normalizeEntries(raw: unknown): NormalizedPlanEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const entries: NormalizedPlanEntry[] = [];
  for (const item of raw.slice(0, PLAN_MAX_ENTRIES)) {
    const record = asRecord(item);
    if (!record) continue;
    const content = typeof record.content === 'string' ? record.content : '';
    if (!content) continue;
    entries.push({
      content: content.slice(0, PLAN_ENTRY_CONTENT_MAX_LENGTH),
      priority: typeof record.priority === 'string' ? record.priority : undefined,
      status: typeof record.status === 'string' ? record.status : 'pending',
    });
  }
  return entries;
}

/** `plan` / `plan_update` / `plan_removed` → 计划状态变更；无效载荷返回 null（静默忽略）。 */
export function normalizePlanUpdate(update: unknown): PlanMutation | null {
  const record = asRecord(update);
  if (!record) return null;
  switch (record.sessionUpdate) {
    case 'plan': {
      const entries = normalizeEntries(record.entries);
      if (!entries) return null;
      return {
        type: 'upsert',
        planId: 'default',
        planType: 'items',
        entries,
        content: null,
        path: null,
        raw: update,
      };
    }
    case 'plan_update': {
      const plan = asRecord(record.plan);
      if (!plan) return null;
      const planId =
        typeof plan.planId === 'string' && plan.planId.length > 0 ? plan.planId : 'default';
      if (plan.type === 'items') {
        return {
          type: 'upsert',
          planId,
          planType: 'items',
          entries: normalizeEntries(plan.entries) ?? [],
          content: null,
          path: null,
          raw: update,
        };
      }
      if (plan.type === 'markdown') {
        return {
          type: 'upsert',
          planId,
          planType: 'markdown',
          entries: [],
          content:
            typeof plan.content === 'string'
              ? plan.content.slice(0, PLAN_MARKDOWN_MAX_LENGTH)
              : null,
          path:
            typeof plan.path === 'string'
              ? plan.path.slice(0, PLAN_PATH_MAX_LENGTH)
              : null,
          raw: update,
        };
      }
      return {
        type: 'upsert',
        planId,
        planType: 'unknown',
        entries: [],
        content: null,
        path: null,
        raw: update,
      };
    }
    case 'plan_removed': {
      const planId = typeof record.planId === 'string' ? record.planId : '';
      if (!planId) return null;
      return { type: 'remove', planId };
    }
    default:
      return null;
  }
}

/** 计划文档 → SSE `SessionPlan` canonical 形态（GraphQL 非空字段归一）。 */
export function toCanonicalPlan(
  doc: Record<string, unknown> | null | undefined,
  plan: Extract<PlanMutation, { type: 'upsert' }>,
  updatedAt?: unknown,
): CanonicalSessionPlan {
  const planType = String(doc?.planType ?? plan.planType).toUpperCase();
  const rawEntries = Array.isArray(doc?.entries) ? (doc.entries as Array<Record<string, unknown>>) : plan.entries;
  return {
    planId: String(doc?.planId ?? plan.planId),
    planType:
      planType === 'MARKDOWN' || planType === 'UNKNOWN' ? planType : 'ITEMS',
    entries: rawEntries.map((entry) => ({
      content: String(entry.content ?? ''),
      priority: String(entry.priority ?? ''),
      status: String(entry.status ?? 'pending'),
    })),
    content: typeof doc?.content === 'string' ? doc.content : plan.content,
    path: typeof doc?.path === 'string' ? doc.path : plan.path,
    updatedAt: (updatedAt instanceof Date ? updatedAt : new Date()).toISOString(),
  };
}

export interface CanonicalCompaction {
  sessionUpdate: 'compaction_update';
  compactionId: string;
  status: string;
  summary: Array<Record<string, unknown>>;
  error: string | null;
  raw: unknown;
}

function truncateSummary(summary: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const byCount = summary.slice(-COMPACTION_MAX_SUMMARY_BLOCKS);
  const kept: Array<Record<string, unknown>> = [];
  let bytes = 2; // []
  for (let i = byCount.length - 1; i >= 0; i -= 1) {
    const blockBytes = byteLength(byCount[i]);
    if (bytes + blockBytes + 1 > COMPACTION_MAX_SUMMARY_BYTES) break;
    kept.unshift(byCount[i]);
    bytes += blockBytes + 1;
  }
  return kept;
}

function byteLength(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  } catch {
    return 0;
  }
}

/**
 * 压缩快照 merge：
 * - 首见创建 `in_progress` 快照；
 * - patch 三态：缺省保留 / `null` 清空（status 归位 in_progress）/ 值替换；
 * - chunk 按接收序追加进 `summary`；
 * - summary 20 blocks / 16 KiB 截断保尾部，error 2,000 截断。
 */
export function mergeCompactionUpdate(
  existing: unknown,
  update: unknown,
): CanonicalCompaction | null {
  const record = asRecord(update);
  if (!record) return null;
  const compactionId = typeof record.compactionId === 'string' ? record.compactionId : '';
  if (!compactionId) return null;

  const current = asRecord(existing);
  const baseSummaryRaw = current?.summary;
  const baseSummary = Array.isArray(baseSummaryRaw)
    ? baseSummaryRaw.filter((block): block is Record<string, unknown> => asRecord(block) !== null)
    : [];

  let status = typeof current?.status === 'string' ? current.status : 'in_progress';
  let summary = [...baseSummary];
  let error = typeof current?.error === 'string' ? current.error : null;

  if (record.sessionUpdate === 'compaction_summary_chunk') {
    const block = asRecord(record.content);
    if (block) summary.push(block);
  } else if (record.sessionUpdate === 'compaction_update') {
    if ('status' in record) {
      status =
        record.status === null
          ? 'in_progress'
          : typeof record.status === 'string'
            ? record.status
            : status;
    }
    if ('summary' in record) {
      summary =
        record.summary === null
          ? []
          : Array.isArray(record.summary)
            ? record.summary.filter(
                (block): block is Record<string, unknown> => asRecord(block) !== null,
              )
            : summary;
    }
    if ('error' in record) {
      error =
        record.error === null
          ? null
          : typeof record.error === 'string'
            ? record.error.slice(0, COMPACTION_ERROR_MAX_LENGTH)
            : error;
    }
  } else {
    return null;
  }

  return {
    sessionUpdate: 'compaction_update',
    compactionId,
    status,
    summary: truncateSummary(summary),
    error,
    raw: record,
  };
}

export interface CanonicalNotice {
  sessionUpdate: 'notice';
  severity: string;
  title: string;
  description: string | null;
  raw: unknown;
}

/** `notice` → 追加式 canonical（severity 未知取值原样保留；title/description 截断）。 */
export function normalizeNotice(update: unknown): CanonicalNotice | null {
  const record = asRecord(update);
  if (!record) return null;
  const title = typeof record.title === 'string' ? record.title.slice(0, NOTICE_TITLE_MAX_LENGTH) : '';
  if (!title) return null;
  return {
    sessionUpdate: 'notice',
    severity: typeof record.severity === 'string' && record.severity ? record.severity : 'info',
    title,
    description:
      typeof record.description === 'string'
        ? record.description.slice(0, NOTICE_DESCRIPTION_MAX_LENGTH)
        : null,
    raw: record,
  };
}
