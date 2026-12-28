import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    findOne: vi.fn(),
    findById: vi.fn(),
    updateOne: vi.fn(),
  },
}));

vi.mock('../../models/working-directory.js', () => ({
  WorkingDirectory: {
    findOne: vi.fn(),
  },
}));

vi.mock('../../models/configured-workflow.js', () => ({
  ConfiguredWorkflow: {
    findById: vi.fn(),
  },
}));

vi.mock('../../models/controller.js', () => ({
  Controller: {
    findById: vi.fn(),
  },
}));

vi.mock('./capability.js', () => ({
  getAvailableServerTypes: vi.fn(),
}));

vi.mock('../working-directory-default-branch.js', () => ({
  resolveWorkingDirectoryDefaultBranch: vi.fn(),
}));

vi.mock('./workflow-worktree.js', () => ({
  createWorkflowWorktree: vi.fn(),
  removeWorkflowWorktree: vi.fn(),
}));

vi.mock('./instance.js', () => ({
  invalidateWorkflowInstanceCache: vi.fn(),
}));

vi.mock('./engine.js', () => ({
  workflowEngine: {
    transition: vi.fn(),
    withInstanceLock: vi.fn(),
  },
}));

vi.mock('../session-idle-waiter.js', () => ({
  cancelSessionIdleWaiters: vi.fn(),
  armSessionIdleWaiter: vi.fn(),
}));

vi.mock('./workflow-concurrency-scheduler.js', () => ({
  workflowConcurrencyScheduler: {
    wake: vi.fn(),
    rehangQueuedInstance: vi.fn(),
  },
}));

import { WorkflowInstance } from '../../models/workflow-instance.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import { Controller } from '../../models/controller.js';
import { getAvailableServerTypes } from './capability.js';
import { resolveWorkingDirectoryDefaultBranch } from '../working-directory-default-branch.js';
import { createWorkflowWorktree, removeWorkflowWorktree } from './workflow-worktree.js';
import { invalidateWorkflowInstanceCache } from './instance.js';
import { workflowEngine } from './engine.js';
import { workflowConcurrencyScheduler } from './workflow-concurrency-scheduler.js';
import { CONTINUATION_MESSAGES, continueWorkflowInstance } from './continuation.js';
import { runWithWorkspace } from '../workspace-context.js';
import { cancelSessionIdleWaiters } from '../session-idle-waiter.js';
import { nodeSessionGate } from './node-session-gate.js';

vi.mocked(workflowEngine.withInstanceLock).mockImplementation((async (
  id: string,
  task: (ctx: { transition: (nodeId: string, event: string, payload?: unknown) => Promise<unknown> }) => Promise<unknown>,
) => task({
  transition: (nodeId, event, payload) => workflowEngine.transition(id, nodeId, event as never, payload as never),
})) as never);

interface NodeLike {
  nodeId: string;
  nodeKey: string;
  type: string;
  status: string;
  name: string;
  sessionId?: string | null;
  agentConfig?: { acpServerType: string; modeId?: string | null; modelId?: string | null; initNewWorktree: boolean } | null;
}

function makeInstance(overrides: Record<string, unknown> = {}) {
  const nodes: NodeLike[] = [
    {
      nodeId: 'n-human',
      nodeKey: 'human',
      type: 'HUMAN',
      status: 'DONE',
      name: '需求',
      sessionId: 's-human',
      agentConfig: null,
    },
    {
      nodeId: 'n-ai-1',
      nodeKey: 'ai-1',
      type: 'AI',
      status: 'RUNNING',
      name: '方案',
      sessionId: 's-ai-1',
      agentConfig: { acpServerType: 'opencode', modeId: 'm1', modelId: 'x1', initNewWorktree: false },
    },
    {
      nodeId: 'n-ai-2',
      nodeKey: 'ai-2',
      type: 'AI',
      status: 'REWORK',
      name: '实现',
      sessionId: 's-ai-2',
      agentConfig: { acpServerType: 'kimi_code', initNewWorktree: false },
    },
    {
      nodeId: 'n-ai-done',
      nodeKey: 'ai-done',
      type: 'AI',
      status: 'DONE',
      name: '验收',
      sessionId: 's-ai-done',
      agentConfig: { acpServerType: 'opencode', initNewWorktree: false },
    },
  ];
  return {
    _id: { toString: () => 'inst-1' },
    userId: 'user-1',
    controllerId: { toString: () => 'old-ctrl' },
    workspaceId: { toString: () => 'old-ws' },
    name: '示例工作流',
    nodes,
    deletedAt: null,
    finishedAt: null,
    worktreeCommitterName: null,
    worktreeCommitterEmail: null,
    worktreeCoAuthorName: null,
    worktreeCoAuthorEmail: null,
    ...overrides,
  };
}

function mappingOf(overrides: Record<string, unknown> = {}) {
  return {
    controllerId: 'new-ctrl',
    workspaceId: 'new-ws',
    harnessMappings: [
      { nodeId: 'n-ai-1', acpServerType: 'kimi_code' },
      { nodeId: 'n-ai-2', acpServerType: 'opencode' },
    ],
    ...overrides,
  };
}

const workspace = {
  _id: { toString: () => 'new-ws' },
  name: 'target-repo',
  path: '/work/target',
  defaultBranch: 'main',
};

function mockControllerStatus(status: string | null) {
  vi.mocked(Controller.findById).mockReturnValue({
    select: () => ({ lean: () => Promise.resolve(status === null ? null : { status }) }),
  } as never);
}

describe('continueWorkflowInstance', () => {
  let instance: ReturnType<typeof makeInstance>;
  let updated: ReturnType<typeof makeInstance>;

  beforeEach(() => {
    vi.clearAllMocks();
    instance = makeInstance();
    updated = makeInstance({
      controllerId: { toString: () => 'new-ctrl' },
      workspaceId: { toString: () => 'new-ws' },
      continuationHistory: [
        {
          fromControllerId: 'old-ctrl',
          fromWorkspaceId: 'old-ws',
          toControllerId: 'new-ctrl',
          toWorkspaceId: 'new-ws',
          at: new Date(),
        },
      ],
    });

    vi.mocked(WorkflowInstance.findOne).mockReturnValue({ lean: () => Promise.resolve(instance) } as never);
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount: 1 } as never);
    vi.mocked(WorkflowInstance.findById).mockReturnValue({ lean: () => Promise.resolve(updated) } as never);
    mockControllerStatus('offline');
    vi.mocked(WorkingDirectory.findOne).mockReturnValue({ lean: () => Promise.resolve(workspace) } as never);
    vi.mocked(getAvailableServerTypes).mockResolvedValue(['opencode', 'kimi_code']);
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue({ lean: () => Promise.resolve(null) } as never);
    vi.mocked(createWorkflowWorktree).mockResolvedValue({ path: '/wt/new', branch: 'workflow/new-1' });
    vi.mocked(removeWorkflowWorktree).mockResolvedValue(undefined);
    vi.mocked(resolveWorkingDirectoryDefaultBranch).mockResolvedValue('main');
    vi.mocked(invalidateWorkflowInstanceCache).mockResolvedValue(undefined);
    vi.mocked(workflowEngine.transition).mockResolvedValue({} as never);
  });

  it('T-CONT1 成功路径：换绑 + 逐节点 Harness 改写 + 未完成清 sessionId + 接续历史', async () => {
    const result = await continueWorkflowInstance('user-1', 'inst-1', mappingOf());

    expect(result).toBe(updated);
    const [filter, update, options] = vi.mocked(WorkflowInstance.updateOne).mock.calls[0];
    expect(filter).toMatchObject({ _id: 'inst-1', deletedAt: null, finishedAt: null });
    expect((filter as unknown as Record<string, unknown>).controllerId).toBe(instance.controllerId);
    const set = (update as { $set: Record<string, unknown> }).$set;
    expect(set.controllerId).toBe('new-ctrl');
    expect(set.workspaceId).toBe('new-ws');
    expect(set.workflowWorktreePath).toBe('/wt/new');
    expect(set.workflowWorktreeBranch).toBe('workflow/new-1');
    // 整组 agentConfig 物化（不做子路径 $set）；换 Harness 且缺省 Mode/Model 时清空
    expect(set['nodes.$[u0].agentConfig']).toEqual({
      acpServerType: 'kimi_code',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    });
    expect(set['nodes.$[u1].agentConfig']).toEqual({
      acpServerType: 'opencode',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    });
    expect(Object.keys(set).some((key) => key.startsWith('nodes.$[u0].agentConfig.'))).toBe(false);
    expect(Object.keys(set).some((key) => key.startsWith('nodes.$[u1].agentConfig.'))).toBe(false);
    expect(set['nodes.$[u0].sessionId']).toBeNull();
    const push = (update as { $push: { continuationHistory: Record<string, unknown> } }).$push;
    expect(push.continuationHistory).toMatchObject({
      fromControllerId: instance.controllerId,
      fromWorkspaceId: instance.workspaceId,
      toControllerId: 'new-ctrl',
      toWorkspaceId: 'new-ws',
    });
    const arrayFilters = (options as { arrayFilters: Record<string, unknown>[] }).arrayFilters;
    expect(arrayFilters).toContainEqual({ 'u0.nodeId': 'n-ai-1' });
    expect(arrayFilters).toContainEqual({ 'u1.nodeId': 'n-ai-2' });
    expect(arrayFilters).toContainEqual({ 'u0.nodeId': 'n-ai-1' });
    expect(arrayFilters).toContainEqual({ 'u1.nodeId': 'n-ai-2' });
    expect(invalidateWorkflowInstanceCache).toHaveBeenCalledWith('inst-1');
  });

  it('T-CONT1b 提交人快照沿用实例既有快照（换绑不换身份）', async () => {
    instance = makeInstance({
      worktreeCommitterName: 'ZeroAsh',
      worktreeCommitterEmail: 'zero@example.com',
      worktreeCoAuthorName: 'bot',
      worktreeCoAuthorEmail: 'bot@example.com',
    });
    vi.mocked(WorkflowInstance.findOne).mockReturnValue({ lean: () => Promise.resolve(instance) } as never);

    await continueWorkflowInstance('user-1', 'inst-1', mappingOf());

    expect(createWorkflowWorktree).toHaveBeenCalledWith(
      'new-ctrl',
      expect.objectContaining({ _id: 'new-ws', path: '/work/target' }),
      '示例工作流',
      {
        name: 'ZeroAsh',
        email: 'zero@example.com',
        coAuthorName: 'bot',
        coAuthorEmail: 'bot@example.com',
      },
    );
  });

  it('T-CONT2 勾选 Worktree：使用目标工作区路径创建并落库路径/分支；默认分支缺失先回填', async () => {
    vi.mocked(WorkingDirectory.findOne).mockReturnValue({
      lean: () => Promise.resolve({ ...workspace, defaultBranch: undefined }),
    } as never);

    await continueWorkflowInstance('user-1', 'inst-1', mappingOf());

    expect(resolveWorkingDirectoryDefaultBranch).toHaveBeenCalledWith({
      userId: 'user-1',
      controllerId: 'new-ctrl',
      workingDirectoryId: 'new-ws',
    });
    expect(createWorkflowWorktree).toHaveBeenCalledWith(
      'new-ctrl',
      expect.objectContaining({ path: '/work/target', defaultBranch: 'main' }),
      '示例工作流',
      null,
    );
  });

  it('T-CONT2b 默认分支回填失败 → 拒绝且不创建 Worktree', async () => {
    vi.mocked(WorkingDirectory.findOne).mockReturnValue({
      lean: () => Promise.resolve({ ...workspace, defaultBranch: undefined }),
    } as never);
    vi.mocked(resolveWorkingDirectoryDefaultBranch).mockResolvedValue(null);

    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).rejects.toThrow(
      CONTINUATION_MESSAGES.notGitRepo,
    );
    expect(createWorkflowWorktree).not.toHaveBeenCalled();
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
  });

  it('T-CONT3 CAS 未命中 → 回滚新 Worktree 并抛并发文案，实例保持旧绑定', async () => {
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount: 0 } as never);

    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).rejects.toThrow(
      CONTINUATION_MESSAGES.concurrent,
    );
    expect(removeWorkflowWorktree).toHaveBeenCalledWith('new-ctrl', '/work/target', '/wt/new', 'workflow/new-1');
    expect(workflowEngine.transition).not.toHaveBeenCalled();
  });

  it('T-CONT4 状态门：不存在/已删除/已完成/当前可用', async () => {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue({ lean: () => Promise.resolve(null) } as never);
    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).rejects.toThrow(
      CONTINUATION_MESSAGES.notFound,
    );

    vi.mocked(WorkflowInstance.findOne).mockReturnValue({
      lean: () => Promise.resolve(makeInstance({ deletedAt: new Date() })),
    } as never);
    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).rejects.toThrow(
      CONTINUATION_MESSAGES.deleted,
    );

    vi.mocked(WorkflowInstance.findOne).mockReturnValue({
      lean: () => Promise.resolve(makeInstance({ finishedAt: new Date() })),
    } as never);
    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).rejects.toThrow(
      CONTINUATION_MESSAGES.finished,
    );

    vi.mocked(WorkflowInstance.findOne).mockReturnValue({ lean: () => Promise.resolve(instance) } as never);
    mockControllerStatus('online');
    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).rejects.toThrow(
      CONTINUATION_MESSAGES.available,
    );
  });

  it('T-CONT5 映射校验：缺失/多余/重复 → 必须恰好覆盖；非 AI/已完成 → 含非 AI；Harness 不支持', async () => {
    const base = mappingOf();
    await expect(
      continueWorkflowInstance('user-1', 'inst-1', {
        ...base,
        harnessMappings: [{ nodeId: 'n-ai-1', acpServerType: 'kimi_code' }],
      }),
    ).rejects.toThrow(CONTINUATION_MESSAGES.mappingsNotExact);

    await expect(
      continueWorkflowInstance('user-1', 'inst-1', {
        ...base,
        harnessMappings: [
          ...base.harnessMappings,
          { nodeId: 'n-unknown', acpServerType: 'opencode' },
        ],
      }),
    ).rejects.toThrow(CONTINUATION_MESSAGES.mappingsNotExact);

    await expect(
      continueWorkflowInstance('user-1', 'inst-1', {
        ...base,
        harnessMappings: [
          base.harnessMappings[0],
          base.harnessMappings[0],
          base.harnessMappings[1],
        ],
      }),
    ).rejects.toThrow(CONTINUATION_MESSAGES.mappingsNotExact);

    await expect(
      continueWorkflowInstance('user-1', 'inst-1', {
        ...base,
        harnessMappings: [
          ...base.harnessMappings,
          { nodeId: 'n-ai-done', acpServerType: 'opencode' },
        ],
      }),
    ).rejects.toThrow(CONTINUATION_MESSAGES.mappingInvalidNode('验收'));

    await expect(
      continueWorkflowInstance('user-1', 'inst-1', {
        ...base,
        harnessMappings: [
          { nodeId: 'n-ai-1', acpServerType: 'cursor' },
          base.harnessMappings[1],
        ],
      }),
    ).rejects.toThrow(CONTINUATION_MESSAGES.harnessUnsupported('cursor'));
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
  });

  it('T-CONT6 目标控制器归属/离线：能力校验错误原样冒泡', async () => {
    vi.mocked(getAvailableServerTypes).mockRejectedValue(new Error('控制器不存在或不属于当前用户'));
    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).rejects.toThrow(
      '控制器不存在或不属于当前用户',
    );

    vi.mocked(getAvailableServerTypes).mockRejectedValue(
      new Error('控制器「x」的 Agent 能力信息不可用（可能离线），请确认控制器在线后重试'),
    );
    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).rejects.toThrow(
      /能力信息不可用/,
    );
  });

  it('T-CONT7 目标工作区不属于目标控制器 → 拒绝', async () => {
    vi.mocked(WorkingDirectory.findOne).mockReturnValue({ lean: () => Promise.resolve(null) } as never);
    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).rejects.toThrow(
      CONTINUATION_MESSAGES.workspaceInvalid,
    );
  });

  it('T-CONT8 RUNNING/REWORK 的 AI 节点收敛 FAILED(CONTROLLER_UNAVAILABLE)；单节点失败仅告警', async () => {
    vi.mocked(workflowEngine.transition)
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(new Error('transition failed'));

    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).resolves.toBe(updated);

    expect(workflowEngine.transition).toHaveBeenCalledTimes(2);
    expect(workflowEngine.transition).toHaveBeenNthCalledWith(1, 'inst-1', 'n-ai-1', 'fail', {
      reason: CONTINUATION_MESSAGES.nodeFailedReason,
      source: 'CONTROLLER_UNAVAILABLE',
    });
    expect(workflowEngine.transition).toHaveBeenNthCalledWith(2, 'inst-1', 'n-ai-2', 'fail', {
      reason: CONTINUATION_MESSAGES.nodeFailedReason,
      source: 'CONTROLLER_UNAVAILABLE',
    });
    // 人类 RUNNING / AI DONE / AI READY 不参与收敛（实例内无 READY AI 节点，验证集合口径）
    const nodeIds = vi.mocked(workflowEngine.transition).mock.calls.map((call) => call[1]);
    expect(nodeIds).not.toContain('n-human');
    expect(nodeIds).not.toContain('n-ai-done');
  });

  it('T-CONT10 createWorkflowWorktree=false：不创建，worktree 字段清空，映射仍生效', async () => {
    await continueWorkflowInstance('user-1', 'inst-1', mappingOf({ createWorkflowWorktree: false }));

    expect(createWorkflowWorktree).not.toHaveBeenCalled();
    const [, update] = vi.mocked(WorkflowInstance.updateOne).mock.calls[0];
    const set = (update as { $set: Record<string, unknown> }).$set;
    expect(set.workflowWorktreePath).toBeNull();
    expect(set.workflowWorktreeBranch).toBeNull();
    expect(set['nodes.$[u0].agentConfig']).toEqual({
      acpServerType: 'kimi_code',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    });
  });

  it('T-CONT11 换绑同时清空中断重试调度字段（避免接续后 RECONNECTING 悬挂）', async () => {
    await continueWorkflowInstance('user-1', 'inst-1', mappingOf({ createWorkflowWorktree: false }));

    const set = lastSet();
    expect(set).toMatchObject({
      'nodes.$[u0].sessionId': null,
      'nodes.$[u0].retryPhase': null,
      'nodes.$[u0].nextRetryAt': null,
      'nodes.$[u0].retryDeadlineAt': null,
      'nodes.$[u0].retryTrigger': null,
    });
    const [, , options] = vi.mocked(WorkflowInstance.updateOne).mock.calls.at(-1)!;
    expect((options as { arrayFilters: unknown[] }).arrayFilters).toContainEqual({ 'u0.nodeId': 'n-ai-1' });
    expect((options as { arrayFilters: unknown[] }).arrayFilters).toContainEqual({ 'u1.nodeId': 'n-ai-2' });
  });

  /** 读取最近一次整组写入的 agentConfig（测试辅助） */
  function lastSet(): Record<string, unknown> {
    const [, update] = vi.mocked(WorkflowInstance.updateOne).mock.calls.at(-1)!;
    return (update as { $set: Record<string, unknown> }).$set;
  }

  function remockInstance(overrides: Record<string, unknown> = {}) {
    instance = makeInstance(overrides);
    vi.mocked(WorkflowInstance.findOne).mockReturnValue({ lean: () => Promise.resolve(instance) } as never);
  }

  it('T-CONT2M 旧客户端 + Harness 不变：modeId/modelId 缺省保留原值（含原值为 null）', async () => {
    instance.nodes[1].agentConfig = {
      acpServerType: 'opencode',
      modeId: 'm1',
      modelId: 'x1',
      initNewWorktree: true,
    };
    vi.mocked(WorkflowInstance.findOne).mockReturnValue({ lean: () => Promise.resolve(instance) } as never);

    await continueWorkflowInstance('user-1', 'inst-1', {
      ...mappingOf(),
      harnessMappings: [
        { nodeId: 'n-ai-1', acpServerType: 'opencode' },
        { nodeId: 'n-ai-2', acpServerType: 'kimi_code' },
      ],
    });

    const set = lastSet();
    expect(set['nodes.$[u0].agentConfig']).toEqual({
      acpServerType: 'opencode',
      modeId: 'm1',
      modelId: 'x1',
      initNewWorktree: true,
    });
    // 原 Mode/Model 缺失（undefined）→ 归一 null，不残留
    expect(set['nodes.$[u1].agentConfig']).toEqual({
      acpServerType: 'kimi_code',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    });
  });

  it('T-CONT3M 旧客户端 + 切换 Harness：缺省 modeId/modelId 归一 null，不残留上一 Harness 值', async () => {
    instance.nodes[1].agentConfig = {
      acpServerType: 'opencode',
      modeId: 'old-mode',
      modelId: 'old-model',
      initNewWorktree: true,
    };
    vi.mocked(WorkflowInstance.findOne).mockReturnValue({ lean: () => Promise.resolve(instance) } as never);

    await continueWorkflowInstance('user-1', 'inst-1', {
      ...mappingOf(),
      harnessMappings: [
        { nodeId: 'n-ai-1', acpServerType: 'kimi_code' },
        { nodeId: 'n-ai-2', acpServerType: 'opencode' },
      ],
    });

    const set = lastSet();
    expect(set['nodes.$[u0].agentConfig']).toEqual({
      acpServerType: 'kimi_code',
      modeId: null,
      modelId: null,
      initNewWorktree: true,
    });
    expect(JSON.stringify(set)).not.toContain('old-mode');
    expect(JSON.stringify(set)).not.toContain('old-model');
  });

  it('T-CONT4M 显式清空 / 覆盖 / trim：modeId 与 modelId 可独立三态', async () => {
    const base = mappingOf();
    const withMapping = (modeId: string | null | undefined, modelId: string | null | undefined) => ({
      ...base,
      harnessMappings: [
        { nodeId: 'n-ai-1', acpServerType: 'opencode', modeId, modelId },
        { nodeId: 'n-ai-2', acpServerType: 'kimi_code' },
      ],
    });

    await continueWorkflowInstance('user-1', 'inst-1', withMapping(null, ''));
    expect(lastSet()['nodes.$[u0].agentConfig']).toEqual({
      acpServerType: 'opencode',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    });

    await continueWorkflowInstance('user-1', 'inst-1', withMapping('  new-mode  ', ' new-model '));
    expect(lastSet()['nodes.$[u0].agentConfig']).toEqual({
      acpServerType: 'opencode',
      modeId: 'new-mode',
      modelId: 'new-model',
      initNewWorktree: false,
    });

    await continueWorkflowInstance('user-1', 'inst-1', withMapping('   ', null));
    expect(lastSet()['nodes.$[u0].agentConfig']).toEqual({
      acpServerType: 'opencode',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    });

    // 独立三态：显式 modeId、缺省 modelId 且 Harness 不变 → 仅覆盖 modeId，modelId 保留
    await continueWorkflowInstance('user-1', 'inst-1', withMapping('only-mode', undefined));
    expect(lastSet()['nodes.$[u0].agentConfig']).toEqual({
      acpServerType: 'opencode',
      modeId: 'only-mode',
      modelId: 'x1',
      initNewWorktree: false,
    });
  });

  it('T-CONT5M 长度校验：trim 后 128 通过；129 抛逐字文案且零改动（先于 Worktree/写库）', async () => {
    const base = mappingOf();
    await continueWorkflowInstance('user-1', 'inst-1', {
      ...base,
      harnessMappings: [
        { nodeId: 'n-ai-1', acpServerType: 'opencode', modeId: 'm'.repeat(128), modelId: 'm'.repeat(128) },
        { nodeId: 'n-ai-2', acpServerType: 'kimi_code' },
      ],
    });
    expect(lastSet()['nodes.$[u0].agentConfig']).toMatchObject({
      modeId: 'm'.repeat(128),
      modelId: 'm'.repeat(128),
    });

    vi.mocked(WorkflowInstance.updateOne).mockClear();
    vi.mocked(createWorkflowWorktree).mockClear();

    await expect(
      continueWorkflowInstance('user-1', 'inst-1', {
        ...base,
        harnessMappings: [
          { nodeId: 'n-ai-1', acpServerType: 'opencode', modeId: 'm'.repeat(129) },
          { nodeId: 'n-ai-2', acpServerType: 'kimi_code' },
        ],
      }),
    ).rejects.toThrow('Mode/Model 配置不合法（长度上限 128）');
    await expect(
      continueWorkflowInstance('user-1', 'inst-1', {
        ...base,
        harnessMappings: [
          { nodeId: 'n-ai-1', acpServerType: 'opencode' },
          { nodeId: 'n-ai-2', acpServerType: 'kimi_code', modelId: 'm'.repeat(129) },
        ],
      }),
    ).rejects.toThrow('Mode/Model 配置不合法（长度上限 128）');

    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
    expect(createWorkflowWorktree).not.toHaveBeenCalled();
  });

  it('T-CONT6M legacy agentConfig:null：按 configuredWorkflowId + nodeKey 完整物化；无回退用默认值', async () => {
    remockInstance({ configuredWorkflowId: 'cfg-1' });
    instance.nodes[1].agentConfig = null;
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue({
      lean: () =>
        Promise.resolve({
          nodes: [
            {
              nodeKey: 'ai-1',
              agentConfig: { acpServerType: 'opencode', modeId: 'cfg-mode', modelId: 'cfg-model', initNewWorktree: true },
            },
          ],
        }),
    } as never);

    await continueWorkflowInstance('user-1', 'inst-1', {
      ...mappingOf(),
      harnessMappings: [
        { nodeId: 'n-ai-1', acpServerType: 'opencode' },
        { nodeId: 'n-ai-2', acpServerType: 'kimi_code' },
      ],
    });

    expect(ConfiguredWorkflow.findById).toHaveBeenCalledWith('cfg-1');
    const set = lastSet();
    expect(set['nodes.$[u0].agentConfig']).toEqual({
      acpServerType: 'opencode',
      modeId: 'cfg-mode',
      modelId: 'cfg-model',
      initNewWorktree: true,
    });
    expect(Object.keys(set).some((key) => key.includes('agentConfig.'))).toBe(false);

    // 无 configuredWorkflowId / 无匹配配置 → 默认值，不阻断接续
    remockInstance({ configuredWorkflowId: null });
    instance.nodes[1].agentConfig = null;
    vi.mocked(WorkflowInstance.updateOne).mockClear();
    await continueWorkflowInstance('user-1', 'inst-1', {
      ...mappingOf(),
      harnessMappings: [
        { nodeId: 'n-ai-1', acpServerType: 'opencode' },
        { nodeId: 'n-ai-2', acpServerType: 'kimi_code' },
      ],
    });
    expect(lastSet()['nodes.$[u0].agentConfig']).toEqual({
      acpServerType: 'opencode',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    });
  });

  it('T-CONT7M 写入形态：每映射恰一个整组 agentConfig；DONE 节点零改动；未完成 sessionId 清空', async () => {
    const base = mappingOf();
    await continueWorkflowInstance('user-1', 'inst-1', {
      ...base,
      harnessMappings: [
        { nodeId: 'n-ai-1', acpServerType: 'opencode', modeId: 'm2', modelId: 'x2' },
        { nodeId: 'n-ai-2', acpServerType: 'kimi_code' },
      ],
    });

    const set = lastSet();
    const agentConfigKeys = Object.keys(set).filter((key) => key.includes('.agentConfig'));
    expect(agentConfigKeys).toEqual(['nodes.$[u0].agentConfig', 'nodes.$[u1].agentConfig']);
    expect(set['nodes.$[u0].sessionId']).toBeNull();
    // DONE 节点（n-ai-done）不在映射中，也没有任何针对它的写入
    expect(Object.keys(set).some((key) => key.includes('n-ai-done'))).toBe(false);
    const [filter, update, options] = vi.mocked(WorkflowInstance.updateOne).mock.calls.at(-1)!;
    expect(filter).toMatchObject({ deletedAt: null, finishedAt: null });
    expect((update as { $push: unknown }).$push).toBeDefined();
    const arrayFilters = (options as { arrayFilters: Record<string, unknown>[] }).arrayFilters;
    expect(arrayFilters).toContainEqual({ 'u0.nodeId': 'n-ai-1' });
    expect(arrayFilters).toContainEqual({ 'u1.nodeId': 'n-ai-2' });
  });
});

describe('continueWorkflowInstance 全局只读工作区入口保护（#482）', () => {
  it('锁/能力探测/默认分支/Worktree 创建前拒绝且零副作用', async () => {
    vi.clearAllMocks();
    const readOnlyContext = {
      id: 'ws-global',
      tenantId: 'tenant-1',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: 'ws-global',
    };
    await expect(
      runWithWorkspace(readOnlyContext, () =>
        continueWorkflowInstance('user-1', 'inst-1', {
          controllerId: 'ctrl-1',
          workingDirectoryId: 'ws-1',
          createWorkflowWorktree: true,
          harnessMappings: [],
        }),
      ),
    ).rejects.toThrow('global workspace is read-only');
    expect(workflowEngine.withInstanceLock).not.toHaveBeenCalled();
    expect(WorkflowInstance.findOne).not.toHaveBeenCalled();
    expect(getAvailableServerTypes).not.toHaveBeenCalled();
    expect(resolveWorkingDirectoryDefaultBranch).not.toHaveBeenCalled();
    expect(createWorkflowWorktree).not.toHaveBeenCalled();
  });
});


describe('continueWorkflowInstance 并发队列/槽位处理（T-WCQ-CONT）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(workflowConcurrencyScheduler.wake).mockImplementation(() => undefined);
    vi.mocked(workflowConcurrencyScheduler.rehangQueuedInstance).mockResolvedValue({
      requeued: true,
      queueSeq: 11,
    });
    vi.mocked(workflowEngine.withInstanceLock).mockImplementation((async (
      id: string,
      task: (ctx: { transition: (nodeId: string, event: string, payload?: unknown) => Promise<unknown> }) => Promise<unknown>,
    ) => task({
      transition: (nodeId, event, payload) => workflowEngine.transition(id, nodeId, event as never, payload as never),
    })) as never);
  });

  function setupBase(instance: any, updated: any, modifiedCount = 1, controllerStatus = 'offline') {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue({ lean: () => Promise.resolve(instance) } as never);
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount } as never);
    vi.mocked(WorkflowInstance.findById).mockReturnValue({ lean: () => Promise.resolve(updated) } as never);
    mockControllerStatus(controllerStatus);
    vi.mocked(WorkingDirectory.findOne).mockReturnValue({ lean: () => Promise.resolve(workspace) } as never);
    vi.mocked(getAvailableServerTypes).mockResolvedValue(['opencode', 'kimi_code']);
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue({ lean: () => Promise.resolve(null) } as never);
    vi.mocked(createWorkflowWorktree).mockResolvedValue({ path: '/wt/new', branch: 'workflow/new-1' });
    vi.mocked(removeWorkflowWorktree).mockResolvedValue(undefined);
    vi.mocked(resolveWorkingDirectoryDefaultBranch).mockResolvedValue('main');
    vi.mocked(invalidateWorkflowInstanceCache).mockResolvedValue(undefined);
    vi.mocked(workflowEngine.transition).mockResolvedValue({} as never);
  }

  it('排队实例换绑：CAS 清旧槽位/队列/预约字段，保留节点排队意图并匹配目标控制器重挂队尾', async () => {
    const instance = makeInstance({
      nodes: [
        { nodeId: 'n-human', nodeKey: 'human', type: 'HUMAN', status: 'DONE', name: '需求', sessionId: null, agentConfig: null },
        { nodeId: 'n-ai-1', nodeKey: 'ai-1', type: 'AI', status: 'QUEUED', name: '方案', sessionId: null, agentConfig: { acpServerType: 'opencode', initNewWorktree: false } },
      ],
     queueControllerId: 'old-ctrl',
      queueSeq: 3,
      queueQueuedAt: new Date(),
      queueClaimedAt: new Date(),
      queueClaimExpiresAt: new Date(Date.now() + 120000),
      queueClaimToken: 'tok',
    });
    const updated = { ...instance, controllerId: { toString: () => 'new-ctrl' } };
    setupBase(instance, updated);
    await continueWorkflowInstance('user-1', 'inst-1', mappingOf({
      harnessMappings: [{ nodeId: 'n-ai-1', acpServerType: 'opencode' }],
    }));
    const [, update] = vi.mocked(WorkflowInstance.updateOne).mock.calls[0];
    const set = (update as { $set: Record<string, unknown> }).$set;
    expect(set).toMatchObject({
      controllerId: 'new-ctrl',
      concurrencySlotHeld: false,
      concurrencySlotAcquiredAt: null,
      queueControllerId: null,
      queueSeq: null,
      queueQueuedAt: null,
      queueClaimedAt: null,
      queueClaimExpiresAt: null,
      queueClaimToken: null,
    });
    expect(workflowConcurrencyScheduler.wake).toHaveBeenCalledWith('old-ctrl');
    expect(workflowConcurrencyScheduler.rehangQueuedInstance).toHaveBeenCalledWith('inst-1', 'new-ctrl');
    expect(workflowEngine.transition).not.toHaveBeenCalled();
  });

  it('执行中节点换绑收敛 FAILED(CONTROLLER_UNAVAILABLE) 后释放并唤醒旧控制器', async () => {
    const instance = makeInstance();
    const updated = { ...instance, controllerId: { toString: () => 'new-ctrl' } };
    setupBase(instance, updated);
    await continueWorkflowInstance('user-1', 'inst-1', mappingOf());
    const failCalls = vi.mocked(workflowEngine.transition).mock.calls.filter((call) => call[2] === 'fail');
    expect(failCalls.length).toBe(2);
    for (const call of failCalls) {
      expect(call[3]).toMatchObject({ source: 'CONTROLLER_UNAVAILABLE' });
    }
    expect(workflowConcurrencyScheduler.wake).toHaveBeenCalledWith('old-ctrl');
    expect(workflowConcurrencyScheduler.rehangQueuedInstance).not.toHaveBeenCalled();
  });

  it('换绑 CAS 冲突失败零后续副作用（不唤醒/不重挂/不收敛节点）', async () => {
    const instance = makeInstance({ queueSeq: 2, queueControllerId: 'old-ctrl' });
    setupBase(instance, instance, 0);
    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).rejects.toThrow(
      CONTINUATION_MESSAGES.concurrent,
    );
    expect(workflowConcurrencyScheduler.wake).not.toHaveBeenCalled();
    expect(workflowConcurrencyScheduler.rehangQueuedInstance).not.toHaveBeenCalled();
    expect(workflowEngine.transition).not.toHaveBeenCalled();
  });
});


describe('continueWorkflowInstance 代次推进与节点会话闸门', () => {
  function setup(instance: any, updated: any, modifiedCount = 1) {
    vi.mocked(WorkflowInstance.findOne).mockReturnValue({ lean: () => Promise.resolve(instance) } as never);
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount } as never);
    vi.mocked(WorkflowInstance.findById).mockReturnValue({ lean: () => Promise.resolve(updated) } as never);
    mockControllerStatus('offline');
    vi.mocked(WorkingDirectory.findOne).mockReturnValue({ lean: () => Promise.resolve(workspace) } as never);
    vi.mocked(getAvailableServerTypes).mockResolvedValue(['opencode', 'kimi_code']);
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue({ lean: () => Promise.resolve(null) } as never);
    vi.mocked(createWorkflowWorktree).mockResolvedValue({ path: '/wt/new', branch: 'workflow/new-1' });
    vi.mocked(removeWorkflowWorktree).mockResolvedValue(undefined);
    vi.mocked(resolveWorkingDirectoryDefaultBranch).mockResolvedValue('main');
    vi.mocked(invalidateWorkflowInstanceCache).mockResolvedValue(undefined);
    vi.mocked(workflowEngine.transition).mockResolvedValue({} as never);
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-CONT-EPOCH1: 换绑清空未完成节点时原子推进 executionEpoch；$and 叠加多节点快照条件 + 每节点复用 uN + 字面量 $set（无 pipeline/$inc）并取消旧等待器', async () => {
    const instance = makeInstance();
    delete (instance.nodes[1] as any).executionEpoch; // 存量缺失归一 0
    const updated = { ...instance, controllerId: { toString: () => 'new-ctrl' } };
    setup(instance, updated);

    await continueWorkflowInstance('user-1', 'inst-1', mappingOf());

    const [filter, update, options] = vi.mocked(WorkflowInstance.updateOne).mock.calls[0];
    expect((filter as any).$and).toEqual([
      { nodes: { $elemMatch: { nodeId: 'n-ai-1', executionEpoch: { $in: [0, null] } } } },
      { nodes: { $elemMatch: { nodeId: 'n-ai-2', executionEpoch: { $in: [0, null] } } } },
    ]);
    const set = (update as any).$set;
    expect(set['nodes.$[u0].executionEpoch']).toBe(1);
    expect(set['nodes.$[u1].executionEpoch']).toBe(1);
    expect(set['nodes.$[u0].sessionId']).toBeNull();
    expect(set['nodes.$[u1].sessionId']).toBeNull();
    expect(set['nodes.$[u0].retryPhase']).toBeNull();
    expect(set['nodes.$[u1].retryTrigger']).toBeNull();
    expect(set['nodes.$[u0].agentConfig']).toEqual({
      acpServerType: 'kimi_code',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    });
    expect(set['nodes.$[u1].agentConfig']).toEqual({
      acpServerType: 'opencode',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    });
    expect((update as any).$inc).toBeUndefined();
    expect((update as any).pipeline).toBeUndefined();
    expect(Array.isArray(update)).toBe(false);
    expect((options as any).arrayFilters).toEqual([
      { 'u0.nodeId': 'n-ai-1' },
      { 'u1.nodeId': 'n-ai-2' },
    ]);
    expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: 's-ai-1' });
    expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: 's-ai-2' });
    // DONE 节点不参与条件/集合
    expect(JSON.stringify(filter)).not.toContain('n-ai-done');
    expect(JSON.stringify(options)).not.toContain('n-ai-done');
  });

  it('T-CONT-EPOCH2: 快照代次变化 modifiedCount=0 不覆盖新状态、不取消旧等待器、不收敛节点且回滚 worktree', async () => {
    const instance = makeInstance();
    setup(instance, instance, 0);
    await expect(continueWorkflowInstance('user-1', 'inst-1', mappingOf())).rejects.toThrow(
      CONTINUATION_MESSAGES.concurrent,
    );
    expect(removeWorkflowWorktree).toHaveBeenCalled();
    expect(cancelSessionIdleWaiters).not.toHaveBeenCalled();
    expect(workflowEngine.transition).not.toHaveBeenCalled();
  });

  it('T-CONT-EPOCH3: 实例锁内先按 nodeId 稳定排序获取受影响未完成节点闸门，与在途重试串行', async () => {
    const instance = makeInstance();
    const updated = { ...instance, controllerId: { toString: () => 'new-ctrl' } };
    setup(instance, updated);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = false;
    const holder = nodeSessionGate.runExclusive('inst-1', 'n-ai-1', async () => {
      entered = true;
      await held;
    });
    await vi.waitFor(() => expect(entered).toBe(true));
    const promise = continueWorkflowInstance('user-1', 'inst-1', mappingOf());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
    release();
    await holder;
    await promise;
    expect(WorkflowInstance.updateOne).toHaveBeenCalledTimes(1);
  });
});
