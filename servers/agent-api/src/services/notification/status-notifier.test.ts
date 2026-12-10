import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./event-publisher.js', () => ({
  notificationEventPublisher: { enqueue: vi.fn() },
}));

vi.mock('./session-scope.js', () => ({
  resolveSessionScope: vi.fn(),
}));

import { notificationEventPublisher } from './event-publisher.js';
import { resolveSessionScope } from './session-scope.js';
import { NotificationStatusNotifier } from './status-notifier.js';

describe('NotificationStatusNotifier（T-NTS3）', () => {
  const notifier = new NotificationStatusNotifier();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolveSessionScope).mockResolvedValue({
      tenantId: 'tenant-1',
      workspaceId: 'ws-1',
      title: 'S',
      userId: 'user-1',
    });
  });

  it('分类矩阵：完成 / 失败 / 断连，主动停止与 removed 不入站', () => {
    expect(notifier.classify({ sessionId: 's', status: 'idling', promptCompleted: true })).toBe('SESSION_COMPLETED');
    expect(notifier.classify({ sessionId: 's', status: 'ended', error: 'X' })).toBe('SESSION_FAILED');
    expect(notifier.classify({ sessionId: 's', status: 'disconnected' })).toBe('SESSION_DISCONNECTED');
    expect(notifier.classify({ sessionId: 's', status: 'ended' })).toBeNull();
    expect(notifier.classify({ sessionId: 's', status: 'removed' })).toBeNull();
    expect(notifier.classify({ sessionId: 's', status: 'running' })).toBeNull();
    expect(notifier.classify({ sessionId: 's', status: 'idling' })).toBeNull();
  });

  it('缺 statusSeq → 跳过入站（宁漏勿重）', async () => {
    await notifier.handleSessionStatus({ sessionId: 'sess-1', status: 'idling', promptCompleted: true });
    expect(notificationEventPublisher.enqueue).not.toHaveBeenCalled();
  });

  it('完成事件：eventId=session:<id>:<status>:<seq> 且 category 正确', async () => {
    await notifier.handleSessionStatus({
      sessionId: 'sess-1',
      status: 'idling',
      promptCompleted: true,
      statusSeq: 3,
    });
    expect(notificationEventPublisher.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'session:sess-1:idling:3',
        eventType: 'session.status',
        category: 'SESSION_COMPLETED',
        tenantId: 'tenant-1',
        workspaceId: 'ws-1',
        userId: 'user-1',
        data: { sessionId: 'sess-1' },
      }),
    );
  });

  it('主动停止（ended 无 error）→ 不入站', async () => {
    await notifier.handleSessionStatus({ sessionId: 'sess-1', status: 'ended', statusSeq: 4 });
    expect(notificationEventPublisher.enqueue).not.toHaveBeenCalled();
  });

  it('会话文档不存在（已删除）→ 不入站', async () => {
    vi.mocked(resolveSessionScope).mockResolvedValue({
      tenantId: null,
      workspaceId: null,
      title: null,
      userId: null,
    });
    await notifier.handleSessionStatus({ sessionId: 'sess-1', status: 'disconnected', statusSeq: 5 });
    expect(notificationEventPublisher.enqueue).not.toHaveBeenCalled();
  });
});
