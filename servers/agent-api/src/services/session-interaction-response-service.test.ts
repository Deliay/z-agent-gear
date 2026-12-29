import { describe, it, expect, vi } from 'vitest';
import { SessionInteractionResponseService } from './session-interaction-response-service.js';

function deps(overrides: Record<string, unknown> = {}) {
  const order: string[] = [];
  return {
    order,
    deps: {
      respondPermission: vi.fn(async () => {
        order.push('cas');
        return { sessionId: 's1', interactionId: 'int-1', status: 'ACCEPTED' };
      }),
      respondElicitation: vi.fn(async () => {
        order.push('cas');
        return { sessionId: 's1', interactionId: 'el-1', status: 'ACCEPTED' };
      }),
      markTodoAsResponded: vi.fn(async () => {
        order.push('todo');
        return true;
      }),
      markElicitationResolved: vi.fn(async () => {
        order.push('resolve');
        return 1;
      }),
      publishEvent: vi.fn(async () => {
        order.push('publish');
      }),
      pushToUser: vi.fn(() => {
        order.push('sse');
      }),
      findInteraction: vi.fn(async () => null),
      now: () => new Date('2026-12-25T00:00:00Z'),
      ...overrides,
    },
  };
}

describe('SessionInteractionResponseService', () => {
  it('respondPermission: CAS → publish → Todo → SSE order and payload', async () => {
    const { deps: d, order } = deps();
    const service = new SessionInteractionResponseService(d as never);
    const result = await service.respondPermission({
      userId: 'u1',
      interactionId: 'int-1',
      outcome: 'selected',
      optionId: 'allow_once',
    });
    expect(result.ok).toBe(true);
    expect(order).toEqual(['cas', 'publish', 'todo', 'sse']);
    expect(d.publishEvent).toHaveBeenCalledWith('permission:response', {
      requestId: 'int-1',
      outcome: { outcome: 'selected', optionId: 'allow_once' },
    });
    expect(d.markTodoAsResponded).toHaveBeenCalledWith('int-1', 'u1');
    expect(d.pushToUser).toHaveBeenCalledWith('u1', {
      type: 'session_interaction',
      data: { sessionId: 's1', interactionId: 'int-1', kind: 'PERMISSION', status: 'ACCEPTED' },
    });
  });

  it('respondElicitation: includes content only for accept and marks resolution', async () => {
    const { deps: d } = deps();
    const service = new SessionInteractionResponseService(d as never);
    const result = await service.respondElicitation({
      userId: 'u1',
      interactionId: 'el-1',
      action: 'accept',
      values: { foo: 'bar' },
    });
    expect(result.ok).toBe(true);
    expect(d.publishEvent).toHaveBeenCalledWith('elicitation:response', {
      requestId: 'el-1',
      action: 'accept',
      content: { foo: 'bar' },
    });
    expect(d.markElicitationResolved).toHaveBeenCalledWith('el-1', 'accepted', { userId: 'u1' });
    const declined = await service.respondElicitation({
      userId: 'u1',
      interactionId: 'el-2',
      action: 'decline',
    });
    expect(declined.ok).toBe(true);
    expect(d.publishEvent).toHaveBeenLastCalledWith('elicitation:response', {
      requestId: 'el-2',
      action: 'decline',
    });
  });

  it('CAS miss classifies expired vs already_handled without publish/todo/SSE', async () => {
    const findInteraction = vi
      .fn()
      .mockResolvedValueOnce({ status: 'PENDING', expiresAt: new Date('2026-12-24T00:00:00Z') })
      .mockResolvedValueOnce({ status: 'ACCEPTED' })
      .mockResolvedValueOnce(null);
    const { deps: d } = deps({
      respondPermission: vi.fn().mockResolvedValue(null),
      findInteraction,
    });
    const service = new SessionInteractionResponseService(d as never);
    await expect(
      service.respondPermission({ userId: 'u1', interactionId: 'int-1', outcome: 'selected' }),
    ).resolves.toEqual({ ok: false, reason: 'expired' });
    await expect(
      service.respondPermission({ userId: 'u1', interactionId: 'int-2', outcome: 'selected' }),
    ).resolves.toEqual({ ok: false, reason: 'already_handled' });
    await expect(
      service.respondPermission({ userId: 'u1', interactionId: 'int-3', outcome: 'selected' }),
    ).resolves.toEqual({ ok: false, reason: 'already_handled' });
    expect(d.publishEvent).not.toHaveBeenCalled();
    expect(d.markTodoAsResponded).not.toHaveBeenCalled();
    expect(d.pushToUser).not.toHaveBeenCalled();
  });
});
