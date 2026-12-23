import { describe, it, expect } from 'vitest';
import {
  computeSlotsAvailable,
  hasActiveControlledNode,
  hasQueuedNode,
  isControlledNode,
  isQueueEligibleNode,
  isWaitingQueueItem,
  resolveRestartTargetStatus,
} from './concurrency-rules.js';

describe('concurrency-rules pure rules', () => {
  it('only AI nodes are controlled', () => {
    expect(isControlledNode({ type: 'AI' })).toBe(true);
    expect(isControlledNode({ type: 'HUMAN' })).toBe(false);
    expect(isControlledNode({ type: 'FLAG' })).toBe(false);
  });

  it('detects active controlled and queued nodes', () => {
    expect(hasActiveControlledNode([{ type: 'AI', status: 'RUNNING' }])).toBe(true);
    expect(hasActiveControlledNode([{ type: 'AI', status: 'REWORK' }])).toBe(true);
    expect(hasActiveControlledNode([{ type: 'HUMAN', status: 'RUNNING' }])).toBe(false);
    expect(hasQueuedNode([{ status: 'QUEUED' }])).toBe(true);
    expect(hasQueuedNode([{ status: 'READY' }])).toBe(false);
  });

  it('resolves restart target status with FLAG pass-through and REJECT downstream', () => {
    const nodes = [
      { nodeId: 'a', type: 'AI', status: 'FAILED', dependsOn: [] },
      { nodeId: 'flag', type: 'FLAG', status: 'DONE', dependsOn: ['a'] },
      { nodeId: 'b', type: 'AI', status: 'REJECT', dependsOn: ['flag'] },
    ];
    expect(resolveRestartTargetStatus({ nodes }, nodes[0])).toBe('REWORK');
    nodes[2].status = 'READY';
    expect(resolveRestartTargetStatus({ nodes }, nodes[0])).toBe('RUNNING');
  });

  it('validates queue item waiting state and slots available clamping', () => {
    expect(isWaitingQueueItem({ queueControllerId: 'c', queueSeq: 1 })).toBe(true);
    expect(isWaitingQueueItem({ queueControllerId: 'c', queueSeq: 1, queueClaimedAt: new Date() })).toBe(false);
    expect(isWaitingQueueItem({ queueControllerId: 'c', queueSeq: 1, concurrencySlotHeld: true })).toBe(false);
    expect(computeSlotsAvailable(2, 1, 1)).toBe(0);
    expect(computeSlotsAvailable(1, 3, 0)).toBe(0);
  });

  it('queue eligibility requires QUEUED and all direct upstreams DONE', () => {
    const instance = {
      nodes: [
        { nodeId: 'u1', type: 'AI', status: 'DONE' },
        { nodeId: 'u2', type: 'AI', status: 'DONE' },
        { nodeId: 'd', type: 'AI', status: 'QUEUED', dependsOn: ['u1', 'u2'] },
      ],
    };
    expect(isQueueEligibleNode(instance, instance.nodes[2])).toBe(true);
    instance.nodes[1].status = 'RUNNING';
    expect(isQueueEligibleNode(instance, instance.nodes[2])).toBe(false);
  });
});
