/**
 * Review 提交载荷校验（纯函数，无 IO）。
 *
 * 规则来源：技术提案 §5.5、实现计划 D2/D8/D11/D12/D21。校验顺序固定为
 * 顶层 plain object → 总字节上限 → 键域/归一 → 值/元素/正文 → 单文件/总数量，
 * 保证超大畸形载荷在逐条遍历前即被拒绝。
 */

export const SESSION_REVIEW_MAX_COMMENTS_PER_FILE = 100;
export const SESSION_REVIEW_MAX_COMMENTS_TOTAL = 500;
export const SESSION_REVIEW_MAX_TEXT_CHARS = 10_000;
export const SESSION_REVIEW_MAX_PAYLOAD_BYTES = 262_144;

/** 错误文案中的键截断长度与 skipped 列举上限（防止日志/响应放大）。 */
const BOUNDED_KEY_MAX_CHARS = 200;

/** 用户输入错误：resolver 映射为 GraphQL `BAD_USER_INPUT`。 */
export class ReviewValidationError extends Error {
  readonly code = 'BAD_USER_INPUT' as const;

  constructor(message: string) {
    super(message);
    this.name = 'ReviewValidationError';
  }
}

export interface SanitizedReviewComment {
  id?: unknown;
  anchor?: unknown;
  body: string;
  createdAt?: unknown;
}

export type SanitizedFileReviews = Record<string, SanitizedReviewComment[]>;

export interface ReviewValidationSuccess {
  ok: true;
  value: {
    fileReviews: SanitizedFileReviews;
    comment?: string | null;
  };
}

export type ReviewValidationReason = 'structure' | 'path' | 'value' | 'count' | 'text' | 'size';

export interface ReviewValidationFailure {
  ok: false;
  /** 结构化日志归类（review.submit.rejected.reason），不对外暴露 */
  code: ReviewValidationReason;
  message: string;
}

export type ReviewValidationResult = ReviewValidationSuccess | ReviewValidationFailure;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 归一：反斜杠 → `/`，去掉任意数量的前导 `./`。 */
function normalizeFileKey(key: string): string {
  let normalized = key.replace(/\\/g, '/');
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  return normalized;
}

/** 错误文案中的键：截断 200 字符并去掉换行。 */
function boundedKey(key: string): string {
  const flattened = key.replace(/[\r\n]+/g, ' ');
  return [...flattened].slice(0, BOUNDED_KEY_MAX_CHARS).join('');
}

function isOutOfRootPath(normalized: string): boolean {
  if (normalized.startsWith('/')) return true;
  if (/^[A-Za-z]:\//.test(normalized)) return true;
  const segments = normalized.split('/');
  return segments.includes('..');
}

function codepointLength(value: string): number {
  return [...value].length;
}

/**
 * 校验并归一化提交载荷。
 *
 * 成功时返回白名单拷贝后的 `fileReviews`（仅保留 `id/anchor/body/createdAt`），
 * 失败时返回冻结文案（由服务层转为 `ReviewValidationError`）。
 */
export function validateReviewSubmission(input: {
  fileReviews: unknown;
  comment?: string | null;
  allowedFiles: string[];
}): ReviewValidationResult {
  const { fileReviews, comment, allowedFiles } = input;

  // ① 顶层结构
  if (!isPlainObject(fileReviews)) {
    return { ok: false, code: 'structure', message: 'fileReviews must be a plain object' };
  }

  // ② 总字节上限（先挡住超大畸形载荷，避免逐条遍历消耗 CPU）
  let payloadBytes = 0;
  try {
    payloadBytes = Buffer.byteLength(JSON.stringify(fileReviews) ?? '', 'utf8');
  } catch {
    return { ok: false, code: 'structure', message: 'fileReviews must be a plain object' };
  }
  if (payloadBytes > SESSION_REVIEW_MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      code: 'size',
      message: `review payload too large (max ${SESSION_REVIEW_MAX_PAYLOAD_BYTES} bytes)`,
    };
  }

  const allowed = new Set(allowedFiles.map(normalizeFileKey));
  const normalizedEntries: Array<[string, unknown]> = [];
  const seen = new Set<string>();

  // ③ 键域 / 归一 / 归一键冲突
  for (const rawKey of Object.keys(fileReviews)) {
    const normalized = normalizeFileKey(rawKey);
    if (seen.has(normalized)) {
      return { ok: false, code: 'path', message: `duplicate file path after normalization: ${boundedKey(normalized)}` };
    }
    seen.add(normalized);
    if (isOutOfRootPath(normalized) || !allowed.has(normalized)) {
      return {
        ok: false,
        code: 'path',
        message: `fileReviews contains unknown file path: ${boundedKey(normalized)}`,
      };
    }
    normalizedEntries.push([normalized, fileReviews[rawKey]]);
  }

  // ④ 值 / 元素 / 正文
  const sanitizedEntries: Array<[string, SanitizedReviewComment[]]> = [];
  const perFileCounts: number[] = [];
  for (const [path, value] of normalizedEntries) {
    if (!Array.isArray(value)) {
      return { ok: false, code: 'value', message: `fileReviews value must be an array: ${boundedKey(path)}` };
    }
    const sanitizedComments: SanitizedReviewComment[] = [];
    for (const element of value) {
      if (!isPlainObject(element)) {
        return { ok: false, code: 'value', message: `comment must be a plain object: ${boundedKey(path)}` };
      }
      if (typeof element.body !== 'string') {
        return { ok: false, code: 'value', message: `comment body must be a string: ${boundedKey(path)}` };
      }
      if (codepointLength(element.body) > SESSION_REVIEW_MAX_TEXT_CHARS) {
        return {
          ok: false,
          code: 'text',
          message: `comment body too long (max ${SESSION_REVIEW_MAX_TEXT_CHARS} characters)`,
        };
      }
      const copy: SanitizedReviewComment = { body: element.body };
      if ('id' in element) copy.id = element.id;
      if ('anchor' in element) copy.anchor = element.anchor;
      if ('createdAt' in element) copy.createdAt = element.createdAt;
      sanitizedComments.push(copy);
    }
    // 键来自用户声明文件路径：用 entries 构造，避免 `__proto__` 等键触发原型 setter 丢键。
    sanitizedEntries.push([path, sanitizedComments]);
    perFileCounts.push(sanitizedComments.length);
  }

  if (typeof comment === 'string' && codepointLength(comment) > SESSION_REVIEW_MAX_TEXT_CHARS) {
    return {
      ok: false,
      code: 'text',
      message: `comment too long (max ${SESSION_REVIEW_MAX_TEXT_CHARS} characters)`,
    };
  }
  if (comment !== undefined && comment !== null && typeof comment !== 'string') {
    return { ok: false, code: 'value', message: 'comment must be a string' };
  }

  // ⑤ 单文件 / 总数量
  for (let index = 0; index < normalizedEntries.length; index += 1) {
    if (perFileCounts[index] > SESSION_REVIEW_MAX_COMMENTS_PER_FILE) {
      return {
        ok: false,
        code: 'count',
        message: `too many comments for file: ${boundedKey(normalizedEntries[index][0])} (max ${SESSION_REVIEW_MAX_COMMENTS_PER_FILE})`,
      };
    }
  }
  const total = perFileCounts.reduce((sum, count) => sum + count, 0);
  if (total > SESSION_REVIEW_MAX_COMMENTS_TOTAL) {
    return {
      ok: false,
      code: 'count',
      message: `too many comments (max ${SESSION_REVIEW_MAX_COMMENTS_TOTAL})`,
    };
  }

  return {
    ok: true,
    value: {
      fileReviews: Object.fromEntries(sanitizedEntries) as SanitizedFileReviews,
      comment,
    },
  };
}
