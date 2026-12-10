import { describe, it, expect } from 'vitest';
import {
  CONTROL_PLANE_SERVER_NAME,
  SESSION_MAX,
  cleanupExpiredSessions,
  createControlPlaneServer,
  resetSessions,
  sessionCount,
} from './server.js';
import { MCP_TOOL_DEFINITIONS, MCP_TOOL_NAMES, isKnownTool } from './tools.js';
import type { ControlPlaneAuth } from './types.js';

const auth: ControlPlaneAuth = {
  patId: 'p1',
  userId: 'u1',
  tenantId: 't1',
  workspaceIds: ['w1'],
  scopes: ['SESSIONS_READ'],
};

describe('T-CPMCP7 MCP server/会话生命周期', () => {
  it('注册 10 个工具且名称与契约一致', () => {
    const server = createControlPlaneServer(auth);
    const registered = Object.keys(
      (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools,
    );
    expect(registered.sort()).toEqual([...MCP_TOOL_NAMES].sort());
    expect(registered).toHaveLength(10);
  });

  it('工具名清单与 contracts/control-plane-mcp.md 表格逐字一致', () => {
    expect(MCP_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
      'list_workspaces',
      'list_controllers',
      'list_sessions',
      'get_session_summary',
      'list_workflows',
      'get_workflow_run',
      'create_session',
      'send_session_message',
      'trigger_workflow',
      'dispatch_workgroup_task',
    ]);
    expect(isKnownTool('not_exists')).toBe(false);
  });

  it('单进程会话上限 500；空表清理为 0；reset 幂等', () => {
    expect(SESSION_MAX).toBe(500);
    expect(CONTROL_PLANE_SERVER_NAME).toBe('agent-gear-control-plane');
    expect(cleanupExpiredSessions()).toBe(0);
    resetSessions();
    expect(sessionCount()).toBe(0);
  });
});
