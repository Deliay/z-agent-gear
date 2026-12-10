import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GraphQLError } from 'graphql';

vi.mock('../../services/session-handoff.js', () => ({
  sessionHandoffService: { handoffSession: vi.fn() },
}));
vi.mock('../../services/session.js', () => ({
  sessionService: { mapSession: vi.fn(), resolveSessionReadOnlyReason: vi.fn() },
}));

import { sessionHandoffService } from '../../services/session-handoff.js';
import { sessionResolvers } from './session.js';

const mutation = () =>
  (sessionResolvers.Mutation as unknown as {
    handoffSession: (
      parent: unknown,
      args: { input: Record<string, unknown> },
      context: { currentUser?: { id: string } },
    ) => Promise<unknown>;
  }).handoffSession;

const input = {
  sourceSessionId: 'sess-1',
  targetAcpServerType: 'claude_code',
  strategy: 'HYBRID' as const,
  recentTurnsCount: 6,
  includeGitDiff: true,
  customNote: '请接手',
};

describe('handoffSession resolver（T-HOFG1）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('未认证 → Not authenticated（不进入服务层）', async () => {
    await expect(mutation()(undefined, { input }, {})).rejects.toThrow('Not authenticated');
    expect(sessionHandoffService.handoffSession).not.toHaveBeenCalled();
  });

  it('透传入参并返回 { session }', async () => {
    vi.mocked(sessionHandoffService.handoffSession).mockResolvedValue({
      session: { id: 'sess-new' },
    });
    const result = await mutation()(undefined, { input }, { currentUser: { id: 'user-1' } });
    expect(sessionHandoffService.handoffSession).toHaveBeenCalledWith(
      expect.objectContaining({ sourceSessionId: 'sess-1', targetAcpServerType: 'claude_code' }),
      'user-1',
    );
    expect(result).toEqual({ session: { id: 'sess-new' } });
  });

  it('业务 GraphQLError（HANDOFF_* / BAD_USER_INPUT / session is ended）逐字透传', async () => {
    for (const [message, code] of [
      ['HANDOFF_TARGET_UNAVAILABLE', 'HANDOFF_TARGET_UNAVAILABLE'],
      ['HANDOFF_SOURCE_UNAVAILABLE', 'HANDOFF_SOURCE_UNAVAILABLE'],
      ['BAD_USER_INPUT', 'BAD_USER_INPUT'],
    ] as const) {
      vi.mocked(sessionHandoffService.handoffSession).mockRejectedValueOnce(
        new GraphQLError(message, { extensions: { code } }),
      );
      await expect(
        mutation()(undefined, { input }, { currentUser: { id: 'user-1' } }),
      ).rejects.toMatchObject({ message, extensions: { code } });
    }
    vi.mocked(sessionHandoffService.handoffSession).mockRejectedValueOnce(
      new GraphQLError('session is ended'),
    );
    await expect(
      mutation()(undefined, { input }, { currentUser: { id: 'user-1' } }),
    ).rejects.toThrow('session is ended');
  });

  it('未知异常遮蔽为 internal error', async () => {
    vi.mocked(sessionHandoffService.handoffSession).mockRejectedValue(new Error('boom'));
    await expect(
      mutation()(undefined, { input }, { currentUser: { id: 'user-1' } }),
    ).rejects.toThrow('internal error');
  });
});
