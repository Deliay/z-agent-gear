import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  inspectCode: vi.fn(),
  consumeCode: vi.fn(),
  verifyToken: vi.fn(),
  signToken: vi.fn(),
  findBinding: vi.fn(),
  connectionLean: vi.fn(),
  workflowInstanceLean: vi.fn(),
  sessionInteractionLean: vi.fn(),
  findSessionLean: vi.fn(),
  actor: { user: { id: 'u1', tenantId: 't1', name: 'A' }, workspace: { id: 'w1', tenantId: 't1', type: 'normal', role: 'admin', readOnly: false, globalWorkspaceId: 'w1' } },
  completeHumanNode: vi.fn(),
  rejectNode: vi.fn(),
  respondPermission: vi.fn(),
  respondElicitation: vi.fn(),
}));

vi.mock('./im-action-token-service.js', () => ({
  imActionTokenService: {
    inspectCode: (...a: unknown[]) => mocks.inspectCode(...a),
    consumeCode: (...a: unknown[]) => mocks.consumeCode(...a),
    verifyToken: (...a: unknown[]) => mocks.verifyToken(...a),
    signToken: (...a: unknown[]) => mocks.signToken(...a),
  },
}));
vi.mock('./im-user-binding-service.js', () => ({
  imUserBindingService: { findBinding: (...a: unknown[]) => mocks.findBinding(...a) },
}));
vi.mock('./im-workspace-context.js', () => ({
  loadImActorUser: async () => mocks.actor.user,
  resolveImActorWorkspace: async () => mocks.actor,
  runWithImUserWorkspace: async (_actor: unknown, fn: () => Promise<unknown>) => await fn(),
}));
vi.mock('../session-interaction-response-service.js', () => ({
  sessionInteractionResponseService: {
    respondPermission: (...a: unknown[]) => mocks.respondPermission(...a),
    respondElicitation: (...a: unknown[]) => mocks.respondElicitation(...a),
  },
}));
vi.mock('../workflow/instance.js', () => ({
  workflowInstanceService: {
    completeHumanNode: (...a: unknown[]) => mocks.completeHumanNode(...a),
    rejectNode: (...a: unknown[]) => mocks.rejectNode(...a),
  },
}));
vi.mock('../../models/im-app-connection.js', () => ({
  ImAppConnection: {
    findOne: () => ({ lean: () => mocks.connectionLean() }),
  },
}));
vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    findOne: () => ({ lean: () => mocks.workflowInstanceLean() }),
    findById: () => ({ select: () => ({ lean: async () => mocks.workflowInstanceLean() }) }),
  },
}));
vi.mock('../../models/session-interaction.js', () => ({
  SessionInteraction: {
    findOne: () => ({ lean: () => mocks.sessionInteractionLean() }),
  },
}));
vi.mock('../../models/session.js', () => ({
  Session: { findById: () => ({ lean: () => mocks.findSessionLean() }) },
}));

import { ImActionService } from './im-action-service.js';

const binding = {
  _id: 'b1', userId: 'u1', tenantId: 't1', platform: 'SLACK', status: 'ACTIVE',
  appConnectionId: 'c1', externalUserId: 'U1',
};
const workflowPayload = {
  targetKind: 'WORKFLOW_HUMAN' as const,
  interactionId: null,
  workflowInstanceId: 'wf1',
  nodeId: 'n2',
  userId: 'u1',
  tenantId: 't1',
  workspaceId: 'w1',
  bindingId: 'b1',
  platform: 'SLACK',
  appConnectionId: 'c1',
  actionSet: ['approve', 'reject'],
  expiresAt: Date.now() + 60_000,
};
const instance = {
  _id: 'wf1', tenantId: 't1', deletedAt: null, resourceWorkspaceId: 'w1',
  nodes: [{ nodeId: 'n1', type: 'HUMAN', status: 'READY', dependsOn: [] }, { nodeId: 'n2', type: 'HUMAN', status: 'READY', dependsOn: ['n1'] }],
};

describe('ImActionService 文本短码预校验与 HUMAN 边界', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findBinding.mockResolvedValue(binding);
    mocks.connectionLean.mockResolvedValue({ _id: 'c1', tenantId: 't1', enabled: true, deletedAt: null, platform: 'SLACK' });
    mocks.workflowInstanceLean.mockResolvedValue(instance);
    mocks.inspectCode.mockResolvedValue({ ok: true, payload: workflowPayload });
    mocks.consumeCode.mockResolvedValue({ ok: true, payload: workflowPayload });
    mocks.rejectNode.mockResolvedValue({});
    mocks.completeHumanNode.mockResolvedValue({});
  });

  it('reject 缺原因不消费短码；补充原因后同一短码成功重试且返回 updatedCard', async () => {
    const service = new ImActionService();
    const missing = await service.executeFromText({
      binding, platform: 'SLACK', connectionId: 'c1', command: '/reject', code: 'CODE123456', args: [],
      reason: null,
    });
    expect(missing.result).toBe('needs_reason');
    expect(missing.errorCode).toBe('IM_ACTION_REJECT_REASON_REQUIRED');
    expect(mocks.consumeCode).not.toHaveBeenCalled();
    expect(mocks.rejectNode).not.toHaveBeenCalled();

    const ok = await service.executeFromText({
      binding, platform: 'SLACK', connectionId: 'c1', command: '/reject', code: 'CODE123456', args: ['请补充材料'],
      reason: '请补充材料',
    });
    expect(ok.result).toBe('handled');
    expect(ok.updatedCard).toBeTruthy();
    expect(mocks.consumeCode).toHaveBeenCalledTimes(1);
    expect(mocks.rejectNode).toHaveBeenCalledWith('u1', 'wf1', 'n2', '请补充材料');
  });

  it('不支持指令 / 缺参 pick / 越界 pick 均不消费短码', async () => {
    const service = new ImActionService();
    const unknown = await service.executeFromText({
      binding, platform: 'SLACK', connectionId: 'c1', command: '/boom', code: 'CODE123456', args: [],
    });
    expect(unknown.result).toBe('invalid');
    const pickMissing = await service.executeFromText({
      binding, platform: 'SLACK', connectionId: 'c1', command: '/pick', code: 'CODE123456', args: [],
    });
    expect(pickMissing.result).toBe('invalid');
    const elicitationPayload = {
      ...workflowPayload, targetKind: 'ELICITATION' as const, interactionId: 'el1', workflowInstanceId: null, nodeId: null,
      actionSet: ['pick', 'accept', 'decline'],
    };
    mocks.inspectCode.mockResolvedValue({ ok: true, payload: elicitationPayload });
    mocks.sessionInteractionLean.mockResolvedValue({
      interactionId: 'el1', userId: 'u1', tenantId: 't1', kind: 'ELICITATION', status: 'PENDING',
      requestedSchema: { properties: { choice: { type: 'string', enum: ['a', 'b'] } } },
    });
    const pickInvalid = await service.executeFromText({
      binding, platform: 'SLACK', connectionId: 'c1', command: '/pick', code: 'CODE123456', args: ['abc'],
    });
    expect(pickInvalid.result).toBe('invalid');
    const pickOutOfRange = await service.executeFromText({
      binding, platform: 'SLACK', connectionId: 'c1', command: '/pick', code: 'CODE123456', args: ['9'],
    });
    expect(pickOutOfRange.result).toBe('invalid');
    expect(mocks.consumeCode).not.toHaveBeenCalled();
  });

  it('服务级复核：非 ACTIVE 绑定 / 停用连接在消费前拒绝', async () => {
    const service = new ImActionService();
    mocks.findBinding.mockResolvedValueOnce({ ...binding, status: 'REVOKED' });
    const revoked = await service.executeFromText({
      binding, platform: 'SLACK', connectionId: 'c1', command: '/approve', code: 'CODE123456', args: [],
    });
    expect(revoked.result).toBe('invalid');
    expect(mocks.inspectCode).not.toHaveBeenCalled();
    mocks.connectionLean.mockResolvedValueOnce({ _id: 'c1', enabled: false, deletedAt: null, platform: 'SLACK' });
    const disabled = await service.executeFromText({
      binding, platform: 'SLACK', connectionId: 'c1', command: '/approve', code: 'CODE123456', args: [],
    });
    expect(disabled.result).toBe('unavailable');
    expect(mocks.consumeCode).not.toHaveBeenCalled();
  });

  it('工作流实例缺失/已删除映射 unavailable + IM_WORKFLOW_INSTANCE_UNAVAILABLE + /workflows 深链', async () => {
    const service = new ImActionService();
    mocks.workflowInstanceLean.mockResolvedValue(null);
    const result = await service.executeFromText({
      binding, platform: 'SLACK', connectionId: 'c1', command: '/approve', code: 'CODE123456', args: [],
    });
    expect(result.result).toBe('unavailable');
    expect(result.errorCode).toBe('IM_WORKFLOW_INSTANCE_UNAVAILABLE');
    expect(result.deepLink).toContain('/workflows/wf1');
    expect(result.updatedCard).toBeTruthy();
  });

  it('首节点打回返回 IM_WORKFLOW_FIRST_NODE_NO_REJECT 且不改节点', async () => {
    const service = new ImActionService();
    mocks.inspectCode.mockResolvedValue({ ok: true, payload: { ...workflowPayload, nodeId: 'n1' } });
    mocks.consumeCode.mockResolvedValue({ ok: true, payload: { ...workflowPayload, nodeId: 'n1' } });
    const result = await service.executeFromText({
      binding, platform: 'SLACK', connectionId: 'c1', command: '/reject', code: 'CODE123456', args: ['原因'], reason: '原因',
    });
    expect(result.result).toBe('invalid');
    expect(result.errorCode).toBe('IM_WORKFLOW_FIRST_NODE_NO_REJECT');
    expect(mocks.rejectNode).not.toHaveBeenCalled();
  });
});
