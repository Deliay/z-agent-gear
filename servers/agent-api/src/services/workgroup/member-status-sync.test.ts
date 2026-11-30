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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(WorkgroupMember.updateOne).mockResolvedValue({ acknowledged: true } as never);
  vi.mocked(WorkgroupMember.findById).mockReturnValue(memberLookup({ kind: 'MEMBER' }));
});

describe('workgroup member status sync（P2-1）', () => {
  it('注册到 sessionService.onSessionStatus', () => {
    const off = vi.fn();
    vi.mocked(sessionService.onSessionStatus).mockReturnValue(off);
    expect(startWorkgroupMemberStatusSync()).toBe(off);
    expect(sessionService.onSessionStatus).toHaveBeenCalledTimes(1);
  });

  it('工作组会话 ended → ACTIVE 成员 CAS 置 FAILED 并写 failReason', async () => {
    vi.mocked(Session.findById).mockReturnValue(
      sessionLookup({ workgroupInstanceId: 'wg-1', workgroupMemberId: 'member-1' }),
    );

    await workgroupMemberStatusSync({ sessionId: 'sess-1', status: 'ended', error: 'BOOM' });

    expect(WorkgroupMember.updateOne).toHaveBeenCalledWith(
      { _id: 'member-1', state: 'ACTIVE' },
      { $set: { state: 'FAILED', failReason: '成员会话意外结束（BOOM）' } },
    );
  });

  it('removed 事件同样收敛；非 ended/removed 或非工作组会话忽略', async () => {
    vi.mocked(Session.findById).mockReturnValue(
      sessionLookup({ workgroupInstanceId: 'wg-1', workgroupMemberId: 'member-1' }),
    );
    await workgroupMemberStatusSync({ sessionId: 'sess-1', status: 'removed' });
    expect(WorkgroupMember.updateOne).toHaveBeenCalledWith(
      { _id: 'member-1', state: 'ACTIVE' },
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

  it('监听异常只告警，不向通道抛错', async () => {
    vi.mocked(Session.findById).mockImplementation(() => {
      throw new Error('db down');
    });
    await expect(
      workgroupMemberStatusSync({ sessionId: 'sess-1', status: 'ended' }),
    ).resolves.toBeUndefined();
  });
});
