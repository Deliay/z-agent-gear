import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/configured-workflow.js', () => ({
  ConfiguredWorkflow: {
    find: vi.fn(),
    findOne: vi.fn(),
    create: vi.fn(),
  },
}));

vi.mock('../../models/workflow-template.js', () => ({
  WorkflowTemplate: {
    findOne: vi.fn(),
  },
  WORKFLOW_NODE_SESSION_BEHAVIORS: ['NEW_SESSION', 'ORIGINAL_SESSION'],
}));

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    exists: vi.fn(),
  },
}));

vi.mock('../../models/controller.js', () => ({
  Controller: {
    findOne: vi.fn(),
  },
}));

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

import { copyFromTemplate, configuredWorkflowService } from './configured.js';
import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import { WorkflowTemplate } from '../../models/workflow-template.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Controller } from '../../models/controller.js';
import { getRedisClient } from '../../middleware/redis.js';
import { runWithWorkspace } from '../workspace-context.js';

const mockRedis = { get: vi.fn() };

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

function leanQuery(result: unknown) {
  return { lean: vi.fn().mockResolvedValue(result) } as never;
}

function makeTemplate() {
  const nodes: {
    nodeKey: string;
    type: string;
    name: string;
    description?: string | null;
    stage: string;
    prompts?: string[];
    artifactTitles?: string[];
    dependsOn: string[];
    requiresWorktree: boolean;
  }[] = [
    {
      nodeKey: 'requirement',
      type: 'HUMAN',
      name: '产品需求',
      description: '输入需求',
      stage: '需求',
      dependsOn: [],
      requiresWorktree: false,
    },
    {
      nodeKey: 'tech-design',
      type: 'AI',
      name: '技术方案',
      description: null,
      stage: '设计',
      prompts: ['产出技术方案'],
      artifactTitles: ['技术方案文档'],
      dependsOn: ['requirement'],
      requiresWorktree: true,
    },
  ];
  return {
    _id: oid('tpl-1'),
    userId: oid('user-1'),
    name: '开发工作流',
    version: 3,
    isBuiltin: false,
    nodes,
  };
}

function makeInput(overrides: Record<string, unknown> = {}) {
  const nodes: {
    nodeKey: string;
    type: string;
    name: string;
    stage: string;
    prompts?: string[];
    artifactTitles?: string[];
    dependsOn: string[];
    requiresWorktree: boolean;
    agentConfig?: { acpServerType: string; modeId?: string | null; modelId?: string | null; initNewWorktree: boolean } | null;
  }[] = [
    { nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '需求', dependsOn: [], requiresWorktree: false },
    {
      nodeKey: 'tech-design',
      type: 'AI',
      name: '技术方案',
      stage: '设计',
      prompts: ['产出技术方案'],
      artifactTitles: ['技术方案文档'],
      dependsOn: ['requirement'],
      requiresWorktree: true,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: true },
    },
  ];
  return {
    name: '我的开发流',
    controllerId: 'ctrl-1',
    nodes,
    ...overrides,
  };
}

function mockControllerFound() {
  vi.mocked(Controller.findOne).mockReturnValue(leanQuery({ _id: oid('ctrl-1'), userId: oid('user-1'), name: 'dev-machine' }));
}

function mockCapabilities(types: string[]) {
  mockRedis.get.mockResolvedValue(
    JSON.stringify({ servers: types.map((t) => ({ type: t, available: true })), checkedAt: new Date().toISOString() }),
  );
}

describe('copyFromTemplate', () => {
  it('生成快照副本：深拷贝 nodes、记录来源模板与版本', () => {
    const template = makeTemplate();
    const snapshot = copyFromTemplate(template as never, makeInput() as never);

    expect(snapshot.sourceTemplateId).toBe('tpl-1');
    expect(snapshot.sourceTemplateVersion).toBe(3);
    expect(snapshot.name).toBe('我的开发流');
    expect(snapshot.nodes).toHaveLength(2);
    expect(snapshot.nodes[0]).toMatchObject({ nodeKey: 'requirement', type: 'HUMAN', agentConfig: null });
    expect(snapshot.nodes[1]).toMatchObject({
      nodeKey: 'tech-design',
      prompts: ['产出技术方案'],
      artifactTitles: ['技术方案文档'],
      agentConfig: { acpServerType: 'opencode', initNewWorktree: true },
    });
  });

  it('快照隔离：复制后修改模板不影响副本', () => {
    const template = makeTemplate();
    const snapshot = copyFromTemplate(template as never, makeInput() as never);

    // 修改模板的标量字段与数组内容
    template.nodes[1].name = '被改掉的模板节点';
    template.nodes[1].prompts!.push('新增提示词');
    template.nodes[1].dependsOn.push('extra');

    expect(snapshot.nodes[1].name).toBe('技术方案');
    expect(snapshot.nodes[1].prompts).toEqual(['产出技术方案']);
    expect(snapshot.nodes[1].dependsOn).toEqual(['requirement']);
  });

  it('归一工作流名称，并保留 sortOrder 与 input 可编辑字段', () => {
    const template = makeTemplate();
    (template.nodes[0] as { sortOrder?: number }).sortOrder = 3;
    (template.nodes[1] as { sortOrder?: number }).sortOrder = 7;

    const snapshot = copyFromTemplate(template as never, makeInput({
      name: '  我的开发流  ',
      nodes: [
        { nodeKey: 'requirement', name: '需求（改名）', sortOrder: 9, agentConfig: null },
        { nodeKey: 'tech-design', agentConfig: { acpServerType: 'opencode', initNewWorktree: true } },
      ],
    }) as never);

    expect(snapshot.name).toBe('我的开发流');
    expect(snapshot.nodes[0].name).toBe('需求（改名）');
    // input 显式 sortOrder 优先；未提供时保留模板 sortOrder
    expect(snapshot.nodes[0].sortOrder).toBe(9);
    expect(snapshot.nodes[1].sortOrder).toBe(7);
  });

  it('名称为空白/超长时拒绝（invalid workflow name）', () => {
    const template = makeTemplate();
    expect(() => copyFromTemplate(template as never, makeInput({ name: '   ' }) as never)).toThrow(
      'invalid workflow name',
    );
    expect(() =>
      copyFromTemplate(template as never, makeInput({ name: 'x'.repeat(65) }) as never),
    ).toThrow('invalid workflow name');
  });

  it('覆盖节点名做 trim 与 1~64 校验', () => {
    const template = makeTemplate();
    const trimmed = copyFromTemplate(template as never, makeInput({
      nodes: [{ nodeKey: 'requirement', name: '  需求（改名）  ', agentConfig: null }],
    }) as never);
    expect(trimmed.nodes[0].name).toBe('需求（改名）');

    expect(() =>
      copyFromTemplate(template as never, makeInput({
        nodes: [{ nodeKey: 'requirement', name: '   ', agentConfig: null }],
      }) as never),
    ).toThrow(/invalid node name: requirement/);
    expect(() =>
      copyFromTemplate(template as never, makeInput({
        nodes: [{ nodeKey: 'requirement', name: 'x'.repeat(65), agentConfig: null }],
      }) as never),
    ).toThrow(/invalid node name: requirement/);
  });
});

describe('ConfiguredWorkflowService.configure', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    mockControllerFound();
    mockCapabilities(['opencode', 'claude_code']);
    vi.mocked(WorkflowTemplate.findOne).mockReturnValue(leanQuery(makeTemplate()));
  });

  it('成功：创建快照副本并记录来源', async () => {
    vi.mocked(ConfiguredWorkflow.create).mockResolvedValue({ _id: oid('cfg-1') } as never);

    await configuredWorkflowService.configure('user-1', 'tpl-1', makeInput() as never);

    expect(ConfiguredWorkflow.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        controllerId: 'ctrl-1',
        name: '我的开发流',
        sourceTemplateVersion: 3,
      }),
    );
  });

  it('T-CFG-TEAM: 团队工作区上下文内显式落租户工作区/租户（成员可见）', async () => {
    vi.mocked(ConfiguredWorkflow.create).mockResolvedValue({ _id: oid('cfg-1') } as never);

    await runWithWorkspace(
      {
        id: 'ws-team',
        tenantId: 'tenant-team',
        type: 'normal',
        role: 'developer',
        readOnly: false,
        globalWorkspaceId: 'ws-global',
      },
      () => configuredWorkflowService.configure('user-1', 'tpl-1', makeInput() as never),
    );

    expect(ConfiguredWorkflow.create).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceWorkspaceId: 'ws-team',
        tenantId: 'tenant-team',
      }),
    );
  });

  it('模板不存在时拒绝', async () => {
    vi.mocked(WorkflowTemplate.findOne).mockReturnValue(leanQuery(null));
    await expect(configuredWorkflowService.configure('user-1', 'tpl-x', makeInput() as never)).rejects.toThrow(
      /模板不存在/,
    );
  });

  it('controllerId 不属于当前用户时拒绝', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(leanQuery(null));
    await expect(configuredWorkflowService.configure('user-1', 'tpl-1', makeInput() as never)).rejects.toThrow(
      /控制器/,
    );
    expect(ConfiguredWorkflow.create).not.toHaveBeenCalled();
  });

  it('AI 节点缺少 agentConfig 时拒绝并指出节点', async () => {
    const input = makeInput({ nodes: [{ nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '需求', dependsOn: [], requiresWorktree: false }, { nodeKey: 'tech-design', type: 'AI', name: '技术方案', stage: '设计', prompts: ['x'], dependsOn: ['requirement'], requiresWorktree: false }] });
    await expect(configuredWorkflowService.configure('user-1', 'tpl-1', input as never)).rejects.toThrow(
      /技术方案.*Agent 配置|Agent 配置.*技术方案/,
    );
    expect(ConfiguredWorkflow.create).not.toHaveBeenCalled();
  });

  it('acpServerType 不在 controller capabilities 可用列表内时拒绝', async () => {
    const input = makeInput({
      nodes: [
        { nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '需求', dependsOn: [], requiresWorktree: false },
        { nodeKey: 'tech-design', type: 'AI', name: '技术方案', stage: '设计', prompts: ['x'], dependsOn: ['requirement'], requiresWorktree: false, agentConfig: { acpServerType: 'gemini_cli', initNewWorktree: true } },
      ],
    });
    await expect(configuredWorkflowService.configure('user-1', 'tpl-1', input as never)).rejects.toThrow(
      /gemini_cli.*不在|不可用/,
    );
  });

  it('capabilities 缓存缺失（控制器离线）时拒绝', async () => {
    mockRedis.get.mockResolvedValue(null);
    await expect(configuredWorkflowService.configure('user-1', 'tpl-1', makeInput() as never)).rejects.toThrow(
      /能力|capabilities|离线/,
    );
  });

  it('copyFromTemplate 以模板节点为准，input 仅提供 agentConfig', async () => {
    const input = makeInput({ nodes: [{ nodeKey: 'requirement' }, { nodeKey: 'tech-design', agentConfig: { acpServerType: 'opencode', initNewWorktree: true } }] });
    vi.mocked(ConfiguredWorkflow.create).mockResolvedValue({ _id: oid('cfg-1') } as never);
    await expect(configuredWorkflowService.configure('user-1', 'tpl-1', input as never)).resolves.toBeTruthy();
  });

  it('覆盖入口执行完整图校验：AI 节点 prompts 为空 / HUMAN 节点 prompts 非空均拒绝', async () => {
    const aiEmpty = makeInput({
      nodes: [
        { nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '需求', dependsOn: [], requiresWorktree: false, agentConfig: null },
        { nodeKey: 'tech-design', type: 'AI', name: '技术方案', stage: '设计', prompts: [], dependsOn: ['requirement'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', initNewWorktree: true } },
      ],
    });
    await expect(configuredWorkflowService.configure('user-1', 'tpl-1', aiEmpty as never)).rejects.toThrow(
      /至少需要 1 条提示词/,
    );

    const humanPrompts = makeInput({
      nodes: [
        { nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '需求', prompts: ['不该有'], dependsOn: [], requiresWorktree: false, agentConfig: null },
        { nodeKey: 'tech-design', type: 'AI', name: '技术方案', stage: '设计', prompts: ['产出技术方案'], dependsOn: ['requirement'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', initNewWorktree: true } },
      ],
    });
    await expect(configuredWorkflowService.configure('user-1', 'tpl-1', humanPrompts as never)).rejects.toThrow(
      /不允许配置提示词/,
    );
    expect(ConfiguredWorkflow.create).not.toHaveBeenCalled();
  });

  it('覆盖节点名空白/超长时拒绝落库', async () => {
    for (const badName of ['   ', 'x'.repeat(65)]) {
      const input = makeInput({
        nodes: [
          { nodeKey: 'requirement', type: 'HUMAN', name: badName, stage: '需求', dependsOn: [], requiresWorktree: false, agentConfig: null },
          { nodeKey: 'tech-design', type: 'AI', name: '技术方案', stage: '设计', prompts: ['产出技术方案'], dependsOn: ['requirement'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', initNewWorktree: true } },
        ],
      });
      await expect(configuredWorkflowService.configure('user-1', 'tpl-1', input as never)).rejects.toThrow(
        /invalid node name: requirement/,
      );
    }
    expect(ConfiguredWorkflow.create).not.toHaveBeenCalled();
  });
});

describe('ConfiguredWorkflowService.update', () => {
  const existingDoc = () => ({
    _id: oid('cfg-1'),
    userId: oid('user-1'),
    name: '旧名字',
    controllerId: oid('ctrl-1'),
    nodes: [
      { nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '需求', dependsOn: [], requiresWorktree: false, agentConfig: null },
      {
        nodeKey: 'tech-design',
        type: 'AI',
        name: '技术方案',
        stage: '设计',
        prompts: ['旧提示词'],
        artifactTitles: ['旧产物'],
        dependsOn: ['requirement'],
        requiresWorktree: true,
        agentConfig: { acpServerType: 'opencode', initNewWorktree: true },
      },
    ],
    save: vi.fn().mockResolvedValue(undefined),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    mockControllerFound();
    mockCapabilities(['opencode', 'claude_code']);
  });

  it('C1: 成功修改 prompts/增删节点/调依赖，通过完整图校验后整体替换 nodes', async () => {
    const doc = existingDoc();
    vi.mocked(ConfiguredWorkflow.findOne).mockResolvedValue(doc as never);

    await configuredWorkflowService.update(
      'user-1',
      'cfg-1',
      makeInput({
        name: '新名字',
        nodes: [
          { nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '需求', dependsOn: [], requiresWorktree: false },
          { nodeKey: 'tech-design', type: 'AI', name: '技术方案', stage: '设计', prompts: ['新提示词'], artifactTitles: ['新产物'], dependsOn: ['requirement'], requiresWorktree: true, agentConfig: { acpServerType: 'claude_code', modeId: 'plan', initNewWorktree: false } },
          { nodeKey: 'extra', type: 'AI', name: '额外', stage: '实现', prompts: ['做某事'], dependsOn: ['tech-design'], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', initNewWorktree: false } },
        ],
      }) as never,
    );

    expect(doc.name).toBe('新名字');
    expect(doc.nodes).toHaveLength(3);
    expect(doc.nodes.map((n: { nodeKey: string }) => n.nodeKey)).toEqual(['requirement', 'tech-design', 'extra']);
    expect(doc.save).toHaveBeenCalled();
  });

  it('C2: 非法图（双首节点）报与模板校验一致的具体错误，不保存', async () => {
    const doc = existingDoc();
    vi.mocked(ConfiguredWorkflow.findOne).mockResolvedValue(doc as never);

    await expect(
      configuredWorkflowService.update(
        'user-1',
        'cfg-1',
        makeInput({
          nodes: [
            { nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '需求', dependsOn: [], requiresWorktree: false },
            { nodeKey: 'tech-design', type: 'AI', name: '技术方案', stage: '设计', prompts: ['x'], dependsOn: [], requiresWorktree: false, agentConfig: { acpServerType: 'opencode', initNewWorktree: false } },
          ],
        }) as never,
      ),
    ).rejects.toThrow(/首节点必须唯一/);
    expect(doc.save).not.toHaveBeenCalled();
  });

  it('已配置工作流不存在时拒绝', async () => {
    vi.mocked(ConfiguredWorkflow.findOne).mockResolvedValue(null as never);
    await expect(configuredWorkflowService.update('user-1', 'cfg-x', makeInput() as never)).rejects.toThrow(
      /不存在/,
    );
  });
});

describe('ConfiguredWorkflowService.delete', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('A6: 存在活跃实例也可删除（快照模型下实例自包含，删除约束已移除）', async () => {
    const doc = { _id: oid('cfg-1'), deleteOne: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(ConfiguredWorkflow.findOne).mockResolvedValue(doc as never);

    await expect(configuredWorkflowService.delete('user-1', 'cfg-1')).resolves.toBe(true);
    expect(doc.deleteOne).toHaveBeenCalled();
  });

  it('requireAiOwned：人类创建的配置拒绝 AI 删除', async () => {
    const doc = { _id: oid('cfg-1'), createdBy: 'HUMAN', deleteOne: vi.fn() };
    vi.mocked(ConfiguredWorkflow.findOne).mockResolvedValue(doc as never);

    await expect(configuredWorkflowService.delete('user-1', 'cfg-1', { requireAiOwned: true })).rejects.toThrow(
      /人类创建，不允许 AI 删除/,
    );
    expect(doc.deleteOne).not.toHaveBeenCalled();
  });

  it('requireAiOwned：AI 创建的配置允许 AI 删除', async () => {
    const doc = { _id: oid('cfg-1'), createdBy: 'AI', deleteOne: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(ConfiguredWorkflow.findOne).mockResolvedValue(doc as never);

    await expect(configuredWorkflowService.delete('user-1', 'cfg-1', { requireAiOwned: true })).resolves.toBe(true);
    expect(doc.deleteOne).toHaveBeenCalled();
  });

  it('已配置工作流不存在时拒绝', async () => {
    vi.mocked(ConfiguredWorkflow.findOne).mockResolvedValue(null as never);
    await expect(configuredWorkflowService.delete('user-1', 'cfg-x')).rejects.toThrow(/不存在/);
  });
});

describe('copyFromTemplate linkUpstreamPullRequest', () => {
  const template = {
    _id: oid('tpl-1'),
    version: 1,
    nodes: [
      { nodeKey: 'requirement', type: 'HUMAN', name: '需求', stage: '需求', dependsOn: [], requiresWorktree: false, linkUpstreamPullRequest: true },
      { nodeKey: 'design', type: 'AI', name: '方案', stage: '设计', dependsOn: ['requirement'], requiresWorktree: false },
    ],
  };

  it('缺省回落模板值', () => {
    const snapshot = copyFromTemplate(template as never, {
      name: 'cfg', controllerId: 'ctrl-1',
      nodes: [
        { nodeKey: 'requirement', agentConfig: null },
        { nodeKey: 'design', agentConfig: { acpServerType: 'opencode', initNewWorktree: false } },
      ],
    });
    expect(snapshot.nodes[0].linkUpstreamPullRequest).toBe(true);
  });

  it('input 同 nodeKey 覆盖模板值', () => {
    const snapshot = copyFromTemplate(template as never, {
      name: 'cfg', controllerId: 'ctrl-1',
      nodes: [
        { nodeKey: 'requirement', linkUpstreamPullRequest: false, agentConfig: null },
        { nodeKey: 'design', agentConfig: { acpServerType: 'opencode', initNewWorktree: false } },
      ],
    });
    expect(snapshot.nodes[0].linkUpstreamPullRequest).toBe(false);
  });

  it('非 HUMAN 节点恒为 false', () => {
    const withAi = {
      ...template,
      nodes: [template.nodes[0], { ...template.nodes[1], linkUpstreamPullRequest: true }],
    };
    const snapshot = copyFromTemplate(withAi as never, {
      name: 'cfg', controllerId: 'ctrl-1',
      nodes: [{ nodeKey: 'requirement', agentConfig: null }],
    });
    expect(snapshot.nodes[1].linkUpstreamPullRequest).toBe(false);
  });
});

describe('ConfiguredWorkflowService 优先执行模式与 REPO 编辑（T-WCIP-CFG1~CFG5）', () => {
  const existingDoc = () => ({
    _id: oid('cfg-1'),
    userId: oid('user-1'),
    name: '旧名字',
    controllerId: oid('ctrl-1'),
    sourceKind: 'PLATFORM',
    preferredIsolationMode: 'SUB_WORKER_PREFERRED',
    nodes: [
      { nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '需求', dependsOn: [], requiresWorktree: false, agentConfig: null },
      {
        nodeKey: 'tech-design',
        type: 'AI',
        name: '技术方案',
        stage: '设计',
        prompts: ['旧提示词'],
        artifactTitles: ['旧产物'],
        dependsOn: ['requirement'],
        requiresWorktree: true,
        agentConfig: { acpServerType: 'opencode', initNewWorktree: true },
      },
    ],
    save: vi.fn().mockResolvedValue(undefined),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    mockControllerFound();
    mockCapabilities(['opencode', 'claude_code']);
  });

  it('T-WCIP-CFG1: 创建缺省/null 写默认 SUB_WORKER_PREFERRED，显式 SHARED 覆盖', async () => {
    vi.mocked(WorkflowTemplate.findOne).mockReturnValue(leanQuery(makeTemplate()));
    vi.mocked(ConfiguredWorkflow.create).mockResolvedValue({ _id: oid('cfg-1') } as never);

    await configuredWorkflowService.configure('user-1', 'tpl-1', makeInput() as never);
    expect(ConfiguredWorkflow.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ preferredIsolationMode: 'SUB_WORKER_PREFERRED' }),
    );

    await configuredWorkflowService.configure(
      'user-1',
      'tpl-1',
      makeInput({ preferredIsolationMode: null }) as never,
    );
    expect(ConfiguredWorkflow.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ preferredIsolationMode: 'SUB_WORKER_PREFERRED' }),
    );

    await configuredWorkflowService.configure(
      'user-1',
      'tpl-1',
      makeInput({ preferredIsolationMode: 'SHARED' }) as never,
    );
    expect(ConfiguredWorkflow.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ preferredIsolationMode: 'SHARED' }),
    );
  });

  const repoManagedDoc = (overrides: Record<string, unknown> = {}) => ({
    _id: oid('cfg-repo'),
    userId: oid('user-1'),
    name: '旧项目流',
    controllerId: oid('ctrl-1'),
    sourceKind: 'REPO',
    sourceRepoPath: '.zag/workflow/templates/dev-flow.json',
    sourceWorkingDirectoryId: oid('ws-1'),
    sourceWorkspaceId: oid('ws-1'),
    resourceWorkspaceId: oid('ws-team'),
    preferredIsolationMode: 'SUB_WORKER_PREFERRED',
    nodes: [],
    save: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  });

  it('T-WCIP-CFG2: 更新显式切换偏好；缺省/null 保持原值；名称归一 trim 落库', async () => {
    const doc = existingDoc();
    Object.assign(doc, { preferredIsolationMode: 'SUB_WORKER_PREFERRED' });
    vi.mocked(ConfiguredWorkflow.findOne).mockResolvedValue(doc as never);

    await configuredWorkflowService.update(
      'user-1',
      'cfg-1',
      makeInput({ name: '  新名字  ', preferredIsolationMode: 'SHARED' }) as never,
    );
    expect(doc.name).toBe('新名字');
    expect(doc.preferredIsolationMode).toBe('SHARED');
    expect(doc.save).toHaveBeenCalledTimes(1);

    await configuredWorkflowService.update(
      'user-1',
      'cfg-1',
      makeInput({ preferredIsolationMode: null }) as never,
    );
    expect(doc.preferredIsolationMode).toBe('SHARED');

    await configuredWorkflowService.update('user-1', 'cfg-1', makeInput() as never);
    expect(doc.preferredIsolationMode).toBe('SHARED');
  });

  it('T-WCIP-CFG3: REPO 同控制器编辑保持来源字段不变且不重读来源', async () => {
    const doc = repoManagedDoc();
    vi.mocked(ConfiguredWorkflow.findOne).mockResolvedValue(doc as never);

    await configuredWorkflowService.update(
      'user-1',
      'cfg-repo',
      makeInput({
        name: '项目工作流改',
        preferredIsolationMode: 'SHARED',
        nodes: [
          { nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '需求', dependsOn: [], requiresWorktree: false },
          {
            nodeKey: 'tech-design',
            type: 'AI',
            name: '技术方案',
            stage: '设计',
            prompts: ['新提示词'],
            dependsOn: ['requirement'],
            requiresWorktree: true,
            agentConfig: { acpServerType: 'opencode', initNewWorktree: true },
          },
        ],
      }) as never,
    );

    expect(doc.name).toBe('项目工作流改');
    expect(doc.preferredIsolationMode).toBe('SHARED');
    expect(doc.sourceKind).toBe('REPO');
    expect(doc.sourceRepoPath).toBe('.zag/workflow/templates/dev-flow.json');
    expect(String(doc.sourceWorkingDirectoryId)).toBe('ws-1');
    expect(String(doc.sourceWorkspaceId)).toBe('ws-1');
    expect(String(doc.resourceWorkspaceId)).toBe('ws-team');
    expect(String(doc.controllerId)).toBe('ctrl-1');
    expect(doc.save).toHaveBeenCalled();
  });

  it('T-WCIP-CFG4: REPO 不同控制器抛 repo workflow controller cannot be changed 且零副作用', async () => {
    for (const nextControllerId of ['ctrl-2', 'ctrl-missing']) {
      const doc = repoManagedDoc();
      vi.mocked(ConfiguredWorkflow.findOne).mockResolvedValue(doc as never);
      const before = {
        name: doc.name,
        controllerId: String(doc.controllerId),
        preferredIsolationMode: doc.preferredIsolationMode,
      };

      await expect(
        configuredWorkflowService.update(
          'user-1',
          'cfg-repo',
          makeInput({ name: '不应生效', controllerId: nextControllerId, preferredIsolationMode: 'SHARED' }) as never,
        ),
      ).rejects.toThrow('repo workflow controller cannot be changed');

      expect(doc.name).toBe(before.name);
      expect(String(doc.controllerId)).toBe(before.controllerId);
      expect(doc.preferredIsolationMode).toBe(before.preferredIsolationMode);
      expect(doc.save).not.toHaveBeenCalled();
      // 能力探测未触发（Redis 缓存未读取）
      expect(mockRedis.get).not.toHaveBeenCalled();
    }
  });

  it('T-WCIP-CFG5: 非法名称/非法图/缺失 Agent 配置拒绝且零副作用；全局只读最先拒绝', async () => {
    const doc = existingDoc();
    Object.assign(doc, { preferredIsolationMode: 'SHARED' });
    vi.mocked(ConfiguredWorkflow.findOne).mockResolvedValue(doc as never);

    for (const badName of ['   ', 'x'.repeat(65)]) {
      await expect(
        configuredWorkflowService.update(
          'user-1',
          'cfg-1',
          makeInput({ name: badName, preferredIsolationMode: 'SUB_WORKER_PREFERRED' }) as never,
        ),
      ).rejects.toThrow('invalid workflow name');
    }
    expect(doc.name).toBe('旧名字');
    expect(doc.preferredIsolationMode).toBe('SHARED');
    expect(doc.save).not.toHaveBeenCalled();

    const missingAgent = makeInput({
      preferredIsolationMode: 'SHARED',
      nodes: [
        { nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '需求', dependsOn: [], requiresWorktree: false },
        { nodeKey: 'tech-design', type: 'AI', name: '技术方案', stage: '设计', prompts: ['x'], dependsOn: ['requirement'], requiresWorktree: false },
      ],
    });
    await expect(configuredWorkflowService.update('user-1', 'cfg-1', missingAgent as never)).rejects.toThrow(
      /Agent 配置/,
    );
    expect(doc.save).not.toHaveBeenCalled();

    const readOnlyContext = {
      id: 'ws-global',
      tenantId: 'tenant-1',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: 'ws-global',
    };
    vi.clearAllMocks();
    await expect(
      runWithWorkspace(readOnlyContext, () =>
        configuredWorkflowService.update('user-1', 'cfg-1', makeInput() as never),
      ),
    ).rejects.toThrow('global workspace is read-only');
    expect(ConfiguredWorkflow.findOne).not.toHaveBeenCalled();
    expect(mockRedis.get).not.toHaveBeenCalled();
  });
});

describe('ConfiguredWorkflowService 全局只读入口保护（#482）', () => {
  const readOnlyContext = {
    id: 'ws-global',
    tenantId: 'tenant-1',
    type: 'global' as const,
    role: 'developer' as const,
    readOnly: true,
    globalWorkspaceId: 'ws-global',
  };
  const input = {
    controllerId: 'ctrl-1',
    name: 'ro-cfg',
    nodes: [
      { nodeKey: 'requirement', type: 'HUMAN', name: '需求', stage: '需求', dependsOn: [], requiresWorktree: false },
      {
        nodeKey: 'design',
        type: 'AI',
        name: '方案',
        stage: '设计',
        prompts: ['产出'],
        dependsOn: ['requirement'],
        requiresWorktree: false,
        agentConfig: { acpServerType: 'opencode', initNewWorktree: false },
      },
    ],
  };
  it('configure / configureFromContent / update 在模板/能力探测/落库前拒绝', async () => {
    vi.clearAllMocks();
    await expect(
      runWithWorkspace(readOnlyContext, () =>
        configuredWorkflowService.configure('user-1', '507f1f77bcf86cd799439011', input as never),
      ),
    ).rejects.toThrow('global workspace is read-only');
    await expect(
      runWithWorkspace(readOnlyContext, () =>
        configuredWorkflowService.configureFromContent('user-1', {
          ...input,
          workingDirectoryId: 'ws-1',
        } as never),
      ),
    ).rejects.toThrow('global workspace is read-only');
    await expect(
      runWithWorkspace(readOnlyContext, () =>
        configuredWorkflowService.update('user-1', '507f1f77bcf86cd799439013', {
          ...input,
          workingDirectoryId: 'ws-1',
        } as never),
      ),
    ).rejects.toThrow('global workspace is read-only');
    expect(WorkflowTemplate.findOne).not.toHaveBeenCalled();
    expect(ConfiguredWorkflow.findOne).not.toHaveBeenCalled();
    expect(ConfiguredWorkflow.create).not.toHaveBeenCalled();
  });
});
