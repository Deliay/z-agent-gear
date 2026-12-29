import { beforeEach, describe, expect, it, vi } from 'vitest';

const configuredFindOne = vi.fn();
const controllerFindOne = vi.fn();
const directoryFindOne = vi.fn();
const instantiateMock = vi.fn();
const completeHumanNodeMock = vi.fn();

vi.mock('../../../models/configured-workflow.js', () => ({
  ConfiguredWorkflow: { findOne: (...args: unknown[]) => configuredFindOne(...args) },
}));
vi.mock('../../../models/controller.js', () => ({
  Controller: { findOne: (...args: unknown[]) => { const q = controllerFindOne(...args); return q; } },
}));
vi.mock('../../../models/working-directory.js', () => ({
  WorkingDirectory: { findOne: (...args: unknown[]) => directoryFindOne(...args) },
}));
vi.mock('../../workflow/instance.js', () => ({
  workflowInstanceService: {
    instantiate: (...args: unknown[]) => instantiateMock(...args),
    completeHumanNode: (...args: unknown[]) => completeHumanNodeMock(...args),
  },
}));

const { WorkflowTargetDispatcher } = await import('./workflow-dispatcher.js');
const dispatcher = new WorkflowTargetDispatcher();

function chain(value: unknown) {
  return {
    select: () => ({ lean: async () => value }),
    lean: async () => value,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'u1',
    tenantId: 't1',
    workspaceId: 'w1',
    trigger: {
      id: 'trig1',
      tenantId: 't1',
      workspaceId: 'w1',
      name: '自动修复',
      kind: 'WEBHOOK' as const,
      targetKind: 'WORKFLOW' as const,
      targetConfig: {
        workflow: {
          configuredWorkflowId: 'wf1',
          workingDirectoryId: 'dir1',
          configuredWorkflowName: null,
          workingDirectoryName: null,
          instanceNameTemplate: '修复-{{payload.id}}',
          createWorkflowWorktree: false,
          autoCompleteFirstHumanNode: true,
        },
        session: null,
        workgroup: null,
        bot: null,
      },
      createdByUserId: 'u1',
    },
    source: 'WEBHOOK' as const,
    sourceSummary: 'Webhook push',
    renderedPrompt: '请处理登录故障',
    renderTemplate: async (template: string | null | undefined) =>
      template ? template.replace('{{payload.id}}', '7') : '',
    ...overrides,
  };
}

describe('WorkflowTargetDispatcher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configuredFindOne.mockReturnValue(
      chain({
        controllerId: 'controller1',
        nodes: [
          {
            nodeKey: 'input',
            type: 'HUMAN',
            name: '输入',
            stage: '默认',
            dependsOn: [],
            requiresWorktree: false,
            linkUpstreamPullRequest: false,
          },
          {
            nodeKey: 'run',
            type: 'AI',
            name: '执行',
            stage: '默认',
            dependsOn: ['input'],
            requiresWorktree: false,
            linkUpstreamPullRequest: false,
            reworkSessionBehavior: 'ORIGINAL_SESSION',
            reworkCompactOriginalContext: true,
            resumeSessionBehavior: 'NEW_SESSION',
            resumeCompactOriginalContext: false,
            agentConfig: { acpServerType: 'opencode', initNewWorktree: false },
          },
        ],
      }),
    );
    controllerFindOne.mockReturnValue(chain({ status: 'online' }));
    directoryFindOne.mockReturnValue(chain({ _id: 'dir1' }));
    instantiateMock.mockResolvedValue({
      id: 'instance1',
      nodes: [
        { nodeId: 'node-human', type: 'HUMAN', dependsOn: [] },
        { nodeId: 'node-ai', type: 'AI', dependsOn: ['node-human'] },
      ],
    });
    completeHumanNodeMock.mockResolvedValue({});
  });

  it('WORKFLOW 派发：creationOrigin=AUTOMATION、透传 4 个 AI 会话行为字段、自动完成唯一入口 HUMAN', async () => {
    const result = await dispatcher.dispatch(input() as never);
    expect(result).toEqual({ createdResourceType: 'WORKFLOW_INSTANCE', createdResourceId: 'instance1' });
    expect(instantiateMock).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({
        source: 'CONFIGURED',
        configuredWorkflowId: 'wf1',
        controllerId: 'controller1',
        workingDirectoryId: 'dir1',
        name: '修复-7',
        creationOrigin: 'AUTOMATION',
      }),
    );
    const nodes = instantiateMock.mock.calls[0]![1].nodes;
    expect(nodes[1]).toMatchObject({
      reworkSessionBehavior: 'ORIGINAL_SESSION',
      reworkCompactOriginalContext: true,
      resumeSessionBehavior: 'NEW_SESSION',
      resumeCompactOriginalContext: false,
    });
    expect(completeHumanNodeMock).toHaveBeenCalledWith(
      'u1',
      'instance1',
      'node-human',
      '请处理登录故障',
    );
  });

  it('autoCompleteFirstHumanNode=false 不调用 completeHumanNode', async () => {
    const base = input();
    base.trigger.targetConfig.workflow.autoCompleteFirstHumanNode = false;
    await dispatcher.dispatch(base as never);
    expect(completeHumanNodeMock).not.toHaveBeenCalled();
  });

  it('D2 防御性降级：无单一入口 HUMAN 节点时跳过自动完成但仍返回实例', async () => {
    instantiateMock.mockResolvedValue({
      id: 'instance1',
      nodes: [{ nodeId: 'node-ai', type: 'AI', dependsOn: [] }],
    });
    const result = await dispatcher.dispatch(input() as never);
    expect(result.createdResourceId).toBe('instance1');
    expect(completeHumanNodeMock).not.toHaveBeenCalled();
  });

  it('控制器离线 → TARGET_CONTROLLER_OFFLINE', async () => {
    controllerFindOne.mockReturnValue(chain({ status: 'offline' }));
    await expect(dispatcher.dispatch(input() as never)).rejects.toMatchObject({
      code: 'TARGET_CONTROLLER_OFFLINE',
    });
    expect(instantiateMock).not.toHaveBeenCalled();
  });

  it('实例名称超 64 字符截断；空模板/空提示词兜底', async () => {
    const base = input({ renderedPrompt: '   ' });
    base.trigger.targetConfig.workflow.instanceNameTemplate = 'x'.repeat(120);
    await dispatcher.dispatch(base as never);
    const args = instantiateMock.mock.calls[0]![1];
    expect(args.name.length).toBe(64);
    expect(completeHumanNodeMock.mock.calls[0]![3]).toContain('由自动化触发器「自动修复」触发');
  });
});
