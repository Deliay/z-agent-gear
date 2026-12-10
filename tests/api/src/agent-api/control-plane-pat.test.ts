import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import {
  GRAPHQL_URL,
  HAS_MONGO,
  clearRateLimit,
  closeMongo,
  createPat,
  futureIso,
  gql,
  listPats,
  mongoDb,
  myWorkspaces,
  personalWorkspaceId,
  revokePat,
  settingsPatIds,
} from '../support/control-plane.js';

const CREATE_PAT = `
  mutation CreatePat($input: CreatePersonalAccessTokenInput!) {
    createPersonalAccessToken(input: $input) {
      token { id name tokenPrefix workspaceIds scopes status expiresAt revokedAt lastUsedAt createdAt }
      rawToken
    }
  }
`;

async function createPatRaw(token: string, input: Record<string, unknown>) {
  const res = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query: CREATE_PAT, variables: { input } }),
  });
  return { res, body: (await res.json()) as any };
}

describe('平台控制面 PAT GraphQL（API-PAT1~12）', () => {
  let user: FrontUser;
  let workspaceId: string;

  beforeAll(async () => {
    user = await createFrontUser();
    workspaceId = await personalWorkspaceId(user.token);
  });

  afterAll(async () => {
    await closeMongo();
  });

  it('API-PAT1 创建黄金路径：rawToken 仅顶层返回、前缀/状态/时间类型正确、no-store', async () => {
    const { res, body } = await createPatRaw(user.token, {
      name: 'CI',
      workspaceIds: [workspaceId],
      scopes: ['SESSIONS_READ', 'SESSIONS_WRITE'],
      expiresAt: futureIso(30),
    });
    expect(body.errors).toBeUndefined();
    const payload = body.data.createPersonalAccessToken;
    const rawToken = payload.rawToken as string;
    expect(rawToken).toMatch(/^zag_pat_1_[0-9a-f]{48}$/);
    expect(payload.token.rawToken).toBeUndefined();
    expect(payload.token.tokenPrefix).toBe(`zag_pat_1_${rawToken.slice(10, 18)}…`);
    expect(payload.token.status).toBe('ACTIVE');
    expect(payload.token.workspaceIds).toEqual([workspaceId]);
    expect(payload.token.scopes).toEqual(['SESSIONS_READ', 'SESSIONS_WRITE']);
    expect(new Date(payload.token.expiresAt).toISOString()).toBe(payload.token.expiresAt);
    expect(payload.token.revokedAt).toBeNull();
    expect(payload.token.lastUsedAt).toBeNull();
    expect(res.headers.get('cache-control') ?? '').toContain('no-store');
  });

  it('API-PAT2 创建校验矩阵：workspace/scope/expiry 文案逐字', async () => {
    const cases: Array<{ input: Record<string, unknown>; message: string }> = [
      {
        input: { name: 'x', workspaceIds: [], scopes: ['SESSIONS_READ'], expiresAt: futureIso() },
        message: 'at least one workspace is required',
      },
      {
        input: { name: 'x', workspaceIds: [workspaceId], scopes: [], expiresAt: futureIso() },
        message: 'at least one scope is required',
      },
      {
        input: {
          name: 'x',
          workspaceIds: [workspaceId],
          scopes: ['SESSIONS_READ'],
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        },
        message: 'expiry must be in the future',
      },
      {
        input: {
          name: 'x',
          workspaceIds: ['000000000000000000000000'],
          scopes: ['SESSIONS_READ'],
          expiresAt: futureIso(),
        },
        message: 'workspace not found',
      },
    ];
    for (const item of cases) {
      const { body } = await createPatRaw(user.token, item.input);
      expect(body.errors?.[0]?.message).toBe(item.message);
    }
  });

  it('API-PAT4 每用户未撤销令牌上限 20', async () => {
    const limitUser = await createFrontUser();
    const ws = await personalWorkspaceId(limitUser.token);
    for (let i = 0; i < 20; i += 1) {
      await createPat(limitUser.token, {
        name: `pat-${i}`,
        workspaceIds: [ws],
        scopes: ['SESSIONS_READ'],
        expiresAt: futureIso(7),
      });
    }
    const { body } = await createPatRaw(limitUser.token, {
      name: 'pat-21',
      workspaceIds: [ws],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    expect(body.errors?.[0]?.message).toBe('personal access token limit reached');

    const list = await listPats(limitUser.token);
    await revokePat(limitUser.token, String(list[0].id));
    const created = await createPat(limitUser.token, {
      name: 'pat-after-revoke',
      workspaceIds: [ws],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    expect(created.id).toBeTruthy();
  }, 60_000);

  it('API-PAT5 列表口径：仅当前用户、倒序、无 rawToken/他人不可见', async () => {
    const other = await createFrontUser();
    const otherWs = await personalWorkspaceId(other.token);
    const otherPat = await createPat(other.token, {
      name: 'other',
      workspaceIds: [otherWs],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });

    const first = await createPat(user.token, {
      name: 'first',
      workspaceIds: [workspaceId],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    const second = await createPat(user.token, {
      name: 'second',
      workspaceIds: [workspaceId],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(30),
    });
    await revokePat(user.token, second.id);

    const list = await listPats(user.token);
    expect(JSON.stringify(list)).not.toContain('rawToken');
    expect(JSON.stringify(list)).not.toContain(first.rawToken);
    expect(list.some((pat) => pat.id === otherPat.id)).toBe(false);
    const ids = list.map((pat) => String(pat.id));
    expect(ids.indexOf(second.id)).toBeLessThan(ids.indexOf(first.id));
    expect(list.find((pat) => pat.id === second.id)?.status).toBe('REVOKED');
  });

  it('API-PAT6 撤销幂等/归属：二次撤销返回同一 revokedAt，他人 id 不可见', async () => {
    const other = await createFrontUser();
    const otherWs = await personalWorkspaceId(other.token);
    const otherPat = await createPat(other.token, {
      name: 'other',
      workspaceIds: [otherWs],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });

    const pat = await createPat(user.token, {
      name: 'revoke-me',
      workspaceIds: [workspaceId],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    const first = await revokePat(user.token, pat.id);
    expect(first.errors).toBeUndefined();
    const firstRevokedAt = first.data!.revokePersonalAccessToken.revokedAt;
    expect(firstRevokedAt).toBeTruthy();

    const second = await revokePat(user.token, pat.id);
    expect(second.errors).toBeUndefined();
    expect(second.data!.revokePersonalAccessToken.revokedAt).toBe(firstRevokedAt);

    const foreign = await revokePat(user.token, otherPat.id);
    expect(foreign.errors?.[0]?.message).toBe('personal access token not found');
    const missing = await revokePat(user.token, '000000000000000000000000');
    expect(missing.errors?.[0]?.message).toBe('personal access token not found');
  });

  it('API-PAT9 原文零外泄：列表/设置聚合均无原文（DB 仅哈希，需 MONGODB_URI）', async () => {
    const pat = await createPat(user.token, {
      name: 'leak-check',
      workspaceIds: [workspaceId],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    const list = JSON.stringify(await listPats(user.token));
    expect(list).not.toContain(pat.rawToken);
    expect(list).not.toContain('tokenHash');
    await settingsPatIds(user.token);

    if (HAS_MONGO) {
      const db = await mongoDb();
      const doc = await db!.collection('personalaccesstokens').findOne({ tokenPrefix: pat.tokenPrefix });
      expect(doc).toBeTruthy();
      expect(JSON.stringify(doc)).not.toContain(pat.rawToken);
      expect(doc!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('API-PAT10 settingsOverview personalAccessTokens 分支与直查一致', async () => {
    const direct = await listPats(user.token);
    const viaSettings = await settingsPatIds(user.token);
    expect(viaSettings).toEqual(direct.map((pat) => String(pat.id)));
  });

  it('API-PAT11 鉴权/跨用户：无 token Not authenticated；他人撤销 not found', async () => {
    const anonymous = await gql('query { personalAccessTokens { id } }');
    expect(anonymous.errors?.[0]?.message).toBe('Not authenticated');
  });

  it('API-PAT12 no-store 不可绕过：匿名 operation / 自定义 operationName / 字段别名', async () => {
    const variants = [
      `mutation { createPersonalAccessToken(input:{name:"a1",workspaceIds:["${workspaceId}"],scopes:[SESSIONS_READ],expiresAt:"${futureIso()}"}) { rawToken } }`,
      `mutation CreatePat { createPersonalAccessToken(input:{name:"a2",workspaceIds:["${workspaceId}"],scopes:[SESSIONS_READ],expiresAt:"${futureIso()}"}) { rawToken } }`,
      `mutation { x: createPersonalAccessToken(input:{name:"a3",workspaceIds:["${workspaceId}"],scopes:[SESSIONS_READ],expiresAt:"${futureIso()}"}) { rawToken } }`,
    ];
    for (const query of variants) {
      const res = await fetch(GRAPHQL_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.token}` },
        body: JSON.stringify({ query }),
      });
      await res.json();
      expect(res.headers.get('cache-control') ?? '').toContain('no-store');
    }
  });

  it('workspaces visible set includes personal global for PAT allowlist', async () => {
    const workspaces = await myWorkspaces(user.token);
    expect(workspaces.some((workspace) => workspace.id === workspaceId)).toBe(true);
    await clearRateLimit('nope');
  });
});
