import { describe, it, expect, vi, beforeEach } from 'vitest';
import { parse, type FieldNode, type FragmentDefinitionNode, type OperationDefinitionNode } from 'graphql';

vi.mock('../../services/workflow/template.js', () => ({
  workflowTemplateService: {
    listForUser: vi.fn(),
    findById: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../../services/workflow/configured.js', () => ({
  configuredWorkflowService: {
    listForUser: vi.fn(),
    findById: vi.fn(),
    configure: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    configureFromRepo: vi.fn(),
  },
}));

vi.mock('../../services/workflow/repo-templates.js', () => ({
  repoTemplateService: {
    scan: vi.fn(),
  },
}));

vi.mock('../../services/workflow/instance.js', () => ({
  workflowInstanceService: {
    list: vi.fn(),
    listForWorkspace: vi.fn(),
    findById: vi.fn(),
    instantiate: vi.fn(),
    updateNode: vi.fn(),
    completeHumanNode: vi.fn(),
    rejectNode: vi.fn(),
    restartNode: vi.fn(),
    failNode: vi.fn(),
    setAdditionalPrompt: vi.fn(),
    removeAdditionalPrompt: vi.fn(),
    rename: vi.fn(),
  },
}));

vi.mock('../../services/workflow/instance-page.js', () => ({
  listWorkflowInstancePage: vi.fn(),
}));

vi.mock('../../services/workflow/pr-handler-registry.js', () => ({
  prHandlerRegistry: { listByInstance: vi.fn(), listByInstances: vi.fn() },
}));

vi.mock('../../services/session-interaction-service.js', () => ({
  sessionInteractionService: {
    findPendingBySessionIds: vi.fn(),
  },
}));

vi.mock('../../services/controller.js', () => ({
  controllerService: {
    findById: vi.fn(),
    findByIds: vi.fn(),
  },
}));

vi.mock('../../services/working-directory.js', () => ({
  workingDirectoryService: {
    findById: vi.fn(),
    findByIdsVisible: vi.fn(),
  },
}));

vi.mock('../../services/workflow/continuation.js', () => ({
  continueWorkflowInstance: vi.fn(),
}));

vi.mock('../../services/workflow/workflow-from-issue.js', () => ({
  workflowFromIssueService: {
    createWorkflowFromIssue: vi.fn(),
  },
}));

import { workflowResolvers } from './workflow.js';
import { workflowTemplateService } from '../../services/workflow/template.js';
import { configuredWorkflowService } from '../../services/workflow/configured.js';
import { repoTemplateService } from '../../services/workflow/repo-templates.js';
import { workflowInstanceService } from '../../services/workflow/instance.js';
import { listWorkflowInstancePage } from '../../services/workflow/instance-page.js';
import { controllerService } from '../../services/controller.js';
import { continueWorkflowInstance } from '../../services/workflow/continuation.js';
import { workflowFromIssueService } from '../../services/workflow/workflow-from-issue.js';
import { GitHubTrackerError } from '../../services/github-tracker-errors.js';
import { GraphQLError } from 'graphql';
import { createWorkflowInstanceLoaders } from '../loaders/workflow-instance-loaders.js';
import { encodeBlackboardKey } from '../../services/workflow/blackboard.js';
import { mapConfigured, mapInstance } from './workflow.js';

const ctx = { currentUser: { id: 'user-1', username: 'u' } } as never;
const emptyCtx = { currentUser: null } as never;

/** 解析 GraphQL 查询，构造 workflowInstances 字段的 resolve info（含 fragment 表） */
function infoFor(selection = 'items { id }') {
  const ast = parse(`query Q { workflowInstances { ${selection} } }`);
  const operation = ast.definitions.find(
    (definition): definition is OperationDefinitionNode => definition.kind === 'OperationDefinition',
  )!;
  const field = operation.selectionSet.selections.find(
    (item): item is FieldNode =>
      item.kind === 'Field' && item.name.value === 'workflowInstances',
  )!;
  const fragments: Record<string, FragmentDefinitionNode> = {};
  for (const definition of ast.definitions) {
    if (definition.kind === 'FragmentDefinition') fragments[definition.name.value] = definition;
  }
  return { fieldNodes: [field], fragments } as never;
}

type LoaderStub = { load: ReturnType<typeof vi.fn> };

function makeLoaders(overrides: Partial<Record<
  'workspace' | 'controller' | 'pullRequestLinks' | 'pendingInteractionSessions' | 'tokenUsage',
  LoaderStub
>> = {}) {
  return {
    workspace: { load: vi.fn(async () => null) },
    controller: { load: vi.fn(async () => null) },
    pullRequestLinks: { load: vi.fn(async () => []) },
    pendingInteractionSessions: { load: vi.fn(async () => false) },
    tokenUsage: { load: vi.fn(async () => null) },
    ...overrides,
  } as never;
}

function ctxWithLoaders(
  overrides: Partial<Record<
    'workspace' | 'controller' | 'pullRequestLinks' | 'pendingInteractionSessions' | 'tokenUsage',
    LoaderStub
  >> = {},
) {
  return { currentUser: { id: 'user-1' }, loaders: makeLoaders(overrides) } as never;
}

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

const templateDoc = {
  _id: oid('tpl-1'),
  name: '开发工作流',
  description: '内置模板',
  version: 2,
  isBuiltin: true,
  nodes: [
    {
      nodeKey: 'requirement',
      type: 'HUMAN',
      name: '产品需求',
      description: null,
      stage: '方案阶段',
      prompts: undefined,
      artifactTitles: undefined,
      dependsOn: [],
      requiresWorktree: false,
    },
  ],
  createdAt: new Date('2026-08-01'),
  updatedAt: new Date('2026-08-02'),
};

const configuredDoc = {
  _id: oid('cfg-1'),
  name: '我的配置',
  controllerId: oid('ctrl-1'),
  sourceTemplateId: oid('tpl-1'),
  sourceTemplateVersion: 2,
  nodes: [
    { nodeKey: 'requirement', type: 'HUMAN', name: '产品需求', stage: '方案阶段', dependsOn: [], requiresWorktree: false, agentConfig: null },
    {
      nodeKey: 'design',
      type: 'AI',
      name: '技术方案',
      stage: '方案阶段',
      prompts: ['产出方案'],
      artifactTitles: ['方案文档'],
      dependsOn: ['requirement'],
      requiresWorktree: true,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: true },
    },
  ],
  createdAt: new Date('2026-08-01'),
  updatedAt: new Date('2026-08-02'),
};

const instanceDoc = {
  _id: oid('inst-1'),
  configuredWorkflowId: oid('cfg-1'),
  controllerId: oid('ctrl-1'),
  workspaceId: oid('ws-1'),
  name: '需求A开发',
  currentNodeNames: ['技术方案'],
  nodes: [
    {
      nodeId: 'n1',
      nodeKey: 'requirement',
      type: 'HUMAN',
      name: '产品需求',
      status: 'DONE',
      stage: '方案阶段',
      sessionId: null,
      createdAt: new Date('2026-08-01'),
      startedAt: new Date('2026-08-01'),
      reworkedAt: null,
      reworkCount: 0,
      rejectInfo: {},
    },
  ],
  blackboard: new Map([['n1-产品需求-产物-输入', '需求文本']]),
  blackboardTrash: new Map([['old-key', '旧值']]),
  blackboardUpdatedAt: new Map([['n1-产品需求-产物-输入', new Date('2026-08-01')]]),
  createdAt: new Date('2026-08-01'),
  updatedAt: new Date('2026-08-02'),
};

describe('workflow instance blackboard updatedAt 投影（T-WFUX4）', () => {
  const artifactKey = 'n1-需求输入-产物-输入';
  const trashKey = '人工移除-产物-草稿';
  const instanceUpdatedAt = new Date('2026-08-02T00:00:00.000Z');
  const instanceCreatedAt = new Date('2026-08-01T00:00:00.000Z');
  const artifactUpdatedAt = new Date('2026-08-03T01:02:03.000Z');
  const trashUpdatedAt = new Date('2026-08-04T04:05:06.000Z');

  function instanceDocWith(overrides: Record<string, unknown>): Record<string, unknown> {
    return {
      _id: oid('inst-wfux'),
      configuredWorkflowId: oid('cfg-wfux'),
      controllerId: oid('ctrl-wfux'),
      workspaceId: oid('ws-wfux'),
      name: 'WFUX 实例',
      currentNodeNames: [],
      nodes: [],
      // `.lean()` 查询的主路径形态：Map 字段为普通对象
      blackboard: { [artifactKey]: '需求文本' },
      blackboardTrash: { [trashKey]: '草稿' },
      createdAt: instanceCreatedAt,
      updatedAt: instanceUpdatedAt,
      ...overrides,
    };
  }

  it('Map 形态取 blackboardUpdatedAt 记录值', () => {
    const mapped = mapInstance(
      instanceDocWith({
        blackboard: new Map([[artifactKey, '需求文本']]),
        blackboardTrash: new Map([[trashKey, '草稿']]),
        blackboardUpdatedAt: new Map([
          [artifactKey, artifactUpdatedAt],
          [trashKey, trashUpdatedAt],
        ]),
      }),
    );

    expect(mapped.blackboard).toEqual([
      { key: artifactKey, value: '需求文本', updatedAt: artifactUpdatedAt.toISOString() },
    ]);
    expect(mapped.blackboardTrash).toEqual([
      { key: trashKey, value: '草稿', updatedAt: trashUpdatedAt.toISOString() },
    ]);
  });

  it('存储层安全编码 key 在投影层还原为可读逻辑 key（`.` / `$` 不影响 updatedAt）', () => {
    const logicalKey = 'n1-1. 需求评审-产物-README.md';
    const storedKey = encodeBlackboardKey(logicalKey);
    const mapped = mapInstance(
      instanceDocWith({
        blackboard: new Map([[storedKey, '评审文档']]),
        blackboardTrash: new Map(),
        blackboardUpdatedAt: new Map([[storedKey, artifactUpdatedAt]]),
      }),
    );

    expect(mapped.blackboard).toEqual([
      { key: logicalKey, value: '评审文档', updatedAt: artifactUpdatedAt.toISOString() },
    ]);
  });

  it('`.lean()` 普通对象形态同样取 blackboardUpdatedAt 记录值', () => {
    const mapped = mapInstance(
      instanceDocWith({
        blackboardUpdatedAt: Object.fromEntries([
          [artifactKey, artifactUpdatedAt],
          [trashKey, trashUpdatedAt],
        ]),
      }),
    );

    expect(mapped.blackboard[0].updatedAt).toBe(artifactUpdatedAt.toISOString());
    expect(mapped.blackboardTrash[0].updatedAt).toBe(trashUpdatedAt.toISOString());
  });

  it('缺失键回退实例 updatedAt（稳定兜底，不取当前时间）', () => {
    const mapped = mapInstance(instanceDocWith({ blackboardUpdatedAt: {} }));

    expect(mapped.blackboard[0].updatedAt).toBe(instanceUpdatedAt.toISOString());
    expect(mapped.blackboard[0].updatedAt).not.toBe(new Date().toISOString());
  });

  it('实例 updatedAt 缺失时回退 createdAt', () => {
    const mapped = mapInstance(
      instanceDocWith({
        blackboardUpdatedAt: {},
        updatedAt: undefined,
      }),
    );

    expect(mapped.blackboard[0].updatedAt).toBe(instanceCreatedAt.toISOString());
  });

  it('实例时间均缺失时返回可解析的 ISO 字符串（防御分支）', () => {
    const mapped = mapInstance(
      instanceDocWith({
        blackboardUpdatedAt: {},
        updatedAt: undefined,
        createdAt: undefined,
      }),
    );

    expect(typeof mapped.blackboard[0].updatedAt).toBe('string');
    expect(Number.isNaN(Date.parse(mapped.blackboard[0].updatedAt as string))).toBe(false);
  });

  it('blackboardUpdatedAt 整表缺失时所有条目回退稳定实例时间且不丢 key/value/顺序', () => {
    const secondKey = 'n2-技术方案-产物-方案';
    const mapped = mapInstance(
      instanceDocWith({
        blackboard: { [artifactKey]: '需求文本', [secondKey]: '方案文本' },
        blackboardTrash: {},
        blackboardUpdatedAt: undefined,
      }),
    );

    expect(mapped.blackboard).toEqual([
      { key: artifactKey, value: '需求文本', updatedAt: instanceUpdatedAt.toISOString() },
      { key: secondKey, value: '方案文本', updatedAt: instanceUpdatedAt.toISOString() },
    ]);
    expect(mapped.blackboardTrash).toEqual([]);
  });

  it('黑板与垃圾桶按各自 key 取更新时间，互不覆盖', () => {
    const mapped = mapInstance(
      instanceDocWith({
        blackboardUpdatedAt: Object.fromEntries([
          [artifactKey, artifactUpdatedAt],
          [trashKey, trashUpdatedAt],
        ]),
      }),
    );

    expect(mapped.blackboard[0].updatedAt).not.toBe(mapped.blackboardTrash[0].updatedAt);
    expect(mapped.blackboard[0].updatedAt).toBe(artifactUpdatedAt.toISOString());
    expect(mapped.blackboardTrash[0].updatedAt).toBe(trashUpdatedAt.toISOString());
  });
});

describe('workflow resolvers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('鉴权', () => {
    it('未登录访问全部 Query/Mutation 拒绝', async () => {
      await expect(workflowResolvers.Query.workflowTemplates({}, {}, emptyCtx)).rejects.toThrow('Not authenticated');
      await expect(workflowResolvers.Query.workflowInstance({}, { id: 'x' }, emptyCtx)).rejects.toThrow(
        'Not authenticated',
      );
      await expect(
        workflowResolvers.Mutation.createWorkflowTemplate({}, { input: {} as never }, emptyCtx),
      ).rejects.toThrow('Not authenticated');
      await expect(
        workflowResolvers.Mutation.instantiateWorkflow(
          {},
          { input: {} as never },
          emptyCtx,
        ),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Query', () => {
    it('workflowTemplates 按 userId 列出并正确映射', async () => {
      vi.mocked(workflowTemplateService.listForUser).mockResolvedValue([templateDoc] as never);

      const result = await workflowResolvers.Query.workflowTemplates({}, {}, ctx);

      expect(workflowTemplateService.listForUser).toHaveBeenCalledWith('user-1');
      expect(result[0]).toMatchObject({
        id: 'tpl-1',
        name: '开发工作流',
        version: 2,
        isBuiltin: true,
        createdAt: '2026-08-01T00:00:00.000Z',
      });
      expect(result[0].nodes[0]).toMatchObject({ nodeKey: 'requirement', prompts: null, artifactTitles: null });
    });

    it('workflowTemplate 他人/不存在资源返回 null（不泄漏存在性）', async () => {
      vi.mocked(workflowTemplateService.findById).mockResolvedValue(null as never);
      await expect(workflowResolvers.Query.workflowTemplate({}, { id: 'tpl-x' }, ctx)).resolves.toBeNull();
      expect(workflowTemplateService.findById).toHaveBeenCalledWith('tpl-x', 'user-1');
    });

    it('configuredWorkflows 透传 controllerId 过滤', async () => {
      vi.mocked(configuredWorkflowService.listForUser).mockResolvedValue([configuredDoc] as never);

      const result = await workflowResolvers.Query.configuredWorkflows({}, { controllerId: 'ctrl-1' }, ctx);

      expect(configuredWorkflowService.listForUser).toHaveBeenCalledWith('user-1', 'ctrl-1');
      expect(result[0]).toMatchObject({ id: 'cfg-1', controllerId: 'ctrl-1', sourceTemplateId: 'tpl-1' });
      // 存量行无来源字段 → 归一为 PLATFORM/null
      expect(result[0]).toMatchObject({
        sourceKind: 'PLATFORM',
        sourceRepoPath: null,
        sourceWorkspaceId: null,
      });
      // HUMAN 节点 agentConfig 归一化为 null；AI 节点保留
      expect(result[0].nodes[0].agentConfig).toBeNull();
      expect(result[0].nodes[1].agentConfig).toMatchObject({ acpServerType: 'opencode', initNewWorktree: true });
    });

    it('T-MAP1: 存量节点（字段缺失）映射会话行为默认值；HUMAN/FLAG 恒 null', async () => {
      vi.mocked(configuredWorkflowService.listForUser).mockResolvedValue([configuredDoc] as never);

      const result = await workflowResolvers.Query.configuredWorkflows({}, {}, ctx);

      expect(result[0].nodes[0]).toMatchObject({
        reworkSessionBehavior: null,
        reworkCompactOriginalContext: null,
        resumeSessionBehavior: null,
        resumeCompactOriginalContext: null,
      });
      expect(result[0].nodes[1]).toMatchObject({
        reworkSessionBehavior: 'ORIGINAL_SESSION',
        reworkCompactOriginalContext: false,
        resumeSessionBehavior: 'NEW_SESSION',
        resumeCompactOriginalContext: false,
      });

      const instance = mapInstance(instanceDoc);
      expect(instance.nodes[0]).toMatchObject({
        reworkSessionBehavior: null,
        reworkCompactOriginalContext: null,
        resumeSessionBehavior: null,
        resumeCompactOriginalContext: null,
      });
    });

    it('repoWorkflowTemplates 委托扫描服务并逐字返回', async () => {
      const scanned = [
        {
          fileName: 'dev.json',
          name: '开发流程',
          description: null,
          nodeCount: 2,
          valid: true,
          errors: [],
          nodes: [{ nodeKey: 'a', type: 'HUMAN', name: 'A', stage: 's', dependsOn: [], requiresWorktree: false }],
        },
      ];
      vi.mocked(repoTemplateService.scan).mockResolvedValue(scanned as never);

      const result = await workflowResolvers.Query.repoWorkflowTemplates({}, { workingDirectoryId: 'ws-1' }, ctx);

      expect(repoTemplateService.scan).toHaveBeenCalledWith('user-1', 'ws-1');
      expect(result).toBe(scanned);
    });

    it('repoWorkflowTemplates 未认证拒绝', async () => {
      await expect(
        workflowResolvers.Query.repoWorkflowTemplates({}, { workingDirectoryId: 'ws-1' }, emptyCtx),
      ).rejects.toThrow('Not authenticated');
    });

    it('workflowInstances 走游标分页并映射为 items 连接', async () => {
      const projectedDoc = {
        ...instanceDoc,
        // 列表默认投影排除重型字段后由 mapInstance 归一
        blackboard: undefined,
        blackboardTrash: undefined,
        additionalPrompts: undefined,
      };
      vi.mocked(listWorkflowInstancePage).mockResolvedValue({
        docs: [projectedDoc],
        nextCursor: 'cursor-1',
        hasNextPage: true,
      } as never);

      const result = await workflowResolvers.Query.workflowInstances(
        {},
        { workingDirectoryId: 'ws-1' },
        ctx,
        infoFor('items { id name nodes { id status } } nextCursor hasNextPage'),
      );

      expect(listWorkflowInstancePage).toHaveBeenCalledWith(
        'user-1',
        {
          workingDirectoryId: 'ws-1',
          workspaceId: 'ws-1',
          controllerId: undefined,
          archived: false,
          first: 20,
          after: undefined,
        },
        expect.objectContaining({
          blackboard: 0,
          blackboardTrash: 0,
          blackboardUpdatedAt: 0,
          additionalPrompts: 0,
          'nodes.prompts': 0,
        }),
      );
      expect(result).toMatchObject({
        nextCursor: 'cursor-1',
        hasNextPage: true,
      });
      const inst = result.items[0];
      expect(inst).toMatchObject({ id: 'inst-1', currentNodeNames: ['技术方案'] });
      // 投影排除后 mapInstance 归一为空数组（重型字段未读取）
      expect(inst.blackboard).toEqual([]);
      expect(inst.blackboardTrash).toEqual([]);
      expect(inst.nodes[0]).toMatchObject({ id: 'n1', status: 'DONE', reworkCount: 0 });
    });

    it('workflowInstances 透传 controllerId / archived / first / after', async () => {
      vi.mocked(listWorkflowInstancePage).mockResolvedValue({
        docs: [],
        nextCursor: null,
        hasNextPage: false,
      } as never);

      await workflowResolvers.Query.workflowInstances({}, {}, ctx, infoFor());
      expect(listWorkflowInstancePage).toHaveBeenCalledWith(
        'user-1',
        {
          workingDirectoryId: undefined,
          workspaceId: undefined,
          controllerId: undefined,
          archived: false,
          first: 20,
          after: undefined,
        },
        expect.any(Object),
      );

      await workflowResolvers.Query.workflowInstances(
        {},
        { controllerId: 'ctrl-1', archived: true, first: 5, after: 'cursor-x' },
        ctx,
        infoFor(),
      );
      expect(listWorkflowInstancePage).toHaveBeenLastCalledWith(
        'user-1',
        {
          workingDirectoryId: undefined,
          workspaceId: undefined,
          controllerId: 'ctrl-1',
          archived: true,
          first: 5,
          after: 'cursor-x',
        },
        expect.any(Object),
      );
    });

    it('WorkflowInstance.workspace / controller 经请求级 Loader 解析（已删除返回 null）', async () => {
      const workspaceLoad = vi.fn(async () => ({ id: 'ws-1', name: 'project' }));
      const controllerLoad = vi.fn(async () => ({ id: 'ctrl-1', name: '控制器' }));
      const loaders = makeLoaders({
        workspace: { load: workspaceLoad },
        controller: { load: controllerLoad },
      });

      const workspace = await workflowResolvers.WorkflowInstance.workspace(
        { workingDirectoryId: 'ws-1' },
        {},
        { currentUser: { id: 'user-1' }, loaders } as never,
      );
      const controller = await workflowResolvers.WorkflowInstance.controller(
        { controllerId: 'ctrl-1' },
        {},
        { currentUser: { id: 'user-1' }, loaders } as never,
      );
      expect(workspace).toMatchObject({ id: 'ws-1' });
      expect(controller).toMatchObject({ id: 'ctrl-1' });
      expect(workspaceLoad).toHaveBeenCalledWith('ws-1');
      expect(controllerLoad).toHaveBeenCalledWith('ctrl-1');

      // 未认证 / 无归属 id → null，不查库
      await expect(
        workflowResolvers.WorkflowInstance.workspace({ workingDirectoryId: 'ws-1' }, {}, emptyCtx),
      ).resolves.toBeNull();
      await expect(
        workflowResolvers.WorkflowInstance.controller({ controllerId: 'ctrl-1' }, {}, emptyCtx),
      ).resolves.toBeNull();
    });

    it('workflowInstance 不存在返回 null', async () => {
      vi.mocked(workflowInstanceService.findById).mockResolvedValue(null as never);
      await expect(workflowResolvers.Query.workflowInstance({}, { id: 'x' }, ctx)).resolves.toBeNull();
    });
  });

  describe('Mutation', () => {
    const input = { name: 't', nodes: [] };

    it('createWorkflowTemplate 委托服务并以 userId 作用域', async () => {
      vi.mocked(workflowTemplateService.create).mockResolvedValue(templateDoc as never);

      const result = await workflowResolvers.Mutation.createWorkflowTemplate({}, { input: input as never }, ctx);

      expect(workflowTemplateService.create).toHaveBeenCalledWith('user-1', input);
      expect(result).toMatchObject({ id: 'tpl-1' });
    });

    it('updateWorkflowTemplate 服务错误包装为 GraphQLError（内置模板拒绝）', async () => {
      vi.mocked(workflowTemplateService.update).mockRejectedValue(new Error('内置模板不允许修改，可通过「配置工作流」复制使用'));

      await expect(
        workflowResolvers.Mutation.updateWorkflowTemplate({}, { id: 'tpl-1', input: input as never }, ctx),
      ).rejects.toThrow(/内置模板不允许修改/);
    });

    it('deleteWorkflowTemplate 委托服务', async () => {
      vi.mocked(workflowTemplateService.delete).mockResolvedValue(true as never);
      await expect(
        workflowResolvers.Mutation.deleteWorkflowTemplate({}, { id: 'tpl-1' }, ctx),
      ).resolves.toBe(true);
      expect(workflowTemplateService.delete).toHaveBeenCalledWith('tpl-1', 'user-1');
    });

    it('configureWorkflow 委托服务', async () => {
      vi.mocked(configuredWorkflowService.configure).mockResolvedValue(configuredDoc as never);
      const cfgInput = { name: 'c', controllerId: 'ctrl-1', nodes: [] };

      const result = await workflowResolvers.Mutation.configureWorkflow(
        {},
        { templateId: 'tpl-1', input: cfgInput as never },
        ctx,
      );

      expect(configuredWorkflowService.configure).toHaveBeenCalledWith('user-1', 'tpl-1', cfgInput);
      expect(result).toMatchObject({ id: 'cfg-1' });
    });

    it('updateConfiguredWorkflow / deleteConfiguredWorkflow 委托服务', async () => {
      vi.mocked(configuredWorkflowService.update).mockResolvedValue(configuredDoc as never);
      vi.mocked(configuredWorkflowService.delete).mockResolvedValue(true as never);
      const cfgInput = { name: 'c', controllerId: 'ctrl-1', nodes: [] };

      await workflowResolvers.Mutation.updateConfiguredWorkflow({}, { id: 'cfg-1', input: cfgInput as never }, ctx);
      expect(configuredWorkflowService.update).toHaveBeenCalledWith('user-1', 'cfg-1', cfgInput);

      await expect(
        workflowResolvers.Mutation.deleteConfiguredWorkflow({}, { id: 'cfg-1' }, ctx),
      ).resolves.toBe(true);
      expect(configuredWorkflowService.delete).toHaveBeenCalledWith('user-1', 'cfg-1');
    });

    it('configureRepoWorkflow 委托服务并透出来源字段', async () => {
      vi.mocked(configuredWorkflowService.configureFromRepo).mockResolvedValue({
        ...configuredDoc,
        sourceKind: 'REPO',
        sourceRepoPath: '.zag/workflow/templates/dev.json',
        sourceWorkspaceId: oid('ws-1'),
      } as never);
      const repoInput = {
        workingDirectoryId: 'ws-1',
        workspaceId: 'ws-1',
        fileName: 'dev.json',
        name: '开发流程',
        nodes: [],
      };

      const result = await workflowResolvers.Mutation.configureRepoWorkflow(
        {},
        { input: repoInput as never },
        ctx,
      );

      expect(configuredWorkflowService.configureFromRepo).toHaveBeenCalledWith('user-1', expect.objectContaining({ ...repoInput, workingDirectoryId: 'ws-1', workspaceId: 'ws-1' }));
      expect(result).toMatchObject({
        id: 'cfg-1',
        sourceKind: 'REPO',
        sourceRepoPath: '.zag/workflow/templates/dev.json',
        sourceWorkspaceId: 'ws-1',
        sourceWorkingDirectoryId: 'ws-1',
      });
    });

    it('configureRepoWorkflow 服务错误包装为 GraphQLError（白名单文案逐字）', async () => {
      vi.mocked(configuredWorkflowService.configureFromRepo).mockRejectedValue(
        new Error('repo workflow only supports cloud host or local controller'),
      );

      await expect(
        workflowResolvers.Mutation.configureRepoWorkflow({}, { input: { workingDirectoryId: 'ws-1' } as never }, ctx),
      ).rejects.toThrow('repo workflow only supports cloud host or local controller');
    });

    it('instantiateWorkflow 委托服务并映射实例', async () => {
      vi.mocked(workflowInstanceService.instantiate).mockResolvedValue(instanceDoc as never);

      const result = await workflowResolvers.Mutation.instantiateWorkflow(
        {},
        { input: { source: 'CONFIGURED', configuredWorkflowId: 'cfg-1', workingDirectoryId: 'ws-1', name: '需求A开发', controllerId: 'ctrl-1', nodes: [] } as never },
        ctx,
      );

      expect(workflowInstanceService.instantiate).toHaveBeenCalledWith('user-1', {
        source: 'CONFIGURED',
        configuredWorkflowId: 'cfg-1',
        workingDirectoryId: 'ws-1',
        workspaceId: 'ws-1',
        name: '需求A开发',
        controllerId: 'ctrl-1',
        nodes: [],
        creationOrigin: 'USER',
        callerSessionId: null,
        isolationMode: null,
      });
      expect(result).toMatchObject({ id: 'inst-1', name: '需求A开发' });
    });

    it('completeHumanNode / rejectNode 委托服务并映射节点', async () => {
      const node = instanceDoc.nodes[0];
      vi.mocked(workflowInstanceService.completeHumanNode).mockResolvedValue(node as never);
      vi.mocked(workflowInstanceService.rejectNode).mockResolvedValue(node as never);

      const completed = await workflowResolvers.Mutation.completeHumanNode(
        {},
        { instanceId: 'inst-1', nodeId: 'n1', input: '需求文本' },
        ctx,
      );
      expect(workflowInstanceService.completeHumanNode).toHaveBeenCalledWith('user-1', 'inst-1', 'n1', '需求文本');
      expect(completed).toMatchObject({ id: 'n1', status: 'DONE' });

      await workflowResolvers.Mutation.rejectNode({}, { instanceId: 'inst-1', nodeId: 'n1', reason: '不行' }, ctx);
      expect(workflowInstanceService.rejectNode).toHaveBeenCalledWith('user-1', 'inst-1', 'n1', '不行');
    });

    it('T-MNF-R1 failNode 委托服务并映射节点（含 failInfo.source）', async () => {
      const failed = {
        ...instanceDoc.nodes[0],
        status: 'FAILED',
        failInfo: { reason: '人工标记失败', source: 'MANUAL', at: new Date('2026-11-16') },
      };
      vi.mocked(workflowInstanceService.failNode).mockResolvedValue(failed as never);

      const result = await workflowResolvers.Mutation.failNode(
        {},
        { instanceId: 'inst-1', nodeId: 'n1' },
        ctx,
      );
      expect(workflowInstanceService.failNode).toHaveBeenCalledWith('user-1', 'inst-1', 'n1', undefined);
      expect(result).toMatchObject({ id: 'n1', status: 'FAILED', failInfo: { source: 'MANUAL' } });

      // 未认证
      await expect(
        workflowResolvers.Mutation.failNode({}, { instanceId: 'inst-1', nodeId: 'n1' }, emptyCtx),
      ).rejects.toThrow('Not authenticated');

      // 服务层文案经 wrap() 原样透传
      vi.mocked(workflowInstanceService.failNode).mockRejectedValue(new Error('仅 AI 节点支持立即失败'));
      await expect(
        workflowResolvers.Mutation.failNode({}, { instanceId: 'inst-1', nodeId: 'n1' }, ctx),
      ).rejects.toThrow('仅 AI 节点支持立即失败');
    });

    it('renameWorkflowInstance 委托服务并映射实例', async () => {
      vi.mocked(workflowInstanceService.rename).mockResolvedValue({
        ...instanceDoc,
        name: '新名称',
      } as never);

      const result = await workflowResolvers.Mutation.renameWorkflowInstance(
        {},
        { id: 'inst-1', name: '新名称' },
        ctx,
      );

      expect(workflowInstanceService.rename).toHaveBeenCalledWith('user-1', 'inst-1', '新名称');
      expect(result).toMatchObject({ id: 'inst-1', name: '新名称' });
    });

    it('renameWorkflowInstance 未登录拒绝', async () => {
      await expect(
        workflowResolvers.Mutation.renameWorkflowInstance({}, { id: 'inst-1', name: '名称' }, emptyCtx),
      ).rejects.toThrow('Not authenticated');
    });

    it('renameWorkflowInstance 服务层非法名称以原样文案抛出', async () => {
      vi.mocked(workflowInstanceService.rename).mockRejectedValue(new Error('invalid workflow name'));

      await expect(
        workflowResolvers.Mutation.renameWorkflowInstance({}, { id: 'inst-1', name: '   ' }, ctx),
      ).rejects.toThrow('invalid workflow name');
    });

    it('服务层非法图错误以可读 message 抛出', async () => {
      vi.mocked(workflowTemplateService.create).mockRejectedValue(
        new Error('工作流模板存在循环依赖，环上节点：A → B'),
      );
      await expect(
        workflowResolvers.Mutation.createWorkflowTemplate({}, { input: input as never }, ctx),
      ).rejects.toThrow(/环上节点/);
    });
  });
});

describe('workflow PR 联动字段与 mutation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('mapInstance 输出 additionalPrompts（Map/空态）并按 key 排序', () => {
    const withPrompts = mapInstance({
      ...instanceDoc,
      additionalPrompts: new Map([
        ['github-pr-review', '评审'],
        ['github-pr', '指引'],
      ]),
    });
    expect(withPrompts.additionalPrompts).toEqual([
      { key: 'github-pr', value: '指引' },
      { key: 'github-pr-review', value: '评审' },
    ]);

    const empty = mapInstance(instanceDoc);
    expect(empty.additionalPrompts).toEqual([]);
  });

  it('pullRequestLinks 经 Loader 批量读取并映射节点名', async () => {
    const load = vi.fn(async () => [
      {
        _id: 'h1',
        pullRequestId: 'Deliay/z-agent-gear#264',
        prUrl: 'https://github.com/Deliay/z-agent-gear/pull/264',
        nodeId: 'n1',
        createdAt: new Date('2026-10-23T06:00:00Z'),
        lastCheckRunUrl: 'https://github.com/Deliay/z-agent-gear/runs/1001',
        lastWrittenCommitSha: 'deadbeef',
        lastSyncAt: new Date('2026-10-25T00:00:00Z'),
        lastSyncError: null,
      },
    ]);
    const parent = mapInstance(instanceDoc);

    const links = await workflowResolvers.WorkflowInstance.pullRequestLinks(
      parent as never,
      {},
      ctxWithLoaders({ pullRequestLinks: { load } }),
    );

    expect(load).toHaveBeenCalledWith('inst-1');
    expect(links).toEqual([
      {
        pullRequestId: 'Deliay/z-agent-gear#264',
        prUrl: 'https://github.com/Deliay/z-agent-gear/pull/264',
        nodeId: 'n1',
        nodeName: '产品需求',
        registeredAt: '2026-10-23T06:00:00.000Z',
        checkRunUrl: 'https://github.com/Deliay/z-agent-gear/runs/1001',
        lastSyncedCommitSha: 'deadbeef',
        lastSyncAt: '2026-10-25T00:00:00.000Z',
        lastSyncError: null,
      },
    ]);
  });

  it('pullRequestLinks 未同步时四个同步字段为 null（存量兼容）', async () => {
    const load = vi.fn(async () => [
      {
        _id: 'h2',
        pullRequestId: 'Deliay/z-agent-gear#264',
        prUrl: null,
        nodeId: 'n1',
        createdAt: new Date('2026-10-23T06:00:00Z'),
        lastCheckRunUrl: null,
        lastWrittenCommitSha: null,
        lastSyncAt: null,
        lastSyncError: null,
      },
    ]);
    const parent = mapInstance(instanceDoc);

    const links = await workflowResolvers.WorkflowInstance.pullRequestLinks(
      parent as never,
      {},
      ctxWithLoaders({ pullRequestLinks: { load } }),
    );

    expect(links[0]).toMatchObject({
      checkRunUrl: null,
      lastSyncedCommitSha: null,
      lastSyncAt: null,
      lastSyncError: null,
    });
  });

  it('set/removeWorkflowAdditionalPrompt 返回映射后的实例', async () => {
    vi.mocked(workflowInstanceService.setAdditionalPrompt).mockResolvedValue({
      ...instanceDoc,
      additionalPrompts: new Map([['my-note', 'v']]),
    } as never);
    const setResult = await workflowResolvers.Mutation.setWorkflowAdditionalPrompt(
      {},
      { instanceId: 'inst-1', key: 'my-note', value: 'v' },
      ctx,
    );
    expect(workflowInstanceService.setAdditionalPrompt).toHaveBeenCalledWith(
      'user-1', 'inst-1', 'my-note', 'v',
    );
    expect(setResult.additionalPrompts).toEqual([{ key: 'my-note', value: 'v' }]);

    vi.mocked(workflowInstanceService.removeAdditionalPrompt).mockResolvedValue(instanceDoc as never);
    await workflowResolvers.Mutation.removeWorkflowAdditionalPrompt(
      {},
      { instanceId: 'inst-1', key: 'my-note' },
      ctx,
    );
    expect(workflowInstanceService.removeAdditionalPrompt).toHaveBeenCalledWith(
      'user-1', 'inst-1', 'my-note',
    );
  });
});

describe('WorkflowInstance.pendingInteractionSessionIds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('收集节点 sessionId（去空）并经 Loader 批量判定', async () => {
    const load = vi.fn(async (sessionId: string) => sessionId === 'sess-2');

    const result = await workflowResolvers.WorkflowInstance.pendingInteractionSessionIds(
      { nodes: [{ sessionId: 'sess-1' }, { sessionId: null }, { sessionId: 'sess-2' }] },
      {},
      ctxWithLoaders({ pendingInteractionSessions: { load } }),
    );

    expect(result).toEqual(['sess-2']);
    expect(load).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenNthCalledWith(1, 'sess-1');
    expect(load).toHaveBeenNthCalledWith(2, 'sess-2');
  });

  it('无节点会话时不触达 Loader', async () => {
    const load = vi.fn(async () => true);
    await expect(
      workflowResolvers.WorkflowInstance.pendingInteractionSessionIds(
        { nodes: [] },
        {},
        ctxWithLoaders({ pendingInteractionSessions: { load } }),
      ),
    ).resolves.toEqual([]);
    expect(load).not.toHaveBeenCalled();
  });
});

describe('WorkflowInstance.unavailableReason（T-WFCR1）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('同一请求内同控制器只查一次（controller Loader 复用）', async () => {
    vi.mocked(controllerService.findByIds).mockResolvedValue(
      new Map([['ctrl-1', { id: 'ctrl-1', status: 'offline' }]]) as never,
    );
    const loaders = createWorkflowInstanceLoaders({ userId: 'user-1' });
    const context = { currentUser: { id: 'user-1' }, loaders } as never;
    const parent = { controllerId: 'ctrl-1' };

    const first = await workflowResolvers.WorkflowInstance.unavailableReason(parent, {}, context);
    const controller = await workflowResolvers.WorkflowInstance.controller(parent, {}, context);
    const second = await workflowResolvers.WorkflowInstance.unavailableReason(parent, {}, context);

    expect(first).toBe('CONTROLLER_OFFLINE');
    expect(controller).toMatchObject({ id: 'ctrl-1', status: 'offline' });
    expect(second).toBe('CONTROLLER_OFFLINE');
    expect(controllerService.findByIds).toHaveBeenCalledTimes(1);
    expect(controllerService.findByIds).toHaveBeenCalledWith(['ctrl-1'], 'user-1');
  });

  it('控制器文档缺失 → CONTROLLER_DELETED；online → null', async () => {
    vi.mocked(controllerService.findByIds).mockResolvedValue(new Map() as never);
    const missing = createWorkflowInstanceLoaders({ userId: 'user-1' });
    await expect(
      workflowResolvers.WorkflowInstance.unavailableReason(
        { controllerId: 'ctrl-x' },
        {},
        { currentUser: { id: 'user-1' }, loaders: missing } as never,
      ),
    ).resolves.toBe('CONTROLLER_DELETED');

    vi.mocked(controllerService.findByIds).mockResolvedValue(
      new Map([['ctrl-y', { id: 'ctrl-y', status: 'online' }]]) as never,
    );
    const online = createWorkflowInstanceLoaders({ userId: 'user-1' });
    await expect(
      workflowResolvers.WorkflowInstance.unavailableReason(
        { controllerId: 'ctrl-y' },
        {},
        { currentUser: { id: 'user-1' }, loaders: online } as never,
      ),
    ).resolves.toBeNull();
  });
});

describe('WorkflowNode.tokenUsage（T-WCLP-TOKEN-API）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('AI + DONE + sessionId 经 Loader 取值', async () => {
    const load = vi.fn(async () => 1234);
    const result = await workflowResolvers.WorkflowNode.tokenUsage(
      { type: 'AI', status: 'DONE', sessionId: 'sess-1' },
      {},
      ctxWithLoaders({ tokenUsage: { load } }),
    );
    expect(result).toBe(1234);
    expect(load).toHaveBeenCalledWith('sess-1');
  });

  it('非 DONE / 非 AI / 无 sessionId 直接 null 且不触达 Loader', async () => {
    const load = vi.fn(async () => 1234);
    const context = ctxWithLoaders({ tokenUsage: { load } });
    await expect(
      workflowResolvers.WorkflowNode.tokenUsage({ type: 'AI', status: 'RUNNING', sessionId: 'sess-1' }, {}, context),
    ).resolves.toBeNull();
    await expect(
      workflowResolvers.WorkflowNode.tokenUsage({ type: 'HUMAN', status: 'DONE', sessionId: 'sess-1' }, {}, context),
    ).resolves.toBeNull();
    await expect(
      workflowResolvers.WorkflowNode.tokenUsage({ type: 'AI', status: 'DONE', sessionId: null }, {}, context),
    ).resolves.toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('无用量时 Loader 返回 null（不伪造 0）', async () => {
    const load = vi.fn(async () => null);
    await expect(
      workflowResolvers.WorkflowNode.tokenUsage(
        { type: 'AI', status: 'DONE', sessionId: 'sess-1' },
        {},
        ctxWithLoaders({ tokenUsage: { load } }),
      ),
    ).resolves.toBeNull();
  });
});

describe('GraphQL 优先执行模式映射与透传（T-WCIP-RES1~RES2）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-WCIP-RES1: mapConfigured 对缺失/null 偏好读侧归一为 SUB_WORKER_PREFERRED，SHARED 保持', () => {
    expect(mapConfigured(configuredDoc as never).preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
    expect(
      mapConfigured({ ...configuredDoc, preferredIsolationMode: null } as never).preferredIsolationMode,
    ).toBe('SUB_WORKER_PREFERRED');
    expect(
      mapConfigured({ ...configuredDoc, preferredIsolationMode: 'SHARED' } as never).preferredIsolationMode,
    ).toBe('SHARED');
    expect(
      mapConfigured({ ...configuredDoc, preferredIsolationMode: 'SUB_WORKER_PREFERRED' } as never)
        .preferredIsolationMode,
    ).toBe('SUB_WORKER_PREFERRED');
  });

  it('T-WCIP-RES1b: configuredWorkflows / configuredWorkflow 输出非空 preferredIsolationMode', async () => {
    vi.mocked(configuredWorkflowService.listForUser).mockResolvedValue([configuredDoc] as never);
    vi.mocked(configuredWorkflowService.findById).mockResolvedValue(configuredDoc as never);

    const list = await workflowResolvers.Query.configuredWorkflows({}, {}, ctx);
    expect(list[0].preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');

    const one = await workflowResolvers.Query.configuredWorkflow({}, { id: 'cfg-1' }, ctx);
    expect(one?.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
  });

  it('T-WCIP-RES2: 三个 mutation 透传 preferredIsolationMode（含缺省/null）', async () => {
    vi.mocked(configuredWorkflowService.configure).mockResolvedValue({
      ...configuredDoc,
      preferredIsolationMode: 'SHARED',
    } as never);
    vi.mocked(configuredWorkflowService.update).mockResolvedValue({
      ...configuredDoc,
      preferredIsolationMode: 'SHARED',
    } as never);
    vi.mocked(configuredWorkflowService.configureFromRepo).mockResolvedValue({
      ...configuredDoc,
      sourceKind: 'REPO',
      preferredIsolationMode: 'SUB_WORKER_PREFERRED',
    } as never);

    const configureInput = {
      name: 'c',
      controllerId: 'ctrl-1',
      nodes: [],
      preferredIsolationMode: 'SHARED',
    };
    await workflowResolvers.Mutation.configureWorkflow(
      {},
      { templateId: 'tpl-1', input: configureInput as never },
      ctx,
    );
    expect(configuredWorkflowService.configure).toHaveBeenCalledWith('user-1', 'tpl-1', configureInput);

    const updateInput = {
      name: 'c2',
      controllerId: 'ctrl-1',
      nodes: [],
      preferredIsolationMode: null,
    };
    await workflowResolvers.Mutation.updateConfiguredWorkflow(
      {},
      { id: 'cfg-1', input: updateInput as never },
      ctx,
    );
    expect(configuredWorkflowService.update).toHaveBeenCalledWith('user-1', 'cfg-1', updateInput);

    const repoInput = {
      workingDirectoryId: 'ws-1',
      fileName: 'dev.json',
      name: 'repo',
      nodes: [],
      preferredIsolationMode: 'SHARED',
    };
    await workflowResolvers.Mutation.configureRepoWorkflow({}, { input: repoInput as never }, ctx);
    expect(configuredWorkflowService.configureFromRepo).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({
        ...repoInput,
        workingDirectoryId: 'ws-1',
        workspaceId: 'ws-1',
      }),
    );
  });
});

describe('Mutation.continueWorkflowInstance（T-WFC-R2）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('未认证 → Not authenticated', async () => {
    await expect(
      workflowResolvers.Mutation.continueWorkflowInstance({}, { id: 'inst-1', input: {} as never }, emptyCtx),
    ).rejects.toThrow('Not authenticated');
    expect(continueWorkflowInstance).not.toHaveBeenCalled();
  });

  it('委托接续服务且服务层文案原样透传', async () => {
    vi.mocked(continueWorkflowInstance).mockResolvedValue({ _id: 'inst-1' } as never);
    const result = await workflowResolvers.Mutation.continueWorkflowInstance(
      {},
      { id: 'inst-1', input: { controllerId: 'c', workspaceId: 'w', harnessMappings: [] } as never },
      ctx,
    );
    expect(result).toMatchObject({ id: 'inst-1' });
    expect(continueWorkflowInstance).toHaveBeenCalledWith(
      'user-1',
      'inst-1',
      expect.objectContaining({ controllerId: 'c', workspaceId: 'w' }),
    );

    vi.mocked(continueWorkflowInstance).mockRejectedValue(new Error('工作流实例当前可用，无需接续'));
    await expect(
      workflowResolvers.Mutation.continueWorkflowInstance({}, { id: 'inst-1', input: { workingDirectoryId: 'w' } as never }, ctx),
    ).rejects.toThrow('工作流实例当前可用，无需接续');
  });
});


describe('WorkflowNode 排队字段与排位解析（T-WCQ-WF-RESOLVER）', () => {
  it('mapInstance 输出 queuedAt 与内部队列上下文（不落库）', () => {
    const mapped = mapInstance({
      _id: 'inst-1',
      controllerId: 'ctrl-1',
      queueControllerId: 'ctrl-1',
      queueSeq: 3,
      queueQueuedAt: new Date('2026-12-23T10:00:00.000Z'),
      queueClaimedAt: null,
      concurrencySlotHeld: false,
      nodes: [
        {
          nodeId: 'n1',
          nodeKey: 'n1',
          type: 'AI',
          name: 'AI',
          status: 'QUEUED',
          stage: 'S',
          createdAt: new Date('2026-12-23T09:00:00.000Z'),
          queuedAt: new Date('2026-12-23T10:00:00.000Z'),
        },
      ],
    });
    expect(mapped.nodes[0].queuedAt).toBe('2026-12-23T10:00:00.000Z');
    expect((mapped.nodes[0] as any).__queueContext).toMatchObject({
      instanceId: 'inst-1',
      queueControllerId: 'ctrl-1',
      queueSeq: 3,
      concurrencySlotHeld: false,
    });
  });

  it('queuePosition 仅 QUEUED 且有效等待项时经 loader 批量解析', async () => {
    const load = vi.fn().mockResolvedValue(2);
    const mapped = mapInstance({
      _id: 'inst-1',
      controllerId: 'ctrl-1',
      queueControllerId: 'ctrl-1',
      queueSeq: 3,
      queueQueuedAt: new Date(),
      queueClaimedAt: null,
      concurrencySlotHeld: false,
      nodes: [
        { nodeId: 'n1', nodeKey: 'n1', type: 'AI', name: 'AI', status: 'QUEUED', stage: 'S', createdAt: new Date(), queuedAt: new Date() },
        { nodeId: 'n2', nodeKey: 'n2', type: 'AI', name: 'AI2', status: 'RUNNING', stage: 'S', createdAt: new Date() },
      ],
    });
    const ctx = { currentUser: { id: 'u1' }, loaders: { queuePositionByInstance: { load } } } as never;
    await expect(workflowResolvers.WorkflowNode.queuePosition(mapped.nodes[0], {}, ctx)).resolves.toBe(2);
    expect(load).toHaveBeenCalledWith('ctrl-1:inst-1');
    await expect(workflowResolvers.WorkflowNode.queuePosition(mapped.nodes[1], {}, ctx)).resolves.toBeNull();
    // 已 claim / 持槽内部排空标记 → 返回 null
    const claimed = mapInstance({
      _id: 'inst-1',
      controllerId: 'ctrl-1',
      queueControllerId: 'ctrl-1',
      queueSeq: 3,
      queuedAt: new Date(),
      queueClaimedAt: new Date(),
      concurrencySlotHeld: false,
      nodes: [{ nodeId: 'n1', nodeKey: 'n1', type: 'AI', name: 'AI', status: 'QUEUED', stage: 'S', createdAt: new Date(), queuedAt: new Date() }],
    });
    await expect(workflowResolvers.WorkflowNode.queuePosition(claimed.nodes[0], {}, ctx)).resolves.toBeNull();
    await expect(workflowResolvers.WorkflowNode.queuePosition(mapped.nodes[0], {}, { currentUser: { id: 'u1' } } as never)).resolves.toBeNull();
  });

  it('updateWorkflowNode 单节点 mutation 从返回实例透传队列上下文，queuePosition 可解析', async () => {
    const node = { nodeId: 'n1', nodeKey: 'n1', type: 'AI', name: 'AI', status: 'QUEUED', stage: 'S', createdAt: new Date(), queuedAt: new Date() };
    vi.mocked(workflowInstanceService.updateNode).mockResolvedValue({
      instance: { _id: 'inst-1', queueControllerId: 'ctrl-1', queueSeq: 1, queueQueuedAt: new Date(), queueClaimedAt: null, concurrencySlotHeld: false },
      node,
    } as never);
    const mapped: any = await workflowResolvers.Mutation.updateWorkflowNode(
      {},
      { instanceId: 'inst-1', nodeId: 'n1', input: { description: 'x' } as never },
      ctx,
    );
    expect(mapped.queuedAt).toBeTruthy();
    const load = vi.fn().mockResolvedValue(1);
    await expect(
      workflowResolvers.WorkflowNode.queuePosition(
        mapped,
        {},
        { currentUser: { id: 'user-1' }, loaders: { queuePositionByInstance: { load } } } as never,
      ),
    ).resolves.toBe(1);
  });
});

describe('Mutation.createWorkflowFromIssue 与 prefilledInput 投影（T-CWF-RES）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const workflowInput = {
    repoFullName: 'owner/repo',
    issueNumber: 123,
    source: 'CONFIGURED',
    configuredWorkflowId: 'cfg-1',
    controllerId: 'ctrl-1',
    workingDirectoryId: 'ws-1',
    nodes: [],
  };

  function fakeCreatedInstance() {
    return {
      _id: oid('inst-cwf'),
      configuredWorkflowId: oid('cfg-1'),
      controllerId: oid('ctrl-1'),
      workingDirectoryId: oid('ws-1'),
      workspaceId: oid('ws-1'),
      name: 'Fix issue panel',
      nodes: [
        {
          nodeId: 'n1',
          nodeKey: 'input',
          type: 'HUMAN',
          name: '需求输入',
          status: 'READY',
          stage: '默认阶段',
          prefilledInput: '来源：GitHub Issue owner/repo#123',
          dependsOn: [],
          reworkCount: 0,
        },
        {
          nodeId: 'n2',
          nodeKey: 'exec',
          type: 'AI',
          name: '执行',
          status: 'INITIALIZING',
          stage: '默认阶段',
          prefilledInput: '不应投影',
          dependsOn: ['n1'],
          reworkCount: 0,
        },
      ],
      createdAt: new Date('2027-01-01'),
      updatedAt: new Date('2027-01-01'),
    };
  }

  it('未登录 → Not authenticated，不调用服务', async () => {
    await expect(
      (workflowResolvers.Mutation as any).createWorkflowFromIssue(
        null,
        { input: workflowInput },
        emptyCtx,
      ),
    ).rejects.toThrow('Not authenticated');
    expect(workflowFromIssueService.createWorkflowFromIssue).not.toHaveBeenCalled();
  });

  it('成功委托服务并映射 WorkflowInstance（含首 HUMAN prefilledInput）', async () => {
    vi.mocked(workflowFromIssueService.createWorkflowFromIssue).mockResolvedValue(
      fakeCreatedInstance() as never,
    );
    const result = await (workflowResolvers.Mutation as any).createWorkflowFromIssue(
      null,
      { input: workflowInput },
      ctx,
    );
    expect(workflowFromIssueService.createWorkflowFromIssue).toHaveBeenCalledWith('user-1', workflowInput);
    expect(result.id).toBe('inst-cwf');
    expect(result.name).toBe('Fix issue panel');
    expect(result.nodes[0].prefilledInput).toBe('来源：GitHub Issue owner/repo#123');
    expect(result.nodes[1].prefilledInput).toBeNull();
  });

  it('GitHubTrackerError 保留 extensions.code / managementUrl / retryAfterSeconds', async () => {
    vi.mocked(workflowFromIssueService.createWorkflowFromIssue).mockRejectedValue(
      new GitHubTrackerError('GITHUB_SCOPE_INSUFFICIENT', 'github scope insufficient', {
        managementUrl: 'https://github.com/settings/installations',
        retryAfterSeconds: 30,
      }),
    );
    const promise = (workflowResolvers.Mutation as any).createWorkflowFromIssue(
      null,
      { input: workflowInput },
      ctx,
    );
    await expect(promise).rejects.toMatchObject({
      message: 'github scope insufficient',
      extensions: {
        code: 'GITHUB_SCOPE_INSUFFICIENT',
        managementUrl: 'https://github.com/settings/installations',
        retryAfterSeconds: 30,
      },
    });
  });

  it('GraphQLError 原样透传；普通 Error 只保留安全 message', async () => {
    vi.mocked(workflowFromIssueService.createWorkflowFromIssue).mockRejectedValueOnce(
      new GraphQLError('invalid input', { extensions: { code: 'BAD_USER_INPUT' } }),
    );
    await expect(
      (workflowResolvers.Mutation as any).createWorkflowFromIssue(null, { input: workflowInput }, ctx),
    ).rejects.toMatchObject({ message: 'invalid input', extensions: { code: 'BAD_USER_INPUT' } });

    vi.mocked(workflowFromIssueService.createWorkflowFromIssue).mockRejectedValueOnce(
      new Error('invalid workflow name'),
    );
    await expect(
      (workflowResolvers.Mutation as any).createWorkflowFromIssue(null, { input: workflowInput }, ctx),
    ).rejects.toMatchObject({ message: 'invalid workflow name' });
  });

  it('mapInstanceNode prefilledInput 归一：仅 HUMAN 待处理态返回非空字符串', () => {
    const baseNode = {
      nodeId: 'n1',
      nodeKey: 'input',
      name: '需求输入',
      stage: '默认阶段',
      dependsOn: [],
      reworkCount: 0,
      createdAt: new Date('2027-01-01'),
    };
    const cases: Array<[Record<string, unknown>, string | null]> = [
      [{ ...baseNode, type: 'HUMAN', status: 'READY', prefilledInput: '预填内容' }, '预填内容'],
      [{ ...baseNode, type: 'HUMAN', status: 'RUNNING', prefilledInput: '预填内容' }, '预填内容'],
      [{ ...baseNode, type: 'HUMAN', status: 'REWORK', prefilledInput: '预填内容' }, '预填内容'],
      [{ ...baseNode, type: 'HUMAN', status: 'DONE', prefilledInput: '预填内容' }, null],
      [{ ...baseNode, type: 'HUMAN', status: 'REJECT', prefilledInput: '预填内容' }, null],
      [{ ...baseNode, type: 'HUMAN', status: 'FAILED', prefilledInput: '预填内容' }, null],
      [{ ...baseNode, type: 'AI', status: 'READY', prefilledInput: '预填内容' }, null],
      [{ ...baseNode, type: 'HUMAN', status: 'READY' }, null],
      [{ ...baseNode, type: 'HUMAN', status: 'READY', prefilledInput: '' }, null],
    ];
    for (const [node, expected] of cases) {
      const mapped = mapInstance({
        _id: oid('inst-map'),
        name: 'demo',
        nodes: [node],
        createdAt: new Date('2027-01-01'),
        updatedAt: new Date('2027-01-02'),
      });
      expect(mapped.nodes[0].prefilledInput, `${String(node.type)}/${String(node.status)}`).toBe(expected);
    }
  });
});
