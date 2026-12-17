import type { z } from 'zod';
import type { PatScope } from '../../models/personal-access-token.js';

/** 控制面工具鉴权载荷（PAT 校验命中后构造，不含原文）。 */
export interface ControlPlaneAuth {
  patId: string;
  userId: string;
  tenantId: string;
  workspaceIds: string[];
  scopes: PatScope[];
}

export const TOOL_ERROR_CODES = [
  'SCOPE_DENIED',
  'WORKSPACE_NOT_FOUND',
  'WORKING_DIRECTORY_NOT_FOUND',
  'VALIDATION_ERROR',
  'SESSION_NOT_FOUND',
  'RESOURCE_NOT_FOUND',
  'READ_ONLY_WORKSPACE',
  'INTERNAL_ERROR',
] as const;
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

/** 可见工作区投影（allowlist ∩ 用户实时可见集）。 */
export interface WorkspaceScope {
  id: string;
  name: string;
  type: 'global' | 'normal';
  myRole: 'admin' | 'developer';
  readOnly: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  /** 所需 scope；`null` = 无门控（list_workspaces） */
  requiredScope: PatScope | null;
  inputSchema: Record<string, z.ZodTypeAny>;
  handler: (auth: ControlPlaneAuth, args: Record<string, unknown>) => Promise<unknown>;
}

/** 进程内 MCP 会话条目（Mcp-Session-Id → transport/server/auth）。 */
export interface ControlPlaneSession {
  sessionId: string;
  patId: string;
  auth: ControlPlaneAuth;
  lastActiveAt: number;
}
