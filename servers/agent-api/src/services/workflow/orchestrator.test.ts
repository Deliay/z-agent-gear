import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../session.js', () => ({
  sessionService: {
    create: vi.fn(),
    addMessage: vi.fn(),
    resume: vi.fn(),
    close: vi.fn(),
    setMode: vi.fn(),
    setModel: vi.fn(),
    onSessionEnded: vi.fn(),
    onSessionRemoved: vi.fn(),
    onSessionIdled: vi.fn(),
    onSessionStatus: vi.fn(),
    isControlledStop: vi.fn().mockReturnValue(false),
  },
}));

vi.mock('../todo-service.js', () => ({
  todoService: {
    createWorkflowInterventionTodo: vi.fn(),
  },
}));

vi.mock('../../models/configured-workflow.js', () => ({
  ConfiguredWorkflow: {
    findById: vi.fn(),
    findOne: vi.fn(),
  },
}));

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    findById: vi.fn(),
    findOne: vi.fn(),
    updateOne: vi.fn(),
  },
}));

vi.mock('../../models/mcp-server.js', () => ({
  McpServer: {
    findOneAndUpdate: vi.fn(),
  },
}));

vi.mock('./admin-tools.js', () => ({
  ADMIN_PLATFORM_SERVER_NAME: 'agent-workflow-admin-tools',
  ensureAdminToolsServer: vi.fn().mockResolvedValue('mcp-admin-1'),
}));

// 中断自动重试核心：orchestrator 只负责识别中断并排期，管线由 interrupt-retry 单测覆盖
vi.mock('./interrupt-retry.js', () => ({
  scheduleInterruptionRetry: vi.fn().mockResolvedValue('scheduled'),
  cancelInterruptionRetry: vi.fn().mockResolvedValue(undefined),
}));

// 压缩协调器：编排层只负责路由/登记/清理，协调器内部行为由 compact.test.ts 覆盖
vi.mock('./compact.js', () => ({
  compactCoordinator: {
    startCompactFlow: vi.fn().mockResolvedValue(true),
    handleSessionIdled: vi.fn().mockResolvedValue(false),
    onSessionStatusEvent: vi.fn(),
    onSessionEnded: vi.fn(),
    onSessionRemoved: vi.fn(),
    onControlledStop: vi.fn(),
    cancelFlowBySession: vi.fn(),
    cancelFlowsByInstance: vi.fn(),
    getWorkflowInstanceIdForSession: vi.fn().mockReturnValue('inst-1'),
  },
}));

vi.mock('../session-idle-waiter.js', () => ({
  cancelSessionIdleWaiters: vi.fn(),
  armSessionIdleWaiter: vi.fn(),
}));

vi.mock('./workflow-system-workspace.js', () => ({
  runWithInstanceSystemWorkspace: vi.fn(async (_instanceId: string, fn: (pre: { exists: boolean }) => Promise<unknown>) =>
    fn({ exists: true }),
  ),
}));

import { logger as rootLogger } from '../../observability/logger.js';
import { createTestLogger } from '../../observability/testing.js';

/**
 * 注入 createTestLogger：在被测模块加载前拦截 `rootLogger.child(...)`，把
 * workflow-orchestrator 告警写入内存 sink，断言 `records` 的结构化字段。
 */
const testLog = createTestLogger();
const childSpy = vi
  .spyOn(rootLogger, 'child')
  .mockImplementation((bindings) => testLog.logger.child(bindings));
const { workflowOrchestrator, WORKFLOW_SYSTEM_PROMPT } = await import('./orchestrator.js');
childSpy.mockRestore();

import { workflowEngine, type WorkflowInstanceDoc, type WorkflowNodeDoc } from './engine.js';
import { sessionService } from '../session.js';
import { todoService } from '../todo-service.js';
import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { McpServer } from '../../models/mcp-server.js';
import { scheduleInterruptionRetry, cancelInterruptionRetry } from './interrupt-retry.js';
import { compactCoordinator } from './compact.js';
import { RESUME_CONTINUE_PROMPT } from './prompts.js';
import { workflowStageBranchSuffix } from './worktree-utils.js';
import { runWithInstanceSystemWorkspace } from './workflow-system-workspace.js';
import { cancelSessionIdleWaiters } from '../session-idle-waiter.js';

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

function leanQuery(result: unknown) {
  return { lean: vi.fn().mockResolvedValue(result) } as never;
}

function makeNode(overrides: Partial<WorkflowNodeDoc> = {}): WorkflowNodeDoc {
  return {
    nodeId: 'n1',
    nodeKey: 'requirement',
    type: 'HUMAN',
    name: '需求',
    stage: '需求',
    status: 'DONE',
    dependsOn: [],
    reworkCount: 0,
    ...overrides,
  };
}

function makeInstance(nodes: WorkflowNodeDoc[]): WorkflowInstanceDoc & { save: ReturnType<typeof vi.fn> } {
  return {
    _id: oid('inst-1'),
    userId: oid('user-1'),
    controllerId: oid('ctrl-1'),
    workspaceId: oid('ws-1'),
    configuredWorkflowId: oid('cfg-1'),
    name: 'demo-instance',
    nodes,
    currentNodeNames: [],
    blackboard: new Map<string, string>(),
    blackboardTrash: new Map<string, string>(),
    blackboardUpdatedAt: new Map<string, Date>(),
    save: vi.fn().mockResolvedValue(undefined),
  };
}

function makeConfigured() {
  return {
    _id: oid('cfg-1'),
    nodes: [
      {
        nodeKey: 'requirement',
        type: 'HUMAN',
        name: '需求',
        stage: '需求',
        dependsOn: [],
        requiresWorktree: false,
        agentConfig: null,
      },
      {
        nodeKey: 'design',
        type: 'AI',
        name: '技术方案',
        stage: 'design',
        prompts: ['产出技术方案', '包含架构图'],
        dependsOn: ['requirement'],
        requiresWorktree: true,
        agentConfig: { acpServerType: 'opencode', modeId: null as string | null, modelId: null as string | null, initNewWorktree: true },
      },
      {
        nodeKey: 'impl',
        type: 'AI',
        name: '代码实现',
        stage: 'impl',
        prompts: ['实现代码'],
        dependsOn: ['design'],
        requiresWorktree: true,
        agentConfig: { acpServerType: 'opencode', modeId: null as string | null, modelId: null as string | null, initNewWorktree: true },
      },
    ],
  };
}

function lastInputMessage(): string {
  const calls = vi.mocked(sessionService.addMessage).mock.calls;
  return (calls[calls.length - 1][1] as { content: string }).content;
}

describe('WorkflowOrchestrator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
    vi.mocked(cancelInterruptionRetry).mockResolvedValue(undefined);
    vi.mocked(compactCoordinator.startCompactFlow).mockResolvedValue(true);
    vi.mocked(compactCoordinator.handleSessionIdled).mockResolvedValue(false);
    workflowEngine.clearHooks();
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue(leanQuery(makeConfigured()));
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-new' } as never);
    vi.mocked(McpServer.findOneAndUpdate).mockResolvedValue({ _id: oid('mcp-platform-1') } as never);
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount: 1 } as never);
  });

  it('O1: AI 节点 start 提示词组装 = 系统提示 + 节点提示词数组 + 全部上游产物', async () => {
    const instance = makeInstance([
      makeNode(),
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] }),
    ]);
    instance.blackboard.set('n1-需求-产物-输入', '做一个工作流功能');

    const node = instance.nodes[1];
    await workflowOrchestrator.startNodeSession(instance, node);

    const content = lastInputMessage();
    expect(content).toContain(WORKFLOW_SYSTEM_PROMPT);
    expect(content).toContain('产出技术方案');
    expect(content).toContain('包含架构图');
    expect(content).toContain('n1-需求-产物-输入');
    expect(content).toContain('做一个工作流功能');
  });

  it('O2: 无上游产物的节点提示词仅含系统提示 + 节点提示词', async () => {
    const instance = makeInstance([
      makeNode(),
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] }),
    ]);

    await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);

    const content = lastInputMessage();
    expect(content).toContain(WORKFLOW_SYSTEM_PROMPT);
    expect(content).toContain('产出技术方案');
    expect(content).not.toContain('上游产物');
  });

  it('O3a: AI 节点配置的 modeId/modelId 透传到 sessionService.create（harness 会话初始化为配置值而非默认）', async () => {
    const configured = makeConfigured();
    configured.nodes[1].agentConfig = {
      acpServerType: 'opencode',
      modeId: 'code',
      modelId: 'gpt-5',
      initNewWorktree: true,
    };
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue(leanQuery(configured));

    const instance = makeInstance([
      makeNode(),
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] }),
    ]);

    await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);

    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ modeId: 'code', modelId: 'gpt-5' }),
    );
  });

  it('O3b: agentConfig 未配置 mode/model 时不透传（保持 undefined，使用 harness 默认）', async () => {
    const configured = makeConfigured();
    configured.nodes[1].agentConfig = {
      acpServerType: 'opencode',
      modeId: null,
      modelId: null,
      initNewWorktree: true,
    };
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue(leanQuery(configured));

    const instance = makeInstance([
      makeNode(),
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] }),
    ]);

    await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);

    const call = vi.mocked(sessionService.create).mock.calls[0][1] as Record<string, unknown>;
    expect(call.modeId).toBeUndefined();
    expect(call.modelId).toBeUndefined();
  });

  it('O3: 会话打标：create 参数含 workflowInstanceId/workflowNodeId，节点回填 sessionId', async () => {
    const instance = makeInstance([
      makeNode(),
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] }),
    ]);

    const node = instance.nodes[1];
    await workflowOrchestrator.startNodeSession(instance, node);

    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ workflowInstanceId: 'inst-1', workflowNodeId: 'n2' }),
    );
    expect(node.sessionId).toBe('sess-new');
  });

  it('O3b: 节点会话自动装配平台工作流工具服务 + 管理工具集（幂等 upsert transport/source=platform）', async () => {
    const instance = makeInstance([
      makeNode(),
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] }),
    ]);

    await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);

    expect(McpServer.findOneAndUpdate).toHaveBeenCalledWith(
      { userId: 'user-1', name: 'agent-workflow-tools' },
      {
        $setOnInsert: expect.objectContaining({
          name: 'agent-workflow-tools',
          transport: 'platform',
          source: 'platform',
          enabled: true,
        }),
      },
      { upsert: true, returnDocument: 'after' },
    );
    // 管理工具集同样被装配进节点会话
    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ mcpServerIds: ['mcp-platform-1', 'mcp-admin-1'] }),
    );
  });

  it('O4: 阶段 worktree 后缀为 <instance-slug>-<id>/<stage-slug>-<hash>，同阶段节点复用', async () => {
    const instance = makeInstance([
      makeNode(),
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] }),
      makeNode({ nodeId: 'n3', nodeKey: 'impl', type: 'AI', name: '代码实现', stage: 'impl', status: 'READY', dependsOn: ['n2'] }),
    ]);
    const designSuffix = workflowStageBranchSuffix('inst-1', 'demo-instance', 'design');

    await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);
    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ enableWorktree: true, worktreeBranchSuffix: designSuffix }),
    );

    // 同阶段（design）另一节点复用同一后缀
    const sameStageNode = makeNode({
      nodeId: 'n4', nodeKey: 'design', type: 'AI', name: '方案修订', stage: 'design', status: 'READY', dependsOn: ['n1'],
    });
    await workflowOrchestrator.startNodeSession(instance, sameStageNode);
    expect(vi.mocked(sessionService.create).mock.calls[1][1]).toMatchObject({
      worktreeBranchSuffix: designSuffix,
    });
  });

  it('O4c: 中文阶段名与同名实例生成互不碰撞的分支后缀', async () => {
    const instance = makeInstance([
      makeNode(),
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: '需求', status: 'READY', dependsOn: ['n1'] }),
    ]);
    const requirementSuffix = workflowStageBranchSuffix('inst-1', 'demo-instance', '需求');
    const devSuffix = workflowStageBranchSuffix('inst-1', 'demo-instance', '开发');
    expect(requirementSuffix).not.toEqual(devSuffix);

    await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);
    expect(vi.mocked(sessionService.create).mock.calls[0][1]).toMatchObject({
      worktreeBranchSuffix: requirementSuffix,
    });

    // 同名实例（不同 ID）同阶段也不碰撞
    const other = makeInstance([
      makeNode(),
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: '需求', status: 'READY', dependsOn: ['n1'] }),
    ]);
    (other as unknown as { _id: { toString(): string } })._id = oid('inst-2');
    await workflowOrchestrator.startNodeSession(other, other.nodes[1]);
    const otherSuffix = vi.mocked(sessionService.create).mock.calls[1][1] as { worktreeBranchSuffix: string };
    expect(otherSuffix.worktreeBranchSuffix).not.toEqual(requirementSuffix);
  });

  it('O4b: requiresWorktree=false 的节点不启用 worktree', async () => {
    const configured = makeConfigured();
    configured.nodes[1].requiresWorktree = false;
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue(leanQuery(configured));

    const instance = makeInstance([
      makeNode(),
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] }),
    ]);
    await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);

    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ enableWorktree: false, worktreeBranchSuffix: undefined }),
    );
  });

  describe('T-WF-C2 节点会话复用实例 worktreeCommitter 快照', () => {
    type WithCommitter = ReturnType<typeof makeInstance> & {
      worktreeCommitterName?: string | null;
      worktreeCommitterEmail?: string | null;
      worktreeCoAuthorName?: string | null;
      worktreeCoAuthorEmail?: string | null;
    };

    function aiInstance(): WithCommitter {
      return makeInstance([
        makeNode(),
        makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] }),
      ]) as WithCommitter;
    }

    it('C2a: 实例快照非空 → session.create 显式传入 worktreeCommitter（节点级 worktree 复用）', async () => {
      const instance = aiInstance();
      instance.worktreeCommitterName = 'Deliay';
      instance.worktreeCommitterEmail = 'deliay@example.com';

      await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);

      expect(sessionService.create).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({
          worktreeCommitter: { name: 'Deliay', email: 'deliay@example.com' },
        }),
      );
    });

    it('C2a2: 快照含共同作者时一并传入节点级 worktree', async () => {
      const instance = aiInstance();
      instance.worktreeCommitterName = 'Deliay';
      instance.worktreeCommitterEmail = 'deliay@example.com';
      instance.worktreeCoAuthorName = 'zag-bot[bot]';
      instance.worktreeCoAuthorEmail = '123456+zag-bot[bot]@users.noreply.github.com';

      await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);

      expect(sessionService.create).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({
          worktreeCommitter: {
            name: 'Deliay',
            email: 'deliay@example.com',
            coAuthorName: 'zag-bot[bot]',
            coAuthorEmail: '123456+zag-bot[bot]@users.noreply.github.com',
          },
        }),
      );
    });

    it('C2b: 快照缺失/为 null → 显式传 null（不触发会话创建者实时解析）', async () => {
      const instance = aiInstance();

      await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);

      const call = vi.mocked(sessionService.create).mock.calls[0][1] as Record<string, unknown>;
      expect(call).toHaveProperty('worktreeCommitter', null);
    });
  });

  it('O8: 节点完成时先触发下游 start（新建会话）再结束本会话', async () => {
    const instance = makeInstance([
      makeNode(),
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: ['n1'], sessionId: 'sess-2' }),
      makeNode({ nodeId: 'n3', nodeKey: 'impl', type: 'AI', name: '代码实现', stage: 'impl', status: 'INITIALIZING', dependsOn: ['n2'] }),
    ]);
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);
    workflowOrchestrator.register();

    await workflowEngine.transition('inst-1', 'n2', 'complete', {});

    // 下游会话被创建
    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ workflowNodeId: 'n3' }),
    );
    // 本会话被结束，且顺序：先 create（下游）后 close（本会话）
    expect(sessionService.close).toHaveBeenCalledWith('sess-2', 'user-1', expect.objectContaining({ suppressFallback: true }));
    expect(vi.mocked(sessionService.create).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(sessionService.close).mock.invocationCallOrder[0],
    );
  });

  it('O6: 会话 ended 且节点仍 RUNNING → 进入中断自动重试排期（ENDED）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

    await workflowOrchestrator.handleSessionEnded('sess-2');

    // 管线（close→resume→等空闲→重发）由 interrupt-retry 单测覆盖；编排器只负责识别与排期
    expect(scheduleInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'n2',
      sessionId: 'sess-2',
      trigger: 'ENDED',
      executionEpoch: 0,
    });
    expect(sessionService.resume).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(instance.nodes[0].status).toBe('RUNNING');
  });

  it('O6b: 会话 ended 且节点为 REWORK → 同样进入中断自动重试排期（ENDED）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'REWORK', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

    await workflowOrchestrator.handleSessionEnded('sess-2');

    expect(scheduleInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'n2',
      sessionId: 'sess-2',
      trigger: 'ENDED',
      executionEpoch: 0,
    });
    expect(instance.nodes[0].status).toBe('REWORK');
  });

  it('O7: 兜底——会话 ended 但节点已转移（非 RUNNING）时不发送兜底提示词', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'DONE', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

    await workflowOrchestrator.handleSessionEnded('sess-2');

    expect(sessionService.resume).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('O9: 会话被移除（start/resume 失败清理）且节点仍 RUNNING → 节点升级 FAILED（SESSION_START_FAILED）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);

    await workflowOrchestrator.handleSessionRemoved('sess-2');

    // 会话已不存在，兜底 resume 无意义——节点必须可见地失败，而非静默卡死
    expect(sessionService.resume).not.toHaveBeenCalled();
    expect(instance.nodes[0].status).toBe('FAILED');
    expect(instance.nodes[0].failInfo).toMatchObject({ source: 'SESSION_START_FAILED' });
    expect(WorkflowInstance.updateOne).toHaveBeenCalled();
  });

  it('O9b: 会话被移除但节点已转移（DONE）→ 忽略', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'DONE', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

    await workflowOrchestrator.handleSessionRemoved('sess-2');

    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.save).not.toHaveBeenCalled();
  });

  it('O10: 空闲停滞（turn 结束节点未推进）→ 进入中断自动重试排期（IDLED），不直接补发', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

    await workflowOrchestrator.handleSessionIdled('sess-2');

    expect(scheduleInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'n2',
      sessionId: 'sess-2',
      trigger: 'IDLED',
      executionEpoch: 0,
    });
    // 是否 resume / 补发由重试管线决定（会话已 idle 时跳过 close 直接 resume）
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(instance.save).not.toHaveBeenCalled();
    expect(instance.nodes[0].status).toBe('RUNNING');
  });

  it('O10b: 再次空闲停滞仍交由重试排期（计数与用尽判定在 interrupt-retry 内）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2', retryCount: 9 }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

    await workflowOrchestrator.handleSessionIdled('sess-2');

    expect(scheduleInterruptionRetry).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: 'n2', sessionId: 'sess-2', trigger: 'IDLED' }),
    );
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(instance.nodes[0].status).toBe('RUNNING');
  });

  it('O10c: 空闲事件但节点已转移（DONE）→ 忽略', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'DONE', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

    await workflowOrchestrator.handleSessionIdled('sess-2');

    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(instance.save).not.toHaveBeenCalled();
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
  });

  it('N-4: 重试策略（mock transition）：re-entrant 一次后下一次尝试继续执行', async () => {
    vi.useFakeTimers();
    const transition = vi
      .spyOn(workflowEngine, 'transitionFenced')
      .mockRejectedValueOnce(new Error('KeyedMutex re-entrant lock detected for key: inst-1'))
      .mockResolvedValue({ applied: true, node: {} } as never);
    try {
      const instance = makeInstance([
        makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2' }),
      ]);
      vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

      // removed 路径仍走 transitionOrDefer（会话已删除 → FAILED）
      await workflowOrchestrator.handleSessionRemoved('sess-2');
      expect(transition).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(100);
      expect(transition).toHaveBeenCalledTimes(2);
    } finally {
      transition.mockRestore();
      vi.useRealTimers();
    }
  });

  it('N-4: 重试有上限（3 次）并输出结构化告警，不无退避热循环', async () => {
    vi.useFakeTimers();
    const transition = vi
      .spyOn(workflowEngine, 'transitionFenced')
      .mockRejectedValue(new Error('KeyedMutex re-entrant lock detected for key: inst-1'));
    testLog.reset();
    try {
      const instance = makeInstance([
        makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2' }),
      ]);
      vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

      await workflowOrchestrator.handleSessionRemoved('sess-2');
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(200);
      await vi.advanceTimersByTimeAsync(400);
      expect(transition).toHaveBeenCalledTimes(4); // 首次 + 3 次重试

      await vi.advanceTimersByTimeAsync(800);
      expect(transition).toHaveBeenCalledTimes(4);
      expect(testLog.records.some((r) => String(r.msg).includes('retry exhausted'))).toBe(true);
      // N-10(b)：超限不得静默丢链，必须创建人工介入待办
      await vi.advanceTimersByTimeAsync(0);
      expect(todoService.createWorkflowInterventionTodo).toHaveBeenCalledWith(
        expect.objectContaining({
          instanceId: 'inst-1',
          nodeId: 'n2',
          sessionId: 'sess-2',
          reason: expect.stringContaining('重试 3 次后仍失败'),
        }),
      );
    } finally {
      transition.mockRestore();
      vi.useRealTimers();
    }
  });

  it('N-10: 真实定时器 + 外层锁超过退避窗口，延迟重试等待后节点最终 FAILED', async () => {
    // 关键：不使用 fake timers（不传播 ALS）；真实 setTimeout 继承 held 视图，
    // 且外层锁持有 350ms > 100/200ms 退避窗口，覆盖 N-10 生产形态。
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);
    testLog.reset();
    // 直通 spy（不替换实现）：统计延迟重试调度次数。R1 fast-fail 形态会重排 3 次（≥3），用例转红。
    const runOutside = vi.spyOn(workflowEngine, 'runOutsideTransitionLock');

    workflowEngine.registerHooks({
      onNodeStart: undefined,
      onNodeRework: undefined,
      onNodeResume: undefined,
      onNodeDone: undefined,
      onNodeRestart: async (_instance: any, node: any) => {
        // 阶段二绑定的新会话在锁内收到 removed（re-entrant → 排入 100ms 延迟重试）
        node.sessionId = 'sess-new';
        await workflowOrchestrator.handleSessionRemoved('sess-new');
        // 模拟锁内网络调用/慢写：持有锁超过首轮退避窗口
        await new Promise((resolve) => setTimeout(resolve, 350));
      },
      onWorkflowFinished: undefined,
    });

    try {
      const outer = workflowEngine.transition('inst-1', 'n2', 'restart', {});
      // 首次重试在 100ms 触发时外层仍持锁；runDetached 必须等待而不是误抛
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(instance.nodes[0].status).toBe('RUNNING');

      await outer;
      // 等外层释放 + 延迟重试真实取锁执行 fail
      const deadline = Date.now() + 3000;
      while (instance.nodes[0].status !== 'FAILED' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      expect(instance.nodes[0].status).toBe('FAILED');
      expect(instance.nodes[0].failInfo).toMatchObject({ source: 'SESSION_START_FAILED' });
      // N-13/N-16：不只看最终状态，直接证明「等待而非误抛 + 无重排」。
      // ① findById 2 次：外层 restart 读取 + 延迟 transitionFenced 锁内读取。
      expect(vi.mocked(WorkflowInstance.findById)).toHaveBeenCalledTimes(2);
      // ② 调度次数：HEAD 恰 1 次（100ms 等待后成功）；R1 fast-fail 会重排 ≥3 次。
      expect(runOutside).toHaveBeenCalledTimes(1);
      // ③ 扫描 console.warn 全部参数（误抛文本在 call[1]），无重排/误抛。
      const warnText = testLog.records.map((r) => JSON.stringify(r)).join('\n');
      expect(warnText).not.toContain('fallback deferred retry failed');
      expect(warnText).not.toContain('still holding');
    } finally {
      runOutside.mockRestore();
      workflowEngine.registerHooks({
        onNodeStart: undefined,
        onNodeRework: undefined,
        onNodeResume: undefined,
        onNodeDone: undefined,
        onNodeRestart: undefined,
        onWorkflowFinished: undefined,
      });
    }
  });

  it('N-10(b): runDetached 异常时按退避重排，不一次性丢弃兜底链', async () => {
    vi.useFakeTimers();
    const transition = vi
      .spyOn(workflowEngine, 'transitionFenced')
      .mockRejectedValueOnce(new Error('KeyedMutex re-entrant lock detected for key: inst-1'))
      .mockResolvedValue({ applied: true, node: {} } as never);
    const runOutside = vi
      .spyOn(workflowEngine, 'runOutsideTransitionLock')
      .mockRejectedValueOnce(new Error('runDetached timed out waiting for key: inst-1'))
      .mockImplementation((_id, task) => task());
    testLog.reset();
    try {
      const instance = makeInstance([
        makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2' }),
      ]);
      vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

      await workflowOrchestrator.handleSessionRemoved('sess-2');
      expect(transition).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(100); // 第一次 runDetached 失败 → 重排
      await vi.advanceTimersByTimeAsync(200); // 第二次执行成功
      expect(transition).toHaveBeenCalledTimes(2);
      expect(testLog.records.some((r) => String(r.msg).includes('rescheduling'))).toBe(true);
    } finally {
      runOutside.mockRestore();
      transition.mockRestore();
      vi.useRealTimers();
    }
  });

  it('N-14: 超限时实例/节点不可查也输出结构化告警，不静默跳过', async () => {
    testLog.reset();
    try {
      vi.mocked(WorkflowInstance.findOne).mockResolvedValue(null as never);
      await (workflowOrchestrator as unknown as {
        notifyFallbackExhausted: (
          kind: 'removed',
          sessionId: string,
          instanceId: string,
        ) => Promise<void>;
      }).notifyFallbackExhausted('removed', 'sess-x', 'inst-x');
      expect(
        testLog.records.some(
          (r) =>
            r.event === 'fallback-todo-instance-missing' &&
            r.kind === 'removed' &&
            r.instanceId === 'inst-x' &&
            r.sessionId === 'sess-x',
        ),
      ).toBe(true);

      // 实例存在但会话节点已解绑（restart/复工置空 sessionId 的形态）
      const instance = makeInstance([
        makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [] }),
      ]);
      vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);
      await (workflowOrchestrator as unknown as {
        notifyFallbackExhausted: (
          kind: 'removed',
          sessionId: string,
          instanceId: string,
        ) => Promise<void>;
      }).notifyFallbackExhausted('removed', 'sess-x', 'inst-1');
      expect(
        testLog.records.some(
          (r) =>
            r.event === 'fallback-todo-node-missing' &&
            r.kind === 'removed' &&
            r.instanceId === 'inst-1' &&
            r.sessionId === 'sess-x',
        ),
      ).toBe(true);
    } finally {
      // assertion migrated to testLog.records
    }
  });

  it('N-5: idling 排期不写整文档（交由 interrupt-retry 字段级 CAS）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'REWORK', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

    await workflowOrchestrator.handleSessionIdled('sess-2');

    expect(scheduleInterruptionRetry).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: 'n2', sessionId: 'sess-2', trigger: 'IDLED' }),
    );
    expect(WorkflowInstance.updateOne).not.toHaveBeenCalled();
    expect(instance.save).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('O10d: 非工作流会话的空闲事件 → 忽略', async () => {
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(null as never);

    await workflowOrchestrator.handleSessionIdled('sess-normal');

    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('reworkNodeSession: resume 原会话、初始 Mode/模型随 acp:resume 带内下发、重发打回原因', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'REWORK', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(sessionService.resume).mockResolvedValue({ success: true, status: 'connecting' } as never);
    const configured = makeConfigured();
    configured.nodes[1].agentConfig = { acpServerType: 'opencode', modeId: 'code', modelId: 'gpt-5', initNewWorktree: true } as unknown as typeof configured.nodes[1]['agentConfig'];
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue(leanQuery(configured));

    await workflowOrchestrator.reworkNodeSession(instance, instance.nodes[0], { reason: '方案不完整', fromNodeId: 'n3' });

    // 初始 mode/model 随 resume 带内下发（bridge 在首条 prompt 前应用）；
    // setMode/setModel 的 idling 守卫在 resume 阶段恒丢弃，不得再依赖
    expect(sessionService.resume).toHaveBeenCalledWith('sess-2', 'user-1', { modeId: 'code', modelId: 'gpt-5' });
    expect(sessionService.setMode).not.toHaveBeenCalled();
    expect(sessionService.setModel).not.toHaveBeenCalled();
    expect(lastInputMessage()).toContain('方案不完整');
  });

  it('resumeNodeSession: 关闭下游 REJECT 节点空闲会话，并以全新会话复工', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n3', nodeKey: 'impl', type: 'AI', name: '代码实现', stage: 'impl', status: 'RUNNING', dependsOn: [], sessionId: 'sess-3' }),
    ]);
    vi.mocked(sessionService.close).mockResolvedValue(true);

    await workflowOrchestrator.resumeNodeSession(instance, instance.nodes[0]);

    // 关闭阻塞期间的空闲会话
    expect(sessionService.close).toHaveBeenCalledWith('sess-3', 'user-1', expect.objectContaining({ suppressFallback: true }));
    // 以全新会话复工（startNodeSession 创建新会话并发送提示词）
    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ workflowNodeId: 'n3' }),
    );
  });

  it('resumeNodeSession: HUMAN 节点复工不拉起会话（不调用 close/create）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n3', nodeKey: 'review', type: 'HUMAN', name: '评审', stage: '验收', status: 'RUNNING', dependsOn: [] }),
    ]);
    vi.mocked(sessionService.close).mockResolvedValue(true);

    await workflowOrchestrator.resumeNodeSession(instance, instance.nodes[0]);

    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.create).not.toHaveBeenCalled();
  });

  it('resumeNodeSession: FLAG 节点复工不拉起会话（不调用 close/create）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'f1', nodeKey: 'milestone', type: 'FLAG', name: '里程碑', stage: '验收', status: 'RUNNING', dependsOn: [] }),
    ]);
    vi.mocked(sessionService.close).mockResolvedValue(true);

    await workflowOrchestrator.resumeNodeSession(instance, instance.nodes[0]);

    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.create).not.toHaveBeenCalled();
  });

  it('resumeNodeSession: AI 节点复工仍关闭旧会话并拉起全新会话', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n3', nodeKey: 'impl', type: 'AI', name: '代码实现', stage: 'impl', status: 'RUNNING', dependsOn: [], sessionId: 'sess-3' }),
    ]);
    vi.mocked(sessionService.close).mockResolvedValue(true);

    await workflowOrchestrator.resumeNodeSession(instance, instance.nodes[0]);

    expect(sessionService.close).toHaveBeenCalledWith('sess-3', 'user-1', expect.objectContaining({ suppressFallback: true }));
    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ workflowNodeId: 'n3' }),
    );
  });

  it('restart 节点：引擎 restart 事件关闭旧会话并拉起全新会话（onNodeRestart 接 resumeNodeSession）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n3', nodeKey: 'impl', type: 'AI', name: '代码实现', stage: 'impl', status: 'FAILED', dependsOn: [], sessionId: 'sess-3', failInfo: { reason: 'r', source: 'SESSION_STUCK', at: new Date() } }),
    ]);
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);
    vi.mocked(sessionService.close).mockResolvedValue(true);
    workflowOrchestrator.register();

    await workflowEngine.transition('inst-1', 'n3', 'restart', {});

    expect(sessionService.close).toHaveBeenCalledWith('sess-3', 'user-1', expect.objectContaining({ suppressFallback: true }));
    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ workflowNodeId: 'n3' }),
    );
    expect(instance.nodes[0].status).toBe('RUNNING');
    expect(instance.nodes[0].failInfo).toBeNull();
  });

  it('N-1: restart(RUNNING + 历史重试计数) 不触发同步兜底嵌套，且恰拉起一个新会话', async () => {
    const instance = makeInstance([
      makeNode({
        nodeId: 'n3',
        nodeKey: 'impl',
        type: 'AI',
        name: '代码实现',
        stage: 'impl',
        status: 'RUNNING',
        dependsOn: [],
        sessionId: 'sess-old',
      }),
    ]);
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);
    vi.mocked(sessionService.close).mockResolvedValue(true);
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-new' } as never);
    workflowOrchestrator.register();

    await expect(
      workflowEngine.transition('inst-1', 'n3', 'restart', {}),
    ).resolves.toBeDefined();

    // 受控关闭旧会话（跳过兜底），不会在锁内嵌套 transition('fail')
    expect(sessionService.close).toHaveBeenCalledWith(
      'sess-old',
      'user-1',
      expect.objectContaining({ suppressFallback: true }),
    );
    expect(sessionService.create).toHaveBeenCalledTimes(1);
    expect(instance.nodes[0].sessionId).toBe('sess-new');
    expect(instance.nodes[0].status).toBe('RUNNING');
  });

  it('N-1: restart(RUNNING + 未重试) 不复活旧会话、不发兜底提示词', async () => {
    const instance = makeInstance([
      makeNode({
        nodeId: 'n3',
        nodeKey: 'impl',
        type: 'AI',
        name: '代码实现',
        stage: 'impl',
        status: 'RUNNING',
        dependsOn: [],
        sessionId: 'sess-old',
      }),
    ]);
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);
    vi.mocked(sessionService.close).mockResolvedValue(true);
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-new' } as never);
    workflowOrchestrator.register();

    await workflowEngine.transition('inst-1', 'n3', 'restart', {});

    // 旧会话不被 resume/兜底提示词复活（create 只发生一次：新会话）
    expect(sessionService.resume).not.toHaveBeenCalled();
    expect(sessionService.create).toHaveBeenCalledTimes(1);
    expect(instance.nodes[0].sessionId).toBe('sess-new');
  });

  it('restart 人类节点不拉起会话（类型守卫）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n3', nodeKey: 'review', type: 'HUMAN', name: '评审', stage: '验收', status: 'RUNNING', dependsOn: [] }),
    ]);
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);
    workflowOrchestrator.register();

    await workflowEngine.transition('inst-1', 'n3', 'restart', {});

    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.create).not.toHaveBeenCalled();
    expect(instance.nodes[0].status).toBe('RUNNING');
  });

  it('S1: 新实例节点（含快照字段）提示词/Agent 配置来自快照，不回查配置', async () => {
    const snapshotNode = {
      ...makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] }),
      prompts: ['快照提示词A', '快照提示词B'],
      requiresWorktree: true,
      agentConfig: { acpServerType: 'claude_code', modeId: 'plan', modelId: null, initNewWorktree: true },
    };
    const instance = makeInstance([makeNode(), snapshotNode]);

    await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);

    // 不回查配置
    expect(ConfiguredWorkflow.findById).not.toHaveBeenCalled();
    const content = lastInputMessage();
    expect(content).toContain('快照提示词A');
    expect(content).not.toContain('产出技术方案');
    expect(sessionService.create).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ acpServerType: 'claude_code', enableWorktree: true }),
    );
  });

  it('S2: 旧实例节点（无快照字段）回退 loadConfiguredNode，行为与一期一致', async () => {
    const oldNode = makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] });
    const instance = makeInstance([makeNode(), oldNode]);
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue(leanQuery(makeConfigured()));

    await workflowOrchestrator.startNodeSession(instance, instance.nodes[1]);

    expect(ConfiguredWorkflow.findById).toHaveBeenCalled();
    const content = lastInputMessage();
    expect(content).toContain('产出技术方案');
  });

  it('S3: 配置被删除后旧实例节点回查失败，错误可读', async () => {
    const oldNode = makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: ['n1'] });
    const instance = makeInstance([makeNode(), oldNode]);
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue(leanQuery(null));

    await expect(workflowOrchestrator.startNodeSession(instance, instance.nodes[1])).rejects.toThrow(
      /已配置工作流不存在/,
    );
  });
});

describe('assemblePrompt 追加提示词', () => {
  function instanceWith(additionalPrompts: unknown) {
    return {
      _id: oid('inst-1'),
      nodes: [
        { nodeId: 'n1', nodeKey: 'requirement', type: 'HUMAN', name: '需求', stage: '需求', status: 'DONE', dependsOn: [], reworkCount: 0 },
        { nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '方案', stage: '设计', status: 'READY', dependsOn: ['n1'], reworkCount: 0 },
      ],
      blackboard: new Map([['n1-需求-产物-输入', '需求内容']]),
      blackboardTrash: new Map(),
      blackboardUpdatedAt: new Map(),
      additionalPrompts,
    } as unknown as WorkflowInstanceDoc;
  }

  const node = {
    nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '方案', stage: '设计', status: 'READY', dependsOn: ['n1'], reworkCount: 0,
  } as unknown as WorkflowNodeDoc;

  it('无追加提示词时与现状一致（不含追加段）', () => {
    const text = workflowOrchestrator.assemblePrompt(instanceWith(undefined), node, ['产出方案']);
    expect(text).not.toContain('## 追加提示词');
  });

  it('按 key 升序追加，每 key 一段且位于上游产物之后', () => {
    const text = workflowOrchestrator.assemblePrompt(
      instanceWith(new Map([['github-pr-review', '评审意见'], ['github-pr', '指引']])),
      node,
      ['产出方案'],
    );
    expect(text.indexOf('## 追加提示词')).toBeGreaterThan(text.indexOf('## 上游产物'));
    expect(text.indexOf('### github-pr')).toBeLessThan(text.indexOf('### github-pr-review'));
    expect(text).toContain('### github-pr\n指引');
  });

  it('同 key 覆盖后只出现一次', () => {
    const map = new Map<string, string>();
    map.set('github-pr', '旧值');
    map.set('github-pr', '新值');
    const text = workflowOrchestrator.assemblePrompt(instanceWith(map), node, []);
    expect(text.match(/### github-pr/g)).toHaveLength(1);
    expect(text).toContain('新值');
    expect(text).not.toContain('旧值');
  });

  it('兼容 lean 普通对象', () => {
    const text = workflowOrchestrator.assemblePrompt(instanceWith({ 'github-pr': '指引' }), node, []);
    expect(text).toContain('## 追加提示词');
    expect(text).toContain('### github-pr\n指引');
  });
});

// ---------------------------------------------------------------------------
// 控制器上报的 ended 事件（意外中断）→ 自动重试排期
// ---------------------------------------------------------------------------

describe('WorkflowOrchestrator 通用状态通道 ended', () => {
  type StatusEvent = { sessionId: string; status: string; promptCompleted?: boolean; requiresAction?: boolean; error?: string; reason?: string };
  let listeners: Array<(event: StatusEvent) => void | Promise<void>>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
    vi.mocked(cancelInterruptionRetry).mockResolvedValue(undefined);
    listeners = [];
    vi.mocked(sessionService.onSessionStatus).mockImplementation(((cb: (event: StatusEvent) => void | Promise<void>) => {
      listeners.push(cb);
      return () => {
        listeners = listeners.filter((item) => item !== cb);
      };
    }) as never);
    workflowOrchestrator.register();
  });

  async function emit(event: StatusEvent): Promise<void> {
    for (const listener of [...listeners]) await listener(event);
    await new Promise((resolve) => setImmediate(resolve));
  }

  it('O11: ended（Agent 异常退出/控制器失败）→ 排期 ENDED 自动重试', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

    await emit({ sessionId: 'sess-2', status: 'ended' });

    expect(scheduleInterruptionRetry).toHaveBeenCalledTimes(1);
    expect(scheduleInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'n2',
      sessionId: 'sess-2',
      trigger: 'ENDED',
      executionEpoch: 0,
    });
  });

  it('O12: 非 ended 状态（idling/connecting）不分流到中断排期', async () => {
    await emit({ sessionId: 'sess-2', status: 'idling' });
    await emit({ sessionId: 'sess-2', status: 'connecting' });
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();
  });

  it('O13: 受控/已推进场景（节点 DONE、节点已换会话、非工作流会话）→ 不排期', async () => {
    const done = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'DONE', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(done as never);
    await emit({ sessionId: 'sess-2', status: 'ended' });
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();

    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(null as never);
    await emit({ sessionId: 'sess-normal', status: 'ended' });
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();
  });

  it('O14: 重复 ended 事件（close 回调 + stop ack 双投递）→ 均交给排期去重（CAS）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

    await emit({ sessionId: 'sess-2', status: 'ended' });
    await emit({ sessionId: 'sess-2', status: 'ended' });

    // 编排器不做状态记忆，幂等由 interrupt-retry 的 retryCount 快照 + retryPhase CAS 保证（见 T-RETRY4）
    expect(scheduleInterruptionRetry).toHaveBeenCalledTimes(2);
  });

  it('O15: 受控关闭抑制中连续两次 ended → 不排期且取消已有排期', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2', retryPhase: 'SCHEDULED' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);
    vi.mocked(sessionService.isControlledStop).mockReturnValue(true);

    await emit({ sessionId: 'sess-2', status: 'ended' });
    await emit({ sessionId: 'sess-2', status: 'ended' });

    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();
    expect(cancelInterruptionRetry).toHaveBeenCalledTimes(2);
    expect(cancelInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'n2',
      sessionId: 'sess-2',
      executionEpoch: 0,
    });
  });

  it('O16: ended 事件 reason=resource_scope_release → 双保险抑制排期', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2', retryPhase: 'RECONNECTING' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);

    await emit({ sessionId: 'sess-2', status: 'ended', reason: 'resource_scope_release' });

    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();
    expect(cancelInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'n2',
      sessionId: 'sess-2',
      executionEpoch: 0,
    });
  });

  it('O17: running 与裸 idling 路由压缩协调器；promptCompleted idling 不路由；ended 触发压缩流程清理', async () => {
    await emit({ sessionId: 'sess-2', status: 'running' });
    expect(compactCoordinator.onSessionStatusEvent).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess-2', status: 'running' }),
    );
    vi.mocked(compactCoordinator.onSessionStatusEvent).mockClear();

    await emit({ sessionId: 'sess-2', status: 'running', requiresAction: true });
    expect(compactCoordinator.onSessionStatusEvent).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess-2', status: 'running', requiresAction: true }),
    );
    vi.mocked(compactCoordinator.onSessionStatusEvent).mockClear();

    await emit({ sessionId: 'sess-2', status: 'idling', promptCompleted: false });
    expect(compactCoordinator.onSessionStatusEvent).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess-2', status: 'idling', promptCompleted: false }),
    );
    vi.mocked(compactCoordinator.onSessionStatusEvent).mockClear();

    await emit({ sessionId: 'sess-2', status: 'idling', promptCompleted: true });
    expect(compactCoordinator.onSessionStatusEvent).not.toHaveBeenCalled();

    // 非受控 ended → onSessionEnded 清理
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(null as never);
    await emit({ sessionId: 'sess-2', status: 'ended' });
    expect(compactCoordinator.onSessionEnded).toHaveBeenCalledWith('sess-2');

    // 受控 ended → onControlledStop 清理
    vi.mocked(sessionService.isControlledStop).mockReturnValue(true);
    await emit({ sessionId: 'sess-2', status: 'ended' });
    expect(compactCoordinator.onControlledStop).toHaveBeenCalledWith('sess-2');
  });

  it('O18: 压缩状态处理异常日志带 workflowInstanceId 且无 instanceId 变体', async () => {
    testLog.reset();
    vi.mocked(compactCoordinator.onSessionStatusEvent).mockImplementationOnce(() => {
      throw new Error('status handle boom');
    });
    await emit({ sessionId: 'sess-2', status: 'running' });
    const record = testLog.records.find((r) => r.event === 'compact-session-status-handle-failed');
    expect(record).toEqual(
      expect.objectContaining({
        level: 'warn',
        workflowInstanceId: 'inst-1',
        sessionId: 'sess-2',
        status: 'running',
        err: expect.objectContaining({ message: 'status handle boom' }),
      }),
    );
    expect(record).not.toHaveProperty('instanceId');
  });
});

// ---- 工作流打回/返工会话行为优化（#525）：四象限分流 ----

describe('WorkflowOrchestrator 会话行为分流（T-ORC）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
    vi.mocked(compactCoordinator.startCompactFlow).mockResolvedValue(true);
    vi.mocked(compactCoordinator.handleSessionIdled).mockResolvedValue(false);
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue(leanQuery(makeConfigured()));
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-new' } as never);
    vi.mocked(sessionService.close).mockResolvedValue(true);
    vi.mocked(sessionService.resume).mockResolvedValue({ success: true, status: 'connecting' } as never);
    vi.mocked(McpServer.findOneAndUpdate).mockResolvedValue({ _id: oid('mcp-platform-1') } as never);
    vi.mocked(WorkflowInstance.updateOne).mockResolvedValue({ modifiedCount: 1 } as never);
  });

  function configuredWith(overrides: Record<string, unknown>, nodeKey = 'design') {
    const configured = makeConfigured();
    const target = configured.nodes.find((node) => node.nodeKey === nodeKey);
    if (!target) throw new Error(`test fixture missing nodeKey: ${nodeKey}`);
    Object.assign(target as Record<string, unknown>, overrides);
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue(leanQuery(configured));
    return configured;
  }

  function reworkNode(sessionId?: string) {
    return makeNode({
      nodeId: 'n2',
      nodeKey: 'design',
      type: 'AI',
      name: '技术方案',
      stage: 'design',
      status: 'REWORK',
      dependsOn: [],
      ...(sessionId ? { sessionId } : {}),
    });
  }

  function runningAiNode(sessionId?: string) {
    return makeNode({
      nodeId: 'n3',
      nodeKey: 'impl',
      type: 'AI',
      name: '代码实现',
      stage: 'impl',
      status: 'RUNNING',
      dependsOn: [],
      ...(sessionId ? { sessionId } : {}),
    });
  }

  it('T-ORC0: HUMAN/FLAG 节点进入 REWORK 不拉起会话（不 resume/create/close）', async () => {
    for (const type of ['HUMAN', 'FLAG'] as const) {
      vi.clearAllMocks();
      const instance = makeInstance([
        makeNode({ nodeId: 'n1', nodeKey: 'input', type, name: '需求', stage: '需求', status: 'REWORK', dependsOn: [] }),
      ]);
      await workflowOrchestrator.reworkNodeSession(instance, instance.nodes[0], { reason: 'x', fromNodeId: 'n2' });
      expect(sessionService.resume).not.toHaveBeenCalled();
      expect(sessionService.create).not.toHaveBeenCalled();
      expect(sessionService.close).not.toHaveBeenCalled();
      expect(sessionService.addMessage).not.toHaveBeenCalled();
    }
  });

  it('T-ORC1: 返工-原始会话-不压缩（默认）：resume + 返工指引逐字不变（零回归锚点）', async () => {
    const instance = makeInstance([reworkNode('sess-2')]);

    await workflowOrchestrator.reworkNodeSession(instance, instance.nodes[0], {
      reason: '方案不完整',
      fromNodeId: 'n3',
    });

    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.create).not.toHaveBeenCalled();
    expect(sessionService.resume).toHaveBeenCalledWith('sess-2', 'user-1', undefined);
    expect(compactCoordinator.startCompactFlow).not.toHaveBeenCalled();
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    expect(lastInputMessage()).toBe(
      '你的工作流节点产出被下游节点打回，需要返工。打回原因：方案不完整。\n' +
        '请根据打回原因修订产出，通过工作流工具重新写入产物后调用 completeCurrentRework 完成返工。\n' +
        '若返工中发现问题根源在更上游（本节点无法独立修正），可调用 rejectCurrentNode 将本节点打回并触发上游返工。',
    );
  });

  it('T-ORC2: 返工-新会话：close + 新会话，首条消息单条发送且含返工说明段与 completeCurrentRework', async () => {
    configuredWith({ reworkSessionBehavior: 'NEW_SESSION' });
    const instance = makeInstance([reworkNode('sess-2')]);

    await workflowOrchestrator.reworkNodeSession(instance, instance.nodes[0], {
      reason: '产物缺失',
      fromNodeId: 'n3',
    });

    expect(sessionService.close).toHaveBeenCalledWith('sess-2', 'user-1', {
      suppressFallback: true,
      reason: 'workflow_node_rework',
      fence: {
        mode: 'retire',
        instanceId: 'inst-1',
        nodeId: 'n2',
        oldSessionId: 'sess-2',
        expectedEpoch: 0,
      },
    });
    expect(sessionService.resume).not.toHaveBeenCalled();
    expect(sessionService.create).toHaveBeenCalledTimes(1);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    const content = lastInputMessage();
    expect(content).toContain(WORKFLOW_SYSTEM_PROMPT);
    expect(content).toContain('产出技术方案');
    expect(content).toContain('## 返工说明');
    expect(content).toContain('产物缺失');
    expect(content).toContain('completeCurrentRework');
    expect(content).not.toContain('completeCurrentNode');
    expect(instance.nodes[0].sessionId).toBe('sess-new');
  });

  it('T-ORC3: 返工-原始会话+压缩：resume → 登记压缩流程；不立即盲发返工指引（后续由协调器两阶段下发）', async () => {
    configuredWith({ reworkCompactOriginalContext: true });
    const instance = makeInstance([reworkNode('sess-2')]);
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(instance) as never);

    await workflowOrchestrator.reworkNodeSession(instance, instance.nodes[0], {
      reason: '返工',
      fromNodeId: 'n3',
    });

    expect(compactCoordinator.startCompactFlow).toHaveBeenCalledWith({
      sessionId: 'sess-2',
      workflowInstanceId: 'inst-1',
      nodeId: 'n2',
      kind: 'rework',
      acpServerType: 'opencode',
      followUp: { content: expect.stringContaining('completeCurrentRework') },
    });
    const startCall = vi.mocked(compactCoordinator.startCompactFlow).mock.calls[0][0];
    expect(startCall.followUp.content).toContain('打回原因：返工');
    expect(vi.mocked(sessionService.resume).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(compactCoordinator.startCompactFlow).mock.invocationCallOrder[0],
    );
    // 两阶段下发：编排层不立即写入返工提示词
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-ORC3b: 压缩流程登记失败 → 降级直发返工指引并 warn（workflowInstanceId 字段）', async () => {
    configuredWith({ reworkCompactOriginalContext: true });
    const instance = makeInstance([reworkNode('sess-2')]);
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(instance) as never);
    vi.mocked(compactCoordinator.startCompactFlow).mockResolvedValueOnce(false);
    testLog.reset();

    await workflowOrchestrator.reworkNodeSession(instance, instance.nodes[0], {
      reason: '返工',
      fromNodeId: 'n3',
    });

    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    expect(lastInputMessage()).toContain('completeCurrentRework');
    expect(testLog.records).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        event: 'rework-compact-degraded',
        workflowInstanceId: 'inst-1',
        nodeId: 'n2',
        sessionId: 'sess-2',
      }),
    );
  });

  it('T-ORC4: 返工-原始会话但 sessionId 缺失 → 降级新会话路径（含返工说明段）', async () => {
    const instance = makeInstance([reworkNode()]);

    await workflowOrchestrator.reworkNodeSession(instance, instance.nodes[0], {
      reason: '上游未完成',
      fromNodeId: 'n3',
    });

    expect(sessionService.resume).not.toHaveBeenCalled();
    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.create).toHaveBeenCalledTimes(1);
    expect(lastInputMessage()).toContain('## 返工说明');
    expect(lastInputMessage()).toContain('completeCurrentRework');
  });

  it('T-ORC4b: 返工-原始会话 resume 失败 → warn 降级新会话路径', async () => {
    const instance = makeInstance([reworkNode('sess-2')]);
    vi.mocked(sessionService.resume).mockRejectedValueOnce(new Error('session gone'));

    await workflowOrchestrator.reworkNodeSession(instance, instance.nodes[0], {
      reason: '返工',
      fromNodeId: 'n3',
    });

    expect(sessionService.close).toHaveBeenCalledWith('sess-2', 'user-1', {
      suppressFallback: true,
      reason: 'workflow_node_rework',
      fence: {
        mode: 'retire',
        instanceId: 'inst-1',
        nodeId: 'n2',
        oldSessionId: 'sess-2',
        expectedEpoch: 0,
      },
    });
    expect(sessionService.create).toHaveBeenCalledTimes(1);
    expect(lastInputMessage()).toContain('## 返工说明');
    expect(vi.mocked(sessionService.create).mock.calls[0][1]).toEqual(
      expect.objectContaining({ workflowNodeId: 'n2' }),
    );
  });

  it('T-ORC5: 复工-新会话（默认）：close + 新会话（零回归锚点）；HUMAN/FLAG 直接返回', async () => {
    const instance = makeInstance([runningAiNode('sess-3')]);
    await workflowOrchestrator.resumeNodeSession(instance, instance.nodes[0]);
    expect(sessionService.close).toHaveBeenCalledWith('sess-3', 'user-1', {
      suppressFallback: true,
      reason: 'workflow_node_resume',
      fence: {
        mode: 'retire',
        instanceId: 'inst-1',
        nodeId: 'n3',
        oldSessionId: 'sess-3',
        expectedEpoch: 0,
      },
    });
    expect(sessionService.create).toHaveBeenCalledTimes(1);
    expect(sessionService.resume).not.toHaveBeenCalled();

    vi.clearAllMocks();
    const human = makeInstance([
      makeNode({ nodeId: 'h1', nodeKey: 'review', type: 'HUMAN', name: '评审', stage: '验收', status: 'RUNNING', dependsOn: [] }),
    ]);
    await workflowOrchestrator.resumeNodeSession(human, human.nodes[0]);
    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.create).not.toHaveBeenCalled();
  });

  it('T-ORC6: 复工-原始会话：不 close、不新建；resume + 继续提示词', async () => {
    configuredWith({ resumeSessionBehavior: 'ORIGINAL_SESSION' }, 'impl');
    const instance = makeInstance([runningAiNode('sess-3')]);

    await workflowOrchestrator.resumeNodeSession(instance, instance.nodes[0]);

    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.create).not.toHaveBeenCalled();
    expect(sessionService.resume).toHaveBeenCalledWith('sess-3', 'user-1', undefined);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    expect(lastInputMessage()).toBe(RESUME_CONTINUE_PROMPT);
    expect(lastInputMessage()).toContain('重新获取上游产物');
    expect(lastInputMessage()).toContain('completeCurrentNode');
  });

  it('T-ORC6b: 复工-原始会话但会话仍存活（resume 返回 Session is not ended）→ 不 close、直接发继续提示词', async () => {
    configuredWith({ resumeSessionBehavior: 'ORIGINAL_SESSION' }, 'impl');
    const instance = makeInstance([runningAiNode('sess-3')]);
    vi.mocked(sessionService.resume).mockResolvedValueOnce({
      success: false,
      status: 'idling',
      error: 'Session is not ended',
    } as never);

    await workflowOrchestrator.resumeNodeSession(instance, instance.nodes[0]);

    expect(sessionService.close).not.toHaveBeenCalled();
    expect(sessionService.create).not.toHaveBeenCalled();
    expect(lastInputMessage()).toBe(RESUME_CONTINUE_PROMPT);
  });

  it('T-ORC6c: 复工-原始会话但会话不可恢复（resume 返回会话不存在）→ 降级新会话链', async () => {
    configuredWith({ resumeSessionBehavior: 'ORIGINAL_SESSION' }, 'impl');
    const instance = makeInstance([runningAiNode('sess-3')]);
    vi.mocked(sessionService.resume).mockResolvedValueOnce({
      success: false,
      status: 'ended',
      error: 'Session not found',
    } as never);

    await workflowOrchestrator.resumeNodeSession(instance, instance.nodes[0]);

    expect(sessionService.close).toHaveBeenCalledWith('sess-3', 'user-1', {
      suppressFallback: true,
      reason: 'workflow_node_resume',
      fence: {
        mode: 'retire',
        instanceId: 'inst-1',
        nodeId: 'n3',
        oldSessionId: 'sess-3',
        expectedEpoch: 0,
      },
    });
    expect(sessionService.create).toHaveBeenCalledTimes(1);
  });

  it('T-ORC7: 复工-原始会话+压缩：resume → 登记压缩流程；resume 失败降级新会话链', async () => {
    configuredWith({ resumeSessionBehavior: 'ORIGINAL_SESSION', resumeCompactOriginalContext: true }, 'impl');
    const instance = makeInstance([runningAiNode('sess-3')]);
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(instance) as never);

    await workflowOrchestrator.resumeNodeSession(instance, instance.nodes[0]);

    expect(compactCoordinator.startCompactFlow).toHaveBeenCalledWith({
      sessionId: 'sess-3',
      workflowInstanceId: 'inst-1',
      nodeId: 'n3',
      kind: 'resume',
      acpServerType: 'opencode',
      followUp: { content: RESUME_CONTINUE_PROMPT },
    });
    expect(vi.mocked(sessionService.resume).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(compactCoordinator.startCompactFlow).mock.invocationCallOrder[0],
    );
    expect(sessionService.addMessage).not.toHaveBeenCalled();

    vi.clearAllMocks();
    configuredWith({ resumeSessionBehavior: 'ORIGINAL_SESSION' }, 'impl');
    vi.mocked(sessionService.resume).mockRejectedValueOnce(new Error('gone'));
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-new' } as never);
    const fallbackInstance = makeInstance([runningAiNode('sess-3')]);
    await workflowOrchestrator.resumeNodeSession(fallbackInstance, fallbackInstance.nodes[0]);
    expect(sessionService.close).toHaveBeenCalledWith('sess-3', 'user-1', {
      suppressFallback: true,
      reason: 'workflow_node_resume',
      fence: {
        mode: 'retire',
        instanceId: 'inst-1',
        nodeId: 'n3',
        oldSessionId: 'sess-3',
        expectedEpoch: 0,
      },
    });
    expect(sessionService.create).toHaveBeenCalledTimes(1);
  });

  it('T-ORC-CLEAN: endNodeSession/restartNodeSession/retireNodeRestartSession/handleSessionRemoved 清理压缩流程', async () => {
    const instance = makeInstance([runningAiNode('sess-3')]);
    vi.mocked(sessionService.close).mockResolvedValue(true);
    await workflowOrchestrator.endNodeSession(instance, instance.nodes[0]);
    expect(compactCoordinator.cancelFlowBySession).toHaveBeenCalledWith('sess-3', 'node_done');

    vi.clearAllMocks();
    vi.mocked(sessionService.close).mockResolvedValue(true);
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-new' } as never);
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue(leanQuery(makeConfigured()));
    const restartInstance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'impl', type: 'AI', name: '代码实现', stage: 'impl', status: 'FAILED', dependsOn: [], sessionId: 'sess-current' }),
    ]);
    await workflowOrchestrator.restartNodeSession(restartInstance, restartInstance.nodes[0], {
      retiredSessionId: 'sess-old',
      newExecutionEpoch: 2,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
    });
    expect(compactCoordinator.cancelFlowBySession).toHaveBeenCalledWith('sess-old', 'node_restart');
    expect(compactCoordinator.cancelFlowBySession).toHaveBeenCalledWith('sess-current', 'node_restart');

    vi.clearAllMocks();
    vi.mocked(sessionService.close).mockResolvedValue(true);
    const retireInstance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'impl', type: 'AI', name: '代码实现', stage: 'impl', status: 'FAILED', dependsOn: [], sessionId: 'sess-current' }),
    ]);
    await workflowOrchestrator.retireNodeRestartSession(retireInstance, retireInstance.nodes[0], {
      retiredSessionId: 'sess-old',
      newExecutionEpoch: 2,
    });
    expect(compactCoordinator.cancelFlowBySession).toHaveBeenCalledWith('sess-old', 'node_restart');
    expect(compactCoordinator.cancelFlowBySession).toHaveBeenCalledWith('sess-current', 'node_restart');

    vi.clearAllMocks();
    const removeInstance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(removeInstance as never);
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(removeInstance as never);
    await workflowOrchestrator.handleSessionRemoved('sess-2');
    expect(compactCoordinator.onSessionRemoved).toHaveBeenCalledWith('sess-2');
  });

  it('T-ORC-CLEAN-LOG: 压缩清理异常日志统一带 workflowInstanceId 且无 instanceId 变体', async () => {
    testLog.reset();
    vi.mocked(compactCoordinator.cancelFlowBySession).mockImplementationOnce(() => {
      throw new Error('cleanup boom');
    });
    const instance = makeInstance([runningAiNode('sess-3')]);
    vi.mocked(sessionService.close).mockResolvedValue(true);
    await workflowOrchestrator.endNodeSession(instance, instance.nodes[0]);
    const record = testLog.records.find((r) => r.event === 'compact-node-done-cleanup-failed');
    expect(record).toEqual(
      expect.objectContaining({
        level: 'warn',
        workflowInstanceId: 'inst-1',
        nodeId: 'n3',
        sessionId: 'sess-3',
        err: expect.objectContaining({ message: 'cleanup boom' }),
      }),
    );
    expect(record).not.toHaveProperty('instanceId');
  });

  it('T-ORC8: 复工开启压缩仅登记流程（不立即直发继续提示词）；登记失败才降级直发 + warn', async () => {
    configuredWith({ resumeSessionBehavior: 'ORIGINAL_SESSION', resumeCompactOriginalContext: true }, 'impl');
    const instance = makeInstance([runningAiNode('sess-3')]);

    await workflowOrchestrator.resumeNodeSession(instance, instance.nodes[0]);

    expect(compactCoordinator.startCompactFlow).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sess-3',
        nodeId: 'n3',
        kind: 'resume',
        followUp: { content: RESUME_CONTINUE_PROMPT },
      }),
    );
    expect(sessionService.addMessage).not.toHaveBeenCalled();

    vi.clearAllMocks();
    vi.mocked(compactCoordinator.startCompactFlow).mockResolvedValueOnce(false);
    const degradedInstance = makeInstance([runningAiNode('sess-3')]);
    testLog.reset();
    await workflowOrchestrator.resumeNodeSession(degradedInstance, degradedInstance.nodes[0]);

    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    expect(lastInputMessage()).toBe(RESUME_CONTINUE_PROMPT);
    expect(testLog.records).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        event: 'resume-compact-degraded',
        workflowInstanceId: 'inst-1',
        nodeId: 'n3',
        sessionId: 'sess-3',
      }),
    );
  });

  it('T-CPCT3: handleSessionIdled 先路由压缩协调器；返回 true 直接返回不排期，返回 false 继续既有节点守卫与 IDLED 重试', async () => {
    const instance = makeInstance([runningAiNode('sess-3')]);
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(instance) as never);

    vi.mocked(compactCoordinator.handleSessionIdled).mockResolvedValueOnce(true);
    await workflowOrchestrator.handleSessionIdled('sess-3');
    expect(compactCoordinator.handleSessionIdled).toHaveBeenCalledWith('sess-3');
    expect(WorkflowInstance.findOne).not.toHaveBeenCalled();
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();

    vi.mocked(compactCoordinator.handleSessionIdled).mockResolvedValueOnce(false);
    await workflowOrchestrator.handleSessionIdled('sess-3');
    expect(vi.mocked(compactCoordinator.handleSessionIdled).mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(WorkflowInstance.findOne).mock.invocationCallOrder[0],
    );
    expect(scheduleInterruptionRetry).toHaveBeenCalledTimes(1);
    expect(scheduleInterruptionRetry).toHaveBeenCalledWith(
      expect.objectContaining({ nodeId: 'n3', sessionId: 'sess-3', trigger: 'IDLED' }),
    );
  });
});

describe('WorkflowOrchestrator.closeOrphanedSessions（转移失败清理孤儿会话）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionService.close).mockResolvedValue(true);
  });

  it('逐个 best-effort 关闭；单个失败只告警不影响其余', async () => {
    vi.mocked(sessionService.close)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(true);
    const instance = makeInstance([]);

    const orchestrator = workflowOrchestrator as unknown as {
      closeOrphanedSessions(instance: WorkflowInstanceDoc, sessionIds: string[]): Promise<void>;
    };
    await orchestrator.closeOrphanedSessions(instance, ['sess-a', 'sess-b']);

    expect(sessionService.close).toHaveBeenNthCalledWith(1, 'sess-a', 'user-1', {
      suppressFallback: true,
      reason: 'workflow_transition_rolled_back',
    });
    expect(sessionService.close).toHaveBeenNthCalledWith(2, 'sess-b', 'user-1', {
      suppressFallback: true,
      reason: 'workflow_transition_rolled_back',
    });
  });
});


describe('WorkflowOrchestrator 执行围栏、上下文与重启 hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionService.isControlledStop).mockReturnValue(false);
    vi.mocked(cancelInterruptionRetry).mockResolvedValue(undefined);
    workflowEngine.clearHooks();
    vi.mocked(ConfiguredWorkflow.findById).mockReturnValue(leanQuery(makeConfigured()));
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-new' } as never);
    vi.mocked(sessionService.addMessage).mockResolvedValue({} as never);
    vi.mocked(McpServer.findOneAndUpdate).mockResolvedValue({ _id: oid('mcp-platform-1') } as never);
  });

  it('T-ORC-EF1: 旧会话迟到 ended/idled/removed（节点已换绑/解绑）→ 零排期零 fail 零待办', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-new', executionEpoch: 5 }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);
    const fenceSpy = vi.spyOn(workflowEngine, 'transitionFenced').mockResolvedValue({ applied: true, node: instance.nodes[0] } as never);
    try {
      await workflowOrchestrator.handleSessionEnded('sess-old');
      await workflowOrchestrator.handleSessionIdled('sess-old');
      await workflowOrchestrator.handleSessionRemoved('sess-old');
      expect(scheduleInterruptionRetry).not.toHaveBeenCalled();
      expect(fenceSpy).not.toHaveBeenCalled();
      expect(todoService.createWorkflowInterventionTodo).not.toHaveBeenCalled();
    } finally {
      fenceSpy.mockRestore();
    }
  });

  it('T-ORC-EF2: handleSessionRemoved 走 transitionFenced 携带 expectedEpoch/expectedSessionId；失配 applied:false 不抛不建待办', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2', executionEpoch: 4 }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);
    const fenceSpy = vi.spyOn(workflowEngine, 'transitionFenced').mockResolvedValue({ applied: false, reason: 'session_changed' } as never);
    try {
      await workflowOrchestrator.handleSessionRemoved('sess-2');
      expect(fenceSpy).toHaveBeenCalledWith(
        'inst-1',
        'n2',
        'fail',
        expect.objectContaining({
          expectedEpoch: 4,
          expectedSessionId: 'sess-2',
          source: 'SESSION_START_FAILED',
        }),
      );
      expect(todoService.createWorkflowInterventionTodo).not.toHaveBeenCalled();
    } finally {
      fenceSpy.mockRestore();
    }
  });

  it('T-ORC-EF3: 受控 ended 取消排期带正确 executionEpoch 并取消旧会话等待器（系统工作区还原内）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2', executionEpoch: 4, retryPhase: 'SCHEDULED' }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);
    vi.mocked(sessionService.isControlledStop).mockReturnValue(true);
    await workflowOrchestrator.handleSessionEnded('sess-2');
    expect(runWithInstanceSystemWorkspace).toHaveBeenCalledWith('inst-1', expect.any(Function));
    expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: 'sess-2' });
    expect(cancelInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'n2',
      sessionId: 'sess-2',
      executionEpoch: 4,
    });
  });

  it('T-ORC-EF4a: 受控 ended 到达时节点非活动重试（REJECT 或 retryPhase 已清）→ 仅清理等待器、不调用 cancelInterruptionRetry 零写推进 epoch', async () => {
    for (const nodeOverrides of [
      { status: 'REJECT', retryPhase: 'SCHEDULED' },
      { status: 'RUNNING', retryPhase: null },
    ]) {
      vi.clearAllMocks();
      const instance = makeInstance([
        makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', dependsOn: [], sessionId: 'sess-2', executionEpoch: 4, ...(nodeOverrides as any) }),
      ]);
      vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);
      vi.mocked(sessionService.isControlledStop).mockReturnValue(true);
      await workflowOrchestrator.handleSessionEnded('sess-2');
      expect(cancelSessionIdleWaiters).toHaveBeenCalledWith({ sessionId: 'sess-2' });
      expect(cancelInterruptionRetry).not.toHaveBeenCalled();
    }
  });

  it('T-ORC-EF4: restartNodeSession 读取 payload.retiredSessionId/newExecutionEpoch 关闭旧会话（不依赖已清 node.sessionId），失败仅 warn 仍启动新会话', async () => {
    testLog.reset();
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'FAILED', dependsOn: [] }),
    ]);
    vi.mocked(sessionService.close).mockRejectedValueOnce(new Error('close failed'));
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-new' } as never);
    vi.mocked(sessionService.addMessage).mockResolvedValue({} as never);

    await workflowOrchestrator.restartNodeSession(instance, instance.nodes[0], {
      retiredSessionId: 'sess-old',
      newExecutionEpoch: 3,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
    });

    expect(sessionService.close).toHaveBeenCalledWith(
      'sess-old',
      'user-1',
      expect.objectContaining({
        suppressFallback: true,
        reason: 'workflow_node_restart',
        fence: expect.objectContaining({
          mode: 'retire',
          oldSessionId: 'sess-old',
          expectedEpoch: 3,
          nodeId: 'n2',
          instanceId: 'inst-1',
        }),
      }),
    );
    expect(testLog.records.some((r) => r.event === 'restart-old-session-close-failed')).toBe(true);
    expect(sessionService.create).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sessionService.addMessage).mock.calls[0][3]).toEqual({ trustedWorkflowHook: true });
    expect(instance.nodes[0].sessionId).toBe('sess-new');
  });

  it('T-ORC-EF5: retireNodeRestartSession 仅关闭旧会话不建新会话；失败仅 warn', async () => {
    testLog.reset();
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'QUEUED', dependsOn: [] }),
    ]);
    vi.mocked(sessionService.close).mockRejectedValueOnce(new Error('close failed'));
    await workflowOrchestrator.retireNodeRestartSession(instance, instance.nodes[0], {
      retiredSessionId: 'sess-old',
      newExecutionEpoch: 5,
    });
    expect(sessionService.close).toHaveBeenCalledWith(
      'sess-old',
      'user-1',
      expect.objectContaining({
        fence: expect.objectContaining({ mode: 'retire', oldSessionId: 'sess-old', expectedEpoch: 5 }),
      }),
    );
    expect(sessionService.create).not.toHaveBeenCalled();
    expect(testLog.records.some((r) => r.event === 'restart-old-session-close-failed')).toBe(true);
  });

  it('T-ORC-EF6: startNodeSession 首条 addMessage 传 trustedWorkflowHook', async () => {
    const startInstance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'READY', dependsOn: [] }),
    ]);
    vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-new' } as never);
    vi.mocked(sessionService.addMessage).mockResolvedValue({} as never);
    await workflowOrchestrator.startNodeSession(startInstance, startInstance.nodes[0]);
    expect(vi.mocked(sessionService.addMessage).mock.calls[0][3]).toEqual({ trustedWorkflowHook: true });
  });
  it('T-ORC-EF7: 延迟重试期间 epoch 变化（手动重启已接管）→ 锁内 transitionFenced 返回 applied:false 零副作用不建待办', async () => {
    vi.useFakeTimers();
    const instance = makeInstance([
      makeNode({ nodeId: 'n2', nodeKey: 'design', type: 'AI', name: '技术方案', stage: 'design', status: 'RUNNING', dependsOn: [], sessionId: 'sess-2', executionEpoch: 4 }),
    ]);
    vi.mocked(WorkflowInstance.findOne).mockResolvedValue(instance as never);
    const fenceSpy = vi
      .spyOn(workflowEngine, 'transitionFenced')
      .mockRejectedValueOnce(new Error('KeyedMutex re-entrant lock detected for key: inst-1'))
      .mockResolvedValueOnce({ applied: false, reason: 'epoch_mismatch' } as never);
    testLog.reset();
    try {
      await workflowOrchestrator.handleSessionRemoved('sess-2');
      expect(fenceSpy).toHaveBeenCalledTimes(1);
      expect(fenceSpy).toHaveBeenCalledWith(
        'inst-1',
        'n2',
        'fail',
        expect.objectContaining({ expectedEpoch: 4, expectedSessionId: 'sess-2' }),
      );
      expect(todoService.createWorkflowInterventionTodo).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(() => {
        expect(fenceSpy).toHaveBeenCalledTimes(2);
      });
      // 延迟重试保留原 expectedEpoch/expectedSessionId；失配 applied:false 不重试不建待办
      expect(fenceSpy.mock.calls[1][3]).toEqual(
        expect.objectContaining({ expectedEpoch: 4, expectedSessionId: 'sess-2' }),
      );
      await vi.advanceTimersByTimeAsync(1000);
      expect(fenceSpy).toHaveBeenCalledTimes(2);
      expect(todoService.createWorkflowInterventionTodo).not.toHaveBeenCalled();
      expect(instance.nodes[0].status).toBe('RUNNING');
    } finally {
      fenceSpy.mockRestore();
      vi.useRealTimers();
    }
  });

});
