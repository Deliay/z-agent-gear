import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../models/user.js', () => ({
  User: {
    findById: () => ({
      select: () => ({
        lean: async () => ({ displayName: 'Test User' }),
      }),
    }),
  },
}));
import { BotToolRegistry, READ_ONLY_CONTROL_PLANE_TOOLS } from './bot-tool-registry.js';
import { handleBotControlPlaneToolsMcpRequest } from './bot-control-plane-tools.js';
import { customToolService } from '../custom-tool-service.js';
import { runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';

const baseWs: WorkspaceContext = {
  id: '507f1f77bcf86cd7994390b1',
  tenantId: '507f1f77bcf86cd7994390a1',
  type: 'global',
  role: 'developer',
  readOnly: true,
  globalWorkspaceId: '507f1f77bcf86cd7994390b1',
};

describe('BotToolRegistry', () => {
  let registry: BotToolRegistry;

  beforeEach(() => {
    registry = new BotToolRegistry();
  });

  it('exposes 7 default groups + bot_memory + reserved browser', () => {
    const groups = registry.listGroups();
    const defaults = groups.filter((g) => g.defaultEnabled).map((g) => g.key);
    expect(defaults).toEqual([
      'control_plane',
      'knowledge_base',
      'workflow_admin',
      'workgroup',
      'cloud_host',
      'valut',
      'custom_tools',
    ]);
    expect(groups.some((g) => g.key === 'bot_memory')).toBe(true);
    expect(groups.find((g) => g.key === 'browser')?.reserved).toBe(true);
  });

  it('blocks write tools (including custom/KB write) with READ_ONLY_WORKSPACE when user workspace is readOnly', async () => {
    registry.setWorkspaceResolver(async () => baseWs);
    const writeExec = vi.fn().mockResolvedValue({ ok: true });
    const readExec = vi.fn().mockResolvedValue({ items: [1, 2] });

    registry.registerToolGroup(
      {
        key: 'test_group',
        label: 'Test',
        description: 'Test',
        defaultEnabled: false,
        reserved: false,
      },
      async () => [
        {
          name: 'kb_write_test',
          group: 'test_group',
          description: 'write',
          inputSchema: { type: 'object', properties: {} },
          write: true,
          approval: 'never',
          execute: writeExec,
        },
        {
          name: 'kb_read_test',
          group: 'test_group',
          description: 'read',
          inputSchema: { type: 'object', properties: {} },
          write: false,
          approval: 'never',
          execute: readExec,
        },
      ],
    );

    const ctx = {
      initiatorUserId: '507f1f77bcf86cd7994390c1',
      workspaceId: baseWs.id,
      sessionId: '507f1f77bcf86cd7994390d1',
      botId: '507f1f77bcf86cd7994390e1',
      scope: 'WORKSPACE' as const,
      runtimeMode: 'HOSTED' as const,
    };

    const tools = await registry.resolveToolsForBot(['test_group'], ctx);
    expect(tools.map((t) => t.name)).toContain('kb_write_test');

    const denied = await registry.executeTool(tools, 'kb_write_test', {}, ctx);
    expect(denied.isError).toBe(true);
    expect(denied.code).toBe('READ_ONLY_WORKSPACE');
    expect(denied.message).toBe('global workspace is read-only');
    expect(writeExec).not.toHaveBeenCalled();

    const allowed = await registry.executeTool(tools, 'kb_read_test', {}, ctx);
    expect(allowed.isError).toBe(false);
    expect(allowed.output).toEqual({ items: [1, 2] });
    expect(readExec).toHaveBeenCalledTimes(1);
  });

  it('allows write tools for writable workspace context', async () => {
    registry.setWorkspaceResolver(async () => ({ ...baseWs, type: 'normal', role: 'admin', readOnly: false }));
    const writeExec = vi.fn().mockResolvedValue({ created: true });
    registry.registerToolGroup(
      { key: 'ext', label: 'Ext', description: 'Ext', defaultEnabled: false, reserved: false },
      async () => [
        {
          name: 'ext_create',
          group: 'ext',
          description: 'create',
          inputSchema: { type: 'object', properties: {} },
          write: true,
          approval: 'never',
          execute: writeExec,
        },
      ],
    );
    const ctx = {
      initiatorUserId: '507f1f77bcf86cd7994390c1',
      workspaceId: baseWs.id,
      sessionId: 's1',
      botId: 'b1',
      scope: 'WORKSPACE' as const,
      runtimeMode: 'HOSTED' as const,
    };
    const tools = await registry.resolveToolsForBot(['ext'], ctx);
    const res = await registry.executeTool(tools, 'ext_create', { a: 1 }, ctx);
    expect(res.isError).toBe(false);
    expect(res.output).toEqual({ created: true });
  });

  it('marks get_workflow_run read-only and exposes full inputSchema + readOnly denial in bot-control-plane-tools', async () => {
    expect(READ_ONLY_CONTROL_PLANE_TOOLS.has('get_workflow_run')).toBe(true);
    expect(READ_ONLY_CONTROL_PLANE_TOOLS.has('get_workflow_instance')).toBe(false);

    const listResp = await handleBotControlPlaneToolsMcpRequest(
      { userId: '507f1f77bcf86cd7994390c1', sessionId: 's1' },
      { method: 'tools/list' },
    );
    const listed = (listResp.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> }).tools;
    const createSessTool = listed.find((t) => t.name === 'create_session');
    expect(createSessTool).toBeDefined();
    expect(Object.keys(createSessTool!.inputSchema.properties).length).toBeGreaterThan(0);

    const denied = await runWithWorkspace(baseWs, () =>
      handleBotControlPlaneToolsMcpRequest(
        { userId: '507f1f77bcf86cd7994390c1', sessionId: 's1' },
        { method: 'tools/call', params: { name: 'create_session', arguments: {} } },
      ),
    );
    expect(denied.error).toEqual({
      code: 'READ_ONLY_WORKSPACE',
      message: 'global workspace is read-only',
    });
  });

  it('marks instantiateWorkflow* as write:true and uses HTTP method for custom_tools aliases', async () => {
    registry.setWorkspaceResolver(async () => baseWs);
    const ctx = {
      initiatorUserId: '507f1f77bcf86cd7994390c1',
      workspaceId: baseWs.id,
      sessionId: 's1',
      botId: 'b1',
      scope: 'WORKSPACE' as const,
      runtimeMode: 'HOSTED' as const,
    };

    const controlPlaneTools = await registry.resolveToolsForBot(['control_plane'], ctx);
    const wfRun = controlPlaneTools.find((t) => t.name === 'get_workflow_run');
    expect(wfRun?.write).toBe(false);

    const adminTools = await registry.resolveToolsForBot(['workflow_admin'], ctx);
    for (const name of [
      'instantiateWorkflowFromTemplate',
      'instantiateWorkflowFromConfigured',
      'instantiateWorkflowFromContent',
    ]) {
      expect(adminTools.find((t) => t.name === name)?.write).toBe(true);
    }

    const listSpy = vi.spyOn(customToolService, 'listForMcp').mockResolvedValue([
      {
        id: 'tool-0001-1111aaaa',
        name: '读取别名',
        description: null,
        type: 'http',
        args: [],
        prompt: null,
        http: { method: 'GET' },
        workspaceId: baseWs.id,
        createdBy: ctx.initiatorUserId,
      },
      {
        id: 'tool-0002-2222bbbb',
        name: '写入别名',
        description: null,
        type: 'http',
        args: [],
        prompt: null,
        http: { method: 'POST' },
        workspaceId: baseWs.id,
        createdBy: ctx.initiatorUserId,
      },
      {
        id: 'tool-0003-3333cccc',
        name: 'safe_prompt',
        description: null,
        type: 'prompt',
        args: [],
        prompt: [],
        http: null,
        workspaceId: baseWs.id,
        createdBy: ctx.initiatorUserId,
      },
    ] as never);
    try {
      const customTools = await registry.resolveToolsForBot(['custom_tools'], ctx);
      const byName = new Map(customTools.map((t) => [t.name, t.write]));
      expect(byName.get('ct-1111aaaa')).toBe(false);
      expect(byName.get('ct-2222bbbb')).toBe(true);
      expect(byName.get('safe_prompt')).toBe(false);
    } finally {
      listSpy.mockRestore();
    }
  });
});
