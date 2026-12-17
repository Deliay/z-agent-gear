import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { apiKeyService, ApiKeyNotFoundError } from './api-key-service.js';
import { BillingApiKey } from '../../models/billing-api-key.js';
import { connectTestDb, clearTestDb, disconnectTestDb } from './testing/mongo.js';

describe('ApiKeyService', () => {
  beforeAll(async () => {
    await connectTestDb();
  }, 60000);
  afterAll(async () => {
    await disconnectTestDb();
  });
  beforeEach(async () => {
    await clearTestDb();
  });

  it('T-A3: 生成返回一次性完整 secret，列表只含前缀，校验成功更新 lastUsedAt', async () => {
    const accountId = new mongoose.Types.ObjectId().toString();
    const ownerId = new mongoose.Types.ObjectId().toString();
    const { apiKey, secret } = await apiKeyService.create({
      accountId,
      ownerType: 'front_user',
      ownerId,
      name: 'my-key',
    });
    expect(secret).toMatch(/^zag_sk_[0-9a-f]{32}$/);
    expect(secret.startsWith(apiKey.keyPrefix)).toBe(true);
    expect(apiKey.status).toBe('active');

    const verified = await apiKeyService.verify(secret);
    expect(verified?.id).toBe(apiKey.id);
    expect(verified?.accountId).toBe(accountId);

    const list = await apiKeyService.list('front_user', ownerId);
    expect(list).toHaveLength(1);
    expect(list[0].keyPrefix).toBe(apiKey.keyPrefix);
    expect((list[0] as unknown as { secret?: string }).secret).toBeUndefined();
    expect((await apiKeyService.list('front_user', ownerId))[0].lastUsedAt).not.toBeNull();
  });

  it('T-A4: 吊销后立即失效；非本人不可吊销', async () => {
    const accountId = new mongoose.Types.ObjectId().toString();
    const ownerId = new mongoose.Types.ObjectId().toString();
    const { apiKey, secret } = await apiKeyService.create({
      accountId,
      ownerType: 'front_user',
      ownerId,
      name: 'k',
    });
    await expect(
      apiKeyService.revoke(apiKey.id, {
        ownerType: 'front_user',
        ownerId: new mongoose.Types.ObjectId().toString(),
      }),
    ).rejects.toThrow();

    const revoked = await apiKeyService.revoke(apiKey.id, { ownerType: 'front_user', ownerId });
    expect(revoked.status).toBe('revoked');
    expect(await apiKeyService.verify(secret)).toBeNull();
  });

  it('非法/未知 Key 返回 null，空名称拒绝', async () => {
    expect(await apiKeyService.verify('not-a-key')).toBeNull();
    expect(await apiKeyService.verify('zag_sk_ffffffffffffffffffffffffffffffff')).toBeNull();
    await expect(
      apiKeyService.create({
        accountId: new mongoose.Types.ObjectId().toString(),
        ownerType: 'front_user',
        ownerId: 'u1',
        name: '   ',
      }),
    ).rejects.toThrow();
  });

  it('T-WDC5: 云容器 ID 非法（create / createCloudHostScopedKey 统一文案）', async () => {
    const base = {
      accountId: new mongoose.Types.ObjectId().toString(),
      ownerType: 'front_user' as const,
      ownerId: 'u-invalid-host',
      name: 'host-key',
      cloudHostId: 'not-an-object-id',
    };
    await expect(
      apiKeyService.create({ ...base, scope: 'cloud_host' }),
    ).rejects.toThrow('云容器 ID 非法');
    await expect(apiKeyService.createCloudHostScopedKey(base)).rejects.toThrow('云容器 ID 非法');
  });

  // ===== Phase 2：scope=cloud_host 运行专用 Key =====

  it('T-BK1: 账号 Key 回归 — scope=account、cloudHostId/expiresAt 为 null', async () => {
    const ownerId = new mongoose.Types.ObjectId().toString();
    const { apiKey, secret } = await apiKeyService.create({
      accountId: new mongoose.Types.ObjectId().toString(),
      ownerType: 'front_user',
      ownerId,
      name: 'account-key',
    });
    expect(apiKey.scope).toBe('account');
    expect(apiKey.cloudHostId).toBeNull();
    expect(apiKey.expiresAt).toBeNull();

    const verified = await apiKeyService.verify(secret);
    expect(verified).toMatchObject({
      id: apiKey.id,
      scope: 'account',
      cloudHostId: null,
      expiresAt: null,
    });

    const list = await apiKeyService.list('front_user', ownerId);
    expect(list).toHaveLength(1);
    expect(list[0].scope).toBe('account');
  });

  it('T-BK2: createCloudHostScopedKey 落库 scope/cloudHostId（无有效期），明文仅一次且不落库', async () => {
    const accountId = new mongoose.Types.ObjectId().toString();
    const ownerId = new mongoose.Types.ObjectId().toString();
    const cloudHostId = new mongoose.Types.ObjectId().toString();
    const { apiKey, secret } = await apiKeyService.createCloudHostScopedKey({
      accountId,
      ownerType: 'front_user',
      ownerId,
      name: 'host-key',
      cloudHostId,
    });

    expect(apiKey.scope).toBe('cloud_host');
    expect(apiKey.cloudHostId).toBe(cloudHostId);
    // 云电脑 Key 随容器回收：不再写固定有效期。
    expect(apiKey.expiresAt).toBeNull();

    const verified = await apiKeyService.verify(secret);
    expect(verified).toMatchObject({ id: apiKey.id, scope: 'cloud_host', cloudHostId });
    expect(verified?.expiresAt).toBeNull();

    const list = await apiKeyService.list('front_user', ownerId);
    expect(list).toHaveLength(1);
    expect((list[0] as unknown as { secret?: string }).secret).toBeUndefined();
  });

  it('T-BK16: Key 明文不落库（库内仅前缀 + 哈希）', async () => {
    const cloudHostId = new mongoose.Types.ObjectId().toString();
    const { secret } = await apiKeyService.createCloudHostScopedKey({
      accountId: new mongoose.Types.ObjectId().toString(),
      ownerType: 'front_user',
      ownerId: 'u-secret',
      name: 'host-key',
      cloudHostId,
    });
    const raw = await mongoose.connection.db!
      .collection('billingapikeys')
      .find({})
      .toArray();
    expect(raw).toHaveLength(1);
    expect(JSON.stringify(raw)).not.toContain(secret);
    expect(String(raw[0].keyHash)).not.toBe(secret);
    expect(String(raw[0].keyPrefix)).toBe(secret.slice(0, 16));
  });

  it('T-BK3: 同宿主重复铸造 — 旧 active Key 被撤销，旧明文失效', async () => {
    const accountId = new mongoose.Types.ObjectId().toString();
    const cloudHostId = new mongoose.Types.ObjectId().toString();
    const first = await apiKeyService.createCloudHostScopedKey({
      accountId,
      ownerType: 'front_user',
      ownerId: 'u-rotate',
      name: 'host-key-1',
      cloudHostId,
    });
    const second = await apiKeyService.createCloudHostScopedKey({
      accountId,
      ownerType: 'front_user',
      ownerId: 'u-rotate',
      name: 'host-key-2',
      cloudHostId,
    });

    expect(await apiKeyService.verify(first.secret)).toBeNull();
    expect((await apiKeyService.verify(second.secret))?.id).toBe(second.apiKey.id);

    const active = await BillingApiKey.find({ cloudHostId, status: 'active' }).lean();
    expect(active).toHaveLength(1);
    expect(String(active[0]._id)).toBe(second.apiKey.id);
  });

  it('B-4: 同宿主并发铸造串行化 — 最终仅 1 枚 active Key，其余明文失效', async () => {
    const accountId = new mongoose.Types.ObjectId().toString();
    const cloudHostId = new mongoose.Types.ObjectId().toString();
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        apiKeyService.createCloudHostScopedKey({
          accountId,
          ownerType: 'front_user',
          ownerId: 'u-concurrent',
          name: `host-key-${index}`,
          cloudHostId,
        }),
      ),
    );

    const active = await BillingApiKey.find({ cloudHostId, status: 'active' }).lean();
    expect(active).toHaveLength(1);
    const winner = results.find((result) => result.apiKey.id === String(active[0]._id));
    expect(winner).toBeDefined();
    expect((await apiKeyService.verify(winner!.secret))?.id).toBe(winner!.apiKey.id);
    for (const result of results) {
      if (result === winner) continue;
      expect(await apiKeyService.verify(result.secret)).toBeNull();
    }
  });

  it('R2-13: 持 cloudHost 锁串行执行（判别力锚定，max concurrency = 1）', async () => {
    const cloudHostId = new mongoose.Types.ObjectId().toString();
    const accountId = new mongoose.Types.ObjectId().toString();
    const originalCreate = apiKeyService.create.bind(apiKeyService);
    let active = 0;
    let maxActive = 0;
    const spy = vi.spyOn(apiKeyService, 'create').mockImplementation(async (input) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const created = await originalCreate(input);
      active -= 1;
      return created;
    });

    try {
      await Promise.all(
        Array.from({ length: 3 }, (_, index) =>
          apiKeyService.createCloudHostScopedKey({
            accountId,
            ownerType: 'front_user',
            ownerId: 'u-lock',
            name: `lock-${index}`,
            cloudHostId,
          }),
        ),
      );
    } finally {
      spy.mockRestore();
    }

    expect(maxActive).toBe(1);
    expect(await BillingApiKey.countDocuments({ cloudHostId, status: 'active' })).toBe(1);
  });

  it('T-BK4: verify 对历史遗留的过期 Key 仍返回 null（兼容旧数据）', async () => {
    const { secret } = await apiKeyService.createCloudHostScopedKey({
      accountId: new mongoose.Types.ObjectId().toString(),
      ownerType: 'front_user',
      ownerId: 'u-expired',
      name: 'expired-key',
      cloudHostId: new mongoose.Types.ObjectId().toString(),
    });
    const { BillingApiKey } = await import('../../models/billing-api-key.js');
    await BillingApiKey.updateMany(
      { scope: 'cloud_host', ownerId: 'u-expired' },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    expect(await apiKeyService.verify(secret)).toBeNull();
  });

  it('T-BK6: revokeById 幂等、未知 id 报 ApiKeyNotFoundError、不要求 owner', async () => {
    const { apiKey } = await apiKeyService.createCloudHostScopedKey({
      accountId: new mongoose.Types.ObjectId().toString(),
      ownerType: 'front_user',
      ownerId: 'u-revoke',
      name: 'k',
      cloudHostId: new mongoose.Types.ObjectId().toString()
    });

    const first = await apiKeyService.revokeById(apiKey.id);
    expect(first.status).toBe('revoked');
    // 幂等：重复撤销仍返回同一 Key
    const second = await apiKeyService.revokeById(apiKey.id);
    expect(second.id).toBe(apiKey.id);
    expect(second.status).toBe('revoked');

    await expect(
      apiKeyService.revokeById(new mongoose.Types.ObjectId().toString()),
    ).rejects.toBeInstanceOf(ApiKeyNotFoundError);
    await expect(apiKeyService.revokeById('not-an-object-id')).rejects.toBeInstanceOf(
      ApiKeyNotFoundError,
    );
  });

  it('T-BK7: revokeByCloudHost 撤销同宿主全部 active，重复调用幂等', async () => {
    const accountId = new mongoose.Types.ObjectId().toString();
    const cloudHostId = new mongoose.Types.ObjectId().toString();
    const otherHostId = new mongoose.Types.ObjectId().toString();
    // 直接落库模拟历史遗留的同宿主多枚 active Key（轮换前数据）
    await BillingApiKey.create([
      {
        accountId,
        ownerType: 'front_user',
        ownerId: 'u-host',
        name: 'a',
        keyPrefix: 'zag_sk_aaaaaaaa',
        keyHash: 'h1',
        scope: 'cloud_host',
        cloudHostId,
      },
      {
        accountId,
        ownerType: 'front_user',
        ownerId: 'u-host',
        name: 'b',
        keyPrefix: 'zag_sk_bbbbbbbb',
        keyHash: 'h2',
        scope: 'cloud_host',
        cloudHostId,
      },
      {
        accountId,
        ownerType: 'front_user',
        ownerId: 'u-host',
        name: 'c',
        keyPrefix: 'zag_sk_cccccccc',
        keyHash: 'h3',
        scope: 'cloud_host',
        cloudHostId: otherHostId,
      },
    ]);

    expect(await apiKeyService.revokeByCloudHost(cloudHostId)).toBe(2);
    expect(await BillingApiKey.countDocuments({ cloudHostId, status: 'active' })).toBe(0);
    expect(await BillingApiKey.countDocuments({ cloudHostId: otherHostId, status: 'active' })).toBe(1);
    // 幂等
    expect(await apiKeyService.revokeByCloudHost(cloudHostId)).toBe(0);
  });

  it('T-BK2/U: cloud_host 必填合法 cloudHostId', async () => {
    await expect(
      apiKeyService.createCloudHostScopedKey({
        accountId: new mongoose.Types.ObjectId().toString(),
        ownerType: 'front_user',
        ownerId: 'u',
        name: 'k',
        cloudHostId: 'not-an-object-id',
      }),
    ).rejects.toThrow();
  });
  it('T-PRVBK1: session scope 铸造绑定 sessionId + TTL 24h，revokeBySession 幂等', async () => {
    const sessionId = new mongoose.Types.ObjectId().toString();
    const accountId = new mongoose.Types.ObjectId().toString();
    const { apiKey, secret } = await apiKeyService.createSessionScopedKey({
      accountId,
      ownerType: 'front_user',
      ownerId: 'u-session',
      name: 'session-key',
      sessionId,
    });
    expect(apiKey.scope).toBe('session');
    expect(apiKey.sessionId).toBe(sessionId);
    expect(apiKey.expiresAt).not.toBeNull();
    const ttl = (apiKey.expiresAt as Date).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(ttl).toBeLessThanOrEqual(24 * 60 * 60 * 1000 + 5000);

    const verified = await apiKeyService.verify(secret);
    expect(verified?.scope).toBe('session');
    expect(verified?.sessionId).toBe(sessionId);

    // 同会话重复铸造（恢复）撤销旧 Key，保证同一时刻仅一枚 active
    const reissued = await apiKeyService.createSessionScopedKey({
      accountId,
      ownerType: 'front_user',
      ownerId: 'u-session',
      name: 'session-key',
      sessionId,
    });
    expect(await apiKeyService.verify(secret)).toBeNull();
    expect((await apiKeyService.verify(reissued.secret))?.sessionId).toBe(sessionId);

    expect(await apiKeyService.revokeBySession(sessionId)).toBe(1);
    expect(await apiKeyService.verify(reissued.secret)).toBeNull();
    expect(await apiKeyService.revokeBySession(sessionId)).toBe(0);
    // 非 ObjectId 不抛错，按 0 处理
    expect(await apiKeyService.revokeBySession('not-an-id')).toBe(0);
  });

  it('T-PRVBK2: verify() 拒绝已过期 session Key（时点校验）', async () => {
    const sessionId = new mongoose.Types.ObjectId().toString();
    const { secret } = await apiKeyService.createSessionScopedKey({
      accountId: new mongoose.Types.ObjectId().toString(),
      ownerType: 'front_user',
      ownerId: 'u-session',
      name: 'session-key',
      sessionId,
    });
    await BillingApiKey.updateMany(
      { scope: 'session', sessionId },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    expect(await apiKeyService.verify(secret)).toBeNull();
  });

  it('T-PRVBK3: session 必填合法 sessionId；account/cloud_host 零回归（expiresAt 恒 null）', async () => {
    await expect(
      apiKeyService.createSessionScopedKey({
        accountId: new mongoose.Types.ObjectId().toString(),
        ownerType: 'front_user',
        ownerId: 'u',
        name: 'k',
        sessionId: 'not-an-object-id',
      }),
    ).rejects.toThrow();
    const accountKey = await apiKeyService.create({
      accountId: new mongoose.Types.ObjectId().toString(),
      ownerType: 'front_user',
      ownerId: 'u',
      name: 'account',
    });
    expect(accountKey.apiKey.expiresAt).toBeNull();
    expect(accountKey.apiKey.sessionId).toBeNull();
  });
});
