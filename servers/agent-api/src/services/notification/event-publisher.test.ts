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
      workgroupId: null,
      memberSlug: null,
      automationTriggerId: null,
      automationRunId: null,
      workflowInstanceId: null,
      nodeId: null,
      workflowNodeType: null,
      needsYouKey: 'permission:req-1',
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

  it('workflow_intervention 待办映射 WORKFLOW_INTERVENTION（11 类偏好下保持）', async () => {
    await publisher.enqueueTodoCreated(
      todo({
        _id: 'todo-wf-1',
        type: 'workflow_intervention',
        title: '工作流节点「节点A」需要人工介入',
        description: '实例「实例A」：节点停滞',
        data: undefined,
      }),
      { tenantId: 'tenant-1', deepLink: 'http://localhost:5173/workflows/instance-1' },
    );
    const created = vi.mocked(NotificationOutbox.create).mock.calls[0]![0] as Record<string, unknown>;
    expect(created).toMatchObject({
      eventId: 'todo:todo-wf-1',
      category: 'WORKFLOW_INTERVENTION',
      eventType: 'todo.created',
      tenantId: 'tenant-1',
    });
    const payload = created.payload as Record<string, any>;
    expect(payload).toMatchObject({
      eventId: 'todo:todo-wf-1',
      eventType: 'todo.created',
      category: 'WORKFLOW_INTERVENTION',
      title: '工作流需要人工介入',
      summary: '工作流节点「节点A」需要人工介入',
      deepLink: 'http://localhost:5173/workflows/instance-1',
    });
    expect(payload.data).toMatchObject({ todoId: 'todo-wf-1', sessionId: null });
    expect(redis.xadd).toHaveBeenCalledTimes(1);
  });

  it('T-NTESC1：workgroup.idle.escalated 信封（事件/类别/深链/元数据/幂等键）', async () => {
    await publisher.enqueueWorkgroupIdleEscalated({
      eventId: 'workgroup-idle:m-1:1765526400000',
      workgroupId: 'wg-1',
      workgroupName: 'Alpha',
      userId: 'user-1',
      tenantId: 'tenant-1',
      workspaceId: 'ws-1',
      memberSlug: 'dev',
      title: '工作组需要人工介入',
      summary: '工作组「Alpha」成员 dev 连续未汇报',
    });

    const created = vi.mocked(NotificationOutbox.create).mock.calls[0]![0] as Record<string, unknown>;
    expect(created).toMatchObject({
      eventId: 'workgroup-idle:m-1:1765526400000',
      tenantId: 'tenant-1',
      workspaceId: 'ws-1',
      userId: 'user-1',
      eventType: 'workgroup.idle.escalated',
      category: 'WORKGROUP_INTERVENTION',
    });
    const payload = created.payload as Record<string, any>;
    expect(payload.deepLink).toBe('http://localhost:5173/workgroups/wg-1');
    expect(payload.data).toMatchObject({
      workgroupId: 'wg-1',
      memberSlug: 'dev',
      sessionId: null,
    });
    expect(payload.summary).toContain('Alpha');
    expect(payload.summary).not.toContain('等待补充测试');
    expect(redis.xadd).toHaveBeenCalledTimes(1);
  });

  it('T-NTESC1：同 eventId 撞唯一索引 → 幂等忽略', async () => {
    vi.mocked(NotificationOutbox.create).mockRejectedValueOnce(
      Object.assign(new Error('duplicate'), { code: 11000 }) as never,
    );
    await publisher.enqueueWorkgroupIdleEscalated({
      eventId: 'workgroup-idle:m-1:1765526400000',
      workgroupId: 'wg-1',
      workgroupName: 'Alpha',
      userId: 'user-1',
      memberSlug: 'dev',
      title: 't',
      summary: 's',
    });
    expect(redis.xadd).not.toHaveBeenCalled();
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


describe('NotificationEventPublisher needsYouKey 派生（#894）', () => {
  const publisher = new NotificationEventPublisher();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(redis as never);
    vi.mocked(NotificationOutbox.create).mockImplementation((async (input: Record<string, unknown>) => ({
      _id: 'outbox-1',
      ...input,
    })) as never);
  });

  function lastPayloadData(): Record<string, unknown> {
    const calls = vi.mocked(NotificationOutbox.create).mock.calls;
    const created = calls[calls.length - 1]![0] as Record<string, any>;
    return created.payload.data as Record<string, unknown>;
  }

  it('待办四事件写 needsYouKey，非待办两类（Harness/工作流干预）为 null，deepLink 不变', async () => {
    await publisher.enqueueTodoCreated(todo(), { tenantId: 'tenant-1' });
    expect(lastPayloadData().needsYouKey).toBe('permission:req-1');
    const created = vi.mocked(NotificationOutbox.create).mock.calls[0]![0] as Record<string, any>;
    expect(created.payload.deepLink).toBe(
      'http://localhost:5173/sessions/sess-1#interaction-req-1',
    );

    await publisher.enqueueTodoCreated(
      todo({
        _id: 'todo-2',
        type: 'elicitation_request',
        data: undefined,
        elicitationData: { requestId: 'elic-1', sessionId: 'sess-1' },
      }),
      { tenantId: 'tenant-1' },
    );
    expect(lastPayloadData().needsYouKey).toBe('elicitation:elic-1');

    await publisher.enqueueTodoCreated(
      todo({
        _id: 'todo-3',
        type: 'harness_login_request',
        data: undefined,
        harnessLoginData: { requestId: 'login-1', sessionId: 'sess-1' },
      }),
      { tenantId: 'tenant-1' },
    );
    expect(lastPayloadData().needsYouKey).toBeNull();

    await publisher.enqueueTodoCreated(
      todo({
        _id: 'todo-4',
        type: 'workflow_intervention',
        title: '工作流需要介入',
        data: { requestId: 'wf-req', sessionId: 'sess-1' },
      }),
      { tenantId: 'tenant-1' },
    );
    expect(lastPayloadData().needsYouKey).toBeNull();

    await publisher.enqueueReviewRequested(
      { _id: 'review-9', userId: 'user-1', sessionId: 'sess-1', files: [{ path: 'a' }] },
      { tenantId: 'tenant-1' },
    );
    expect(lastPayloadData().needsYouKey).toBe('review:review-9');

    await publisher.enqueueWorkgroupIdleEscalated({
      eventId: 'workgroup-idle:m-1:1765526400000',
      workgroupId: 'wg-1',
      workgroupName: 'Alpha',
      userId: 'user-1',
      tenantId: 'tenant-1',
      memberSlug: 'dev',
      title: '工作组需要人工介入',
      summary: '工作组「Alpha」成员 dev 连续未汇报',
    });
    expect(lastPayloadData().needsYouKey).toBe('workgroup:wg-1:dev');
  });

  it('enqueue() 显式透传入参 data.needsYouKey（其余未知键仍不拷贝）', async () => {
    await publisher.enqueue({
      eventId: 'todo:passthrough',
      eventType: 'todo.created',
      category: 'PERMISSION_REQUEST',
      tenantId: 'tenant-1',
      userId: 'user-1',
      title: 't',
      summary: 's',
      deepLink: 'http://localhost:5173/sessions/s1#interaction-r1',
      data: { needsYouKey: 'permission:r1', sessionId: 's1', interactionId: 'r1' } as never,
    });
    expect(lastPayloadData().needsYouKey).toBe('permission:r1');
    expect(lastPayloadData()).not.toHaveProperty('extra');
  });
});
