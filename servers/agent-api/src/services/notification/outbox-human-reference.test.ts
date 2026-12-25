import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({
  workflow: null as Record<string, unknown> | null,
}));

vi.mock('./reference-models.js', () => ({
  todoItemModelRef: () => ({ findById: () => ({ lean: async () => null }) }),
  sessionReviewModelRef: () => ({ findById: () => ({ lean: async () => null }) }),
  sessionInteractionModelRef: () => ({ findOne: () => ({ lean: async () => null }) }),
  workflowInstanceModelRef: () => ({
    findOne: () => ({
      lean: async () => state.workflow,
    }),
  }),
}));

import { resolveReferenceState } from './outbox-service.js';
import type { NotificationEventEnvelope } from './types.js';

function envelope(overrides: Partial<NotificationEventEnvelope> = {}): NotificationEventEnvelope {
  return {
    eventId: 'evt-1',
    eventType: 'workflow.human.pending',
    category: 'WORKFLOW_INTERVENTION',
    occurredAt: new Date().toISOString(),
    tenantId: 't1',
    workspaceId: 'w1',
    userId: 'u1',
    title: '工作流需要人工审批',
    summary: '等待审批',
    deepLink: 'http://localhost:5173/workflows/wf1',
    data: { workflowInstanceId: 'wf1', nodeId: 'n1', workflowNodeType: 'HUMAN' },
    ...overrides,
  };
}

describe('resolveReferenceState workflow HUMAN vs AI', () => {
  beforeEach(() => {
    state.workflow = {
      _id: 'wf1',
      deletedAt: null,
      archivedAt: null,
      finishedAt: null,
      nodes: [{ nodeId: 'n1', type: 'HUMAN', status: 'READY' }, { nodeId: 'n2', type: 'AI', status: 'RUNNING' }],
    };
  });

  it('keeps workflow.human.pending deliverable while node READY/RUNNING', async () => {
    expect(await resolveReferenceState(envelope())).toEqual({ state: 'ok', expiresAt: null });
    state.workflow!.nodes = [
      { nodeId: 'n1', type: 'HUMAN', status: 'RUNNING' },
      { nodeId: 'n2', type: 'AI', status: 'RUNNING' },
    ];
    expect(await resolveReferenceState(envelope())).toEqual({ state: 'ok', expiresAt: null });
  });

  it('resolves not-pending for DONE/REWORK/REJECT/FAILED or archived/finished instance', async () => {
    for (const status of ['DONE', 'REWORK', 'REJECT', 'FAILED']) {
      state.workflow!.nodes = [{ nodeId: 'n1', type: 'HUMAN', status }, { nodeId: 'n2', type: 'AI', status: 'RUNNING' }];
      expect(await resolveReferenceState(envelope())).toEqual({ state: 'resolved', reason: 'not-pending' });
    }
    state.workflow = {
      _id: 'wf1', deletedAt: null, archivedAt: new Date(), finishedAt: null,
      nodes: [{ nodeId: 'n1', type: 'HUMAN', status: 'READY' }],
    };
    expect(await resolveReferenceState(envelope())).toEqual({ state: 'resolved', reason: 'not-pending' });
    state.workflow = {
      _id: 'wf1', deletedAt: null, archivedAt: null, finishedAt: new Date(),
      nodes: [{ nodeId: 'n1', type: 'HUMAN', status: 'READY' }],
    };
    expect(await resolveReferenceState(envelope())).toEqual({ state: 'resolved', reason: 'not-pending' });
  });

  it('resolves reference-gone when instance or node missing/deleted', async () => {
    state.workflow = null;
    expect(await resolveReferenceState(envelope())).toEqual({ state: 'resolved', reason: 'reference-gone' });
    state.workflow = {
      _id: 'wf1', deletedAt: null, archivedAt: null, finishedAt: null,
      nodes: [{ nodeId: 'other', type: 'HUMAN', status: 'READY' }],
    };
    expect(await resolveReferenceState(envelope())).toEqual({ state: 'resolved', reason: 'reference-gone' });
  });

  it('does NOT apply HUMAN pending resolution to AI failure/other event types with workflowNodeType=HUMAN', async () => {
    const fakeHumanEvent = envelope({
      eventType: 'todo.created',
      data: { workflowInstanceId: 'wf1', nodeId: 'n1', workflowNodeType: 'HUMAN' },
    });
    state.workflow!.nodes = [{ nodeId: 'n1', type: 'HUMAN', status: 'DONE' }];
    expect(await resolveReferenceState(fakeHumanEvent)).toEqual({ state: 'ok', expiresAt: null });
  });

  it('does NOT apply HUMAN pending resolution to AI failure todo.created', async () => {
    const aiEvent = envelope({
      eventType: 'todo.created',
      data: { workflowInstanceId: 'wf1', nodeId: 'n2', workflowNodeType: 'AI' },
    });
    // AI 节点的非 HUMAN 状态不导致误判 not-pending
    state.workflow!.nodes = [{ nodeId: 'n2', type: 'AI', status: 'FAILED' }];
    expect(await resolveReferenceState(aiEvent)).toEqual({ state: 'ok', expiresAt: null });
    // 实例存在时也不因 HUMAN 节点状态丢弃 AI 事件
    state.workflow!.nodes = [{ nodeId: 'n2', type: 'AI', status: 'FAILED' }];
    state.workflow!.finishedAt = new Date();
    expect(await resolveReferenceState(aiEvent)).toEqual({ state: 'ok', expiresAt: null });
  });
});
