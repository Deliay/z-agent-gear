import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    findById: vi.fn(),
  },
}));

import { WorkflowInstance } from '../../models/workflow-instance.js';
import { getWorkspaceContext, runWithWorkspace } from '../workspace-context.js';
import {
  assertSessionCommandAdmitted,
  evaluateSessionCommandFence,
  evaluateWorkflowBoundAdmission,
  loadInstanceForFence,
} from './session-command-fence.js';
import type { WorkflowInstanceDoc, WorkflowNodeDoc } from './engine.js';

function node(overrides: Partial<WorkflowNodeDoc> = {}): WorkflowNodeDoc {
  return {
    nodeId: 'n1',
    nodeKey: 'n1',
    type: 'AI',
    name: '节点',
    stage: '阶段',
    status: 'RUNNING',
    dependsOn: [],
    reworkCount: 0,
    sessionId: 'sess-1',
    retryPhase: 'RECONNECTING',
    executionEpoch: 2,
    ...overrides,
  };
}

function instance(nodes: WorkflowNodeDoc[], deletedAt: Date | null = null): WorkflowInstanceDoc & { deletedAt?: Date | null } {
  return {
    _id: { toString: () => 'inst-1' },
    userId: { toString: () => 'user-1' },
    controllerId: { toString: () => 'ctrl-1' },
    workspaceId: { toString: () => 'ws-1' },
    configuredWorkflowId: { toString: () => 'cfg-1' },
    name: '实例',
    nodes,
    currentNodeNames: [],
    blackboard: new Map(),
    blackboardTrash: new Map(),
    blackboardUpdatedAt: new Map(),
    deletedAt,
    save: async () => undefined,
  };
}

function stub(doc: unknown) {
  vi.mocked(WorkflowInstance.findById).mockReturnValue({
    select: () => ({ lean: async () => doc }),
    lean: async () => doc,
  } as never);
}

describe('session-command-fence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-SCF1: active-retry 准入矩阵（通过/epoch/session/phase/status/deleted）', async () => {
    const fence = {
      mode: 'active-retry' as const,
      instanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      executionEpoch: 2,
      requireRetryPhase: 'RECONNECTING' as const,
    };
    stub(instance([node()]));
    await expect(evaluateSessionCommandFence({ fence, action: 'resume' })).resolves.toMatchObject({ allowed: true });

    stub(instance([node({ executionEpoch: 3 })]));
    await expect(evaluateSessionCommandFence({ fence, action: 'resume' })).resolves.toMatchObject({ allowed: false, reason: 'epoch_mismatch' });

    stub(instance([node({ sessionId: 'sess-new' })]));
    await expect(evaluateSessionCommandFence({ fence, action: 'addMessage' })).resolves.toMatchObject({ allowed: false, reason: 'session_changed' });

    stub(instance([node({ retryPhase: null })]));
    await expect(evaluateSessionCommandFence({ fence, action: 'resume' })).resolves.toMatchObject({ allowed: false, reason: 'phase_changed' });

    stub(instance([node({ status: 'DONE' })]));
    await expect(evaluateSessionCommandFence({ fence, action: 'close' })).resolves.toMatchObject({ allowed: false, reason: 'node_not_active' });

    stub(instance([node()], new Date()));
    await expect(evaluateSessionCommandFence({ fence, action: 'resume' })).resolves.toMatchObject({ allowed: false, reason: 'instance_deleted' });
  });

  it('T-SCF2: retire 允许旧会话仍绑定或已解绑 null；拒绝 epoch 变化或已绑定新会话', async () => {
    const fence = {
      mode: 'retire' as const,
      instanceId: 'inst-1',
      nodeId: 'n1',
      oldSessionId: 'sess-old',
      expectedEpoch: 3,
    };
    stub(instance([node({ status: 'DONE', sessionId: 'sess-old', executionEpoch: 3 })]));
    await expect(evaluateSessionCommandFence({ fence, action: 'close' })).resolves.toMatchObject({ allowed: true });

    stub(instance([node({ status: 'REWORK', sessionId: null, executionEpoch: 3 })]));
    await expect(evaluateSessionCommandFence({ fence, action: 'close' })).resolves.toMatchObject({ allowed: true });

    stub(instance([node({ sessionId: 'sess-new', executionEpoch: 3 })]));
    await expect(evaluateSessionCommandFence({ fence, action: 'close' })).resolves.toMatchObject({ allowed: false, reason: 'session_changed' });

    stub(instance([node({ sessionId: null, executionEpoch: 4 })]));
    await expect(evaluateSessionCommandFence({ fence, action: 'close' })).resolves.toMatchObject({ allowed: false, reason: 'epoch_mismatch' });

    stub(instance([node({ status: 'REWORK', sessionId: 'sess-old', executionEpoch: 1 })]));
    await expect(evaluateSessionCommandFence({ fence, action: 'close' })).resolves.toMatchObject({ allowed: false, reason: 'epoch_mismatch' });
  });

  it('T-SCF3: workflow-bound 按当前绑定放行任意状态（FAILED/RETRY_FAILED/DONE/REJECT），拒绝旧会话与已删除实例', async () => {
    for (const status of ['RUNNING', 'REWORK', 'FAILED', 'RETRY_FAILED', 'DONE', 'REJECT']) {
      stub(instance([node({ status, sessionId: 'sess-1', executionEpoch: 9 })]));
      await expect(
        evaluateWorkflowBoundAdmission('inst-1', 'n1', 'sess-1'),
      ).resolves.toMatchObject({ allowed: true });
    }
    // 已解绑旧会话
    stub(instance([node({ status: 'RUNNING', sessionId: null })]));
    await expect(
      evaluateWorkflowBoundAdmission('inst-1', 'n1', 'sess-old'),
    ).resolves.toMatchObject({ allowed: false, reason: 'session_changed' });
    // 已换绑新会话
    stub(instance([node({ status: 'RUNNING', sessionId: 'sess-new' })]));
    await expect(
      evaluateWorkflowBoundAdmission('inst-1', 'n1', 'sess-old'),
    ).resolves.toMatchObject({ allowed: false });
    // 已删除实例
    stub(instance([node()], new Date()));
    await expect(
      evaluateWorkflowBoundAdmission('inst-1', 'n1', 'sess-1'),
    ).resolves.toMatchObject({ allowed: false, reason: 'instance_deleted' });
  });

  it('T-SCF4: loadInstanceForFence 使用 runWithWorkspace(undefined) 读取（不继承请求工作区上下文）', async () => {
    let captured: unknown = 'unset';
    vi.mocked(WorkflowInstance.findById).mockImplementation((() => {
      captured = getWorkspaceContext();
      return {
        select: () => ({ lean: async () => instance([node()]) }),
        lean: async () => instance([node()]),
      };
    }) as never);
    const requestContext = {
      id: 'ws-request',
      tenantId: 'tenant-req',
      type: 'normal' as const,
      role: 'developer' as const,
      readOnly: false,
      globalWorkspaceId: 'ws-global',
    };
    const doc = await runWithWorkspace(requestContext, () => loadInstanceForFence('inst-1'));
    expect(doc).toBeTruthy();
    expect(captured).toBeUndefined();
    expect(getWorkspaceContext()).toBeUndefined();
  });

  it('T-SCF5: assertSessionCommandAdmitted 无 fence 且无 workflow 字段直接放行；close 永不因 workflow-bound 被拒', async () => {
    await expect(assertSessionCommandAdmitted(undefined, 'resume')).resolves.toMatchObject({ allowed: true });
    await expect(
      assertSessionCommandAdmitted(undefined, 'close', {
        sessionId: 'sess-old',
        workflowBound: { instanceId: 'inst-1', nodeId: 'n1' },
      }),
    ).resolves.toMatchObject({ allowed: true });
    stub(instance([node({ sessionId: 'sess-new' })]));
    await expect(
      assertSessionCommandAdmitted(undefined, 'resume', {
        sessionId: 'sess-old',
        workflowBound: { instanceId: 'inst-1', nodeId: 'n1' },
      }),
    ).resolves.toMatchObject({ allowed: false, reason: 'session_changed' });
  });
});
