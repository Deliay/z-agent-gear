import { QUICK_JUMP_KINDS, type QuickJumpKind, type ScoredQuickJumpItem } from './types.js';

const KIND_RANK = new Map<QuickJumpKind, number>(
  QUICK_JUMP_KINDS.map((kind, index) => [kind, index]),
);

/** query 归一化：trim + Unicode NFKC + 小写 */
export function normalizeQuery(query: string): string {
  return String(query ?? '').normalize('NFKC').trim().toLocaleLowerCase();
}

/** 空白切分 tokens（AND，去重保序） */
export function tokenizeQuery(query: string): string[] {
  const normalized = normalizeQuery(query);
  if (!normalized) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const token of normalized.split(/\s+/u)) {
    if (!token || seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
  }
  return tokens;
}

/** regex 特殊字符字面转义 */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeField(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLocaleLowerCase() : '';
}

function tokenRank(normalizedToken: string, field: string): number {
  if (!field) return 0;
  if (field === normalizedToken) return 4;
  if (field.startsWith(normalizedToken)) return 3;
  const boundary = new RegExp(
    `(?:^|[^\\p{L}\\p{N}_])${escapeRegExp(normalizedToken)}(?:$|[^\\p{L}\\p{N}_])`,
    'u',
  );
  if (boundary.test(field)) return 2;
  if (field.includes(normalizedToken)) return 1;
  return 0;
}

const RANK_WEIGHT = [0, 100, 200, 300, 400] as const;

/**
 * 字段匹配评分：多 token AND；全字段精确 > 前缀 > token 边界 > 子串。
 * 未命中任一 token 返回 null。分数相同项由 compareQuickJumpItems 做稳定 tie-break。
 */
export function scoreFields(
  query: string,
  fields: ReadonlyArray<unknown>,
): number | null {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return null;
  const normalizedFields = fields.map(normalizeField).filter(Boolean);
  if (normalizedFields.length === 0) return null;

  let score = 0;
  const matchedFields = new Set<number>();
  for (const token of tokens) {
    let bestRank = 0;
    for (let index = 0; index < normalizedFields.length; index += 1) {
      const rank = tokenRank(token, normalizedFields[index]);
      if (rank > 0) {
        matchedFields.add(index);
        if (rank > bestRank) bestRank = rank;
      }
    }
    if (bestRank === 0) return null;
    score += RANK_WEIGHT[bestRank];
  }
  // 多字段组合命中加分，保持 token 主导顺序
  return score + matchedFields.size * 10;
}

function timeValue(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 稳定排序：score desc → kind 固定顺序 → updatedAt desc（空值末尾）→ id asc */
export type QuickJumpSortInput = Pick<
  ScoredQuickJumpItem,
  'id' | 'kind' | 'score' | 'updatedAt'
>;

export function compareQuickJumpItems(a: QuickJumpSortInput, b: QuickJumpSortInput): number {
  if (a.score !== b.score) return b.score - a.score;
  const kindA = KIND_RANK.get(a.kind) ?? QUICK_JUMP_KINDS.length;
  const kindB = KIND_RANK.get(b.kind) ?? QUICK_JUMP_KINDS.length;
  if (kindA !== kindB) return kindA - kindB;
  const timeA = timeValue(a.updatedAt);
  const timeB = timeValue(b.updatedAt);
  if (timeA !== timeB) {
    if (timeA === null) return 1;
    if (timeB === null) return -1;
    return timeB - timeA;
  }
  return a.id.localeCompare(b.id);
}

function encodeId(id: string): string {
  return encodeURIComponent(String(id));
}

export function sessionRoute(id: string): string {
  return `/sessions/${encodeId(id)}`;
}

export function botRoute(id: string): string {
  return `/bots/${encodeId(id)}`;
}

export function controllerRoute(id: string): string {
  return `/settings?controllerId=${encodeId(id)}`;
}

export function workingDirectoryRoute(id: string): string {
  return `/sessions?workingDirectoryId=${encodeId(id)}`;
}

export function workflowRoute(id: string): string {
  return `/workflows/${encodeId(id)}`;
}

export function workgroupRoute(id: string): string {
  return `/workgroups/${encodeId(id)}`;
}

/** 文档路径 → URL 路径（逐段编码，保留 `/`），与前端 knowledgeBaseDocHref 同口径 */
export function encodeDocumentPath(path: string): string {
  const raw = String(path ?? '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!raw) return '/';
  return `/${raw
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')}`;
}

export function knowledgeBaseDocumentId(knowledgeBaseId: string, path: string): string {
  return `${knowledgeBaseId}:${path}`;
}

export function knowledgeBaseDocumentRoute(knowledgeBaseId: string, path: string): string {
  return `/knowledge-bases/${encodeURIComponent(knowledgeBaseId)}${encodeDocumentPath(path)}`;
}
