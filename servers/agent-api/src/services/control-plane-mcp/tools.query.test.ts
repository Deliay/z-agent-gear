import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ControlPlaneAuth } from './types.js';

const mocks = vi.hoisted(() => ({
  runInWorkspace: vi.fn(),
  runInAllowedWorkspaces: vi.fn(),
  resolveVisibleAllowlist: vi.fn(),
  resolveResourceWorkspace: vi.fn(),
  assertWorkspaceAllowed: vi.fn(),
  sessionFindAll: vi.fn(),
  sessionFindById: vi.fn(),
  sessionGetMessages: vi.fn(),
  configuredList: vi.fn(),
  instanceFindById: vi.fn(),
}));

vi.mock('./workspace-scope.js', () => ({
  runInWorkspace: mocks.runInWorkspace,
  runInAllowedWorkspaces: mocks.runInAllowedWorkspaces,
  resolveVisibleAllowlist: mocks.resolveVisibleAllowlist,
  resolveResourceWorkspace: mocks.resolveResourceWorkspace,
  assertWorkspaceAllowed: mocks.assertWorkspaceAllowed,
  toAuthenticatedUser: vi.fn(),
}));

vi.mock('../session.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../session.js')>();
  return {
    ...actual,
    sessionService: {
      findAllByUser: mocks.sessionFindAll,
      findById: mocks.sessionFindById,
      getMessages: mocks.sessionGetMessages,
    },
  };
});

vi.mock('../workflow/configured.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workflow/configured.js')>();
  return {
    ...actual,
    configuredWorkflowService: { listForUser: mocks.configuredList },
  };
});

vi.mock('../workflow/instance.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workflow/instance.js')>();
  return {
    ...actual,
    workflowInstanceService: { findById: mocks.instanceFindById },
  };
});

import { executeTool } from './tools.js';
import { decodeSessionCursor } from '../session.js';

const WS_A = '507f1f77bcf86cd799439011';
const WS_B = '507f1f77bcf86cd799439012';
const auth: ControlPlaneAuth = {
  patId: 'p1',
  userId: 'u1',
  tenantId: 't1',
  workspaceIds: [WS_A, WS_B],
  scopes: ['SESSIONS_READ', 'WORKFLOWS_READ'],
};

function acrossWorkspaces<T>() {
  return async (_auth: unknown, fn: (ctx: { id: string }) => Promise<T>) => [
    { workspace: { id: WS_A }, value: await fn({ id: WS_A }) },
    { workspace: { id: WS_B }, value: await fn({ id: WS_B }) },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.runInWorkspace.mockImplementation(
    async (_auth: unknown, id: string, fn: (ctx: { id: string }) => Promise<unknown>) => fn({ id }),
  );
});

describe('T-CPMCPQ 查询工具', () => {
  it('T-CPMCPQ3 list_sessions 跨工作区合并按 (createdAt,_id) 稳定排序并返回复合游标', async () => {
    const createdAt = '2026-12-10T00:00:00.000Z';
    mocks.runInAllowedWorkspaces.mockImplementation(acrossWorkspaces());
    mocks.sessionFindAll
      .mockResolvedValueOnce([
        {
          id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          title: WS_A,
          status: 'idling',
          controllerId: 'c1',
          acpServerType: 'opencode',
          controllerWorkspaceId: 'pw1',
          createdAt,
          updatedAt: createdAt,
          endedAt: null,
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
          title: WS_B,
          status: 'idling',
          controllerId: 'c1',
          acpServerType: 'opencode',
          controllerWorkspaceId: 'pw1',
          createdAt,
          updatedAt: createdAt,
          endedAt: null,
        },
      ]);

    const result = await executeTool({ ...auth, scopes: ['SESSIONS_READ'] }, 'list_sessions', { limit: 2 });
    expect(result.error).toBeUndefined();
    const data = result.data as { items: Array<{ id: string }>; nextCursor: string | null };
    expect(data.items.map((item) => item.id)).toEqual([
      'bbbbbbbbbbbbbbbbbbbbbbbb',
      'aaaaaaaaaaaaaaaaaaaaaaaa',
    ]);
    expect(data.nextCursor).toBeTruthy();
    const cursor = decodeSessionCursor(data.nextCursor!)!;
    expect(String(cursor.id)).toBe('aaaaaaaaaaaaaaaaaaaaaaaa');
    expect(cursor.createdAt.toISOString()).toBe(createdAt);
  });

  it('T-CPMCPQ3 list_sessions 越界 limit → VALIDATION_ERROR', async () => {
    const result = await executeTool(auth, 'list_sessions', { limit: 101 });
    expect(result.error?.code).toBe('VALIDATION_ERROR');
  });

  it('T-CPMCPQ4 get_session_summary 消息 text ≤500 且不含附件/base64', async () => {
    mocks.resolveResourceWorkspace.mockResolvedValue(WS_A);
    mocks.sessionFindById.mockResolvedValue({
      id: '507f1f77bcf86cd799439099',
      title: 'title',
      status: 'running',
      controllerId: 'c1',
      acpServerType: 'opencode',
      controllerWorkspaceId: 'pw1',
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
      endedAt: null,
    });
    mocks.sessionGetMessages.mockResolvedValue([
      {
        id: 'm1',
        direction: 'input',
        type: 'image',
        content: { text: 'x'.repeat(800) },
        metadata: JSON.stringify({
          parts: [
            { type: 'text', text: 'y'.repeat(800) },
            { type: 'image', mimeType: 'image/png', data: 'BASE64DATA' },
          ],
        }),
        createdAt: '2026-12-10T00:00:00.000Z',
      },
    ]);

    const result = await executeTool(auth, 'get_session_summary', { sessionId: '507f1f77bcf86cd799439099' });
    expect(result.error).toBeUndefined();
    const data = result.data as { messages: Array<{ text: string }> };
    expect(data.messages[0].text.length).toBeLessThanOrEqual(500);
    expect(JSON.stringify(data)).not.toContain('BASE64DATA');
  });

  it('T-CPMCPQ4 越界会话统一 SESSION_NOT_FOUND', async () => {
    mocks.resolveResourceWorkspace.mockResolvedValue(null);
    const result = await executeTool(auth, 'get_session_summary', {
      sessionId: '507f1f77bcf86cd799439099',
    });
    expect(result.error?.code).toBe('SESSION_NOT_FOUND');
  });

  it('T-CPMCPQ5 list_workflows 仅 allowlist 并附 workspaceId / cursor', async () => {
    const createdAt = '2026-12-10T00:00:00.000Z';
    mocks.runInAllowedWorkspaces.mockImplementation(acrossWorkspaces());
    mocks.configuredList
      .mockResolvedValueOnce([{ _id: 'aaaaaaaaaaaaaaaaaaaaaaaa', name: WS_A, controllerId: 'c1', sourceKind: 'PLATFORM', createdAt }])
      .mockResolvedValueOnce([{ _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', name: WS_B, controllerId: 'c1', sourceKind: 'PLATFORM', createdAt }]);
    const result = await executeTool(auth, 'list_workflows', { limit: 2 });
    const data = result.data as {
      items: Array<{ id: string; workspaceId: string }>;
      nextCursor: string | null;
    };
    expect(data.items.map((item) => item.workspaceId)).toEqual([WS_B, WS_A]);
    expect(data.nextCursor).toBeTruthy();
  });

  it('T-CPMCPQ5 get_workflow_run 返回节点状态/打回/失败信息（无事件数组）', async () => {
    mocks.resolveResourceWorkspace.mockResolvedValue(WS_A);
    mocks.instanceFindById.mockResolvedValue({
      _id: 'i1',
      name: 'run',
      controllerId: 'c1',
      workspaceId: 'pw1',
      createdAt: '2026-12-10T00:00:00.000Z',
      finishedAt: null,
      nodes: [
        {
          nodeId: 'n1',
          nodeKey: 'input',
          type: 'HUMAN',
          name: '输入',
          status: 'DONE',
          stage: 's1',
          dependsOn: [],
          reworkCount: 1,
          rejectInfo: { reason: 'r', fromNodeId: 'n2', at: '2026-12-10T00:00:00.000Z' },
        },
        {
          nodeId: 'n2',
          nodeKey: 'exec',
          type: 'AI',
          name: '执行',
          status: 'FAILED',
          stage: 's1',
          dependsOn: ['n1'],
          reworkCount: 0,
          failInfo: { reason: 'f', source: 'SESSION_STUCK', at: '2026-12-10T00:00:00.000Z' },
        },
      ],
    });
    const result = await executeTool(auth, 'get_workflow_run', {
      workflowInstanceId: '507f1f77bcf86cd799439099',
    });
    const data = result.data as {
      status: string;
      nodes: Array<Record<string, unknown>>;
    };
    expect(data.status).toBe('FAILED');
    expect(data.nodes[0].rejectInfo).toMatchObject({ reason: 'r', fromNodeId: 'n2' });
    expect(data.nodes[1].failInfo).toMatchObject({ reason: 'f', source: 'SESSION_STUCK' });
    expect(data).not.toHaveProperty('events');
  });
});
