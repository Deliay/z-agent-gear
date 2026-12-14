import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../session.js', () => ({
  sessionService: {
    onSessionStatus: vi.fn(),
  },
}));

vi.mock('../../models/session.js', () => ({
  Session: {
    findById: vi.fn(),
  },
}));

vi.mock('../../models/workgroup-member.js', () => ({
  WorkgroupMember: {
    updateOne: vi.fn(),
    findById: vi.fn(),
  },
}));

const { sessionService } = await import('../session.js');
const { Session } = await import('../../models/session.js');
const { WorkgroupMember } = await import('../../models/workgroup-member.js');
const { startWorkgroupMemberStatusSync, workgroupMemberStatusSync } = await import(
  './member-status-sync.js'
);

function sessionLookup(doc: Record<string, unknown> | null) {
  return {
    select: () => ({ lean: vi.fn().mockResolvedValue(doc) }),
  } as never;
}

function memberLookup(doc: Record<string, unknown> | null) {
  return {
    select: () => ({ lean: vi.fn().mockResolvedValue(doc) }),
  } as never;
}

function matched() {
  return { acknowledged: true, matchedCount: 1, modifiedCount: 1 } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(WorkgroupMember.updateOne).mockResolvedValue(matched());
  vi.mocked(WorkgroupMember.findById).mockReturnValue(memberLookup({ kind: 'MEMBER' }));
});

describe('workgroup member status sync（P2-1）', () => {
  it('注册到 sessionService.onSessionStatus', () => {
    const off = vi.fn();
    vi.mocked(sessionService.onSessionStatus).mockReturnValue(off);
    expect(startWorkgroupMemberStatusSync()).toBe(off);
    expect(sessionService.onSessionStatus).toHaveBeenCalledTimes(1);
  });

  it('工作组会话 ended → ACTIVE 成员 CAS 置 FAILED 并写 failReason（带 sessionId 作用域）', async () => {
    vi.mocked(Session.findById).mockReturnValue(
      sessionLookup({ workgroupInstanceId: 'wg-1', workgroupMemberId: 'member-1' }),
    );

    await workgroupMemberStatusSync({ sessionId: 'sess-1', status: 'ended', error: 'BOOM' });

    expect(WorkgroupMember.updateOne).toHaveBeenCalledWith(
      { _id: 'member-1', state: 'ACTIVE', sessionId: 'sess-1' },
      { $set: { state: 'FAILED', failReason: '成员会话意外结束（BOOM）' } },
    );
  });

  it('removed 事件同样收敛；非 ended/removed 或非工作组会话忽略', async () => {
    vi.mocked(Session.findById).mockReturnValue(
      sessionLookup({ workgroupInstanceId: 'wg-1', workgroupMemberId: 'member-1' }),
    );
    await workgroupMemberStatusSync({ sessionId: 'sess-1', status: 'removed' });
    expect(WorkgroupMember.updateOne).toHaveBeenCalledWith(
      { _id: 'member-1', state: 'ACTIVE', sessionId: 'sess-1' },
      { $set: { state: 'FAILED', failReason: '成员会话已被移除' } },
    );

    vi.mocked(WorkgroupMember.updateOne).mockClear();
    vi.mocked(Session.findById).mockClear();
    await workgroupMemberStatusSync({ sessionId: 'sess-1', status: 'idling' });
    expect(Session.findById).not.toHaveBeenCalled();
    expect(WorkgroupMember.updateOne).not.toHaveBeenCalled();

    vi.mocked(Session.findById).mockReturnValue(sessionLookup({ workflowInstanceId: 'wf-1' }));
    await workgroupMemberStatusSync({ sessionId: 'sess-2', status: 'ended' });
    expect(WorkgroupMember.updateOne).not.toHaveBeenCalled();
  });

  it('T-WGSTB8: sessionId 失配（旧会话迟到事件）零副作用；匹配时置 FAILED；重复事件幂等', async () => {
    vi.mocked(Session.findById).mockReturnValue(
      sessionLookup({ workgroupInstanceId: 'wg-1', workgroupMemberId: 'member-1' }),
    );

    // CAS 失配（旧会话 sessionId 与成员新 sessionId 不同）
    vi.mocked(WorkgroupMember.updateOne).mockResolvedValue({
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
    } as never);
    await workgroupMemberStatusSync({ sessionId: 'sess-old', status: 'ended' });
    expect(WorkgroupMember.updateOne).toHaveBeenCalledWith(
      { _id: 'member-1', state: 'ACTIVE', sessionId: 'sess-old' },
      expect.anything(),
    );

    // 匹配 → 写入 FAILED
    vi.mocked(WorkgroupMember.updateOne).mockResolvedValue(matched());
    await workgroupMemberStatusSync({ sessionId: 'sess-new', status: 'ended' });
    expect(WorkgroupMember.updateOne).toHaveBeenLastCalledWith(
      { _id: 'member-1', state: 'ACTIVE', sessionId: 'sess-new' },
      { $set: { state: 'FAILED', failReason: '成员会话意外结束' } },
    );

    // 重复事件：CAS 已不匹配 ACTIVE → 幂等无改写
    vi.mocked(WorkgroupMember.updateOne).mockResolvedValue({
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
    } as never);
    await workgroupMemberStatusSync({ sessionId: 'sess-new', status: 'ended' });
    expect(WorkgroupMember.updateOne).toHaveBeenLastCalledWith(
      { _id: 'member-1', state: 'ACTIVE', sessionId: 'sess-new' },
      { $set: { state: 'FAILED', failReason: '成员会话意外结束' } },
    );
  });

  it('@人类 跳过（无会话成员）', async () => {
    vi.mocked(Session.findById).mockReturnValue(
      sessionLookup({ workgroupInstanceId: 'wg-1', workgroupMemberId: 'human-1' }),
    );
    vi.mocked(WorkgroupMember.findById).mockReturnValue(memberLookup({ kind: 'HUMAN' }));
    await workgroupMemberStatusSync({ sessionId: 'sess-1', status: 'ended' });
    expect(WorkgroupMember.updateOne).not.toHaveBeenCalled();
  });

  it('监听异常只告警，不向通道抛错', async () => {
    vi.mocked(Session.findById).mockImplementation(() => {
      throw new Error('db down');
    });
    await expect(
      workgroupMemberStatusSync({ sessionId: 'sess-1', status: 'ended' }),
    ).resolves.toBeUndefined();
  });
});
