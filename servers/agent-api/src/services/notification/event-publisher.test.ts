import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/notification-outbox.js', () => ({
  NotificationOutbox: {
    create: vi.fn(),
  },
}));

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

import { NotificationOutbox } from '../../models/notification-outbox.js';
import { getRedisClient } from '../../middleware/redis.js';
import { NotificationEventPublisher } from './event-publisher.js';

const redis = { xadd: vi.fn() };

function todo(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'todo-1',
    userId: 'user-1',
    type: 'permission_request',
    title: 'Agent请求权限：Bash',
    description: '执行命令：rm -rf /tmp/secret',
    data: {
      requestId: 'req-1',
      sessionId: 'sess-1',
      toolCall: { toolCallId: 'tc-1', title: 'Bash' },
    },
    ...overrides,
  };
}

describe('NotificationEventPublisher', () => {
  const publisher = new NotificationEventPublisher();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(redis as never);
    vi.mocked(NotificationOutbox.create).mockImplementation((async (input: Record<string, unknown>) => ({
      _id: 'outbox-1',
      ...input,
    })) as never);
  });

  it('T-NTS1：todo 入站装配确定性 eventId、脱敏摘要与深链，并 XADD 唤醒', async () => {
    await publisher.enqueueTodoCreated(todo(), {
      tenantId: 'tenant-1',
      workspaceId: 'ws-1',
      sessionTitle: '修复登录缺陷',
    });

    expect(NotificationOutbox.create).toHaveBeenCalledTimes(1);
    const created = vi.mocked(NotificationOutbox.create).mock.calls[0]![0] as Record<string, unknown>;
    expect(created).toMatchObject({
      eventId: 'todo:todo-1',
      tenantId: 'tenant-1',
      workspaceId: 'ws-1',
      userId: 'user-1',
      eventType: 'todo.created',
      category: 'PERMISSION_REQUEST',
      status: 'PENDING',
      attempts: 0,
    });
    const payload = created.payload as Record<string, unknown>;
    expect(payload.summary).toBe('会话「修复登录缺陷」请求调用 Bash 的执行权限');
    // 隐私红线：摘要不得出现工具入参原文
    expect(String(payload.summary)).not.toContain('rm -rf');
    expect(payload.deepLink).toBe('http://localhost:5173/sessions/sess-1#interaction-req-1');
    expect(payload.data).toEqual({
      sessionId: 'sess-1',
      todoId: 'todo-1',
      interactionId: 'req-1',
      reviewId: null,
    });

    expect(redis.xadd).toHaveBeenCalledWith(
      'notification:dispatch',
      '*',
      'outboxId',
      'outbox-1',
      'eventId',
      'todo:todo-1',
      '_meta',
      expect.any(String),
    );
  });

  it('T-NTS2：同一 eventId 撞唯一索引 → 忽略且不重复唤醒', async () => {
    const duplicate = Object.assign(new Error('duplicate'), { code: 11000 });
    vi.mocked(NotificationOutbox.create).mockRejectedValue(duplicate as never);

    await publisher.enqueueTodoCreated(todo(), { tenantId: 'tenant-1' });

    expect(redis.xadd).not.toHaveBeenCalled();
  });

  it('T-NTS2：XADD 失败仅告警，不抛出', async () => {
    redis.xadd.mockRejectedValueOnce(new Error('redis down'));
    await expect(publisher.enqueueTodoCreated(todo(), { tenantId: 'tenant-1' })).resolves.toBeUndefined();
    expect(NotificationOutbox.create).toHaveBeenCalled();
  });

  it('T-NTS2：写库异常被吞掉（主流程零影响）', async () => {
    vi.mocked(NotificationOutbox.create).mockRejectedValueOnce(new Error('mongo down'));
    await expect(publisher.enqueueTodoCreated(todo(), { tenantId: 'tenant-1' })).resolves.toBeUndefined();
  });

  it('review 入站：eventId=review:<id>，深链带 ?review=', async () => {
    await publisher.enqueueReviewRequested(
      {
        _id: 'review-1',
        userId: 'user-1',
        sessionId: 'sess-1',
        files: [{ path: 'a' }, { path: 'b' }],
      },
      { tenantId: 'tenant-1', sessionTitle: 'S' },
    );
    const created = vi.mocked(NotificationOutbox.create).mock.calls[0]![0] as Record<string, any>;
    expect(created.eventId).toBe('review:review-1');
    expect(created.payload.category).toBe('SESSION_REVIEW_REQUESTED');
    expect(created.payload.deepLink).toBe('http://localhost:5173/sessions/sess-1?review=review-1');
    expect(created.payload.summary).toBe('会话「S」请求评审 2 个文件');
  });
});
