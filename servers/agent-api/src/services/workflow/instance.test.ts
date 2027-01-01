import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/configured-workflow.js', () => ({
  ConfiguredWorkflow: {
    findOne: vi.fn(),
    findById: vi.fn(),
  },
}));

vi.mock('../../models/working-directory.js', () => ({
  WorkingDirectory: {
    findOne: vi.fn(),
  },
}));

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    create: vi.fn(),
    findOne: vi.fn(),
    find: vi.fn(),
    findById: vi.fn(),
    updateOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
  },
}));

vi.mock('../../models/controller.js', () => ({
  Controller: {
    findOne: vi.fn(),
    findById: vi.fn(),
  },
}));

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../../models/session.js', () => ({
  Session: {
    find: vi.fn(),
  },
}));

vi.mock('../session.js', () => ({
  sessionService: {
    delete: vi.fn(),
    close: vi.fn(),
  },
}));

vi.mock('./engine.js', () => ({
  workflowEngine: {
    transition: vi.fn(),
    transitionSequence: vi.fn(),
    withInstanceLock: vi.fn(),
  },
}));

vi.mock('./compact.js', () => ({
  compactCoordinator: {
    cancelFlowsByInstance: vi.fn(),
  },
}));

vi.mock('./pr-handler-registry.js', () => ({
  prHandlerRegistry: {
    unregisterByInstance: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../working-directory-default-branch.js', () => ({
  resolveWorkingDirectoryDefaultBranch: vi.fn(),
}));

vi.mock('../commit-settings-service.js', () => ({
  commitSettingsService: {
    resolveWorktreeCommitter: vi.fn(),
  },
}));

vi.mock('../resource-scope/service.js', () => ({
  resourceScopeService: {
    resolveRootForCreation: vi.fn(),
    deleteScope: vi.fn(),
  },
}));

import { logger as rootLogger } from '../../observability/logger.js';
import { createTestLogger } from '../../observability/testing.js';

/**
 * 注入 createTestLogger：在被测模块加载前拦截 `rootLogger.child(...)`，把
 * workflow-instance 日志写入内存 sink，断言 `records` 的结构化字段。
 */
const testLog = createTestLogger();
const childSpy = vi
  .spyOn(rootLogger, 'child')
  .mockImplementation((bindings) => testLog.logger.child(bindings));
const { workflowInstanceService, normalizeWorkflowName, normalizeManualFailReason } = await import('./instance.js');
childSpy.mockRestore();

import { workflowEngine } from './engine.js';
import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Controller } from '../../models/controller.js';
import { Session } from '../../models/session.js';
import { sessionService } from '../session.js';
import { compactCoordinator } from './compact.js';
import { getRedisClient } from '../../middleware/redis.js';
import { prHandlerRegistry } from './pr-handler-registry.js';
import { resolveWorkingDirectoryDefaultBranch } from '../working-directory-default-branch.js';
import { commitSettingsService } from '../commit-settings-service.js';
import { resourceScopeService } from '../resource-scope/service.js';
import { runWithWorkspace } from '../workspace-context.js';

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

function leanQuery(result: unknown) {
  const lean = vi.fn().mockResolvedValue(result);
  const select = vi.fn().mockReturnValue({ lean });
  return { lean, select } as never;
}

/** 控制器可用性默认桩（工作流流转门禁） */
function mockControllerStatus(status: string | null) {
  vi.mocked(Controller.findById).mockReturnValue({
    select: () => ({ lean: () => Promise.resolve(status === null ? null : { status }) }),
  } as never);
}

vi.mocked(workflowEngine.withInstanceLock).mockImplementation((async (
  _id: string,
  task: (ctx: { transition: typeof workflowEngine.transition }) => Promise<unknown>,
) => task({ transition: workflowEngine.transition })) as never);

const mockRedis = { get: vi.fn(), del: vi.fn(), publish: vi.fn() };

function makeConfigured(overrides: Record<string, unknown> = {}) {
  return {
    _id: oid('cfg-1'),
    userId: oid('user-1'),
    controllerId: oid('ctrl-1'),
    name: '开发工作流配置',
    nodes: [
      {
        nodeKey: 'requirement',
        type: 'HUMAN',
        name: '产品需求',
        stage: '需求',
        dependsOn: [],
        requiresWorktree: false,
        agentConfig: null,
      },
      {
        nodeKey: 'design',
        type: 'AI',
        name: '技术方案',
        stage: '设计',
        dependsOn: ['requirement'],
        requiresWorktree: true,
        agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: true },
      },
    ],
    ...overrides,
  };
}

function makeWorkspace(overrides: Record<string, unknown> = {}) {
  return {
    _id: oid('ws-1'),
    userId: oid('user-1'),
    controllerId: oid('ctrl-1'),
    name: 'my-project',
    path: '/home/user/project',
    defaultBranch: 'main',
    ...overrides,
  };
}

function makeNodes() {
  return [
    {
      nodeKey: 'requirement',
      type: 'HUMAN' as const,
      name: '产品需求',
      stage: '需求',
      dependsOn: [],
      requiresWorktree: false,
      agentConfig: null,
    },
    {
      nodeKey: 'design',
      type: 'AI' as const,
      name: '技术方案',
      stage: '设计',
      prompts: ['产出技术方案'],
      artifactTitles: ['技术方案文档'],
      dependsOn: ['requirement'],
      requiresWorktree: true,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: true },
    },
  ];
}

function instantiateInput(overrides: Record<string, unknown> = {}) {
  return {
    source: 'CONFIGURED',
    configuredWorkflowId: 'cfg-1',
    controllerId: 'ctrl-1',
    workingDirectoryId: 'ws-1',
    name: '需求A开发',
    nodes: makeNodes(),
    ...overrides,
  };
}

function mockControllerFound() {
  vi.mocked(Controller.findOne).mockReturnValue(
    leanQuery({ _id: oid('ctrl-1'), userId: oid('user-1'), name: 'dev-machine' }),
  );
}

function mockCapabilities(types: string[]) {
  mockRedis.get.mockResolvedValue(
    JSON.stringify({ servers: types.map((t) => ({ type: t, available: true })), checkedAt: new Date().toISOString() }),
  );
}

/** Worktree 命令成功 + 能力探测可用（避免 get mock 覆盖 capabilities）。 */
function mockWorktreeRedis() {
  mockRedis.get.mockImplementation(async (key: string) => {
    if (key.startsWith('git:worktree:add:')) {
      return JSON.stringify({ success: true, worktreePath: '/wt/repo/workflow-x' });
    }
    if (key.startsWith('git:worktree:remove:')) {
      return JSON.stringify({ success: true });
    }
    return JSON.stringify({
      servers: [{ type: 'opencode', available: true }],
      checkedAt: new Date().toISOString(),
    });
  });
}

describe('WorkflowInstanceService.instantiate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    mockControllerFound();
    mockCapabilities(['opencode', 'claude_code']);
    vi.mocked(ConfiguredWorkflow.findOne).mockReturnValue(leanQuery(makeConfigured()));
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace()));
    vi.mocked(resolveWorkingDirectoryDefaultBranch).mockResolvedValue(null);
    vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue(null);
  });

  it('I1: CONFIGURED 正常实例化：节点全量快照落库，首节点 READY，其余 INITIALIZING', async () => {
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);

    await workflowInstanceService.instantiate('user-1', instantiateInput() as never);

    const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as {
      userId: string;
      controllerId: unknown;
      workspaceId: string;
      configuredWorkflowId: string;
      name: string;
      currentNodeNames: string[];
      nodes: {
        nodeId: string;
        nodeKey: string;
        type: string;
        status: string;
        dependsOn: string[];
        reworkCount: number;
        prompts?: string[];
        artifactTitles?: string[];
        agentConfig?: { acpServerType: string };
        requiresWorktree: boolean;
      }[];
    };
    expect(created).toMatchObject({
      userId: 'user-1',
      controllerId: 'ctrl-1',
      workingDirectoryId: 'ws-1',
      configuredWorkflowId: 'cfg-1',
      name: '需求A开发',
      currentNodeNames: [],
    });
    expect(created.nodes).toHaveLength(2);
    expect(created.nodes[0]).toMatchObject({
      nodeKey: 'requirement',
      status: 'READY',
      reworkCount: 0,
      requiresWorktree: false,
    });
    expect(created.nodes[1]).toMatchObject({
      nodeKey: 'design',
      status: 'INITIALIZING',
      prompts: ['产出技术方案'],
      artifactTitles: ['技术方案文档'],
      requiresWorktree: true,
    });
    expect(created.nodes[1].agentConfig).toMatchObject({ acpServerType: 'opencode', initNewWorktree: true });
    expect(created.nodes[1].dependsOn).toEqual([created.nodes[0].nodeId]);
    expect(created.nodes[0].nodeId).toBeTruthy();
  });

  it('I1b: CONFIGURED 来源校验已配置工作流归属（不存在/他人拒绝）', async () => {
    vi.mocked(ConfiguredWorkflow.findOne).mockReturnValueOnce(leanQuery(null));

    await expect(workflowInstanceService.instantiate('user-1', instantiateInput() as never)).rejects.toThrow(
      '已配置工作流不存在或无权限',
    );
    expect(WorkflowInstance.create).not.toHaveBeenCalled();
    // 归属过滤与实例列表同口径（工作区上下文交给 scope 插件）
    expect(ConfiguredWorkflow.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'cfg-1', userId: 'user-1' }),
    );
  });

  it('T-SNAP1: 实例化快照携带会话行为 4 字段（显式落库、缺省归一、HUMAN 恒 null）', async () => {
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
    const nodes = makeNodes();
    Object.assign(nodes[1], {
      reworkSessionBehavior: 'NEW_SESSION',
      reworkCompactOriginalContext: true,
      resumeSessionBehavior: 'ORIGINAL_SESSION',
      resumeCompactOriginalContext: true,
    });
    Object.assign(nodes[0], {
      reworkSessionBehavior: 'NEW_SESSION',
      reworkCompactOriginalContext: true,
      resumeSessionBehavior: 'ORIGINAL_SESSION',
      resumeCompactOriginalContext: true,
    });

    await workflowInstanceService.instantiate('user-1', instantiateInput({ nodes }) as never);

    const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as {
      nodes: Record<string, unknown>[];
    };
    // AI：显式值落库，新会话的 compact 强制 false
    expect(created.nodes[1]).toMatchObject({
      reworkSessionBehavior: 'NEW_SESSION',
      reworkCompactOriginalContext: false,
      resumeSessionBehavior: 'ORIGINAL_SESSION',
      resumeCompactOriginalContext: true,
    });
    // HUMAN：四字段恒 null
    expect(created.nodes[0]).toMatchObject({
      reworkSessionBehavior: null,
      reworkCompactOriginalContext: null,
      resumeSessionBehavior: null,
      resumeCompactOriginalContext: null,
    });
  });

  it('T-SNAP1b: 缺省配置的 AI 节点快照落归一默认值（ORIGINAL/NEW）', async () => {
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);

    await workflowInstanceService.instantiate('user-1', instantiateInput() as never);

    const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as {
      nodes: Record<string, unknown>[];
    };
    expect(created.nodes[1]).toMatchObject({
      reworkSessionBehavior: 'ORIGINAL_SESSION',
      reworkCompactOriginalContext: false,
      resumeSessionBehavior: 'NEW_SESSION',
      resumeCompactOriginalContext: false,
    });
  });

  it('I1b (T-A8): 配置了自定义 worktreeDir 时，创建工作流 Worktree 下发的 wtPath 以配置值为准', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(
      leanQuery({ _id: oid('ctrl-1'), userId: oid('user-1'), name: 'dev-machine', worktreeDir: '/data/wt' }),
    );
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
    mockRedis.get.mockImplementation(async (key: string) => {
      if (key.startsWith('git:worktree:add:')) {
        return JSON.stringify({ success: true, worktreePath: '/data/wt/my-project/workflow-wf-abcd' });
      }
      return JSON.stringify({
        servers: ['opencode', 'claude_code'].map((type) => ({ type, available: true })),
        checkedAt: new Date().toISOString(),
      });
    });

    await workflowInstanceService.instantiate('user-1', instantiateInput({ createWorkflowWorktree: true }) as never);

    const publishCalls = vi.mocked(mockRedis.publish).mock.calls.filter(
      ([ch]) => ch === 'session:command',
    );
    const addCall = publishCalls
      .map(([, payload]) => JSON.parse(payload as string))
      .find((p: { type?: string }) => p.type === 'git:worktree:add');
    expect(addCall).toBeTruthy();
    // 生成端以配置值为准，不再命中硬编码默认值 '~/.zag/worktrees'
    expect((addCall as { worktreePath: string }).worktreePath.startsWith('/data/wt/my-project/')).toBe(true);
    expect((addCall as { worktreePath: string }).worktreePath).not.toContain('~/.zag/worktrees');
  });

  it('I2: 来源必填校验——TEMPLATE 缺 templateId 报错', async () => {
    await expect(
      workflowInstanceService.instantiate('user-1', instantiateInput({ source: 'TEMPLATE' }) as never),
    ).rejects.toThrow(/templateId/);
    expect(WorkflowInstance.create).not.toHaveBeenCalled();
  });

  it('I2b: CONFIGURED 缺 configuredWorkflowId 报错', async () => {
    await expect(
      workflowInstanceService.instantiate('user-1', instantiateInput({ configuredWorkflowId: null }) as never),
    ).rejects.toThrow(/configuredWorkflowId/);
    expect(WorkflowInstance.create).not.toHaveBeenCalled();
  });

  it('工作区不存在或不属于该控制器时拒绝', async () => {
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(null));
    await expect(
      workflowInstanceService.instantiate('user-1', instantiateInput() as never),
    ).rejects.toThrow(/工作目录/);
    expect(WorkflowInstance.create).not.toHaveBeenCalled();
  });

  it('I3: 非法图（双首节点）拒绝并报具体错误', async () => {
    const nodes = makeNodes();
    nodes[1].dependsOn = [];
    await expect(
      workflowInstanceService.instantiate('user-1', instantiateInput({ nodes }) as never),
    ).rejects.toThrow(/首节点必须唯一/);
    expect(WorkflowInstance.create).not.toHaveBeenCalled();
  });

  it('I4: AI 节点缺 agentConfig 拒绝并指出节点', async () => {
    const nodes = makeNodes();
    nodes[1].agentConfig = null;
    await expect(
      workflowInstanceService.instantiate('user-1', instantiateInput({ nodes }) as never),
    ).rejects.toThrow(/Agent 配置.*技术方案|技术方案.*Agent 配置/);
    expect(WorkflowInstance.create).not.toHaveBeenCalled();
  });

  it('I4b: acpServerType 不在 capabilities 内拒绝', async () => {
    const nodes = makeNodes();
    nodes[1].agentConfig = { acpServerType: 'gemini_cli', modeId: null, modelId: null, initNewWorktree: true };
    await expect(
      workflowInstanceService.instantiate('user-1', instantiateInput({ nodes }) as never),
    ).rejects.toThrow(/gemini_cli/);
  });

  it('I5: requiresWorktree 但解析不到默认分支 → 抛原错误文案', async () => {
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace({ defaultBranch: null })));
    await expect(
      workflowInstanceService.instantiate('user-1', instantiateInput() as never),
    ).rejects.toThrow(/Git|git/);
    expect(resolveWorkingDirectoryDefaultBranch).toHaveBeenCalled();
    expect(WorkflowInstance.create).not.toHaveBeenCalled();
  });

  it('I5b: 无 requiresWorktree 节点且不建实例 Worktree → 非 git 工作区可实例化且不调用解析器', async () => {
    const nodes = makeNodes();
    nodes[1].requiresWorktree = false;
    nodes[1].agentConfig = { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false };
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace({ defaultBranch: null })));
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);

    await expect(
      workflowInstanceService.instantiate('user-1', instantiateInput({ nodes }) as never),
    ).resolves.toBeTruthy();
    expect(resolveWorkingDirectoryDefaultBranch).not.toHaveBeenCalled();
  });

  it('I7: needsWorktree 且默认分支缺失 → 解析回填后实例化成功', async () => {
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace({ defaultBranch: null })));
    vi.mocked(resolveWorkingDirectoryDefaultBranch).mockResolvedValue('main');
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);

    await expect(
      workflowInstanceService.instantiate('user-1', instantiateInput() as never),
    ).resolves.toBeTruthy();

    expect(resolveWorkingDirectoryDefaultBranch).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', controllerId: 'ctrl-1', workingDirectoryId: 'ws-1' }),
    );
    expect(WorkflowInstance.create).toHaveBeenCalledTimes(1);
  });

  it('I8: createWorkflowWorktree 且默认分支缺失 → 解析后创建实例级 Worktree', async () => {
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace({ defaultBranch: null })));
    vi.mocked(resolveWorkingDirectoryDefaultBranch).mockResolvedValue('main');
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
    mockWorktreeRedis();

    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ createWorkflowWorktree: true }) as never,
    );

    const addCall = vi
      .mocked(mockRedis.publish)
      .mock.calls.map(([, payload]) => JSON.parse(payload as string))
      .find((p: { type?: string }) => p.type === 'git:worktree:add');
    expect(addCall).toBeTruthy();
    const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as {
      workflowWorktreePath?: string;
      workflowWorktreeBranch?: string;
    };
    expect(created.workflowWorktreePath).toBe('/wt/repo/workflow-x');
    expect(created.workflowWorktreeBranch).toBeTruthy();
  });

  it('I9a: needsWorktree 且解析失败 → 原错误文案', async () => {
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace({ defaultBranch: null })));

    await expect(
      workflowInstanceService.instantiate('user-1', instantiateInput() as never),
    ).rejects.toThrow(/未设置默认分支/);
    expect(WorkflowInstance.create).not.toHaveBeenCalled();
  });

  it('I9b: createWorkflowWorktree 且非 Git 工作区 → 不创建 Worktree（A49 语义：不阻断实例化）', async () => {
    const nodes = makeNodes();
    nodes[1].requiresWorktree = false;
    nodes[1].agentConfig = { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false };
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace({ defaultBranch: null })));

    await expect(
      workflowInstanceService.instantiate(
        'user-1',
        instantiateInput({ nodes, createWorkflowWorktree: true }) as never,
      ),
    ).resolves.toBeDefined();
    expect(WorkflowInstance.create).toHaveBeenCalledTimes(1);
    const doc = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as Record<string, unknown>;
    expect(doc.workflowWorktreePath).toBeUndefined();
  });

  it('I10: 实例创建失败 → 回滚 Worktree 并继续抛错', async () => {
    vi.mocked(WorkflowInstance.create).mockRejectedValueOnce(new Error('db down'));
    mockWorktreeRedis();

    await expect(
      workflowInstanceService.instantiate(
        'user-1',
        instantiateInput({ createWorkflowWorktree: true }) as never,
      ),
    ).rejects.toThrow('db down');

    const types = vi
      .mocked(mockRedis.publish)
      .mock.calls.map(([, payload]) => JSON.parse(payload as string).type);
    expect(types).toContain('git:worktree:add');
    expect(types).toContain('git:worktree:remove');
  });

  it('I6: 提交图与来源图不同（实例化前被修改）时以提交图为准落库', async () => {
    // 来源是配置 cfg-1，但提交图新增一个节点，服务端应以提交图为准
    const nodes = [...makeNodes(), { nodeKey: 'extra', type: 'AI' as const, name: '额外', stage: '实现', prompts: ['做某事'], dependsOn: ['design'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', initNewWorktree: false } }];
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);

    await workflowInstanceService.instantiate('user-1', instantiateInput({ nodes }) as never);

    const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as { nodes: { nodeKey: string }[] };
    expect(created.nodes).toHaveLength(3);
    expect(created.nodes.map((n) => n.nodeKey)).toEqual(['requirement', 'design', 'extra']);
  });

  it('TEMPLATE/BLANK 来源也能实例化（无 configuredWorkflowId 落库为 null）', async () => {
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
    await workflowInstanceService.instantiate('user-1', instantiateInput({ source: 'TEMPLATE', templateId: 'tpl-1', configuredWorkflowId: null }) as never);
    const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as { configuredWorkflowId: unknown };
    expect(created.configuredWorkflowId).toBeNull();
  });

  it('T-CWF-INST1: firstHumanPrefilledInput 写入首个入度 0 HUMAN 节点并随同一次 create 落库', async () => {
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);

    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ firstHumanPrefilledInput: '来源：GitHub Issue owner/repo#123\n标题：Fix' }) as never,
    );

    const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as {
      nodes: { nodeKey: string; status: string; prefilledInput?: string | null }[];
    };
    expect(created.nodes[0].nodeKey).toBe('requirement');
    expect(created.nodes[0].status).toBe('READY');
    expect(created.nodes[0].prefilledInput).toBe('来源：GitHub Issue owner/repo#123\n标题：Fix');
    expect(created.nodes[1].prefilledInput).toBeNull();
  });

  it('T-CWF-INST2: HUMAN+AI 仅首 HUMAN 写入预填，非首节点不写', async () => {
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
    const nodes = [
      ...makeNodes(),
      {
        nodeKey: 'review',
        type: 'HUMAN' as const,
        name: '人工验收',
        stage: '验收',
        dependsOn: ['design'],
        requiresWorktree: false,
        agentConfig: null,
      },
    ];

    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ nodes, firstHumanPrefilledInput: '预填文本' }) as never,
    );

    const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as {
      nodes: { nodeKey: string; prefilledInput?: string | null }[];
    };
    expect(created.nodes[0].prefilledInput).toBe('预填文本');
    expect(created.nodes[1].prefilledInput).toBeNull();
    expect(created.nodes[2].prefilledInput).toBeNull();
  });

  it('T-CWF-INST3: 预填缺失/空串时不写入字段（保持默认 null）', async () => {
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
    await workflowInstanceService.instantiate('user-1', instantiateInput() as never);
    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ firstHumanPrefilledInput: '' }) as never,
    );
    for (const call of vi.mocked(WorkflowInstance.create).mock.calls) {
      const created = call[0] as { nodes: { prefilledInput?: string | null }[] };
      expect(created.nodes[0].prefilledInput).toBeNull();
    }
  });

  describe('T-WF-C1 worktreeCommitter 实例快照', () => {
    const committer = { name: 'Deliay', email: 'deliay@example.com' };

    function findAddCall() {
      return vi
        .mocked(mockRedis.publish)
        .mock.calls.map(([, payload]) => JSON.parse(payload as string))
        .find((p: { type?: string }) => p.type === 'git:worktree:add') as
        | {
            committer?: {
              name: string;
              email: string;
              coAuthorName?: string;
              coAuthorEmail?: string;
            };
          }
        | undefined;
    }

    it('C1a: 未显式传入 → 解析创建者「提交人」，落库快照并随 worktree 载荷下发', async () => {
      vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue(committer);
      vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
      mockWorktreeRedis();

      await workflowInstanceService.instantiate(
        'user-1',
        instantiateInput({ createWorkflowWorktree: true }) as never,
      );

      expect(commitSettingsService.resolveWorktreeCommitter).toHaveBeenCalledWith('user-1');
      const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as Record<string, unknown>;
      expect(created.worktreeCommitterName).toBe('Deliay');
      expect(created.worktreeCommitterEmail).toBe('deliay@example.com');
      expect(findAddCall()?.committer).toEqual(committer);
    });

    it('C1a2: 共同作者随实例快照落库并下发', async () => {
      const withCoAuthor = {
        ...committer,
        coAuthorName: 'zag-bot[bot]',
        coAuthorEmail: '123456+zag-bot[bot]@users.noreply.github.com',
      };
      vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue(withCoAuthor);
      vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
      mockWorktreeRedis();

      await workflowInstanceService.instantiate(
        'user-1',
        instantiateInput({ createWorkflowWorktree: true }) as never,
      );

      const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as Record<string, unknown>;
      expect(created.worktreeCoAuthorName).toBe('zag-bot[bot]');
      expect(created.worktreeCoAuthorEmail).toBe('123456+zag-bot[bot]@users.noreply.github.com');
      expect(findAddCall()?.committer).toEqual(withCoAuthor);
    });

    it('C1b: 创建者未设置提交人 → 快照 null 且 worktree 载荷不带 committer（沿用 bot）', async () => {
      vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue(null);
      vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
      mockWorktreeRedis();

      await workflowInstanceService.instantiate(
        'user-1',
        instantiateInput({ createWorkflowWorktree: true }) as never,
      );

      const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as Record<string, unknown>;
      expect(created.worktreeCommitterName).toBeNull();
      expect(created.worktreeCommitterEmail).toBeNull();
      expect(findAddCall()).toBeTruthy();
      expect(findAddCall()).not.toHaveProperty('committer');
    });

    it('C1c: Issue 显式传入优先于创建者解析（不再查创建者设置）', async () => {
      const issueCommitter = { name: 'octocat', email: '583231+octocat@users.noreply.github.com' };
      vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
      mockWorktreeRedis();

      await workflowInstanceService.instantiate(
        'user-1',
        instantiateInput({ createWorkflowWorktree: true, worktreeCommitter: issueCommitter }) as never,
      );

      expect(commitSettingsService.resolveWorktreeCommitter).not.toHaveBeenCalled();
      const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as Record<string, unknown>;
      expect(created.worktreeCommitterName).toBe('octocat');
      expect(created.worktreeCommitterEmail).toBe('583231+octocat@users.noreply.github.com');
      expect(findAddCall()?.committer).toEqual(issueCommitter);
    });

    it('C1d: 显式 null（触发人无法识别 → bot）覆盖创建者设置，快照 null 且不下发', async () => {
      vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue(committer);
      vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
      mockWorktreeRedis();

      await workflowInstanceService.instantiate(
        'user-1',
        instantiateInput({ createWorkflowWorktree: true, worktreeCommitter: null }) as never,
      );

      expect(commitSettingsService.resolveWorktreeCommitter).not.toHaveBeenCalled();
      const created = vi.mocked(WorkflowInstance.create).mock.calls[0][0] as Record<string, unknown>;
      expect(created.worktreeCommitterName).toBeNull();
      expect(created.worktreeCommitterEmail).toBeNull();
      expect(findAddCall()).not.toHaveProperty('committer');
    });
  });
});

describe('WorkflowInstanceService 隔离模式解析（T-WCIP-INST1~INST4）', () => {
  const defaultScopeMock = async (input: {
    origin?: string;
    isolationMode?: 'SUB_WORKER' | 'SHARED' | null;
  }) => {
    if (input.origin === 'SESSION') {
      return {
        resourceScopeId: 'scope-inherited',
        resourceScopeRelation: 'INHERITED' as const,
        isolationMode: 'SUB_WORKER' as const,
      };
    }
    if (input.isolationMode === 'SUB_WORKER') {
      return {
        resourceScopeId: 'scope-owned',
        resourceScopeRelation: 'OWNED' as const,
        isolationMode: 'SUB_WORKER' as const,
      };
    }
    return { resourceScopeId: null, resourceScopeRelation: null, isolationMode: 'SHARED' as const };
  };

  function mockControllerCapability(capabilities: unknown) {
    const controller: Record<string, unknown> = {
      _id: oid('ctrl-1'),
      userId: oid('user-1'),
      name: 'dev-machine',
    };
    if (capabilities !== undefined) controller.resourceScopeCapabilities = capabilities;
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery(controller));
  }

  beforeEach(() => {
    vi.clearAllMocks();
    testLog.reset();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    mockCapabilities(['opencode', 'claude_code']);
    mockControllerCapability({ supported: true });
    vi.mocked(ConfiguredWorkflow.findOne).mockReturnValue(
      leanQuery(makeConfigured({ preferredIsolationMode: 'SUB_WORKER_PREFERRED' })),
    );
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace()));
    vi.mocked(resolveWorkingDirectoryDefaultBranch).mockResolvedValue(null);
    vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue(null);
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
    vi.mocked(resourceScopeService.resolveRootForCreation).mockImplementation(defaultScopeMock as never);
    vi.mocked(resourceScopeService.deleteScope).mockResolvedValue(undefined as never);
  });

  function createdDoc() {
    return vi.mocked(WorkflowInstance.create).mock.calls[0][0] as Record<string, unknown>;
  }

  function scopeArgs() {
    return vi.mocked(resourceScopeService.resolveRootForCreation).mock.calls[0][0] as unknown as Record<string, unknown>;
  }

  function isolationLog() {
    return testLog.records.find((r) => r.event === 'workflow.isolation_mode_resolved');
  }

  it('T-WCIP-INST1: USER+CONFIGURED 未显式 SUB_WORKER_PREFERRED + supported=true → SUB_WORKER 建域', async () => {
    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ creationOrigin: 'USER' }) as never,
    );

    expect(scopeArgs()).toMatchObject({ origin: 'USER', isolationMode: 'SUB_WORKER' });
    expect(createdDoc()).toMatchObject({
      isolationMode: 'SUB_WORKER',
      resourceScopeId: 'scope-owned',
      resourceScopeRelation: 'OWNED',
    });
    expect(isolationLog()).toMatchObject({
      event: 'workflow.isolation_mode_resolved',
      isolationMode: 'SUB_WORKER',
      resolutionSource: 'CONFIGURED_PREFERENCE',
      controllerId: 'ctrl-1',
    });
  });

  it('T-WCIP-INST2: 偏好 SUB_WORKER_PREFERRED + 不支持/缺失/null → 直接 SHARED 不建域', async () => {
    for (const capabilities of [
      { supported: false },
      undefined,
      null,
      {},
    ]) {
      vi.clearAllMocks();
      testLog.reset();
      mockControllerCapability(capabilities);
      vi.mocked(ConfiguredWorkflow.findOne).mockReturnValue(
        leanQuery(makeConfigured({ preferredIsolationMode: 'SUB_WORKER_PREFERRED' })),
      );
      vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace()));
      vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
      vi.mocked(resourceScopeService.resolveRootForCreation).mockImplementation(defaultScopeMock as never);

      await workflowInstanceService.instantiate(
        'user-1',
        instantiateInput({ creationOrigin: 'USER' }) as never,
      );

      expect(scopeArgs()).toMatchObject({ isolationMode: 'SHARED' });
      expect(createdDoc()).toMatchObject({
        isolationMode: 'SHARED',
        resourceScopeId: null,
        resourceScopeRelation: null,
      });
      expect(isolationLog()).toMatchObject({
        isolationMode: 'SHARED',
        resolutionSource: 'CONFIGURED_CAPABILITY_FALLBACK',
      });
    }
  });

  it('T-WCIP-INST2b: 偏好 SHARED 即使控制器支持也恒 SHARED（不查询能力）', async () => {
    vi.mocked(ConfiguredWorkflow.findOne).mockReturnValue(
      leanQuery(makeConfigured({ preferredIsolationMode: 'SHARED' })),
    );

    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ creationOrigin: 'USER' }) as never,
    );

    expect(scopeArgs()).toMatchObject({ isolationMode: 'SHARED' });
    expect(createdDoc()).toMatchObject({
      isolationMode: 'SHARED',
      resourceScopeId: null,
      resourceScopeRelation: null,
    });
    // 仅 getAvailableServerTypes 读取一次控制器；偏好 SHARED 无需查询能力
    expect(Controller.findOne).toHaveBeenCalledTimes(1);
    expect(isolationLog()).toMatchObject({
      isolationMode: 'SHARED',
      resolutionSource: 'CONFIGURED_PREFERENCE',
    });
  });

  it('T-WCIP-INST2c: 存量缺失偏好按默认 SUB_WORKER_PREFERRED 解析', async () => {
    vi.mocked(ConfiguredWorkflow.findOne).mockReturnValue(
      leanQuery(makeConfigured({ preferredIsolationMode: undefined })),
    );

    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ creationOrigin: 'USER' }) as never,
    );

    expect(scopeArgs()).toMatchObject({ isolationMode: 'SUB_WORKER' });
    expect(createdDoc()).toMatchObject({ isolationMode: 'SUB_WORKER', resourceScopeRelation: 'OWNED' });
  });

  it('T-WCIP-INST1b: 显式 isolationMode 始终优先于偏好与能力', async () => {
    // 偏好 SUB_WORKER_PREFERRED + 能力不支持 + 显式 SHARED
    mockControllerCapability({ supported: false });
    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ creationOrigin: 'USER', isolationMode: 'SHARED' }) as never,
    );
    expect(scopeArgs()).toMatchObject({ isolationMode: 'SHARED' });
    expect(createdDoc()).toMatchObject({ isolationMode: 'SHARED', resourceScopeId: null });
    // 显式入参无需额外查询控制器能力（仅 getAvailableServerTypes 一次）
    expect(Controller.findOne).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    testLog.reset();
    mockControllerCapability({ supported: true });
    vi.mocked(ConfiguredWorkflow.findOne).mockReturnValue(
      leanQuery(makeConfigured({ preferredIsolationMode: 'SHARED' })),
    );
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace()));
    vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
    vi.mocked(resourceScopeService.resolveRootForCreation).mockImplementation(defaultScopeMock as never);

    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ creationOrigin: 'USER', isolationMode: 'SUB_WORKER' }) as never,
    );
    expect(scopeArgs()).toMatchObject({ isolationMode: 'SUB_WORKER' });
    expect(createdDoc()).toMatchObject({ isolationMode: 'SUB_WORKER', resourceScopeRelation: 'OWNED' });
    expect(isolationLog()).toMatchObject({ resolutionSource: 'EXPLICIT', isolationMode: 'SUB_WORKER' });
  });

  it('T-WCIP-INST1c: USER+TEMPLATE/BLANK 未显式传 null 保持既有默认口径', async () => {
    for (const source of ['TEMPLATE', 'BLANK'] as const) {
      vi.clearAllMocks();
      testLog.reset();
      mockControllerCapability({ supported: true });
      vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace()));
      vi.mocked(WorkflowInstance.create).mockImplementation(async (doc) => doc as never);
      vi.mocked(resourceScopeService.resolveRootForCreation).mockImplementation(defaultScopeMock as never);

      await workflowInstanceService.instantiate(
        'user-1',
        instantiateInput({ source, templateId: source === 'TEMPLATE' ? 'tpl-1' : null, creationOrigin: 'USER' }) as never,
      );

      expect(scopeArgs()).toMatchObject({ isolationMode: null });
      expect(ConfiguredWorkflow.findOne).not.toHaveBeenCalled();
      expect(isolationLog()).toMatchObject({ resolutionSource: 'DEFAULT', isolationMode: 'SHARED' });
    }
  });

  it('T-WCIP-INST1d: SESSION 忽略偏好并沿用父域继承结果', async () => {
    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ creationOrigin: 'SESSION', callerSessionId: 'sess-parent' }) as never,
    );

    expect(scopeArgs()).toMatchObject({ origin: 'SESSION', isolationMode: null });
    expect(createdDoc()).toMatchObject({
      isolationMode: 'SUB_WORKER',
      resourceScopeId: 'scope-inherited',
      resourceScopeRelation: 'INHERITED',
    });
    // SESSION 不查询控制器能力（仅 getAvailableServerTypes 一次）
    expect(Controller.findOne).toHaveBeenCalledTimes(1);
    expect(isolationLog()).toMatchObject({
      resolutionSource: 'SESSION',
      isolationMode: 'SUB_WORKER',
    });
  });

  it('T-ISSUE-ISO1: ISSUE_TRIGGER + CONFIGURED 按配置偏好与能力解析并建 OWNED 根域', async () => {
    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ creationOrigin: 'ISSUE_TRIGGER' }) as never,
    );

    expect(scopeArgs()).toMatchObject({ origin: 'ISSUE_TRIGGER', isolationMode: 'SUB_WORKER' });
    expect(createdDoc()).toMatchObject({
      isolationMode: 'SUB_WORKER',
      resourceScopeId: 'scope-owned',
      resourceScopeRelation: 'OWNED',
    });
    expect(createdDoc()._id).toBeTruthy();
    expect(isolationLog()).toMatchObject({
      event: 'workflow.isolation_mode_resolved',
      isolationMode: 'SUB_WORKER',
      resolutionSource: 'CONFIGURED_PREFERENCE',
      controllerId: 'ctrl-1',
    });
  });

  it('T-ISSUE-ISO2: ISSUE_TRIGGER + 配置偏好 SHARED 恒 SHARED 不建域', async () => {
    vi.mocked(ConfiguredWorkflow.findOne).mockReturnValue(
      leanQuery(makeConfigured({ preferredIsolationMode: 'SHARED' })),
    );

    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ creationOrigin: 'ISSUE_TRIGGER' }) as never,
    );

    expect(scopeArgs()).toMatchObject({ origin: 'ISSUE_TRIGGER', isolationMode: 'SHARED' });
    expect(createdDoc()).toMatchObject({
      isolationMode: 'SHARED',
      resourceScopeId: null,
      resourceScopeRelation: null,
    });
    expect(isolationLog()).toMatchObject({
      isolationMode: 'SHARED',
      resolutionSource: 'CONFIGURED_PREFERENCE',
    });
  });

  it('T-WCIP-INST1e: AUTOMATION 不调用 resolveRootForCreation，保持 SHARED', async () => {
    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ creationOrigin: 'AUTOMATION' }) as never,
    );

    expect(resourceScopeService.resolveRootForCreation).not.toHaveBeenCalled();
    expect(createdDoc()).toMatchObject({
      isolationMode: 'SHARED',
      resourceScopeId: null,
      resourceScopeRelation: null,
    });
    expect(isolationLog()).toMatchObject({
      resolutionSource: 'AUTOMATION',
      isolationMode: 'SHARED',
    });
  });

  it('T-WCIP-INST3: 能力查询按 actorFilter 限定归属（无工作区上下文带 userId）', async () => {
    await workflowInstanceService.instantiate(
      'user-1',
      instantiateInput({ creationOrigin: 'USER' }) as never,
    );

    expect(Controller.findOne).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(Controller.findOne).mock.calls) {
      expect(call[0]).toEqual({ _id: 'ctrl-1', userId: 'user-1' });
    }
  });

  it('T-WCIP-INST4: CONFIGURED 缺失在创建 Worktree 之前拒绝（零副作用）', async () => {
    mockWorktreeRedis();
    vi.mocked(ConfiguredWorkflow.findOne).mockReturnValue(leanQuery(null));

    await expect(
      workflowInstanceService.instantiate(
        'user-1',
        instantiateInput({ creationOrigin: 'USER', createWorkflowWorktree: true }) as never,
      ),
    ).rejects.toThrow('已配置工作流不存在或无权限');

    expect(WorkflowInstance.create).not.toHaveBeenCalled();
    expect(resourceScopeService.resolveRootForCreation).not.toHaveBeenCalled();
    const worktreePublishes = vi
      .mocked(mockRedis.publish)
      .mock.calls.filter(([, payload]) => String(payload).includes('git:worktree:add'));
    expect(worktreePublishes).toHaveLength(0);
  });
});

describe('WorkflowInstanceService.updateNode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
  });

  function makeInstance(nodes: Record<string, unknown>[] = []) {
    return {
      _id: oid('inst-1'),
      userId: oid('user-1'),
      configuredWorkflowId: oid('cfg-1'),
      nodes,
    };
  }

  function makeNode(overrides: Record<string, unknown> = {}) {
    return {
      nodeId: 'n1',
      nodeKey: 'design',
      type: 'AI',
      name: '技术方案',
      stage: '设计',
      status: 'READY',
      startedAt: null,
      prompts: ['旧提示词'],
      artifactTitles: ['旧产物'],
      requiresWorktree: true,
      agentConfig: { acpServerType: 'opencode', initNewWorktree: true },
      ...overrides,
    };
  }

  it('N1: INITIALIZING/READY 且 startedAt=null 更新成功', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(leanQuery(makeInstance([makeNode()]) as never));
    vi.mocked(WorkflowInstance.findOneAndUpdate).mockReturnValueOnce(
      leanQuery(makeInstance([makeNode({ prompts: ['新提示词'], name: '新名字' })]) as never),
    );

    await workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', {
      name: '新名字',
      prompts: ['新提示词'],
    });

    expect(WorkflowInstance.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: 'inst-1',
        nodes: {
          $elemMatch: { nodeId: 'n1', status: { $in: ['INITIALIZING', 'READY'] }, startedAt: null },
        },
      }),
      expect.objectContaining({ $set: expect.objectContaining({ 'nodes.$[n].name': '新名字' }) }),
      expect.objectContaining({ arrayFilters: [{ 'n.nodeId': 'n1' }], returnDocument: 'after' }),
    );
    expect(mockRedis.del).toHaveBeenCalledWith('workflow:instance:inst-1');
  });

  it('T-SNAP2: 未开始 AI 节点可写 4 字段并落库（新会话 compact 强制 false）', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(leanQuery(makeInstance([makeNode()]) as never));
    vi.mocked(WorkflowInstance.findOneAndUpdate).mockReturnValueOnce(
      leanQuery(
        makeInstance([
          makeNode({
            reworkSessionBehavior: 'NEW_SESSION',
            reworkCompactOriginalContext: false,
            resumeSessionBehavior: 'ORIGINAL_SESSION',
            resumeCompactOriginalContext: true,
          }),
        ]) as never,
      ),
    );

    await workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', {
      reworkSessionBehavior: 'NEW_SESSION',
      reworkCompactOriginalContext: true,
      resumeSessionBehavior: 'ORIGINAL_SESSION',
      resumeCompactOriginalContext: true,
    });

    const update = vi.mocked(WorkflowInstance.findOneAndUpdate).mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set['nodes.$[n].reworkSessionBehavior']).toBe('NEW_SESSION');
    expect(update.$set['nodes.$[n].reworkCompactOriginalContext']).toBe(false);
    expect(update.$set['nodes.$[n].resumeSessionBehavior']).toBe('ORIGINAL_SESSION');
    expect(update.$set['nodes.$[n].resumeCompactOriginalContext']).toBe(true);
  });

  it('T-SNAP2b: HUMAN 节点写入被归一为 null', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(
      leanQuery(makeInstance([makeNode({ type: 'HUMAN' })]) as never),
    );
    vi.mocked(WorkflowInstance.findOneAndUpdate).mockReturnValueOnce(
      leanQuery(makeInstance([makeNode({ type: 'HUMAN' })]) as never),
    );

    await workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', {
      reworkSessionBehavior: 'NEW_SESSION',
      reworkCompactOriginalContext: true,
      resumeSessionBehavior: 'ORIGINAL_SESSION',
      resumeCompactOriginalContext: true,
    });

    const update = vi.mocked(WorkflowInstance.findOneAndUpdate).mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set['nodes.$[n].reworkSessionBehavior']).toBeNull();
    expect(update.$set['nodes.$[n].reworkCompactOriginalContext']).toBeNull();
    expect(update.$set['nodes.$[n].resumeSessionBehavior']).toBeNull();
    expect(update.$set['nodes.$[n].resumeCompactOriginalContext']).toBeNull();
  });

  it('N2: RUNNING/DONE/REJECT/REWORK/FAILED 拒绝「节点已开始，不可修改」', async () => {
    for (const status of ['RUNNING', 'DONE', 'REJECT', 'REWORK', 'FAILED']) {
      vi.clearAllMocks();
      vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(leanQuery(makeInstance([makeNode({ status })]) as never));
      vi.mocked(WorkflowInstance.findOneAndUpdate).mockReturnValueOnce(leanQuery(null) as never);
      vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(leanQuery(makeInstance([makeNode({ status })]) as never));

      await expect(
        workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { name: 'x' }),
      ).rejects.toThrow(/已开始，不可修改/);
    }
  });

  it('N3: 旧实例节点（无快照字段）先回查补齐快照再应用修改', async () => {
    const oldNode = { nodeId: 'n1', nodeKey: 'design', type: 'AI', name: '技术方案', stage: '设计', status: 'READY', startedAt: null };
    vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(leanQuery(makeInstance([oldNode]) as never));
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValueOnce(
      leanQuery(makeConfigured()),
    );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({} as never);
    vi.mocked(WorkflowInstance.findOneAndUpdate).mockReturnValueOnce(
      leanQuery(makeInstance([makeNode({ prompts: ['补齐后的提示词'] })]) as never),
    );

    await workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { prompts: ['补齐后的提示词'] });

    // 先回查补齐快照
    expect(ConfiguredWorkflow.findById).toHaveBeenCalledTimes(1);
    expect(WorkflowInstance.updateOne).toHaveBeenCalled();
  });

  it('N3b: 旧实例节点引用配置已变更（nodeKey 已删除）报可读错误', async () => {
    const oldNode = { nodeId: 'n1', nodeKey: 'ghost', type: 'AI', name: '技术方案', stage: '设计', status: 'READY', startedAt: null };
    vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(leanQuery(makeInstance([oldNode]) as never));
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValueOnce(leanQuery(makeConfigured()));

    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { name: 'x' }),
    ).rejects.toThrow(/已变更|不存在/);
  });

  it('N4: 实例已删除（deletedAt 非空）拒绝', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(leanQuery(null) as never);
    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { name: 'x' }),
    ).rejects.toThrow(/不存在/);
    expect(WorkflowInstance.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('N4b: 节点不存在拒绝', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(leanQuery(makeInstance([]) as never));
    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { name: 'x' }),
    ).rejects.toThrow(/不存在节点/);
  });

  it('N5: 空 patch 拒绝（不发起无意义条件更新）', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(leanQuery(makeInstance([makeNode()]) as never));

    await expect(workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', {})).rejects.toThrow(
      /没有可更新的字段/,
    );
    expect(WorkflowInstance.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('N6: 非法 name / requiresWorktree / prompts / agentConfig 拒绝', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeInstance([makeNode()]) as never));

    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { name: '   ' }),
    ).rejects.toThrow(/invalid node name/);
    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { name: 'x'.repeat(65) }),
    ).rejects.toThrow(/invalid node name/);
    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { requiresWorktree: 'yes' as never }),
    ).rejects.toThrow(/requiresWorktree/);
    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { prompts: [''] }),
    ).rejects.toThrow(/prompts/);
    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { agentConfig: { acpServerType: '' } as never }),
    ).rejects.toThrow(/agentConfig/);
    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', {
        agentConfig: { acpServerType: 'opencode', initNewWorktree: 'yes' } as never,
      }),
    ).rejects.toThrow(/agentConfig/);
    expect(WorkflowInstance.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('N7: HUMAN 节点不允许写提示词/产物标题', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery(makeInstance([makeNode({ type: 'HUMAN', agentConfig: null })]) as never),
    );
    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { prompts: ['不该有'] }),
    ).rejects.toThrow(/不允许配置提示词/);
    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { artifactTitles: ['不该有'] }),
    ).rejects.toThrow(/不允许配置产物标题/);
  });

  it('N9a: AI 节点显式 prompts:null 不能绕过「至少 1 条提示词」不变量', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeInstance([makeNode()]) as never));

    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { prompts: null }),
    ).rejects.toThrow(/AI 节点「技术方案」至少需要 1 条提示词/);
    expect(WorkflowInstance.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('N9b: AI 节点显式 agentConfig:null 不能绕过必填不变量', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeInstance([makeNode()]) as never));

    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { agentConfig: null }),
    ).rejects.toThrow(/AI 节点「技术方案」的 agentConfig 必填/);
    expect(WorkflowInstance.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('N9c: 非 AI 节点显式非空 agentConfig 拒绝（不写入非法快照）', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery(makeInstance([makeNode({ type: 'HUMAN', agentConfig: null })]) as never),
    );

    await expect(
      workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', {
        agentConfig: { acpServerType: 'opencode', initNewWorktree: true },
      }),
    ).rejects.toThrow(/非 AI 节点「技术方案」不允许配置 agentConfig/);
    expect(WorkflowInstance.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('N9d: 非 AI 节点显式 agentConfig:null 允许（清理残留快照）', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(
      leanQuery(makeInstance([makeNode({ type: 'HUMAN', agentConfig: null })]) as never),
    );
    vi.mocked(WorkflowInstance.findOneAndUpdate).mockReturnValueOnce(
      leanQuery(makeInstance([makeNode({ type: 'HUMAN', agentConfig: null })]) as never),
    );

    await workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', { agentConfig: null });

    const update = vi.mocked(WorkflowInstance.findOneAndUpdate).mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set['nodes.$[n].agentConfig']).toBeNull();
  });

  it('N8: 仅改 NEW_SESSION 行为时同步归零对应 CompactOriginalContext', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(
      leanQuery(
        makeInstance([
          makeNode({
            reworkSessionBehavior: 'ORIGINAL_SESSION',
            reworkCompactOriginalContext: true,
            resumeSessionBehavior: 'ORIGINAL_SESSION',
            resumeCompactOriginalContext: true,
          }),
        ]) as never,
      ),
    );
    vi.mocked(WorkflowInstance.findOneAndUpdate).mockReturnValueOnce(leanQuery(makeInstance([makeNode()]) as never));

    await workflowInstanceService.updateNode('user-1', 'inst-1', 'n1', {
      reworkSessionBehavior: 'NEW_SESSION',
      resumeSessionBehavior: 'NEW_SESSION',
    });

    const update = vi.mocked(WorkflowInstance.findOneAndUpdate).mock.calls[0][1] as {
      $set: Record<string, unknown>;
    };
    expect(update.$set['nodes.$[n].reworkCompactOriginalContext']).toBe(false);
    expect(update.$set['nodes.$[n].resumeCompactOriginalContext']).toBe(false);
  });
});

describe('WorkflowInstanceService.completeHumanNode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockControllerStatus('online');
    vi.mocked(workflowEngine.transitionSequence).mockResolvedValue([] as never);
  });

  function mockNode(instance: Record<string, unknown>) {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(instance));
  }

  it('首节点输入文本：start → complete 在同一实例锁内原子执行，产物写入黑板', async () => {
    mockNode({
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      nodes: [
        { nodeId: 'n1', nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', status: 'READY', dependsOn: [] },
      ],
    });

    await workflowInstanceService.completeHumanNode('user-1', 'inst-1', 'n1', '初版需求文本');

    expect(workflowEngine.transitionSequence).toHaveBeenCalledTimes(1);
    expect(workflowEngine.transitionSequence).toHaveBeenCalledWith('inst-1', [
      { nodeId: 'n1', event: 'start', payload: {} },
      {
        nodeId: 'n1',
        event: 'complete',
        payload: { artifacts: [{ title: '输入', value: '初版需求文本' }] },
      },
    ]);
    // 不再分散调用 transition（两步之间可能被并发写插入）
    expect(workflowEngine.transition).not.toHaveBeenCalled();
  });

  it('下游人类节点已被引擎激活（RUNNING）：单步 complete', async () => {
    mockNode({
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      nodes: [
        { nodeId: 'n1', nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', status: 'DONE', dependsOn: [] },
        { nodeId: 'n2', nodeKey: 'review', type: 'HUMAN', name: '评审', status: 'RUNNING', dependsOn: ['n1'] },
      ],
    });

    await workflowInstanceService.completeHumanNode('user-1', 'inst-1', 'n2', '同意方案');

    expect(workflowEngine.transitionSequence).toHaveBeenCalledWith('inst-1', [
      {
        nodeId: 'n2',
        event: 'complete',
        payload: { artifacts: [{ title: '输入', value: '同意方案' }] },
      },
    ]);
  });

  it('REWORK 人类节点重新提交：走 completeRework 转移（重置产物入垃圾桶、复工下游）', async () => {
    mockNode({
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      nodes: [
        { nodeId: 'n1', nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', status: 'REWORK', dependsOn: [], reworkCount: 1 },
      ],
    });

    await workflowInstanceService.completeHumanNode('user-1', 'inst-1', 'n1', '修订后的需求');

    expect(workflowEngine.transitionSequence).toHaveBeenCalledWith('inst-1', [
      {
        nodeId: 'n1',
        event: 'completeRework',
        payload: { artifacts: [{ title: '输入', value: '修订后的需求' }] },
      },
    ]);
  });

  it('非人类节点拒绝人工完成', async () => {
    mockNode({
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      nodes: [{ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', status: 'RUNNING', dependsOn: ['n1'] }],
    });

    await expect(workflowInstanceService.completeHumanNode('user-1', 'inst-1', 'n2', 'x')).rejects.toThrow(
      /人类节点/,
    );
    expect(workflowEngine.transitionSequence).not.toHaveBeenCalled();
  });

  it('他人实例拒绝', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(null));
    await expect(workflowInstanceService.completeHumanNode('user-2', 'inst-1', 'n1', 'x')).rejects.toThrow(
      /不存在/,
    );
  });

  it('控制器离线/已删除：拒绝人工完成（先接续再操作）', async () => {
    mockNode({
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      nodes: [
        { nodeId: 'n1', nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', status: 'RUNNING', dependsOn: [] },
      ],
    });

    for (const status of ['offline', null]) {
      mockControllerStatus(status);
      await expect(workflowInstanceService.completeHumanNode('user-1', 'inst-1', 'n1', 'x')).rejects.toThrow(
        '工作流实例不可用（控制器离线或已删除），请先接续后再操作',
      );
    }
    expect(workflowEngine.transitionSequence).not.toHaveBeenCalled();
  });
});

describe('WorkflowInstanceService.rejectNode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockControllerStatus('online');
    vi.mocked(workflowEngine.transitionSequence).mockResolvedValue([] as never);
  });

  function mockNode(instance: Record<string, unknown>) {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(instance));
  }

  it('人类打回：单步 reject 转移', async () => {
    mockNode({
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      nodes: [{ nodeId: 'n2', nodeKey: 'review', type: 'HUMAN', name: '评审', status: 'RUNNING', dependsOn: ['n1'] }],
    });

    await workflowInstanceService.rejectNode('user-1', 'inst-1', 'n2', '方案不完整');

    expect(workflowEngine.transitionSequence).toHaveBeenCalledWith('inst-1', [
      { nodeId: 'n2', event: 'reject', payload: { reason: '方案不完整', fromNodeId: null } },
    ]);
  });

  it('READY 且有上游：start → reject 同锁原子执行', async () => {
    mockNode({
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      nodes: [{ nodeId: 'n2', nodeKey: 'review', type: 'HUMAN', name: '评审', status: 'READY', dependsOn: ['n1'] }],
    });

    await workflowInstanceService.rejectNode('user-1', 'inst-1', 'n2', '不通过');

    expect(workflowEngine.transitionSequence).toHaveBeenCalledWith('inst-1', [
      { nodeId: 'n2', event: 'start', payload: {} },
      { nodeId: 'n2', event: 'reject', payload: { reason: '不通过', fromNodeId: null } },
    ]);
  });

  it('首节点无上游：直接拒绝且不改状态（不会被误置 RUNNING 锁死编辑）', async () => {
    mockNode({
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      nodes: [{ nodeId: 'n1', nodeKey: 'requirement', type: 'HUMAN', name: '需求', status: 'READY', dependsOn: [] }],
    });

    await expect(workflowInstanceService.rejectNode('user-1', 'inst-1', 'n1', '不通过')).rejects.toThrow(
      /首节点.*上游/,
    );
    expect(workflowEngine.transitionSequence).not.toHaveBeenCalled();
    expect(workflowEngine.transition).not.toHaveBeenCalled();
  });

  it('人工打回沿用既有类型无关语义（AI 节点可被打回，见裁决 17）', async () => {
    mockNode({
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      nodes: [{ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', status: 'RUNNING', dependsOn: ['n1'] }],
    });

    await workflowInstanceService.rejectNode('user-1', 'inst-1', 'n2', 'x');
    expect(workflowEngine.transitionSequence).toHaveBeenCalledWith('inst-1', [
      { nodeId: 'n2', event: 'reject', payload: { reason: 'x', fromNodeId: null } },
    ]);
  });

  it('控制器离线/已删除：拒绝人工打回', async () => {
    mockNode({
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      nodes: [{ nodeId: 'n2', nodeKey: 'review', type: 'HUMAN', name: '评审', status: 'RUNNING', dependsOn: ['n1'] }],
    });
    mockControllerStatus('offline');
    await expect(workflowInstanceService.rejectNode('user-1', 'inst-1', 'n2', 'x')).rejects.toThrow(
      '工作流实例不可用（控制器离线或已删除），请先接续后再操作',
    );
    expect(workflowEngine.transitionSequence).not.toHaveBeenCalled();
  });
});


describe('WorkflowInstanceService 查询排除已删除实例', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('listForWorkspace 过滤 deletedAt: null', async () => {
    const lean = vi.fn().mockResolvedValue([]);
    const sort = vi.fn().mockReturnValue({ lean });
    const select = vi.fn().mockReturnValue({ sort });
    vi.mocked(WorkflowInstance.find).mockReturnValue({ select } as never);

    await workflowInstanceService.listForWorkspace('user-1', 'ws-1');

    expect(WorkflowInstance.find).toHaveBeenCalledWith({
      userId: 'user-1',
      deletedAt: null,
      archivedAt: null,
      $or: [
        { workingDirectoryId: 'ws-1' },
        {
          $and: [
            { $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] },
            { workspaceId: 'ws-1' },
          ],
        },
      ],
    });
  });

  it('listForWorkspace(archived=true) 仅返回已归档实例', async () => {
    const lean = vi.fn().mockResolvedValue([]);
    const sort = vi.fn().mockReturnValue({ lean });
    const select = vi.fn().mockReturnValue({ sort });
    vi.mocked(WorkflowInstance.find).mockReturnValue({ select } as never);

    await workflowInstanceService.listForWorkspace('user-1', 'ws-1', true);

    expect(WorkflowInstance.find).toHaveBeenCalledWith({
      userId: 'user-1',
      deletedAt: null,
      archivedAt: { $ne: null },
      $or: [
        { workingDirectoryId: 'ws-1' },
        {
          $and: [
            { $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] },
            { workspaceId: 'ws-1' },
          ],
        },
      ],
    });
  });

  it('findById 过滤 deletedAt: null', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(null));

    const result = await workflowInstanceService.findById('inst-1', 'user-1');

    expect(WorkflowInstance.findOne).toHaveBeenCalledWith({
      _id: 'inst-1',
      userId: 'user-1',
      deletedAt: null,
    });
    expect(result).toBeNull();
  });
});

describe('WorkflowInstanceService.list 过滤条件组装', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function mockFind() {
    const lean = vi.fn().mockResolvedValue([]);
    const sort = vi.fn().mockReturnValue({ lean });
    const select = vi.fn().mockReturnValue({ sort });
    vi.mocked(WorkflowInstance.find).mockReturnValue({ select } as never);
    return select;
  }

  it('无参数：恒有 userId + deletedAt:null + archivedAt:null，且排除 nodes.prefilledInput', async () => {
    const select = mockFind();
    await workflowInstanceService.list('user-1');
    expect(select).toHaveBeenCalledWith({ 'nodes.prefilledInput': 0 });
    expect(WorkflowInstance.find).toHaveBeenCalledWith({
      userId: 'user-1',
      deletedAt: null,
      archivedAt: null,
    });
  });

  it('仅 workspaceId', async () => {
    mockFind();
    await workflowInstanceService.list('user-1', { workingDirectoryId: 'ws-1' });
    expect(WorkflowInstance.find).toHaveBeenCalledWith({
      userId: 'user-1',
      deletedAt: null,
      archivedAt: null,
      $or: [
        { workingDirectoryId: 'ws-1' },
        {
          $and: [
            { $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] },
            { workspaceId: 'ws-1' },
          ],
        },
      ],
    });
  });

  it('仅 controllerId', async () => {
    mockFind();
    await workflowInstanceService.list('user-1', { controllerId: 'ctrl-1' });
    expect(WorkflowInstance.find).toHaveBeenCalledWith({
      userId: 'user-1',
      deletedAt: null,
      archivedAt: null,
      controllerId: 'ctrl-1',
    });
  });

  it('workspaceId + controllerId 同传取交集', async () => {
    mockFind();
    await workflowInstanceService.list('user-1', { workingDirectoryId: 'ws-1', controllerId: 'ctrl-1' });
    expect(WorkflowInstance.find).toHaveBeenCalledWith({
      userId: 'user-1',
      deletedAt: null,
      archivedAt: null,
      controllerId: 'ctrl-1',
      $or: [
        { workingDirectoryId: 'ws-1' },
        {
          $and: [
            { $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] },
            { workspaceId: 'ws-1' },
          ],
        },
      ],
    });
  });

  it('archived=true 仅归档（archivedAt $ne null）', async () => {
    mockFind();
    await workflowInstanceService.list('user-1', { archived: true, controllerId: 'ctrl-1' });
    expect(WorkflowInstance.find).toHaveBeenCalledWith({
      userId: 'user-1',
      deletedAt: null,
      archivedAt: { $ne: null },
      controllerId: 'ctrl-1',
    });
  });
});

describe('WorkflowInstanceService.deleteInstance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function mockSessions(ids: string[]) {
    const lean = vi.fn().mockResolvedValue(ids.map((id) => ({ _id: oid(id) })));
    const select = vi.fn().mockReturnValue({ lean });
    vi.mocked(Session.find).mockReturnValue({ select } as never);
  }

  it('软删除：先标记 deletedAt，再逐个删除流程下全部会话，返回 true', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery({ _id: oid('inst-1'), userId: oid('user-1') }),
    );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({} as never);
    mockSessions(['sess-1', 'sess-2']);
    vi.mocked(sessionService.delete).mockResolvedValue(true as never);

    const result = await workflowInstanceService.deleteInstance('user-1', 'inst-1');

    expect(result).toBe(true);
    // 先标记删除（阻断引擎/兜底），再删会话
    expect(WorkflowInstance.updateOne).toHaveBeenCalledWith(
      { _id: 'inst-1' },
      {
        $set: expect.objectContaining({
          deletedAt: expect.any(Date),
          concurrencySlotHeld: false,
          concurrencySlotAcquiredAt: null,
          queueControllerId: null,
          queueSeq: null,
          queueQueuedAt: null,
          queueClaimedAt: null,
          queueClaimExpiresAt: null,
          queueClaimToken: null,
        }),
      },
    );
    expect(vi.mocked(WorkflowInstance.updateOne).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(sessionService.delete).mock.invocationCallOrder[0],
    );
    expect(compactCoordinator.cancelFlowsByInstance).toHaveBeenCalledWith('inst-1', 'instance_deleted');
    expect(vi.mocked(compactCoordinator.cancelFlowsByInstance).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(sessionService.delete).mock.invocationCallOrder[0],
    );
    expect(Session.find).toHaveBeenCalledWith({ workflowInstanceId: 'inst-1' });
    expect(sessionService.delete).toHaveBeenCalledTimes(2);
    expect(vi.mocked(sessionService.delete).mock.calls[0][0]).toBe('sess-1');
    expect(vi.mocked(sessionService.delete).mock.calls[1][0]).toBe('sess-2');
  });

  it('单个会话删除失败不中断其余会话清理', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery({ _id: oid('inst-1'), userId: oid('user-1') }),
    );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({} as never);
    mockSessions(['sess-1', 'sess-2']);
    vi.mocked(sessionService.delete)
      .mockRejectedValueOnce(new Error('worktree 清理失败'))
      .mockResolvedValueOnce(true as never);
    testLog.reset();

    await expect(workflowInstanceService.deleteInstance('user-1', 'inst-1')).resolves.toBe(true);

    expect(sessionService.delete).toHaveBeenCalledTimes(2);
    expect(testLog.records.some((r) => r.level === 'error')).toBe(true);
  });

  it('压缩流程清理异常不阻塞实例删除返回', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery({ _id: oid('inst-1'), userId: oid('user-1') }),
    );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({} as never);
    mockSessions(['sess-1']);
    vi.mocked(sessionService.delete).mockResolvedValue(true as never);
    vi.mocked(compactCoordinator.cancelFlowsByInstance).mockImplementationOnce(() => {
      throw new Error('cleanup boom');
    });
    testLog.reset();

    await expect(workflowInstanceService.deleteInstance('user-1', 'inst-1')).resolves.toBe(true);
    expect(sessionService.delete).toHaveBeenCalledTimes(1);
    expect(testLog.records.some((r) => r.event === 'delete-instance-compact-cleanup-failed')).toBe(true);
  });

  it('实例不存在、无权限或已删除时拒绝', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(null));
    vi.mocked(WorkflowInstance.updateOne).mockClear();

    await expect(workflowInstanceService.deleteInstance('user-1', 'inst-x')).rejects.toThrow(/不存在/);
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
    expect(sessionService.delete).not.toHaveBeenCalled();
  });

  it('Worktree 清理失败时标记 worktreeCleanupFailed', async () => {
    vi.mocked(WorkflowInstance.findOne)
      .mockReturnValueOnce(
        leanQuery({
          _id: oid('inst-1'),
          userId: oid('user-1'),
          workflowWorktreePath: '/worktrees/my-project/workflow-test',
          workflowWorktreeBranch: 'workflow/test',
          workspaceId: oid('ws-1'),
          controllerId: oid('ctrl-1'),
        }),
      );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({} as never);
    mockSessions([]);
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(
      leanQuery({ _id: oid('ws-1'), path: '/home/user/project', name: 'my-project' }),
    );
    // 模拟 git:worktree:remove 返回失败
    mockRedis.publish.mockResolvedValue(1 as never);
    mockRedis.get.mockResolvedValue(JSON.stringify({ success: false, error: 'branch not found' }));
    mockRedis.del.mockResolvedValue(null as never);
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);

    const result = await workflowInstanceService.deleteInstance('user-1', 'inst-1');

    expect(result).toBe(true);
    // 应调用 publish 发送 git:worktree:remove
    expect(mockRedis.publish).toHaveBeenCalledWith(
      'session:command',
      expect.stringContaining('git:worktree:remove'),
    );
    // 应写入 worktreeCleanupFailed 标记
    expect(WorkflowInstance.updateOne).toHaveBeenCalledWith(
      { _id: 'inst-1' },
      { $set: { worktreeCleanupFailed: true } },
    );
  });

  it('Worktree 清理时所属工作区已删除：记日志并标记 worktreeCleanupFailed', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValueOnce(
      leanQuery({
        _id: oid('inst-1'),
        userId: oid('user-1'),
        workflowWorktreePath: '/worktrees/my-project/workflow-test',
        workflowWorktreeBranch: 'workflow/test',
        workspaceId: oid('ws-gone'),
        controllerId: oid('ctrl-1'),
      }),
    );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({} as never);
    mockSessions([]);
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(null));
    testLog.reset();

    const result = await workflowInstanceService.deleteInstance('user-1', 'inst-1');

    expect(result).toBe(true);
    // 无法推导 repoPath：不得静默跳过，标记待回收并留下日志
    expect(WorkflowInstance.updateOne).toHaveBeenCalledWith(
      { _id: 'inst-1' },
      { $set: { worktreeCleanupFailed: true } },
    );
    expect(mockRedis.publish).not.toHaveBeenCalled();
    expect(
      testLog.records.some(
        (r) => (r as { event?: string }).event === 'delete-instance-workspace-missing',
      ),
    ).toBe(true);
  });

  it('无 Worktree 的实例删除时不触发清理', async () => {
    vi.mocked(WorkflowInstance.findOne)
      .mockReturnValueOnce(
        leanQuery({
          _id: oid('inst-1'),
          userId: oid('user-1'),
        }),
      );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({} as never);
    mockSessions([]);

    const result = await workflowInstanceService.deleteInstance('user-1', 'inst-1');

    expect(result).toBe(true);
    // 不应调用 publish（无 worktree 需清理）
    expect(mockRedis.publish).not.toHaveBeenCalled();
    // 不应写入 worktreeCleanupFailed 标记
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalledWith(
      { _id: 'inst-1' },
      { $set: { worktreeCleanupFailed: true } },
    );
  });
});


describe('WorkflowInstanceService.setArchived', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('归档：置 archivedAt 为当前时间，返回 true', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery({ _id: oid('inst-1'), userId: oid('user-1') }),
    );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({} as never);

    const result = await workflowInstanceService.setArchived('user-1', 'inst-1', true);

    expect(result).toBe(true);
    expect(WorkflowInstance.updateOne).toHaveBeenCalledWith(
      { _id: 'inst-1' },
      { $set: { archivedAt: expect.any(Date) } },
    );
  });

  it('取消归档：archivedAt 置回 null', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery({ _id: oid('inst-1'), userId: oid('user-1'), archivedAt: new Date() }),
    );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({} as never);

    const result = await workflowInstanceService.setArchived('user-1', 'inst-1', false);

    expect(result).toBe(true);
    expect(WorkflowInstance.updateOne).toHaveBeenCalledWith(
      { _id: 'inst-1' },
      { $set: { archivedAt: null } },
    );
  });

  it('实例不存在、无权限或已删除时拒绝', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(null));

    await expect(workflowInstanceService.setArchived('user-1', 'inst-x', true)).rejects.toThrow(/不存在/);
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
  });
});

describe('normalizeWorkflowName', () => {
  it('T-RN5 首尾空白被 trim，64 字符边界通过', () => {
    expect(normalizeWorkflowName('  工作流实例  ')).toBe('工作流实例');
    const boundary = 'a'.repeat(64);
    expect(normalizeWorkflowName(boundary)).toBe(boundary);
  });

  it('T-RN2 空串 / 纯空白 / 65 字符抛 invalid workflow name', () => {
    expect(() => normalizeWorkflowName('')).toThrow('invalid workflow name');
    expect(() => normalizeWorkflowName('   ')).toThrow('invalid workflow name');
    expect(() => normalizeWorkflowName('a'.repeat(65))).toThrow('invalid workflow name');
  });
});

describe('WorkflowInstanceService.rename', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-RN1 成功：名称 trim 后落库并返回新名称', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery({ _id: oid('inst-1'), userId: oid('user-1'), name: '旧名称' }),
    );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ matchedCount: 1 } as never);
    vi.mocked(WorkflowInstance.findById).mockReturnValue(
      leanQuery({ _id: oid('inst-1'), name: '新名称' }),
    );

    const result = await workflowInstanceService.rename('user-1', 'inst-1', '  新名称  ');

    expect(WorkflowInstance.findOne).toHaveBeenCalledWith({ _id: 'inst-1', userId: 'user-1' });
    expect(WorkflowInstance.updateOne).toHaveBeenCalledWith(
      { _id: 'inst-1', deletedAt: null },
      { $set: { name: '新名称' } },
    );
    expect(result).toMatchObject({ name: '新名称' });
  });

  it('T-RN2 空 / 纯空白 / 65 字符拒绝且不写库', async () => {
    for (const raw of ['', '   ', 'a'.repeat(65)]) {
      await expect(workflowInstanceService.rename('user-1', 'inst-1', raw)).rejects.toThrow(
        'invalid workflow name',
      );
    }
    expect(WorkflowInstance.findOne).not.toHaveBeenCalled();
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
  });

  it('T-RN3 他人实例 / 不存在拒绝', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(null));

    await expect(workflowInstanceService.rename('user-1', 'inst-x', '新名称')).rejects.toThrow(
      'Workflow instance not found',
    );
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
  });

  it('T-RN4 已软删除实例拒绝且文案明确', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery({ _id: oid('inst-1'), userId: oid('user-1'), deletedAt: new Date() }),
    );

    await expect(workflowInstanceService.rename('user-1', 'inst-1', '新名称')).rejects.toThrow(
      'Workflow instance is deleted',
    );
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
  });

  it('T-RN6 更新瞬间已删除（matchedCount=0）按已删除处理', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery({ _id: oid('inst-1'), userId: oid('user-1') }),
    );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ matchedCount: 0 } as never);

    await expect(workflowInstanceService.rename('user-1', 'inst-1', '新名称')).rejects.toThrow(
      'Workflow instance is deleted',
    );
  });

  it('返回文档缺失时抛 not found（同一请求窗口兜底）', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery({ _id: oid('inst-1'), userId: oid('user-1') }),
    );
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ matchedCount: 1 } as never);
    vi.mocked(WorkflowInstance.findById).mockReturnValue(leanQuery(null));

    await expect(workflowInstanceService.rename('user-1', 'inst-1', '新名称')).rejects.toThrow(
      'Workflow instance not found',
    );
  });
});

describe('WorkflowInstanceService 追加提示词与联动注销', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    mockRedis.del.mockResolvedValue(1);
    vi.mocked(prHandlerRegistry.unregisterByInstance).mockResolvedValue(0);
  });

  it('setAdditionalPrompt 同 key 覆盖并拒绝系统键', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery({ _id: 'inst-1', additionalPrompts: {} }));
    vi.mocked(WorkflowInstance.findOneAndUpdate).mockReturnValue(leanQuery({ _id: 'inst-1' }));
    await workflowInstanceService.setAdditionalPrompt('user-1', 'inst-1', 'my-note', 'v');
    expect(WorkflowInstance.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'inst-1', userId: 'user-1', deletedAt: null },
      { $set: { 'additionalPrompts.my-note': 'v' } },
      { returnDocument: 'after' },
    );

    await expect(
      workflowInstanceService.setAdditionalPrompt('user-1', 'inst-1', 'github-pr', 'x'),
    ).rejects.toThrow(/系统保留/);
    await expect(
      workflowInstanceService.setAdditionalPrompt('user-1', 'inst-1', 'bad.key', 'x'),
    ).rejects.toThrow(/key 非法/);
    // 系统键大小写不敏感拦截
    await expect(
      workflowInstanceService.setAdditionalPrompt('user-1', 'inst-1', 'GitHub-PR', 'x'),
    ).rejects.toThrow(/系统保留/);
    // key 超长拦截
    await expect(
      workflowInstanceService.setAdditionalPrompt('user-1', 'inst-1', 'a'.repeat(65), 'x'),
    ).rejects.toThrow(/key 非法/);
    // 条数上限：已满且新增 key 拒绝；同 key 覆盖仍允许
    const full = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`k-${i}`, 'v']),
    );
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery({ _id: 'inst-1', additionalPrompts: full }));
    await expect(
      workflowInstanceService.setAdditionalPrompt('user-1', 'inst-1', 'new-key', 'x'),
    ).rejects.toThrow(/数量已达上限/);
    await expect(
      workflowInstanceService.setAdditionalPrompt('user-1', 'inst-1', 'k-0', 'updated'),
    ).resolves.toBeTruthy();
  });

  it('removeAdditionalPrompt 幂等删除并拒绝系统键', async () => {
    vi.mocked(WorkflowInstance.findOneAndUpdate).mockReturnValue(leanQuery({ _id: 'inst-1' }));
    await workflowInstanceService.removeAdditionalPrompt('user-1', 'inst-1', 'my-note');
    expect(WorkflowInstance.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: 'inst-1', userId: 'user-1', deletedAt: null },
      { $unset: { 'additionalPrompts.my-note': 1 } },
      { returnDocument: 'after' },
    );
    await expect(
      workflowInstanceService.removeAdditionalPrompt('user-1', 'inst-1', 'github-pr-review'),
    ).rejects.toThrow(/系统保留/);
  });

  it('syncGithubPrPrompt 有勾选写 github-pr，全部取消则删除', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery({ nodes: [{ type: 'HUMAN', linkUpstreamPullRequest: true }] }),
    );
    await expect(workflowInstanceService.syncGithubPrPrompt('inst-1')).resolves.toBe(true);
    expect(WorkflowInstance.updateOne).toHaveBeenCalledWith(
      { _id: 'inst-1' },
      { $set: { 'additionalPrompts.github-pr': expect.stringContaining('## GitHub Pull Request 联动') } },
    );

    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery({ nodes: [{ type: 'HUMAN', linkUpstreamPullRequest: false }] }),
    );
    await expect(workflowInstanceService.syncGithubPrPrompt('inst-1')).resolves.toBe(false);
    expect(WorkflowInstance.updateOne).toHaveBeenCalledWith(
      { _id: 'inst-1' },
      { $unset: { 'additionalPrompts.github-pr': 1 } },
    );
  });

  it('归档解除关联，取消归档不解除', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery({ _id: 'inst-1' }));
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({} as never);

    await workflowInstanceService.setArchived('user-1', 'inst-1', true);
    expect(prHandlerRegistry.unregisterByInstance).toHaveBeenCalledWith('inst-1', 'ARCHIVED');

    vi.mocked(prHandlerRegistry.unregisterByInstance).mockClear();
    await workflowInstanceService.setArchived('user-1', 'inst-1', false);
    expect(prHandlerRegistry.unregisterByInstance).not.toHaveBeenCalled();
  });

  it('删除实例解除关联', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery({ _id: 'inst-1', name: 'demo' }));
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({} as never);
    const select = vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });
    vi.mocked(Session.find).mockReturnValue({ select } as never);

    await workflowInstanceService.deleteInstance('user-1', 'inst-1');
    expect(prHandlerRegistry.unregisterByInstance).toHaveBeenCalledWith('inst-1', 'DELETED');
  });

  it('实例化时任一人类节点勾选则写入 github-pr', async () => {
    vi.mocked(ConfiguredWorkflow.findOne).mockReturnValue(
      leanQuery(makeConfigured({ preferredIsolationMode: 'SUB_WORKER_PREFERRED' })),
    );
    vi.mocked(WorkingDirectory.findOne).mockReturnValue(leanQuery(makeWorkspace()));
    mockCapabilities(['opencode']);
    vi.mocked(WorkflowInstance.create).mockImplementation(((doc: unknown) => Promise.resolve(doc)) as never);
    const nodes = makeNodes().map((n) =>
      n.type === 'HUMAN' ? { ...n, linkUpstreamPullRequest: true } : n,
    );

    await workflowInstanceService.instantiate('user-1', instantiateInput({ nodes }) as never);

    expect(WorkflowInstance.create).toHaveBeenCalledWith(
      expect.objectContaining({
        additionalPrompts: { 'github-pr': expect.stringContaining('## GitHub Pull Request 联动') },
      }),
    );
  });
});

describe('WorkflowInstanceService.failNode（人工立即失败，T-MNF2~T-MNF6）', () => {
  function makeFailNode(overrides: Record<string, unknown> = {}) {
    return {
      nodeId: 'n1',
      nodeKey: 'exec',
      type: 'AI',
      name: '执行',
      status: 'RUNNING',
      sessionId: 'sess-1',
      dependsOn: [],
      retryCount: 2,
      nextRetryAt: new Date(),
      retryPhase: 'SCHEDULED',
      retryDeadlineAt: new Date(),
      retryTrigger: 'ENDED',
      ...overrides,
    };
  }

  function makeFailInstance(nodeOverrides: Record<string, unknown> = {}) {
    return {
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      nodes: [makeFailNode(nodeOverrides)],
    };
  }

  function mockControllerStatus(status: string | null) {
    vi.mocked(Controller.findById).mockReturnValue({
      select: () => ({ lean: () => Promise.resolve(status === null ? null : { status }) }),
    } as never);
  }

  function failedDoc(overrides: Record<string, unknown> = {}) {
    return {
      nodeId: 'n1',
      status: 'FAILED',
      sessionId: 'sess-1',
      retryCount: 2,
      nextRetryAt: null,
      retryPhase: null,
      failInfo: { reason: '人工标记失败', source: 'MANUAL', at: new Date() },
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockControllerStatus('online');
    vi.mocked(sessionService.close).mockResolvedValue(true);
  });

  it('T-MNF2 门控矩阵：归属/节点存在/不可用/AI 类型/引擎状态机文案', async () => {
    // 非归属或不存在
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(null));
    await expect(workflowInstanceService.failNode('user-2', 'inst-1', 'n1')).rejects.toThrow(
      '工作流实例不存在或无权限',
    );

    // 节点缺失
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeFailInstance()));
    await expect(workflowInstanceService.failNode('user-1', 'inst-1', 'missing')).rejects.toThrow(
      '工作流实例中不存在节点：missing',
    );

    // 控制器离线
    mockControllerStatus('offline');
    await expect(workflowInstanceService.failNode('user-1', 'inst-1', 'n1')).rejects.toThrow(
      '工作流实例不可用（控制器离线或已删除），请先接续后再操作',
    );
    // 控制器文档缺失（已删除）同文案
    mockControllerStatus(null);
    await expect(workflowInstanceService.failNode('user-1', 'inst-1', 'n1')).rejects.toThrow(
      '工作流实例不可用（控制器离线或已删除），请先接续后再操作',
    );
    mockControllerStatus('online');
    expect(workflowEngine.transition).not.toHaveBeenCalled();

    // HUMAN / FLAG 节点
    for (const type of ['HUMAN', 'FLAG']) {
      vi.mocked(WorkflowInstance.findOne).mockReturnValue(
        leanQuery(makeFailInstance({ type, status: 'RUNNING' })),
      );
      await expect(workflowInstanceService.failNode('user-1', 'inst-1', 'n1')).rejects.toThrow(
        '仅 AI 节点支持立即失败',
      );
    }
    expect(workflowEngine.transition).not.toHaveBeenCalled();

    // 非 RUNNING/REWORK：引擎拒绝文案原样冒泡
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeFailInstance({ status: 'DONE' })));
    vi.mocked(workflowEngine.transition).mockRejectedValue(
      new Error('节点「执行」当前状态为 DONE，不允许执行「标记失败」（fail）'),
    );
    await expect(workflowInstanceService.failNode('user-1', 'inst-1', 'n1')).rejects.toThrow(
      '节点「执行」当前状态为 DONE，不允许执行「标记失败」（fail）',
    );
  });

  it('T-MNF3 成功路径：先引擎转移落库、后关闭会话（载荷与返回节点）', async () => {
    const calls: string[] = [];
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeFailInstance()));
    vi.mocked(workflowEngine.transition).mockImplementation((async () => {
      calls.push('transition');
      return failedDoc();
    }) as never);
    vi.mocked(sessionService.close).mockImplementation((async () => {
      calls.push('close');
      return true;
    }) as never);

    const result = await workflowInstanceService.failNode('user-1', 'inst-1', 'n1');

    expect(calls).toEqual(['transition', 'close']);
    expect(vi.mocked(workflowEngine.transition).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(sessionService.close).mock.invocationCallOrder[0],
    );
    expect(workflowEngine.transition).toHaveBeenCalledWith('inst-1', 'n1', 'fail', {
      reason: '人工标记失败',
      source: 'MANUAL',
    });
    expect(sessionService.close).toHaveBeenCalledWith('sess-1', 'user-1', {
      suppressFallback: true,
      reason: 'workflow_node_manual_fail',
    });
    expect(result).toMatchObject({
      status: 'FAILED',
      failInfo: { source: 'MANUAL', reason: '人工标记失败' },
      nextRetryAt: null,
      retryPhase: null,
    });
  });

  it('T-MNF4 close 抛错仅告警：不抛出、节点保持 FAILED（不回滚）', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeFailInstance()));
    vi.mocked(workflowEngine.transition).mockResolvedValue(failedDoc() as never);
    vi.mocked(sessionService.close).mockRejectedValue(new Error('controller unreachable'));

    await expect(workflowInstanceService.failNode('user-1', 'inst-1', 'n1')).resolves.toMatchObject({
      status: 'FAILED',
    });
    expect(sessionService.close).toHaveBeenCalledTimes(1);
    // 不回滚：转移只调用一次，无补偿写库
    expect(workflowEngine.transition).toHaveBeenCalledTimes(1);
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
  });

  it('T-MNF5 节点无 sessionId（启动失败场景）：跳过 close，其余行为不变', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery(makeFailInstance({ sessionId: null })),
    );
    vi.mocked(workflowEngine.transition).mockResolvedValue(failedDoc({ sessionId: null }) as never);

    await expect(workflowInstanceService.failNode('user-1', 'inst-1', 'n1')).resolves.toMatchObject({
      status: 'FAILED',
    });
    expect(sessionService.close).not.toHaveBeenCalled();
  });

  it('T-MNF6 reason 归一：缺省/空白 → 人工标记失败；trim；600 字截断至 500', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeFailInstance()));
    vi.mocked(workflowEngine.transition).mockResolvedValue(failedDoc() as never);

    await workflowInstanceService.failNode('user-1', 'inst-1', 'n1');
    expect(vi.mocked(workflowEngine.transition).mock.calls[0][3]).toMatchObject({ reason: '人工标记失败' });

    await workflowInstanceService.failNode('user-1', 'inst-1', 'n1', '   ');
    expect(vi.mocked(workflowEngine.transition).mock.calls[1][3]).toMatchObject({ reason: '人工标记失败' });

    await workflowInstanceService.failNode('user-1', 'inst-1', 'n1', '  卡住了  ');
    expect(vi.mocked(workflowEngine.transition).mock.calls[2][3]).toMatchObject({ reason: '卡住了' });

    await workflowInstanceService.failNode('user-1', 'inst-1', 'n1', 'x'.repeat(600));
    const truncated = vi.mocked(workflowEngine.transition).mock.calls[3][3] as { reason: string };
    expect(truncated.reason).toHaveLength(500);

    // 纯函数口径
    expect(normalizeManualFailReason(null)).toBe('人工标记失败');
    expect(normalizeManualFailReason(undefined)).toBe('人工标记失败');
    expect(normalizeManualFailReason(' a ')).toBe('a');
  });
});


describe('WorkflowInstanceService.listLight（QuickJump / NeedsYou 轻量投影）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('复用 list 可见性过滤且仅 select 轻字段（不含 blackboard/prompts/agentConfig）', async () => {
    const lean = vi.fn().mockResolvedValue([]);
    const sort = vi.fn().mockReturnValue({ lean });
    const select = vi.fn().mockReturnValue({ sort });
    vi.mocked(WorkflowInstance.find).mockReturnValue({ select } as never);

    await workflowInstanceService.listLight('user-1', { archived: false });

    expect(WorkflowInstance.find).toHaveBeenCalledWith({
      userId: 'user-1',
      deletedAt: null,
      archivedAt: null,
    });
    expect(select).toHaveBeenCalledTimes(1);
    const fields = String(select.mock.calls[0]![0]);
    expect(fields).toContain('_id name controllerId workingDirectoryId resourceWorkspaceId');
    expect(fields).toContain('nodes.nodeId nodes.name nodes.type nodes.status nodes.description nodes.dependsOn nodes.startedAt nodes.createdAt nodes.sessionId');
    expect(fields).toContain('finishedAt deletedAt archivedAt lastNodeName currentNodeNames createdAt updatedAt');
    expect(fields).not.toContain('blackboard');
    expect(fields).not.toContain('blackboardTrash');
    expect(fields).not.toContain('additionalPrompts');
    expect(fields).not.toContain('nodes.prompts');
    expect(fields).not.toContain('nodes.agentConfig');
    expect(sort).toHaveBeenCalledWith({ createdAt: -1 });
  });
});


describe('WorkflowInstanceService 全局工作区只读守卫（#894 API-WB-26）', () => {
  it('developer 在全局工作区调用 completeHumanNode/rejectNode 在读取/状态机前拒绝且零副作用', async () => {
    vi.clearAllMocks();
    const readOnlyCtx = {
      id: 'ws-global',
      tenantId: 'tenant-1',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: 'ws-global',
    };
    await runWithWorkspace(readOnlyCtx, async () => {
      await expect(
        workflowInstanceService.completeHumanNode('user-1', 'inst-1', 'node-1', 'x'),
      ).rejects.toThrow('global workspace is read-only');
      await expect(
        workflowInstanceService.rejectNode('user-1', 'inst-1', 'node-1', 'x'),
      ).rejects.toThrow('global workspace is read-only');
      await expect(
        workflowInstanceService.restartNode('user-1', 'inst-1', 'node-1'),
      ).rejects.toThrow('global workspace is read-only');
    });
    expect(WorkflowInstance.findOne).not.toHaveBeenCalled();
    expect(Controller.findById).not.toHaveBeenCalled();
    expect(workflowEngine.transition).not.toHaveBeenCalled();
  });
});


describe('WorkflowInstanceService.restartNode 阶段二错误冒泡', () => {
  it('引擎阶段二抛错原样冒泡（不吞成节点成功）', async () => {
    vi.clearAllMocks();
    mockControllerStatus('online');
    const instance = {
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      deletedAt: null,
      nodes: [
        {
          nodeId: 'node-1',
          nodeKey: 'ai',
          type: 'AI',
          name: '执行',
          stage: '阶段',
          status: 'RUNNING',
          dependsOn: [],
          reworkCount: 0,
          agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
        },
      ],
    };
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(instance) as never);
    vi.mocked(workflowEngine.transition).mockRejectedValueOnce(new Error('节点会话启动失败'));

    await expect(
      workflowInstanceService.restartNode('user-1', 'inst-1', 'node-1'),
    ).rejects.toThrow('节点会话启动失败');
    expect(workflowEngine.transition).toHaveBeenCalledWith('inst-1', 'node-1', 'restart', { agentConfig: undefined });
  });

  it('不可用实例在读取/能力探测前拒绝且错误文案不变', async () => {
    vi.clearAllMocks();
    mockControllerStatus('offline');
    const instance = {
      _id: oid('inst-1'),
      userId: oid('user-1'),
      controllerId: oid('ctrl-1'),
      deletedAt: null,
      nodes: [{ nodeId: 'node-1', nodeKey: 'ai', type: 'AI', name: '执行', stage: '阶段', status: 'RUNNING', dependsOn: [], reworkCount: 0 }],
    };
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(instance) as never);
    await expect(
      workflowInstanceService.restartNode('user-1', 'inst-1', 'node-1'),
    ).rejects.toThrow('工作流实例不可用（控制器离线或已删除），请先接续后再操作');
    expect(workflowEngine.transition).not.toHaveBeenCalled();
  });
});
