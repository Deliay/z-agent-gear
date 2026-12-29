import { describe, it, expect, vi } from 'vitest';
import { emitUserEvent, subscribeUserEvent } from '../user-event-bus';

describe('user-event-bus（T-RXP-WEB16）', () => {
  it('订阅 / 取消订阅；同事件多监听均收到', () => {
    const a = vi.fn();
    const b = vi.fn();
    const unsubA = subscribeUserEvent('session-review', a);
    const unsubB = subscribeUserEvent('session-review', b);

    emitUserEvent('session-review', { reviewId: 'rev-1', status: 'PENDING' });
    expect(a).toHaveBeenCalledWith({ reviewId: 'rev-1', status: 'PENDING' });
    expect(b).toHaveBeenCalledTimes(1);

    unsubA();
    emitUserEvent('session-review', { reviewId: 'rev-2', status: 'APPROVED' });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);

    unsubB();
  });

  it('不同事件隔离', () => {
    const review = vi.fn();
    const interaction = vi.fn();
    const unsubReview = subscribeUserEvent('session-review', review);
    const unsubInteraction = subscribeUserEvent('session-interaction', interaction);

    emitUserEvent('session-interaction', {
      sessionId: 'sess-1',
      interactionId: 'req-1',
      kind: 'PERMISSION',
      status: 'PENDING',
    });

    expect(interaction).toHaveBeenCalledTimes(1);
    expect(review).not.toHaveBeenCalled();

    unsubReview();
    unsubInteraction();
  });

  it('监听器抛错不阻断其他监听', () => {
    const bad = vi.fn(() => {
      throw new Error('boom');
    });
    const good = vi.fn();
    const unsubBad = subscribeUserEvent('session-review', bad);
    const unsubGood = subscribeUserEvent('session-review', good);

    expect(() => emitUserEvent('session-review', { reviewId: 'rev-1', status: 'PENDING' })).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);

    unsubBad();
    unsubGood();
  });
});

describe('user-event-bus needs-you-invalidate', () => {
  it('needs-you-invalidate 载荷广播与不同事件隔离', () => {
    const invalidate = vi.fn();
    const review = vi.fn();
    const unsubInvalidate = subscribeUserEvent('needs-you-invalidate', invalidate);
    const unsubReview = subscribeUserEvent('session-review', review);
    emitUserEvent('needs-you-invalidate', { reason: 'local-resolve' });
    expect(invalidate).toHaveBeenCalledWith({ reason: 'local-resolve' });
    expect(review).not.toHaveBeenCalled();
    unsubInvalidate();
    unsubReview();
  });
});
