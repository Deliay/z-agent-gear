import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/session-queued-prompt.js', () => ({
  SessionQueuedPrompt: {
    findOneAndUpdate: vi.fn(),
    find: vi.fn(),
    updateOne: vi.fn(),
    deleteOne: vi.fn(),
  },
}));

vi.mock('../models/session.js', () => ({
  Session: {
    findById: vi.fn(),
  },
  normalizeSessionRuntimeKind: (raw: unknown) =>
    raw === 'HOSTED_TOOL_LOOP' ? 'HOSTED_TOOL_LOOP' : 'ACP_CONTROLLER',
}));

vi.mock('../models/acp-message.js', () => ({
  AcpMessage: {
    find: vi.fn(),
  },
}));

vi.mock('./checkpoint-service.js', () => ({
  checkpointService: { isRevertInProgress: vi.fn(async () => false) },
  CheckpointError: class CheckpointError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  },
}));

vi.mock('./session.js', () => ({
  sessionService: {
    assertSessionWritable: vi.fn(),
    addMessage: vi.fn(),
    getSessionStatusRaw: vi.fn(),
  },
}));

vi.mock('./session-workspace.js', () => ({
  resolveSessionWorkspaceByDoc: vi.fn(async () => undefined),
}));

vi.mock('./session-queue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./session-queue.js')>();
  return {
    ...actual,
    sessionQueueService: {
      runExclusive: <T>(_key: string, task: () => Promise<T>) => task(),
      publishChanged: vi.fn(async () => undefined),
      publishError: vi.fn(async () => undefined),
    },
  };
});

import { SessionQueuedPrompt } from '../models/session-queued-prompt.js';
import { Session } from '../models/session.js';
import { AcpMessage } from '../models/acp-message.js';
import { sessionService } from './session.js';
import { resolveSessionWorkspaceByDoc } from './session-workspace.js';
import { getWorkspaceContext } from './workspace-context.js';
import { sessionQueueService } from './session-queue.js';
import { checkpointService } from './checkpoint-service.js';
import {
  SessionQueueDispatcher,
  DISPATCH_IN_FLIGHT_TTL_MS,
} from './session-queue-dispatcher.js';

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

function claimDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: oid('qp-1'),
    sessionId: oid('sess-1'),
    mode: 'QUEUE',
    status: 'DISPATCHING',
    content: 'hello',
    parts: [],
    attempts: 0,
    error: null,
    createdAt: new Date('2026-12-07T00:00:00Z'),
    updatedAt: new Date('2026-12-07T00:00:00Z'),
    ...overrides,
  };
}

function sessionDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: oid('sess-1'),
    userId: oid('user-1'),
    tenantId: oid('tenant-1'),
    workspaceId: null,
    status: 'idling',
    ...overrides,
  };
}

const detachedSession = (doc: unknown) => ({ lean: vi.fn(async () => doc) });
const claimQuery = (doc: unknown) => ({ lean: vi.fn(async () => doc) });
const messageRows = (rows: unknown[]) => ({
  sort: vi.fn(() => ({ limit: vi.fn(() => ({ lean: vi.fn(async () => rows) })) })),
});

describe('SessionQueueDispatcher（T-PQD1~8）', () => {
  let dispatcher: SessionQueueDispatcher;

  beforeEach(() => {
    vi.clearAllMocks();
    dispatcher = new SessionQueueDispatcher();
    vi.mocked(Session.findById).mockReturnValue(detachedSession(sessionDoc()) as never);
    vi.mocked(SessionQueuedPrompt.find).mockReturnValue(detachedSession([]) as never);
    vi.mocked(SessionQueuedPrompt.updateOne).mockResolvedValue({ acknowledged: true } as never);
    vi.mocked(SessionQueuedPrompt.deleteOne).mockResolvedValue({ deletedCount: 1 } as never);
    vi.mocked(AcpMessage.find).mockReturnValue(messageRows([]) as never);
    vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined);
    vi.mocked(sessionService.addMessage).mockResolvedValue({} as never);
    vi.mocked(resolveSessionWorkspaceByDoc).mockResolvedValue(undefined);
  });

  it('T-PQD1: 取序（STEER 优先 + createdAt 升序 + _id 兜底）且每次仅认领一条', async () => {
    vi.mocked(SessionQueuedPrompt.findOneAndUpdate).mockReturnValueOnce(claimQuery(claimDoc()) as never);
    const claimed = await dispatcher.tryDispatch('sess-1', 'idle');
    expect(SessionQueuedPrompt.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(SessionQueuedPrompt.findOneAndUpdate).toHaveBeenCalledWith(
      { sessionId: 'sess-1', status: 'PENDING' },
      { $set: { status: 'DISPATCHING' } },
      { sort: { mode: -1, createdAt: 1, _id: 1 }, new: true },
    );
    expect(claimed).toMatchObject({ id: 'qp-1', status: 'DISPATCHING' });
  });

  it('T-PQD2: 并发双触发只下发一条（CAS 失败方幂等放弃）', async () => {
    vi.mocked(SessionQueuedPrompt.findOneAndUpdate)
      .mockReturnValueOnce(claimQuery(claimDoc()) as never)
      .mockReturnValueOnce(claimQuery(null) as never);
    await dispatcher.tryDispatch('sess-1', 'idle');
    dispatcher.releaseGate('sess-1');
    await dispatcher.tryDispatch('sess-1', 'explicit');
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
  });

  it('T-PQD3: 在途门控期间不再认领；状态事件/TTL 解除', async () => {
    vi.mocked(SessionQueuedPrompt.findOneAndUpdate).mockReturnValueOnce(claimQuery(claimDoc()) as never);
    await dispatcher.tryDispatch('sess-1', 'idle');
    expect(dispatcher.isGated('sess-1')).toBe(true);

    vi.mocked(SessionQueuedPrompt.findOneAndUpdate).mockClear();
    expect(await dispatcher.tryDispatch('sess-1', 'explicit')).toBeNull();
    expect(SessionQueuedPrompt.findOneAndUpdate).not.toHaveBeenCalled();

    dispatcher.onSessionStatus({ sessionId: 'sess-1', status: 'running' });
    expect(dispatcher.isGated('sess-1')).toBe(false);

    // TTL 兜底
    dispatcher.markInFlight('sess-1');
    const original = Date.now;
    Date.now = () => original() + DISPATCH_IN_FLIGHT_TTL_MS + 1;
    try {
      expect(dispatcher.isGated('sess-1')).toBe(false);
    } finally {
      Date.now = original;
    }
  });

  it('T-PQD4: 下发失败回退 PENDING（attempts+1）；≥3 终态 CANCELLED + queue:error', async () => {
    vi.mocked(SessionQueuedPrompt.findOneAndUpdate).mockReturnValue(claimQuery(claimDoc({ attempts: 0 })) as never);
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('controller offline'));
    await dispatcher.tryDispatch('sess-1', 'idle');
    expect(SessionQueuedPrompt.updateOne).toHaveBeenCalledWith(
      { _id: expect.anything(), sessionId: 'sess-1', status: 'DISPATCHING' },
      { $set: { status: 'PENDING', attempts: 1 } },
    );
    expect(sessionQueueService.publishError).not.toHaveBeenCalled();

    dispatcher.reset();
    vi.mocked(SessionQueuedPrompt.findOneAndUpdate).mockReturnValue(claimQuery(claimDoc({ attempts: 2 })) as never);
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('controller offline'));
    await dispatcher.tryDispatch('sess-1', 'idle');
    expect(SessionQueuedPrompt.updateOne).toHaveBeenLastCalledWith(
      { _id: expect.anything(), sessionId: 'sess-1', status: 'DISPATCHING' },
      { $set: { status: 'CANCELLED', attempts: 3, error: 'controller offline' } },
    );
    expect(sessionQueueService.publishError).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ queuedPromptId: 'qp-1', kind: 'dispatch_failed' }),
    );
  });

  it('T-PQD5: 滞留自愈——已落库（幂等键命中）补删不重发', async () => {
    vi.mocked(SessionQueuedPrompt.find).mockReturnValueOnce(
      detachedSession([claimDoc({ updatedAt: new Date(Date.now() - 120_000) })]) as never,
    );
    vi.mocked(AcpMessage.find).mockReturnValueOnce(
      messageRows([{ metadata: JSON.stringify({ parts: [], queuedPromptId: 'qp-1' }) }]) as never,
    );

    await dispatcher.recoverStaleDispatching('sess-1');

    expect(SessionQueuedPrompt.deleteOne).toHaveBeenCalledWith({
      _id: expect.anything(),
      sessionId: 'sess-1',
      status: 'DISPATCHING',
    });
    expect(SessionQueuedPrompt.updateOne).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-PQD6: 滞留自愈——未落库回退 PENDING；attempts=2 → CANCELLED + queue:error', async () => {
    vi.mocked(SessionQueuedPrompt.find)
      .mockReturnValueOnce(detachedSession([claimDoc({ attempts: 0 })]) as never)
      .mockReturnValueOnce(detachedSession([claimDoc({ attempts: 2, _id: oid('qp-2') })]) as never);
    vi.mocked(AcpMessage.find).mockReturnValue(messageRows([]) as never);

    await dispatcher.recoverStaleDispatching('sess-1');
    expect(SessionQueuedPrompt.updateOne).toHaveBeenCalledWith(
      { _id: expect.anything(), sessionId: 'sess-1', status: 'DISPATCHING' },
      { $set: { status: 'PENDING', attempts: 1 } },
    );

    await dispatcher.recoverStaleDispatching('sess-1');
    expect(SessionQueuedPrompt.updateOne).toHaveBeenLastCalledWith(
      { _id: expect.anything(), sessionId: 'sess-1', status: 'DISPATCHING' },
      { $set: { status: 'CANCELLED', attempts: 3, error: 'dispatch interrupted' } },
    );
    expect(sessionQueueService.publishError).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({ queuedPromptId: 'qp-2', kind: 'dispatch_failed' }),
    );
  });

  it('T-PQD7: 非 idling / 只读会话不派发；无可认领返回 null', async () => {
    vi.mocked(Session.findById).mockReturnValue(detachedSession(sessionDoc({ status: 'running' })) as never);
    expect(await dispatcher.tryDispatch('sess-1', 'explicit')).toBeNull();
    expect(SessionQueuedPrompt.findOneAndUpdate).not.toHaveBeenCalled();

    vi.mocked(Session.findById).mockReturnValue(detachedSession(sessionDoc()) as never);
    vi.mocked(sessionService.assertSessionWritable).mockRejectedValueOnce(new Error('session is ended'));
    expect(await dispatcher.tryDispatch('sess-1', 'explicit')).toBeNull();
    expect(SessionQueuedPrompt.findOneAndUpdate).not.toHaveBeenCalled();

    vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined);
    vi.mocked(SessionQueuedPrompt.findOneAndUpdate).mockReturnValueOnce(claimQuery(null) as never);
    expect(await dispatcher.tryDispatch('sess-1', 'explicit')).toBeNull();
  });

  it('T-PQD8: 恢复后仅复查不派发（PENDING 零认领零下发）', async () => {
    vi.mocked(SessionQueuedPrompt.find).mockReturnValue(detachedSession([]) as never);
    await dispatcher.recoverStaleDispatching('sess-1');
    expect(SessionQueuedPrompt.findOneAndUpdate).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('T-PQG4: 团队工作区派发经 runWithWorkspace 还原上下文（不误判只读）', async () => {
    vi.mocked(Session.findById).mockReturnValue(
      detachedSession(sessionDoc({ workspaceId: oid('ws-1') })) as never,
    );
    const workspace = {
      id: 'ws-1',
      tenantId: 'tenant-1',
      type: 'normal' as const,
      role: 'developer' as const,
      readOnly: false,
      globalWorkspaceId: 'ws-global',
    };
    vi.mocked(resolveSessionWorkspaceByDoc).mockResolvedValue(workspace as never);
    // 关键回归：可写判定必须看到会话工作区上下文（移除 runWithWorkspace 包裹即失败）
    vi.mocked(sessionService.assertSessionWritable).mockImplementation(async () => {
      expect(getWorkspaceContext()).toEqual(workspace);
    });
    vi.mocked(SessionQueuedPrompt.findOneAndUpdate).mockReturnValueOnce(claimQuery(claimDoc()) as never);

    const claimed = await dispatcher.tryDispatch('sess-1', 'idle');
    expect(claimed).toBeTruthy();
    expect(sessionService.assertSessionWritable).toHaveBeenCalledWith('sess-1', 'user-1');
    // runWithWorkspace 只在判定/下发异步链内生效，退出后不残留
    expect(getWorkspaceContext()).toBeUndefined();
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
  });

  it('T-PQG4c: 无 workspaceId 存量会话保持 {userId} 口径（不注入工作区上下文）', async () => {
    vi.mocked(Session.findById).mockReturnValue(detachedSession(sessionDoc({ workspaceId: null })) as never);
    vi.mocked(resolveSessionWorkspaceByDoc).mockResolvedValue(undefined as never);
    vi.mocked(sessionService.assertSessionWritable).mockImplementation(async () => {
      expect(getWorkspaceContext()).toBeUndefined();
    });
    vi.mocked(SessionQueuedPrompt.findOneAndUpdate).mockReturnValueOnce(claimQuery(claimDoc()) as never);

    await dispatcher.tryDispatch('sess-1', 'idle');
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
  });

  it('T-PQG4b: 工作区不可访问 → 不派发', async () => {
    vi.mocked(Session.findById).mockReturnValue(
      detachedSession(sessionDoc({ workspaceId: oid('ws-1') })) as never,
    );
    vi.mocked(resolveSessionWorkspaceByDoc).mockResolvedValue(null as never);
    expect(await dispatcher.tryDispatch('sess-1', 'idle')).toBeNull();
    expect(SessionQueuedPrompt.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('SessionQueueDispatcher 回滚在途写拦截（T-CKS3/G7）', () => {
  let dispatcher: SessionQueueDispatcher;

  beforeEach(() => {
    vi.clearAllMocks();
    dispatcher = new SessionQueueDispatcher();
    vi.mocked(Session.findById).mockReturnValue(detachedSession(sessionDoc()) as never);
    vi.mocked(SessionQueuedPrompt.find).mockReturnValue(detachedSession([]) as never);
    vi.mocked(AcpMessage.find).mockReturnValue(messageRows([]) as never);
    vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined);
    vi.mocked(resolveSessionWorkspaceByDoc).mockResolvedValue(undefined);
  });

  it('显式派发在锁存在时抛 REVERT_IN_PROGRESS，idle 边沿静默不派发', async () => {
    vi.mocked(checkpointService.isRevertInProgress).mockResolvedValue(true);

    await expect(dispatcher.tryDispatch('sess-1', 'explicit')).rejects.toMatchObject({
      code: 'REVERT_IN_PROGRESS',
      message: 'revert in progress',
    });
    await expect(dispatcher.tryDispatch('sess-1', 'idle')).resolves.toBeNull();
    expect(SessionQueuedPrompt.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('锁释放后恢复正常派发', async () => {
    vi.mocked(checkpointService.isRevertInProgress).mockResolvedValue(false);
    vi.mocked(SessionQueuedPrompt.findOneAndUpdate).mockReturnValueOnce(claimQuery(claimDoc()) as never);
    vi.mocked(SessionQueuedPrompt.deleteOne).mockResolvedValue({ deletedCount: 1 } as never);

    const claimed = await dispatcher.tryDispatch('sess-1', 'explicit');
    expect(claimed).not.toBeNull();
    expect(checkpointService.isRevertInProgress).toHaveBeenCalledWith('sess-1');
  });
});
