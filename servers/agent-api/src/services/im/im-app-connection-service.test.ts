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
});
