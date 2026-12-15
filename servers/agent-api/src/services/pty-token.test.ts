import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  redis: {
    set: vi.fn(),
    getdel: vi.fn(),
  },
  logger: {
    info: vi.fn(),
  },
}));

vi.mock('../middleware/redis.js', () => ({ getRedisClient: () => h.redis }));
vi.mock('../observability/logger.js', () => ({
  logger: { child: () => h.logger },
}));

import {
  PTY_TOKEN_TTL_SECONDS,
  consumePtyToken,
  issuePtyToken,
  ptyTokenKey,
  type PtyTokenClaims,
} from './pty-token.js';

const CLAIMS: PtyTokenClaims = {
  userId: 'user-1',
  tenantId: 'tenant-1',
  workspaceId: 'workspace-1',
  sessionId: 'session-1',
  controllerId: 'controller-1',
  cwd: '/work/tree',
  ptyId: 'session-1:pty-uuid',
};

describe('pty-token（T-PTYT）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.redis.set.mockResolvedValue('OK');
  });

  it('T-PTYT1: 令牌为 32 字节随机 hex，claims 七字段完整，TTL 60s', async () => {
    const issued = await issuePtyToken(CLAIMS);
    expect(issued.token).toMatch(/^[0-9a-f]{64}$/);
    expect(issued.ptyId).toBe(CLAIMS.ptyId);
    expect(h.redis.set).toHaveBeenCalledWith(
      ptyTokenKey(issued.token),
      JSON.stringify(CLAIMS),
      'EX',
      PTY_TOKEN_TTL_SECONDS,
    );
    expect(PTY_TOKEN_TTL_SECONDS).toBe(60);
    const claims = JSON.parse(h.redis.set.mock.calls[0][1] as string) as PtyTokenClaims;
    expect(Object.keys(claims).sort()).toEqual([
      'controllerId',
      'cwd',
      'ptyId',
      'sessionId',
      'tenantId',
      'userId',
      'workspaceId',
    ]);
  });

  it('T-PTYT2: ptyId 缺省由服务端预分配 {sessionId}:{uuid}', async () => {
    const issued = await issuePtyToken({ ...CLAIMS, ptyId: undefined as unknown as string });
    expect(issued.ptyId).toMatch(/^session-1:[0-9a-f-]{36}$/);
    const claims = JSON.parse(h.redis.set.mock.calls[0][1] as string) as PtyTokenClaims;
    expect(claims.ptyId).toBe(issued.ptyId);
  });

  it('T-PTYT3: GETDEL 一次性消费，缺失/复用统一返回 null', async () => {
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(CLAIMS));
    await expect(consumePtyToken('token-a')).resolves.toEqual(CLAIMS);
    h.redis.getdel.mockResolvedValueOnce(null);
    await expect(consumePtyToken('token-a')).resolves.toBeNull();
  });

  it('T-PTYT4: 损坏 JSON / 空 token 视为无效', async () => {
    h.redis.getdel.mockResolvedValueOnce('{not-json');
    await expect(consumePtyToken('bad')).resolves.toBeNull();
    await expect(consumePtyToken('')).resolves.toBeNull();
  });

  it('T-PTYT5: 审计记录签发元数据且不含 token 明文', async () => {
    const issued = await issuePtyToken(CLAIMS);
    expect(h.logger.info).toHaveBeenCalled();
    const payload = h.logger.info.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.action).toBe('session.pty-token.issue');
    expect(payload.sessionId).toBe(CLAIMS.sessionId);
    expect(payload.ptyId).toBe(CLAIMS.ptyId);
    expect(JSON.stringify(payload)).not.toContain(issued.token);
  });

  it('T-WFRS12: resourceScopeId claims 可选（旧令牌兼容）且非字符串视为非法', async () => {
    const legacy = { ...CLAIMS } as Record<string, unknown>;
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(legacy));
    await expect(consumePtyToken('legacy-token')).resolves.toEqual(CLAIMS);

    const scoped = { ...CLAIMS, resourceScopeId: 'a'.repeat(24) };
    h.redis.getdel.mockResolvedValueOnce(JSON.stringify(scoped));
    await expect(consumePtyToken('scoped-token')).resolves.toEqual(scoped);

    h.redis.getdel.mockResolvedValueOnce(
      JSON.stringify({ ...CLAIMS, resourceScopeId: 123 }),
    );
    await expect(consumePtyToken('bad-scope-token')).resolves.toBeNull();
  });
});
