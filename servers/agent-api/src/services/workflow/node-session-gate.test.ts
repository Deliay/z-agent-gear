import { describe, it, expect } from 'vitest';
import { NodeSessionGate, nodeSessionGate } from './node-session-gate.js';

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
});
