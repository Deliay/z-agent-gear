import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  permission: vi.fn(),
  admins: vi.fn(),
  enqueue: vi.fn(),
}));

vi.mock('../automation/actor-permission.js', () => ({
  evaluateAutomationActorPermission: (...args: unknown[]) => mocks.permission(...args),
}));
vi.mock('../../models/tenant-member.js', () => ({
  TenantMember: {
    find: () => ({
      sort: () => ({
        limit: () => ({
          select: () => ({ lean: () => mocks.admins() }),
        }),
      }),
    }),
  },
}));
vi.mock('../notification/event-publisher.js', () => ({
  notificationEventPublisher: { enqueue: mocks.enqueue },
}));

import {
  shouldNotifyNode,
  HumanPendingNotifier,
} from './human-pending-notifier.js';

const instance = {
  _id: 'wf1',
  tenantId: 't1',
  userId: 'u1',
  name: '发布流程',
  resourceWorkspaceId: 'w1',
  nodes: [],
};

describe('HumanPendingNotifier', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.permission.mockResolvedValue({ allowed: true });
    mocks.enqueue.mockResolvedValue(undefined);
  });

  it('shouldNotifyNode triggers ONLY HUMAN READY/RUNNING (excludes REWORK/DONE/FAILED)', () => {
    expect(shouldNotifyNode({ type: 'HUMAN', status: 'READY' })).toBe(true);
    expect(shouldNotifyNode({ type: 'HUMAN', status: 'RUNNING' })).toBe(true);
    expect(shouldNotifyNode({ type: 'HUMAN', status: 'REWORK' })).toBe(false);
    expect(shouldNotifyNode({ type: 'HUMAN', status: 'DONE' })).toBe(false);
    expect(shouldNotifyNode({ type: 'HUMAN', status: 'FAILED' })).toBe(false);
    expect(shouldNotifyNode({ type: 'AI', status: 'RUNNING' })).toBe(false);
  });

  it('enqueues deterministic eventId for first node and rework cycle', async () => {
    const notifier = new HumanPendingNotifier();
    await notifier.notifyForCreatedInstance({
      ...instance,
      nodes: [{ nodeId: 'n1', type: 'HUMAN', name: '审批', status: 'READY', reworkCount: 0 }],
    });
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'workflow-human:wf1:n1:0:0',
        eventType: 'workflow.human.pending',
        category: 'WORKFLOW_INTERVENTION',
        tenantId: 't1',
        workspaceId: 'w1',
        userId: 'u1',
        deepLink: expect.stringContaining('/workflows/wf1'),
        data: expect.objectContaining({
          workflowInstanceId: 'wf1',
          nodeId: 'n1',
          workflowNodeType: 'HUMAN',
        }),
      }),
    );
    mocks.enqueue.mockClear();
    await notifier.notifyForTransitionedNodes(
      { ...instance, nodes: [] },
      [{ node: { nodeId: 'n1', type: 'HUMAN', name: '审批', status: 'RUNNING', reworkCount: 1, rejectInfo: { at: new Date(1000) } }, event: 'resume' }],
    );
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'workflow-human:wf1:n1:1:1000' }),
    );
  });

  it('does not notify on REWORK transition and falls back to active tenant admins when actor lost permission', async () => {
    const notifier = new HumanPendingNotifier();
    await notifier.notifyForTransitionedNodes(instance, [
      { node: { nodeId: 'n1', type: 'HUMAN', name: '审批', status: 'REWORK' }, event: 'rework' },
    ]);
    expect(mocks.enqueue).not.toHaveBeenCalled();

    mocks.permission.mockResolvedValue({ allowed: false });
    mocks.admins.mockResolvedValue([{ userId: 'admin1' }, { userId: 'admin2' }]);
    await notifier.notifyForCreatedInstance({
      ...instance,
      nodes: [{ nodeId: 'n1', type: 'HUMAN', name: '审批', status: 'READY' }],
    });
    expect(mocks.enqueue).toHaveBeenCalledTimes(2);
    expect(mocks.enqueue.mock.calls.map((c) => c[0].eventId)).toEqual([
      'workflow-human:wf1:n1:0:0:admin:admin1',
      'workflow-human:wf1:n1:0:0:admin:admin2',
    ]);
  });
});
