import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../session.js', () => ({
  sessionService: {
    addMessage: vi.fn(),
    getSessionStatusRaw: vi.fn(),
    isResumeInFlight: vi.fn(),
  },
}));

vi.mock('../harness-config.js', () => ({
  resolveCompactCommand: vi.fn(),
}));

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    findOne: vi.fn(),
  },
}));

vi.mock('../../models/acp-message.js', () => ({
  AcpMessage: {
    findOne: vi.fn(),
  },
}));

vi.mock('./interrupt-retry.js', () => ({
  scheduleInterruptionRetry: vi.fn(),
}));

vi.mock('./workflow-system-workspace.js', () => ({
  runWithInstanceSystemWorkspace: vi.fn(),
}));

import { logger as rootLogger } from '../../observability/logger.js';
import { createTestLogger } from '../../observability/testing.js';

const testLog = createTestLogger();
const childSpy = vi
  .spyOn(rootLogger, 'child')
  .mockImplementation((bindings) => testLog.logger.child(bindings));
const {
  compactCoordinator,
  getCompactFlowForTests,
} = await import('./compact.js');
childSpy.mockRestore();

import { sessionService } from '../session.js';
import { resolveCompactCommand } from '../harness-config.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { AcpMessage } from '../../models/acp-message.js';
import { scheduleInterruptionRetry } from './interrupt-retry.js';
import { runWithInstanceSystemWorkspace } from './workflow-system-workspace.js';
import { nodeSessionGate } from './node-session-gate.js';

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

function leanQuery(result: unknown) {
  return { lean: vi.fn().mockResolvedValue(result) } as never;
}

function makeNode(overrides: Record<string, unknown> = {}) {
  return {
    nodeId: 'n1',
    nodeKey: 'impl',
    type: 'AI',
    name: '实现',
    stage: '实现',
    status: 'REWORK',
    dependsOn: [],
    sessionId: 'sess-1',
    executionEpoch: 3,
    reworkCount: 0,
    ...overrides,
  };
}

function makeInstance(nodeOverrides: Record<string, unknown> = {}) {
  return {
    _id: oid('inst-1'),
    deletedAt: null,
    nodes: [makeNode(nodeOverrides)],
  };
}

function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function recordsFor(event: string) {
  return testLog.records.filter((record) => record.event === event);
}

function mockProofQuery(result: unknown) {
  const lean = vi.fn().mockResolvedValue(result);
  const limit = vi.fn().mockReturnValue({ lean });
  const select = vi.fn().mockReturnValue({ limit });
  const chain = { select, limit, lean };
  vi.mocked(AcpMessage.findOne).mockReturnValue(chain as never);
  return { chain, select, limit, lean };
}

const BASE_INPUT = {
  sessionId: 'sess-1',
  workflowInstanceId: 'inst-1',
  nodeId: 'n1',
  kind: 'rework' as const,
  acpServerType: 'opencode',
  followUp: { content: 'SECRET_FOLLOW_UP_PROMPT' },
};

describe('CompactCoordinator（Issue #946）', () => {
  const originalNode = {
    status: 'REWORK',
    sessionId: 'sess-1',
    executionEpoch: 3,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    testLog.reset();
    compactCoordinator.resetForTests();

    vi.mocked(resolveCompactCommand).mockResolvedValue('/compact-secret-command');
    vi.mocked(sessionService.addMessage).mockImplementation(async () => ({
      createdAt: new Date().toISOString(),
    }) as never);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');
    vi.mocked(sessionService.isResumeInFlight).mockReturnValue(false);
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeInstance(originalNode)) as never);
    vi.mocked(runWithInstanceSystemWorkspace).mockImplementation((async (
      _instanceId: string,
      fn: (pre: { exists: boolean }) => Promise<unknown>,
    ) => fn({ exists: true })) as never);
    vi.mocked(scheduleInterruptionRetry).mockResolvedValue({
      status: 'scheduled',
      executionEpoch: 3,
    } as never);
    mockProofQuery(null);
  });

  afterEach(() => {
    for (const record of testLog.records) {
      if (typeof record.event === 'string' && record.event.startsWith('compact')) {
        expect(record).toHaveProperty('workflowInstanceId');
        expect(typeof record.workflowInstanceId).toBe('string');
        expect(record).not.toHaveProperty('instanceId');
      }
    }
    compactCoordinator.resetForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('T-CMP1: 登记先于发送压缩指令；成功后进入 AWAITING_COMPACT_IDLE 并启动短兜底/TTL，日志字段统一 workflowInstanceId 且不含正文', async () => {
    const send = deferred<Record<string, unknown>>();
    vi.mocked(sessionService.addMessage).mockReturnValueOnce(send.promise as never);

    const pending = compactCoordinator.startCompactFlow(BASE_INPUT);
    await Promise.resolve();
    await Promise.resolve();

    // addMessage 尚未 resolve 时流程已登记并已布防短兜底
    const inFlightFlow = getCompactFlowForTests('sess-1');
    expect(inFlightFlow).not.toBeNull();
    expect(inFlightFlow?.phase).toBe('AWAITING_COMPACT_IDLE');
    expect(inFlightFlow?.workflowInstanceId).toBe('inst-1');
    expect(inFlightFlow?.compactIdleFallbackTimer).not.toBeNull();
    expect(inFlightFlow?.flowTtlTimer).not.toBeNull();
    expect(sessionService.addMessage).toHaveBeenCalledWith('sess-1', {
      direction: 'input',
      type: 'text',
      content: '/compact-secret-command',
    });

    send.resolve({ createdAt: new Date().toISOString() });
    await expect(pending).resolves.toBe(true);

    expect(resolveCompactCommand).toHaveBeenCalledWith('opencode');
    expect(recordsFor('compact-flow-registered')).toHaveLength(1);
    expect(recordsFor('compact-flow-registered')[0]).toEqual(
      expect.objectContaining({
        sessionId: 'sess-1',
        workflowInstanceId: 'inst-1',
        nodeId: 'n1',
        kind: 'rework',
      }),
    );
    const serialized = JSON.stringify(testLog.records);
    expect(serialized).not.toContain('SECRET_FOLLOW_UP_PROMPT');
    expect(serialized).not.toContain('/compact-secret-command');
    for (const record of recordsFor('compact-flow-registered')) {
      expect(record).not.toHaveProperty('instanceId');
    }
  });

  it('T-CMP2: 压缩指令发送失败 → 清理流程/定时器并返回 false，记录 compact-failed warn（含 workflowInstanceId）', async () => {
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('send failed'));

    await expect(compactCoordinator.startCompactFlow(BASE_INPUT)).resolves.toBe(false);

    expect(getCompactFlowForTests('sess-1')).toBeNull();
    const failed = recordsFor('compact-failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toEqual(
      expect.objectContaining({
        level: 'warn',
        workflowInstanceId: 'inst-1',
        sessionId: 'sess-1',
        nodeId: 'n1',
        err: expect.objectContaining({ message: 'send failed' }),
      }),
    );
    expect(JSON.stringify(failed[0])).not.toContain('/compact-secret-command');

    await vi.advanceTimersByTimeAsync(300_000);
    expect(sessionService.getSessionStatusRaw).not.toHaveBeenCalled();
  });

  it('T-CMP3: 同会话新流程取代旧流程 → compact-flow-superseded，旧定时器/迟到回调失效', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    const oldFlowId = getCompactFlowForTests('sess-1')?.flowId;

    await compactCoordinator.startCompactFlow({
      ...BASE_INPUT,
      kind: 'resume',
      followUp: { content: 'SECOND_FOLLOW_UP' },
    });

    expect(recordsFor('compact-flow-superseded')).toHaveLength(1);
    expect(recordsFor('compact-flow-superseded')[0]).toEqual(
      expect.objectContaining({
        sessionId: 'sess-1',
        workflowInstanceId: 'inst-1',
        flowId: oldFlowId,
      }),
    );
    expect(getCompactFlowForTests('sess-1')?.flowId).not.toBe(oldFlowId);

    // 旧流程 5s 兜底已取消，仅新流程兜底会触发一次
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('running');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessionService.getSessionStatusRaw).toHaveBeenCalledTimes(1);
    expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_COMPACT_IDLE');
  });

  it('T-CMP4: 压缩轮次 promptCompleted→idling（handleSessionIdled）经闸门复核绑定后下发后续提示词一次，启用完整 20s 观察窗口', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.clearAllMocks();
    vi.mocked(sessionService.addMessage).mockImplementation(async () => ({
      createdAt: new Date().toISOString(),
    }) as never);
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeInstance(originalNode)) as never);
    vi.mocked(runWithInstanceSystemWorkspace).mockImplementation((async (
      _instanceId: string,
      fn: (pre: { exists: boolean }) => Promise<unknown>,
    ) => fn({ exists: true })) as never);
    vi.mocked(sessionService.isResumeInFlight).mockReturnValue(false);
    vi.mocked(scheduleInterruptionRetry).mockResolvedValue({ status: 'scheduled', executionEpoch: 3 } as never);

    const consumed = await compactCoordinator.handleSessionIdled('sess-1');
    expect(consumed).toBe(true);

    expect(sessionService.addMessage).toHaveBeenCalledWith(
      'sess-1',
      { direction: 'input', type: 'text', content: 'SECRET_FOLLOW_UP_PROMPT' },
      undefined,
      {
        fence: {
          mode: 'active-retry',
          instanceId: 'inst-1',
          nodeId: 'n1',
          sessionId: 'sess-1',
          executionEpoch: 3,
        },
      },
    );
    const flow = getCompactFlowForTests('sess-1');
    expect(flow?.phase).toBe('AWAITING_FOLLOWUP_ACTIVITY');
    expect(flow?.compactIdleObserved).toBe(true);
    expect(flow?.followUpDispatched).toBe(true);
    expect(flow?.followUpDispatchedAt).toEqual(new Date('2026-01-01T00:00:00.000Z'));
    expect(flow?.activityWatchdogTimer).not.toBeNull();
    expect(flow?.compactIdleFallbackTimer).toBeNull();

    const dispatched = recordsFor('compact-followup-dispatched');
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toEqual(
      expect.objectContaining({
        sessionId: 'sess-1',
        workflowInstanceId: 'inst-1',
        nodeId: 'n1',
        flowId: flow?.flowId,
        phase: 'AWAITING_FOLLOWUP_ACTIVITY',
        viaIdleFallback: false,
      }),
    );
    expect(JSON.stringify(dispatched[0])).not.toContain('SECRET_FOLLOW_UP_PROMPT');
  });

  it('T-CMP5: 压缩 idle 与兜底竞争时后续提示词至多成功下发一次', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.clearAllMocks();
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeInstance(originalNode)) as never);
    vi.mocked(runWithInstanceSystemWorkspace).mockImplementation((async (
      _instanceId: string,
      fn: (pre: { exists: boolean }) => Promise<unknown>,
    ) => fn({ exists: true })) as never);
    vi.mocked(sessionService.isResumeInFlight).mockReturnValue(false);
    vi.mocked(scheduleInterruptionRetry).mockResolvedValue({ status: 'scheduled', executionEpoch: 3 } as never);
    const send = deferred<Record<string, unknown>>();
    vi.mocked(sessionService.addMessage).mockReturnValueOnce(send.promise as never);

    const p1 = compactCoordinator.handleSessionIdled('sess-1');
    const p2 = compactCoordinator.handleSessionIdled('sess-1');
    await Promise.resolve();
    await Promise.resolve();
    // 两条并发路径都已进入等待后续提示词阶段（一条在 addMessage，另一条等闸门）
    send.resolve({ createdAt: new Date().toISOString() });

    await expect(p1).resolves.toBe(true);
    await expect(p2).resolves.toBe(true);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    expect(recordsFor('compact-followup-dispatched')).toHaveLength(1);
    expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_FOLLOWUP_ACTIVITY');

    // 兜底已清除，不会再次下发
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
  });

  it('T-CMP6: 后续提示词轮次 idling → 清理流程并返回 false，交回既有停滞检测', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    await compactCoordinator.handleSessionIdled('sess-1');
    expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_FOLLOWUP_ACTIVITY');

    const consumed = await compactCoordinator.handleSessionIdled('sess-1');
    expect(consumed).toBe(false);
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-flow-cancelled').at(-1)).toEqual(
      expect.objectContaining({ sessionId: 'sess-1', reason: 'followup_idle' }),
    );
    // 流程已清理：观察定时器不再触发重试
    await vi.advanceTimersByTimeAsync(30_000);
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();
  });

  it('T-CMP7: 短兜底读到 idling 后下发后续提示词（viaIdleFallback=true）', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');

    await vi.advanceTimersByTimeAsync(4_999);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(sessionService.getSessionStatusRaw).toHaveBeenCalledWith('sess-1');
    expect(sessionService.addMessage).toHaveBeenCalledTimes(2);
    expect(vi.mocked(sessionService.addMessage).mock.calls[1]).toEqual([
      'sess-1',
      { direction: 'input', type: 'text', content: 'SECRET_FOLLOW_UP_PROMPT' },
      undefined,
      expect.objectContaining({ fence: expect.objectContaining({ mode: 'active-retry' }) }),
    ]);
    const fallbackLogs = recordsFor('compact-idle-fallback');
    expect(fallbackLogs).toContainEqual(
      expect.objectContaining({ action: 'dispatched' }),
    );
    expect(recordsFor('compact-followup-dispatched')[0]).toEqual(
      expect.objectContaining({ viaIdleFallback: true }),
    );
  });

  it('T-CMP8: 短兜底读到 running → 不提前下发，按兜底间隔重检（deferredReason=running）', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.getSessionStatusRaw)
      .mockResolvedValueOnce('running')
      .mockResolvedValueOnce('running')
      .mockResolvedValueOnce('idling');

    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_COMPACT_IDLE');
    expect(recordsFor('compact-idle-fallback')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'rescheduled',
          deferredReason: 'running',
        }),
      ]),
    );
    expect(recordsFor('compact-flow-cancelled')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(2);
    expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_FOLLOWUP_ACTIVITY');
  });

  it.each(['creating', 'connecting'])('T-CMP9: 短兜底读到未就绪 %s → 延后重检不清理，不提前下发', async (status) => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.getSessionStatusRaw)
      .mockResolvedValueOnce(status)
      .mockResolvedValueOnce('idling');

    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    expect(getCompactFlowForTests('sess-1')).not.toBeNull();
    expect(recordsFor('compact-idle-fallback')).toContainEqual(
      expect.objectContaining({ action: 'rescheduled', deferredReason: 'not_ready' }),
    );

    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(2);
  });

  it('T-CMP10: 短兜底读到 ended 且 resume 在途 → 延后重检不清理；无在途 ended/缺失 → 清理不补发不重试', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValueOnce('ended');
    vi.mocked(sessionService.isResumeInFlight).mockReturnValueOnce(true);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(getCompactFlowForTests('sess-1')).not.toBeNull();
    expect(recordsFor('compact-idle-fallback')).toContainEqual(
      expect.objectContaining({ action: 'rescheduled', deferredReason: 'resume_in_flight' }),
    );
    expect(recordsFor('compact-flow-cancelled')).toHaveLength(0);

    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValueOnce('ended');
    vi.mocked(sessionService.isResumeInFlight).mockReturnValueOnce(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-flow-cancelled').at(-1)).toEqual(
      expect.objectContaining({ reason: 'session_ended' }),
    );
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();

    // 会话缺失
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValueOnce(null);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-flow-cancelled').at(-1)).toEqual(
      expect.objectContaining({ reason: 'session_missing' }),
    );
  });

  it('T-CMP11: 压缩等待期裸 idling 重置完整短兜底窗口（不标记完成/不下发/不清理）', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');

    await vi.advanceTimersByTimeAsync(3_000);
    compactCoordinator.onSessionStatusEvent({
      sessionId: 'sess-1',
      status: 'idling',
      promptCompleted: false,
    });
    expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_COMPACT_IDLE');

    await vi.advanceTimersByTimeAsync(4_999);
    expect(sessionService.getSessionStatusRaw).not.toHaveBeenCalled();
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(sessionService.getSessionStatusRaw).toHaveBeenCalledTimes(1);
    expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_FOLLOWUP_ACTIVITY');
  });

  it('T-CMP12: 长压缩（15s）结束后实际下发时起算完整 20s 观察窗口（不因流程登记早而提前超时）', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.getSessionStatusRaw)
      .mockResolvedValueOnce('running')
      .mockResolvedValueOnce('running')
      .mockResolvedValueOnce('idling');
    vi.mocked(scheduleInterruptionRetry).mockResolvedValue({ status: 'scheduled', executionEpoch: 3 } as never);

    await vi.advanceTimersByTimeAsync(15_000);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(2);
    const flow = getCompactFlowForTests('sess-1');
    expect(flow?.followUpDispatchedAt).toEqual(new Date('2026-01-01T00:00:15.000Z'));

    await vi.advanceTimersByTimeAsync(19_999);
    expect(sessionService.getSessionStatusRaw).toHaveBeenCalledTimes(3);
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();
    expect(getCompactFlowForTests('sess-1')).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    expect(scheduleInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      trigger: 'IDLED',
      executionEpoch: 3,
    });
  });

  it('T-CMP13: 后续提示词下发后实时 running / requires_action 取消观察并清理，不重试；压缩阶段 running 被忽略', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    compactCoordinator.onSessionStatusEvent({ sessionId: 'sess-1', status: 'running' });
    expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_COMPACT_IDLE');

    await compactCoordinator.handleSessionIdled('sess-1');
    compactCoordinator.onSessionStatusEvent({ sessionId: 'sess-1', status: 'running' });
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-activity-observed').at(-1)).toEqual(
      expect.objectContaining({ source: 'running', workflowInstanceId: 'inst-1' }),
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();

    await compactCoordinator.startCompactFlow(BASE_INPUT);
    await compactCoordinator.handleSessionIdled('sess-1');
    compactCoordinator.onSessionStatusEvent({
      sessionId: 'sess-1',
      status: 'running',
      requiresAction: true,
    });
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-activity-observed').at(-1)).toEqual(
      expect.objectContaining({ source: 'requires_action' }),
    );
    await vi.advanceTimersByTimeAsync(30_000);
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();
  });

  it('T-CMP14: 观察超时 AcpMessage 主会话输出补证命中 → 取消观察不重试；查询过滤/下界/limit 正确', async () => {
    vi.mocked(sessionService.addMessage)
      .mockResolvedValueOnce({ createdAt: new Date().toISOString() } as never)
      .mockResolvedValueOnce({ createdAt: '2026-01-01T00:00:05.000Z' } as never);
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    await compactCoordinator.handleSessionIdled('sess-1');
    const proof = mockProofQuery({ _id: 'msg-proof' });

    await vi.advanceTimersByTimeAsync(20_000);

    const filter = vi.mocked(AcpMessage.findOne).mock.calls[0][0];
    expect(filter).toEqual({
      sessionId: 'sess-1',
      direction: 'output',
      subagentId: null,
      createdAt: { $gt: new Date('2026-01-01T00:00:05.000Z') },
      type: { $nin: ['notice', 'compaction', 'error', 'permission_request'] },
    });
    expect(proof.select).toHaveBeenCalledWith('_id');
    expect(proof.limit).toHaveBeenCalledWith(1);
    expect(recordsFor('compact-activity-observed').at(-1)).toEqual(
      expect.objectContaining({
        source: 'assistant_output_proof',
        workflowInstanceId: 'inst-1',
      }),
    );
    expect(recordsFor('compact-watchdog-timeout')).toHaveLength(0);
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();
    expect(getCompactFlowForTests('sess-1')).toBeNull();
  });

  it('T-CMP15: 观察超时补证未命中 → 闸门内捕获 executionEpoch，释放闸门后告警并调用 scheduleInterruptionRetry(IDLED)', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    await compactCoordinator.handleSessionIdled('sess-1');
    mockProofQuery(null);
    let gateHeldAtRetry: boolean | null = null;
    vi.mocked(scheduleInterruptionRetry).mockImplementation((async (args: {
      instanceId: string;
      nodeId: string;
      trigger: string;
      executionEpoch: number;
    }) => {
      gateHeldAtRetry = nodeSessionGate.isHeld(args.instanceId, args.nodeId);
      // 模拟真实 scheduleInterruptionRetry 内部再次申请同节点闸门：若调用方未脱离闸门 ALS 上下文会抛 re-entrant
      return await nodeSessionGate.runExclusive(args.instanceId, args.nodeId, async () => ({
        status: 'scheduled',
        executionEpoch: args.executionEpoch,
      }));
    }) as never);

    await vi.advanceTimersByTimeAsync(20_000);

    expect(gateHeldAtRetry).toBe(false);
    expect(scheduleInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      trigger: 'IDLED',
      executionEpoch: 3,
    });
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    const timeoutLog = recordsFor('compact-watchdog-timeout')[0];
    expect(timeoutLog).toEqual(
      expect.objectContaining({
        level: 'warn',
        workflowInstanceId: 'inst-1',
        sessionId: 'sess-1',
        nodeId: 'n1',
        waitMs: 20_000,
        retryAction: 'scheduled',
      }),
    );
    expect(typeof timeoutLog.proofQueryMs).toBe('number');
  });

  it('T-CMP16: 观察超时 scheduleInterruptionRetry 抛错 → 记录 error 级 compact-watchdog-timeout（带 err），无未处理拒绝', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    await compactCoordinator.handleSessionIdled('sess-1');
    mockProofQuery(null);
    vi.mocked(scheduleInterruptionRetry).mockRejectedValueOnce(new Error('retry boom'));

    await vi.advanceTimersByTimeAsync(20_000);

    expect(recordsFor('compact-watchdog-timeout')).toContainEqual(
      expect.objectContaining({
        level: 'error',
        workflowInstanceId: 'inst-1',
        err: expect.objectContaining({ message: 'retry boom' }),
      }),
    );
  });

  it('T-CMP17: 观察超时读取会话状态：running 视为活动；ended/缺失/disconnected 清理不重试', async () => {
    // running raw status
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    await compactCoordinator.handleSessionIdled('sess-1');
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValueOnce('running');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(recordsFor('compact-activity-observed').at(-1)).toEqual(
      expect.objectContaining({ source: 'running' }),
    );
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();

    for (const status of ['ended', null, 'disconnected'] as const) {
      testLog.reset();
      vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValueOnce(status as never);
      await compactCoordinator.startCompactFlow(BASE_INPUT);
      await compactCoordinator.handleSessionIdled('sess-1');
      await vi.advanceTimersByTimeAsync(20_000);
      expect(scheduleInterruptionRetry).not.toHaveBeenCalled();
      expect(getCompactFlowForTests('sess-1')).toBeNull();
      expect(recordsFor('compact-watchdog-timeout')).toHaveLength(0);
    }
  });

  it('T-CMP18: 观察超时读到 creating/connecting → 保持阶段并以兜底间隔重布防 reconcileActivityWatchdog（不调用 idle fallback/不重试）', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    await compactCoordinator.handleSessionIdled('sess-1');
    vi.mocked(sessionService.getSessionStatusRaw)
      .mockResolvedValueOnce('connecting')
      .mockResolvedValueOnce('creating')
      .mockResolvedValueOnce('running');

    await vi.advanceTimersByTimeAsync(20_000);
    expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_FOLLOWUP_ACTIVITY');
    expect(getCompactFlowForTests('sess-1')?.activityWatchdogTimer).not.toBeNull();
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();

    // 按短兜底间隔（5s）而非完整 20s 再次裁决
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_FOLLOWUP_ACTIVITY');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(recordsFor('compact-activity-observed').at(-1)).toEqual(
      expect.objectContaining({ source: 'running' }),
    );
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-idle-fallback')).toHaveLength(0);
  });

  it('T-CMP19: 绑定变化/节点非活跃/实例删除清理流程，不补发提示词、不触发重试', async () => {
    // 绑定变化
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.addMessage).mockClear();
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery(makeInstance({ sessionId: 'sess-other' })) as never,
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-flow-cancelled').at(-1)).toEqual(
      expect.objectContaining({ reason: 'binding_changed' }),
    );
    expect(scheduleInterruptionRetry).not.toHaveBeenCalled();

    // 节点非活跃
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.addMessage).mockClear();
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(
      leanQuery(makeInstance({ status: 'DONE' })) as never,
    );
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-flow-cancelled').at(-1)).toEqual(
      expect.objectContaining({ reason: 'node_inactive' }),
    );

    // 实例删除（system workspace 解析 exists:false）
    vi.mocked(WorkflowInstance.findOne).mockReturnValue(leanQuery(makeInstance(originalNode)) as never);
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.addMessage).mockClear();
    vi.mocked(runWithInstanceSystemWorkspace).mockResolvedValueOnce({ exists: false } as never);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sessionService.addMessage).not.toHaveBeenCalled();
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-idle-fallback').at(-1)).toEqual(
      expect.objectContaining({ action: 'cleaned' }),
    );
    expect(recordsFor('compact-flow-cancelled').at(-1)).toEqual(
      expect.objectContaining({ reason: 'instance_deleted' }),
    );
  });

  it('T-CMP20: 后续提示词发送失败 → 清理流程，释放闸门后以捕获 executionEpoch 触发既有重试并记录 compact-followup-send-failed', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('fenced out'));
    let gateHeldAtRetry: boolean | null = null;
    vi.mocked(scheduleInterruptionRetry).mockImplementation((async (args: {
      instanceId: string;
      nodeId: string;
      executionEpoch: number;
    }) => {
      gateHeldAtRetry = nodeSessionGate.isHeld(args.instanceId, args.nodeId);
      return await nodeSessionGate.runExclusive(args.instanceId, args.nodeId, async () => ({
        status: 'scheduled',
        executionEpoch: args.executionEpoch,
      }));
    }) as never);

    await expect(compactCoordinator.handleSessionIdled('sess-1')).resolves.toBe(true);

    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(gateHeldAtRetry).toBe(false);
    expect(scheduleInterruptionRetry).toHaveBeenCalledWith({
      instanceId: 'inst-1',
      nodeId: 'n1',
      sessionId: 'sess-1',
      trigger: 'IDLED',
      executionEpoch: 3,
    });
    const failedLog = recordsFor('compact-followup-send-failed')[0];
    expect(failedLog).toEqual(
      expect.objectContaining({
        level: 'warn',
        workflowInstanceId: 'inst-1',
        sessionId: 'sess-1',
        nodeId: 'n1',
        err: expect.objectContaining({ message: 'fenced out' }),
        retryAction: 'scheduled',
      }),
    );
    expect(JSON.stringify(failedLog)).not.toContain('SECRET_FOLLOW_UP_PROMPT');

    // 发送失败后的重试异常也不得抛未处理拒绝
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.addMessage).mockRejectedValueOnce(new Error('fenced again'));
    vi.mocked(scheduleInterruptionRetry).mockRejectedValueOnce(new Error('retry boom'));
    await expect(compactCoordinator.handleSessionIdled('sess-1')).resolves.toBe(true);
    expect(recordsFor('compact-followup-send-failed')).toContainEqual(
      expect.objectContaining({
        level: 'error',
        workflowInstanceId: 'inst-1',
        err: expect.objectContaining({ message: 'retry boom' }),
      }),
    );
  });

  it('T-CMP21: 极快 idling 早于引擎落库：通过 NodeSessionGate 等待转移临界区释放后复核最新状态再下发', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    const gateKeyInstance = 'inst-1';
    const gateKeyNode = 'n1';
    // 模拟引擎持闸门做转移落库；期间更新节点状态为 REWORK
    let releaseEngine!: () => void;
    let engineEntered = false;
    const engineGate = nodeSessionGate.runExclusive(gateKeyInstance, gateKeyNode, async () => {
      engineEntered = true;
      await new Promise<void>((resolve) => { releaseEngine = resolve; });
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(engineEntered).toBe(true);
      expect(nodeSessionGate.isHeld(gateKeyInstance, gateKeyNode)).toBe(true);

      // 引擎落库前：DB 仍为旧 DONE，流程必须等待落库完成后才读取
      vi.mocked(WorkflowInstance.findOne).mockReturnValue(
        leanQuery(makeInstance({ status: 'DONE' })) as never,
      );
      const consumedPromise = compactCoordinator.handleSessionIdled('sess-1');
      await vi.advanceTimersByTimeAsync(0);
      expect(sessionService.addMessage).toHaveBeenCalledTimes(1); // 仅压缩指令，尚未下发后续提示词

      // 落库完成 → 节点 REWORK 且绑定不变
      vi.mocked(WorkflowInstance.findOne).mockReturnValue(
        leanQuery(makeInstance({ status: 'REWORK' })) as never,
      );
      releaseEngine();
      await engineGate;
      await expect(consumedPromise).resolves.toBe(true);
      expect(sessionService.addMessage).toHaveBeenCalledTimes(2);
      expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_FOLLOWUP_ACTIVITY');
    } finally {
      if (releaseEngine) releaseEngine();
      await engineGate.catch(() => {});
    }
  });

  it('T-CMP21b: 引擎持有 NodeSessionGate 且 DB 仍旧状态时短兜底不误清理；释放并落库 REWORK 后后续提示词按序恰一次', async () => {
    let releaseEngine!: () => void;
    let engineEntered = false;
    const engineGate = nodeSessionGate.runExclusive('inst-1', 'n1', async () => {
      engineEntered = true;
      await new Promise<void>((resolve) => {
        releaseEngine = resolve;
      });
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(engineEntered).toBe(true);
      expect(nodeSessionGate.isHeld('inst-1', 'n1')).toBe(true);

      // 引擎 hook 尚未 finalize：DB 仍为旧状态 DONE
      vi.mocked(WorkflowInstance.findOne).mockReturnValue(
        leanQuery(makeInstance({ status: 'DONE' })) as never,
      );
      const send = deferred<Record<string, unknown>>();
      const addMessage = vi.mocked(sessionService.addMessage);
      addMessage.mockImplementationOnce(() => send.promise as never);
      addMessage.mockImplementation(async () => ({ createdAt: new Date().toISOString() }) as never);
      vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('idling');

      const startPromise = compactCoordinator.startCompactFlow(BASE_INPUT);
      await vi.advanceTimersByTimeAsync(0);
      expect(addMessage).toHaveBeenCalledTimes(1);

      // 短兜底窗口 >5s 触发，但流程仍处于引擎闸门临界区：等待落库，不得读到 DONE 误清理
      await vi.advanceTimersByTimeAsync(5_000);
      expect(getCompactFlowForTests('sess-1')).not.toBeNull();
      expect(getCompactFlowForTests('sess-1')?.phase).toBe('AWAITING_COMPACT_IDLE');
      expect(recordsFor('compact-flow-cancelled')).toHaveLength(0);
      expect(recordsFor('compact-idle-fallback')).toHaveLength(0);

      // 引擎落库 REWORK 后释放闸门；压缩指令 addMessage 随后返回
      vi.mocked(WorkflowInstance.findOne).mockReturnValue(
        leanQuery(makeInstance({ status: 'REWORK' })) as never,
      );
      releaseEngine();
      await engineGate;
      send.resolve({ createdAt: new Date().toISOString() });
      await expect(startPromise).resolves.toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);

      const flow = getCompactFlowForTests('sess-1');
      expect(flow?.phase).toBe('AWAITING_FOLLOWUP_ACTIVITY');
      expect(flow?.followUpDispatched).toBe(true);
      expect(recordsFor('compact-flow-cancelled')).toHaveLength(0);
      expect(addMessage).toHaveBeenCalledTimes(2);
      expect(addMessage.mock.calls[0][1]).toEqual(
        expect.objectContaining({ direction: 'input', content: '/compact-secret-command' }),
      );
      expect(addMessage.mock.calls[1][1]).toEqual(
        expect.objectContaining({ direction: 'input', content: 'SECRET_FOLLOW_UP_PROMPT' }),
      );
      expect(recordsFor('compact-followup-dispatched')).toHaveLength(1);
      // 后续轮次无活动也只应保持单次后续提示词
      await vi.advanceTimersByTimeAsync(20_000);
      expect(recordsFor('compact-followup-dispatched')).toHaveLength(1);
    } finally {
      if (releaseEngine) releaseEngine();
      await engineGate.catch(() => {});
    }
  });

  it('T-CMP21c: addMessage 期间流程已被取消时 startCompactFlow 返回 true 不误降级并记录 stale（含失败路径）', async () => {
    const send = deferred<Record<string, unknown>>();
    vi.mocked(sessionService.addMessage).mockReturnValueOnce(send.promise as never);
    const startPromise = compactCoordinator.startCompactFlow(BASE_INPUT);
    await vi.advanceTimersByTimeAsync(0);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);

    compactCoordinator.cancelFlowBySession('sess-1', 'node_restart');
    send.resolve({ createdAt: new Date().toISOString() });
    await expect(startPromise).resolves.toBe(true);

    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-flow-registered')).toHaveLength(0);
    expect(recordsFor('compact-flow-stale-after-send')).toHaveLength(1);
    expect(recordsFor('compact-flow-stale-after-send')[0]).toEqual(
      expect.objectContaining({
        level: 'warn',
        workflowInstanceId: 'inst-1',
        sessionId: 'sess-1',
        nodeId: 'n1',
        kind: 'rework',
        replacementFlowId: null,
        outcome: 'cancelled',
      }),
    );
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);

    // 失败路径同样不得返回 false 触发降级补发
    compactCoordinator.resetForTests();
    testLog.reset();
    const sendErr = deferred<Record<string, unknown>>();
    vi.mocked(sessionService.addMessage).mockReturnValueOnce(sendErr.promise as never);
    const failingStart = compactCoordinator.startCompactFlow(BASE_INPUT);
    await vi.advanceTimersByTimeAsync(0);
    compactCoordinator.onSessionRemoved('sess-1');
    sendErr.reject(new Error('send failed after cancel'));
    await expect(failingStart).resolves.toBe(true);
    expect(recordsFor('compact-failed').at(-1)).toEqual(
      expect.objectContaining({ workflowInstanceId: 'inst-1', replacementFlowId: null }),
    );
    expect(getCompactFlowForTests('sess-1')).toBeNull();
  });

  it('T-CMP21d: addMessage 期间流程被同会话新流程取代时 startCompactFlow 返回 true 且旧流程不再补发', async () => {
    const sendFirst = deferred<Record<string, unknown>>();
    vi.mocked(sessionService.addMessage)
      .mockReturnValueOnce(sendFirst.promise as never)
      .mockImplementation(async () => ({ createdAt: new Date().toISOString() }) as never);

    const firstStart = compactCoordinator.startCompactFlow(BASE_INPUT);
    await vi.advanceTimersByTimeAsync(0);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);

    await expect(
      compactCoordinator.startCompactFlow({
        ...BASE_INPUT,
        kind: 'resume',
        followUp: { content: 'SECOND_FOLLOW_UP' },
      }),
    ).resolves.toBe(true);
    const secondFlow = getCompactFlowForTests('sess-1');
    expect(secondFlow).not.toBeNull();
    expect(recordsFor('compact-flow-superseded')).toHaveLength(1);

    sendFirst.resolve({ createdAt: new Date().toISOString() });
    await expect(firstStart).resolves.toBe(true);
    expect(getCompactFlowForTests('sess-1')?.flowId).toBe(secondFlow?.flowId);
    expect(recordsFor('compact-flow-stale-after-send')).toHaveLength(1);
    expect(recordsFor('compact-flow-stale-after-send')[0]).toEqual(
      expect.objectContaining({
        workflowInstanceId: 'inst-1',
        outcome: 'superseded',
        replacementFlowId: secondFlow?.flowId,
      }),
    );
    expect(recordsFor('compact-flow-registered')).toHaveLength(1);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(2);
    expect(vi.mocked(sessionService.addMessage).mock.calls[1][1]).toEqual(
      expect.objectContaining({ content: '/compact-secret-command' }),
    );
  });

  it('T-CMP22: 生命周期清理：ended（resume 在途防御性延后）/removed/controlledStop/cancelBySession/cancelByInstance 清理定时器与条目，旧回调无效', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.isResumeInFlight).mockReturnValueOnce(true);
    compactCoordinator.onSessionEnded('sess-1');
    expect(getCompactFlowForTests('sess-1')).not.toBeNull();
    compactCoordinator.onSessionEnded('sess-1');
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-flow-cancelled').at(-1)).toEqual(
      expect.objectContaining({ reason: 'session_ended' }),
    );
    await vi.advanceTimersByTimeAsync(300_000);
    expect(sessionService.getSessionStatusRaw).not.toHaveBeenCalled();

    await compactCoordinator.startCompactFlow(BASE_INPUT);
    compactCoordinator.onSessionRemoved('sess-1');
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-flow-cancelled').at(-1)).toEqual(
      expect.objectContaining({ reason: 'session_removed' }),
    );

    await compactCoordinator.startCompactFlow(BASE_INPUT);
    compactCoordinator.onControlledStop('sess-1');
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-flow-cancelled').at(-1)).toEqual(
      expect.objectContaining({ reason: 'controlled_stop' }),
    );

    await compactCoordinator.startCompactFlow(BASE_INPUT);
    compactCoordinator.cancelFlowBySession('sess-1', 'node_restart');
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-flow-cancelled').at(-1)).toEqual(
      expect.objectContaining({ reason: 'node_restart' }),
    );

    await compactCoordinator.startCompactFlow(BASE_INPUT);
    compactCoordinator.cancelFlowsByInstance('inst-1', 'instance_deleted');
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-flow-cancelled').at(-1)).toEqual(
      expect.objectContaining({ reason: 'instance_deleted', workflowInstanceId: 'inst-1' }),
    );
    await vi.advanceTimersByTimeAsync(300_000);
    expect(sessionService.getSessionStatusRaw).not.toHaveBeenCalled();
  });

  it('T-CMP23: 流程 TTL 到期 → compact-suppression-expired warn + compact-flow-expired，清理条目与定时器', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValue('running');

    await vi.advanceTimersByTimeAsync(299_999);
    expect(getCompactFlowForTests('sess-1')).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    expect(getCompactFlowForTests('sess-1')).toBeNull();
    expect(recordsFor('compact-suppression-expired')).toHaveLength(1);
    expect(recordsFor('compact-suppression-expired')[0]).toEqual(
      expect.objectContaining({
        level: 'warn',
        workflowInstanceId: 'inst-1',
        sessionId: 'sess-1',
        nodeId: 'n1',
      }),
    );
    expect(recordsFor('compact-flow-expired')).toHaveLength(1);

    const callsAfterExpire = vi.mocked(sessionService.getSessionStatusRaw).mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(vi.mocked(sessionService.getSessionStatusRaw).mock.calls.length).toBe(callsAfterExpire);
  });

  it('T-CMP24: 异步回调均在目标实例系统工作区执行（传入 workflowInstanceId），错误日志统一不含 instanceId 字段', async () => {
    await compactCoordinator.startCompactFlow(BASE_INPUT);
    await compactCoordinator.handleSessionIdled('sess-1');
    vi.mocked(sessionService.getSessionStatusRaw).mockResolvedValueOnce('running');
    await vi.advanceTimersByTimeAsync(20_000);

    for (const call of vi.mocked(runWithInstanceSystemWorkspace).mock.calls) {
      expect(call[0]).toBe('inst-1');
    }
    for (const record of testLog.records) {
      if (typeof record.event === 'string' && record.event.startsWith('compact')) {
        expect(record).toHaveProperty('workflowInstanceId', 'inst-1');
        expect(record).not.toHaveProperty('instanceId');
      }
    }
  });
});
