import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const mocks = vi.hoisted(() => ({
  stopConnection: vi.fn(async (..._args: unknown[]) => undefined),
  stopWechatConnection: vi.fn(async (..._args: unknown[]) => undefined),
  stopWechatQrPollers: vi.fn(async (..._args: unknown[]) => undefined),
  reconcile: vi.fn(async () => undefined),
  health: vi.fn(async (..._args: unknown[]) => ({ status: 'DISCONNECTED', lastEventAt: null, lastErrorCode: null, updatedAt: null })),
}));

vi.mock('./im-workspace-context.js', () => ({
  assertTenantAdminForIm: vi.fn(async () => undefined),
}));
vi.mock('./im-bootstrap.js', () => ({
  stopImConnectionRuntime: (...a: unknown[]) => mocks.stopConnection(...a),
  reconcileImRuntime: () => mocks.reconcile(),
  stopImWechatConnectionRuntime: (...a: unknown[]) => mocks.stopWechatConnection(...a),
  stopImWechatQrPollers: (...a: unknown[]) => mocks.stopWechatQrPollers(...a),
}));
vi.mock('./im-health-service.js', () => ({
  imHealthService: { get: (...a: unknown[]) => mocks.health(...a) },
}));

import { ImAppConnection } from '../../models/im-app-connection.js';
import { ImUserBinding } from '../../models/im-user-binding.js';
import { encrypt } from '../crypto.js';
import { resolveQqSecret } from './qq-secret.js';
import { decryptConnectionCredentialsStrict, ImAppConnectionService } from './im-app-connection-service.js';

let server: MongoMemoryServer;
const TENANT = '507f1f77bcf86cd799439011';
const USER = '507f1f77bcf86cd799439012';
const SECRET = 'super-secret-token-value';

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-im-app-connection-test'));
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

describe('ImAppConnectionService', () => {
  const service = new ImAppConnectionService();

  it('整包加密凭据、仅回显键名、轮换密文变化、模式变更重校验、软删同名重建', async () => {
    const created = await service.create(USER, TENANT, {
      platform: 'SLACK', name: 'slack-a', mode: 'EVENTS_API',
      credentials: [{ key: 'botToken', secret: SECRET }, { key: 'signingSecret', secret: 'sign-secret' }],
    });
    expect(created.configuredCredentials.sort()).toEqual(['botToken', 'signingSecret']);
    expect(JSON.stringify(created)).not.toContain(SECRET);
    const raw = await ImAppConnection.findById(created.id).lean();
    expect(raw?.credentialsEncrypted?.ciphertext).toBeTruthy();
    expect(JSON.stringify(raw?.credentialsEncrypted)).not.toContain(SECRET);
    expect(decryptConnectionCredentialsStrict(raw as never).botToken).toBe(SECRET);

    const beforeCipher = raw!.credentialsEncrypted!.ciphertext;
    const rotated = await service.update(USER, TENANT, created.id, {
      credentials: [{ key: 'botToken', secret: 'rotated-token' }],
    });
    expect(rotated.configuredCredentials.sort()).toEqual(['botToken', 'signingSecret']);
    const afterRaw = await ImAppConnection.findById(created.id).lean();
    expect(afterRaw!.credentialsEncrypted!.ciphertext).not.toBe(beforeCipher);
    expect(decryptConnectionCredentialsStrict(afterRaw as never).botToken).toBe('rotated-token');
    expect(decryptConnectionCredentialsStrict(afterRaw as never).signingSecret).toBe('sign-secret');

    // 模式变更需重新校验必填凭据（SOCKET_MODE 需 appToken）
    await expect(
      service.update(USER, TENANT, created.id, { mode: 'SOCKET_MODE' }),
    ).rejects.toThrow('im credentials required');

    // update 触发停止旧运行时并重启（凭据轮换/启停）
    expect(mocks.stopConnection).toHaveBeenCalledWith(created.id);
    expect(mocks.stopWechatQrPollers).not.toHaveBeenCalled();
    expect(mocks.reconcile).toHaveBeenCalled();

    // 软删 + 同名重建
    await service.delete(USER, TENANT, created.id);
    const deleted = await ImAppConnection.findById(created.id).lean();
    expect(deleted?.deletedAt).toBeTruthy();
    expect(deleted?.enabled).toBe(false);
    const recreated = await service.create(USER, TENANT, {
      platform: 'SLACK', name: 'slack-a', mode: 'EVENTS_API',
      credentials: [{ key: 'botToken', secret: 'x' }, { key: 'signingSecret', secret: 'y' }],
    });
    expect(recreated.id).not.toBe(created.id);
  });

  it('WECHAT 必须 credentials: [] 且不写租户级密文；未知键/错误模式/缺失凭据拒绝', async () => {
    const wechat = await service.create(USER, TENANT, {
      platform: 'WECHAT', name: 'wx-a', mode: 'ILINK_POLLING', credentials: [],
    });
    expect(wechat.configuredCredentials).toEqual([]);
    const raw = await ImAppConnection.findById(wechat.id).lean();
    expect(raw?.credentialsEncrypted).toBeNull();
    await expect(service.create(USER, TENANT, {
      platform: 'WECHAT', name: 'wx-b', mode: 'ILINK_POLLING',
      credentials: [{ key: 'botToken', secret: 'x' }],
    })).rejects.toThrow('IM_INVALID_CONFIGURATION');
    await expect(service.create(USER, TENANT, {
      platform: 'SLACK', name: 'bad-mode', mode: 'WEBHOOK', credentials: [],
    })).rejects.toThrow('IM_INVALID_CONNECTION_MODE');
    await expect(service.create(USER, TENANT, {
      platform: 'SLACK', name: 'missing', mode: 'EVENTS_API', credentials: [{ key: 'botToken', secret: 'x' }],
    })).rejects.toThrow('im credentials required');
    await expect(service.create(USER, TENANT, {
      platform: 'SLACK', name: 'unknown-key', mode: 'EVENTS_API',
      credentials: [{ key: 'botToken', secret: 'x' }, { key: 'signingSecret', secret: 'y' }, { key: 'nope', secret: 'z' }],
    })).rejects.toThrow('im credential key invalid');
    expect(() => decryptConnectionCredentialsStrict({ platform: 'SLACK', credentialsEncrypted: null })).toThrow(
      'IM_CREDENTIALS_UNAVAILABLE',
    );
  });

  it('WECHAT 停用/启用/删除触发停止该连接下 binding poller 与活跃 QR poller', async () => {
    const wechat = await service.create(USER, TENANT, {
      platform: 'WECHAT', name: 'wx-c', mode: 'ILINK_POLLING', credentials: [],
    });
    await service.update(USER, TENANT, wechat.id, { enabled: false });
    expect(mocks.stopWechatConnection).toHaveBeenCalledWith(wechat.id);
    expect(mocks.stopWechatQrPollers).toHaveBeenCalledWith(wechat.id);
    expect(mocks.stopWechatQrPollers).toHaveBeenCalledTimes(1);
    expect(mocks.reconcile).not.toHaveBeenCalled();

    await service.update(USER, TENANT, wechat.id, { enabled: true });
    expect(mocks.stopWechatQrPollers).toHaveBeenCalledTimes(1);
    expect(mocks.reconcile).toHaveBeenCalledTimes(1);

    await service.update(USER, TENANT, wechat.id, { enabled: false });
    expect(mocks.stopWechatQrPollers).toHaveBeenCalledTimes(2);

    const deleted = await service.delete(USER, TENANT, wechat.id);
    expect(deleted).toBe(true);
    expect(mocks.stopWechatQrPollers).toHaveBeenCalledTimes(3);
    expect(mocks.stopWechatQrPollers).toHaveBeenLastCalledWith(wechat.id);
    expect(mocks.stopWechatConnection).toHaveBeenLastCalledWith(wechat.id);
  });

  it('连通测试 WECHAT 无 binding 返回通道配置有效说明且不发送', async () => {
    const wechat = await service.create(USER, TENANT, {
      platform: 'WECHAT', name: 'wx-test', mode: 'ILINK_POLLING', credentials: [],
    });
    const result = await service.testConnection(USER, TENANT, wechat.id);
    expect(result.success).toBe(true);
    expect(result.errorCode).toBeNull();
    expect(result.errorMessage).toContain('通道配置有效');
  });

  it('QQ 仅 appSecret 可创建 WEBHOOK/WEBSOCKET；含 botSecret 按非法键拒绝；缺/空白 appSecret 按必填拒绝', async () => {
    const qqSecret = 'qq-only-app-secret';
    const hook = await service.create(USER, TENANT, {
      platform: 'QQ', name: 'qq-hook', mode: 'WEBHOOK',
      publicConfig: { appId: 'qq-app-1', interactiveButtons: false },
      credentials: [{ key: 'appSecret', secret: qqSecret }],
    });
    expect(hook.configuredCredentials).toEqual(['appSecret']);
    expect(JSON.stringify(hook)).not.toContain(qqSecret);
    const hookRaw = await ImAppConnection.findById(hook.id).lean();
    expect(hookRaw?.credentialsEncrypted).toBeTruthy();
    expect(JSON.stringify(hookRaw?.credentialsEncrypted)).not.toContain(qqSecret);
    expect(hookRaw?.credentialKeys).toEqual(['appSecret']);
    expect(hookRaw?.credentialsUpdatedAt).toBeTruthy();
    expect(hookRaw?.publicConfig).toEqual({ appId: 'qq-app-1', interactiveButtons: false });
    expect(decryptConnectionCredentialsStrict(hookRaw as never).appSecret).toBe(qqSecret);

    const ws = await service.create(USER, TENANT, {
      platform: 'QQ', name: 'qq-ws', mode: 'WEBSOCKET',
      publicConfig: { appId: 'qq-app-2' },
      credentials: [{ key: 'appSecret', secret: 'qq-ws-secret' }],
    });
    expect(ws.configuredCredentials).toEqual(['appSecret']);

    await expect(service.create(USER, TENANT, {
      platform: 'QQ', name: 'qq-bad-bot-only', mode: 'WEBHOOK',
      publicConfig: { appId: 'qq-app-3' },
      credentials: [{ key: 'botSecret', secret: 'legacy-bot' }],
    })).rejects.toThrow('im credential key invalid');
    await expect(service.create(USER, TENANT, {
      platform: 'QQ', name: 'qq-bad-both', mode: 'WEBHOOK',
      publicConfig: { appId: 'qq-app-4' },
      credentials: [
        { key: 'appSecret', secret: 'app' },
        { key: 'botSecret', secret: 'bot' },
      ],
    })).rejects.toThrow('im credential key invalid');
    await expect(service.create(USER, TENANT, {
      platform: 'QQ', name: 'qq-empty', mode: 'WEBHOOK',
      publicConfig: { appId: 'qq-app-5' },
      credentials: [],
    })).rejects.toThrow('im credentials required');
    await expect(service.create(USER, TENANT, {
      platform: 'QQ', name: 'qq-blank', mode: 'WEBHOOK',
      publicConfig: { appId: 'qq-app-6' },
      credentials: [{ key: 'appSecret', secret: '   ' }],
    })).rejects.toThrow('im credentials required');
    await expect(service.create(USER, TENANT, {
      platform: 'QQ', name: 'qq-missing-appid', mode: 'WEBHOOK',
      publicConfig: {},
      credentials: [{ key: 'appSecret', secret: 'app' }],
    })).rejects.toThrow('IM_INVALID_CONFIGURATION');
    expect(
      await ImAppConnection.countDocuments({
        tenantId: TENANT,
        platform: 'QQ',
        name: { $in: ['qq-bad-bot-only', 'qq-bad-both', 'qq-empty', 'qq-blank', 'qq-missing-appid'] },
      }),
    ).toBe(0);
  });

  it('QQ 历史 appSecret+botSecret：编辑不重填成功并保留历史键/密文；提交 botSecret 仍按非法键拒绝', async () => {
    const legacyCipher = encrypt(JSON.stringify({ appSecret: 'legacy-app', botSecret: 'legacy-bot' }));
    const legacy = await ImAppConnection.create({
      userId: USER, tenantId: TENANT, platform: 'QQ', name: 'qq-legacy-both', mode: 'WEBHOOK',
      enabled: true, publicConfig: { appId: 'legacy-app-id' },
      credentialsEncrypted: legacyCipher,
      credentialKeys: ['appSecret', 'botSecret'],
      credentialsUpdatedAt: new Date('2026-01-01T00:00:00.000Z'),
      deletedAt: null,
    });
    const updated = await service.update(USER, TENANT, String(legacy._id), {
      name: 'qq-legacy-both-renamed',
      enabled: false,
      publicConfig: { appId: 'legacy-app-id-2', publicKey: 'explicit-key' },
    });
    expect(updated.name).toBe('qq-legacy-both-renamed');
    expect(updated.enabled).toBe(false);
    expect(updated.configuredCredentials.sort()).toEqual(['appSecret', 'botSecret']);
    expect(JSON.stringify(updated)).not.toContain('legacy-app');
    const rawAfter = await ImAppConnection.findById(legacy._id).lean();
    expect(rawAfter?.credentialsEncrypted?.ciphertext).toBe(legacyCipher.ciphertext);
    expect(rawAfter?.credentialsEncrypted?.iv).toBe(legacyCipher.iv);
    expect(rawAfter?.credentialKeys.sort()).toEqual(['appSecret', 'botSecret']);
    expect(rawAfter?.publicConfig).toEqual({ appId: 'legacy-app-id-2', publicKey: 'explicit-key' });
    const decrypted = decryptConnectionCredentialsStrict(rawAfter as never);
    expect(decrypted).toEqual({ appSecret: 'legacy-app', botSecret: 'legacy-bot' });
    expect(resolveQqSecret(decrypted)).toBe('legacy-app');

    await expect(service.update(USER, TENANT, String(legacy._id), {
      credentials: [{ key: 'botSecret', secret: 'new-bot' }],
    })).rejects.toThrow('im credential key invalid');
    const rawRejected = await ImAppConnection.findById(legacy._id).lean();
    expect(rawRejected?.credentialsEncrypted?.ciphertext).toBe(legacyCipher.ciphertext);
    expect(decryptConnectionCredentialsStrict(rawRejected as never).botSecret).toBe('legacy-bot');
  });

  it('QQ 历史仅 botSecret：更新名称需补 appSecret；补充后以 appSecret 为准并保留历史键', async () => {
    const legacyCipher = encrypt(JSON.stringify({ botSecret: 'legacy-only' }));
    const legacy = await ImAppConnection.create({
      userId: USER, tenantId: TENANT, platform: 'QQ', name: 'qq-legacy-bot-only', mode: 'WEBHOOK',
      enabled: true, publicConfig: { appId: 'legacy-app-id' },
      credentialsEncrypted: legacyCipher,
      credentialKeys: ['botSecret'],
      credentialsUpdatedAt: new Date('2026-01-01T00:00:00.000Z'),
      deletedAt: null,
    });
    await expect(service.update(USER, TENANT, String(legacy._id), {
      name: 'qq-legacy-bot-only-renamed',
    })).rejects.toThrow('im credentials required');
    const rawUnchanged = await ImAppConnection.findById(legacy._id).lean();
    expect(rawUnchanged?.credentialsEncrypted?.ciphertext).toBe(legacyCipher.ciphertext);
    expect(rawUnchanged?.credentialKeys).toEqual(['botSecret']);

    const updated = await service.update(USER, TENANT, String(legacy._id), {
      credentials: [{ key: 'appSecret', secret: 'new-app' }],
    });
    expect(updated.configuredCredentials).toContain('appSecret');
    expect(updated.configuredCredentials).toContain('botSecret');
    const rawAfter = await ImAppConnection.findById(legacy._id).lean();
    const decrypted = decryptConnectionCredentialsStrict(rawAfter as never);
    expect(decrypted).toEqual({ appSecret: 'new-app', botSecret: 'legacy-only' });
    expect(resolveQqSecret(decrypted)).toBe('new-app');
  });

  it('QQ 轮换 appSecret：密文与 credentialsUpdatedAt 更新，旧值不可用', async () => {
    const created = await service.create(USER, TENANT, {
      platform: 'QQ', name: 'qq-rotate', mode: 'WEBHOOK',
      publicConfig: { appId: 'qq-rotate-app' },
      credentials: [{ key: 'appSecret', secret: 'secret-old' }],
    });
    const beforeRaw = await ImAppConnection.findById(created.id).lean();
    const beforeCipher = beforeRaw!.credentialsEncrypted!.ciphertext;
    await ImAppConnection.updateOne({ _id: created.id }, { $set: { credentialsUpdatedAt: new Date('2026-01-01T00:00:00.000Z') } });
    const rotated = await service.update(USER, TENANT, created.id, {
      credentials: [{ key: 'appSecret', secret: 'secret-new' }],
    });
    expect(rotated.configuredCredentials).toEqual(['appSecret']);
    const afterRaw = await ImAppConnection.findById(created.id).lean();
    expect(afterRaw!.credentialsEncrypted!.ciphertext).not.toBe(beforeCipher);
    expect(afterRaw!.credentialsUpdatedAt!.getTime()).toBeGreaterThan(new Date('2026-01-01T00:00:00.000Z').getTime());
    const decrypted = decryptConnectionCredentialsStrict(afterRaw as never);
    expect(decrypted).toEqual({ appSecret: 'secret-new' });
    expect(JSON.stringify(rotated)).not.toContain('secret-new');
  });
});
