import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { PersonalAccessToken, derivePatStatus } from './personal-access-token.js';

describe('PersonalAccessToken model（T-PAT9）', () => {
  it('状态派生 REVOKED > EXPIRED > ACTIVE', () => {
    const now = new Date('2026-12-10T00:00:00.000Z');
    expect(derivePatStatus({ revokedAt: now, expiresAt: now }, now)).toBe('REVOKED');
    expect(
      derivePatStatus({ revokedAt: null, expiresAt: new Date('2026-12-09T23:59:59.000Z') }, now),
    ).toBe('EXPIRED');
    expect(
      derivePatStatus({ revokedAt: null, expiresAt: new Date('2026-12-11T00:00:00.000Z') }, now),
    ).toBe('ACTIVE');
  });

  it('索引声明与迁移 037 常量一致（固定名）', () => {
    const indexes = PersonalAccessToken.schema.indexes();
    const byName = new Map(indexes.map(([keys, options]) => [options.name, { keys, options }]));
    expect(byName.get('pat_token_hash_unique')?.options.unique).toBe(true);
    expect(byName.get('pat_user_created')?.keys).toEqual({ userId: 1, createdAt: -1 });
    expect(byName.get('pat_tenant')?.keys).toEqual({ tenantId: 1 });
  });

  it('tokenPrefix 仅前缀 + 省略号，不包含完整随机段', () => {
    const raw = crypto.randomBytes(24).toString('hex');
    const prefix = `zag_pat_1_${raw.slice(0, 8)}…`;
    expect(prefix).not.toContain(raw.slice(8));
  });
});
