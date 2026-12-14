import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../models/session-review.js', () => ({
  SessionReview: {
    create: vi.fn(),
    find: vi.fn(),
    findOne: vi.fn(),
    findById: vi.fn(),
    findOneAndUpdate: vi.fn(),
    updateMany: vi.fn(),
  },
}));

vi.mock('./session-sse.js', () => ({
  sessionSSEService: {
    pushToUser: vi.fn(),
  },
}));

vi.mock('./notification/event-publisher.js', () => ({
  notificationEventPublisher: {
    enqueueReviewRequested: vi.fn(),
    enqueueTodoCreated: vi.fn(),
  },
}));

vi.mock('./notification/session-scope.js', () => ({
  resolveSessionScope: vi.fn().mockResolvedValue({
    tenantId: '64b0000000000000000000aa',
    workspaceId: null,
    title: 'review-session',
    userId: 'user-1',
  }),
}));

import { SessionReviewService, getMcpReviewTimeoutMs } from './session-review-service.js';
import { ReviewValidationError } from './session-review-validation.js';
import { SessionReview } from '../models/session-review.js';
import { notificationEventPublisher } from './notification/event-publisher.js';
import { sessionSSEService } from './session-sse.js';
import { runWithWorkspace } from './workspace-context.js';

function reviewDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: '64b000000000000000000001',
    userId: 'user-1',
    sessionId: '64b000000000000000000002',
    controllerId: '64b000000000000000000003',
    files: [{ path: 'src/a.ts', absPath: '/ws/src/a.ts' }],
    summary: 'please review',
    status: 'PENDING',
    fileReviews: null,
    comment: null,
    cancelReason: null,
    createdAt: new Date('2026-11-05T12:00:00Z'),
    resolvedAt: null,
    ...overrides,
  };
}

function leanQuery<T>(value: T) {
  return { lean: vi.fn().mockResolvedValue(value) } as never;
}

function selectLeanQuery<T>(value: T) {
  return { select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(value) }) } as never;
}

function submitPreRead(files = [{ path: 'src/a.ts', absPath: '/ws/src/a.ts' }]) {
  return { select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue({ files }) }) } as never;
}

describe('SessionReviewService', () => {
  let service: SessionReviewService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new SessionReviewService();
  });

  afterEach(() => {
    service.clearWaiters();
    vi.useRealTimers();
  });

  it('T-SR1 createForMcp：PENDING 文档 + SSE session_review_requested 载荷含 review', async () => {
    vi.mocked(SessionReview.create).mockResolvedValue({
      toObject: () => reviewDoc(),
    } as never);

    const review = await service.createForMcp({
      userId: 'user-1',
      sessionId: '64b000000000000000000002',
      controllerId: '64b000000000000000000003',
      files: [{ path: 'src/a.ts', absPath: '/ws/src/a.ts' }],
      summary: 'please review',
    });

    expect(SessionReview.create).toHaveBeenCalledWith(expect.objectContaining({
      status: 'PENDING',
      files: [{ path: 'src/a.ts', absPath: '/ws/src/a.ts' }],
    }));
    expect(review.status).toBe('PENDING');
    expect(review.files).toEqual(['src/a.ts']);
    expect(review.summary).toBe('please review');
    expect(sessionSSEService.pushToUser).toHaveBeenCalledWith('user-1', {
      type: 'session_review_requested',
      data: { review: expect.objectContaining({ id: '64b000000000000000000001', status: 'PENDING' }) },
    });
  });

  it('T-SR2 submit 正常：PENDING→终态、写 fileReviews/comment/resolvedAt、唤醒等待器、SSE session_review_updated', async () => {
    vi.mocked(SessionReview.findOne).mockReturnValue(submitPreRead());
    const resolved = reviewDoc({ status: 'APPROVED', fileReviews: { 'src/a.ts': [] }, comment: 'ok', resolvedAt: new Date() });
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue(resolved),
    } as never);

    const waiter = service.waitForResolution('64b000000000000000000001', 60_000);
    const result = await service.submit('user-1', '64b000000000000000000001', {
      fileReviews: { 'src/a.ts': [] },
      comment: 'ok',
      status: 'approve',
    });

    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: '64b000000000000000000001', status: 'PENDING', userId: 'user-1' },
      { $set: { status: 'APPROVED', fileReviews: { 'src/a.ts': [] }, comment: 'ok', resolvedAt: expect.any(Date) } },
      { new: true },
    );
    expect(result.status).toBe('APPROVED');
    await expect(waiter).resolves.toEqual({ kind: 'resolved', review: expect.objectContaining({ status: 'APPROVED' }) });
    expect(sessionSSEService.pushToUser).toHaveBeenCalledWith('user-1', {
      type: 'session_review_updated',
      data: { review: expect.objectContaining({ status: 'APPROVED' }) },
    });

    // reject / comment 映射
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue(reviewDoc({ status: 'REJECTED' })),
    } as never);
    await service.submit('user-1', '64b000000000000000000001', { fileReviews: {}, status: 'reject' });
    expect(vi.mocked(SessionReview.findOneAndUpdate).mock.calls.at(-1)?.[1]).toMatchObject({ $set: { status: 'REJECTED' } });

    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue(reviewDoc({ status: 'COMMENTED' })),
    } as never);
    await service.submit('user-1', '64b000000000000000000001', { fileReviews: {}, status: 'comment' });
    expect(vi.mocked(SessionReview.findOneAndUpdate).mock.calls.at(-1)?.[1]).toMatchObject({ $set: { status: 'COMMENTED' } });
  });

  it('T-SR3 重复提交 / 与取消竞争：CAS 未命中抛 Review not found or already resolved', async () => {
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    } as never);

    await expect(
      service.submit('user-1', '64b000000000000000000001', { fileReviews: {}, status: 'approve' }),
    ).rejects.toThrow('Review not found or already resolved');

    await expect(
      service.submit('user-1', 'not-an-object-id', { fileReviews: {}, status: 'approve' }),
    ).rejects.toThrow('Review not found or already resolved');
  });

  it('T-SR4 超时：到点 CAS→CANCELLED(cancelReason=timeout)，等待器按 cancelled 唤醒', async () => {
    vi.useFakeTimers();
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue(reviewDoc({ status: 'CANCELLED', cancelReason: 'timeout', resolvedAt: new Date() })),
    } as never);

    const waiter = service.waitForResolution('64b000000000000000000001', 30_000);
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(waiter).resolves.toEqual({ kind: 'cancelled', reason: 'timeout' });
    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: '64b000000000000000000001', status: 'PENDING' },
      { $set: { status: 'CANCELLED', cancelReason: 'timeout', resolvedAt: expect.any(Date) } },
      { new: true },
    );
  });

  it('T-SR5 cancelBySession：会话 close/ended → 逐条 CAS CANCELLED(session_closed)，只对命中记录推送/唤醒', async () => {
    vi.mocked(SessionReview.find).mockReturnValue(
      selectLeanQuery([{ _id: '64b000000000000000000001' }]),
    );
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue(
      leanQuery(reviewDoc({ status: 'CANCELLED', cancelReason: 'session_closed', resolvedAt: new Date() })),
    );

    const waiter = service.waitForResolution('64b000000000000000000001', 60_000);
    const count = await service.cancelBySession('64b000000000000000000002', 'session_closed');

    expect(count).toBe(1);
    expect(SessionReview.find).toHaveBeenCalledWith({
      sessionId: '64b000000000000000000002',
      status: 'PENDING',
    });
    expect(SessionReview.updateMany).not.toHaveBeenCalled();
    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: '64b000000000000000000001', status: 'PENDING' },
      { $set: { status: 'CANCELLED', cancelReason: 'session_closed', resolvedAt: expect.any(Date) } },
      { new: true },
    );
    await expect(waiter).resolves.toEqual({ kind: 'cancelled', reason: 'session_closed' });
    expect(sessionSSEService.pushToUser).toHaveBeenCalledWith('user-1', {
      type: 'session_review_updated',
      data: { review: expect.objectContaining({ status: 'CANCELLED', cancelReason: 'session_closed' }) },
    });
  });

  it('T-RXP1/T-RXP2 mapReview.summary：正常字符串原样保留（含多行），缺省/空串/纯空白 → null', async () => {
    const cases: Array<{ input: unknown; expected: string | null }> = [
      { input: '本次修改了鉴权中间件\n请重点看 token 刷新路径', expected: '本次修改了鉴权中间件\n请重点看 token 刷新路径' },
      { input: undefined, expected: null },
      { input: null, expected: null },
      { input: '', expected: null },
      { input: '   ', expected: null },
      { input: '\n\t ', expected: null },
    ];

    for (const item of cases) {
      vi.mocked(SessionReview.create).mockResolvedValue({
        toObject: () => reviewDoc({ summary: item.input }),
      } as never);
      const review = await service.createForMcp({
        userId: 'user-1',
        sessionId: '64b000000000000000000002',
        controllerId: '64b000000000000000000003',
        files: [{ path: 'src/a.ts', absPath: '/ws/src/a.ts' }],
        summary: item.input as string | null | undefined,
      });
      expect(review.summary).toBe(item.expected);
    }

    // SSE 载荷与 GraphQL 共用同一映射：空白背景同样为 null
    expect(sessionSSEService.pushToUser).toHaveBeenLastCalledWith('user-1', {
      type: 'session_review_requested',
      data: { review: expect.objectContaining({ summary: null }) },
    });
  });

  it('T-RXP3 用户取消：CAS PENDING+归属 → CANCELLED/user_cancelled、唤醒等待器、推送终态 SSE', async () => {
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue(
        reviewDoc({ status: 'CANCELLED', cancelReason: 'user_cancelled', resolvedAt: new Date('2026-12-14T01:00:00Z') }),
      ),
    } as never);

    const waiter = service.waitForResolution('64b000000000000000000001', 60_000);
    const review = await service.cancel('user-1', '64b000000000000000000001');

    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: '64b000000000000000000001', status: 'PENDING', userId: 'user-1' },
      { $set: { status: 'CANCELLED', cancelReason: 'user_cancelled', resolvedAt: expect.any(Date) } },
      { new: true },
    );
    expect(review).toMatchObject({ status: 'CANCELLED', cancelReason: 'user_cancelled' });
    expect(review.resolvedAt).toBe('2026-12-14T01:00:00.000Z');
    await expect(waiter).resolves.toEqual({ kind: 'cancelled', reason: 'user_cancelled' });
    expect(sessionSSEService.pushToUser).toHaveBeenCalledWith('user-1', {
      type: 'session_review_updated',
      data: { review: expect.objectContaining({ status: 'CANCELLED', cancelReason: 'user_cancelled' }) },
    });
  });

  it('T-RXP4 取消 CAS 未命中：终态/不存在/非法 id 统一文案，零 SSE', async () => {
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    } as never);

    for (const id of ['64b000000000000000000001', '64b000000000000000000009']) {
      await expect(service.cancel('user-1', id)).rejects.toThrow(
        'Review not found or already resolved',
      );
    }
    await expect(service.cancel('user-1', 'not-an-object-id')).rejects.toThrow(
      'Review not found or already resolved',
    );
    // 非法 id 不触达数据库
    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(sessionSSEService.pushToUser).not.toHaveBeenCalled();
  });

  it('T-RXP5 超时 CAS 未命中：回读 user_cancelled 终态并按该原因唤醒，不得返回 timeout', async () => {
    vi.useFakeTimers();
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    } as never);
    vi.mocked(SessionReview.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue(
        reviewDoc({ status: 'CANCELLED', cancelReason: 'user_cancelled', resolvedAt: new Date() }),
      ),
    } as never);

    const waiter = service.waitForResolution('64b000000000000000000001', 30_000);
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(waiter).resolves.toEqual({ kind: 'cancelled', reason: 'user_cancelled' });
    expect(SessionReview.findById).toHaveBeenCalledWith('64b000000000000000000001');
    // 终态已由获胜方写入并推送：超时路径不得重复推送
    expect(sessionSSEService.pushToUser).not.toHaveBeenCalled();
  });

  it('T-RXP5b 超时 CAS 未命中且已被提交：按真实终态唤醒为 resolved', async () => {
    vi.useFakeTimers();
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    } as never);
    vi.mocked(SessionReview.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue(
        reviewDoc({ status: 'APPROVED', fileReviews: { 'src/a.ts': [] }, resolvedAt: new Date() }),
      ),
    } as never);

    const waiter = service.waitForResolution('64b000000000000000000001', 30_000);
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(waiter).resolves.toEqual({
      kind: 'resolved',
      review: expect.objectContaining({ status: 'APPROVED' }),
    });
  });

  it('T-RXP6 会话关闭逐条 CAS：仅成功行写 session_closed/唤醒/推送，失败行零副作用', async () => {
    const first = reviewDoc({ _id: '64b000000000000000000001' });
    const second = reviewDoc({ _id: '64b000000000000000000002' });
    vi.mocked(SessionReview.find).mockReturnValue(
      selectLeanQuery([first, second]),
    );
    let updateCalls = 0;
    vi.mocked(SessionReview.findOneAndUpdate).mockImplementation((() => {
      updateCalls += 1;
      if (updateCalls === 1) {
        return {
          lean: vi.fn().mockResolvedValue(
            reviewDoc({ _id: first._id, status: 'CANCELLED', cancelReason: 'session_closed', resolvedAt: new Date() }),
          ),
        };
      }
      // 第二行已被用户取消/提交：CAS 未命中
      return { lean: vi.fn().mockResolvedValue(null) };
    }) as never);

    const firstWaiter = service.waitForResolution(String(first._id), 60_000);
    const secondWaiter = service.waitForResolution(String(second._id), 60_000);

    const count = await service.cancelBySession('64b000000000000000000002', 'session_closed');

    expect(count).toBe(1);
    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(SessionReview.findOneAndUpdate).toHaveBeenNthCalledWith(
      2,
      { _id: second._id, status: 'PENDING' },
      { $set: { status: 'CANCELLED', cancelReason: 'session_closed', resolvedAt: expect.any(Date) } },
      { new: true },
    );
    await expect(firstWaiter).resolves.toEqual({ kind: 'cancelled', reason: 'session_closed' });
    // 失败行由获胜方负责唤醒：本路径不得越权唤醒
    await expect(
      Promise.race([
        secondWaiter.then(() => 'settled'),
        new Promise((resolve) => setTimeout(() => resolve('pending'), 10)),
      ]),
    ).resolves.toBe('pending');

    expect(sessionSSEService.pushToUser).toHaveBeenCalledTimes(1);
    expect(sessionSSEService.pushToUser).toHaveBeenCalledWith('user-1', {
      type: 'session_review_updated',
      data: { review: expect.objectContaining({ id: first._id, status: 'CANCELLED' }) },
    });
  });

  it('T-RXP10 工作区上下文下取消 CAS 含 userId + tenantId：他人/跨租户零写入', async () => {
    const context = {
      id: 'W1',
      tenantId: 'T',
      type: 'normal' as const,
      role: 'developer' as const,
      readOnly: false,
      globalWorkspaceId: 'GW',
    };
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    } as never);

    await expect(
      runWithWorkspace(context, () => service.cancel('user-2', '64b000000000000000000001')),
    ).rejects.toThrow('Review not found or already resolved');
    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: '64b000000000000000000001', status: 'PENDING', userId: 'user-2', tenantId: 'T' },
      expect.objectContaining({ $set: expect.objectContaining({ cancelReason: 'user_cancelled' }) }),
      { new: true },
    );

    vi.mocked(SessionReview.findOneAndUpdate).mockClear();
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue({
      lean: vi.fn().mockResolvedValue(
        reviewDoc({ status: 'CANCELLED', cancelReason: 'user_cancelled', resolvedAt: new Date() }),
      ),
    } as never);
    await runWithWorkspace(context, () => service.cancel('user-1', '64b000000000000000000001'));
    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: '64b000000000000000000001', status: 'PENDING', userId: 'user-1', tenantId: 'T' },
      expect.anything(),
      { new: true },
    );
  });

  it('T-SR6 listByUser：PENDING 在前、终态 resolvedAt 倒序、上限 20', async () => {
    const rows = [
      reviewDoc({ _id: 'a', status: 'APPROVED', resolvedAt: new Date('2026-11-01') }),
      reviewDoc({ _id: 'b', status: 'PENDING', createdAt: new Date('2026-11-03') }),
      reviewDoc({ _id: 'c', status: 'PENDING', createdAt: new Date('2026-11-04') }),
      reviewDoc({ _id: 'd', status: 'REJECTED', resolvedAt: new Date('2026-11-02') }),
    ];
    vi.mocked(SessionReview.find).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        limit: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(rows),
        }),
      }),
    } as never);

    const list = await service.listByUser('user-1');

    expect(list.map((item) => item.id)).toEqual(['c', 'b', 'd', 'a']);
    expect(SessionReview.find).toHaveBeenCalledWith({ userId: 'user-1' });
    const limit = (vi.mocked(SessionReview.find).mock.results[0].value.sort as ReturnType<typeof vi.fn>).mock.results[0].value.limit as ReturnType<typeof vi.fn>;
    expect(limit).toHaveBeenCalledWith(40);
  });

  it('T-SR7 listByUser statuses：$in 集合过滤、仅返回命中状态且同会话多条逐条返回', async () => {
    // 终态行由 DB `$in` 过滤排除（此处只回传命中集合）
    const rows = [
      reviewDoc({ _id: 'a', status: 'PENDING', createdAt: new Date('2026-11-03') }),
      reviewDoc({ _id: 'b', status: 'PENDING', createdAt: new Date('2026-11-04') }),
    ];
    const limitMock = vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue(rows),
    });
    vi.mocked(SessionReview.find).mockReturnValue({
      sort: vi.fn().mockReturnValue({ limit: limitMock }),
    } as never);

    const list = await service.listByUser('user-1', { statuses: ['PENDING'] });

    expect(SessionReview.find).toHaveBeenCalledWith({
      userId: 'user-1',
      status: { $in: ['PENDING'] },
    });
    expect(list.map((item) => item.id)).toEqual(['b', 'a']);
    expect(limitMock).toHaveBeenCalledWith(100);
  });

  it('T-SR8 statuses 空数组等价无过滤（不带 status、维持 20 上限）', async () => {
    const limitMock = vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue([]),
    });
    vi.mocked(SessionReview.find).mockReturnValue({
      sort: vi.fn().mockReturnValue({ limit: limitMock }),
    } as never);

    await service.listByUser('user-1', { statuses: [] });

    expect(SessionReview.find).toHaveBeenCalledWith({ userId: 'user-1' });
    expect(limitMock).toHaveBeenCalledWith(40);
  });

  it('T-SR9 上限口径：statuses 过滤 50、无 statuses 维持 20，显式 limit 同口径收敛', async () => {
    const terminalRows = Array.from({ length: 55 }, (_, index) =>
      reviewDoc({
        _id: `t-${index}`,
        status: 'APPROVED',
        resolvedAt: new Date(2026, 10, 1, 0, 0, index),
      }),
    );
    const statusesLimit = vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue(terminalRows),
    });
    vi.mocked(SessionReview.find).mockReturnValue({
      sort: vi.fn().mockReturnValue({ limit: statusesLimit }),
    } as never);

    const filtered = await service.listByUser('user-1', {
      statuses: ['APPROVED', 'REJECTED', 'COMMENTED', 'CANCELLED'],
      limit: 999,
    });
    expect(statusesLimit).toHaveBeenCalledWith(100);
    expect(filtered).toHaveLength(50);

    const mixedRows = Array.from({ length: 25 }, (_, index) =>
      reviewDoc({
        _id: `m-${index}`,
        status: index % 2 === 0 ? 'PENDING' : 'APPROVED',
        createdAt: new Date(2026, 10, 1, 0, 0, index),
        resolvedAt: index % 2 === 0 ? null : new Date(2026, 10, 1, 0, 0, index),
      }),
    );
    const plainLimit = vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue(mixedRows),
    });
    vi.mocked(SessionReview.find).mockReturnValue({
      sort: vi.fn().mockReturnValue({ limit: plainLimit }),
    } as never);

    const plain = await service.listByUser('user-1', { limit: 999 });
    expect(plainLimit).toHaveBeenCalledWith(40);
    expect(plain).toHaveLength(20);
    expect(plain[0].status).toBe('PENDING');
  });

  it('T-SR12 同租户跨用户隔离（读）：工作区上下文下 listByUser 过滤 = userId + 当前 tenantId', async () => {
    const context = {
      id: 'W1',
      tenantId: 'T',
      type: 'normal' as const,
      role: 'developer' as const,
      readOnly: false,
      globalWorkspaceId: 'GW',
    };
    const findMock = vi.fn().mockReturnValue({
      sort: vi.fn().mockReturnValue({
        limit: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }),
      }),
    });
    vi.mocked(SessionReview.find).mockImplementation(findMock as never);

    await runWithWorkspace(context, () => service.listByUser('user-1', { statuses: ['PENDING'] }));

    // 关键：必须带 userId（为主键）+ 当前租户；仅按 tenantId 会让同租户其他成员越权读到
    expect(SessionReview.find).toHaveBeenCalledWith({
      userId: 'user-1',
      tenantId: 'T',
      status: { $in: ['PENDING'] },
    });

    await runWithWorkspace(context, () => service.listByUser('user-2', { statuses: ['PENDING'] }));
    expect(SessionReview.find).toHaveBeenLastCalledWith({
      userId: 'user-2',
      tenantId: 'T',
      status: { $in: ['PENDING'] },
    });
  });

  it('T-SR13 同租户跨用户隔离（读详情 / 写）：findById 与 submit 均以 userId 为主键', async () => {
    const context = {
      id: 'W1',
      tenantId: 'T',
      type: 'normal' as const,
      role: 'developer' as const,
      readOnly: false,
      globalWorkspaceId: 'GW',
    };
    const reviewId = '64b000000000000000000001';

    vi.mocked(SessionReview.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    } as never);
    const detail = await runWithWorkspace(context, () => service.findById('user-2', reviewId));
    expect(detail).toBeNull();
    expect(SessionReview.findOne).toHaveBeenCalledWith({
      _id: reviewId,
      userId: 'user-2',
      tenantId: 'T',
    });

    vi.mocked(SessionReview.findOne).mockReturnValue({
      select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
    } as never);
    await expect(
      runWithWorkspace(context, () =>
        service.submit('user-2', reviewId, { fileReviews: {}, status: 'approve' }),
      ),
    ).rejects.toThrow('Review not found or already resolved');
    expect(SessionReview.findOne).toHaveBeenCalledWith({
      _id: reviewId,
      status: 'PENDING',
      userId: 'user-2',
      tenantId: 'T',
    });
    expect(SessionReview.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('T-RLH11 逐条 CAS 命中：仅迁移成功记录推送 + 唤醒，返回映射', async () => {
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue(
      leanQuery(reviewDoc({ status: 'CANCELLED', cancelReason: 'timeout', resolvedAt: new Date() })),
    );
    const waiter = service.waitForResolution('64b000000000000000000001', 60_000);

    const mapped = await service.cancelPendingReview('64b000000000000000000001', 'timeout');

    expect(mapped).toMatchObject({ status: 'CANCELLED', cancelReason: 'timeout' });
    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: '64b000000000000000000001', status: 'PENDING' },
      { $set: { status: 'CANCELLED', cancelReason: 'timeout', resolvedAt: expect.any(Date) } },
      { new: true },
    );
    await expect(waiter).resolves.toEqual({ kind: 'cancelled', reason: 'timeout' });
    expect(sessionSSEService.pushToUser).toHaveBeenCalledTimes(1);
  });

  it('T-RLH12 候选未命中：CAS 为空不推送、不唤醒，批量返回实际迁移条数', async () => {
    vi.mocked(SessionReview.find).mockReturnValue(
      selectLeanQuery([
        { _id: '64b000000000000000000001' },
        { _id: '64b000000000000000000009' },
      ]),
    );
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue(leanQuery(null));

    const count = await service.cancelBySession('64b000000000000000000002', 'session_closed');

    expect(count).toBe(0);
    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(sessionSSEService.pushToUser).not.toHaveBeenCalled();
  });

  it('T-RLH13 sessionId 作用域：cancelPendingReview 带 sessionId 过滤，非本会话不迁移', async () => {
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue(leanQuery(null));

    await service.cancelPendingReview('64b000000000000000000001', 'generation_cancelled', {
      sessionId: '64b000000000000000000099',
    });

    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: '64b000000000000000000001',
        status: 'PENDING',
        sessionId: '64b000000000000000000099',
      },
      expect.objectContaining({
        $set: expect.objectContaining({ cancelReason: 'generation_cancelled' }),
      }),
      { new: true },
    );
  });

  it('T-RLH14 扫描窗口：只取 PENDING 且 createdAt<cutoff，sort(createdAt:1).limit(batch)', async () => {
    const ids = [{ _id: '64b000000000000000000001' }];
    const selectMock = vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(ids) });
    const limitMock = vi.fn().mockReturnValue({ select: selectMock });
    const sortMock = vi.fn().mockReturnValue({ limit: limitMock });
    vi.mocked(SessionReview.find).mockReturnValue({ sort: sortMock } as never);
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue(
      leanQuery(reviewDoc({ status: 'CANCELLED', cancelReason: 'timeout', resolvedAt: new Date() })),
    );
    const cutoff = new Date('2026-12-01T00:00:00Z');

    const result = await service.sweepExpiredReviews({ cutoff, limit: 200 });

    expect(result).toEqual({ scanned: 1, cancelled: 1 });
    expect(SessionReview.find).toHaveBeenCalledWith({
      status: 'PENDING',
      createdAt: { $lt: cutoff },
    });
    expect(sortMock).toHaveBeenCalledWith({ createdAt: 1 });
    expect(limitMock).toHaveBeenCalledWith(200);
  });

  it('T-RLH15 扫描幂等：重复扫描已取消记录零推送、cancelled 只计本次迁移', async () => {
    const selectMock = vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) });
    vi.mocked(SessionReview.find).mockReturnValue({
      sort: vi.fn().mockReturnValue({
        limit: vi.fn().mockReturnValue({ select: selectMock }),
      }),
    } as never);
    const second = await service.sweepExpiredReviews({ cutoff: new Date(), limit: 200 });
    expect(second).toEqual({ scanned: 0, cancelled: 0 });
    expect(sessionSSEService.pushToUser).not.toHaveBeenCalled();
  });

  it('T-RLH16 提交校验前置：非法载荷零 CAS；合法载荷继续 CAS；前置读带 status:PENDING', async () => {
    vi.mocked(SessionReview.findOne).mockReturnValue(submitPreRead());

    await expect(
      service.submit('user-1', '64b000000000000000000001', {
        fileReviews: { 'src/unknown.ts': [] },
        status: 'approve',
      }),
    ).rejects.toBeInstanceOf(ReviewValidationError);
    expect(SessionReview.findOneAndUpdate).not.toHaveBeenCalled();
    expect(SessionReview.findOne).toHaveBeenCalledWith({
      _id: '64b000000000000000000001',
      status: 'PENDING',
      userId: 'user-1',
    });

    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue(
      leanQuery(reviewDoc({ status: 'APPROVED', fileReviews: { 'src/a.ts': [] }, resolvedAt: new Date() })),
    );
    await service.submit('user-1', '64b000000000000000000001', {
      fileReviews: { './src/a.ts': [] },
      status: 'approve',
    });
    expect(SessionReview.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: '64b000000000000000000001', status: 'PENDING', userId: 'user-1' },
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'APPROVED', fileReviews: { 'src/a.ts': [] } }),
      }),
      { new: true },
    );
  });

  it('T-RLH17 已终态/非本人 + 畸形载荷：既有文案无 BAD_USER_INPUT，且不进入 CAS', async () => {
    vi.mocked(SessionReview.findOne).mockReturnValue({
      select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
    } as never);

    const error = await service
      .submit('user-1', '64b000000000000000000001', { fileReviews: [], status: 'approve' })
      .catch((err: Error & { code?: string }) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('Review not found or already resolved');
    expect((error as Error & { code?: string }).code).toBeUndefined();
    expect(SessionReview.findOneAndUpdate).not.toHaveBeenCalled();

    vi.mocked(SessionReview.findOne).mockReturnValue(submitPreRead());
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue(leanQuery(null));
    await expect(
      service.submit('user-1', '64b000000000000000000001', { fileReviews: {}, status: 'approve' }),
    ).rejects.toThrow('Review not found or already resolved');
  });

  it('T-RLH18 generation_cancelled 唤醒结果与 MCP 回执同源', async () => {
    vi.mocked(SessionReview.findOneAndUpdate).mockReturnValue(
      leanQuery(
        reviewDoc({
          status: 'CANCELLED',
          cancelReason: 'generation_cancelled',
          resolvedAt: new Date(),
        }),
      ),
    );
    const waiter = service.waitForResolution('64b000000000000000000001', 60_000);

    await service.cancelPendingReview('64b000000000000000000001', 'generation_cancelled');

    await expect(waiter).resolves.toEqual({ kind: 'cancelled', reason: 'generation_cancelled' });
  });

  it('getMcpReviewTimeoutMs 默认 1_800_000，env 可调', () => {
    delete process.env.MCP_REVIEW_TIMEOUT_MS;
    expect(getMcpReviewTimeoutMs()).toBe(1_800_000);
    process.env.MCP_REVIEW_TIMEOUT_MS = '5000';
    try {
      expect(getMcpReviewTimeoutMs()).toBe(5000);
    } finally {
      delete process.env.MCP_REVIEW_TIMEOUT_MS;
    }
  });

  it('T-NTE1 createForMcp：落库后调用 enqueueReviewRequested（不直连渠道）', async () => {
    vi.mocked(SessionReview.create).mockResolvedValue({
      _id: 'review-1',
      userId: 'user-1',
      sessionId: 'sess-1',
      files: [{ path: 'src/a.ts', absPath: '/ws/src/a.ts' }],
      toObject: () => reviewDoc(),
    } as never);
    await service.createForMcp({
      userId: 'user-1',
      sessionId: '64b000000000000000000002',
      controllerId: '64b000000000000000000003',
      files: [{ path: 'src/a.ts', absPath: '/ws/src/a.ts' }],
    });

    expect(notificationEventPublisher.enqueueReviewRequested).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'review-1', sessionId: 'sess-1', userId: 'user-1' }),
      expect.objectContaining({ tenantId: expect.anything() }),
    );
  });
});
