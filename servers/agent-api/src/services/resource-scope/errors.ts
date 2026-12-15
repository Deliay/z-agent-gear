export type ResourceScopeErrorCode =
  | 'NOT_FOUND'
  | 'RESOURCE_SCOPE_NOT_ROOT'
  | 'RESOURCE_SCOPE_CONTROLLER_MISMATCH'
  | 'INVALID_STATE'
  | 'FORBIDDEN';

export class ResourceScopeError extends Error {
  readonly code: ResourceScopeErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(code: ResourceScopeErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ResourceScopeError';
    this.code = code;
    this.details = details;
  }
}
