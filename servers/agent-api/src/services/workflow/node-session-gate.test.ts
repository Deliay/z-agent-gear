import { describe, it, expect, vi } from 'vitest';

const { debugSpy } = vi.hoisted(() => ({ debugSpy: vi.fn() }));
vi.mock('../../observability/logger.js', () => ({
  logger: {
    child: () => ({
      debug: debugSpy,
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    }),
  },
}));

import { NodeSessionGate, nodeSessionGate, SESSION_GATE_CONFLICT_THRESHOLD_MS } from './node-session-gate.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('NodeSessionGate', () => {
  it('T-GATE1: 同 (instanceId,nodeId) 任务严格串行不重叠', async () => {
    const gate = new NodeSessionGate();
    const order: string[] = [];
    const firstGate = deferred();
    const p1 = gate.runExclusive('i1', 'n1', async () => {
      order.push('a-start');
      await firstGate.promise;
      order.push('a-end');
      return 'a';
    });
    const p2 = gate.runExclusive('i1', 'n1', async () => {
      order.push('b-start');
      order.push('b-end');
      return 'b';
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(order).toEqual(['a-start']);
    expect(gate.isHeld('i1', 'n1')).toBe(true);
    firstGate.resolve();
    await expect(p1).resolves.toBe('a');
    await expect(p2).resolves.toBe('b');
    expect(order).toEqual(['a-start', 'a-end', 'b-start', 'b-end']);
    expect(gate.isHeld('i1', 'n1')).toBe(false);
  });

  it('T-GATE2: 不同 nodeId/instanceId 可并发', async () => {
    const gate = new NodeSessionGate();
    const gate1 = deferred();
    const gate2 = deferred();
    const p1 = gate.runExclusive('i1', 'n1', () => gate1.promise);
    const p2 = gate.runExclusive('i1', 'n2', () => gate2.promise);
    const p3 = gate.runExclusive('i2', 'n1', () => gate2.promise);
    let settled = false;
    void p1.then(() => { settled = true; });
    gate2.resolve();
    await Promise.all([p2, p3]);
    expect(settled).toBe(false);
    gate1.resolve();
    await p1;
  });

  it('T-GATE3: 同上下文重入立即抛 re-entrant 错误不挂起', async () => {
    const gate = new NodeSessionGate();
    await expect(
      gate.runExclusive('i1', 'n1', async () =>
        gate.runExclusive('i1', 'n1', async () => 'inner'),
      ),
    ).rejects.toThrow(/re-entrant/);
  });

  it('T-GATE4: 任务抛错释放锁，下一任务可执行', async () => {
    const gate = new NodeSessionGate();
    await expect(gate.runExclusive('i1', 'n1', async () => {
      throw new Error('boom');
    })).rejects.toThrow('boom');
    expect(gate.isHeld('i1', 'n1')).toBe(false);
    await expect(gate.runExclusive('i1', 'n1', async () => 'ok')).resolves.toBe('ok');
  });

  it('T-GATE5: 全局单例导出可用', async () => {
    await expect(nodeSessionGate.runExclusive('si', 'sn', async () => 1)).resolves.toBe(1);
  });

  it('T-GATE5b: 闸门内 setTimeout 继承 held 视图时，runDetached 脱离后再次取同闸门不误报 re-entrant', async () => {
    const gate = new NodeSessionGate();
    let timerPromise!: Promise<string>;
    const outer = gate.runExclusive('i1', 'n1', async () => {
      timerPromise = new Promise<string>((resolve, reject) => {
        setTimeout(() => {
          gate
            .runDetached('i1', 'n1', () => gate.runExclusive('i1', 'n1', async () => 'detached'))
            .then(resolve, reject);
        }, 5);
      });
      return 'outer';
    });
    await expect(outer).resolves.toBe('outer');
    await expect(timerPromise).resolves.toBe('detached');
    expect(gate.isHeld('i1', 'n1')).toBe(false);
  });
  it('T-GATE6: 等待超过阈值记录 debug session-gate-conflict（字段白名单且无敏感信息）', async () => {
    vi.clearAllMocks();
    const gate = new NodeSessionGate();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = gate.runExclusive('inst-secret', 'node-1', async () => {
      await held;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = gate.runExclusive('inst-secret', 'node-1', async () => 'second');
    await new Promise((resolve) => setTimeout(resolve, SESSION_GATE_CONFLICT_THRESHOLD_MS + 50));
    release();
    await first;
    await expect(second).resolves.toBe('second');
    expect(debugSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'session-gate-conflict',
        workflowInstanceId: 'inst-secret',
        nodeId: 'node-1',
        waiterStage: 'acquired',
      }),
      'node session gate wait observed',
    );
    const [fields] = debugSpy.mock.calls[0] as [Record<string, unknown>];
    expect(Object.keys(fields).sort()).toEqual([
      'event',
      'nodeId',
      'waitedMs',
      'waiterStage',
      'workflowInstanceId',
    ]);
    expect(JSON.stringify(fields)).not.toMatch(/prompt|content|token|authorization/i);
  });

});
