import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const h = vi.hoisted(() => ({
  session: { findById: vi.fn(), findOneAndUpdate: vi.fn(), updateOne: vi.fn() },
  controller: { findById: vi.fn() },
  publish: vi.fn(),
  warn: vi.fn(),
}));
vi.mock('../models/session.js', () => ({ Session: h.session }));
vi.mock('../models/controller.js', () => ({ Controller: h.controller }));
vi.mock('../middleware/publish.js', () => ({ publish: h.publish }));
vi.mock('../observability/logger.js', () => ({ logger: { child: () => ({ warn: h.warn, info: vi.fn() }) } }));
import { cliHookStatusService, sanitizeCliAttentionMessage } from './cli-hook-status-service.js';
const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'));

const baseSession = {
  _id: 's1', controllerId: 'c1', protocolMode: 'PTY_CLI', status: 'idling', activePtyId: 's1:p',
  cliAttentionActive: false, cliAttentionSeq: 0, cliAttentionMessage: null,
};
const lean = (v: unknown) => ({ lean: async () => v });

describe('cli-hook-status-service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.controller.findById.mockReturnValue(lean({ ptyAvailable: true, ptyFeatures: { ptyCliHook: true } }));
    h.session.findOneAndUpdate.mockReturnValue(lean({ ...baseSession, status: 'running', cliAttentionActive: true, cliAttentionMessage: '请确认 继续', cliAttentionSeq: 2, statusSeq: 3 }));
  });
  it('非法/乱序/旧 pty 拒绝仅记录 reason，不输出 token/body 原文', async () => {
    h.session.findById.mockReturnValue(lean({ ...baseSession, cliAttentionSeq: 5, activePtyId: 's1:p' }));
    const secret = 'BEARER_SECRET_TOKEN_123';
    const r = await cliHookStatusService.handleStatus('c1', { sessionId: 's1', ptyId: 's1:p', status: 'running', seq: 2, message: secret });
    expect(r).toEqual({ accepted: false, reason: 'stale_seq' });
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.warn).toHaveBeenCalled();
    const logged = JSON.stringify(h.warn.mock.calls);
    expect(logged).toContain('stale_seq');
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain('token');
  });

  it('共享 fixture cliHookStatus 合法向量逐项真实消费（running/idle/needs_attention）', async () => {
    const fixtureSession = { ...baseSession, activePtyId: fixture.cliHookStatus.running.ptyId };
    h.session.findById.mockReturnValue(lean(fixtureSession));
    const running = await cliHookStatusService.handleStatus('c1', fixture.cliHookStatus.running);
    expect(running.accepted).toBe(true);
    expect(h.publish).toHaveBeenCalledWith('session:status', expect.objectContaining({ status: 'running', protocolMode: 'PTY_CLI' }));

    h.publish.mockClear();
    h.session.findById.mockReturnValue(lean({ ...fixtureSession, status: 'running', cliAttentionActive: true, cliAttentionMessage: 'old', cliAttentionSeq: 1 }));
    h.session.findOneAndUpdate.mockReturnValue(lean({ ...baseSession, status: 'idling', cliAttentionActive: false, cliAttentionMessage: null, cliAttentionSeq: fixture.cliHookStatus.idle.seq, statusSeq: 5 }));
    const idle = await cliHookStatusService.handleStatus('c1', fixture.cliHookStatus.idle);
    expect(idle.accepted).toBe(true);
    expect(h.publish).toHaveBeenCalledWith('session:status', expect.objectContaining({ status: 'idling', cliAttention: null, cliAttentionEdge: 'left' }));

    h.publish.mockClear();
    h.session.findById.mockReturnValue(lean({ ...fixtureSession, status: 'running', cliAttentionActive: false, cliAttentionSeq: 0 }));
    h.session.findOneAndUpdate.mockReturnValue(lean({ ...baseSession, status: 'running', cliAttentionActive: true, cliAttentionMessage: fixture.cliHookStatus.needsAttention.message, cliAttentionSeq: fixture.cliHookStatus.needsAttention.seq, statusSeq: 6 }));
    const attention = await cliHookStatusService.handleStatus('c1', fixture.cliHookStatus.needsAttention);
    expect(attention.accepted).toBe(true);
    expect(h.session.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: fixture.cliHookStatus.needsAttention.sessionId, activePtyId: fixture.cliHookStatus.needsAttention.ptyId }),
      expect.objectContaining({ $set: expect.objectContaining({ cliAttentionActive: true, cliAttentionMessage: fixture.cliHookStatus.needsAttention.message, cliAttentionSeq: fixture.cliHookStatus.needsAttention.seq }) }),
      { new: true },
    );
    expect(h.publish).toHaveBeenCalledWith('session:status', expect.objectContaining({ requiresAction: true, cliAttentionEdge: 'entered' }));
    // 非法/旧 seq 向量拒绝
    h.publish.mockClear();
    h.session.findById.mockReturnValue(lean({ ...fixtureSession, cliAttentionSeq: fixture.cliHookStatus.needsAttention.seq }));
    const stale = await cliHookStatusService.handleStatus('c1', { ...fixture.cliHookStatus.running, seq: fixture.cliHookStatus.running.seq });
    expect(stale).toMatchObject({ accepted: false, reason: 'stale_seq' });
    expect(h.publish).not.toHaveBeenCalled();
  });

  it('needs_attention 进入：原子写状态/statusSeq/cliAttention* 并发布 entered 边沿', async () => {
    h.session.findById.mockReturnValue(lean(baseSession));
    const res = await cliHookStatusService.handleStatus('c1', { sessionId: 's1', ptyId: 's1:p', status: 'needs_attention', message: '请确认\u0007继续', seq: 2 });
    expect(res.accepted).toBe(true);
    expect(h.session.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 's1', activePtyId: 's1:p', status: 'idling' }),
      expect.objectContaining({ $set: expect.objectContaining({ status: 'running', cliAttentionActive: true, cliAttentionMessage: '请确认 继续', cliAttentionSeq: 2 }), $inc: { statusSeq: 1 } }),
      { new: true },
    );
    expect(h.publish).toHaveBeenCalledWith('session:status', expect.objectContaining({ protocolMode: 'PTY_CLI', requiresAction: true, cliAttentionEdge: 'entered' }));
  });
  it('拒绝控制器不匹配/非 PTY_CLI/错误 pty/旧 seq/能力缺失/ended 逐分支 reason，且不泄露原文', async () => {
    const cases: Array<[Record<string, unknown> | null, string, string, Record<string, unknown> | undefined, string]> = [
      [baseSession, 'c2', 's1:p', undefined, 'controller_mismatch'],
      [{ ...baseSession, protocolMode: 'ACP' }, 'c1', 's1:p', undefined, 'protocol_not_pty_cli'],
      [{ ...baseSession, activePtyId: 'other' }, 'c1', 's1:p', undefined, 'pty_mismatch'],
      [{ ...baseSession, cliAttentionSeq: 5 }, 'c1', 's1:p', undefined, 'stale_seq'],
      [{ ...baseSession, status: 'ended' }, 'c1', 's1:p', undefined, 'ended'],
      [baseSession, 'c1', 's1:p', { ptyAvailable: false }, 'capability_missing'],
    ];
    for (const [session, cid, ptyId, ctrl, expectedReason] of cases) {
      h.warn.mockClear();
      h.session.findById.mockReturnValue(lean(session));
      if (ctrl) h.controller.findById.mockReturnValue(lean(ctrl));
      else h.controller.findById.mockReturnValue(lean({ ptyAvailable: true, ptyFeatures: { ptyCliHook: true } }));
      const r = await cliHookStatusService.handleStatus(cid, { sessionId: 's1', ptyId, status: 'running', seq: 1, message: 'SECRET_BODY', token: 'BEARER_SECRET' } as never);
      expect(r).toMatchObject({ accepted: false, reason: expectedReason });
      expect(h.publish).not.toHaveBeenCalled();
      expect(h.warn).toHaveBeenCalledTimes(1);
      const meta = h.warn.mock.calls[0]![0] as Record<string, unknown>;
      expect(meta.reason).toBe(expectedReason);
      expect(JSON.stringify(h.warn.mock.calls)).not.toContain('SECRET_BODY');
      expect(JSON.stringify(h.warn.mock.calls)).not.toContain('BEARER_SECRET');
      expect(JSON.stringify(h.warn.mock.calls)).not.toContain('running');
    }
  });

  it('共享 fixture cliHookStatus 非法派生向量逐分支拒绝（busy/负 seq/旧 pty/旧 seq）', async () => {
    const fixtureSession = { ...baseSession, activePtyId: fixture.cliHookStatus.running.ptyId, cliAttentionSeq: fixture.cliHookStatus.idle.seq };
    h.session.findById.mockReturnValue(lean(fixtureSession));
    const badStatus = await cliHookStatusService.handleStatus('c1', { ...fixture.cliHookStatus.running, status: 'busy' as never });
    expect(badStatus).toEqual({ accepted: false, reason: 'invalid_status' });
    const badSeq = await cliHookStatusService.handleStatus('c1', { ...fixture.cliHookStatus.running, seq: -1 });
    expect(badSeq).toEqual({ accepted: false, reason: 'invalid_seq' });
    const wrongPty = await cliHookStatusService.handleStatus('c1', { ...fixture.cliHookStatus.running, ptyId: 'session_1:other' });
    expect(wrongPty).toEqual({ accepted: false, reason: 'pty_mismatch' });
    const stale = await cliHookStatusService.handleStatus('c1', { ...fixture.cliHookStatus.idle });
    expect(stale).toEqual({ accepted: false, reason: 'stale_seq' });
    expect(h.publish).not.toHaveBeenCalled();
  });
  it('同态重复只更新最大 seq，不发布事件；message 清洗截断 ≤500', async () => {
    h.session.findById.mockReturnValue(lean({ ...baseSession, status: 'running', cliAttentionActive: true, cliAttentionMessage: 'x', cliAttentionSeq: 1 }));
    h.session.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const r = await cliHookStatusService.handleStatus('c1', { sessionId: 's1', ptyId: 's1:p', status: 'needs_attention', message: 'x', seq: 2 });
    expect(r).toMatchObject({ accepted: true, reason: 'duplicate_noop' });
    expect(h.publish).not.toHaveBeenCalled();
    expect(sanitizeCliAttentionMessage('a\u0007b'.repeat(300))!.length).toBeLessThanOrEqual(500);
  });

  it('并发 needs_attention(seq4/seq5)：CAS filter 含 cliAttentionSeq 单调守卫，旧 seq 后写被拒、不回退/不多发事件', async () => {
    const stored: Record<string, any> = {
      ...baseSession, status: 'running', cliAttentionActive: true,
      cliAttentionMessage: 'old', cliAttentionSeq: 3, statusSeq: 10,
    };
    h.session.findById.mockImplementation(() => lean({ ...stored }));
    let statusSeq = 10;
    h.session.findOneAndUpdate.mockImplementation((filter: Record<string, any>, update: Record<string, any>) => ({
      lean: async () => {
        const seq = update.$set.cliAttentionSeq as number;
        const guard = (filter.$or ?? []).find((entry: any) => entry?.cliAttentionSeq?.$lt !== undefined)?.cliAttentionSeq?.$lt;
        await new Promise((resolve) => setTimeout(resolve, seq === 4 ? 30 : 5));
        // 真实 Mongo CAS：旧代码若无 cliAttentionSeq 守卫，seq4 会覆盖 seq5
        if (guard !== undefined && !(stored.cliAttentionSeq < guard)) return null;
        stored.cliAttentionMessage = update.$set.cliAttentionMessage;
        stored.cliAttentionSeq = update.$set.cliAttentionSeq;
        statusSeq += 1;
        return { ...stored, statusSeq };
      },
    }));
    const results = await Promise.all([
      cliHookStatusService.handleStatus('c1', { sessionId: 's1', ptyId: 's1:p', status: 'needs_attention', message: 'm4', seq: 4 }),
      cliHookStatusService.handleStatus('c1', { sessionId: 's1', ptyId: 's1:p', status: 'needs_attention', message: 'm5', seq: 5 }),
    ]);
    expect(results.filter((r) => r.accepted)).toHaveLength(1);
    expect(results.find((r) => r.accepted)?.statusSeq).toBe(11);
    expect(stored.cliAttentionSeq).toBe(5);
    expect(stored.cliAttentionMessage).toBe('m5');
    expect(h.publish).toHaveBeenCalledTimes(1);
    expect(h.publish).toHaveBeenCalledWith('session:status', expect.objectContaining({
      cliAttention: { seq: 5, message: 'm5' },
    }));
    const calledFilter = h.session.findOneAndUpdate.mock.calls.find((c: any[]) => c[1].$set.cliAttentionSeq === 5)?.[0] as Record<string, any>;
    expect(calledFilter.$or).toEqual(expect.arrayContaining([
      { cliAttentionSeq: { $exists: false } },
      { cliAttentionSeq: null },
      { cliAttentionSeq: { $lt: 5 } },
    ]));
  });

  it('duplicate_noop CAS 未命中（matchedCount=0）返回 cas_conflict 且不发布', async () => {
    h.session.findById.mockReturnValue(lean({ ...baseSession, status: 'running', cliAttentionActive: false, cliAttentionMessage: null, cliAttentionSeq: 1 }));
    h.session.updateOne.mockResolvedValue({ matchedCount: 0, modifiedCount: 0 });
    const r = await cliHookStatusService.handleStatus('c1', { sessionId: 's1', ptyId: 's1:p', status: 'running', seq: 2 });
    expect(r).toEqual({ accepted: false, reason: 'cas_conflict' });
    expect(h.publish).not.toHaveBeenCalled();
  });

  it('duplicate_noop 高 seq 与低 seq 状态迁移并发：状态前像 CAS 冲突后重读重试，不吞迁移、最终状态对齐高 seq', async () => {
    const stored: Record<string, any> = { ...baseSession, status: 'idling', cliAttentionActive: false, cliAttentionMessage: null, cliAttentionSeq: 3, statusSeq: 30 };
    h.session.findById.mockImplementation(() => lean({ ...stored }));
    h.session.updateOne.mockImplementation(async (filter: Record<string, any>, update: Record<string, any>) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      if (filter.status !== stored.status || filter.cliAttentionActive !== stored.cliAttentionActive || filter.cliAttentionMessage !== stored.cliAttentionMessage) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      const guard = (filter.$or ?? []).find((entry: any) => entry?.cliAttentionSeq?.$lt !== undefined)?.cliAttentionSeq?.$lt;
      if (guard !== undefined && !(stored.cliAttentionSeq < guard)) return { matchedCount: 0, modifiedCount: 0 };
      stored.cliAttentionSeq = update.$set.cliAttentionSeq;
      return { matchedCount: 1, modifiedCount: 1 };
    });
    h.session.findOneAndUpdate.mockImplementation((filter: Record<string, any>, update: Record<string, any>) => ({
      lean: async () => {
        const seq = update.$set.cliAttentionSeq as number;
        if (filter.status !== stored.status || filter.cliAttentionActive !== stored.cliAttentionActive) return null;
        const guard = (filter.$or ?? []).find((entry: any) => entry?.cliAttentionSeq?.$lt !== undefined)?.cliAttentionSeq?.$lt;
        if (guard !== undefined && !(stored.cliAttentionSeq < guard)) return null;
        if (seq === 5) await new Promise((r) => setTimeout(r, 25));
        stored.status = update.$set.status;
        stored.cliAttentionActive = update.$set.cliAttentionActive;
        stored.cliAttentionMessage = update.$set.cliAttentionMessage;
        stored.cliAttentionSeq = seq;
        stored.statusSeq += 1;
        return { ...stored };
      },
    }));
    // P seq5 idle 按旧快照是 duplicate_noop；先执行但让 seq4 needs_attention 先落库
    const [p, q] = await Promise.all([
      cliHookStatusService.handleStatus('c1', { sessionId: 's1', ptyId: 's1:p', status: 'idle', seq: 5 }),
      cliHookStatusService.handleStatus('c1', { sessionId: 's1', ptyId: 's1:p', status: 'needs_attention', message: 'm4', seq: 4 }),
    ]);
    expect(q.accepted).toBe(true);
    expect(p.accepted).toBe(true);
    // seq5 idle 应最终获胜（重试后应用状态迁移，不被 seq4 覆盖）
    expect(stored.cliAttentionSeq).toBe(5);
    expect(stored.status).toBe('idling');
    expect(stored.cliAttentionActive).toBe(false);
    expect(h.publish).toHaveBeenCalledWith('session:status', expect.objectContaining({ cliAttention: expect.objectContaining({ seq: 4 }) }));
    expect(h.publish).toHaveBeenCalledWith('session:status', expect.objectContaining({ cliAttention: null, cliAttentionEdge: 'left' }));
  });

  it('高 seq 状态迁移与低 seq 状态迁移并发：主 CAS 未命中重读重试，最终状态对齐高 seq 且边沿正确发布', async () => {
    const stored: Record<string, any> = { ...baseSession, status: 'running', cliAttentionActive: false, cliAttentionMessage: null, cliAttentionSeq: 3, statusSeq: 40 };
    h.session.findById.mockImplementation(() => lean({ ...stored }));
    h.session.findOneAndUpdate.mockImplementation((filter: Record<string, any>, update: Record<string, any>) => ({
      lean: async () => {
        const seq = update.$set.cliAttentionSeq as number;
        if (seq === 5) await new Promise((r) => setTimeout(r, 25));
        if (filter.status !== stored.status || filter.cliAttentionActive !== stored.cliAttentionActive) return null;
        const guard = (filter.$or ?? []).find((entry: any) => entry?.cliAttentionSeq?.$lt !== undefined)?.cliAttentionSeq?.$lt;
        if (guard !== undefined && !(stored.cliAttentionSeq < guard)) return null;
        stored.status = update.$set.status;
        stored.cliAttentionActive = update.$set.cliAttentionActive;
        stored.cliAttentionMessage = update.$set.cliAttentionMessage;
        stored.cliAttentionSeq = seq;
        stored.statusSeq += 1;
        return { ...stored };
      },
    }));
    const [high, low] = await Promise.all([
      cliHookStatusService.handleStatus('c1', { sessionId: 's1', ptyId: 's1:p', status: 'idle', seq: 5 }),
      cliHookStatusService.handleStatus('c1', { sessionId: 's1', ptyId: 's1:p', status: 'needs_attention', message: 'm4', seq: 4 }),
    ]);
    expect(low.accepted).toBe(true);
    expect(high.accepted).toBe(true);
    expect(stored.cliAttentionSeq).toBe(5);
    expect(stored.status).toBe('idling');
    expect(stored.cliAttentionActive).toBe(false);
    expect(stored.cliAttentionMessage).toBeNull();
    expect(h.publish).toHaveBeenCalledWith('session:status', expect.objectContaining({ cliAttentionEdge: 'entered' }));
    expect(h.publish).toHaveBeenCalledWith('session:status', expect.objectContaining({ status: 'idling', cliAttention: null, cliAttentionEdge: 'left' }));
  });

  it('onCliStartSuccess（resume/新绑定）原子重置 cliAttentionSeq=0，随后 seq1 可被接受', async () => {
    h.session.findOneAndUpdate.mockReturnValue(lean({ ...baseSession, status: 'idling', activePtyId: 's1:p2', cliAttentionSeq: 0, statusSeq: 20 }));
    await cliHookStatusService.onCliStartSuccess({ sessionId: 's1', ptyId: 's1:p2' });
    const update = h.session.findOneAndUpdate.mock.calls[0]![1] as Record<string, any>;
    expect(update.$set).toMatchObject({ status: 'idling', activePtyId: 's1:p2', cliAttentionActive: false, cliAttentionMessage: null, cliAttentionSeq: 0 });
    expect(h.publish).toHaveBeenCalledWith('session:status', expect.objectContaining({ status: 'idling', protocolMode: 'PTY_CLI' }));
    h.session.findById.mockReturnValue(lean({ ...baseSession, status: 'idling', activePtyId: 's1:p2', cliAttentionSeq: 0 }));
    h.session.findOneAndUpdate.mockReturnValue(lean({ ...baseSession, status: 'running', activePtyId: 's1:p2', cliAttentionSeq: 1, statusSeq: 21 }));
    const accepted = await cliHookStatusService.handleStatus('c1', { sessionId: 's1', ptyId: 's1:p2', status: 'running', seq: 1 });
    expect(accepted.accepted).toBe(true);
  });
});
