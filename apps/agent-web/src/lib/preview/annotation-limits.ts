/** 批注正文长度上限（与后端 session-review-validation SESSION_REVIEW_MAX_TEXT_CHARS 逐字一致） */
export const MAX_ANNOTATION_BODY_LENGTH = 10_000;

export interface AnnotationBodyValidation {
  ok: boolean;
  /** trim 后的 Unicode 码点长度（emoji / 中文按码点计数） */
  length: number;
  limit: number;
}

/**
 * 校验批注正文：先 trim，再按码点计数；空内容或超过 10,000 均不可提交。
 * 不截断、不清空原始输入，由调用方保留草稿原文。
 */
export function validateAnnotationBody(body: string): AnnotationBodyValidation {
  const trimmed = body.trim();
  const length = [...trimmed].length;
  return {
    ok: length > 0 && length <= MAX_ANNOTATION_BODY_LENGTH,
    length,
    limit: MAX_ANNOTATION_BODY_LENGTH,
  };
}
