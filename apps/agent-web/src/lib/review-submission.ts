import { CombinedGraphQLErrors } from '@apollo/client/errors';
import type { ReviewComment } from './preview/types';
import { annotationAnchorLabel } from './preview/annotation-label';
import type { ReviewDraftState, ReviewFileReviews } from './review-draft';

/**
 * 提交载荷构造 / 错误分流 / 保护态复制（#757 提案 §3.3、§3.5；实现计划 FE-05）。
 *
 * 纯函数、无 React / Apollo：面板只负责编排。客户端只做轻量前置校验
 * （键域 + 空正文）；数量 / 体积等规则以服务端（#764）为权威，错误原样透出。
 */

export interface ReviewSubmission {
  fileReviews: ReviewFileReviews;
  comment: string | null;
}

/**
 * 构造 `submitSessionReview` 载荷：
 * - 仅保留 `files` 声明过的路径（文件清单变化 / 历史脏草稿剔除）；
 * - 正文 `trim()` 后为空丢弃；无批注文件不产生键；全空 → `{}`；
 * - `comment = summary.trim() || null`。
 */
export function buildReviewSubmission(
  fileReviews: ReviewFileReviews | null | undefined,
  summary: string | null | undefined,
  files: string[],
): ReviewSubmission {
  const allowed = new Set(files);
  const payload: ReviewFileReviews = {};
  for (const file of files) {
    if (!allowed.has(file)) continue;
    const comments = fileReviews?.[file];
    if (!Array.isArray(comments)) continue;
    const cleaned = comments
      .filter((comment) => typeof comment?.body === 'string' && comment.body.trim() !== '')
      .map((comment) => ({ ...comment, body: comment.body.trim() }));
    if (cleaned.length > 0) payload[file] = cleaned;
  }
  const comment = typeof summary === 'string' && summary.trim() !== '' ? summary.trim() : null;
  return { fileReviews: payload, comment };
}

export type ReviewSubmitErrorKind = 'already-resolved' | 'validation' | 'auth' | 'retryable';

interface GraphQLErrorLike {
  message?: string;
  extensions?: { code?: string } | null;
}

interface ErrorLike {
  message?: string;
  /** Apollo Client v3 旧形状 / 测试桩 */
  graphQLErrors?: GraphQLErrorLike[];
  /** Apollo Client v4 `CombinedGraphQLErrors` 形状 */
  errors?: GraphQLErrorLike[];
  networkError?: { message?: string } | null;
  cause?: { message?: string } | null;
}

const ALREADY_RESOLVED_MESSAGE = 'Review not found or already resolved';
const NOT_AUTHENTICATED_MESSAGE = 'Not authenticated';
const VALIDATION_CODE = 'BAD_USER_INPUT';

function pushGraphQLErrors(
  list: GraphQLErrorLike[] | ReadonlyArray<GraphQLErrorLike> | undefined,
  messages: string[],
  codes: string[],
): void {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (typeof item?.message === 'string') messages.push(item.message);
    const code = item?.extensions?.code;
    if (typeof code === 'string') codes.push(code);
  }
}

function collectMessages(error: unknown): { messages: string[]; codes: string[] } {
  const messages: string[] = [];
  const codes: string[] = [];
  if (!error || typeof error !== 'object') return { messages, codes };
  // Apollo Client v4：GraphQL 错误是 CombinedGraphQLErrors，仅暴露 `.errors`（无 `.graphQLErrors`）
  if (CombinedGraphQLErrors.is(error)) {
    pushGraphQLErrors(error.errors, messages, codes);
  }
  const candidate = error as ErrorLike;
  if (typeof candidate.message === 'string') messages.push(candidate.message);
  pushGraphQLErrors(candidate.graphQLErrors, messages, codes);
  pushGraphQLErrors(candidate.errors, messages, codes);
  if (typeof candidate.networkError?.message === 'string') messages.push(candidate.networkError.message);
  if (typeof candidate.cause?.message === 'string') messages.push(candidate.cause.message);
  return { messages, codes };
}

/** 错误码（用于结构化日志，不包含正文）：GraphQL extensions.code 或网络/未知 */
export function reviewSubmitErrorCode(error: unknown): string {
  const { codes } = collectMessages(error);
  if (codes.length > 0) return codes[0];
  if (error && typeof error === 'object' && (error as ErrorLike).networkError) return 'NETWORK_ERROR';
  return 'UNKNOWN';
}

/**
 * 提交错误分流（逐字匹配服务端文案）：
 * - `Review not found or already resolved` → `already-resolved`（转只读 + 保留草稿）
 * - `BAD_USER_INPUT` / 含该 code → `validation`（展示服务端文案 + 保留输入）
 * - `Not authenticated` → `auth`（全局拦截已清凭据）
 * - 其余网络 / 未知 → `retryable`
 */
export function classifyReviewSubmitError(error: unknown): ReviewSubmitErrorKind {
  const { messages, codes } = collectMessages(error);
  if (messages.some((message) => message.includes(ALREADY_RESOLVED_MESSAGE))) return 'already-resolved';
  if (codes.includes(VALIDATION_CODE)) return 'validation';
  if (messages.some((message) => message.includes(NOT_AUTHENTICATED_MESSAGE))) return 'auth';
  if (messages.some((message) => message.includes(VALIDATION_CODE))) return 'validation';
  return 'retryable';
}

/** 提交失败的面向用户提示（主干为服务端文案 + 动作提示） */
export function reviewSubmitErrorMessage(error: unknown): string {
  const { messages } = collectMessages(error);
  const raw = messages.find((message) => message.trim() !== '')?.trim();
  const kind = classifyReviewSubmitError(error);
  if (kind === 'already-resolved') {
    return '评审已结束，服务端已收敛为最终结论；你的批注已保留，可复制保存。';
  }
  if (kind === 'validation') {
    return `${raw ?? '提交内容不符合要求'}；批注已保留，请修改后重试。`;
  }
  if (kind === 'auth') {
    return '登录状态已失效，请重新登录；批注已保留。';
  }
  return `${raw ?? '网络异常'}；批注已保留，可重试。`;
}

/** 保护态「复制批注」的纯文本清单；空草稿返回空串 */
export function formatReviewDraftAsText(
  draft: Pick<ReviewDraftState, 'fileReviews' | 'summary'>,
  files: string[],
): string {
  const lines: string[] = [];
  for (const file of files) {
    const comments = draft.fileReviews[file];
    if (!Array.isArray(comments) || comments.length === 0) continue;
    lines.push(`文件：${file}`);
    comments.forEach((comment: ReviewComment, index: number) => {
      lines.push(`  ${index + 1}. ${annotationAnchorLabel(comment.anchor)}：${comment.body.trim()}`);
    });
  }
  const summary = draft.summary.trim();
  if (summary !== '') {
    if (lines.length > 0) lines.push('');
    lines.push(`总体意见：${summary}`);
  }
  return lines.join('\n');
}

/** 草稿是否存在可提交内容（批注或总体意见） */
export function hasReviewDraftContent(
  draft: Pick<ReviewDraftState, 'fileReviews' | 'summary'> | null | undefined,
): boolean {
  if (!draft) return false;
  if (typeof draft.summary === 'string' && draft.summary.trim() !== '') return true;
  return Object.values(draft.fileReviews).some(
    (comments) => Array.isArray(comments) && comments.some((comment) => comment.body.trim() !== ''),
  );
}
