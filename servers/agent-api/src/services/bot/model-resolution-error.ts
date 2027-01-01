export type ModelResolutionErrorCode = 'MODEL_NOT_FOUND' | 'MODEL_NOT_PRICED' | 'MODEL_UNAVAILABLE';

/**
 * Bot 默认模型解析失败分类（message 恒等于 code，供 GraphQL/日志/单测稳定断言）。
 */
export class ModelResolutionError extends Error {
  readonly code: ModelResolutionErrorCode;

  constructor(code: ModelResolutionErrorCode) {
    super(code);
    this.name = 'ModelResolutionError';
    this.code = code;
  }
}
