import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('./service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./service.js')>();
  return {
    ...actual,
    workgroupService: {
      assertMemberScope: vi.fn(async () => undefined),
      createMember: vi.fn(async () => ({
        slug: 'dev',
        agentConfig: null,
        worktreeMode: 'INHERIT',
        worktreeScope: null,
      })),
      destroyMember: vi.fn(async () => ({ ok: true })),
      getGroupControllerId: vi.fn(async () => 'ctrl-1'),
      getGroupSummary: vi.fn(async () => ({ id: 'wg-1', name: 'Alpha', status: 'ACTIVE' })),
      listMemberRuntime: vi.fn(async () => [
        {
          id: 'm-1',
          slug: 'dev',
          kind: 'MEMBER',
          subject: '开发',
          state: 'ACTIVE',
          sessionStatus: 'idling',
          lastSessionActivityAt: '2026-12-12T08:00:00.000Z',
          statusSubject: '进行中',
          statusDescription: '实现 API',
          statusUpdatedAt: '2026-12-12T07:58:00.000Z',
          idleActionCount: 1,
          idleActionAt: '2026-12-12T08:01:20.000Z',
          idleStalled: false,
          failReason: null,
        },
      ]),
    },
  };
});

vi.mock('./harness-capability.js', () => ({
  listAvailableHarnesses: vi.fn(async () => [{ id: 'opencode', label: 'OpenCode' }]),
  getHarnessOptions: vi.fn(async () => ({
    harness: 'opencode',
    modes: [],
    models: [],
    defaultModeId: null,
    defaultModelId: null,
  })),
}));

const { workgroupService } = await import('./service.js');
const { listAvailableHarnesses, getHarnessOptions } = await import('./harness-capability.js');
const { callWorkgroupOrchestratorTool, handleWorkgroupOrchestratorToolsMcpRequest } = await import(
  './orchestrator-tools.js'
);

const ORCHESTRATOR_CALLER = {
  userId: 'user-1',
  sessionId: 'sess-1',
  workgroup: { workgroupId: 'wg-1', memberSlug: 'orchestrator' },
};

function parse(result: unknown): { text: unknown; isError?: boolean } {
  const content = (result as { content: Array<{ text: string }> }).content[0];
  return {
    text: JSON.parse(content.text),
    isError: (result as { isError?: boolean }).isError,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('agent-workgroup-orchestrator-tools 契约（T-WGMCP12~16）', () => {
  it('tools/list 声明 role_create / role_destroy / harness_list / harness_options / members_list', async () => {
    const outcome = await handleWorkgroupOrchestratorToolsMcpRequest(ORCHESTRATOR_CALLER, {
      method: 'tools/list',
    });
    const tools = (outcome.result as { tools: Array<{ name: string; inputSchema: never }> }).tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      'role_create',
      'role_destroy',
      'harness_list',
      'harness_options',
      'members_list',
    ]);
    const roleCreate = tools.find((tool) => tool.name === 'role_create')!;
    const schema = roleCreate.inputSchema as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(Object.keys(schema.properties)).toEqual([
      'slug',
      'subject',
      'initial_prompt',
      'acp_server_type',
      'mode_id',
      'model_id',
      'worktree_mode',
    ]);
    expect(schema.required).toEqual(['slug', 'subject', 'initial_prompt']);
    const harnessOptions = tools.find((tool) => tool.name === 'harness_options')!;
    expect((harnessOptions.inputSchema as { required: string[] }).required).toEqual(['harness']);
  });

  it('T-WGMCP1~3: members_list 返回 group + 运行态成员（与详情读模型同源、不含消息正文）', async () => {
    const result = await callWorkgroupOrchestratorTool(ORCHESTRATOR_CALLER, 'members_list', {});
    expect(workgroupService.listMemberRuntime).toHaveBeenCalledWith('wg-1');
    expect(result).toEqual({
      group: { id: 'wg-1', name: 'Alpha', status: 'ACTIVE' },
      members: [
        {
          slug: 'dev',
          kind: 'MEMBER',
          subject: '开发',
          state: 'ACTIVE',
          sessionStatus: 'idling',
          lastSessionActivityAt: '2026-12-12T08:00:00.000Z',
          statusSubject: '进行中',
          statusDescription: '实现 API',
          statusUpdatedAt: '2026-12-12T07:58:00.000Z',
          idleActionCount: 1,
          idleActionAt: '2026-12-12T08:01:20.000Z',
          idleStalled: false,
          failReason: null,
        },
      ],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('body');
    expect(serialized).not.toContain('messages');
  });

  it('harness_list 仅作用于本工作组控制器', async () => {
    const result = await callWorkgroupOrchestratorTool(ORCHESTRATOR_CALLER, 'harness_list', {});
    expect(result).toEqual({ harnesses: [{ id: 'opencode', label: 'OpenCode' }] });
    expect(workgroupService.getGroupControllerId).toHaveBeenCalledWith('user-1', 'wg-1');
    expect(listAvailableHarnesses).toHaveBeenCalledWith('user-1', 'ctrl-1');
  });

  it('harness_options 透传 harness 并委托能力适配', async () => {
    const result = await callWorkgroupOrchestratorTool(ORCHESTRATOR_CALLER, 'harness_options', {
      harness: 'opencode',
    });
    expect(result).toMatchObject({ harness: 'opencode' });
    expect(getHarnessOptions).toHaveBeenCalledWith('user-1', 'ctrl-1', 'opencode');
  });

  it('role_create 透传三项成员配置（缺省 = undefined）', async () => {
    await callWorkgroupOrchestratorTool(ORCHESTRATOR_CALLER, 'role_create', {
      slug: 'dev',
      subject: '开发',
      initial_prompt: '实现',
      acp_server_type: 'kimi_code',
      mode_id: '',
      model_id: '',
    });
    expect(workgroupService.createMember).toHaveBeenCalledWith('user-1', 'wg-1', {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
      acpServerType: 'kimi_code',
      modeId: '',
      modelId: '',
      worktreeMode: undefined,
    });

    await callWorkgroupOrchestratorTool(ORCHESTRATOR_CALLER, 'role_create', {
      slug: 'qa',
      subject: '测试',
      initial_prompt: '回归',
    });
    expect(workgroupService.createMember).toHaveBeenLastCalledWith('user-1', 'wg-1', {
      slug: 'qa',
      subject: '测试',
      initialPrompt: '回归',
      acpServerType: undefined,
      modeId: undefined,
      modelId: undefined,
      worktreeMode: undefined,
    });
  });

  it('role_create 回显 agent_config（MCP wire snake_case，契约 §3.2.3）', async () => {
    const inherit = await callWorkgroupOrchestratorTool(ORCHESTRATOR_CALLER, 'role_create', {
      slug: 'dev',
      subject: '开发',
      initial_prompt: '实现',
    });
    expect(inherit).toEqual({
      slug: 'dev',
      agent_config: null,
      worktree_mode: 'INHERIT',
      worktree_scope: null,
    });
    expect(inherit).not.toHaveProperty('agentConfig');

    vi.mocked(workgroupService.createMember).mockResolvedValueOnce({
      slug: 'kimi',
      agentConfig: { acpServerType: 'kimi_code', modeId: '', modelId: 'mimo' },
      worktreeMode: 'ISOLATED',
      worktreeScope: 'MEMBER_ISOLATED',
    } as never);
    const overridden = await callWorkgroupOrchestratorTool(ORCHESTRATOR_CALLER, 'role_create', {
      slug: 'kimi',
      subject: 'Kimi',
      initial_prompt: '实现',
      acp_server_type: 'kimi_code',
      mode_id: '',
      model_id: 'mimo',
      worktree_mode: 'ISOLATED',
    });
    expect(overridden).toEqual({
      slug: 'kimi',
      agent_config: { acpServerType: 'kimi_code', modeId: '', modelId: 'mimo' },
      worktree_mode: 'ISOLATED',
      worktree_scope: 'MEMBER_ISOLATED',
    });
  });

  it('role_create 透传 worktree_mode 并回显生效范围（T-WGWTM）', async () => {
    vi.mocked(workgroupService.createMember).mockResolvedValueOnce({
      slug: 'shared',
      agentConfig: null,
      worktreeMode: 'INHERIT',
      worktreeScope: 'GROUP_SHARED',
    } as never);
    const result = await callWorkgroupOrchestratorTool(ORCHESTRATOR_CALLER, 'role_create', {
      slug: 'shared',
      subject: '共享',
      initial_prompt: '实现',
      worktree_mode: 'INHERIT',
    });
    expect(workgroupService.createMember).toHaveBeenLastCalledWith('user-1', 'wg-1', {
      slug: 'shared',
      subject: '共享',
      initialPrompt: '实现',
      acpServerType: undefined,
      modeId: undefined,
      modelId: undefined,
      worktreeMode: 'INHERIT',
    });
    expect(result).toMatchObject({
      worktree_mode: 'INHERIT',
      worktree_scope: 'GROUP_SHARED',
    });
  });

  it('harness_options 缺 harness → INVALID_PARAMS（isError）', async () => {
    const outcome = await handleWorkgroupOrchestratorToolsMcpRequest(ORCHESTRATOR_CALLER, {
      method: 'tools/call',
      params: { name: 'harness_options', arguments: {} },
    });
    expect(parse(outcome.result)).toMatchObject({
      isError: true,
      text: { code: 'INVALID_PARAMS' },
    });
  });

  it('非编排者 / 无作用域 → FORBIDDEN / SCOPE_REQUIRED', async () => {
    await expect(
      callWorkgroupOrchestratorTool(
        { ...ORCHESTRATOR_CALLER, workgroup: { workgroupId: 'wg-1', memberSlug: 'dev' } },
        'harness_list',
        {},
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      callWorkgroupOrchestratorTool({ userId: 'user-1', sessionId: 'sess-1' }, 'harness_list', {}),
    ).rejects.toMatchObject({ code: 'SCOPE_REQUIRED' });
  });

  it('探测失败错误码与可用清单经 isError 文本透出', async () => {
    const { WorkgroupError } = await import('./service.js');
    vi.mocked(getHarnessOptions).mockRejectedValueOnce(
      new WorkgroupError('HARNESS_NOT_AVAILABLE', 'harness「nope」不可用', {
        availableHarnesses: ['opencode'],
      }),
    );
    const outcome = await handleWorkgroupOrchestratorToolsMcpRequest(ORCHESTRATOR_CALLER, {
      method: 'tools/call',
      params: { name: 'harness_options', arguments: { harness: 'nope' } },
    });
    expect(parse(outcome.result)).toMatchObject({
      isError: true,
      text: { code: 'HARNESS_NOT_AVAILABLE', availableHarnesses: ['opencode'] },
    });
  });
});
