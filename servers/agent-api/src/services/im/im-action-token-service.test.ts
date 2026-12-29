import crypto from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { ImActionTokenService, actionCodeKey } from './im-action-token-service.js';

function createFakeRedis() {
  const map = new Map<string, string>();
  return {
    map,
    async get(key: string) {
      return map.get(key) ?? null;
    },
    async set(key: string, value: string) {
      map.set(key, value);
      return 'OK';
    },
    async eval(_script: string, _numKeys: number, key: string, bindingId: string, platform: string, tenantId: string, userId: string, nowMs: string) {
      const raw = map.get(key);
      if (!raw) return '__MISSING__';
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(raw);
      } catch {
        map.delete(key);
        return '__INVALID__';
      }
      if (
        obj.bindingId !== bindingId ||
        obj.platform !== platform ||
        obj.tenantId !== tenantId ||
        obj.userId !== userId
      ) {
        return '__MISMATCH__';
      }
      if (Number(obj.expiresAt) <= Number(nowMs)) {
        map.delete(key);
        return '__EXPIRED__';
      }
      map.delete(key);
      return raw;
    },
  };
}

describe('ImActionTokenService', () => {
  it('signs and verifies Action Token; rejects tamper and expiry', () => {
    const service = new ImActionTokenService();
    const { token } = service.signToken({
      targetKind: 'PERMISSION',
      interactionId: 'int-1',
      action: 'allow_once',
      optionId: 'allow_once',
      userId: 'u1',
      tenantId: 't1',
      workspaceId: 'w1',
      bindingId: 'b1',
    });
    const verified = service.verifyToken(token);
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.payload.targetKind).toBe('PERMISSION');
      expect(verified.payload.interactionId).toBe('int-1');
    }
    const tampered = token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a');
    expect(service.verifyToken(tampered)).toEqual({
      ok: false,
      reason: 'IM_ACTION_TOKEN_INVALID',
    });
    const expired = service.signToken({
      targetKind: 'WORKFLOW_HUMAN',
      workflowInstanceId: 'wf1',
      nodeId: 'n1',
      action: 'approve',
      userId: 'u1',
      tenantId: 't1',
      workspaceId: 'w1',
      bindingId: 'b1',
      maxExpiresAt: new Date(Date.now() - 1000),
    });
    expect(service.verifyToken(expired.token).ok).toBe(false);
  });

  it('issues one-time short code and consumes atomically only for matching binding', async () => {
    const redis = createFakeRedis();
    const service = new ImActionTokenService(() => redis as never);
    const issued = await service.issueCode({
      targetKind: 'PERMISSION',
      interactionId: 'int-1',
      userId: 'u1',
      tenantId: 't1',
      workspaceId: 'w1',
      bindingId: 'b1',
      platform: 'SLACK',
      actionSet: ['approve'],
      ttlSeconds: 120,
    });
    expect(await service.peekCode(issued.code)).toMatchObject({ bindingId: 'b1', platform: 'SLACK' });
    const mismatch = await service.consumeCode(issued.code, {
      bindingId: 'b2',
      platform: 'SLACK',
      tenantId: 't1',
      userId: 'u1',
    });
    expect(mismatch).toEqual({ ok: false, reason: 'mismatch' });
    expect(redis.map.has(actionCodeKey(issued.code))).toBe(true);
    const consumed = await service.consumeCode(issued.code, {
      bindingId: 'b1',
      platform: 'SLACK',
      tenantId: 't1',
      userId: 'u1',
    });
    expect(consumed.ok).toBe(true);
    expect(await service.peekCode(issued.code)).toBeNull();
    const again = await service.consumeCode(issued.code, {
      bindingId: 'b1',
      platform: 'SLACK',
      tenantId: 't1',
      userId: 'u1',
    });
    expect(again).toEqual({ ok: false, reason: 'invalid' });
  });

  it('accepts base64url payloads and enforces max expiresAt cap', () => {
    const service = new ImActionTokenService();
    const max = new Date(Date.now() + 5_000);
    const signed = service.signToken({
      targetKind: 'ELICITATION',
      interactionId: 'el-1',
      action: 'accept',
      userId: 'u1',
      tenantId: 't1',
      workspaceId: 'w1',
      bindingId: 'b1',
      ttlSeconds: 3600,
      maxExpiresAt: max,
    });
    const decoded = JSON.parse(Buffer.from(signed.token.split('.')[0], 'base64url').toString('utf8'));
    expect(decoded.exp).toBeLessThanOrEqual(Math.floor(max.getTime() / 1000));
    expect(crypto.randomUUID()).toBeTruthy();
  });
});
