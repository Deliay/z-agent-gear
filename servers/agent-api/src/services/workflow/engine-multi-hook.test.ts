import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: { findById: vi.fn() },
}));

import { workflowEngine, type WorkflowInstanceDoc, type WorkflowNodeDoc } from './engine.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

function makeInstance(): WorkflowInstanceDoc & { save: ReturnType<typeof vi.fn> } {
  const node: WorkflowNodeDoc = {
    nodeId: 'n1',
    nodeKey: 'n1',
    type: 'HUMAN',
    name: '节点',
    stage: 's',
    status: 'RUNNING',
    dependsOn: [],
    reworkCount: 0,
  };
  return {
    _id: oid('inst-multi'),
    userId: oid('user-1'),
    controllerId: oid('ctrl-1'),
    workspaceId: oid('ws-1'),
    configuredWorkflowId: oid('cfg-1'),
    name: 'multi',
    nodes: [node],
    currentNodeNames: [],
    blackboard: new Map(),
    blackboardTrash: new Map(),
    blackboardUpdatedAt: new Map(),
    save: vi.fn().mockResolvedValue(undefined),
  };
}

describe('WorkflowEngine 多监听（T-WFRS9）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    workflowEngine.clearHooks();
  });

  it('多个 onWorkflowFinished 按注册序调用，单个异常不阻断其余监听与完成落库', async () => {
    const order: string[] = [];
    const first = vi.fn(async () => {
      order.push('first');
      throw new Error('listener boom');
    });
    const second = vi.fn(async () => {
      order.push('second');
    });
    workflowEngine.registerHooks({ onWorkflowFinished: first });
    workflowEngine.registerHooks({ onWorkflowFinished: second });
    const instance = makeInstance();
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);

    await workflowEngine.transition('inst-multi', 'n1', 'complete');

    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.finishedAt).toBeInstanceOf(Date);
    expect(instance.save).toHaveBeenCalled();
    expect(order).toEqual(['first', 'second']);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('多个 onNodesTransitioned 监听均被调用（fire-and-forget）', async () => {
    const first = vi.fn();
    const second = vi.fn();
    workflowEngine.registerHooks({ onNodesTransitioned: first });
    workflowEngine.registerHooks({ onNodesTransitioned: second });
    const instance = makeInstance();
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);

    await workflowEngine.transition('inst-multi', 'n1', 'complete');

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});
