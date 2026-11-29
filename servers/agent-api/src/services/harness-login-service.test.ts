import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../middleware/redis.js', () => ({ getRedisClient: vi.fn() }));
vi.mock('../middleware/publish.js', () => ({ publish: vi.fn() }));
vi.mock('../services/workspace-context.js', () => ({ actorFilter: (userId: string) => ({ userId }) }));
vi.mock('../models/controller.js', () => ({
  Controller: { findOne: vi.fn(), find: vi.fn() },
}));
vi.mock('../models/cloud-host.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../models/cloud-host.js')>();
  return { ...actual, CloudHost: { findOne: vi.fn() } };
});

import {
  HarnessLoginService,
  HARNESS_CONTROLLER_NOT_FOUND_ERROR,
  HARNESS_CONTROLLER_OFFLINE_ERROR,
  HARNESS_LOGIN_IN_PROGRESS_ERROR,
  HARNESS_LOGIN_TIMEOUT_ERROR,
  HARNESS_LOGOUT_TIMEOUT_ERROR,
  HARNESS_VERSION_TOO_OLD_ERROR,
} from './harness-login-service.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { Controller } from '../models/controller.js';
import { CloudHost } from '../models/cloud-host.js';

const redis = { get: vi.fn(), set: vi.fn(), del: vi.fn() };

const ONLINE_CONTROLLER = { _id: 'ctrl-1', status: 'online', version: '2.26.0', keyId: 'k1' };

function controllerQuery(result: unknown) {
  return { lean: async () => result };
}

describe('HarnessLoginService', () => {
  let service: HarnessLoginService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(redis as never);
    vi.mocked(publish).mockResolvedValue(undefined as never);
    redis.get.mockResolvedValue(null);
    redis.set.mockResolvedValue('OK');
    redis.del.mockResolvedValue(1);
    vi.mocked(Controller.findOne).mockReturnValue(controllerQuery(ONLINE_CONTROLLER) as never);
    service = new HarnessLoginService({
      pollIntervalMs: 1,
      ackAttempts: 3,
      logoutAttempts: 3,
      statusAttempts: 3,
    });
  });

  it('T-HGO: 控制器不存在 / 离线 / 版本过旧分别抛错', async () => {
    vi.mocked(Controller.findOne).mockReturnValueOnce(controllerQuery(null) as never);
    await expect(
      service.start({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).rejects.toThrow(HARNESS_CONTROLLER_NOT_FOUND_ERROR);

    vi.mocked(Controller.findOne).mockReturnValueOnce(
      controllerQuery({ ...ONLINE_CONTROLLER, status: 'offline' }) as never,
    );
    await expect(
      service.start({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).rejects.toThrow(HARNESS_CONTROLLER_OFFLINE_ERROR);

    vi.mocked(Controller.findOne).mockReturnValueOnce(
      controllerQuery({ ...ONLINE_CONTROLLER, version: '2.25.0' }) as never,
    );
    await expect(
      service.start({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).rejects.toThrow(HARNESS_VERSION_TOO_OLD_ERROR);
  });

  it('T-HGL: start 发布命令并等待 ack；终态后释放单飞行', async () => {
    redis.get.mockResolvedValue(JSON.stringify({ dispatched: true }));
    const result = await service.start({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' });
    expect(result.dispatched).toBe(true);
    expect(result.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(publish).toHaveBeenCalledWith('harness:login:start', expect.objectContaining({
      requestId: result.requestId,
      controllerId: 'ctrl-1',
      serverType: 'kimi_code',
    }));
    // 单飞行：未收到 resolved 前第二次拒绝
    await expect(
      service.start({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).rejects.toThrow(HARNESS_LOGIN_IN_PROGRESS_ERROR);
    service.markResolved(result.requestId);
    expect(service.isInFlight('ctrl-1')).toBe(false);
  });

  it('T-HGL: ack 超时 / 离线失败回执 → 抛错并释放单飞行', async () => {
    redis.get.mockResolvedValue(null);
    await expect(
      service.start({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).rejects.toThrow(HARNESS_LOGIN_TIMEOUT_ERROR);
    expect(service.isInFlight('ctrl-1')).toBe(false);

    redis.get.mockResolvedValue(JSON.stringify({ success: false, error: 'controller offline' }));
    await expect(
      service.start({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).rejects.toThrow('controller offline');
    expect(service.isInFlight('ctrl-1')).toBe(false);
  });

  it('T-HGU: logout 成功/失败/超时', async () => {
    redis.get.mockResolvedValue(JSON.stringify({ success: true }));
    await expect(
      service.logout({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).resolves.toMatchObject({ success: true });

    redis.get.mockResolvedValue(JSON.stringify({ success: false, error: 'logout failed' }));
    await expect(
      service.logout({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).rejects.toThrow('logout failed');

    redis.get.mockResolvedValue(null);
    await expect(
      service.logout({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).rejects.toThrow(HARNESS_LOGOUT_TIMEOUT_ERROR);
  });

  it('T-HGS: status 三态映射 + 超时降级 UNKNOWN', async () => {
    redis.get.mockResolvedValue(JSON.stringify({ success: true, status: 'logged_in' }));
    await expect(
      service.status({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).resolves.toBe('LOGGED_IN');

    redis.get.mockResolvedValue(JSON.stringify({ success: true, status: 'logged_out' }));
    await expect(
      service.status({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).resolves.toBe('LOGGED_OUT');

    redis.get.mockResolvedValue(null);
    await expect(
      service.status({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).resolves.toBe('UNKNOWN');
  });

  it('T-HGG: 设置页聚合选取在线控制器；旧版本/无候选/失败 degrade UNKNOWN', async () => {
    vi.mocked(Controller.find).mockReturnValue({
      sort: () => ({ lean: async () => [{ _id: 'ctrl-local', type: 'local', version: '2.26.0' }] }),
    } as never);
    redis.get.mockResolvedValue(JSON.stringify({ success: true, status: 'logged_in' }));
    await expect(service.resolveSettingsStatus('u1')).resolves.toBe('LOGGED_IN');

    // 旧版本控制器跳过（不空等 6s）
    vi.mocked(Controller.find).mockReturnValue({
      sort: () => ({ lean: async () => [{ _id: 'ctrl-old', type: 'local', version: '2.25.0' }] }),
    } as never);
    await expect(service.resolveSettingsStatus('u1')).resolves.toBe('UNKNOWN');

    vi.mocked(Controller.find).mockReturnValue({
      sort: () => ({ lean: async () => [] }),
    } as never);
    await expect(service.resolveSettingsStatus('u1')).resolves.toBe('UNKNOWN');

    vi.mocked(Controller.find).mockReturnValue({
      sort: () => ({ lean: async () => [{ _id: 'ctrl-cloud', type: 'cloud', version: '2.26.0' }] }),
    } as never);
    // 云电脑 harnessTypes 为契约大写枚举：KIMI_CODE 命中 → 走探测并返回 LOGGED_IN
    vi.mocked(CloudHost.findOne).mockReturnValue({
      select: () => ({ lean: async () => ({ harnessTypes: ['KIMI_CODE'] }) }),
    } as never);
    redis.get.mockResolvedValue(JSON.stringify({ success: true, status: 'logged_in' }));
    await expect(service.resolveSettingsStatus('u1')).resolves.toBe('LOGGED_IN');

    vi.mocked(CloudHost.findOne).mockReturnValue({
      select: () => ({ lean: async () => ({ harnessTypes: ['OPENCODE'] }) }),
    } as never);
    await expect(service.resolveSettingsStatus('u1')).resolves.toBe('UNKNOWN');
  });

  it('T-HGS: 非 kimi_code 的 serverType 拒绝', async () => {
    await expect(
      service.start({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'opencode' }),
    ).rejects.toThrow('unsupported harness server type');
  });
});

describe('HarnessLoginService（设置源取消，D10）', () => {
  let service: HarnessLoginService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(redis as never);
    vi.mocked(publish).mockResolvedValue(undefined as never);
    redis.get.mockResolvedValue(null);
    redis.set.mockResolvedValue('OK');
    redis.del.mockResolvedValue(1);
    vi.mocked(Controller.findOne).mockReturnValue(controllerQuery(ONLINE_CONTROLLER) as never);
    service = new HarnessLoginService({
      pollIntervalMs: 1,
      ackAttempts: 3,
      logoutAttempts: 3,
      statusAttempts: 3,
    });
  });

  it('T-HSET-C1: start 写入归属键（无待办时可取消），且先写键再下发命令', async () => {
    redis.get.mockResolvedValue(JSON.stringify({ dispatched: true }));
    const result = await service.start({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' });
    expect(redis.set).toHaveBeenCalledWith(
      `harness:login:owner:${result.requestId}`,
      expect.stringContaining('"userId":"u1"'),
      'EX',
      expect.any(Number),
    );
    // 归属键先于命令下发，消除「已弹窗但 owner 键未写」的取消落空窗口
    const setOrder = redis.set.mock.invocationCallOrder[0];
    const publishOrder = vi.mocked(publish).mock.invocationCallOrder[0];
    expect(setOrder).toBeLessThan(publishOrder);
  });

  it('T-HSET-C2: 归属命中 → 发布 cancel + 清理归属键；他人 → false 且不发布', async () => {
    redis.get.mockResolvedValue(JSON.stringify({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }));
    await expect(service.cancelOwnedByUser('u1', 'req-cancel')).resolves.toBe(true);
    expect(publish).toHaveBeenCalledWith('harness:login:cancel', { requestId: 'req-cancel' });
    expect(redis.del).toHaveBeenCalledWith('harness:login:owner:req-cancel');

    vi.clearAllMocks();
    redis.get.mockResolvedValue(JSON.stringify({ userId: 'u1' }));
    await expect(service.cancelOwnedByUser('other-user', 'req-cancel')).resolves.toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });

  it('T-HSET-C3: 归属键缺失（未知 requestId）→ false', async () => {
    redis.get.mockResolvedValue(null);
    await expect(service.cancelOwnedByUser('u1', 'req-missing')).resolves.toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });
});

describe('HarnessLoginService（失败文案与归属键回收）', () => {
  let service: HarnessLoginService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRedisClient).mockReturnValue(redis as never);
    vi.mocked(publish).mockResolvedValue(undefined as never);
    redis.get.mockResolvedValue(null);
    redis.set.mockResolvedValue('OK');
    redis.del.mockResolvedValue(1);
    vi.mocked(Controller.findOne).mockReturnValue(controllerQuery(ONLINE_CONTROLLER) as never);
    service = new HarnessLoginService({
      pollIntervalMs: 1,
      ackAttempts: 3,
      logoutAttempts: 3,
      statusAttempts: 3,
    });
  });

  it('T-HGL-F1: 终态 cancelled 无 error → 文案按 status 映射（不误报超时）并回收归属键', async () => {
    redis.get.mockResolvedValue(JSON.stringify({ success: false, status: 'cancelled' }));
    await expect(
      service.start({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).rejects.toThrow('harness login cancelled');
    await vi.waitFor(() => {
      expect(redis.del).toHaveBeenCalledWith(expect.stringContaining('harness:login:owner:'));
    });
  });

  it('T-HGL-F2: ack 超时 → harness login timed out 且回收归属键', async () => {
    redis.get.mockResolvedValue(null);
    await expect(
      service.start({ userId: 'u1', controllerId: 'ctrl-1', serverType: 'kimi_code' }),
    ).rejects.toThrow('harness login timed out');
    await vi.waitFor(() => {
      expect(redis.del).toHaveBeenCalledWith(expect.stringContaining('harness:login:owner:'));
    });
    expect(service.isInFlight('ctrl-1')).toBe(false);
  });
});
