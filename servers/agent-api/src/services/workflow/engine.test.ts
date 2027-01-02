import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: {
    findById: vi.fn(),
    findOne: vi.fn(),
  },
}));

import { workflowEngine, type WorkflowInstanceDoc, type WorkflowNodeDoc } from './engine.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { workflowConcurrencyScheduler } from './workflow-concurrency-scheduler.js';

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

function makeNode(overrides: Partial<WorkflowNodeDoc> = {}): WorkflowNodeDoc {
  return {
    nodeId: 'n1',
    nodeKey: 'n1',
    type: 'HUMAN',
    name: '节点1',
    stage: '阶段1',
    status: 'INITIALIZING',
    dependsOn: [],
    reworkCount: 0,
    ...overrides,
  };
}

function makeInstance(nodes: WorkflowNodeDoc[]): WorkflowInstanceDoc & { save: ReturnType<typeof vi.fn> } {
  return {
    _id: oid('inst-1'),
    userId: oid('user-1'),
    controllerId: oid('ctrl-1'),
    workspaceId: oid('ws-1'),
    configuredWorkflowId: oid('cfg-1'),
    name: 'demo-instance',
    nodes,
    currentNodeNames: [],
    blackboard: new Map<string, string>(),
    blackboardTrash: new Map<string, string>(),
    blackboardUpdatedAt: new Map<string, Date>(),
    save: vi.fn().mockResolvedValue(undefined),
  };
}

/** 线性链：n1(HUMAN) → n2(AI) → n3(AI) */
function linearInstance() {
  return makeInstance([
    makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'READY' }),
    makeNode({ nodeId: 'n2', nodeKey: 'n2', type: 'AI', name: '技术方案', status: 'INITIALIZING', dependsOn: ['n1'] }),
    makeNode({ nodeId: 'n3', nodeKey: 'n3', type: 'AI', name: '代码实现', status: 'INITIALIZING', dependsOn: ['n2'] }),
  ]);
}

const hooks = {
  onNodeStart: vi.fn(),
  onNodeRework: vi.fn(),
  onNodeResume: vi.fn(),
  onNodeDone: vi.fn(),
  onNodeRestart: vi.fn(),
};

function loadInstance(instance: ReturnType<typeof makeInstance>) {
  vi.mocked(WorkflowInstance.findById).mockResolvedValue(instance as never);
}

describe('WorkflowEngine.transition', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    workflowEngine.registerHooks(hooks);
  });

  it('E1: INITIALIZING→READY（上游未完成时 AI 节点仅就绪，不拉起会话）', async () => {
    const instance = linearInstance(); // n1 仍 READY（未 DONE）
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'start');

    expect(instance.nodes[1].status).toBe('READY');
    expect(hooks.onNodeStart).not.toHaveBeenCalled();
    expect(instance.save).toHaveBeenCalled();
  });

  it('E2: READY→RUNNING（全部上游 DONE），写入 startedAt 并触发会话 hook', async () => {
    const instance = linearInstance();
    instance.nodes[0].status = 'DONE';
    instance.nodes[1].status = 'READY';
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'start');

    const node = instance.nodes[1];
    expect(node.status).toBe('RUNNING');
    expect(node.startedAt).toBeInstanceOf(Date);
    expect(hooks.onNodeStart).toHaveBeenCalledWith(instance, node);
    expect(instance.currentNodeNames).toEqual(['技术方案']);
  });

  it('E3: RUNNING→DONE（complete）：产物写入黑板，触发下游 start 后再结束本会话', async () => {
    const instance = linearInstance();
    instance.nodes[0].status = 'DONE';
    instance.nodes[1].status = 'RUNNING';
    instance.nodes[1].sessionId = 'sess-2';
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'complete', {
      artifacts: [{ title: '技术方案文档', value: '方案内容' }],
    });

    const node = instance.nodes[1];
    expect(node.status).toBe('DONE');
    // 产物 key：{nodeId}-{nodeName}-产物-{title}
    expect(instance.blackboard.get('n2-技术方案-产物-技术方案文档')).toBe('方案内容');
    expect(instance.blackboardUpdatedAt.get('n2-技术方案-产物-技术方案文档')).toBeInstanceOf(Date);
    // 下游 n3 被接力拉起（INITIALIZING → RUNNING，因唯一上游已 DONE）
    expect(instance.nodes[2].status).toBe('RUNNING');
    expect(hooks.onNodeStart).toHaveBeenCalledWith(instance, instance.nodes[2]);
    // 先触发下游 start，再结束本会话
    expect(hooks.onNodeStart.mock.invocationCallOrder[0]).toBeLessThan(
      hooks.onNodeDone.mock.invocationCallOrder[0],
    );
    expect(hooks.onNodeDone).toHaveBeenCalledWith(instance, node);
    expect(instance.currentNodeNames).toEqual(['代码实现']);
  });

  it('E4: RUNNING→REJECT（reject 携带 reason）：写打回记录，触发全部直接上游 REWORK', async () => {
    const instance = linearInstance();
    instance.nodes[0].status = 'DONE';
    instance.nodes[1].status = 'RUNNING';
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'reject', { reason: '方案不完整', fromNodeId: 'n3' });

    const node = instance.nodes[1];
    expect(node.status).toBe('REJECT');
    expect(node.rejectInfo).toMatchObject({ reason: '方案不完整', fromNodeId: 'n3' });
    expect(node.rejectInfo?.at).toBeInstanceOf(Date);
    // 黑板打回记录
    const record = JSON.parse(instance.blackboard.get('打回-n2-1')!);
    expect(record).toMatchObject({ reason: '方案不完整', fromNodeId: 'n3' });
    // 上游 n1（DONE）进入 REWORK
    const upstream = instance.nodes[0];
    expect(upstream.status).toBe('REWORK');
    expect(upstream.reworkCount).toBe(1);
    expect(upstream.reworkedAt).toBeInstanceOf(Date);
    expect(hooks.onNodeRework).toHaveBeenCalledWith(
      instance,
      upstream,
      expect.objectContaining({ reason: '方案不完整', fromNodeId: 'n2' }),
    );
    expect(instance.currentNodeNames).toEqual([]);
  });

  it('E5: REJECT→RUNNING（resume）允许，并触发 onNodeResume', async () => {
    const instance = linearInstance();
    instance.nodes[1].status = 'REJECT';
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'resume');

    expect(instance.nodes[1].status).toBe('RUNNING');
    expect(hooks.onNodeResume).toHaveBeenCalledWith(instance, instance.nodes[1]);
  });

  it('T-CWF-ENG1: complete 清除节点 prefilledInput，其他事件不误清', async () => {
    const instance = linearInstance();
    instance.nodes[0].prefilledInput = 'Issue 预填';
    instance.nodes[0].status = 'READY';
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'start');
    expect(instance.nodes[0].prefilledInput).toBe('Issue 预填');

    instance.nodes[0].status = 'RUNNING';
    await workflowEngine.transition('inst-1', 'n1', 'complete', {
      artifacts: [{ title: '输入', value: '最终输入' }],
    });
    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[0].prefilledInput).toBeNull();
    expect(instance.blackboard.get('n1-需求-产物-输入')).toBe('最终输入');
  });

  it('T-CWF-ENG2: completeRework 清除 prefilledInput 且旧产物入垃圾桶逻辑不变', async () => {
    const instance = linearInstance();
    instance.nodes[0].prefilledInput = 'Issue 预填';
    instance.nodes[0].status = 'REWORK';
    instance.blackboard.set('n1-需求-产物-输入', '旧输入');
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'completeRework', {
      artifacts: [{ title: '输入', value: '新输入' }],
    });
    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[0].prefilledInput).toBeNull();
    expect(instance.blackboard.get('n1-需求-产物-输入')).toBe('新输入');
    expect(instance.blackboardTrash.get('n1-需求-产物-输入')).toBe('旧输入');
  });

  it('E6: REWORK→DONE（completeRework）：重置产物入垃圾桶，通知下游 REJECT 节点 resume', async () => {
    const instance = linearInstance();
    instance.nodes[0].status = 'REWORK';
    instance.nodes[0].reworkCount = 1;
    instance.nodes[1].status = 'REJECT';
    // n1 的旧产物
    instance.blackboard.set('n1-需求-产物-输入', '旧需求');
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'completeRework', {
      artifacts: [{ title: '输入', value: '新需求' }],
    });

    const node = instance.nodes[0];
    expect(node.status).toBe('DONE');
    // 旧产物入垃圾桶，新产物写入黑板
    expect(instance.blackboardTrash.get('n1-需求-产物-输入')).toBe('旧需求');
    expect(instance.blackboard.get('n1-需求-产物-输入')).toBe('新需求');
    // 下游 REJECT 节点被 resume
    expect(instance.nodes[1].status).toBe('RUNNING');
    expect(hooks.onNodeResume).toHaveBeenCalledWith(instance, instance.nodes[1]);
  });

  it('E7: READY/RUNNING/DONE→REWORK（收到打回）允许，reworkCount+1 并写 reworkedAt', async () => {
    for (const from of ['READY', 'RUNNING', 'DONE'] as const) {
      vi.clearAllMocks();
      const instance = linearInstance();
      instance.nodes[1].status = from;
      loadInstance(instance);

      await workflowEngine.transition('inst-1', 'n2', 'rework', { reason: 'r', fromNodeId: 'n3' });

      expect(instance.nodes[1].status).toBe('REWORK');
      expect(instance.nodes[1].reworkCount).toBe(1);
      expect(instance.nodes[1].reworkedAt).toBeInstanceOf(Date);
    }
  });

  it('E8: 非法转移一律拒绝并返回可读错误', async () => {
    const cases: Array<[string, string, string]> = [
      ['INITIALIZING', 'complete', '不允许'],
      ['READY', 'complete', '不允许'],
      ['DONE', 'resume', '不允许'],
      ['RUNNING', 'completeRework', '不允许'],
      ['REJECT', 'complete', '不允许'],
      ['DONE', 'start', '不允许'],
    ];
    for (const [status, event] of cases) {
      const instance = linearInstance();
      instance.nodes[1].status = status as WorkflowNodeDoc['status'];
      loadInstance(instance);
      await expect(
        workflowEngine.transition('inst-1', 'n2', event as never),
      ).rejects.toThrow(/不允许/);
    }
  });

  it('E9: 打回无依赖上游的首节点 → 拒绝并提示无上游可打回', async () => {
    const instance = linearInstance();
    instance.nodes[0].status = 'RUNNING';
    loadInstance(instance);

    await expect(
      workflowEngine.transition('inst-1', 'n1', 'reject', { reason: '重来' }),
    ).rejects.toThrow(/首节点|无上游/);
    expect(instance.nodes[0].status).toBe('RUNNING');
  });

  it('E16: REWORK→REJECT（返工中再次打回上游）：a→b→c 中 c 打回 b 后，b 可再打回 a', async () => {
    const instance = linearInstance();
    // 场景：n3 打回 n2 后，n2 处于 REWORK（reworkCount=1），n1 已 DONE
    instance.nodes[0].status = 'DONE';
    instance.nodes[1].status = 'REWORK';
    instance.nodes[1].reworkCount = 1;
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'reject', { reason: '需求本身有问题', fromNodeId: null });

    // n2：REWORK→REJECT，rejectInfo 覆盖为本次打回
    const node = instance.nodes[1];
    expect(node.status).toBe('REJECT');
    expect(node.rejectInfo).toMatchObject({ reason: '需求本身有问题', fromNodeId: null });
    // 黑板追加打回记录
    const record = JSON.parse(instance.blackboard.get('打回-n2-1')!);
    expect(record).toMatchObject({ reason: '需求本身有问题' });
    // 上游 n1（DONE）再次进入 REWORK
    const upstream = instance.nodes[0];
    expect(upstream.status).toBe('REWORK');
    expect(upstream.reworkCount).toBe(1);
    expect(hooks.onNodeRework).toHaveBeenCalledWith(
      instance,
      upstream,
      expect.objectContaining({ reason: '需求本身有问题', fromNodeId: 'n2' }),
    );
  });

  it('E17: 链式打回后 complete：下游仍为 REJECT 的节点随本节点完成而复工（流程不卡住）', async () => {
    const instance = linearInstance();
    // 场景：n3 打回 n2、n2 打回 n1 后，n1 返工完成使 n2 复工（RUNNING）；n3 仍为 REJECT
    instance.nodes[0].status = 'DONE';
    instance.nodes[1].status = 'RUNNING';
    instance.nodes[2].status = 'REJECT';
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'complete', {
      artifacts: [{ title: '方案', value: '修订版方案' }],
    });

    expect(instance.nodes[1].status).toBe('DONE');
    // 下游 REJECT 节点被 resume（而非 start，start 对 REJECT 非法会卡住流程）
    expect(instance.nodes[2].status).toBe('RUNNING');
    expect(hooks.onNodeResume).toHaveBeenCalledWith(instance, instance.nodes[2]);
    expect(hooks.onNodeDone).toHaveBeenCalledWith(instance, instance.nodes[1]);
  });

  it('E20: 多上游 REJECT：单个上游完成返工不提前 resume 下游，全部完成后才 resume', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'a', nodeKey: 'a', name: 'A', status: 'DONE' }),
      makeNode({ nodeId: 'b', nodeKey: 'b', name: 'B', status: 'DONE' }),
      makeNode({ nodeId: 'c', nodeKey: 'c', type: 'AI', name: 'C', status: 'RUNNING', dependsOn: ['a', 'b'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'c', 'reject', { reason: 'A/B 都不对', fromNodeId: 'c' });
    expect(instance.nodes[0].status).toBe('REWORK');
    expect(instance.nodes[1].status).toBe('REWORK');
    expect(instance.nodes[2].status).toBe('REJECT');

    // A 先完成返工：B 仍在返工，C 必须保持 REJECT，不得用 B 的旧产物提前复工
    await workflowEngine.transition('inst-1', 'a', 'completeRework', {});
    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[2].status).toBe('REJECT');
    expect(hooks.onNodeResume).not.toHaveBeenCalled();

    // B 完成返工：全部上游 DONE，C 才 resume
    await workflowEngine.transition('inst-1', 'b', 'completeRework', {});
    expect(instance.nodes[1].status).toBe('DONE');
    expect(instance.nodes[2].status).toBe('RUNNING');
    expect(hooks.onNodeResume).toHaveBeenCalledTimes(1);
    expect(hooks.onNodeResume).toHaveBeenCalledWith(instance, instance.nodes[2]);
  });

  it('E21: 扇出/扇入：completeRework 唤醒停在 READY 的下游，避免永久死锁', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'a', nodeKey: 'a', name: 'A', status: 'REWORK', reworkCount: 1 }),
      makeNode({ nodeId: 'b', nodeKey: 'b', type: 'AI', name: 'B', status: 'REJECT', dependsOn: ['a'] }),
      makeNode({ nodeId: 'c', nodeKey: 'c', type: 'AI', name: 'C', status: 'READY', dependsOn: ['a', 'd'] }),
      makeNode({ nodeId: 'd', nodeKey: 'd', name: 'D', status: 'DONE' }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'a', 'completeRework', {});

    expect(instance.nodes[0].status).toBe('DONE');
    // B 由 REJECT 复工；C 由 READY 激活（上游 A/D 均 DONE）
    expect(instance.nodes[1].status).toBe('RUNNING');
    expect(instance.nodes[2].status).toBe('RUNNING');
    expect(hooks.onNodeResume).toHaveBeenCalledWith(instance, instance.nodes[1]);
    expect(hooks.onNodeStart).toHaveBeenCalledWith(instance, instance.nodes[2]);
  });

  it('E22: complete 跳过已激活的兄弟下游，不对 RUNNING/DONE 节点重复 start', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'a', nodeKey: 'a', type: 'AI', name: 'A', status: 'RUNNING' }),
      makeNode({ nodeId: 'b', nodeKey: 'b', type: 'AI', name: 'B', status: 'RUNNING', dependsOn: ['a'] }),
      makeNode({ nodeId: 'c', nodeKey: 'c', type: 'AI', name: 'C', status: 'DONE', dependsOn: ['a'] }),
    ]);
    loadInstance(instance);

    await expect(workflowEngine.transition('inst-1', 'a', 'complete', {})).resolves.toBeDefined();

    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[1].status).toBe('RUNNING');
    expect(instance.nodes[2].status).toBe('DONE');
    // 仅 B/C 均未被重复 start
    expect(hooks.onNodeStart).not.toHaveBeenCalled();
  });

  it('E23: REWORK 故障恢复：fail→resumeFailed 回到 REWORK，可 completeRework 闭环', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'a', nodeKey: 'a', name: 'A', status: 'REWORK', reworkCount: 1, sessionId: 'sess-a' }),
      makeNode({ nodeId: 'b', nodeKey: 'b', type: 'AI', name: 'B', status: 'REJECT', dependsOn: ['a'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'a', 'fail', { reason: '会话异常结束', source: 'SESSION_STUCK' });
    expect(instance.nodes[0].status).toBe('FAILED');

    await workflowEngine.transition('inst-1', 'a', 'resumeFailed', {});
    // 存在 REJECT 下游 = 仍在返工周期，恢复到 REWORK 而非 RUNNING
    expect(instance.nodes[0].status).toBe('REWORK');
    expect(instance.nodes[0].failInfo).toBeNull();

    await workflowEngine.transition('inst-1', 'a', 'completeRework', {});
    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[1].status).toBe('RUNNING');
    expect(hooks.onNodeResume).toHaveBeenCalledWith(instance, instance.nodes[1]);
  });

  it('E24: REWORK 故障恢复：restart 保留返工态，随后 completeRework 正常闭环', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'a', nodeKey: 'a', type: 'AI', name: 'A', status: 'FAILED', sessionId: 'sess-a' }),
      makeNode({ nodeId: 'b', nodeKey: 'b', type: 'AI', name: 'B', status: 'REJECT', dependsOn: ['a'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'a', 'restart', {});

    expect(instance.nodes[0].status).toBe('REWORK');
    expect(hooks.onNodeRestart).toHaveBeenCalledWith(instance, instance.nodes[0], expect.objectContaining({ retiredSessionId: 'sess-a', newExecutionEpoch: 1 }));

    await workflowEngine.transition('inst-1', 'a', 'completeRework', {});
    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[1].status).toBe('RUNNING');
  });

  it('E25: 打回穿透 FLAG：A→FLAG→B 中 B 打回触发 A 返工，A 完成后 FLAG 透传恢复 B', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'a', nodeKey: 'a', name: 'A', status: 'DONE', sessionId: 'sess-a' }),
      makeNode({ nodeId: 'f', nodeKey: 'f', type: 'FLAG', name: '里程碑', status: 'DONE', dependsOn: ['a'] }),
      makeNode({ nodeId: 'b', nodeKey: 'b', type: 'AI', name: 'B', status: 'RUNNING', dependsOn: ['f'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'b', 'reject', { reason: '上游产出有问题', fromNodeId: 'b' });

    // FLAG 不进入 REWORK（无会话无法完成），而是复位等待上游返工后再次透传
    expect(instance.nodes[1].status).toBe('INITIALIZING');
    expect(instance.nodes[0].status).toBe('REWORK');
    expect(instance.nodes[2].status).toBe('REJECT');
    expect(hooks.onNodeRework).toHaveBeenCalledTimes(1);
    expect(hooks.onNodeRework).toHaveBeenCalledWith(
      instance,
      instance.nodes[0],
      expect.objectContaining({ reason: '上游产出有问题', fromNodeId: 'b' }),
    );

    await workflowEngine.transition('inst-1', 'a', 'completeRework', {});

    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[1].status).toBe('DONE');
    expect(instance.nodes[2].status).toBe('RUNNING');
    expect(hooks.onNodeResume).toHaveBeenCalledWith(instance, instance.nodes[2]);
  });

  it('E26: 打回链路只有 FLAG 且无可返工真实上游 → 清晰报错且状态不变', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'f', nodeKey: 'f', type: 'FLAG', name: '起始里程碑', status: 'DONE' }),
      makeNode({ nodeId: 'b', nodeKey: 'b', type: 'AI', name: 'B', status: 'RUNNING', dependsOn: ['f'] }),
    ]);
    loadInstance(instance);

    await expect(
      workflowEngine.transition('inst-1', 'b', 'reject', { reason: '无法返工', fromNodeId: 'b' }),
    ).rejects.toThrow(/FLAG|真实上游/);

    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[1].status).toBe('RUNNING');
    expect(instance.blackboard.size).toBe(0);
  });

  it('E27: 返工故障恢复穿透 FLAG：A→FLAG→B 中 resumeFailed 回到 REWORK 并可闭环', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'a', nodeKey: 'a', name: 'A', status: 'FAILED', reworkCount: 1, sessionId: 'sess-a' }),
      makeNode({ nodeId: 'f', nodeKey: 'f', type: 'FLAG', name: '里程碑', status: 'INITIALIZING', dependsOn: ['a'] }),
      makeNode({ nodeId: 'b', nodeKey: 'b', type: 'AI', name: 'B', status: 'REJECT', dependsOn: ['f'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'a', 'resumeFailed', {});

    // 直接下游只有 FLAG（INITIALIZING），必须穿透才能发现 B=REJECT
    expect(instance.nodes[0].status).toBe('REWORK');

    await workflowEngine.transition('inst-1', 'a', 'completeRework', {});
    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[1].status).toBe('DONE');
    expect(instance.nodes[2].status).toBe('RUNNING');
    expect(hooks.onNodeResume).toHaveBeenCalledWith(instance, instance.nodes[2]);
  });

  it('E28: 返工故障恢复穿透 FLAG：restart 同样回到 REWORK 并可闭环', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'a', nodeKey: 'a', type: 'AI', name: 'A', status: 'FAILED', reworkCount: 1, sessionId: 'sess-a' }),
      makeNode({ nodeId: 'f', nodeKey: 'f', type: 'FLAG', name: '里程碑', status: 'INITIALIZING', dependsOn: ['a'] }),
      makeNode({ nodeId: 'b', nodeKey: 'b', type: 'AI', name: 'B', status: 'REJECT', dependsOn: ['f'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'a', 'restart', {});

    expect(instance.nodes[0].status).toBe('REWORK');
    expect(hooks.onNodeRestart).toHaveBeenCalledWith(instance, instance.nodes[0], expect.objectContaining({ retiredSessionId: 'sess-a', newExecutionEpoch: 1 }));

    await workflowEngine.transition('inst-1', 'a', 'completeRework', {});
    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[1].status).toBe('DONE');
    expect(instance.nodes[2].status).toBe('RUNNING');
  });

  it('E29: 返工故障恢复穿透多级 FLAG：A→F1→F2→B 仍能识别 B=REJECT', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'a', nodeKey: 'a', name: 'A', status: 'FAILED', reworkCount: 1, sessionId: 'sess-a' }),
      makeNode({ nodeId: 'f1', nodeKey: 'f1', type: 'FLAG', name: '里程碑1', status: 'INITIALIZING', dependsOn: ['a'] }),
      makeNode({ nodeId: 'f2', nodeKey: 'f2', type: 'FLAG', name: '里程碑2', status: 'INITIALIZING', dependsOn: ['f1'] }),
      makeNode({ nodeId: 'b', nodeKey: 'b', type: 'AI', name: 'B', status: 'REJECT', dependsOn: ['f2'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'a', 'resumeFailed', {});
    expect(instance.nodes[0].status).toBe('REWORK');

    await workflowEngine.transition('inst-1', 'a', 'completeRework', {});
    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[1].status).toBe('DONE');
    expect(instance.nodes[2].status).toBe('DONE');
    expect(instance.nodes[3].status).toBe('RUNNING');
  });

  it('E10: 多上游汇合：部分上游 DONE 时不 RUNNING，全部 DONE 才 READY→RUNNING', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'DONE' }),
      makeNode({ nodeId: 'n2', nodeKey: 'n2', type: 'AI', name: '方案', status: 'RUNNING' }),
      makeNode({ nodeId: 'n3', nodeKey: 'n3', type: 'AI', name: '联调', status: 'INITIALIZING', dependsOn: ['n1', 'n2'] }),
    ]);
    loadInstance(instance);

    // 部分上游 DONE：仅就绪
    await workflowEngine.transition('inst-1', 'n3', 'start');
    expect(instance.nodes[2].status).toBe('READY');
    expect(hooks.onNodeStart).not.toHaveBeenCalled();

    // 另一上游完成 → 级联触发 n3 start → RUNNING
    await workflowEngine.transition('inst-1', 'n2', 'complete', {});
    expect(instance.nodes[2].status).toBe('RUNNING');
    expect(hooks.onNodeStart).toHaveBeenCalledWith(instance, instance.nodes[2]);
  });

  it('E11: FLAG 节点收到上游完成事件即透传到下游，自身 DONE 且不产生会话', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'DONE' }),
      makeNode({ nodeId: 'f1', nodeKey: 'f1', type: 'FLAG', name: '里程碑', status: 'INITIALIZING', dependsOn: ['n1'] }),
      makeNode({ nodeId: 'n2', nodeKey: 'n2', type: 'AI', name: '收尾', status: 'INITIALIZING', dependsOn: ['f1'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'f1', 'start');

    expect(instance.nodes[1].status).toBe('DONE');
    // FLAG 不触发会话 hook；下游 AI 节点被接力
    expect(hooks.onNodeStart).toHaveBeenCalledTimes(1);
    expect(hooks.onNodeStart).toHaveBeenCalledWith(instance, instance.nodes[2]);
    expect(hooks.onNodeStart).not.toHaveBeenCalledWith(instance, instance.nodes[1]);
    expect(instance.nodes[2].status).toBe('RUNNING');
  });

  it('E12: 并行分支两个节点同时 RUNNING，currentNodeNames 含两个节点名', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'DONE' }),
      makeNode({ nodeId: 'n2', nodeKey: 'n2', type: 'AI', name: '前端实现', status: 'INITIALIZING', dependsOn: ['n1'] }),
      makeNode({ nodeId: 'n3', nodeKey: 'n3', type: 'AI', name: '后端实现', status: 'INITIALIZING', dependsOn: ['n1'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'start');
    await workflowEngine.transition('inst-1', 'n3', 'start');

    expect(instance.nodes[1].status).toBe('RUNNING');
    expect(instance.nodes[2].status).toBe('RUNNING');
    expect(instance.currentNodeNames).toEqual(expect.arrayContaining(['前端实现', '后端实现']));
    expect(instance.currentNodeNames).toHaveLength(2);
  });

  it('reject 可通过 targetNodeIds 限定返工的上游（默认全部直接上游）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'DONE' }),
      makeNode({ nodeId: 'n2', nodeKey: 'n2', type: 'AI', name: '方案', status: 'DONE' }),
      makeNode({ nodeId: 'n3', nodeKey: 'n3', type: 'AI', name: '评审', status: 'DONE' }),
      makeNode({ nodeId: 'n4', nodeKey: 'n4', type: 'AI', name: '实现', status: 'RUNNING', dependsOn: ['n1', 'n2', 'n3'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n4', 'reject', { reason: '方案有问题', targetNodeIds: ['n2'] });

    expect(instance.nodes[3].status).toBe('REJECT');
    expect(instance.nodes[1].status).toBe('REWORK');
    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.nodes[2].status).toBe('DONE');
  });

  it('E13: RUNNING→FAILED（fail 携带 reason/source）：写 failInfo，阻断流程（下游不激活）', async () => {
    const instance = linearInstance();
    instance.nodes[0].status = 'DONE';
    instance.nodes[1].status = 'RUNNING';
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'fail', {
      reason: '缺少关键信息，无法继续',
      source: 'LLM_REPORTED',
    });

    const node = instance.nodes[1];
    expect(node.status).toBe('FAILED');
    expect(node.failInfo).toMatchObject({ reason: '缺少关键信息，无法继续', source: 'LLM_REPORTED' });
    expect(node.failInfo?.at).toBeInstanceOf(Date);
    // 阻断：下游保持 INITIALIZING，不触发任何会话 hook
    expect(instance.nodes[2].status).toBe('INITIALIZING');
    expect(hooks.onNodeStart).not.toHaveBeenCalled();
    expect(instance.currentNodeNames).toEqual([]);
    expect(instance.save).toHaveBeenCalled();
  });

  it('E14: FAILED→RUNNING（resumeFailed）：清 failInfo；非 FAILED 状态拒绝', async () => {
    const instance = linearInstance();
    instance.nodes[1].status = 'FAILED';
    instance.nodes[1].failInfo = { reason: 'r', source: 'LLM_REPORTED', at: new Date() };
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'resumeFailed');

    expect(instance.nodes[1].status).toBe('RUNNING');
    expect(instance.nodes[1].failInfo).toBeNull();
    expect(instance.currentNodeNames).toEqual(['技术方案']);

    // 非 FAILED 状态拒绝 resumeFailed
    for (const status of ['RUNNING', 'DONE', 'READY'] as const) {
      const inst2 = linearInstance();
      inst2.nodes[1].status = status;
      loadInstance(inst2);
      await expect(workflowEngine.transition('inst-1', 'n2', 'resumeFailed')).rejects.toThrow(/不允许/);
    }
  });

  it('E15: 非 RUNNING 状态调 fail 拒绝', async () => {
    for (const status of ['READY', 'DONE', 'FAILED', 'REJECT'] as const) {
      const instance = linearInstance();
      instance.nodes[1].status = status;
      loadInstance(instance);
      await expect(
        workflowEngine.transition('inst-1', 'n2', 'fail', { reason: 'r' }),
      ).rejects.toThrow(/不允许/);
    }
  });

  it('R-9: 同实例并发 transition 在领域层串行化，第二次读取到已落库状态并拒绝', async () => {
    let persisted = linearInstance();
    persisted.nodes[0].status = 'RUNNING';
    vi.mocked(WorkflowInstance.findById).mockImplementation((async () => {
      const snapshot = makeInstance(persisted.nodes.map((n) => ({ ...n })));
      snapshot.save.mockImplementation(async () => {
        // 放大持久化窗口，暴露并发读改写
        await new Promise((resolve) => setTimeout(resolve, 20));
        persisted = makeInstance(snapshot.nodes.map((n) => ({ ...n })));
      });
      return snapshot as never;
    }) as never);

    const results = await Promise.allSettled([
      workflowEngine.transition('inst-1', 'n1', 'complete'),
      workflowEngine.transition('inst-1', 'n1', 'complete'),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(persisted.nodes[0].status).toBe('DONE');
  });

  it('实例或节点不存在时拒绝', async () => {
    vi.mocked(WorkflowInstance.findById).mockResolvedValue(null as never);
    await expect(workflowEngine.transition('inst-x', 'n1', 'start')).rejects.toThrow(/实例不存在/);

    const instance = linearInstance();
    loadInstance(instance);
    await expect(workflowEngine.transition('inst-1', 'ghost', 'start')).rejects.toThrow(/不存在节点/);
  });

  it('R1: restart 允许 RUNNING/REWORK/FAILED→RUNNING，清失败/打回标记并触发 onNodeRestart', async () => {
    const instance = linearInstance();
    instance.nodes[1].status = 'RUNNING';
    instance.nodes[1].sessionId = 'sess-2';
    instance.nodes[1].failInfo = { reason: 'r', source: 'LLM_REPORTED', at: new Date() };
    instance.nodes[1].rejectInfo = { reason: 'r', fromNodeId: null, at: new Date() };
    instance.nodes[1].retryCount = 3;
    instance.nodes[1].nextRetryAt = new Date();
    instance.nodes[1].retryPhase = 'SCHEDULED';
    instance.nodes[1].retryDeadlineAt = new Date();
    instance.nodes[1].retryTrigger = 'ENDED';
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'restart', {});

    const node = instance.nodes[1];
    expect(node.status).toBe('RUNNING');
    expect(node.failInfo).toBeNull();
    expect(node.rejectInfo).toBeNull();
    // 重试字段全部复位（替换旧 fallbackSent=false 用例）
    expect(node.retryCount).toBe(0);
    expect(node.nextRetryAt).toBeNull();
    expect(node.retryPhase).toBeNull();
    expect(node.retryDeadlineAt).toBeNull();
    expect(node.retryTrigger).toBeNull();
    expect(hooks.onNodeRestart).toHaveBeenCalledWith(instance, node, expect.objectContaining({ retiredSessionId: 'sess-2', newExecutionEpoch: 1 }));
    expect(instance.currentNodeNames).toEqual(['技术方案']);
  });

  it('R2: restart 允许 FAILED/REWORK 起点（清 failInfo 后 RUNNING）', async () => {
    for (const from of ['FAILED', 'REWORK'] as const) {
      vi.clearAllMocks();
      const instance = linearInstance();
      instance.nodes[1].status = from;
      instance.nodes[1].failInfo = { reason: 'r', source: 'SESSION_STUCK', at: new Date() };
      loadInstance(instance);

      await workflowEngine.transition('inst-1', 'n2', 'restart', {});

      expect(instance.nodes[1].status).toBe('RUNNING');
      expect(instance.nodes[1].failInfo).toBeNull();
      expect(hooks.onNodeRestart).toHaveBeenCalled();
    }
  });

  it('R3: restart 非法状态（INITIALIZING/READY/DONE/REJECT）拒绝', async () => {
    for (const status of ['INITIALIZING', 'READY', 'DONE', 'REJECT'] as const) {
      const instance = linearInstance();
      instance.nodes[1].status = status;
      loadInstance(instance);
      await expect(workflowEngine.transition('inst-1', 'n2', 'restart', {})).rejects.toThrow(/不允许/);
    }
  });

  it('R4: restart 携带 agentConfig 时更新节点快照', async () => {
    const instance = linearInstance();
    instance.nodes[1].status = 'RUNNING';
    instance.nodes[1].agentConfig = {
      acpServerType: 'old-harness',
      modeId: null,
      modelId: null,
      initNewWorktree: false,
    };
    loadInstance(instance);

    const newAgentConfig = {
      acpServerType: 'new-harness',
      modeId: 'mode-1',
      modelId: 'model-1',
      initNewWorktree: true,
    };

    await workflowEngine.transition('inst-1', 'n2', 'restart', { agentConfig: newAgentConfig });

    const node = instance.nodes[1];
    expect(node.status).toBe('RUNNING');
    expect(node.agentConfig).toEqual(newAgentConfig);
    expect(hooks.onNodeRestart).toHaveBeenCalledWith(instance, node, expect.objectContaining({ agentConfig: newAgentConfig }));
  });

  it('已删除实例（deletedAt 非空）拒绝一切转移', async () => {
    const instance = linearInstance();
    instance.nodes[1].status = 'RUNNING';
    instance.deletedAt = new Date();
    loadInstance(instance);

    await expect(workflowEngine.transition('inst-1', 'n2', 'complete', {})).rejects.toThrow(/已删除/);
    expect(instance.nodes[1].status).toBe('RUNNING');
  });

  it('E18: 转移记录最后执行节点（级联末位为准）：complete 有下游时为下游节点', async () => {
    const instance = linearInstance();
    instance.nodes[0].status = 'DONE';
    instance.nodes[1].status = 'RUNNING';
    loadInstance(instance);

    // n2 complete → 下游 n3 start（AI，上游全 DONE → RUNNING）→ lastNode = n3
    await workflowEngine.transition('inst-1', 'n2', 'complete', {});

    expect(instance.lastNodeName).toBe('代码实现');
    expect(instance.lastNodeStatus).toBe('RUNNING');
  });

  it('E19: 终端 complete 的 lastNode 为自身 DONE；reject 级联后 lastNode 为上游 REWORK', async () => {
    // 终端节点 complete → lastNode = 自身 DONE
    const inst1 = linearInstance();
    inst1.nodes[0].status = 'DONE';
    inst1.nodes[1].status = 'DONE';
    inst1.nodes[2].status = 'RUNNING';
    loadInstance(inst1);
    await workflowEngine.transition('inst-1', 'n3', 'complete', {});
    expect(inst1.lastNodeName).toBe('代码实现');
    expect(inst1.lastNodeStatus).toBe('DONE');

    // n2 reject → 级联 n1 REWORK → lastNode = n1 REWORK
    const inst2 = linearInstance();
    inst2.nodes[0].status = 'DONE';
    inst2.nodes[1].status = 'RUNNING';
    loadInstance(inst2);
    await workflowEngine.transition('inst-1', 'n2', 'reject', { reason: '方案不完整' });
    expect(inst2.lastNodeName).toBe('需求');
    expect(inst2.lastNodeStatus).toBe('REWORK');
  });
});

describe('WorkflowEngine 工作流完成判定', () => {
  const finishHooks = { onNodeStart: vi.fn(), onNodeDone: vi.fn(), onWorkflowFinished: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    workflowEngine.registerHooks(finishHooks);
  });

  it('全部节点 DONE 时写入 finishedAt 并只触发一次完成 hook（级联 FLAG 亦然）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'DONE' }),
      makeNode({ nodeId: 'n2', nodeKey: 'n2', type: 'AI', name: '方案', status: 'RUNNING', dependsOn: ['n1'] }),
      makeNode({ nodeId: 'n3', nodeKey: 'n3', type: 'FLAG', name: '收尾', status: 'INITIALIZING', dependsOn: ['n2'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'complete');

    expect(instance.nodes.every((n) => n.status === 'DONE')).toBe(true);
    expect(instance.finishedAt).toBeInstanceOf(Date);
    expect(finishHooks.onWorkflowFinished).toHaveBeenCalledTimes(1);
  });

  it('未全部 DONE 时不写 finishedAt、不触发完成 hook', async () => {
    const instance = linearInstance();
    instance.nodes[1].status = 'RUNNING';
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'complete');

    expect(instance.finishedAt).toBeUndefined();
    expect(finishHooks.onWorkflowFinished).not.toHaveBeenCalled();
  });

  it('已标记完成（finishedAt 非空）时不重复触发', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'RUNNING' }),
    ]);
    instance.finishedAt = new Date('2026-10-01');
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'complete');

    expect(finishHooks.onWorkflowFinished).not.toHaveBeenCalled();
  });
});

describe('WorkflowEngine.onNodesTransitioned', () => {
  const transitionedHooks = {
    onNodeStart: vi.fn(),
    onNodeDone: vi.fn(),
    onNodesTransitioned: vi.fn(),
    onWorkflowFinished: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    workflowEngine.registerHooks(transitionedHooks);
  });

  it('E-CR1: complete 级联下游 start 均进 changes（event 取级联事件）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'RUNNING' }),
      makeNode({ nodeId: 'n2', nodeKey: 'n2', name: '下游', status: 'INITIALIZING', dependsOn: ['n1'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'complete');

    expect(transitionedHooks.onNodesTransitioned).toHaveBeenCalledTimes(1);
    const [, changes] = transitionedHooks.onNodesTransitioned.mock.calls[0];
    expect(changes).toEqual([
      expect.objectContaining({ node: expect.objectContaining({ nodeId: 'n1', status: 'DONE' }), event: 'complete' }),
      expect.objectContaining({ node: expect.objectContaining({ nodeId: 'n2', status: 'RUNNING' }), event: 'start' }),
    ]);
  });

  it('E-CR2: reject 级联上游 rework 均进 changes', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'DONE' }),
      makeNode({ nodeId: 'n2', nodeKey: 'n2', name: '评审', status: 'RUNNING', dependsOn: ['n1'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'reject', { reason: '不合格', fromNodeId: 'n2' });

    const [, changes] = transitionedHooks.onNodesTransitioned.mock.calls[0];
    expect(changes).toEqual([
      expect.objectContaining({ node: expect.objectContaining({ nodeId: 'n1', status: 'REWORK' }), event: 'rework' }),
      expect.objectContaining({ node: expect.objectContaining({ nodeId: 'n2', status: 'REJECT' }), event: 'reject' }),
    ]);
  });

  it('E-CR3: 状态未变化时不触发（上游未完成，start READY→READY）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n0', nodeKey: 'n0', name: '起点', status: 'INITIALIZING' }),
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'READY', dependsOn: ['n0'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'start');

    expect(instance.nodes[1].status).toBe('READY');
    expect(transitionedHooks.onNodesTransitioned).not.toHaveBeenCalled();
  });

  it('E-CR4: hook 抛错不影响 transition 返回值', async () => {
    transitionedHooks.onNodesTransitioned.mockImplementationOnce(() => {
      throw new Error('github down');
    });
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'RUNNING' }),
    ]);
    loadInstance(instance);

    await expect(workflowEngine.transition('inst-1', 'n1', 'complete')).resolves.toMatchObject({
      nodeId: 'n1',
      status: 'DONE',
    });
  });

  it('E-CR5: onNodesTransitioned 先于 onWorkflowFinished 触发', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'RUNNING' }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'complete');

    const order = transitionedHooks.onNodesTransitioned.mock.invocationCallOrder[0];
    const finishOrder = transitionedHooks.onWorkflowFinished.mock.invocationCallOrder[0];
    expect(order).toBeLessThan(finishOrder);
  });
});

// ---------------------------------------------------------------------------
// 中断自动重试：retryExhausted 状态机与重试字段复位（T-ENG1~7）
// ---------------------------------------------------------------------------

describe('WorkflowEngine retry transitions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    workflowEngine.registerHooks(hooks);
  });

  function retryNode(overrides: Partial<WorkflowNodeDoc> = {}) {
    return makeNode({
      nodeId: 'n1',
      nodeKey: 'n1',
      type: 'AI',
      name: '执行',
      status: 'RUNNING',
      sessionId: 'sess-1',
      retryCount: 10,
      nextRetryAt: new Date(),
      retryPhase: 'RECONNECTING',
      retryDeadlineAt: new Date(),
      retryTrigger: 'ENDED',
      ...overrides,
    });
  }

  it('T-ENG1: retryExhausted：RUNNING→RETRY_FAILED，来源 RETRY_EXHAUSTED，保留 retryCount、清调度字段', async () => {
    const instance = makeInstance([retryNode()]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'retryExhausted', { reason: '重试用尽' });

    const node = instance.nodes[0];
    expect(node.status).toBe('RETRY_FAILED');
    expect(node.failInfo).toMatchObject({ reason: '重试用尽', source: 'RETRY_EXHAUSTED' });
    expect(node.retryCount).toBe(10);
    expect(node.nextRetryAt).toBeNull();
    expect(node.retryPhase).toBeNull();
    expect(node.retryDeadlineAt).toBeNull();
    expect(node.retryTrigger).toBeNull();
    expect(instance.lastNodeStatus).toBe('RETRY_FAILED');
  });

  it('T-ENG2: retryExhausted：REWORK→RETRY_FAILED', async () => {
    const instance = makeInstance([retryNode({ status: 'REWORK' })]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'retryExhausted', { reason: 'r' });

    expect(instance.nodes[0].status).toBe('RETRY_FAILED');
  });

  it('T-ENG3: retryExhausted 从 DONE/FAILED/RETRY_FAILED 拒绝', async () => {
    for (const from of ['DONE', 'FAILED', 'RETRY_FAILED'] as const) {
      const instance = makeInstance([retryNode({ status: from })]);
      loadInstance(instance);
      await expect(workflowEngine.transition('inst-1', 'n1', 'retryExhausted', { reason: 'r' })).rejects.toThrow(
        /不允许执行/,
      );
    }
  });

  it('T-ENG4: resumeFailed：RETRY_FAILED→RUNNING，failInfo 清空，5 个重试字段全部复位', async () => {
    const instance = makeInstance([retryNode({ status: 'RETRY_FAILED', failInfo: { reason: 'r', source: 'RETRY_EXHAUSTED', at: new Date() } })]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'resumeFailed');

    const node = instance.nodes[0];
    expect(node.status).toBe('RUNNING');
    expect(node.failInfo).toBeNull();
    expect(node.retryCount).toBe(0);
    expect(node.nextRetryAt).toBeNull();
    expect(node.retryPhase).toBeNull();
    expect(node.retryDeadlineAt).toBeNull();
    expect(node.retryTrigger).toBeNull();
  });

  it('T-ENG5: restart：RETRY_FAILED→RUNNING，重试字段复位', async () => {
    const instance = makeInstance([
      retryNode({ status: 'RETRY_FAILED', failInfo: { reason: 'r', source: 'RETRY_EXHAUSTED', at: new Date() } }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'restart', {});

    const node = instance.nodes[0];
    expect(node.status).toBe('RUNNING');
    expect(node.retryCount).toBe(0);
    expect(node.retryPhase).toBeNull();
    expect(hooks.onNodeRestart).toHaveBeenCalled();
  });

  it('T-ENG6: complete/completeRework/reject/rework/resume 各自复位重试字段（表驱动）', async () => {
    type Case = { event: Parameters<typeof workflowEngine.transition>[2]; from: string; prepare?: (i: ReturnType<typeof makeInstance>) => void };
    const cases: Case[] = [
      {
        event: 'complete',
        from: 'RUNNING',
        prepare: (instance) => {
          instance.nodes.push(makeNode({ nodeId: 'n2', nodeKey: 'n2', name: '下游', status: 'INITIALIZING', dependsOn: ['n1'] }));
        },
      },
      { event: 'completeRework', from: 'REWORK' },
      {
        event: 'reject',
        from: 'RUNNING',
        prepare: (instance) => {
          instance.nodes[0].dependsOn = ['n2'];
          instance.nodes.push(makeNode({ nodeId: 'n2', nodeKey: 'n2', name: '上游', status: 'DONE' }));
        },
      },
      {
        event: 'rework',
        from: 'DONE',
        prepare: () => undefined,
      },
      {
        event: 'resume',
        from: 'REJECT',
        prepare: () => undefined,
      },
    ];

    for (const testCase of cases) {
      const instance = makeInstance([retryNode({ status: testCase.from, retryCount: 4 })]);
      testCase.prepare?.(instance);
      loadInstance(instance);

      await workflowEngine.transition('inst-1', 'n1', testCase.event, { reason: 'r' });

      const node = instance.nodes[0];
      expect(node.retryCount, `${testCase.event} 复位 retryCount`).toBe(0);
      expect(node.nextRetryAt, `${testCase.event} 清 nextRetryAt`).toBeNull();
      expect(node.retryPhase, `${testCase.event} 清 retryPhase`).toBeNull();
      expect(node.retryDeadlineAt, `${testCase.event} 清 retryDeadlineAt`).toBeNull();
      expect(node.retryTrigger, `${testCase.event} 清 retryTrigger`).toBeNull();
    }
  });

  it('T-ENG7: fail 保留 retryCount、只清调度字段', async () => {
    const instance = makeInstance([retryNode({ retryCount: 3 })]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'fail', { reason: 'r', source: 'LLM_REPORTED' });

    const node = instance.nodes[0];
    expect(node.status).toBe('FAILED');
    expect(node.retryCount).toBe(3);
    expect(node.nextRetryAt).toBeNull();
    expect(node.retryPhase).toBeNull();
    expect(node.retryDeadlineAt).toBeNull();
    expect(node.retryTrigger).toBeNull();
  });

  it('T-ENG-C1: fail 允许 REWORK → FAILED（接续收敛），透传 source 并保留 retryCount', async () => {
    const instance = makeInstance([
      retryNode({
        status: 'REWORK',
        retryCount: 2,
        retryPhase: 'SCHEDULED',
        retryTrigger: 'IDLED',
        retryDeadlineAt: new Date(),
        nextRetryAt: new Date(),
      }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'fail', {
      reason: '控制器不可用',
      source: 'CONTROLLER_UNAVAILABLE',
    });

    const node = instance.nodes[0];
    expect(node.status).toBe('FAILED');
    expect(node.failInfo).toMatchObject({ reason: '控制器不可用', source: 'CONTROLLER_UNAVAILABLE' });
    expect(node.retryCount).toBe(2);
    expect(node.nextRetryAt).toBeNull();
    expect(node.retryPhase).toBeNull();
    expect(node.retryDeadlineAt).toBeNull();
    expect(node.retryTrigger).toBeNull();
  });

  it('T-ENG-C1b: fail 仍拒绝 DONE/READY', async () => {
    for (const status of ['DONE', 'READY']) {
      const instance = makeInstance([retryNode({ status })]);
      loadInstance(instance);
      await expect(
        workflowEngine.transition('inst-1', 'n1', 'fail', { reason: 'r' }),
      ).rejects.toThrow('不允许执行');
    }
  });

  it('T-MNF1: fail 携带 source=MANUAL（RUNNING/REWORK→FAILED，清调度字段、保留 retryCount/sessionId）', async () => {
    for (const status of ['RUNNING', 'REWORK'] as const) {
      const instance = makeInstance([
        retryNode({
          status,
          retryCount: 3,
          retryPhase: 'SCHEDULED',
          retryTrigger: 'ENDED',
          retryDeadlineAt: new Date(),
          nextRetryAt: new Date(),
        }),
      ]);
      loadInstance(instance);

      await workflowEngine.transition('inst-1', 'n1', 'fail', {
        reason: '人工标记失败',
        source: 'MANUAL',
      });

      const node = instance.nodes[0];
      expect(node.status, `${status}→FAILED`).toBe('FAILED');
      expect(node.failInfo).toMatchObject({ reason: '人工标记失败', source: 'MANUAL' });
      expect(node.failInfo?.at).toBeInstanceOf(Date);
      expect(node.retryCount).toBe(3);
      expect(node.nextRetryAt).toBeNull();
      expect(node.retryPhase).toBeNull();
      expect(node.retryDeadlineAt).toBeNull();
      expect(node.retryTrigger).toBeNull();
      // 保留 sessionId：服务层转移后凭此中断会话，详情仍可只读回看
      expect(node.sessionId).toBe('sess-1');
    }
  });
});

// ---------------------------------------------------------------------------
// 落库原子性与孤儿会话回收（#773 / 工作流耐用性）
// ---------------------------------------------------------------------------

describe('WorkflowEngine 落库原子性与孤儿会话', () => {
  const atomicHooks = {
    onNodeStart: vi.fn(),
    onNodeDone: vi.fn(),
    onNodeSessionOrphaned: vi.fn(),
    onNodesTransitioned: vi.fn(),
    onWorkflowFinished: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    atomicHooks.onNodeSessionOrphaned.mockResolvedValue(undefined);
    workflowEngine.registerHooks(atomicHooks);
  });

  it('E-ATOM1: onNodeDone 抛错不阻断完成落库，finishedAt 已随转移持久化', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'RUNNING' }),
    ]);
    loadInstance(instance);
    atomicHooks.onNodeDone.mockRejectedValueOnce(new Error('close session failed'));

    await expect(workflowEngine.transition('inst-1', 'n1', 'complete')).resolves.toMatchObject({
      nodeId: 'n1',
      status: 'DONE',
    });

    expect(instance.nodes[0].status).toBe('DONE');
    expect(instance.finishedAt).toBeInstanceOf(Date);
    expect(instance.save).toHaveBeenCalled();
    expect(atomicHooks.onNodesTransitioned).toHaveBeenCalledTimes(1);
    expect(atomicHooks.onWorkflowFinished).toHaveBeenCalledTimes(1);
  });

  it('E-ATOM2: reject 的打回记录不再单独 save（单次落库）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'DONE' }),
      makeNode({ nodeId: 'n2', nodeKey: 'n2', name: '评审', status: 'RUNNING', dependsOn: ['n1'] }),
    ]);
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n2', 'reject', { reason: '不合格', fromNodeId: 'n2' });

    expect([...instance.blackboard.keys()].some((k) => k.startsWith('打回-n2-'))).toBe(true);
    expect(instance.save).toHaveBeenCalledTimes(1);
  });

  it('E-ATOM3: completeRework 的旧产物清理不再逐 key save（单轮仅引擎落库）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'REWORK' }),
    ]);
    instance.blackboard.set('n1-需求-产物-输入', '旧产物A');
    instance.blackboard.set('n1-需求-产物-补充', '旧产物B');
    loadInstance(instance);

    await workflowEngine.transition('inst-1', 'n1', 'completeRework', {
      artifacts: [{ title: '输入', value: '新产物' }],
    });

    expect(instance.blackboardTrash.has('n1-需求-产物-输入')).toBe(true);
    expect(instance.blackboardTrash.has('n1-需求-产物-补充')).toBe(true);
    // 引擎中间落库 + 最终落库各一次，旧实现会额外按产物 key 逐次 save
    expect(instance.save.mock.calls.length).toBeLessThanOrEqual(2);
    expect(instance.blackboard.get('n1-需求-产物-输入')).toBe('新产物');
  });

  it('E-ATOM4: save 前抛错时 best-effort 关闭本次新建会话（不误伤既有会话）', async () => {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', name: '需求', status: 'DONE' }),
      makeNode({
        nodeId: 'n2',
        nodeKey: 'n2',
        type: 'AI',
        name: '技术方案',
        status: 'READY',
        dependsOn: ['n1'],
        sessionId: 'sess-old',
      }),
    ]);
    loadInstance(instance);
    atomicHooks.onNodeStart.mockImplementationOnce(async (_i, node: WorkflowNodeDoc) => {
      node.sessionId = 'sess-new';
    });
    instance.save.mockRejectedValueOnce(new Error('mongo down'));
    // 清理复核：DB 中只有既有会话（新建会话未落库）；前 2 次为级联预读 + 闸门内正式读取同一实例
    let findCall = 0;
    vi.mocked(WorkflowInstance.findById).mockImplementation((() => {
      findCall += 1;
      if (findCall <= 2) return Promise.resolve(instance);
      return Promise.resolve({
        lean: async () => ({ nodes: [{ nodeId: 'n2', sessionId: 'sess-old' }] }),
      });
    }) as never);

    await expect(workflowEngine.transition('inst-1', 'n2', 'start')).rejects.toThrow('mongo down');

    expect(atomicHooks.onNodeSessionOrphaned).toHaveBeenCalledWith(instance, ['sess-new']);
  });
});


describe('WorkflowEngine T-WCQ-ENG 并发门控 / 排队 / 继承 / 释放 / 回滚', () => {
  const now = new Date('2026-12-23T10:00:00.000Z');

  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    workflowEngine.registerHooks(hooks);
  });

  function aiInstance(nodeOverrides: Partial<WorkflowNodeDoc> = {}, instanceOverrides: Partial<WorkflowInstanceDoc> = {}) {
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', type: 'HUMAN', name: '需求', status: 'DONE' }),
      makeNode({
        nodeId: 'n2',
        nodeKey: 'n2',
        type: 'AI',
        name: 'AI节点',
        status: 'READY',
        dependsOn: ['n1'],
        ...nodeOverrides,
      }),
    ]);
    Object.assign(instance, instanceOverrides);
    return instance;
  }

  it('T-WCQ-ENG1: start 门控 QUEUED 落库意图且不触发 hook；复用已有 claim 时保留 claim 字段', async () => {
    const gate = vi.spyOn(workflowConcurrencyScheduler, 'gateControlledActivation');
    gate.mockResolvedValueOnce({
      outcome: 'QUEUED',
      controllerId: 'ctrl-1',
      queueSeq: 5,
      queuedAt: now,
      queueQueuedAt: now,
      reuseExisting: false,
      queueClaimedAt: null,
      queueClaimExpiresAt: null,
      queueClaimToken: null,
    });
    const instance = aiInstance();
    loadInstance(instance);
    await workflowEngine.transition('inst-1', 'n2', 'start');
    expect(instance.nodes[1].status).toBe('QUEUED');
    expect(instance.nodes[1].queueIntent).toBe('START');
    expect(instance.nodes[1].queueTargetStatus).toBe('RUNNING');
    expect(instance.queueSeq).toBe(5);
    expect(instance.queueClaimedAt).toBeNull();
    expect(hooks.onNodeStart).not.toHaveBeenCalled();

    gate.mockResolvedValueOnce({
      outcome: 'QUEUED',
      controllerId: 'ctrl-1',
      queueSeq: 7,
      queuedAt: now,
      queueQueuedAt: now,
      reuseExisting: true,
      queueClaimedAt: now,
      queueClaimExpiresAt: new Date(now.getTime() + 120000),
      queueClaimToken: 'token-keep',
    });
    const claimed = aiInstance();
    loadInstance(claimed);
    await workflowEngine.transition('inst-1', 'n2', 'start');
    expect(claimed.queueSeq).toBe(7);
    expect(claimed.queueClaimedAt).toEqual(now);
    expect(claimed.queueClaimToken).toBe('token-keep');
  });

  it('T-WCQ-ENG2: 获取槽位、继承与 QUEUED→运行恢复', async () => {
    const gate = vi.spyOn(workflowConcurrencyScheduler, 'gateControlledActivation');
    gate.mockResolvedValueOnce({
      outcome: 'ACQUIRED',
      controllerId: 'ctrl-1',
      acquiredAt: now,
      activeWorkflowCount: 1,
      maxConcurrentWorkflows: 2,
    });
    const instance = aiInstance();
    loadInstance(instance);
    await workflowEngine.transition('inst-1', 'n2', 'start');
    expect(instance.nodes[1].status).toBe('RUNNING');
    expect(instance.concurrencySlotHeld).toBe(true);
    expect(hooks.onNodeStart).toHaveBeenCalled();

    gate.mockResolvedValueOnce({ outcome: 'INHERIT' });
    const inheritInstance = aiInstance({ status: 'READY' }, { concurrencySlotHeld: true });
    inheritInstance.nodes[0].status = 'DONE';
    loadInstance(inheritInstance);
    await workflowEngine.transition('inst-1', 'n2', 'start');
    expect(inheritInstance.nodes[1].status).toBe('RUNNING');
  });

  it('T-WCQ-ENG3: complete 后整次级联无活跃受控节点才释放槽位并清理队列字段、锁外 wake', async () => {
    const wake = vi.spyOn(workflowConcurrencyScheduler, 'wake').mockImplementation(() => undefined);
    const instance = aiInstance(
      { status: 'RUNNING', sessionId: 's1' },
      {
        concurrencySlotHeld: true,
        concurrencySlotAcquiredAt: now,
        queueControllerId: 'ctrl-1',
        queueSeq: 9,
        queueQueuedAt: now,
      },
    );
    loadInstance(instance);
    await workflowEngine.transition('inst-1', 'n2', 'complete', { artifacts: [{ title: 'r', value: 'v' }] });
    expect(instance.nodes[1].status).toBe('DONE');
    expect(instance.concurrencySlotHeld).toBe(false);
    expect(instance.queueSeq).toBeNull();
    expect(instance.queueControllerId).toBeNull();
    expect(wake).toHaveBeenCalledWith('ctrl-1');
  });

  it('T-WCQ-ENG4: FLAG 穿透继承槽位不释放；rework 入队不计数不触发 hook', async () => {
    const gate = vi.spyOn(workflowConcurrencyScheduler, 'gateControlledActivation');
    gate.mockResolvedValue({ outcome: 'INHERIT' });
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', type: 'AI', name: 'AI1', status: 'RUNNING', sessionId: 's1' }),
      makeNode({ nodeId: 'f', nodeKey: 'f', type: 'FLAG', name: 'FLAG', status: 'INITIALIZING', dependsOn: ['n1'] }),
      makeNode({ nodeId: 'n2', nodeKey: 'n2', type: 'AI', name: 'AI2', status: 'INITIALIZING', dependsOn: ['f'] }),
    ]);
    Object.assign(instance, { concurrencySlotHeld: true });
    loadInstance(instance);
    await workflowEngine.transition('inst-1', 'n1', 'complete');
    expect(instance.nodes[1].status).toBe('DONE');
    expect(instance.nodes[2].status).toBe('RUNNING');
    expect(instance.concurrencySlotHeld).toBe(true);

    gate.mockResolvedValue({
      outcome: 'QUEUED',
      controllerId: 'ctrl-1',
      queueSeq: 2,
      queuedAt: now,
      queueQueuedAt: now,
      reuseExisting: false,
      queueClaimedAt: null,
      queueClaimExpiresAt: null,
      queueClaimToken: null,
    });
    const reworkInstance = aiInstance({ status: 'DONE' }, { concurrencySlotHeld: false });
    loadInstance(reworkInstance);
    await workflowEngine.transition('inst-1', 'n2', 'rework', { reason: '原因A', fromNodeId: 'n3' });
    expect(reworkInstance.nodes[1].status).toBe('QUEUED');
    expect(reworkInstance.nodes[1].queueIntent).toBe('REWORK');
    expect(reworkInstance.nodes[1].queueReworkReason).toBe('原因A');
    expect(reworkInstance.nodes[1].reworkCount).toBe(0);
    expect(reworkInstance.nodes[1].reworkedAt).toBeUndefined();
    expect(hooks.onNodeRework).not.toHaveBeenCalled();
  });

  it('T-WCQ-ENG5: QUEUED(REWORK) 二次打回仅覆盖上下文且保持原位不计数', async () => {
    const gate = vi.spyOn(workflowConcurrencyScheduler, 'gateControlledActivation');
    const instance = makeInstance([
      makeNode({
        nodeId: 'n1',
        nodeKey: 'n1',
        type: 'AI',
        name: 'AI1',
        status: 'QUEUED',
        queueIntent: 'REWORK',
        queueTargetStatus: 'REWORK',
        queueReworkReason: '原因A',
        queueReworkFromNodeId: 'h2',
        queuedAt: now,
      }),
      makeNode({ nodeId: 'h2', nodeKey: 'h2', type: 'HUMAN', name: 'H2', status: 'RUNNING', dependsOn: ['n1'] }),
    ]);
    Object.assign(instance, { queueSeq: 3, queueControllerId: 'ctrl-1', queueQueuedAt: now });
    loadInstance(instance);
    await workflowEngine.transition('inst-1', 'h2', 'reject', { reason: '原因B' });
    expect(instance.nodes[0].status).toBe('QUEUED');
    expect(instance.nodes[0].queueReworkReason).toBe('原因B');
    expect(instance.nodes[0].queueReworkFromNodeId).toBe('h2');
    expect(instance.nodes[0].reworkCount).toBe(0);
    expect(instance.queueSeq).toBe(3);
    expect(gate).not.toHaveBeenCalled();
    expect(hooks.onNodeRework).not.toHaveBeenCalled();
  });

  it('T-WCQ-ENG6: restart 入队固化目标态与新 agentConfig、保留会话、不累计返工', async () => {
    const gate = vi.spyOn(workflowConcurrencyScheduler, 'gateControlledActivation');
    gate.mockResolvedValue({
      outcome: 'QUEUED',
      controllerId: 'ctrl-1',
      queueSeq: 4,
      queuedAt: now,
      queueQueuedAt: now,
      reuseExisting: false,
      queueClaimedAt: null,
      queueClaimExpiresAt: null,
      queueClaimToken: null,
    });
    const instance = aiInstance({ status: 'FAILED', sessionId: 'old-session' });
    loadInstance(instance);
    const cfg = { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false };
    await workflowEngine.transition('inst-1', 'n2', 'restart', { agentConfig: cfg });
    expect(instance.nodes[1].status).toBe('QUEUED');
    expect(instance.nodes[1].queueIntent).toBe('RESTART');
    expect(instance.nodes[1].queueTargetStatus).toBe('RUNNING');
    expect(instance.nodes[1].agentConfig).toEqual(cfg);
    expect(instance.nodes[1].sessionId).toBeUndefined();
    expect(instance.nodes[1].executionEpoch).toBe(1);
    expect(instance.nodes[1].reworkCount).toBe(0);
    expect(hooks.onNodeRestart).not.toHaveBeenCalled();
  });

  it('T-WCQ-ENG7: resumeFailed 不排队、温和超额持槽并保留内部排空标记触发兄弟排空', async () => {
    const drain = vi.spyOn(workflowConcurrencyScheduler, 'scheduleSiblingDrain').mockImplementation(() => undefined);
    const instance = makeInstance([
      makeNode({ nodeId: 'n1', nodeKey: 'n1', type: 'AI', name: 'AI1', status: 'FAILED', sessionId: 's1' }),
      makeNode({ nodeId: 'n2', nodeKey: 'n2', type: 'AI', name: 'AI2', status: 'QUEUED', dependsOn: ['n1'], queueIntent: 'START' }),
    ]);
    Object.assign(instance, {
      concurrencySlotHeld: false,
      queueControllerId: 'ctrl-1',
      queueSeq: 6,
      queueQueuedAt: now,
    });
    loadInstance(instance);
    await workflowEngine.transition('inst-1', 'n1', 'resumeFailed');
    expect(instance.nodes[0].status).toBe('RUNNING');
    expect(instance.concurrencySlotHeld).toBe(true);
    expect(instance.queueSeq).toBe(6);
    expect(drain).toHaveBeenCalledWith('inst-1');
  });

  it('T-WCQ-ENG8: hook 失败条件回滚新增占位并锁外 wake', async () => {
    const acquiredAt = now;
    const gate = vi.spyOn(workflowConcurrencyScheduler, 'gateControlledActivation').mockResolvedValue({
      outcome: 'ACQUIRED',
      controllerId: 'ctrl-1',
      acquiredAt,
      activeWorkflowCount: 1,
      maxConcurrentWorkflows: 1,
    });
    const rollback = vi.spyOn(workflowConcurrencyScheduler, 'rollbackAttemptedSlot').mockResolvedValue(true);
    const wake = vi.spyOn(workflowConcurrencyScheduler, 'wake').mockImplementation(() => undefined);
    hooks.onNodeStart.mockRejectedValueOnce(new Error('session failed'));
    const instance = aiInstance();
    loadInstance(instance);
    await expect(workflowEngine.transition('inst-1', 'n2', 'start')).rejects.toThrow('session failed');
    expect(rollback).toHaveBeenCalledWith('inst-1', acquiredAt);
    expect(instance.concurrencySlotHeld).toBe(false);
    expect(wake).toHaveBeenCalledWith('ctrl-1');
    expect(gate).toHaveBeenCalled();
  });

  it('T-WCQ-ENG9: 出队激活按意图恢复、REWORK 读取上下文计数一次、单节点失败隔离/全失败释放', async () => {
    hooks.onNodeRework.mockResolvedValue(undefined);
    hooks.onNodeStart.mockResolvedValue(undefined);
    const reworkInstance = makeInstance([
      makeNode({
        nodeId: 'n1',
        nodeKey: 'n1',
        type: 'AI',
        name: 'AI1',
        status: 'QUEUED',
        queueIntent: 'REWORK',
        queueTargetStatus: 'REWORK',
        queueReworkReason: '原因B',
        queueReworkFromNodeId: 'h3',
        queuedAt: now,
        reworkCount: 0,
      }),
    ]);
    Object.assign(reworkInstance, {
      queueControllerId: 'ctrl-1',
      queueSeq: 1,
      queueClaimedAt: now,
      queueClaimExpiresAt: new Date(now.getTime() + 60000),
      queueClaimToken: 'tok',
    });
    const result = await workflowEngine.activateQueuedNodesLocked(reworkInstance as never, {
      mode: 'dequeue',
      controllerId: 'ctrl-1',
      queueSeq: 1,
      claimToken: 'tok',
      now,
    });
    expect(result.activated).toBe(1);
    expect(reworkInstance.nodes[0].status).toBe('REWORK');
    expect(reworkInstance.nodes[0].reworkCount).toBe(1);
    expect(hooks.onNodeRework).toHaveBeenCalledWith(
      reworkInstance,
      reworkInstance.nodes[0],
      { reason: '原因B', fromNodeId: 'h3' },
    );
    expect(reworkInstance.concurrencySlotHeld).toBe(true);
    expect(reworkInstance.queueSeq).toBeNull();

    hooks.onNodeStart.mockRejectedValueOnce(new Error('start failed'));
    const mixed = makeInstance([
      makeNode({ nodeId: 'a', nodeKey: 'a', type: 'AI', name: 'A', status: 'QUEUED', queueIntent: 'START', queueTargetStatus: 'RUNNING' }),
      makeNode({ nodeId: 'b', nodeKey: 'b', type: 'AI', name: 'B', status: 'QUEUED', queueIntent: 'START', queueTargetStatus: 'RUNNING' }),
    ]);
    Object.assign(mixed, {
      queueControllerId: 'ctrl-1',
      queueSeq: 2,
      queueClaimedAt: now,
      queueClaimExpiresAt: new Date(now.getTime() + 60000),
      queueClaimToken: 'tok2',
    });
    const res2 = await workflowEngine.activateQueuedNodesLocked(mixed as never, {
      mode: 'dequeue',
      controllerId: 'ctrl-1',
      queueSeq: 2,
      claimToken: 'tok2',
      now,
    });
    expect(res2).toMatchObject({ activated: 1, failed: 1 });
    expect(mixed.nodes[0].status).toBe('FAILED');
    expect(mixed.nodes[0].failInfo?.source).toBe('SESSION_START_FAILED');
    expect(mixed.nodes[1].status).toBe('RUNNING');

    hooks.onNodeStart.mockRejectedValue(new Error('all fail'));
    const allFail = makeInstance([
      makeNode({ nodeId: 'a', nodeKey: 'a', type: 'AI', name: 'A', status: 'QUEUED', queueIntent: 'START', queueTargetStatus: 'RUNNING' }),
    ]);
    Object.assign(allFail, {
      queueControllerId: 'ctrl-1',
      queueSeq: 3,
      queueClaimedAt: now,
      queueClaimExpiresAt: new Date(now.getTime() + 60000),
      queueClaimToken: 'tok3',
    });
    const res3 = await workflowEngine.activateQueuedNodesLocked(allFail as never, {
      mode: 'dequeue',
      controllerId: 'ctrl-1',
      queueSeq: 3,
      claimToken: 'tok3',
      now,
    });
    expect(res3).toMatchObject({ activated: 0, failed: 1, released: true });
    expect(allFail.concurrencySlotHeld).toBe(false);
    expect(allFail.queueSeq).toBeNull();
  });

  it('T-WCQ-ENG10: QUEUED 节点拒绝 restart/fail 等状态机事件', async () => {
    const instance = aiInstance({ status: 'QUEUED', queueIntent: 'START', queueTargetStatus: 'RUNNING' });
    loadInstance(instance);
    await expect(workflowEngine.transition('inst-1', 'n2', 'restart')).rejects.toThrow(
      '当前状态为 QUEUED',
    );
    await expect(workflowEngine.transition('inst-1', 'n2', 'fail')).rejects.toThrow(
      '当前状态为 QUEUED',
    );
  });
});
