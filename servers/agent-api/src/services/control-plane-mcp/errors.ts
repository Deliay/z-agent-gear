import { WorkgroupError } from '../workgroup/errors.js';
import type { ToolErrorCode } from './types.js';

/** 工具层错误文案（contracts/control-plane-mcp.md §4，逐字）。 */
export const TOOL_ERROR_MESSAGES: Record<ToolErrorCode, string> = {
  SCOPE_DENIED: 'scope not granted',
  WORKSPACE_NOT_FOUND: 'workspace not found',
  WORKING_DIRECTORY_NOT_FOUND: 'working directory not found',
  VALIDATION_ERROR: 'invalid parameters',
  SESSION_NOT_FOUND: 'session not found',
  RESOURCE_NOT_FOUND: 'resource not found',
  READ_ONLY_WORKSPACE: 'global workspace is read-only',
  INTERNAL_ERROR: 'internal error',
};

export class ControlPlaneError extends Error {
  constructor(
    public readonly code: ToolErrorCode,
    message?: string,
  ) {
    super(message ?? TOOL_ERROR_MESSAGES[code]);
    this.name = 'ControlPlaneError';
  }
}

export function toolErrorMessage(code: ToolErrorCode): string {
  return TOOL_ERROR_MESSAGES[code];
}

/**
 * 服务层异常 → 工具错误码（D15/D22 收敛）：
 * - 全局工作区只读 → `READ_ONLY_WORKSPACE`；
 * - 会话不存在/只读/回滚在途 → `SESSION_NOT_FOUND`；
 * - 工作组 `NOT_FOUND` / `INVALID_STATE`、工作流不存在 → `RESOURCE_NOT_FOUND`；
 * - 未知工具直接由调用方抛 `RESOURCE_NOT_FOUND`；
 * - 其余 → `INTERNAL_ERROR`。
 */
export function toToolError(err: unknown): ControlPlaneError {
  if (err instanceof ControlPlaneError) return err;
  if (err instanceof WorkgroupError) {
    if (err.code === 'NOT_FOUND' || err.code === 'INVALID_STATE') {
      return new ControlPlaneError('RESOURCE_NOT_FOUND');
    }
  }
  // Mongoose 类型转换/校验错误属于参数错误，禁止兜底成 INTERNAL_ERROR
  const errName = (err as { name?: string } | null)?.name;
  if (errName === 'CastError' || errName === 'ValidationError') {
    return new ControlPlaneError('VALIDATION_ERROR');
  }
  const message = err instanceof Error ? err.message : '';
  if (message === 'global workspace is read-only') {
    return new ControlPlaneError('READ_ONLY_WORKSPACE');
  }
  if (
    message === 'Session not found' ||
    message === 'session is ended' ||
    message === 'revert in progress' ||
    message === 'revert_in_progress'
  ) {
    return new ControlPlaneError('SESSION_NOT_FOUND');
  }
  if (
    message === 'Working directory not found' ||
    message.includes('工作目录不存在') ||
    message.includes('工作目录不可用') ||
    message.includes('工作目录无权限')
  ) {
    return new ControlPlaneError('WORKING_DIRECTORY_NOT_FOUND');
  }
  if (
    message === 'Workspace not found' ||
    message === 'workspace not found' ||
    message === 'Controller not found' ||
    message.includes('工作区不存在') ||
    message.includes('不属于该控制器')
  ) {
    return new ControlPlaneError('WORKSPACE_NOT_FOUND');
  }
  if (
    message.includes('工作流不存在') ||
    message.includes('workflow instance not found') ||
    message.includes('工作组不存在')
  ) {
    return new ControlPlaneError('RESOURCE_NOT_FOUND');
  }
  return new ControlPlaneError('INTERNAL_ERROR');
}

/** MCP 工具错误返回形态：`isError: true` + JSON `{code,message}`。 */
export function toolErrorResult(err: ControlPlaneError): {
  content: Array<{ type: 'text'; text: string }>;
  isError: true;
} {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ code: err.code, message: toolErrorMessage(err.code) }),
      },
    ],
    isError: true,
  };
}

/** 工具成功返回形态：结构化 JSON 文本。 */
export function toolSuccessResult(data: unknown): {
  content: Array<{ type: 'text'; text: string }>;
} {
  return { content: [{ type: 'text', text: JSON.stringify(data ?? {}) }] };
}
