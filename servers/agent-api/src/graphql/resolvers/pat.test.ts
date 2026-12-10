import { describe, it, expect, vi, afterEach } from 'vitest';
import { patResolvers } from './pat.js';
import { PAT_ERRORS, personalAccessTokenService } from '../../services/personal-access-token-service.js';

const context = {
  currentUser: { id: 'u1', tenantId: 't1', name: 'U' },
  tenantId: 't1',
  workspaceAccess: { id: 'w1', tenantId: 't1' },
} as never;

afterEach(() => vi.restoreAllMocks());

describe('PAT resolver（T-GQLPAT1）', () => {
  it('create 透传 userId/tenantId 并返回 rawToken（仅一次）', async () => {
    const create = vi.spyOn(personalAccessTokenService, 'create').mockResolvedValue({
      token: { id: 'p1' } as never,
      rawToken: 'zag_pat_1_' + 'a'.repeat(48),
    });
    const result = (await patResolvers.Mutation.createPersonalAccessToken(
      undefined,
      { input: { name: 'x', workspaceIds: ['w1'], scopes: ['SESSIONS_READ'], expiresAt: 'x' } },
      context,
    )) as { rawToken: string };
    expect(create).toHaveBeenCalledWith('u1', 't1', expect.anything());
    expect(result.rawToken).toMatch(/^zag_pat_1_/);
  });

  it('list 返回服务层白名单结果（无 rawToken）', async () => {
    vi.spyOn(personalAccessTokenService, 'listByUser').mockResolvedValue([
      { id: 'p1', tokenPrefix: 'zag_pat_1_aaaaaaaa…' } as never,
    ]);
    const result = (await patResolvers.Query.personalAccessTokens(
      undefined,
      {},
      context,
    )) as unknown as Array<Record<string, unknown>>;
    expect(JSON.stringify(result)).not.toContain('rawToken');
    expect(result[0].tokenPrefix).toBe('zag_pat_1_aaaaaaaa…');
  });

  it('错误文案白名单逐字透传', async () => {
    vi.spyOn(personalAccessTokenService, 'revoke').mockRejectedValue(
      new Error(PAT_ERRORS.notFound),
    );
    await expect(
      patResolvers.Mutation.revokePersonalAccessToken(undefined, { id: 'p1' }, context),
    ).rejects.toThrow(PAT_ERRORS.notFound);
  });

  it('未登录 → Not authenticated', async () => {
    await expect(
      patResolvers.Query.personalAccessTokens(undefined, {}, { currentUser: null } as never),
    ).rejects.toThrow('Not authenticated');
  });
});
