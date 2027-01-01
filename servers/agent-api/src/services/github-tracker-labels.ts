import type { RepoIssueLabelData } from './github-tracker-types.js';

/** 统一归一常量：标签列表上限、REST 分页与字段长度约束。 */
export const TRACKER_LABEL_LIST_LIMIT = 500;
export const TRACKER_LABEL_REST_PAGE_SIZE = 100;
export const TRACKER_LABEL_REST_MAX_PAGES = 5;
export const TRACKER_LABEL_NAME_MAX_CHARS = 50;
export const TRACKER_LABEL_DESCRIPTION_MAX_CHARS = 200;
export const TRACKER_LABEL_DESCRIPTION_TRUNCATED_MARKER = '…（已截断）';

const HEX_COLOR_PATTERN = /^[0-9a-fA-F]{6}$/;

export interface NormalizedRepoLabelList {
  items: RepoIssueLabelData[];
  truncated: boolean;
}

/** 颜色归一：可选前导 `#`，仅接受 6 位十六进制并转小写，非法返回 null。 */
export function normalizeRepoLabelColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(/^#/, '');
  if (!HEX_COLOR_PATTERN.test(value)) return null;
  return value.toLowerCase();
}

/** 描述归一：trim 后空/非字符串为 null；超过 200 Unicode code point 安全截断并追加标注（总长 ≤200）。 */
export function normalizeRepoLabelDescription(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const chars = Array.from(trimmed);
  if (chars.length <= TRACKER_LABEL_DESCRIPTION_MAX_CHARS) return trimmed;
  const markerChars = Array.from(TRACKER_LABEL_DESCRIPTION_TRUNCATED_MARKER);
  const keep = Math.max(0, TRACKER_LABEL_DESCRIPTION_MAX_CHARS - markerChars.length);
  return `${chars.slice(0, keep).join('')}${TRACKER_LABEL_DESCRIPTION_TRUNCATED_MARKER}`;
}

/**
 * 标签列表统一归一（App REST 与 gh 回退共享口径）：
 * 过滤非法项 → 字段归一 → 名称大小写不敏感去重保留首次 → 名称大小写不敏感稳定升序 → 截断 500。
 */
export function normalizeRepoLabelList(
  rawItems: unknown,
  truncatedHint = false,
): NormalizedRepoLabelList {
  if (!Array.isArray(rawItems)) {
    return { items: [], truncated: truncatedHint === true };
  }
  const deduped: RepoIssueLabelData[] = [];
  const seen = new Set<string>();
  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
    const item = rawItem as Record<string, unknown>;
    if (typeof item.name !== 'string') continue;
    const name = item.name.trim();
    if (!name) continue;
    if (Array.from(name).length > TRACKER_LABEL_NAME_MAX_CHARS) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({
      name,
      color: normalizeRepoLabelColor(item.color),
      description: normalizeRepoLabelDescription(item.description),
    });
  }
  deduped.sort((a, b) => {
    const aKey = a.name.toLowerCase();
    const bKey = b.name.toLowerCase();
    if (aKey < bKey) return -1;
    if (aKey > bKey) return 1;
    return 0;
  });
  const truncated = truncatedHint === true || deduped.length > TRACKER_LABEL_LIST_LIMIT;
  return {
    items: deduped.slice(0, TRACKER_LABEL_LIST_LIMIT),
    truncated,
  };
}

/** 解析 GitHub Link 响应头是否含 `rel="next"`（支持多段/大小写/引号省略）。 */
export function hasNextLinkHeader(linkHeader: string | null | undefined): boolean {
  if (typeof linkHeader !== 'string' || !linkHeader.trim()) return false;
  return linkHeader.split(',').some((segment) => {
    const trimmed = segment.trim();
    if (!trimmed) return false;
    return /<[^>]*>\s*;[^,]*\brel\s*=\s*(?:"next"|next)(?![A-Za-z0-9_-])/i.test(trimmed);
  });
}
