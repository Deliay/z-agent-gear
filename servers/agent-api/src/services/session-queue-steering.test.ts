import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./session.js', () => ({
  sessionService: {
    getSessionStatusRaw: vi.fn(),
  },
}));

vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn(async () => 1),
}));

vi.mock('./session-queue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./session-queue.js')>();
  return {
    ...actual,
    sessionQueueService: {
      createSteer: vi.fn(),
      promoteToSteer: vi.fn(),
      publishChanged: vi.fn(async () => undefined),
      publishError: vi.fn(async () => undefined),
    },
  };
});

vi.mock('./session-queue-dispatcher.js', () => ({
  sessionQueueDispatcher: {
    settleAfterMutation: vi.fn(),
  },
}));

import { sessionService } from './session.js';
import { publish } from '../middleware/publish.js';
import { sessionQueueService } from './session-queue.js';
import { sessionQueueDispatcher } from './session-queue-dispatcher.js';
import {
  SessionQueueSteeringService,
  STEER_TIMEOUT_MS,
  STEER_GIVEUP_MS,
} from './session-queue-steering.js';

function steerItem(overrides: Record<string, unknown> = {}) {
  return {
    id: 'qp-1',
    sessionId: 'sess-1',
    content: '纠偏内容',
    parts: [{ type: 'text', text: '纠偏内容' }],
    mode: 'STEER',
    status: 'PENDING',
    error: null,
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

describe('SessionQueueSteeringService（T-PQS1~4）', () => {
  let steering: SessionQueueSteeringService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    steering = new SessionQueueSteeringService();
    vi.mocked(sessionQueueService.createSteer).mockResolvedValue(steerItem() as never);
    vi.mocked(sessionQueueService.promoteToSteer).mockResolvedValue(steerItem() as never);
    vi.mocked(sessionQueueDispatcher.settleAfterMutation).mockResolvedValue(steerItem({ status: 'DISPATCHING' }) as never);
  });

  afterEach(() => {
    steering.reset();
    vi.useRealTimers();
  });

  it('T-PQS1: 空闲态直发（不经 acp:cancel，后置派发返回认领快照）', async () => {
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
    const result = await steering.steer('sess-1', 'user-1', { content: '纠偏内容' });
    expect(publish).not.toHaveBeenCalledWith('session:command', expect.anything());
    expect(sessionQueueDispatcher.settleAfterMutation).toHaveBeenCalledWith(
      'sess-1',
      'qp-1',
      expect.objectContaining({ mode: 'STEER' }),
      'steer',
    );
    expect(result).toMatchObject({ status: 'DISPATCHING' });
  });

  it('T-PQS2: 运行中纠偏 → acp:cancel 恰一次；idle 边沿清除在途 timer', async () => {
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('running');
    const result = await steering.steer('sess-1', 'user-1', { content: '纠偏' });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith('session:command', { type: 'acp:cancel', sessionId: 'sess-1' });
    expect(result).toMatchObject({ status: 'PENDING' });
    expect(steering.isCancelling('sess-1')).toBe(true);

    steering.noteSessionStatus({ sessionId: 'sess-1', status: 'idling', promptCompleted: true });
    expect(steering.isCancelling('sess-1')).toBe(false);
    // 清理后不再触发重发/超时
    await vi.advanceTimersByTimeAsync(STEER_GIVEUP_MS + 1000);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('T-PQS3: 30s 重发一次 acp:cancel；60s 二次超时保留队首并推送 steer_timeout', async () => {
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('running');
    await steering.steer('sess-1', 'user-1', { content: '纠偏' });
    expect(publish).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(STEER_TIMEOUT_MS + 10);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenLastCalledWith('session:command', { type: 'acp:cancel', sessionId: 'sess-1' });

    await vi.advanceTimersByTimeAsync(STEER_GIVEUP_MS - STEER_TIMEOUT_MS + 10);
    expect(sessionQueueService.publishChanged).toHaveBeenCalledWith('sess-1');
    expect(sessionQueueService.publishError).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ kind: 'steer_timeout' }),
    );
    expect(steering.isCancelling('sess-1')).toBe(false);
  });

  it('T-PQS4: 在途复用——第二次 steer 不重复下发 acp:cancel、不重建 timer', async () => {
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('running');
    await steering.steer('sess-1', 'user-1', { content: 'A' });
    await steering.steer('sess-1', 'user-1', { content: 'B' });
    expect(publish).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(STEER_TIMEOUT_MS + 10);
    expect(publish).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(STEER_GIVEUP_MS);
    // 无 timer 泄露：不再产生额外重发或错误
    expect(publish).toHaveBeenCalledTimes(2);
    expect(sessionQueueService.publishError).toHaveBeenCalledTimes(1);
  });

  it('T-PQM5b: 两者皆空 → provide either content or queuedPromptId', async () => {
    await expect(steering.steer('sess-1', 'user-1', { content: '   ' })).rejects.toMatchObject({
      message: 'provide either content or queuedPromptId',
      extensions: { code: 'BAD_USER_INPUT' },
    });
  });

  it('T-PQM5c: queuedPromptId 提升复用同一 PENDING 项', async () => {
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
    await steering.steer('sess-1', 'user-1', { queuedPromptId: 'qp-9' });
    expect(sessionQueueService.promoteToSteer).toHaveBeenCalledWith('sess-1', 'user-1', 'qp-9');
    expect(sessionQueueService.createSteer).not.toHaveBeenCalled();
  });
});
