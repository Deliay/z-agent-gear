import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { PersonalAccessToken } from '../models/personal-access-token.js';
import { workspaceService } from './workspace-service.js';
import {
  PAT_ERRORS,
  PAT_TOKEN_PATTERN,
  hashPat,
  personalAccessTokenService,
} from './personal-access-token-service.js';

const USER_ID = '507f1f77bcf86cd799439011';
const TENANT_ID = '507f1f77bcf86cd799439012';
const WORKSPACE_ID = '507f1f77bcf86cd799439013';

function accessibleWorkspaces() {
  return [
    {
      workspace: { _id: WORKSPACE_ID, name: '全局', tenantId: TENANT_ID, type: 'global' },
      tenantName: '个人',
      role: 'admin' as const,
    },
  ];
}

function futureIso(): string {
  return new Date(Date.now() + 86_400_000).toISOString();
}

beforeEach(() => {
  personalAccessTokenService.resetThrottle();
});

afterEach(() => vi.restoreAllMocks());

describe('personal-access-token-service（T-PAT1~8）', () => {
  it('T-PAT1 签发：rawToken 形态 + sha256 + 前缀，仅返回一次', async () => {
    vi.spyOn(workspaceService, 'accessibleWorkspaces').mockResolvedValue(accessibleWorkspaces() as never);
    vi.spyOn(PersonalAccessToken, 'countDocuments').mockResolvedValue(0 as never);
    const captured: { value?: Record<string, unknown> } = {};
    vi.spyOn(PersonalAccessToken, 'create').mockImplementation((async (input: never) => {
      captured.value = input as Record<string, unknown>;
      return {
        toObject: () => ({
          _id: '507f1f77bcf86cd799439014',
          ...(input as Record<string, unknown>),
          createdAt: new Date(),
          revokedAt: null,
          lastUsedAt: null,
        }),
      };
    }) as never);

    const { token, rawToken } = await personalAccessTokenService.create(USER_ID, TENANT_ID, {
      name: ' CI ',
      workspaceIds: [WORKSPACE_ID],
      scopes: ['SESSIONS_READ', 'SESSIONS_READ'],
      expiresAt: futureIso(),
    });

    expect(rawToken).toMatch(PAT_TOKEN_PATTERN);
    expect(captured.value?.tokenHash).toBe(hashPat(rawToken));
    expect(captured.value?.name).toBe('CI');
    expect(captured.value?.workspaceIds).toHaveLength(1);
    expect(captured.value?.scopes).toEqual(['SESSIONS_READ']);
    expect(token.tokenPrefix).toBe(`zag_pat_1_${rawToken.slice(10, 18)}…`);
    expect(JSON.stringify(token)).not.toContain(rawToken);
  });

  it('T-PAT2 创建校验：空 workspace / 空 scope / 过去过期 / 越界 workspace', async () => {
    await expect(
      personalAccessTokenService.create(USER_ID, TENANT_ID, {
        name: 'x',
        workspaceIds: [],
        scopes: ['SESSIONS_READ'],
        expiresAt: futureIso(),
      }),
    ).rejects.toThrow(PAT_ERRORS.workspaceRequired);

    vi.spyOn(workspaceService, 'accessibleWorkspaces').mockResolvedValue(accessibleWorkspaces() as never);
    await expect(
      personalAccessTokenService.create(USER_ID, TENANT_ID, {
        name: 'x',
        workspaceIds: [WORKSPACE_ID],
        scopes: [],
        expiresAt: futureIso(),
      }),
    ).rejects.toThrow(PAT_ERRORS.scopeRequired);
    await expect(
      personalAccessTokenService.create(USER_ID, TENANT_ID, {
        name: 'x',
        workspaceIds: [WORKSPACE_ID],
        scopes: ['SESSIONS_READ'],
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      }),
    ).rejects.toThrow(PAT_ERRORS.expiryFuture);
    await expect(
      personalAccessTokenService.create(USER_ID, TENANT_ID, {
        name: 'x',
        workspaceIds: ['507f1f77bcf86cd799439099'],
        scopes: ['SESSIONS_READ'],
        expiresAt: futureIso(),
      }),
    ).rejects.toThrow(PAT_ERRORS.workspaceNotFound);
  });

  it('T-PAT3 上限：20 个未撤销后第 21 个被拒', async () => {
    vi.spyOn(workspaceService, 'accessibleWorkspaces').mockResolvedValue(accessibleWorkspaces() as never);
    vi.spyOn(PersonalAccessToken, 'countDocuments').mockResolvedValue(20 as never);
    await expect(
      personalAccessTokenService.create(USER_ID, TENANT_ID, {
        name: 'x',
        workspaceIds: [WORKSPACE_ID],
        scopes: ['SESSIONS_READ'],
        expiresAt: futureIso(),
      }),
    ).rejects.toThrow(PAT_ERRORS.limitReached);
  });

  it('T-PAT4 撤销幂等：已撤销返回同一 revokedAt，不二次写', async () => {
    const revokedAt = new Date('2026-12-01T00:00:00.000Z');
    vi.spyOn(PersonalAccessToken, 'findOne').mockReturnValue({
      lean: async () => ({
        _id: '507f1f77bcf86cd799439014',
        userId: USER_ID,
        name: 'x',
        tokenPrefix: 'zag_pat_1_aaaaaaaa…',
        workspaceIds: [WORKSPACE_ID],
        scopes: ['SESSIONS_READ'],
        expiresAt: new Date(Date.now() + 100000),
        revokedAt,
        lastUsedAt: null,
        createdAt: new Date('2026-11-01T00:00:00.000Z'),
      }),
    } as never);
    const updateSpy = vi.spyOn(PersonalAccessToken, 'findOneAndUpdate');

    const view = await personalAccessTokenService.revoke(USER_ID, '507f1f77bcf86cd799439014');
    expect(view.status).toBe('REVOKED');
    expect(view.revokedAt).toBe(revokedAt.toISOString());
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('T-PAT4 撤销归属：不存在/他人 → personal access token not found', async () => {
    vi.spyOn(PersonalAccessToken, 'findOne').mockReturnValue({ lean: async () => null } as never);
    await expect(
      personalAccessTokenService.revoke(USER_ID, '507f1f77bcf86cd799439014'),
    ).rejects.toThrow(PAT_ERRORS.notFound);
  });

  it('T-PAT6 鉴权：tokenHash 点查不带 userId，命中返回载荷', async () => {
    const raw = `zag_pat_1_${'a'.repeat(48)}`;
    const findSpy = vi.spyOn(PersonalAccessToken, 'findOne').mockReturnValue({
      lean: async () => ({
        _id: '507f1f77bcf86cd799439014',
        userId: USER_ID,
        tenantId: TENANT_ID,
        workspaceIds: [WORKSPACE_ID],
        scopes: ['SESSIONS_READ', 'SESSIONS_WRITE'],
        expiresAt: new Date(Date.now() + 100000),
        revokedAt: null,
      }),
    } as never);
    vi.spyOn(PersonalAccessToken, 'updateOne').mockResolvedValue({} as never);

    const result = await personalAccessTokenService.authenticate(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.auth.patId).toBe('507f1f77bcf86cd799439014');
      expect(result.auth.userId).toBe(USER_ID);
      expect(result.auth.workspaceIds).toEqual([WORKSPACE_ID]);
    }
    expect(findSpy.mock.calls[0][0]).toEqual({ tokenHash: hashPat(raw) });
  });

  it('T-PAT7 lastUsedAt 60s 节流：连续鉴权至多一次写库', async () => {
    const raw = `zag_pat_1_${'b'.repeat(48)}`;
    vi.spyOn(PersonalAccessToken, 'findOne').mockReturnValue({
      lean: async () => ({
        _id: '507f1f77bcf86cd799439014',
        userId: USER_ID,
        tenantId: TENANT_ID,
        workspaceIds: [WORKSPACE_ID],
        scopes: ['SESSIONS_READ'],
        expiresAt: new Date(Date.now() + 100000),
        revokedAt: null,
      }),
    } as never);
    const updateSpy = vi.spyOn(PersonalAccessToken, 'updateOne').mockResolvedValue({} as never);

    await personalAccessTokenService.authenticate(raw);
    await personalAccessTokenService.authenticate(raw);
    await personalAccessTokenService.authenticate(raw);
    expect(updateSpy).toHaveBeenCalledTimes(1);
  });

  it('T-PAT5 过期/撤销/非法形态鉴权失败码', async () => {
    const expired = `zag_pat_1_${'c'.repeat(48)}`;
    vi.spyOn(PersonalAccessToken, 'findOne').mockReturnValue({
      lean: async () => ({
        _id: '507f1f77bcf86cd799439014',
        userId: USER_ID,
        tenantId: TENANT_ID,
        workspaceIds: [WORKSPACE_ID],
        scopes: ['SESSIONS_READ'],
        expiresAt: new Date(Date.now() - 1000),
        revokedAt: null,
      }),
    } as never);
    expect(await personalAccessTokenService.authenticate(expired)).toEqual({
      ok: false,
      code: 'PAT_EXPIRED',
    });

    vi.spyOn(PersonalAccessToken, 'findOne').mockReturnValue({
      lean: async () => ({
        _id: '507f1f77bcf86cd799439015',
        userId: USER_ID,
        tenantId: TENANT_ID,
        workspaceIds: [WORKSPACE_ID],
        scopes: ['SESSIONS_READ'],
        expiresAt: new Date(Date.now() + 100000),
        revokedAt: new Date(),
      }),
    } as never);
    expect(await personalAccessTokenService.authenticate(`zag_pat_1_${'d'.repeat(48)}`)).toEqual({
      ok: false,
      code: 'PAT_REVOKED',
    });

    expect(await personalAccessTokenService.authenticate('Bearer x')).toEqual({
      ok: false,
      code: 'PAT_INVALID',
    });
  });

  it('T-PAT8 原文零外泄：listByUser 不出参 rawToken/tokenHash', async () => {
    vi.spyOn(PersonalAccessToken, 'find').mockReturnValue({
      sort: () => ({
        lean: async () => [
          {
            _id: '507f1f77bcf86cd799439014',
            userId: USER_ID,
            name: 'x',
            tokenHash: 'deadbeef',
            tokenPrefix: 'zag_pat_1_aaaaaaaa…',
            workspaceIds: [WORKSPACE_ID],
            scopes: ['SESSIONS_READ'],
            expiresAt: new Date(Date.now() + 100000),
            revokedAt: null,
            lastUsedAt: null,
            createdAt: new Date(),
          },
        ],
      }),
    } as never);

    const list = await personalAccessTokenService.listByUser(USER_ID);
    expect(JSON.stringify(list)).not.toContain('deadbeef');
    expect(JSON.stringify(list)).not.toContain('rawToken');
    expect(list[0].tokenPrefix).toBe('zag_pat_1_aaaaaaaa…');
    expect(crypto.createHash('sha256').update('x').digest('hex')).toHaveLength(64);
  });
});
