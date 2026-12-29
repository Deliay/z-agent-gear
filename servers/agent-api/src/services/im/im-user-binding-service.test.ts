import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const mocks = vi.hoisted(() => ({
  stopWechat: vi.fn(async (..._args: unknown[]) => undefined),
  contextDelete: vi.fn(async (..._args: unknown[]) => undefined),
}));

vi.mock('./im-bootstrap.js', () => ({
  stopImWechatRuntime: (...a: unknown[]) => mocks.stopWechat(...a),
}));
vi.mock('./im-wechat-context.js', () => ({
  wechatContextService: { delete: (...a: unknown[]) => mocks.contextDelete(...a), set: vi.fn(), get: vi.fn() },
}));
vi.mock('./im-lease-service.js', () => ({
  imLeaseService: { release: vi.fn(), acquire: vi.fn(), renew: vi.fn() },
  wechatLeaseKey: (id: string) => `im:gateway:lease:wechat:${id}`,
}));

import { ImAppConnection } from '../../models/im-app-connection.js';
import { ImUserBinding } from '../../models/im-user-binding.js';
import { ImUserBindingService, bindingCodeKey } from './im-user-binding-service.js';

let server: MongoMemoryServer;
const TENANT = '507f1f77bcf86cd799439011';
const USER_A = '507f1f77bcf86cd799439012';
const USER_B = '507f1f77bcf86cd799439013';

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-im-user-binding-test'));
  await ImUserBinding.collection.createIndex(
    { tenantId: 1, appConnectionId: 1, platform: 1, externalUserId: 1 },
    { unique: true, name: 'uniq_im_user_binding_external' },
  );
  await ImUserBinding.collection.createIndex(
    { tenantId: 1, userId: 1, appConnectionId: 1, platform: 1 },
    {
      unique: true,
      name: 'uniq_im_user_binding_wechat_user_active',
      partialFilterExpression: { status: 'ACTIVE', platform: 'WECHAT' },
    },
  );
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await ImAppConnection.deleteMany({});
  await ImUserBinding.deleteMany({});
});

function createRedis() {
  const map = new Map<string, string>();
  return {
    map,
    async getdel(key: string) {
      const value = map.get(key) ?? null;
      map.delete(key);
      return value;
    },
    async set(key: string, value: string, _ex?: string, _ttl?: number, nx?: string) {
      if (nx === 'NX' && map.has(key)) return null;
      map.set(key, value);
      return 'OK';
    },
    async eval(script: string, _n: number, key: string, token: string) {
      if (script.includes("get") && map.get(key) === token) {
        map.delete(key);
        return 1;
      }
      return 0;
    },
  };
}

async function createConnection(platformTenant = TENANT) {
  return ImAppConnection.create({
    userId: USER_A, tenantId: platformTenant, platform: 'SLACK', name: `slack-${Math.random().toString(36).slice(2, 8)}`, mode: 'EVENTS_API',
    credentialsEncrypted: { iv: 'a'.repeat(32), ciphertext: 'b'.repeat(32), tag: 'c'.repeat(32) },
  });
}

describe('ImUserBindingService', () => {
  it('绑定码一次性/跨接入失败/同 externalUserId ACTIVE 冲突/REVOKED 复用', async () => {
    const redis = createRedis();
    const service = new ImUserBindingService(() => redis as never);
    const conn1 = await createConnection();
    const conn2 = await createConnection();
    const issued = await service.generateLinkCode(USER_A, TENANT, String(conn1._id));
    expect(issued.instruction).toContain('/zag link');
    const raw = redis.map.get(bindingCodeKey(issued.code));
    expect(raw).toBeTruthy();
    const event = { platform: 'SLACK' as const, externalUserId: 'U1', displayName: 'Alice', connectionId: String(conn1._id), text: '' };
    const binding = await service.consumeLinkCode(event, issued.code);
    expect(binding.status).toBe('ACTIVE');
    const createdDoc = await ImUserBinding.findById(binding.id).lean();
    expect(String(createdDoc?.userId)).toBe(USER_A);
    await expect(service.consumeLinkCode(event, issued.code)).rejects.toThrow('IM_LINK_CODE_INVALID');

    // 跨接入使用绑定码失败（码已一次性消费）
    const code2 = await service.generateLinkCode(USER_A, TENANT, String(conn1._id));
    await expect(
      service.consumeLinkCode({ ...event, connectionId: String(conn2._id) }, code2.code),
    ).rejects.toThrow('IM_LINK_CODE_INVALID');

    // 同 externalUserId ACTIVE 属他人 → IM_BINDING_CONFLICT
    const codeB = await service.generateLinkCode(USER_B, TENANT, String(conn1._id));
    await expect(service.consumeLinkCode({ ...event, externalUserId: 'U1' }, codeB.code)).rejects.toThrow(
      'IM_BINDING_CONFLICT',
    );

    // 解绑后 REVOKED 可复用同一文档重新绑定（切归属/ACTIVE）
    await ImUserBinding.updateOne({ _id: binding.id }, { $set: { status: 'REVOKED', revokedAt: new Date() } });
    const codeB2 = await service.generateLinkCode(USER_B, TENANT, String(conn1._id));
    const rebound = await service.consumeLinkCode({ ...event, externalUserId: 'U1' }, codeB2.code);
    expect(rebound.status).toBe('ACTIVE');
    const reboundDoc = await ImUserBinding.findById(binding.id).lean();
    expect(String(reboundDoc?.userId)).toBe(USER_B);
  });

  it('并发同用户 upsert 不误报冲突（E11000 同 userId 复用）；他人 ACTIVE 仍冲突', async () => {
    const redis = createRedis();
    const service = new ImUserBindingService(() => redis as never);
    const conn = await createConnection();
    const input = {
      userId: USER_A, tenantId: TENANT, appConnectionId: String(conn._id), platform: 'SLACK' as const,
      externalUserId: 'U-CONCURRENT', displayName: 'A', bindMethod: 'LINK_CODE' as const,
    };
    const results = await Promise.all([service.upsertActiveBinding(input), service.upsertActiveBinding(input)]);
    expect(results.every((r) => r.status === 'ACTIVE')).toBe(true);
    expect(await ImUserBinding.countDocuments({ externalUserId: 'U-CONCURRENT' })).toBe(1);

    await expect(
      service.upsertActiveBinding({ ...input, userId: USER_B, externalUserId: 'U-CONCURRENT' }),
    ).rejects.toThrow('IM_BINDING_CONFLICT');
  });

  it('WECHAT 解绑清空成员凭据/游标/context_token 并停止本地轮询', async () => {
    const redis = createRedis();
    const service = new ImUserBindingService(() => redis as never);
    const conn = await ImAppConnection.create({
      userId: USER_A, tenantId: TENANT, platform: 'WECHAT', name: 'wx', mode: 'ILINK_POLLING',
      credentialsEncrypted: null, credentialKeys: [],
    });
    const binding = await ImUserBinding.create({
      userId: USER_A, tenantId: TENANT, appConnectionId: conn._id, platform: 'WECHAT',
      externalUserId: 'wx-u', bindMethod: 'QR', status: 'ACTIVE', boundAt: new Date(),
      wechatCredentialEncrypted: { iv: 'a'.repeat(32), ciphertext: 'b'.repeat(32), tag: 'c'.repeat(32) },
      wechatCredentialUpdatedAt: new Date(), wechatCursor: 'cursor-1',
    });
    await service.revoke(USER_A, TENANT, String(binding._id));
    const after = await ImUserBinding.findById(binding._id).lean();
    expect(after?.status).toBe('REVOKED');
    expect(after?.wechatCredentialEncrypted).toBeNull();
    expect(after?.wechatCursor).toBeNull();
    expect(after?.revokedAt).toBeTruthy();
    expect(mocks.contextDelete).toHaveBeenCalledWith(String(binding._id));
    expect(mocks.stopWechat).toHaveBeenCalledWith(String(binding._id));
    await expect(service.revoke(USER_B, TENANT, String(binding._id))).rejects.toThrow('IM_BINDING_NOT_FOUND');
  });

  it('WECHAT 同用户同接入不同 ilink_user_id / 并发他人复用 REVOKED 均只保留一个 ACTIVE', async () => {
    const redis = createRedis();
    const service = new ImUserBindingService(() => redis as never);
    const conn = await ImAppConnection.create({
      userId: USER_A, tenantId: TENANT, platform: 'WECHAT', name: 'wx-conflict', mode: 'ILINK_POLLING',
      credentialsEncrypted: null, credentialKeys: [],
    });
    const cred = { iv: 'a'.repeat(32), ciphertext: 'b'.repeat(32), tag: 'c'.repeat(32) };
    const first = await service.upsertActiveBinding({
      userId: USER_A, tenantId: TENANT, appConnectionId: String(conn._id), platform: 'WECHAT',
      externalUserId: 'ilink-1', bindMethod: 'QR', wechatCredentialEncrypted: cred,
      wechatCredentialUpdatedAt: new Date(),
    });
    expect(first.status).toBe('ACTIVE');
    await expect(
      service.upsertActiveBinding({
        userId: USER_A, tenantId: TENANT, appConnectionId: String(conn._id), platform: 'WECHAT',
        externalUserId: 'ilink-2', bindMethod: 'QR', wechatCredentialEncrypted: cred,
        wechatCredentialUpdatedAt: new Date(),
      }),
    ).rejects.toThrow('IM_BINDING_CONFLICT');
    expect(await ImUserBinding.countDocuments({ tenantId: TENANT, userId: USER_A, platform: 'WECHAT', status: 'ACTIVE' })).toBe(1);

    // 并发两个用户抢同一 REVOKED 标识：仅在无他人 ACTIVE 时成功，最终唯一 ACTIVE 属同一人
    await ImUserBinding.collection.insertOne({
      userId: new mongoose.Types.ObjectId(USER_A), tenantId: new mongoose.Types.ObjectId(TENANT),
      appConnectionId: conn._id, platform: 'SLACK', externalUserId: 'race-ext', displayName: null,
      bindMethod: 'LINK_CODE', status: 'REVOKED', boundAt: new Date(), revokedAt: new Date(),
      createdAt: new Date(), updatedAt: new Date(),
    });
    const slackConn = await createConnection();
    await ImUserBinding.updateOne(
      { externalUserId: 'race-ext' },
      { $set: { appConnectionId: slackConn._id, tenantId: TENANT, platform: 'SLACK', status: 'REVOKED' } },
    );
    const results = await Promise.allSettled([
      service.upsertActiveBinding({
        userId: USER_A, tenantId: TENANT, appConnectionId: String(slackConn._id), platform: 'SLACK',
        externalUserId: 'race-ext', bindMethod: 'LINK_CODE',
      }),
      service.upsertActiveBinding({
        userId: USER_B, tenantId: TENANT, appConnectionId: String(slackConn._id), platform: 'SLACK',
        externalUserId: 'race-ext', bindMethod: 'LINK_CODE',
      }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const active = await ImUserBinding.find({ externalUserId: 'race-ext', status: 'ACTIVE' }).lean();
    expect(active).toHaveLength(1);
  });

});
