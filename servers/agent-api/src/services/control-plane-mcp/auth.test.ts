import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Request, Response } from 'express';
import { personalAccessTokenService } from '../personal-access-token-service.js';
import { authenticateControlPlane, extractBearerToken } from './auth.js';

function fakeRes() {
  const out = { statusCode: 0, body: null as unknown };
  const res = {
    status(code: number) {
      out.statusCode = code;
      return res;
    },
    json(body: unknown) {
      out.body = body;
      return res;
    },
  };
  return { res: res as unknown as Response, out };
}

function req(headers: Record<string, string>, query: Record<string, unknown> = {}): Request {
  return { headers, query } as unknown as Request;
}

afterEach(() => vi.restoreAllMocks());

describe('T-CPMCP1 Bearer 鉴权', () => {
  it('仅接受 Authorization Bearer；query/cookie 不生效', () => {
    expect(extractBearerToken(req({ authorization: 'Bearer abc' }))).toBe('abc');
    expect(extractBearerToken(req({ authorization: 'Basic abc' }))).toBe('');
    expect(
      extractBearerToken(req({ cookie: 'token=zag_pat_1_x' }, { token: 'zag_pat_1_x' })),
    ).toBe('');
  });

  it('缺失/非法 → 401 PAT_INVALID', async () => {
    vi.spyOn(personalAccessTokenService, 'authenticate').mockResolvedValue({
      ok: false,
      code: 'PAT_INVALID',
    });
    const { res, out } = fakeRes();
    const auth = await authenticateControlPlane(req({}), res);
    expect(auth).toBeNull();
    expect(out.statusCode).toBe(401);
    expect(out.body).toEqual({ error: 'unauthorized', code: 'PAT_INVALID' });
  });

  it('过期/撤销 → 401 对应码', async () => {
    vi.spyOn(personalAccessTokenService, 'authenticate').mockResolvedValue({
      ok: false,
      code: 'PAT_EXPIRED',
    });
    const expired = fakeRes();
    await authenticateControlPlane(req({ authorization: 'Bearer x' }), expired.res);
    expect(expired.out.body).toEqual({ error: 'unauthorized', code: 'PAT_EXPIRED' });

    vi.spyOn(personalAccessTokenService, 'authenticate').mockResolvedValue({
      ok: false,
      code: 'PAT_REVOKED',
    });
    const revoked = fakeRes();
    await authenticateControlPlane(req({ authorization: 'Bearer x' }), revoked.res);
    expect(revoked.out.body).toEqual({ error: 'unauthorized', code: 'PAT_REVOKED' });
  });

  it('成功返回 ControlPlaneAuth', async () => {
    vi.spyOn(personalAccessTokenService, 'authenticate').mockResolvedValue({
      ok: true,
      auth: {
        patId: 'p1',
        userId: 'u1',
        tenantId: 't1',
        workspaceIds: ['w1'],
        scopes: ['SESSIONS_READ'],
      },
    });
    const { res } = fakeRes();
    const auth = await authenticateControlPlane(
      req({ authorization: 'Bearer zag_pat_1_x' }),
      res,
    );
    expect(auth?.patId).toBe('p1');
  });
});
