import { describe, it, expect } from 'vitest';
import { executeTool } from './tools.js';
import type { ControlPlaneAuth } from './types.js';

const auth: ControlPlaneAuth = {
  patId: 'p1',
  userId: 'u1',
  tenantId: 't1',
  workspaceIds: ['507f1f77bcf86cd799439011'],
  scopes: ['SESSIONS_READ'],
};

describe('T-CPMCP4 scope 矩阵 / 参数校验 / 未知工具', () => {
  it('缺 scope → SCOPE_DENIED', async () => {
    for (const tool of [
      'create_session',
      'send_session_message',
      'trigger_workflow',
      'dispatch_workgroup_task',
      'list_workflows',
      'get_workflow_run',
    ]) {
      const result = await executeTool(auth, tool, {});
      expect(result.error?.code).toBe('SCOPE_DENIED');
    }
  });

  it('未知工具 → RESOURCE_NOT_FOUND', async () => {
    const result = await executeTool(auth, 'not_exists', {});
    expect(result.error?.code).toBe('RESOURCE_NOT_FOUND');
  });

  it('list_sessions limit 越界/非法 status → VALIDATION_ERROR', async () => {
    const over = await executeTool(auth, 'list_sessions', { limit: 101 });
    expect(over.error?.code).toBe('VALIDATION_ERROR');
    const zero = await executeTool(auth, 'list_sessions', { limit: 0 });
    expect(zero.error?.code).toBe('VALIDATION_ERROR');
    const badStatus = await executeTool(auth, 'list_sessions', { status: 'bogus' });
    expect(badStatus.error?.code).toBe('VALIDATION_ERROR');
  });
});
